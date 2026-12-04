"use strict";

/**
 * Local-to-Server 1-Click Profile Migration Helper v2 (Electron Main Process Only, M0-06b).
 *
 * Isolated from live `electron/local-migrate.cjs` until M0-08 live cutover.
 * Supports BOTH:
 * - v0.9 SQLite local profiles (`learnharness.db` snapshotted cleanly via built-in `node:sqlite` `VACUUM INTO ?`)
 * - v0.8 legacy JSON local profiles (`chats/`, `jobs/`, `learner/`, `goals/`, `exams-sim/`, `activity-index.json`)
 *
 * Never uploads or copies secrets (`auth.json`, `user-auth.json*`, `*-credentials.json*`, `.env*`),
 * WAL/SHM/journal sidecars, or rebuildable derived search indexes (`search.db*`, `library-search.db*`, `library/.meta/**`).
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { isCloudflareAccessUrl } = require("./remote-config.cjs");

const V2_FILE_MANAGED_TOP_DIRS = new Set([
	"graph",
	"prompts",
	"themes",
	"attachments",
	"core-plugin-data",
]);
const LEGACY_TOP_DIRS = new Set([
	"chats",
	"jobs",
	"learner",
	"goals",
	"exams-sim",
]);
const MANAGED_TOP_FILES = new Set(["settings.json", "plugins-state.json"]);
const LEGACY_ROOT_FILES = new Set(["activity-index.json"]);
const SHA256_RE = /^[a-f0-9]{64}$/;
const LIBRARY_FILE_ID_RE = /^lib_f_[a-zA-Z0-9_-]{8,64}$/;
const APP_DB_NAME = "learnharness.db";

function isSecretName(name) {
	const lower = String(name).toLowerCase();
	if (lower.startsWith("auth.json")) return true;
	if (lower.startsWith("user-auth.json")) return true;
	if (lower.includes("-credentials.json")) return true;
	if (lower.startsWith(".env")) return true;
	return false;
}

function isSqliteSidecarOrTempName(name) {
	const lower = String(name).toLowerCase();
	return (
		lower.endsWith("-wal") ||
		lower.endsWith("-shm") ||
		lower.endsWith("-journal") ||
		lower.endsWith(".migrating") ||
		lower.includes(".migrating-") ||
		lower.includes(".tmp-")
	);
}

function isDerivedSearchIndexName(name) {
	const lower = String(name).toLowerCase();
	return (
		lower.startsWith("search.db") ||
		lower.startsWith("library-search.db") ||
		lower === "fts.db" ||
		lower.endsWith("-search.db") ||
		lower.endsWith(".fts.db") ||
		lower.startsWith("search-index.")
	);
}

function isRegularAttachmentFile(dataDir, rel) {
	const parts = String(rel).split("/");
	if (parts.length !== 3 || parts[0] !== "attachments" || !SHA256_RE.test(parts[1])) return false;
	try {
		const meta = JSON.parse(
			fs.readFileSync(path.join(path.resolve(dataDir), "attachments", `${parts[1]}.meta.json`), "utf8"),
		);
		return Boolean(meta && typeof meta === "object" && meta.filename === parts[2]);
	} catch {
		return false;
	}
}

function emptyCounts() {
	return {
		chats: 0,
		attachments: 0,
		graphNodes: 0,
		graphChains: 0,
		jobs: 0,
		prompts: 0,
		themes: 0,
		flashcards: 0,
		competencies: 0,
		evidenceEntries: 0,
		goals: 0,
		examSims: 0,
		watchpoints: 0,
	};
}

function countLines(buf) {
	if (!buf) return 0;
	let n = 0;
	for (const line of buf.toString("utf8").split(/\r?\n/)) {
		if (line.trim()) n++;
	}
	return n;
}

function countFlashcards(buf) {
	if (!buf) return 0;
	try {
		const parsed = JSON.parse(buf.toString("utf8"));
		if (Array.isArray(parsed)) return parsed.length;
		if (parsed && typeof parsed === "object") {
			if (parsed.propositions && typeof parsed.propositions === "object" && !Array.isArray(parsed.propositions)) {
				let totalCues = 0;
				const props = Object.values(parsed.propositions);
				for (const p of props) {
					if (p && typeof p === "object" && Array.isArray(p.cues)) {
						totalCues += p.cues.filter((c) => c && !c.deleted).length;
					}
				}
				return totalCues > 0 ? totalCues : props.length;
			}
			if (Array.isArray(parsed.cards)) return parsed.cards.length;
			if (parsed.cards && typeof parsed.cards === "object") return Object.keys(parsed.cards).length;
		}
	} catch { /* ignore */ }
	return 0;
}

function hasSqliteDb(dataDir) {
	const dbPath = path.join(path.resolve(dataDir), APP_DB_NAME);
	return Boolean(fs.lstatSync(dbPath, { throwIfNoEntry: false })?.isFile());
}

function readSqliteDbCounts(dbPath) {
	const db = new DatabaseSync(dbPath, { readOnly: true });
	try {
		db.exec("PRAGMA busy_timeout = 5000;");
		const countOf = (table) => {
			try {
				const row = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get();
				return Number(row?.c ?? 0);
			} catch {
				return 0;
			}
		};
		return {
			chats: countOf("chats"),
			jobs: countOf("jobs"),
			competencies: countOf("competencies"),
			evidenceEntries: countOf("evidence"),
			goals: countOf("goals"),
			examSims: countOf("exam_simulations"),
			watchpoints: countOf("watchpoints"),
		};
	} finally {
		db.close();
	}
}

/**
 * Create a standalone single-file consistent SQLite snapshot using `VACUUM INTO ?`
 * (safe even while live learnharness.db is open in WAL mode with uncheckpointed writes).
 */
function snapshotSqliteDb(sourceDbPath, destDbPath) {
	fs.mkdirSync(path.dirname(destDbPath), { recursive: true });
	if (fs.existsSync(destDbPath)) {
		fs.unlinkSync(destDbPath);
	}
	const db = new DatabaseSync(sourceDbPath);
	try {
		db.exec("PRAGMA busy_timeout = 5000;");
		db.prepare("VACUUM INTO ?").run(path.resolve(destDbPath));
	} finally {
		db.close();
	}
	const verifyDb = new DatabaseSync(destDbPath, { readOnly: true });
	try {
		const rows = verifyDb.prepare("PRAGMA integrity_check").all();
		const details = rows.map((r) => String(r?.integrity_check ?? ""));
		if (!(details.length === 1 && details[0] === "ok")) {
			throw new Error(`Local SQLite snapshot failed integrity check: ${details.join("; ")}`);
		}
	} finally {
		verifyDb.close();
	}
}

function collectLocalFiles(dataDir, { isSqlite }) {
	const resolved = path.resolve(dataDir);
	if (!fs.existsSync(resolved)) return [];
	const allowedTopDirs = isSqlite
		? V2_FILE_MANAGED_TOP_DIRS
		: new Set([...V2_FILE_MANAGED_TOP_DIRS, ...LEGACY_TOP_DIRS]);
	const allowedTopFiles = isSqlite
		? MANAGED_TOP_FILES
		: new Set([...MANAGED_TOP_FILES, ...LEGACY_ROOT_FILES]);
	const files = [];

	const walk = (absDir, relPrefix) => {
		let dirents;
		try {
			dirents = fs.readdirSync(absDir, { withFileTypes: true });
		} catch {
			return;
		}
		dirents.sort((a, b) => a.name.localeCompare(b.name));
		for (const d of dirents) {
			if (
				d.isSymbolicLink() ||
				isSecretName(d.name) ||
				isSqliteSidecarOrTempName(d.name) ||
				isDerivedSearchIndexName(d.name)
			) {
				continue;
			}
			const rel = relPrefix ? `${relPrefix}/${d.name}` : d.name;
			const abs = path.join(absDir, d.name);
			if (d.isDirectory()) {
				if (!relPrefix && !allowedTopDirs.has(d.name)) continue;
				if (d.name === ".backups" || d.name === "debug" || d.name.startsWith(".restore-")) continue;
				walk(abs, rel);
			} else if (d.isFile()) {
				if (!relPrefix && !allowedTopFiles.has(d.name)) continue;
				if (
					rel.toLowerCase().endsWith(".extracted.json") &&
					!isRegularAttachmentFile(resolved, rel)
				) {
					continue;
				}
				try {
					const stat = fs.lstatSync(abs);
					if (stat.isSymbolicLink() || !stat.isFile()) continue;
					files.push({ rel, abs, size: stat.size });
				} catch { /* skip */ }
			}
		}
	};

	walk(resolved, "");

	const library = path.join(resolved, "library");
	const catalogPath = path.join(library, "catalog.json");
	if (
		fs.existsSync(path.join(resolved, ".library-restore.json")) ||
		fs.existsSync(path.join(library, "pending-move.json"))
	) {
		throw new Error("Open the local Study Library to complete the interrupted file operation before migration.");
	}
	if (
		fs.lstatSync(library, { throwIfNoEntry: false })?.isDirectory() &&
		fs.lstatSync(catalogPath, { throwIfNoEntry: false })?.isFile()
	) {
		const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
		if (catalog.version !== 1 || !Array.isArray(catalog.entries)) {
			throw new Error("Invalid local Study Library catalog.");
		}
		const isExcludedLibrarySegment = (segment) =>
			isSecretName(segment) ||
			isDerivedSearchIndexName(segment) ||
			segment.toLowerCase().endsWith(".extracted.json");
		const keptEntries = [];
		const folderPaths = [];
		const libraryFileRecords = [];
		for (const entry of catalog.entries) {
			if (entry.kind === "folder") {
				const segments = String(entry.relPath).split("/");
				if (segments.some((segment) => !segment || segment === "." || segment === ".." || /[\\:\x00-\x1f]/.test(segment))) {
					throw new Error("Unsafe local Study Library folder path.");
				}
				if (segments.some(isExcludedLibrarySegment)) continue;
				keptEntries.push(entry);
				folderPaths.push(segments);
				continue;
			}
			if (entry.kind !== "file") continue;
			if (!LIBRARY_FILE_ID_RE.test(entry.id) || typeof entry.relPath !== "string") {
				throw new Error("Invalid local Study Library file entry.");
			}
			const segments = entry.relPath.split("/");
			if (segments.some((segment) => !segment || segment === "." || segment === ".." || /[\\:\x00-\x1f]/.test(segment))) {
				throw new Error("Unsafe local Study Library path.");
			}
			if (segments.some(isExcludedLibrarySegment)) continue;
			let current = path.join(library, "files");
			if (!fs.lstatSync(current, { throwIfNoEntry: false })?.isDirectory()) {
				throw new Error("Local Study Library files are unavailable.");
			}
			for (const segment of segments) {
				current = path.join(current, segment);
				if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
					throw new Error("Symbolic links are unavailable in local Study Library.");
				}
			}
			const stat = fs.lstatSync(current, { throwIfNoEntry: false });
			if (!stat?.isFile() || stat.size !== entry.sizeBytes) {
				throw new Error(`Local Study Library file changed: ${entry.name}`);
			}
			keptEntries.push(entry);
			libraryFileRecords.push({
				rel: `library/files/${entry.id}`,
				abs: current,
				size: stat.size,
				localRel: `library/files/${entry.relPath}`,
			});
		}
		if (keptEntries.length > 0 || catalog.entries.length === 0) {
			const filteredBytes =
				keptEntries.length === catalog.entries.length
					? undefined
					: Buffer.from(JSON.stringify({ ...catalog, entries: keptEntries }), "utf8");
			files.push({
				rel: "library/catalog.json",
				abs: catalogPath,
				bytes: filteredBytes,
				size: filteredBytes ? filteredBytes.length : fs.statSync(catalogPath).size,
				folderPaths,
			});
			files.push(...libraryFileRecords);
		}
	}

	return files;
}

function inspectLocalDataDir(dataDir) {
	const resolved = path.resolve(dataDir);
	const isSqlite = hasSqliteDb(resolved);
	const files = collectLocalFiles(resolved, { isSqlite });
	const counts = emptyCounts();
	const attIds = new Set();
	let hasManagedTopFile = false;
	let hasActivityIndex = false;

	if (isSqlite) {
		Object.assign(counts, readSqliteDbCounts(path.join(resolved, APP_DB_NAME)));
	}

	for (const f of files) {
		const p = f.rel;
		if (p === "library/catalog.json") {
			counts.libraryFolders = f.folderPaths.length;
			continue;
		}
		if (p.startsWith("library/files/")) {
			counts.libraryFiles = (counts.libraryFiles || 0) + 1;
			counts.libraryBytes = (counts.libraryBytes || 0) + f.size;
			continue;
		}
		if (!isSqlite) {
			if (p.startsWith("chats/") && p.endsWith(".json")) counts.chats++;
			else if (p.startsWith("jobs/") && p.endsWith(".json")) counts.jobs++;
			else if (p.startsWith("goals/") && p.endsWith(".json")) counts.goals++;
			else if (p.startsWith("exams-sim/") && p.endsWith(".json")) counts.examSims++;
			else if (p === "learner/evidence.jsonl") {
				try { counts.evidenceEntries = countLines(fs.readFileSync(f.abs)); } catch { /* ignore */ }
			} else if (p === "learner/competencies.json") {
				try {
					const parsed = JSON.parse(fs.readFileSync(f.abs, "utf8"));
					if (Array.isArray(parsed)) counts.competencies = parsed.length;
				} catch { /* ignore */ }
			} else if (p === "learner/watchpoints.json") {
				try {
					const parsed = JSON.parse(fs.readFileSync(f.abs, "utf8"));
					if (Array.isArray(parsed)) counts.watchpoints = parsed.length;
				} catch { /* ignore */ }
			} else if (p === "activity-index.json") {
				hasActivityIndex = true;
			}
		}
		if (p === "settings.json" || p === "plugins-state.json") hasManagedTopFile = true;
		if (p.startsWith("prompts/") && p.endsWith(".md")) counts.prompts++;
		else if (p.startsWith("themes/") && p.endsWith(".json")) counts.themes++;
		else if (p === "graph/nodes.jsonl") {
			try { counts.graphNodes = countLines(fs.readFileSync(f.abs)); } catch { /* ignore */ }
		} else if (p === "graph/chains.jsonl") {
			try { counts.graphChains = countLines(fs.readFileSync(f.abs)); } catch { /* ignore */ }
		} else if (p === "core-plugin-data/flashcards/flashcards.json") {
			try { counts.flashcards = countFlashcards(fs.readFileSync(f.abs)); } catch { /* ignore */ }
		} else if (p.startsWith("attachments/")) {
			const parts = p.split("/");
			if (
				parts.length === 3 &&
				SHA256_RE.test(parts[1]) &&
				(parts[2] !== "meta.json" || isRegularAttachmentFile(resolved, p))
			) {
				attIds.add(parts[1]);
			}
		}
	}
	counts.attachments = attIds.size;

	const hasData =
		counts.chats > 0 ||
		counts.jobs > 0 ||
		counts.attachments > 0 ||
		counts.evidenceEntries > 0 ||
		counts.competencies > 0 ||
		counts.watchpoints > 0 ||
		counts.goals > 0 ||
		counts.examSims > 0 ||
		counts.graphNodes > 0 ||
		counts.graphChains > 0 ||
		counts.flashcards > 0 ||
		counts.prompts > 0 ||
		counts.themes > 0 ||
		hasManagedTopFile ||
		hasActivityIndex ||
		(counts.libraryFiles || 0) + (counts.libraryFolders || 0) > 0;

	const storageFormat = isSqlite ? "sqlite" : hasData ? "legacy_json" : "empty";
	return { hasData, storageFormat, counts };
}

function createLocalSafetyCopy(dataDir, userDataDir) {
	const resolved = path.resolve(dataDir);
	const isSqlite = hasSqliteDb(resolved);
	const files = collectLocalFiles(resolved, { isSqlite });
	const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
	const backupRoot = path.join(userDataDir, "local-backups", `pre-migration-${stamp}`);
	fs.mkdirSync(backupRoot, { recursive: true });

	if (isSqlite) {
		snapshotSqliteDb(path.join(resolved, APP_DB_NAME), path.join(backupRoot, APP_DB_NAME));
	}

	for (const f of files) {
		const dest = path.join(backupRoot, ...(f.localRel || f.rel).split("/"));
		fs.mkdirSync(path.dirname(dest), { recursive: true });
		if (f.bytes) fs.writeFileSync(dest, f.bytes);
		else fs.copyFileSync(f.abs, dest);
		if (f.folderPaths) {
			fs.mkdirSync(path.join(backupRoot, "library", "files"), { recursive: true });
			for (const segments of f.folderPaths) {
				fs.mkdirSync(path.join(backupRoot, "library", "files", ...segments), { recursive: true });
			}
		}
	}
	return backupRoot;
}

/**
 * Preserves the exact existing Desktop -> Server confirmation dialog contract from `electron/main.cjs`.
 */
async function confirmLocalMigrationWithDialog({ dialog, win = null, serverOrigin, preview }) {
	const counts = preview?.counts ?? {};
	const summary = [
		`Target server: ${serverOrigin}`,
		`Local chats: ${counts.chats ?? 0}, attachments: ${counts.attachments ?? 0}, flashcards: ${counts.flashcards ?? 0}`,
		"",
		"Your local data will be uploaded and merged into the remote server. Secrets (API keys and credentials) are never uploaded.",
	].join("\n");
	const result = await dialog.showMessageBox(win, {
		type: "warning",
		buttons: ["Cancel", "Migrate Local Data"],
		defaultId: 0,
		cancelId: 0,
		noLink: true,
		title: "Confirm Local Data Migration",
		message: `Upload local study data to ${serverOrigin}?`,
		detail: summary,
	});
	return {
		confirmed: result?.response === 1,
		response: typeof result?.response === "number" ? result.response : 0,
	};
}

function guessMimeType(filename) {
	const lower = filename.toLowerCase();
	if (lower.endsWith(".png")) return "image/png";
	if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
	if (lower.endsWith(".webp")) return "image/webp";
	if (lower.endsWith(".gif")) return "image/gif";
	if (lower.endsWith(".pdf")) return "application/pdf";
	return "application/octet-stream";
}

async function migrateLocalDataToServer({
	dataDir,
	userDataDir,
	serverOrigin,
	dryRun = false,
	fetchImpl,
	dialog,
	win = null,
}) {
	if (typeof fetchImpl !== "function") {
		return { ok: false, error: "Network transport unavailable for server migration." };
	}
	const resolved = path.resolve(dataDir);
	const summary = inspectLocalDataDir(resolved);
	if (!summary.hasData) {
		return { ok: false, error: "No local profile data was found to migrate." };
	}

	if (!dryRun && dialog && typeof dialog.showMessageBox === "function") {
		const confirmation = await confirmLocalMigrationWithDialog({
			dialog,
			win,
			serverOrigin,
			preview: summary,
		});
		if (!confirmation.confirmed) {
			return { ok: false, cancelled: true, error: "Migration cancelled by user." };
		}
	}

	// Verify server session first so we fail cleanly if not signed in yet.
	try {
		const sessRes = await fetchImpl(`${serverOrigin}/api/auth/session`, {
			method: "GET",
			headers: { accept: "application/json", origin: serverOrigin },
		});
		if (typeof sessRes.url === "string" && isCloudflareAccessUrl(sessRes.url)) {
			return {
				ok: false,
				error: "Cloudflare Access session expired. Reload the app to sign in again, then retry migration.",
			};
		}
		if (sessRes.status !== 200) {
			return { ok: false, error: "Please sign in to your server first, then run migration again." };
		}
		const sess = await sessRes.json();
		if (sess?.authRequired && !sess?.authenticated) {
			return { ok: false, error: "Please sign in to your server account first, then run migration again." };
		}
	} catch (err) {
		return { ok: false, error: `Could not reach server: ${err?.message || String(err)}` };
	}

	const isSqlite = summary.storageFormat === "sqlite";
	const files = collectLocalFiles(resolved, { isSqlite });
	const attachmentFiles = [];
	const metadataFiles = [];
	const libraryFiles = [];

	for (const f of files) {
		if (f.rel.startsWith("attachments/")) {
			const parts = f.rel.split("/");
			if (
				parts.length === 3 &&
				SHA256_RE.test(parts[1]) &&
				(parts[2] !== "meta.json" || isRegularAttachmentFile(resolved, f.rel))
			) {
				attachmentFiles.push({ id: parts[1], filename: parts[2], abs: f.abs, rel: f.rel });
			}
		} else if (f.rel.startsWith("library/files/")) {
			libraryFiles.push(f);
		} else {
			metadataFiles.push(f);
		}
	}

	let localBackupPath;
	let uploadedAttachments = 0;
	let skippedAttachments = 0;

	if (!dryRun) {
		try {
			localBackupPath = createLocalSafetyCopy(resolved, userDataDir);
		} catch (err) {
			return { ok: false, error: `Could not save local safety backup: ${err?.message || String(err)}` };
		}

		// Upload binary attachments individually to /api/attachments (respects Cloudflare 100 MiB request cap)
		for (const att of attachmentFiles) {
			try {
				const bytes = fs.readFileSync(att.abs);
				const canonicalMetaPath = path.join(resolved, "attachments", `${att.id}.meta.json`);
				const legacyMetaPath = path.join(resolved, "attachments", att.id, "meta.json");
				let mimeType = guessMimeType(att.filename);
				for (const metaPath of [canonicalMetaPath, legacyMetaPath]) {
					try {
						const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
						if (typeof meta?.mimeType === "string") {
							mimeType = meta.mimeType;
							break;
						}
					} catch { /* fallback */ }
				}
				const form = new FormData();
				form.append("file", new Blob([bytes], { type: mimeType }), att.filename);
				const res = await fetchImpl(`${serverOrigin}/api/attachments`, {
					method: "POST",
					headers: { origin: serverOrigin },
					body: form,
				});
				if (res.ok && !(typeof res.url === "string" && isCloudflareAccessUrl(res.url))) uploadedAttachments++;
				else skippedAttachments++;
			} catch {
				skippedAttachments++;
			}
		}
	}

	const libraryTransferId = libraryFiles.length ? randomUUID() : undefined;
	const transferUrl = `${serverOrigin}/api/backups/import/library?id=${libraryTransferId}`;
	const tmpSqliteSnapshot = isSqlite ? path.join(os.tmpdir(), `lh-local-migrate-${randomUUID()}.db`) : null;

	try {
		for (const file of libraryFiles) {
			const form = new FormData();
			form.append("fileId", path.posix.basename(file.rel));
			form.append("file", new Blob([fs.readFileSync(file.abs)]), "material");
			const staged = await fetchImpl(transferUrl, { method: "PUT", headers: { origin: serverOrigin }, body: form });
			if (!staged.ok || (typeof staged.url === "string" && isCloudflareAccessUrl(staged.url))) {
				const result = await staged.json().catch(() => null);
				throw new Error(result?.error || `Study Library transfer failed (HTTP ${staged.status}).`);
			}
		}

		const payloadFiles = metadataFiles.map((f) => ({
			path: f.rel,
			contentBase64: (f.bytes ?? fs.readFileSync(f.abs)).toString("base64"),
		}));

		if (isSqlite && tmpSqliteSnapshot) {
			snapshotSqliteDb(path.join(resolved, APP_DB_NAME), tmpSqliteSnapshot);
			payloadFiles.unshift({
				path: APP_DB_NAME,
				contentBase64: fs.readFileSync(tmpSqliteSnapshot).toString("base64"),
			});
		}

		const res = await fetchImpl(`${serverOrigin}/api/backups/import`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json",
				origin: serverOrigin,
			},
			body: JSON.stringify({
				files: payloadFiles,
				mode: "merge",
				dryRun: Boolean(dryRun),
				libraryTransferId,
			}),
		});
		if (typeof res.url === "string" && isCloudflareAccessUrl(res.url)) {
			return {
				ok: false,
				storageFormat: summary.storageFormat,
				localBackupPath,
				error: "Cloudflare Access session expired during migration. Reload to sign in again, then retry.",
			};
		}
		const body = await res.json().catch(() => null);
		if (!res.ok) {
			return {
				ok: false,
				storageFormat: summary.storageFormat,
				localBackupPath,
				error: body?.error || `Server import failed (HTTP ${res.status}).`,
			};
		}
		return {
			ok: true,
			dryRun: Boolean(dryRun),
			storageFormat: summary.storageFormat,
			preview: body,
			localBackupPath,
			uploadedAttachments,
			skippedAttachments,
		};
	} catch (err) {
		return {
			ok: false,
			storageFormat: summary.storageFormat,
			localBackupPath,
			error: `Migration request failed: ${err?.message || String(err)}`,
		};
	} finally {
		if (tmpSqliteSnapshot) {
			try { fs.rmSync(tmpSqliteSnapshot, { force: true }); } catch { /* ignore */ }
			try { fs.rmSync(`${tmpSqliteSnapshot}-wal`, { force: true }); } catch { /* ignore */ }
			try { fs.rmSync(`${tmpSqliteSnapshot}-shm`, { force: true }); } catch { /* ignore */ }
		}
		if (libraryTransferId) {
			try {
				await fetchImpl(transferUrl, { method: "DELETE", headers: { origin: serverOrigin } });
			} catch { /* server expires abandoned transfers */ }
		}
	}
}

module.exports = {
	inspectLocalDataDir,
	createLocalSafetyCopy,
	confirmLocalMigrationWithDialog,
	migrateLocalDataToServer,
};
