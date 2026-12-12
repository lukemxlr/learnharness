"use strict";

/**
 * Local-to-Server 1-Click Profile Migration Helper v2 (Electron Main Process Only, M0-06b).
 *
 * Isolated from live `electron/local-migrate.cjs` until M0-08 live cutover.
 * Supports BOTH:
 * - v0.9 SQLite local profiles (`learnharness.db` snapshotted cleanly via built-in `node:sqlite` `VACUUM INTO ?`)
 * - v0.8 legacy JSON local profiles (`chats/`, `jobs/`, `learner/`, `goals/`, `exams-sim/`, `activity-index.json`)
 *
 * Builds one frozen `.tar.gz` snapshot with a streaming POSIX ustar + PAX writer, uploads it in bounded
 * multi-part transfers, and commits through the atomic server archive-transfer ingest. Attachments are
 * never pre-uploaded to `/api/attachments`.
 *
 * Never uploads or copies secrets (`auth.json`, `user-auth.json*`, `*-credentials.json*`, `.env*`),
 * WAL/SHM/journal sidecars, or rebuildable derived search indexes (`search.db*`, `library-search.db*`, `library/.meta/**`).
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { createHash, randomUUID } = require("node:crypto");
const { Transform } = require("node:stream");
const { finished } = require("node:stream/promises");
const { DatabaseSync } = require("node:sqlite");
const { isCloudflareAccessUrl, detectCloudflareAccessResponse } = require("./remote-config.cjs");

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
const ATTACHMENT_URL_RE = /(?:\/|\\\/|\\u002[fF])api(?:\/|\\\/|\\u002[fF])attachments(?:\/|\\\/|\\u002[fF])([a-f0-9]{64})\b/g;
const LIBRARY_FILE_ID_RE = /^lib_f_[a-zA-Z0-9_-]{8,64}$/;
const APP_DB_NAME = "learnharness.db";
const PROFILE_LOCK_FILENAME = ".profile.lock";
const HTTP_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SQLITE_ATTACHMENT_SCAN_TABLES = [
	"chats",
	"chat_messages",
	"jobs",
	"competencies",
	"evidence",
	"watchpoints",
	"observations",
	"goals",
	"exam_simulations",
	"kv_state",
];
const LEGACY_ATTACHMENT_SCAN_PREFIXES = ["chats/", "jobs/", "learner/", "goals/", "exams-sim/"];
const BACKUP_MANIFEST_FILENAME = "backup-manifest.json";
const TAR_BLOCK_BYTES = 512;
const TAR_READ_CHUNK_BYTES = 64 * 1024;
const MAX_TRANSFER_PART_BYTES = 25 * 1024 * 1024;
const DEFAULT_TRANSFER_PART_BYTES = 16 * 1024 * 1024;
const WINDOWS_RESERVED_DEVICE_NAME = /^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const WINDOWS_FORBIDDEN_FILENAME_CHARS = /[:<>"|?*]/;

function isSecretName(name) {
	const lower = String(name).toLowerCase();
	if (lower.startsWith("auth.json")) return true;
	if (lower.startsWith("user-auth.json")) return true;
	if (lower.includes("-credentials.json")) return true;
	if (lower.startsWith(".env")) return true;
	return false;
}

const PLUGIN_CREDENTIAL_TEMP = /^\.credentials\.json-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/i;

/** Plugin credential files (authoring convention) at data-relative plugin data locations. */
function isPluginCredentialRelativePath(relPath) {
	const parts = String(relPath).split("/");
	const name = (parts[parts.length - 1] ?? "").toLowerCase();
	if (name !== "credentials.json" && !PLUGIN_CREDENTIAL_TEMP.test(name)) return false;
	if (parts.length === 3) return parts[0].toLowerCase() === "core-plugin-data";
	if (parts.length === 4) return parts[0].toLowerCase() === "plugins" && parts[2].toLowerCase() === "data";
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

function assertNoSourceProfileConflict(dataDir) {
	const resolved = path.resolve(dataDir);
	const lockPath = path.join(resolved, PROFILE_LOCK_FILENAME);
	const lockStat = fs.lstatSync(lockPath, { throwIfNoEntry: false });
	if (lockStat) {
		throw new Error(
			`Local profile is active or has a stale ownership lock (${lockPath}). ` +
			"Stop the local LearnHarness server first and follow docs/setup-and-operation.md §6.4 before migrating.",
		);
	}

	const journalPath = path.join(resolved, `${APP_DB_NAME}-journal`);
	const journalStat = fs.lstatSync(journalPath, { throwIfNoEntry: false });
	if (journalStat && (journalStat.isSymbolicLink() || journalStat.size > 0)) {
		throw new Error(
			`Local profile has an unfinished SQLite journal (${journalPath}); refusing to snapshot an inconsistent source. ` +
			"Close the local profile cleanly and follow docs/setup-and-operation.md §6.4 before migrating.",
		);
	}

	for (const name of [APP_DB_NAME, `${APP_DB_NAME}-wal`]) {
		const target = path.join(resolved, name);
		const stat = fs.lstatSync(target, { throwIfNoEntry: false });
		if (stat?.isSymbolicLink()) {
			throw new Error(`Local profile path is a symbolic link (${target}); refusing to snapshot it.`);
		}
	}

	// Reject ANY unresolved restore/migration marker (regular dir, file, or symlink).
	// After an offline `.profile.lock` release (§6.4) an interrupted restore can leave
	// a swapped DB next to unswapped file domains; exporting such a profile would mix
	// inconsistent generations.
	const dirStat = fs.statSync(resolved, { throwIfNoEntry: false });
	if (dirStat?.isDirectory()) {
		for (const name of fs.readdirSync(resolved)) {
			const lower = name.toLowerCase();
			const isRecoveryMarker =
				lower.startsWith(".restore-rollback-") ||
				lower === ".restore-committed" ||
				lower.startsWith(".migrating-") ||
				// Also catches SQLite staging DBs such as `learnharness.db.migrating-<uuid>`.
				lower.includes(".migrating-") ||
				lower === ".replace-journal.json";
			if (isRecoveryMarker) {
				const markerPath = path.join(resolved, name);
				throw new Error(
					`Local profile has an unfinished restore/migration recovery marker (${markerPath}); refusing to snapshot an inconsistent source. ` +
					"Start the local LearnHarness profile once so it can recover the interrupted restore/migration cleanly, then stop it and retry the migration " +
					"(see docs/setup-and-operation.md §6.4).",
				);
			}
		}
	}
}

/**
 * The single read-only boundary for local SQLite profiles.
 *
 * The LIVE source DB is never opened by SQLite: its main file (+ a non-empty `-wal`)
 * is copied to a disposable private directory in `os.tmpdir()`, and only that copy is
 * handed to the callback. Pre/post SHA-256 fingerprints make a concurrent source
 * mutation abort the migration instead of producing a torn snapshot.
 */
function withPrivateSqliteCopy(sourceDbPath, fn) {
	assertNoSourceProfileConflict(path.dirname(sourceDbPath));
	const preFingerprint = captureSqliteDbFingerprint(sourceDbPath);
	if (preFingerprint === "missing") {
		throw new Error(`Local SQLite database is missing or unreadable: ${sourceDbPath}`);
	}

	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sqlite-ro-"));
	const tempDbPath = path.join(tempDir, path.basename(sourceDbPath));
	try {
		fs.copyFileSync(sourceDbPath, tempDbPath);
		const walPath = `${sourceDbPath}-wal`;
		const walStat = fs.lstatSync(walPath, { throwIfNoEntry: false });
		if (walStat?.isFile() && !walStat.isSymbolicLink() && walStat.size > 0) {
			fs.copyFileSync(walPath, `${tempDbPath}-wal`);
		}
		// Never copy `-shm`: SQLite recreates it inside the private temp dir on open.

		assertNoSourceProfileConflict(path.dirname(sourceDbPath));
		const postFingerprint = captureSqliteDbFingerprint(sourceDbPath);
		if (preFingerprint !== postFingerprint) {
			throw new Error("Local profile changed during snapshot capture; aborting inconsistent migration.");
		}

		return fn(tempDbPath);
	} finally {
		try {
			fs.rmSync(tempDir, { recursive: true, force: true });
		} catch { /* best effort */ }
	}
}

function readSqliteDbCounts(sourceDbPath) {
	return withPrivateSqliteCopy(sourceDbPath, (tempDbPath) => {
		const db = new DatabaseSync(tempDbPath);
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
	});
}

/**
 * Create a standalone single-file consistent SQLite snapshot using `VACUUM INTO ?`
 * exclusively on a private disposable copy (safe even while live learnharness.db is
 * open in WAL mode with uncheckpointed writes; source DB/WAL/SHM stay untouched).
 */
function snapshotSqliteDb(sourceDbPath, destDbPath) {
	fs.mkdirSync(path.dirname(destDbPath), { recursive: true });
	if (fs.existsSync(destDbPath)) {
		fs.unlinkSync(destDbPath);
	}
	withPrivateSqliteCopy(sourceDbPath, (tempDbPath) => {
		const db = new DatabaseSync(tempDbPath);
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
	});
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
				if (isPluginCredentialRelativePath(rel)) continue;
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
	assertNoSourceProfileConflict(resolved);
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

function hashFileStreamedSha256Sync(filePath) {
	const hash = createHash("sha256");
	const fd = fs.openSync(filePath, "r");
	try {
		const buf = Buffer.allocUnsafe(TAR_READ_CHUNK_BYTES);
		while (true) {
			const count = fs.readSync(fd, buf, 0, buf.length, null);
			if (!count) break;
			hash.update(count === buf.length ? buf : buf.subarray(0, count));
		}
		return hash.digest("hex");
	} finally {
		fs.closeSync(fd);
	}
}

function captureFileTreeFingerprint(dataDir, { isSqlite }) {
	const resolved = path.resolve(dataDir);
	const files = collectLocalFiles(resolved, { isSqlite });
	const fp = new Map();
	for (const f of files) {
		const stat = fs.lstatSync(f.abs, { bigint: true });
		if (stat.isSymbolicLink() || !stat.isFile()) {
			throw new Error(`Unsafe file during snapshot capture: ${f.rel}`);
		}
		let token = `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`;
		if (f.rel === "library/catalog.json") {
			const raw = f.bytes ?? fs.readFileSync(f.abs);
			token += `:${createHash("sha256").update(raw).digest("hex")}`;
		}
		fp.set(f.rel, token);
	}
	return fp;
}

function fileTreeFingerprintsEqual(left, right) {
	if (left.size !== right.size) return false;
	for (const [key, value] of left) {
		if (right.get(key) !== value) return false;
	}
	return true;
}

function captureSqliteDbFingerprint(dbPath) {
	const stat = fs.lstatSync(dbPath, { bigint: true, throwIfNoEntry: false });
	if (!stat || !stat.isFile() || stat.isSymbolicLink()) return "missing";
	let dbHash;
	try {
		dbHash = hashFileStreamedSha256Sync(dbPath);
	} catch {
		return "missing";
	}
	const dbToken = `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}:${dbHash}`;
	const walPath = `${dbPath}-wal`;
	const walStat = fs.lstatSync(walPath, { bigint: true, throwIfNoEntry: false });
	let walToken = "absent";
	if (walStat) {
		if (walStat.isSymbolicLink()) {
			walToken = "symlink";
		} else if (!walStat.isFile()) {
			walToken = "nonfile";
		} else if (walStat.size === 0n) {
			walToken = `empty:${walStat.size}:${walStat.mtimeNs}:${walStat.ctimeNs}:${walStat.ino}`;
		} else {
			try {
				walToken = `${walStat.size}:${walStat.mtimeNs}:${walStat.ctimeNs}:${walStat.ino}:${hashFileStreamedSha256Sync(walPath)}`;
			} catch {
				walToken = "unreadable";
			}
		}
	}
	return `${dbToken}|wal:${walToken}`;
}

/**
 * Verify that `snapshotDbPath` still matches the exact B-tree state of `sourceDbPath`.
 * Fast path: if `preDb === postSnapDb === afterDb`, neither the main DB nor `-wal` changed at all.
 * Fallback (e.g. innocent WAL auto-checkpoint or concurrent commit during/after VACUUM INTO):
 * take a verification `VACUUM INTO` snapshot and compare streamed SHA-256 byte-for-byte.
 */
function verifySqliteSnapshotUnchanged(sourceDbPath, snapshotDbPath, preDb, postSnapDb, afterDb) {
	if (postSnapDb !== afterDb) return false;
	if (preDb === afterDb) return true;
	const verifySnapPath = path.join(os.tmpdir(), `lh-local-migrate-verify-${randomUUID()}.db`);
	try {
		snapshotSqliteDb(sourceDbPath, verifySnapPath);
		return hashFileStreamedSha256Sync(snapshotDbPath) === hashFileStreamedSha256Sync(verifySnapPath);
	} catch {
		// A lock/journal appearing during verification (or any unreadable source state)
		// means the source generation cannot be verified as stable.
		return false;
	} finally {
		try {
			fs.rmSync(verifySnapPath, { force: true });
		} catch { /* ignore */ }
	}
}

function createLocalSafetyCopy(dataDir, userDataDir, options = {}) {
	const resolved = path.resolve(dataDir);
	assertNoSourceProfileConflict(resolved);
	const isSqlite = hasSqliteDb(resolved);
	const sourceDbPath = path.join(resolved, APP_DB_NAME);
	const preFiles = captureFileTreeFingerprint(resolved, { isSqlite });
	const preDb = isSqlite ? captureSqliteDbFingerprint(sourceDbPath) : null;
	const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
	let backupRoot = path.join(userDataDir, "local-backups", `pre-migration-${stamp}`);
	if (fs.existsSync(backupRoot)) {
		backupRoot = `${backupRoot}-${randomUUID().slice(0, 8)}`;
	}
	fs.mkdirSync(backupRoot, { recursive: true });

	try {
		// Snapshot FIRST, then collect/copy, and verify neither DB nor files mutated during capture.
		let destDbPath = null;
		if (isSqlite) {
			destDbPath = path.join(backupRoot, APP_DB_NAME);
			snapshotSqliteDb(sourceDbPath, destDbPath);
			if (typeof options.onAfterVacuumIntoForTest === "function") {
				options.onAfterVacuumIntoForTest();
			}
		}
		const postSnapDb = isSqlite ? captureSqliteDbFingerprint(sourceDbPath) : null;
		if (typeof options.onAfterDbSnapshotForTest === "function") {
			options.onAfterDbSnapshotForTest();
		}
		const files = collectLocalFiles(resolved, { isSqlite });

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

		const afterFiles = captureFileTreeFingerprint(resolved, { isSqlite });
		const afterDb = isSqlite ? captureSqliteDbFingerprint(sourceDbPath) : null;
		assertNoSourceProfileConflict(resolved);
		if (
			hasSqliteDb(resolved) !== isSqlite ||
			!fileTreeFingerprintsEqual(preFiles, afterFiles) ||
			(isSqlite && !verifySqliteSnapshotUnchanged(sourceDbPath, destDbPath, preDb, postSnapDb, afterDb))
		) {
			throw new Error("Local profile changed during snapshot capture; aborting inconsistent migration.");
		}
		return backupRoot;
	} catch (err) {
		try {
			fs.rmSync(backupRoot, { recursive: true, force: true });
		} catch { /* ignore */ }
		throw err;
	}
}

function normalizeServerOrigin(serverOrigin) {
	if (typeof serverOrigin !== "string" || !serverOrigin.trim()) {
		throw new Error("Server origin must be a non-empty http:// or https:// URL.");
	}
	let parsed;
	try {
		parsed = new URL(serverOrigin);
	} catch {
		throw new Error("Server origin must be a valid http:// or https:// URL.");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error("Server origin must use http:// or https://.");
	}
	if (parsed.username || parsed.password || parsed.search || parsed.hash) {
		throw new Error("Server origin must not include credentials, a query string, or a fragment.");
	}
	if (!parsed.hostname || parsed.origin === "null") {
		throw new Error("Server origin must include a valid host.");
	}
	return parsed.origin;
}

function getResponseHeader(res, targetLower) {
	const headers = res?.headers;
	if (!headers) return undefined;
	if (typeof headers.get === "function") return headers.get(targetLower);
	if (typeof headers === "object") {
		for (const [key, value] of Object.entries(headers)) {
			if (key.toLowerCase() !== targetLower) continue;
			return Array.isArray(value) ? value[0] : value;
		}
	}
	return undefined;
}

function cloudflareAccessExpiredError() {
	return new Error("Cloudflare Access session expired during migration. Reload to sign in again, then retry.");
}

function resolveRedirectLocation(location, expectedOrigin) {
	if (typeof location !== "string" || !location) return null;
	try {
		return new URL(location, expectedOrigin).toString();
	} catch {
		return null;
	}
}

/**
 * Every HTTP step of the migration is pinned to one immutable server origin.
 * Redirects are NEVER followed for reads or writes (Electron `net.fetch` with
 * `redirect: "manual"` throws "Redirect was cancelled"; Node fetch returns a 3xx
 * or an opaqueredirect). Cloudflare Access redirects stay identifiable as session
 * expiry; every other redirect aborts before any bytes/cookies reach a foreign origin.
 */
async function fetchSameOrigin({ fetchImpl, expectedOrigin, url, init = {}, probeRedirectImpl }) {
	const requestUrl = new URL(url);
	if (requestUrl.origin !== expectedOrigin) {
		throw new Error(
			`Refusing cross-origin request to ${requestUrl.origin}; migration is pinned to ${expectedOrigin}.`,
		);
	}

	let res;
	try {
		res = await fetchImpl(requestUrl.toString(), { ...init, redirect: "manual" });
	} catch (err) {
		if (!/redirect/i.test(String(err?.message ?? err))) throw err;
		if (typeof probeRedirectImpl === "function") {
			let probe = null;
			try {
				probe = await probeRedirectImpl();
			} catch { /* treat probe failure as a plain blocked redirect */ }
			if (probe?.needsCloudflareAuth) throw cloudflareAccessExpiredError();
		}
		throw new Error(
			`Server redirect was blocked during local migration (${err?.message || "redirect"}); ` +
			"no data was sent to the redirect target.",
		);
	}

	const status = Number(res?.status ?? 0);
	const location = getResponseHeader(res, "location");
	const resolvedLocation = resolveRedirectLocation(location, expectedOrigin);
	const isRedirect = HTTP_REDIRECT_STATUSES.has(status) || res?.type === "opaqueredirect";

	if (isRedirect) {
		if (typeof res.url === "string" && res.url && isCloudflareAccessUrl(res.url)) {
			throw cloudflareAccessExpiredError();
		}
		if (resolvedLocation && isCloudflareAccessUrl(resolvedLocation)) {
			throw cloudflareAccessExpiredError();
		}
		const cf = detectCloudflareAccessResponse(
			status,
			resolvedLocation ?? location,
			getResponseHeader(res, "www-authenticate"),
		);
		if (cf.isCfAccess) throw cloudflareAccessExpiredError();
		throw new Error(
			`Server redirected unexpectedly (HTTP ${status}) during local migration; ` +
			"cross-origin or unexpected redirects are never followed.",
		);
	}

	if (typeof res?.url === "string" && res.url) {
		let followedOrigin = null;
		try {
			followedOrigin = new URL(res.url).origin;
		} catch { /* ignore unparseable response URL */ }
		if (isCloudflareAccessUrl(res.url)) throw cloudflareAccessExpiredError();
		if (followedOrigin && followedOrigin !== expectedOrigin) {
			throw new Error(
				`Server followed a cross-origin redirect to ${followedOrigin}; refusing to use the response.`,
			);
		}
	}

	return res;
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

function isAsciiPrintable(value) {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code < 0x20 || code > 0x7e) return false;
	}
	return true;
}

function writeOctal(buf, offset, length, value) {
	const oct = Math.max(0, Math.floor(value)).toString(8);
	const padded = oct.padStart(length - 1, "0").slice(-(length - 1));
	buf.write(padded, offset, length - 1, "ascii");
	buf[offset + length - 1] = 0;
}

function buildTarHeader(name, size, mtimeSec, typeflag) {
	const header = Buffer.alloc(TAR_BLOCK_BYTES, 0);
	header.write(name.slice(0, 100), 0, 100, "utf8");
	writeOctal(header, 100, 8, 0o644);
	writeOctal(header, 108, 8, 0);
	writeOctal(header, 116, 8, 0);
	writeOctal(header, 124, 12, size);
	writeOctal(header, 136, 12, mtimeSec);
	header.fill(0x20, 148, 156);
	header.write(typeflag, 156, 1, "ascii");
	header.write("ustar\0", 257, 6, "ascii");
	header.write("00", 263, 2, "ascii");
	let checksum = 0;
	for (let i = 0; i < TAR_BLOCK_BYTES; i++) checksum += header[i];
	header.write(checksum.toString(8).padStart(6, "0"), 148, 6, "ascii");
	header[154] = 0;
	header[155] = 0x20;
	return header;
}

function encodePaxRecord(key, value) {
	const body = ` ${key}=${value}\n`;
	const bodyBytes = Buffer.byteLength(body, "utf8");
	let len = bodyBytes + 1;
	while (true) {
		const total = Buffer.byteLength(String(len), "ascii") + bodyBytes;
		if (total === len) break;
		len = total;
	}
	return Buffer.from(`${len}${body}`, "utf8");
}

function tarPadding(size) {
	const remainder = size % TAR_BLOCK_BYTES;
	return remainder === 0 ? null : Buffer.alloc(TAR_BLOCK_BYTES - remainder, 0);
}

function isSafeArchivePath(rel) {
	if (typeof rel !== "string" || !rel || rel.length > 512) return false;
	if (/[\x00-\x1f\x7f]/.test(rel)) return false;
	if (rel.includes("\\") || rel.startsWith("/") || rel.endsWith("/")) return false;
	if (/^[A-Za-z]:/.test(rel)) return false;
	for (const segment of rel.split("/")) {
		if (!segment || segment === "." || segment === "..") return false;
		if (WINDOWS_RESERVED_DEVICE_NAME.test(segment)) return false;
		if (/[. ]$/.test(segment)) return false;
		if (WINDOWS_FORBIDDEN_FILENAME_CHARS.test(segment)) return false;
	}
	return true;
}

function collectAttachmentIdsFromString(text, out) {
	ATTACHMENT_URL_RE.lastIndex = 0;
	let match;
	while ((match = ATTACHMENT_URL_RE.exec(text)) !== null) {
		if (match[1] && SHA256_RE.test(match[1])) out.add(match[1]);
	}
}

function collectAttachmentIdsFromValue(value, out, visited = new Set()) {
	if (value === null || value === undefined) return;
	if (typeof value === "string") {
		collectAttachmentIdsFromString(value, out);
		return;
	}
	if (typeof value !== "object") return;
	if (visited.has(value)) return;
	visited.add(value);
	if (Array.isArray(value)) {
		for (const item of value) collectAttachmentIdsFromValue(item, out, visited);
		return;
	}
	if (typeof value.id === "string" && SHA256_RE.test(value.id) && value.url === `/api/attachments/${value.id}`) {
		out.add(value.id);
	}
	if (typeof value.attachmentId === "string" && SHA256_RE.test(value.attachmentId)) {
		out.add(value.attachmentId);
	}
	if (Array.isArray(value.attachmentIds)) {
		for (const item of value.attachmentIds) {
			if (typeof item === "string" && SHA256_RE.test(item)) out.add(item);
		}
	}
	if (Array.isArray(value.sourceAttachmentIds)) {
		for (const item of value.sourceAttachmentIds) {
			if (typeof item === "string" && SHA256_RE.test(item)) out.add(item);
		}
	}
	if (Array.isArray(value.attachments)) {
		for (const item of value.attachments) {
			if (item && typeof item === "object" && typeof item.id === "string" && SHA256_RE.test(item.id)) {
				out.add(item.id);
			}
		}
	}
	for (const child of Object.values(value)) {
		if (child !== null && child !== undefined) {
			collectAttachmentIdsFromValue(child, out, visited);
		}
	}
}

function scanJsonTextForAttachmentIds(text, out) {
	if (!text) return;
	// Only skip JSON.parse for huge blobs (>16 MiB) that cannot contain attachment keys or unicode escapes.
	if (text.length > 16 * 1024 * 1024 && !/attachment|\\u00/i.test(text)) {
		return;
	}
	try {
		collectAttachmentIdsFromValue(JSON.parse(text), out);
	} catch {
		collectAttachmentIdsFromString(text, out);
	}
}

function collectReferencedAttachmentIds({ entries, isSqlite, snapshotDbPath }) {
	const referenced = new Set();
	if (isSqlite && snapshotDbPath) {
		const db = new DatabaseSync(snapshotDbPath, { readOnly: true });
		try {
			const presentTables = new Set(
				db
					.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
					.all()
					.map((row) => String(row.name)),
			);
			for (const table of SQLITE_ATTACHMENT_SCAN_TABLES) {
				if (!presentTables.has(table)) continue;
				const stmt = db.prepare(`SELECT * FROM ${table}`);
				for (const row of stmt.iterate()) {
					if (!row || typeof row !== "object") continue;
					for (const val of Object.values(row)) {
						if (typeof val === "string") scanJsonTextForAttachmentIds(val, referenced);
					}
				}
			}
		} finally {
			db.close();
		}
		return referenced;
	}

	for (const entry of entries) {
		if (!LEGACY_ATTACHMENT_SCAN_PREFIXES.some((prefix) => entry.rel.startsWith(prefix))) continue;
		const lower = entry.rel.toLowerCase();
		if (!lower.endsWith(".json") && !lower.endsWith(".jsonl")) continue;
		const text = (entry.bytes ?? fs.readFileSync(entry.abs)).toString("utf8");
		if (lower.endsWith(".jsonl")) {
			for (const line of text.split(/\r?\n/)) {
				if (line.trim()) scanJsonTextForAttachmentIds(line, referenced);
			}
		} else {
			scanJsonTextForAttachmentIds(text, referenced);
		}
	}
	return referenced;
}

function planAttachmentPacking(entries, referencedAttachmentIds = new Set()) {
	const entriesByRel = new Map(entries.map((entry) => [entry.rel, entry]));
	const metas = new Map();
	const binaries = new Map();
	for (const entry of entries) {
		const parts = entry.rel.split("/");
		if (parts[0] !== "attachments") continue;
		if (parts.length === 2 && parts[1].endsWith(".meta.json")) {
			const id = parts[1].slice(0, -".meta.json".length);
			if (!SHA256_RE.test(id)) throw new Error(`Invalid attachment metadata path: ${entry.rel}`);
			let meta;
			try {
				meta = JSON.parse((entry.bytes ?? fs.readFileSync(entry.abs)).toString("utf8"));
			} catch {
				throw new Error(`Invalid attachment metadata: ${entry.rel}`);
			}
			if (
				!meta ||
				typeof meta !== "object" ||
				meta.id !== id ||
				typeof meta.filename !== "string" ||
				meta.filename.length === 0 ||
				!Number.isInteger(meta.sizeBytes) ||
				meta.sizeBytes < 0
			) {
				throw new Error(`Invalid attachment metadata: ${entry.rel}`);
			}
			metas.set(id, { rel: entry.rel, filename: meta.filename, sizeBytes: meta.sizeBytes });
		} else if (parts.length === 3 && SHA256_RE.test(parts[1])) {
			binaries.set(entry.rel, { id: parts[1], filename: parts[2] });
		} else {
			throw new Error(`Invalid attachment path in local profile: ${entry.rel}`);
		}
	}
	for (const [id, meta] of metas) {
		const binaryRel = `attachments/${id}/${meta.filename}`;
		const binaryEntry = entriesByRel.get(binaryRel);
		if (!binaryEntry) {
			throw new Error(
				`Attachment integrity check failed: metadata ${meta.rel} references ${meta.filename}, which is missing from the archive.`,
			);
		}
		if (binaryEntry.size !== undefined && binaryEntry.size !== meta.sizeBytes) {
			throw new Error(
				`Attachment integrity check failed: ${binaryRel} size (${binaryEntry.size}) does not match metadata sizeBytes (${meta.sizeBytes}).`,
			);
		}
	}
	for (const id of referencedAttachmentIds) {
		const meta = metas.get(id);
		if (!meta || !entriesByRel.has(`attachments/${id}/${meta.filename}`)) {
			throw new Error(
				`Attachment integrity check failed: profile references attachment ${id}, which is missing metadata or binary in local profile.`,
			);
		}
	}
	return { metas, binaries };
}

/**
 * Stream a `.tar.gz` archive to disk with Node built-ins only.
 * Emits `backup-manifest.json` LAST and returns both per-file SHA-256 checksums and the archive SHA-256.
 */
async function writeTarGzArchive({ destPath, entries, formatVersion, counts, referencedAttachmentIds }) {
	const attachmentPlan = planAttachmentPacking(entries, referencedAttachmentIds);
	const out = fs.createWriteStream(destPath, { flags: "wx", mode: 0o600 });
	const gzip = zlib.createGzip({ level: 6 });
	const archiveHash = createHash("sha256");
	const hashStream = new Transform({
		transform(chunk, _encoding, callback) {
			archiveHash.update(chunk);
			callback(null, chunk);
		},
	});
	let gzipFailure = null;
	let outFailure = null;
	const failStream = (err) => {
		gzipFailure = gzipFailure ?? err;
		if (!gzip.destroyed) gzip.destroy();
		if (!hashStream.destroyed) hashStream.destroy();
		if (!out.destroyed) out.destroy(err);
	};
	gzip.on("error", failStream);
	hashStream.on("error", failStream);
	out.on("error", (err) => {
		outFailure = outFailure ?? err;
		if (!gzip.destroyed) gzip.destroy();
		if (!hashStream.destroyed) hashStream.destroy();
	});
	gzip.pipe(hashStream).pipe(out);

	const writeChunk = (chunk) => {
		if (!chunk || chunk.length === 0) return Promise.resolve();
		if (gzipFailure) return Promise.reject(gzipFailure);
		if (outFailure) return Promise.reject(outFailure);
		if (gzip.write(chunk)) return Promise.resolve();
		return new Promise((resolve, reject) => {
			const cleanup = () => {
				gzip.off("drain", onDrain);
				gzip.off("error", onError);
				gzip.off("close", onClose);
			};
			const onDrain = () => {
				cleanup();
				resolve();
			};
			const onError = (err) => {
				cleanup();
				reject(err);
			};
			const onClose = () => {
				cleanup();
				reject(gzipFailure ?? new Error("Archive compression stream closed unexpectedly."));
			};
			gzip.on("drain", onDrain);
			gzip.on("error", onError);
			gzip.on("close", onClose);
		});
	};

	const fileChecksums = {};
	const seen = new Set();
	let packedAttachmentCount = 0;
	let coreBytes = 0;
	let libraryBytes = 0;
	let entryIndex = 0;
	try {
		for (const entry of entries) {
			const rel = entry.rel;
			if (!isSafeArchivePath(rel)) throw new Error(`Invalid archive entry path: ${rel}`);
			const canonical = rel.normalize("NFC").toUpperCase().toLowerCase();
			if (seen.has(canonical)) throw new Error(`Duplicate archive entry path: ${rel}`);
			seen.add(canonical);

			const needsPax = !isAsciiPrintable(rel) || Buffer.byteLength(rel, "utf8") > 100;
			const fallbackName = needsPax ? `entry_${entryIndex}` : rel;
			const mtimeSec = Math.floor(Date.now() / 1000);
			if (needsPax) {
				const paxData = encodePaxRecord("path", rel);
				await writeChunk(buildTarHeader(`PaxHeader/${entryIndex}`, paxData.length, mtimeSec, "x"));
				await writeChunk(paxData);
				await writeChunk(tarPadding(paxData.length));
			}

			let digest;
			let entryBytes = 0;
			if (entry.bytes) {
				const bytes = entry.bytes;
				entryBytes = bytes.length;
				await writeChunk(buildTarHeader(fallbackName, bytes.length, mtimeSec, "0"));
				await writeChunk(bytes);
				await writeChunk(tarPadding(bytes.length));
				digest = createHash("sha256").update(bytes).digest("hex");
			} else {
				const fd = fs.openSync(entry.abs, "r");
				try {
					const stat = fs.fstatSync(fd);
					if (!stat.isFile()) throw new Error(`Archive entry source is not a regular file: ${rel}`);
					if (entry.size !== undefined && stat.size !== entry.size) {
						throw new Error(`Archive entry size changed before packing: ${rel}`);
					}
					entryBytes = stat.size;
					await writeChunk(buildTarHeader(fallbackName, stat.size, mtimeSec, "0"));
					const hash = createHash("sha256");
					let remaining = stat.size;
					while (remaining > 0) {
						const toRead = Math.min(TAR_READ_CHUNK_BYTES, remaining);
						// Allocate per-chunk buffer because gzip.write() queues chunks asynchronously.
						const readBuffer = Buffer.allocUnsafe(toRead);
						const count = fs.readSync(fd, readBuffer, 0, toRead, null);
						if (!count) throw new Error(`Archive entry truncated during packing: ${rel}`);
						const chunk = count === toRead ? readBuffer : readBuffer.subarray(0, count);
						hash.update(chunk);
						remaining -= count;
						await writeChunk(chunk);
					}
					const probe = Buffer.alloc(1);
					if (fs.readSync(fd, probe, 0, 1, null) !== 0) {
						throw new Error(`Archive entry grew during packing: ${rel}`);
					}
					await writeChunk(tarPadding(stat.size));
					digest = hash.digest("hex");
				} finally {
					fs.closeSync(fd);
				}
			}
			if (rel.startsWith("library/")) libraryBytes += entryBytes;
			else coreBytes += entryBytes;
			fileChecksums[rel] = digest;

			const binary = attachmentPlan.binaries.get(rel);
			if (binary) {
				const meta = attachmentPlan.metas.get(binary.id);
				const isLegacyNestedMeta = binary.filename === "meta.json" && meta?.filename !== "meta.json";
				if (digest === binary.id) {
					packedAttachmentCount++;
				} else if (!isLegacyNestedMeta) {
					throw new Error(
						`Attachment integrity check failed: binary ${rel} SHA-256 (${digest}) does not match attachment ID ${binary.id}.`,
					);
				}
			}
			entryIndex++;
		}

		const manifest = {
			formatVersion,
			createdAt: new Date().toISOString(),
			sourceOs: process.platform,
			reason: "pre-migration",
			counts: {
				...counts,
				coreBytes,
				...(libraryBytes > 0 ? { libraryBytes } : {}),
			},
			fileChecksums,
			includesLibrary: Boolean(fileChecksums["library/catalog.json"]),
		};
		const manifestBytes = Buffer.from(JSON.stringify(manifest), "utf8");
		await writeChunk(
			buildTarHeader(BACKUP_MANIFEST_FILENAME, manifestBytes.length, Math.floor(Date.now() / 1000), "0"),
		);
		await writeChunk(manifestBytes);
		await writeChunk(tarPadding(manifestBytes.length));
		await writeChunk(Buffer.alloc(TAR_BLOCK_BYTES * 2, 0));

		gzip.end();
		await finished(out);
		if (gzipFailure) throw gzipFailure;
		if (outFailure) throw outFailure;
		return { archiveSha256: archiveHash.digest("hex"), packedAttachmentCount };
	} catch (err) {
		gzip.destroy();
		hashStream.destroy();
		out.destroy();
		if (!out.closed) {
			await new Promise((resolve) => out.once("close", resolve));
		}
		throw err;
	}
}

async function migrateLocalDataToServer({
	dataDir,
	userDataDir,
	serverOrigin,
	dryRun = false,
	partSizeBytes = DEFAULT_TRANSFER_PART_BYTES,
	fetchImpl,
	dialog,
	win = null,
	probeRedirectImpl,
	onAfterDbSnapshotForTest,
	onAfterVacuumIntoForTest,
}) {
	if (
		!Number.isInteger(partSizeBytes) ||
		partSizeBytes < 1 ||
		partSizeBytes > MAX_TRANSFER_PART_BYTES
	) {
		return {
			ok: false,
			error: `part size must be an integer between 1 and ${MAX_TRANSFER_PART_BYTES} bytes.`,
		};
	}
	if (typeof fetchImpl !== "function") {
		return { ok: false, error: "Network transport unavailable for server migration." };
	}
	let expectedOrigin;
	try {
		expectedOrigin = normalizeServerOrigin(serverOrigin);
	} catch (err) {
		return { ok: false, error: err?.message || String(err) };
	}
	const resolved = path.resolve(dataDir);
	let summary;
	try {
		assertNoSourceProfileConflict(resolved);
		summary = inspectLocalDataDir(resolved);
	} catch (err) {
		return { ok: false, error: err?.message || String(err) };
	}
	if (!summary.hasData) {
		return { ok: false, error: "No local profile data was found to migrate." };
	}

	if (!dryRun && dialog && typeof dialog.showMessageBox === "function") {
		const confirmation = await confirmLocalMigrationWithDialog({
			dialog,
			win,
			serverOrigin: expectedOrigin,
			preview: summary,
		});
		if (!confirmation.confirmed) {
			return { ok: false, cancelled: true, error: "Migration cancelled by user." };
		}
	}

	// Verify server session first so we fail cleanly if not signed in yet.
	try {
		const sessRes = await fetchSameOrigin({
			fetchImpl,
			expectedOrigin,
			url: `${expectedOrigin}/api/auth/session`,
			init: { method: "GET", headers: { accept: "application/json", origin: expectedOrigin } },
			probeRedirectImpl,
		});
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
	let localBackupPath;
	let tmpArchivePath = null;
	let tmpSqliteSnapshot = null;
	let archiveTransferId = null;
	let uploadStarted = false;

	try {
		assertNoSourceProfileConflict(resolved);
		if (hasSqliteDb(resolved) !== isSqlite) {
			throw new Error("Local profile changed during snapshot capture; aborting inconsistent migration.");
		}
		const sourceDbPath = path.join(resolved, APP_DB_NAME);
		let archiveEntries;
		let dryRunPreFiles = null;
		let dryRunPreDb = null;
		let dryRunPostSnapDb = null;
		if (dryRun) {
			// Dry-run has no safety copy: fingerprint files, freeze SQLite first, then collect file entries.
			dryRunPreFiles = captureFileTreeFingerprint(resolved, { isSqlite });
			dryRunPreDb = isSqlite ? captureSqliteDbFingerprint(sourceDbPath) : null;
			if (isSqlite) {
				tmpSqliteSnapshot = path.join(os.tmpdir(), `lh-local-migrate-${randomUUID()}.db`);
				snapshotSqliteDb(sourceDbPath, tmpSqliteSnapshot);
				if (typeof onAfterVacuumIntoForTest === "function") {
					onAfterVacuumIntoForTest();
				}
				dryRunPostSnapDb = captureSqliteDbFingerprint(sourceDbPath);
			}
			if (typeof onAfterDbSnapshotForTest === "function") {
				onAfterDbSnapshotForTest();
			}
			archiveEntries = collectLocalFiles(resolved, { isSqlite });
		} else {
			// One frozen snapshot: safety copy is created first and every archived byte comes from it.
			try {
				localBackupPath = createLocalSafetyCopy(resolved, userDataDir, {
					onAfterDbSnapshotForTest,
					onAfterVacuumIntoForTest,
				});
			} catch (err) {
				return {
					ok: false,
					storageFormat: summary.storageFormat,
					localBackupPath,
					error: `Could not save local safety backup: ${err?.message || String(err)}`,
				};
			}
			archiveEntries = collectLocalFiles(localBackupPath, { isSqlite });
		}

		const snapshotPath = isSqlite ? (dryRun ? tmpSqliteSnapshot : path.join(localBackupPath, APP_DB_NAME)) : null;
		if (isSqlite && snapshotPath) {
			archiveEntries = [
				{ rel: APP_DB_NAME, abs: snapshotPath, size: fs.statSync(snapshotPath).size },
				...archiveEntries,
			];
		}

		const referencedAttachmentIds = collectReferencedAttachmentIds({
			entries: archiveEntries,
			isSqlite,
			snapshotDbPath: snapshotPath,
		});

		tmpArchivePath = path.join(os.tmpdir(), `lh-local-migrate-archive-${randomUUID()}.tar.gz`);
		const written = await writeTarGzArchive({
			destPath: tmpArchivePath,
			entries: archiveEntries,
			formatVersion: isSqlite ? 2 : 1,
			counts: summary.counts,
			referencedAttachmentIds,
		});

		if (dryRun && dryRunPreFiles) {
			assertNoSourceProfileConflict(resolved);
			const afterFiles = captureFileTreeFingerprint(resolved, { isSqlite });
			const afterDb = isSqlite ? captureSqliteDbFingerprint(sourceDbPath) : null;
			if (
				hasSqliteDb(resolved) !== isSqlite ||
				!fileTreeFingerprintsEqual(dryRunPreFiles, afterFiles) ||
				(isSqlite && !verifySqliteSnapshotUnchanged(sourceDbPath, tmpSqliteSnapshot, dryRunPreDb, dryRunPostSnapDb, afterDb))
			) {
				throw new Error("Local profile changed during snapshot capture; aborting inconsistent migration.");
			}
		}

		archiveTransferId = randomUUID();
		const transferUrl = `${expectedOrigin}/api/backups/import/library?id=${archiveTransferId}`;
		const archiveSize = fs.statSync(tmpArchivePath).size;
		const partCount = Math.max(1, Math.ceil(archiveSize / partSizeBytes));

		const fd = fs.openSync(tmpArchivePath, "r");
		try {
			const partBuffer = Buffer.allocUnsafe(Math.min(partSizeBytes, archiveSize));
			for (let index = 0; index < partCount; index++) {
				const offset = index * partSizeBytes;
				const length = Math.min(partSizeBytes, archiveSize - offset);
				let read = 0;
				while (read < length) {
					const count = fs.readSync(fd, partBuffer, read, length - read, offset + read);
					if (!count) throw new Error("Archive transfer read was truncated.");
					read += count;
				}
				const form = new FormData();
				form.append("fileId", `part_${String(index).padStart(6, "0")}`);
				form.append("file", new Blob([partBuffer.subarray(0, length)], { type: "application/gzip" }), "backup-part");
				uploadStarted = true;
				const staged = await fetchSameOrigin({
					fetchImpl,
					expectedOrigin,
					url: transferUrl,
					init: {
						method: "PUT",
						headers: { origin: expectedOrigin },
						body: form,
					},
					probeRedirectImpl,
				});
				if (!staged.ok) {
					const body = await staged.json().catch(() => null);
					throw new Error(body?.error || `Archive part upload failed (HTTP ${staged.status}).`);
				}
			}
		} finally {
			fs.closeSync(fd);
		}

		const res = await fetchSameOrigin({
			fetchImpl,
			expectedOrigin,
			url: `${expectedOrigin}/api/backups/import`,
			init: {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json",
					origin: expectedOrigin,
				},
				body: JSON.stringify({
					archiveTransferId,
					partCount,
					archiveSha256: written.archiveSha256,
					mode: "merge",
					dryRun: Boolean(dryRun),
				}),
			},
			probeRedirectImpl,
		});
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
			uploadedAttachments: dryRun ? 0 : written.packedAttachmentCount,
			skippedAttachments: 0,
		};
	} catch (err) {
		return {
			ok: false,
			storageFormat: summary.storageFormat,
			localBackupPath,
			error: `Migration request failed: ${err?.message || String(err)}`,
		};
	} finally {
		if (tmpArchivePath) {
			try { fs.rmSync(tmpArchivePath, { force: true }); } catch { /* ignore */ }
		}
		if (tmpSqliteSnapshot) {
			try { fs.rmSync(tmpSqliteSnapshot, { force: true }); } catch { /* ignore */ }
			try { fs.rmSync(`${tmpSqliteSnapshot}-wal`, { force: true }); } catch { /* ignore */ }
			try { fs.rmSync(`${tmpSqliteSnapshot}-shm`, { force: true }); } catch { /* ignore */ }
		}
		if (uploadStarted && archiveTransferId) {
			try {
				await fetchSameOrigin({
					fetchImpl,
					expectedOrigin,
					url: `${expectedOrigin}/api/backups/import/library?id=${archiveTransferId}`,
					init: {
						method: "DELETE",
						headers: { origin: expectedOrigin },
					},
					probeRedirectImpl,
				});
			} catch { /* server expires abandoned transfers */ }
		}
	}
}

module.exports = {
	inspectLocalDataDir,
	createLocalSafetyCopy,
	snapshotSqliteDb,
	confirmLocalMigrationWithDialog,
	migrateLocalDataToServer,
};
