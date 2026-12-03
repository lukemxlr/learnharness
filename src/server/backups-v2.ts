/**
 * v2 SQLite-Backed Profile Backup Export, Streaming Replace-Restore (v2 & v0.8/v1),
 * and Crash-Safe Recovery (M0-06a).
 *
 * Strictly isolated from live v0.8.2 JSON backup routes (`src/server/backups.ts`) until
 * M0-08 live cutover. Merge restore and `electron/local-migrate.cjs` stay for M0-06b.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PATHS } from "../../config.ts";
import { isAttachmentSha256, parseAttachmentMetaRecord } from "../core/contracts/attachments.ts";
import {
	isValidBackupId,
	type BackupCounts,
	type BackupImportPreview,
	type BackupReason,
	type BackupRestoreMode,
	type BackupSnapshotMeta,
} from "../core/contracts/backups.ts";
import { isValidBundleRelativePath, sanitizeFileAccessSettingsForPlatform } from "../core/contracts/migration.ts";
import { sanitizeUserSettings } from "../core/settings.ts";
import { renameRetryingSync, writeFileAtomicSync } from "../store/atomic-write.ts";
import { closeAppDb, CURRENT_DB_SCHEMA_VERSION, resolveAppDbPath, snapshotAppDb, verifyDbIntegrity } from "../store/sqlite/db.ts";
import { enqueueSqliteActivityWork } from "../store/sqlite/activity-index.ts";
import { enqueueSqliteExamSimWork } from "../store/sqlite/exam-sim.ts";
import { enqueueSqliteGoalWork } from "../store/sqlite/goals.ts";
import { enqueueSqliteLearnerWork } from "../store/sqlite/learner.ts";
import { hasLegacyJsonData, migrateLegacyProfileToSqlite } from "../store/sqlite/migrate-legacy.ts";
import { enqueueNamedSerialWork } from "../store/sqlite/queues.ts";
import { ensureAppDbSchema, readDbSchemaVersion } from "../store/sqlite/schema.ts";
import { extractTarGzToDir, writeTarGzFile, type StagedTarEntryMeta, type TarEntry } from "./backup-archive.ts";
import { assertNoActiveWorkForRestore, BackupConflictError } from "./backups.ts";
import {
	enqueueLibraryWork,
	isLibraryArchivePath,
	iterateLibraryArchive,
	LIBRARY_ARCHIVE_CATALOG,
	planLibraryRestore,
	resolveLibraryQuotaBytes,
} from "./library.ts";

export const BACKUP_ARCHIVE_FORMAT_VERSION_V1 = 1 as const;
export const BACKUP_ARCHIVE_FORMAT_VERSION_V2 = 2 as const;

export const APP_DB_ARCHIVE_PATH = "learnharness.db";
const MANIFEST_FILENAME = "backup-manifest.json";
const BACKUPS_SUBDIR = ".backups";
const MAX_STORED_BACKUPS = 12;
const MAX_CORE_SNAPSHOT_BYTES = 256 * 1024 * 1024;
const MAX_SNAPSHOT_ENTRIES = 100_000 - 1;

/** File-based domains carried directly in v2 archives alongside `learnharness.db`. */
export const V2_FILE_MANAGED_TOP_DIRS = new Set([
	"graph",
	"prompts",
	"themes",
	"attachments",
	"core-plugin-data",
]);
export const V2_FILE_MANAGED_TOP_FILES = new Set(["settings.json", "plugins-state.json"]);

/** Legacy v0.8 JSON domains imported into `learnharness.db` on v1 restore and cleared from live dir on replace. */
const LEGACY_V1_MIGRATED_TOP_DIRS = new Set(["chats", "jobs", "learner", "goals", "exams-sim"]);
const LEGACY_V1_MIGRATED_TOP_FILES = new Set(["activity-index.json"]);

/** Rebuildable derived search index files cleared during replace-restore (never backed up). */
const V2_DERIVED_CLEANUP_FILES = ["search.db", "library-search.db"] as const;

export const V2_RESTORE_TARGETS: readonly string[] = [
	APP_DB_ARCHIVE_PATH,
	...V2_FILE_MANAGED_TOP_DIRS,
	...V2_FILE_MANAGED_TOP_FILES,
	...LEGACY_V1_MIGRATED_TOP_DIRS,
	...LEGACY_V1_MIGRATED_TOP_FILES,
	"library",
];

const RESTORE_ROLLBACK_RE = /^\.restore-rollback-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

interface BackupArchiveManifestAny {
	formatVersion: number;
	createdAt: string;
	sourceOs: string;
	reason: BackupReason;
	label?: string;
	counts: BackupCounts;
	fileChecksums: Record<string, string>;
	includesLibrary?: boolean;
}

let v2RestoreInFlight = false;

function sha256Hex(bytes: Buffer | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function isSecretName(name: string): boolean {
	const lower = name.toLowerCase();
	if (lower === "auth.json") return true;
	if (lower === "user-auth.json" || lower.startsWith("user-auth.json.")) return true;
	if (lower.endsWith("-credentials.json") || /-credentials\.json\./.test(lower)) return true;
	if (lower === ".env" || lower.startsWith(".env.")) return true;
	return false;
}

function isSqliteSidecarOrTempName(name: string): boolean {
	const lower = name.toLowerCase();
	if (
		lower.endsWith("-wal") ||
		lower.endsWith("-shm") ||
		lower.endsWith("-journal") ||
		lower.endsWith(".migrating") ||
		lower.includes(".migrating-") ||
		lower.includes(".tmp-")
	) {
		return true;
	}
	return false;
}

function isDerivedSearchIndexName(name: string): boolean {
	const lower = name.toLowerCase();
	if (
		lower === "search.db" ||
		lower === "library-search.db" ||
		lower === "fts.db" ||
		lower.endsWith("-search.db") ||
		lower.endsWith(".fts.db") ||
		lower.startsWith("search-index.")
	) {
		return true;
	}
	return false;
}

function isDerivedOrForbiddenPath(relPath: string): boolean {
	const parts = relPath.split("/");
	if (parts.some((p) => isSecretName(p) || isSqliteSidecarOrTempName(p) || isDerivedSearchIndexName(p))) {
		return true;
	}
	const top = parts[0]!;
	if (top === BACKUPS_SUBDIR || top === "debug" || top.startsWith(".restore-")) return true;
	if (relPath.startsWith("attachments/") && relPath.endsWith(".extracted.json")) return true;
	if (relPath.startsWith("library/.meta/") || relPath.startsWith("library/search/") || relPath.startsWith("library/cache/")) {
		return true;
	}
	return false;
}

function isAllowedV2ExportFilePath(relPath: string): boolean {
	if (!isValidBundleRelativePath(relPath)) return false;
	if (isDerivedOrForbiddenPath(relPath)) return false;
	const parts = relPath.split("/");
	const top = parts[0]!;
	if (parts.length === 1) return V2_FILE_MANAGED_TOP_FILES.has(top);
	return V2_FILE_MANAGED_TOP_DIRS.has(top);
}

function isAllowedV2RestorePath(relPath: string): boolean {
	if (!isValidBundleRelativePath(relPath)) return false;
	if (isDerivedOrForbiddenPath(relPath)) return false;
	if (relPath === APP_DB_ARCHIVE_PATH) return true;
	const parts = relPath.split("/");
	if (parts[0] === "library") return isLibraryArchivePath(relPath);
	return isAllowedV2ExportFilePath(relPath);
}

function isAllowedV1RestorePath(relPath: string): boolean {
	if (!isValidBundleRelativePath(relPath)) return false;
	if (isDerivedOrForbiddenPath(relPath)) return false;
	if (relPath === APP_DB_ARCHIVE_PATH) return false;
	const parts = relPath.split("/");
	const top = parts[0]!;
	if (top === "library") return isLibraryArchivePath(relPath);
	if (parts.length === 1) return V2_FILE_MANAGED_TOP_FILES.has(top) || LEGACY_V1_MIGRATED_TOP_FILES.has(top);
	return V2_FILE_MANAGED_TOP_DIRS.has(top) || LEGACY_V1_MIGRATED_TOP_DIRS.has(top);
}

function removeFileQuietly(filePath: string): void {
	try {
		fs.unlinkSync(/* turbopackIgnore: true */ filePath);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
	}
}

function removeSqliteSidecars(dbPath: string): void {
	removeFileQuietly(`${dbPath}-wal`);
	removeFileQuietly(`${dbPath}-shm`);
	removeFileQuietly(`${dbPath}-journal`);
}

function closeAndFlushLiveDb(targetDir: string): void {
	closeAppDb(targetDir);
	const liveDbPath = resolveAppDbPath(targetDir);
	if (!fs.existsSync(/* turbopackIgnore: true */ liveDbPath)) {
		removeSqliteSidecars(liveDbPath);
		return;
	}
	const db = new DatabaseSync(liveDbPath);
	try {
		db.exec("PRAGMA busy_timeout = 5000;");
		const ckpt = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as
			| { busy?: unknown; log?: unknown; checkpointed?: unknown }
			| undefined;
		if (ckpt && Number(ckpt.busy) !== 0) {
			throw new Error("Cannot replace learnharness.db while another SQLite connection holds an active WAL lock.");
		}
		db.exec("PRAGMA journal_mode = DELETE;");
	} finally {
		db.close();
	}
	removeSqliteSidecars(liveDbPath);
}

function createEmptyStandaloneDb(dbPath: string): void {
	fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dbPath), { recursive: true });
	const db = new DatabaseSync(dbPath);
	try {
		db.exec("PRAGMA foreign_keys = ON;");
		db.exec("PRAGMA synchronous = FULL;");
		ensureAppDbSchema(db);
		db.exec("PRAGMA journal_mode = DELETE;");
	} finally {
		db.close();
	}
	removeSqliteSidecars(dbPath);
}

function createConsistentDbSnapshot(dataDir: string, tmpSnapshotPath: string): void {
	const liveDbPath = resolveAppDbPath(dataDir);
	if (fs.existsSync(/* turbopackIgnore: true */ liveDbPath)) {
		snapshotAppDb(tmpSnapshotPath, dataDir);
	} else {
		createEmptyStandaloneDb(tmpSnapshotPath);
	}

	if (
		fs.existsSync(/* turbopackIgnore: true */ `${tmpSnapshotPath}-wal`) ||
		fs.existsSync(/* turbopackIgnore: true */ `${tmpSnapshotPath}-shm`)
	) {
		throw new Error("Database snapshot unexpectedly created WAL/SHM sidecar files.");
	}
	const integrity = verifyDbIntegrity(tmpSnapshotPath);
	if (!integrity.ok) {
		throw new Error(`Database snapshot failed integrity check: ${integrity.details.join("; ")}`);
	}
}

function verifyStagedSqliteDb(dbPath: string): void {
	if (!fs.existsSync(/* turbopackIgnore: true */ dbPath)) {
		throw new Error("Backup archive is missing learnharness.db.");
	}
	if (
		fs.existsSync(/* turbopackIgnore: true */ `${dbPath}-wal`) ||
		fs.existsSync(/* turbopackIgnore: true */ `${dbPath}-shm`)
	) {
		throw new Error("Staged database must not contain WAL or SHM sidecar files.");
	}
	const integrity = verifyDbIntegrity(dbPath);
	if (!integrity.ok) {
		throw new Error(`Staged learnharness.db failed integrity check: ${integrity.details.join("; ")}`);
	}
	const db = new DatabaseSync(dbPath, { readOnly: true });
	try {
		const version = readDbSchemaVersion(db);
		if (version < 1 || version > CURRENT_DB_SCHEMA_VERSION) {
			throw new Error(
				`Unsupported learnharness.db schema version ${version} in backup (supported: 1..${CURRENT_DB_SCHEMA_VERSION}).`,
			);
		}
		const fkViolations = db.prepare("PRAGMA foreign_key_check").all();
		if (fkViolations.length > 0) {
			throw new Error(`Staged learnharness.db failed foreign key check (${fkViolations.length} violation(s)).`);
		}
	} finally {
		db.close();
	}
}

function readDbCountsReadOnly(dbPath: string): Pick<
	BackupCounts,
	"chats" | "jobs" | "competencies" | "evidenceEntries" | "goals" | "examSims"
> {
	const db = new DatabaseSync(dbPath, { readOnly: true });
	try {
		const countOf = (table: string): number =>
			Number((db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c);
		return {
			chats: countOf("chats"),
			jobs: countOf("jobs"),
			competencies: countOf("competencies"),
			evidenceEntries: countOf("evidence"),
			goals: countOf("goals"),
			examSims: countOf("exam_simulations"),
		};
	} finally {
		db.close();
	}
}

function walkValueForAttachmentIds(value: unknown, out: Set<string>): void {
	if (!value || typeof value !== "object") return;
	if (Array.isArray(value)) {
		for (const item of value) walkValueForAttachmentIds(item, out);
		return;
	}
	const rec = value as Record<string, unknown>;
	if (isAttachmentSha256(rec.id) && typeof rec.url === "string" && rec.url === `/api/attachments/${rec.id}`) {
		out.add(rec.id);
	}
	if (isAttachmentSha256(rec.attachmentId)) {
		out.add(rec.attachmentId);
	}
	if (Array.isArray(rec.attachmentIds)) {
		for (const item of rec.attachmentIds) {
			if (isAttachmentSha256(item)) out.add(item);
		}
	}
	if (Array.isArray(rec.sourceAttachmentIds)) {
		for (const item of rec.sourceAttachmentIds) {
			if (isAttachmentSha256(item)) out.add(item);
		}
	}
	for (const child of Object.values(rec)) {
		if (child && typeof child === "object") walkValueForAttachmentIds(child, out);
	}
}

function collectReferencedAttachmentIdsFromDb(dbPath: string): Set<string> {
	const ids = new Set<string>();
	const db = new DatabaseSync(dbPath, { readOnly: true });
	try {
		const scanJsonColumn = (sql: string, col: string): void => {
			const rows = db.prepare(sql).all() as Array<Record<string, unknown>>;
			for (const row of rows) {
				const raw = row[col];
				if (typeof raw !== "string" || raw.length === 0) continue;
				try {
					walkValueForAttachmentIds(JSON.parse(raw), ids);
				} catch {
					/* ignore unparseable JSON */
				}
			}
		};
		scanJsonColumn("SELECT messages_json FROM chat_messages", "messages_json");
		scanJsonColumn("SELECT payload_json FROM goals", "payload_json");
		scanJsonColumn("SELECT payload_json FROM exam_simulations", "payload_json");
	} finally {
		db.close();
	}
	return ids;
}

function emptyCounts(): BackupCounts {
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
		coreBytes: 0,
	};
}

function countJsonlLines(bytes: Buffer | undefined): number {
	if (!bytes) return 0;
	let count = 0;
	for (const line of bytes.toString("utf8").split(/\r?\n/)) {
		if (line.trim().length > 0) count++;
	}
	return count;
}

function countFlashcardsJson(bytes: Buffer | undefined): number {
	if (!bytes) return 0;
	try {
		const parsed = JSON.parse(bytes.toString("utf8")) as unknown;
		if (Array.isArray(parsed)) return parsed.length;
		if (parsed && typeof parsed === "object") {
			const rec = parsed as Record<string, unknown>;
			if (rec.propositions && typeof rec.propositions === "object" && !Array.isArray(rec.propositions)) {
				let totalCues = 0;
				const props = Object.values(rec.propositions as Record<string, unknown>);
				for (const p of props) {
					if (p && typeof p === "object" && Array.isArray((p as Record<string, unknown>).cues)) {
						const cues = (p as { cues: Array<{ deleted?: boolean }> }).cues;
						totalCues += cues.filter((c) => c && !c.deleted).length;
					}
				}
				return totalCues > 0 ? totalCues : props.length;
			}
			if (Array.isArray(rec.cards)) return rec.cards.length;
			if (rec.cards && typeof rec.cards === "object") return Object.keys(rec.cards).length;
		}
	} catch {
		/* ignore malformed flashcards file */
	}
	return 0;
}

function createV2FileCounter(dbCounts: Pick<BackupCounts, "chats" | "jobs" | "competencies" | "evidenceEntries" | "goals" | "examSims">) {
	const counts: BackupCounts = {
		...emptyCounts(),
		...dbCounts,
	};
	const seenAttachments = new Set<string>();

	function addEntry(relPath: string, size: number, bytes?: Buffer): void {
		if (relPath === LIBRARY_ARCHIVE_CATALOG) {
			if (bytes) {
				const catalog = JSON.parse(bytes.toString("utf8")) as { entries?: Array<{ kind?: string }> };
				if (!Array.isArray(catalog?.entries)) throw new Error("Invalid Study Library archive catalog.");
				counts.libraryFolders = catalog.entries.filter((item) => item?.kind === "folder").length;
			}
			counts.libraryFiles ??= 0;
			counts.libraryBytes ??= 0;
			return;
		}
		if (relPath.startsWith("library/files/")) {
			counts.libraryFiles = (counts.libraryFiles ?? 0) + 1;
			counts.libraryBytes = (counts.libraryBytes ?? 0) + size;
			return;
		}
		counts.coreBytes = (counts.coreBytes ?? 0) + size;
		if (relPath.startsWith("prompts/") && relPath.endsWith(".md")) counts.prompts++;
		else if (relPath.startsWith("themes/") && relPath.endsWith(".json")) counts.themes++;
		else if (relPath === "graph/nodes.jsonl" && bytes) counts.graphNodes = countJsonlLines(bytes);
		else if (relPath === "graph/chains.jsonl" && bytes) counts.graphChains = countJsonlLines(bytes);
		else if (relPath === "core-plugin-data/flashcards/flashcards.json" && bytes) {
			counts.flashcards = countFlashcardsJson(bytes);
		} else if (relPath.startsWith("attachments/")) {
			const parts = relPath.split("/");
			if (parts.length === 3 && isAttachmentSha256(parts[1]!)) {
				seenAttachments.add(parts[1]!);
				counts.attachments = seenAttachments.size;
			} else if (parts.length === 2 && parts[1]!.endsWith(".meta.json")) {
				const id = parts[1]!.slice(0, -".meta.json".length);
				if (isAttachmentSha256(id)) {
					seenAttachments.add(id);
					counts.attachments = seenAttachments.size;
				}
			}
		}
	}

	return { counts, addEntry };
}

function* iterateManagedV2FileEntries(dataDir: string, dbSnapshotSizeBytes: number): Generator<TarEntry> {
	const resolved = path.resolve(/* turbopackIgnore: true */ dataDir);
	if (!fs.existsSync(/* turbopackIgnore: true */ resolved)) return;
	const files: Array<{ path: string; absolutePath: string; size: number; mtimeMs: number }> = [];

	const walk = (absDir: string, relPrefix: string): void => {
		const dirents = fs.readdirSync(/* turbopackIgnore: true */ absDir, { withFileTypes: true });
		dirents.sort((a, b) => a.name.localeCompare(b.name));
		for (const d of dirents) {
			if (d.isSymbolicLink()) continue;
			if (isSecretName(d.name) || isSqliteSidecarOrTempName(d.name) || isDerivedSearchIndexName(d.name)) continue;
			const rel = relPrefix ? `${relPrefix}/${d.name}` : d.name;
			const abs = path.join(/* turbopackIgnore: true */ absDir, d.name);
			if (d.isDirectory()) {
				if (!relPrefix && !V2_FILE_MANAGED_TOP_DIRS.has(d.name)) continue;
				walk(abs, rel);
			} else if (d.isFile()) {
				if (!isAllowedV2ExportFilePath(rel)) continue;
				const stat = fs.lstatSync(/* turbopackIgnore: true */ abs);
				if (stat.isSymbolicLink() || !stat.isFile()) continue;
				files.push({ path: rel, absolutePath: abs, size: stat.size, mtimeMs: stat.mtimeMs });
			}
		}
	};

	walk(resolved, "");
	const coreBytesTotal = dbSnapshotSizeBytes + files.reduce((sum, file) => sum + file.size, 0);
	if (coreBytesTotal > MAX_CORE_SNAPSHOT_BYTES) {
		throw new Error("Backup exceeds the 256 MiB limit for profile data outside Study Library.");
	}
	for (const file of files) {
		const bytes = fs.readFileSync(/* turbopackIgnore: true */ file.absolutePath);
		if (bytes.length !== file.size) {
			throw new Error(`Profile file changed during backup: ${file.path}`);
		}
		yield { path: file.path, bytes, mtimeMs: file.mtimeMs };
	}
}

function backupsDirFor(dataDir: string): string {
	return path.join(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ dataDir), BACKUPS_SUBDIR);
}

function makeBackupId(reason: BackupReason, now: Date): string {
	const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
	const suffix = randomBytes(3).toString("hex");
	return `${reason}_${stamp}_${suffix}`;
}

function listBackupSnapshotsInDir(dir: string): BackupSnapshotMeta[] {
	if (!fs.existsSync(/* turbopackIgnore: true */ dir)) return [];
	const items: BackupSnapshotMeta[] = [];
	for (const d of fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true })) {
		if (!d.isFile() || !d.name.endsWith(".meta.json")) continue;
		const id = d.name.slice(0, -".meta.json".length);
		if (!isValidBackupId(id)) continue;
		const archivePath = path.join(/* turbopackIgnore: true */ dir, `${id}.tar.gz`);
		if (!fs.existsSync(/* turbopackIgnore: true */ archivePath)) continue;
		try {
			const parsed = JSON.parse(
				fs.readFileSync(/* turbopackIgnore: true */ path.join(dir, d.name), "utf8"),
			) as BackupSnapshotMeta;
			if (parsed && parsed.id === id && typeof parsed.createdAt === "string") items.push(parsed);
		} catch {
			/* ignore corrupt metadata */
		}
	}
	items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
	return items;
}

function pruneOldBackups(dir: string, keepId: string): void {
	const metas = listBackupSnapshotsInDir(dir);
	if (metas.length <= MAX_STORED_BACKUPS) return;
	const sortedOldest = [...metas].reverse();
	const autoFirst = [
		...sortedOldest.filter((m) => m.reason !== "manual"),
		...sortedOldest.filter((m) => m.reason === "manual"),
	];
	let excess = metas.length - MAX_STORED_BACKUPS;
	for (const item of autoFirst) {
		if (excess <= 0) break;
		if (item.id === keepId) continue;
		try {
			fs.rmSync(/* turbopackIgnore: true */ path.join(dir, `${item.id}.tar.gz`), { force: true });
			fs.rmSync(/* turbopackIgnore: true */ path.join(dir, `${item.id}.meta.json`), { force: true });
			excess--;
		} catch {
			/* best-effort prune */
		}
	}
}

/**
 * Create a verified v2 `.tar.gz` profile snapshot containing a point-in-time `VACUUM INTO`
 * SQLite snapshot (`learnharness.db`) plus file-based managed domains and optional Study Library.
 * Excludes all secrets, WAL/SHM/journal sidecars, derived search indexes, and legacy v0.8 JSON dirs.
 */
export function createBackupSnapshotV2(options: {
	dataDir?: string;
	reason: BackupReason;
	label?: string;
	now?: Date;
	includeLibrary?: boolean;
	/** Test-only seam invoked right after the DB snapshot is taken and before file entries are packed. */
	onAfterDbSnapshotForTest?: () => void;
}): BackupSnapshotMeta {
	const dataDir = path.resolve(/* turbopackIgnore: true */ options.dataDir ?? PATHS.data);
	const now = options.now ?? new Date();
	const id = makeBackupId(options.reason, now);
	const includesLibrary = options.includeLibrary !== false;
	const dir = backupsDirFor(dataDir);
	fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true, mode: 0o700 });

	const tmpDbSnapshot = path.join(/* turbopackIgnore: true */ dir, `.snapshot-${randomUUID()}.db`);
	const archivePath = path.join(/* turbopackIgnore: true */ dir, `${id}.tar.gz`);
	const metaPath = path.join(/* turbopackIgnore: true */ dir, `${id}.meta.json`);
	const tempArchivePath = `${archivePath}.tmp-${randomUUID()}`;

	try {
		// Step 1: Capture atomic SQLite snapshot FIRST via VACUUM INTO so every file reference
		// recorded in the DB snapshot is already present on disk when we stream files below.
		createConsistentDbSnapshot(dataDir, tmpDbSnapshot);
		const dbSnapshotStat = fs.statSync(/* turbopackIgnore: true */ tmpDbSnapshot);
		const dbCounts = readDbCountsReadOnly(tmpDbSnapshot);
		const referencedAttachmentIds = collectReferencedAttachmentIdsFromDb(tmpDbSnapshot);

		options.onAfterDbSnapshotForTest?.();

		const { counts, addEntry } = createV2FileCounter(dbCounts);
		const fileChecksums: Record<string, string> = {};
		const packedAttachmentBinaries = new Map<string, Map<string, number>>();
		const packedAttachmentMeta = new Map<string, { filename: string; sizeBytes: number }>();
		let fileCount = 0;
		const manifest: BackupArchiveManifestAny = {
			formatVersion: BACKUP_ARCHIVE_FORMAT_VERSION_V2,
			createdAt: now.toISOString(),
			sourceOs: process.platform,
			reason: options.reason,
			...(options.label ? { label: options.label } : {}),
			counts,
			fileChecksums,
			includesLibrary,
		};

		function* profileEntries(): Generator<TarEntry> {
			const dbBytes = fs.readFileSync(/* turbopackIgnore: true */ tmpDbSnapshot);
			yield { path: APP_DB_ARCHIVE_PATH, bytes: dbBytes, mtimeMs: now.getTime() };
			yield* iterateManagedV2FileEntries(dataDir, dbBytes.length);
			if (includesLibrary) {
				for (const [file, bytes] of iterateLibraryArchive(dataDir, true, true, (size) => {
					if (size > resolveLibraryQuotaBytes()) throw new Error("Study Library exceeds its storage quota.");
				})) {
					yield { path: file, bytes };
				}
			}
		}

		function verifyAttachmentEntryOnExport(entry: TarEntry, digest: string): void {
			if (!entry.path.startsWith("attachments/")) return;
			const parts = entry.path.split("/");
			if (parts.length === 2 && parts[1]!.endsWith(".meta.json")) {
				const attId = parts[1]!.slice(0, -".meta.json".length);
				if (!isAttachmentSha256(attId)) {
					throw new Error(`Backup consistency error: invalid attachment metadata path ${entry.path}`);
				}
				const parsed = parseAttachmentMetaRecord(JSON.parse(entry.bytes.toString("utf8")));
				if (!parsed || parsed.id !== attId) {
					throw new Error(`Backup consistency error: invalid attachment metadata for ${attId}`);
				}
				packedAttachmentMeta.set(attId, { filename: parsed.filename, sizeBytes: parsed.sizeBytes });
				return;
			}
			if (parts.length === 3 && isAttachmentSha256(parts[1]!)) {
				const attId = parts[1]!;
				const filename = parts[2]!;
				if (filename === "meta.json") {
					const parsed = parseAttachmentMetaRecord(JSON.parse(entry.bytes.toString("utf8")));
					if (!parsed || parsed.id !== attId) {
						throw new Error(`Backup consistency error: invalid attachment metadata for ${attId}`);
					}
					packedAttachmentMeta.set(attId, { filename: parsed.filename, sizeBytes: parsed.sizeBytes });
					return;
				}
				if (digest !== attId) {
					throw new Error(
						`Backup consistency error: attachment ${attId} (${filename}) content was replaced or does not match its SHA-256 identity during export.`,
					);
				}
				let files = packedAttachmentBinaries.get(attId);
				if (!files) {
					files = new Map<string, number>();
					packedAttachmentBinaries.set(attId, files);
				}
				files.set(filename, entry.bytes.length);
			}
		}

		function verifyReferencedAttachmentsPacked(): void {
			for (const [attId, meta] of packedAttachmentMeta.entries()) {
				const files = packedAttachmentBinaries.get(attId);
				const actualSize = files?.get(meta.filename);
				if (actualSize === undefined || actualSize !== meta.sizeBytes) {
					throw new Error(
						`Backup consistency error: attachment ${attId} (${meta.filename}) binary is missing or changed size during export.`,
					);
				}
			}
			for (const attId of referencedAttachmentIds) {
				const files = packedAttachmentBinaries.get(attId);
				if (!files || files.size === 0) {
					throw new Error(
						`Backup consistency error: database snapshot references attachment ${attId}, which is missing or deleted before packing.`,
					);
				}
				const meta = packedAttachmentMeta.get(attId);
				if (meta && files.get(meta.filename) !== meta.sizeBytes) {
					throw new Error(
						`Backup consistency error: database snapshot references attachment ${attId} (${meta.filename}), which changed before packing.`,
					);
				}
			}
		}

		function* archiveEntries(): Generator<TarEntry> {
			for (const entry of profileEntries()) {
				if (++fileCount > MAX_SNAPSHOT_ENTRIES) {
					throw new Error("Backup exceeds the supported archive entry limit.");
				}
				const digest = sha256Hex(entry.bytes);
				verifyAttachmentEntryOnExport(entry, digest);
				addEntry(entry.path, entry.bytes.length, entry.bytes);
				fileChecksums[entry.path] = digest;
				yield entry;
			}
			verifyReferencedAttachmentsPacked();
			yield {
				path: MANIFEST_FILENAME,
				bytes: Buffer.from(`${JSON.stringify(manifest, null, "\t")}\n`, "utf8"),
				mtimeMs: now.getTime(),
			};
		}

		if (dbSnapshotStat.size > MAX_CORE_SNAPSHOT_BYTES) {
			throw new Error("Database snapshot exceeds the 256 MiB limit for profile data outside Study Library.");
		}

		const sizeBytes = writeTarGzFile(tempArchivePath, archiveEntries());
		const meta: BackupSnapshotMeta = {
			id,
			createdAt: manifest.createdAt,
			reason: options.reason,
			...(options.label ? { label: options.label } : {}),
			sizeBytes,
			counts,
			fileCount,
			includesLibrary,
		};

		renameRetryingSync(/* turbopackIgnore: true */ tempArchivePath, /* turbopackIgnore: true */ archivePath, false);
		try {
			writeFileAtomicSync(metaPath, `${JSON.stringify(meta, null, "\t")}\n`, { mode: 0o600 });
		} catch (err) {
			fs.rmSync(/* turbopackIgnore: true */ archivePath, { force: true });
			throw err;
		}
		pruneOldBackups(dir, id);
		return meta;
	} finally {
		removeFileQuietly(tmpDbSnapshot);
		removeSqliteSidecars(tmpDbSnapshot);
		fs.rmSync(/* turbopackIgnore: true */ tempArchivePath, { force: true });
	}
}

/**
 * Serialized async v2 backup export: coordinates with all SQLite & Library async work queues
 * so in-process multi-step writes finish cleanly before the consistent snapshot boundary.
 */
export async function createBackupSnapshotV2Async(options: {
	dataDir?: string;
	reason: BackupReason;
	label?: string;
	now?: Date;
	includeLibrary?: boolean;
	onAfterDbSnapshotForTest?: () => void;
}): Promise<BackupSnapshotMeta> {
	return enqueueNamedSerialWork("backup", () =>
		enqueueLibraryWork(() =>
			enqueueSqliteGoalWork(() =>
				enqueueSqliteLearnerWork(() =>
					enqueueSqliteExamSimWork(() => enqueueSqliteActivityWork(() => createBackupSnapshotV2(options))),
				),
			),
		),
	);
}

/**
 * Roll back an interrupted v2 replace-restore using `.replace-journal.json`.
 * Always closes any cached SQLite handle and deletes stray `-wal`/`-shm`/`-journal`
 * sidecars before restoring original targets so old and new profile states can never mix.
 */
export function rollBackReplaceV2(targetDir: string, rollbackDir: string, journalPath: string): void {
	const resolvedTarget = path.resolve(/* turbopackIgnore: true */ targetDir);
	closeAppDb(resolvedTarget);

	const journal = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ journalPath, "utf8")) as {
		targets?: unknown;
		originals?: unknown;
	};
	const rawTargets = journal?.targets;
	const rawOriginals = journal?.originals;
	if (
		!Array.isArray(rawTargets) ||
		!Array.isArray(rawOriginals) ||
		!rawTargets.every((item): item is string => typeof item === "string" && V2_RESTORE_TARGETS.includes(item)) ||
		!rawOriginals.every((item): item is string => typeof item === "string" && rawTargets.includes(item))
	) {
		throw new Error("Invalid backup restore journal.");
	}
	const targets: string[] = rawTargets;
	const originals = new Set<string>(rawOriginals);

	removeSqliteSidecars(resolveAppDbPath(resolvedTarget));
	for (const derived of V2_DERIVED_CLEANUP_FILES) {
		const derivedPath = path.join(/* turbopackIgnore: true */ resolvedTarget, derived);
		removeFileQuietly(derivedPath);
		removeSqliteSidecars(derivedPath);
	}

	for (const item of targets) {
		const live = path.join(/* turbopackIgnore: true */ resolvedTarget, item);
		const saved = path.join(/* turbopackIgnore: true */ rollbackDir, item);
		const hasSaved = fs.lstatSync(/* turbopackIgnore: true */ saved, { throwIfNoEntry: false }) !== undefined;
		if (originals.has(item) && !hasSaved) {
			if (!fs.lstatSync(/* turbopackIgnore: true */ live, { throwIfNoEntry: false })) {
				throw new Error(`Backup rollback could not locate the original ${item}.`);
			}
			continue;
		}
		fs.rmSync(/* turbopackIgnore: true */ live, { recursive: true, force: true });
		if (hasSaved) {
			renameRetryingSync(/* turbopackIgnore: true */ saved, /* turbopackIgnore: true */ live, false);
		}
	}

	removeSqliteSidecars(resolveAppDbPath(resolvedTarget));
	fs.unlinkSync(/* turbopackIgnore: true */ journalPath);
}

/**
 * Recover any interrupted v2 replace-restore on startup BEFORE opening `learnharness.db`.
 */
export function recoverInterruptedBackupRestoreV2(targetDir: string): void {
	const resolvedTarget = path.resolve(/* turbopackIgnore: true */ targetDir);
	if (!fs.existsSync(/* turbopackIgnore: true */ resolvedTarget)) return;
	for (const entry of fs.readdirSync(/* turbopackIgnore: true */ resolvedTarget, { withFileTypes: true })) {
		const match = RESTORE_ROLLBACK_RE.exec(entry.name);
		if (!match || !entry.isDirectory()) continue;
		const rollbackDir = path.join(/* turbopackIgnore: true */ resolvedTarget, entry.name);
		const journalPath = path.join(/* turbopackIgnore: true */ rollbackDir, ".replace-journal.json");
		if (!fs.existsSync(/* turbopackIgnore: true */ journalPath)) continue;
		const stageDir = path.join(/* turbopackIgnore: true */ resolvedTarget, `.restore-stage-${match[1]}`);
		rollBackReplaceV2(resolvedTarget, rollbackDir, journalPath);
		fs.rmSync(/* turbopackIgnore: true */ rollbackDir, { recursive: true, force: true });
		fs.rmSync(/* turbopackIgnore: true */ stageDir, { recursive: true, force: true });
	}
}

function validateStagedArchiveForV2Restore(staged: readonly StagedTarEntryMeta[]): {
	formatVersion: 1 | 2;
	dataEntries: StagedTarEntryMeta[];
	warnings: string[];
	manifest: BackupArchiveManifestAny | null;
} {
	const warnings: string[] = [];
	const manifestMeta = staged.find((e) => e.path === MANIFEST_FILENAME);
	let manifest: BackupArchiveManifestAny | null = null;
	if (manifestMeta) {
		try {
			const parsed = JSON.parse(
				fs.readFileSync(/* turbopackIgnore: true */ manifestMeta.diskPath, "utf8"),
			) as BackupArchiveManifestAny;
			if (
				!parsed ||
				typeof parsed !== "object" ||
				(parsed.formatVersion !== BACKUP_ARCHIVE_FORMAT_VERSION_V1 &&
					parsed.formatVersion !== BACKUP_ARCHIVE_FORMAT_VERSION_V2)
			) {
				throw new Error(`Unsupported backup archive format version: ${String(parsed?.formatVersion)}`);
			}
			manifest = parsed;
		} catch (err) {
			throw new Error(`Invalid backup manifest: ${err instanceof Error ? err.message : String(err)}`);
		}
	} else {
		warnings.push("Backup archive did not include a manifest checksum file; validating staged entries directly.");
	}

	const hasDbEntry = staged.some((e) => e.path === APP_DB_ARCHIVE_PATH);
	let formatVersion: 1 | 2;
	if (manifest) {
		formatVersion = manifest.formatVersion as 1 | 2;
		if (formatVersion === BACKUP_ARCHIVE_FORMAT_VERSION_V2 && !hasDbEntry) {
			throw new Error("Backup archive formatVersion 2 is missing learnharness.db.");
		}
		if (formatVersion === BACKUP_ARCHIVE_FORMAT_VERSION_V1 && hasDbEntry) {
			throw new Error("Inconsistent backup archive: formatVersion 1 must not contain learnharness.db.");
		}
	} else {
		formatVersion = hasDbEntry ? BACKUP_ARCHIVE_FORMAT_VERSION_V2 : BACKUP_ARCHIVE_FORMAT_VERSION_V1;
	}

	const isAllowed = formatVersion === BACKUP_ARCHIVE_FORMAT_VERSION_V2 ? isAllowedV2RestorePath : isAllowedV1RestorePath;
	const dataEntries: StagedTarEntryMeta[] = [];
	const byPath = new Map<string, StagedTarEntryMeta>();

	for (const entry of staged) {
		if (entry.path === MANIFEST_FILENAME) continue;
		if (!isAllowed(entry.path)) {
			warnings.push(`Skipped disallowed entry: ${entry.path}`);
			// Delete disallowed file from staging so it can never accidentally move into targetDir
			removeFileQuietly(entry.diskPath);
			continue;
		}
		if (entry.path.startsWith("attachments/")) {
			const parts = entry.path.split("/");
			if (parts.length === 2 && parts[1]!.endsWith(".meta.json")) {
				const attId = parts[1]!.slice(0, -".meta.json".length);
				if (!isAttachmentSha256(attId)) {
					throw new Error(`Invalid attachment path in backup: ${entry.path}`);
				}
				try {
					const parsed = parseAttachmentMetaRecord(
						JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ entry.diskPath, "utf8")),
					);
					if (!parsed || parsed.id !== attId) throw new Error("invalid metadata");
				} catch {
					throw new Error(`Invalid attachment metadata in backup: ${entry.path}`);
				}
			} else if (parts.length === 3 && isAttachmentSha256(parts[1] ?? "")) {
				if (parts[2] === "meta.json") {
					try {
						const parsed = parseAttachmentMetaRecord(
							JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ entry.diskPath, "utf8")),
						);
						if (!parsed || parsed.id !== parts[1]) throw new Error("invalid metadata");
					} catch {
						throw new Error(`Invalid attachment metadata in backup: ${entry.path}`);
					}
				}
			} else {
				throw new Error(`Invalid attachment path in backup: ${entry.path}`);
			}
		}
		dataEntries.push(entry);
		byPath.set(entry.path, entry);
	}

	if (manifest) {
		if (typeof manifest.includesLibrary === "boolean" && manifest.includesLibrary !== byPath.has(LIBRARY_ARCHIVE_CATALOG)) {
			throw new Error("Backup manifest and Study Library contents do not match.");
		}
		if (manifest.fileChecksums && typeof manifest.fileChecksums === "object") {
			for (const [relPath, expectedHash] of Object.entries(manifest.fileChecksums)) {
				const entry = byPath.get(relPath);
				if (!entry) throw new Error(`Backup integrity check failed: missing file ${relPath}`);
				if (entry.sha256 !== expectedHash) {
					throw new Error(`Backup integrity check failed: checksum mismatch for ${relPath}`);
				}
			}
		}
	}

	return { formatVersion, dataEntries, warnings, manifest };
}

function computeRestoredCounts(stagedDbPath: string, dataEntries: readonly StagedTarEntryMeta[]): BackupCounts {
	const dbCounts = readDbCountsReadOnly(stagedDbPath);
	const { counts, addEntry } = createV2FileCounter(dbCounts);
	for (const entry of dataEntries) {
		if (
			entry.path === LIBRARY_ARCHIVE_CATALOG ||
			entry.path === "graph/nodes.jsonl" ||
			entry.path === "graph/chains.jsonl" ||
			entry.path === "core-plugin-data/flashcards/flashcards.json"
		) {
			addEntry(entry.path, entry.size, fs.readFileSync(/* turbopackIgnore: true */ entry.diskPath));
		} else if (entry.path !== APP_DB_ARCHIVE_PATH) {
			addEntry(entry.path, entry.size);
		}
	}
	counts.coreBytes = (counts.coreBytes ?? 0) + fs.statSync(/* turbopackIgnore: true */ stagedDbPath).size;
	return counts;
}

/**
 * Streaming, crash-safe Replace-Restore of a v2 SQLite backup OR a v0.8 (v1) legacy JSON backup.
 *
 * - Constant-memory `.tar.gz` extraction to `.restore-stage-<uuid>` (preserves 2 GiB Study Library budget).
 * - v1 archives are converted inside staging via M0-05 `migrateLegacyProfileToSqlite()` (strict validation;
 *   any corrupt JSON/JSONL or unsupported version aborts cleanly before live data is touched).
 * - Journaled swap moves live targets (including flushed single-file `learnharness.db`) into
 *   `.restore-rollback-<uuid>` BEFORE moving staged DB and files into place.
 * - Crash at ANY point before journal deletion recovers to 100% consistent old state via
 *   `recoverInterruptedBackupRestoreV2()`.
 */
export async function restoreFromArchiveSourceV2Async(options: {
	source: string | Buffer;
	targetDir?: string;
	mode: BackupRestoreMode;
	dryRun: boolean;
	safetyReason: BackupReason;
	safetyLabel?: string;
	maxTotalBytes?: number;
	maxEntries?: number;
	/** Test-only fault-injection seam fired right AFTER learnharness.db is swapped and BEFORE files are swapped. */
	onAfterDbSwapForTest?: () => void;
	/** Test-only fault-injection seam fired right after all files are swapped and BEFORE journal commit. */
	onBeforeCommitForTest?: () => void;
}): Promise<BackupImportPreview> {
	if (options.mode === "merge") {
		throw new Error("SQLite backup merge restore is deferred to M0-06b (only replace mode is supported in M0-06a).");
	}
	if (!options.dryRun) {
		if (v2RestoreInFlight) {
			throw new BackupConflictError("Another backup restore or import is already in progress.");
		}
		assertNoActiveWorkForRestore();
	}

	const targetDir = path.resolve(/* turbopackIgnore: true */ options.targetDir ?? PATHS.data);

	const runGuarded = async (): Promise<BackupImportPreview> => {
		if (!options.dryRun) recoverInterruptedBackupRestoreV2(targetDir);
		const restoreId = randomUUID();
		const stageDir = path.join(/* turbopackIgnore: true */ targetDir, `.restore-stage-${restoreId}`);
		const rollbackDir = path.join(/* turbopackIgnore: true */ targetDir, `.restore-rollback-${restoreId}`);
		const journalPath = path.join(/* turbopackIgnore: true */ rollbackDir, ".replace-journal.json");
		fs.mkdirSync(/* turbopackIgnore: true */ targetDir, { recursive: true });

		try {
			const maxTotalBytes = options.maxTotalBytes ?? resolveLibraryQuotaBytes() + MAX_CORE_SNAPSHOT_BYTES;
			const staged = await extractTarGzToDir(options.source, stageDir, {
				maxTotalBytes,
				maxEntries: options.maxEntries ?? 100_000,
			});
			if (!options.dryRun) assertNoActiveWorkForRestore();

			const { formatVersion, dataEntries, warnings } = validateStagedArchiveForV2Restore(staged);
			const libraryEntries = new Map(
				dataEntries.filter((e) => e.path.startsWith("library/")).map((e) => [e.path, e.diskPath]),
			);
			const hasLibrary = libraryEntries.has(LIBRARY_ARCHIVE_CATALOG);
			if (!hasLibrary) {
				warnings.push("This backup excludes Study Library. The current Library will be kept.");
			}

			const library = planLibraryRestore(libraryEntries, targetDir, "replace", !options.dryRun);

			// Prepare & strictly verify <stageDir>/learnharness.db BEFORE touching live targetDir!
			const stagedDbPath = resolveAppDbPath(stageDir);
			if (formatVersion === BACKUP_ARCHIVE_FORMAT_VERSION_V1) {
				if (hasLegacyJsonData(stageDir)) {
					migrateLegacyProfileToSqlite(stageDir);
				} else {
					createEmptyStandaloneDb(stagedDbPath);
				}
			}
			verifyStagedSqliteDb(stagedDbPath);

			const counts = computeRestoredCounts(stagedDbPath, dataEntries);
			const nowIso = new Date().toISOString();

			if (options.dryRun) {
				return {
					dryRun: true,
					mode: "replace",
					counts,
					chatsCreated: counts.chats,
					chatsUpdated: 0,
					chatsSkipped: 0,
					attachmentsIngested: counts.attachments,
					graphNodesAdded: counts.graphNodes,
					graphChainsAdded: counts.graphChains,
					flashcardsRestored: counts.flashcards,
					bytesWritten: 0,
					warnings,
				};
			}

			// Capture verified pre-restore v2 safety snapshot of live targetDir BEFORE mutating anything.
			const safetyBackup = createBackupSnapshotV2({
				dataDir: targetDir,
				reason: options.safetyReason,
				label: options.safetyLabel ?? `Before replace restore (${nowIso})`,
			});

			// Checkpoint WAL, exit WAL mode, and release all handles on live learnharness.db before moving it.
			closeAndFlushLiveDb(targetDir);

			// Sanitize settings.json inside staging before touching live files.
			const stagedSettings = dataEntries.find((e) => e.path === "settings.json");
			if (stagedSettings) {
				try {
					const parsed = sanitizeUserSettings(
						JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ stagedSettings.diskPath, "utf8")),
					);
					if (parsed) {
						if (parsed.agent?.fileAccess) {
							const { settings: sanitizedAccess } = sanitizeFileAccessSettingsForPlatform(
								parsed.agent.fileAccess,
								process.platform,
							);
							parsed.agent = { ...parsed.agent, fileAccess: sanitizedAccess };
						}
						writeFileAtomicSync(stagedSettings.diskPath, `${JSON.stringify(parsed, null, "\t")}\n`, {
							allowInPlaceFallback: true,
						});
					}
				} catch {
					/* fall through to raw staged bytes */
				}
			}

			// Phase 1: Journal & move existing managed live targets into sibling rollbackDir.
			fs.mkdirSync(/* turbopackIgnore: true */ rollbackDir, { recursive: true });
			const targets = V2_RESTORE_TARGETS.filter((item) => item !== "library" || hasLibrary);
			const originals = targets.filter((item) =>
				fs.lstatSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ targetDir, item), {
					throwIfNoEntry: false,
				}),
			);
			writeFileAtomicSync(journalPath, JSON.stringify({ version: 2, targets, originals }));

			try {
				for (const item of originals) {
					const live = path.join(/* turbopackIgnore: true */ targetDir, item);
					const saved = path.join(/* turbopackIgnore: true */ rollbackDir, item);
					renameRetryingSync(/* turbopackIgnore: true */ live, /* turbopackIgnore: true */ saved, false);
				}

				// Clear any leftover WAL/SHM sidecars and rebuildable derived search indexes before placing new DB/files.
				removeSqliteSidecars(resolveAppDbPath(targetDir));
				for (const derived of V2_DERIVED_CLEANUP_FILES) {
					const derivedPath = path.join(/* turbopackIgnore: true */ targetDir, derived);
					removeFileQuietly(derivedPath);
					removeSqliteSidecars(derivedPath);
				}

				// Phase 2a: Move verified standalone learnharness.db into live targetDir.
				renameRetryingSync(
					/* turbopackIgnore: true */ stagedDbPath,
					/* turbopackIgnore: true */ resolveAppDbPath(targetDir),
					false,
				);

				options.onAfterDbSwapForTest?.();

				// Phase 2b: Move file-based managed dirs and files (never legacy v0.8 JSON dirs!) with zero extra RAM copy.
				for (const topDir of V2_FILE_MANAGED_TOP_DIRS) {
					const src = path.join(/* turbopackIgnore: true */ stageDir, topDir);
					if (fs.existsSync(/* turbopackIgnore: true */ src)) {
						renameRetryingSync(
							/* turbopackIgnore: true */ src,
							/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ targetDir, topDir),
							false,
						);
					}
				}
				for (const topFile of V2_FILE_MANAGED_TOP_FILES) {
					const src = path.join(/* turbopackIgnore: true */ stageDir, topFile);
					if (fs.existsSync(/* turbopackIgnore: true */ src)) {
						renameRetryingSync(
							/* turbopackIgnore: true */ src,
							/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ targetDir, topFile),
							false,
						);
					}
				}

				// Phase 2c: Reconstruct Study Library directly from staged files via rename (constant RAM!).
				if (library) {
					const libRoot = path.join(/* turbopackIgnore: true */ targetDir, "library");
					const libFilesRoot = path.join(/* turbopackIgnore: true */ libRoot, "files");
					fs.mkdirSync(/* turbopackIgnore: true */ libFilesRoot, { recursive: true });
					for (const item of library.catalog.entries) {
						const dest = path.resolve(/* turbopackIgnore: true */ libFilesRoot, ...item.relPath.split("/"));
						if (!dest.startsWith(`${libFilesRoot}${path.sep}`)) {
							throw new Error(`Unsafe library path in backup: ${item.relPath}`);
						}
						if (item.kind === "folder") {
							fs.mkdirSync(/* turbopackIgnore: true */ dest, { recursive: true });
						} else {
							const stagedFile = path.join(/* turbopackIgnore: true */ stageDir, "library", "files", item.id);
							if (!fs.existsSync(/* turbopackIgnore: true */ stagedFile)) {
								throw new Error(`Missing Study Library file in backup: ${item.id}`);
							}
							fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dest), { recursive: true });
							renameRetryingSync(/* turbopackIgnore: true */ stagedFile, /* turbopackIgnore: true */ dest, false);
						}
					}
					renameRetryingSync(
						/* turbopackIgnore: true */ libraryEntries.get(LIBRARY_ARCHIVE_CATALOG)!,
						/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ libRoot, "catalog.json"),
						false,
					);
				}

				let bytesWritten = fs.statSync(/* turbopackIgnore: true */ resolveAppDbPath(targetDir)).size;
				for (const e of dataEntries) {
					if (e.path !== APP_DB_ARCHIVE_PATH) bytesWritten += e.size;
				}

				options.onBeforeCommitForTest?.();

				// Commit point: deleting the journal atomically finalizes the replace-restore.
				fs.unlinkSync(/* turbopackIgnore: true */ journalPath);

				return {
					dryRun: false,
					mode: "replace",
					safetyBackup,
					counts,
					chatsCreated: counts.chats,
					chatsUpdated: 0,
					chatsSkipped: 0,
					attachmentsIngested: counts.attachments,
					graphNodesAdded: counts.graphNodes,
					graphChainsAdded: counts.graphChains,
					flashcardsRestored: counts.flashcards,
					bytesWritten,
					warnings,
				};
			} catch (swapErr) {
				rollBackReplaceV2(targetDir, rollbackDir, journalPath);
				throw swapErr;
			}
		} finally {
			if (!fs.existsSync(/* turbopackIgnore: true */ journalPath)) {
				try {
					fs.rmSync(/* turbopackIgnore: true */ stageDir, { recursive: true, force: true });
				} catch {
					/* ignore */
				}
				try {
					fs.rmSync(/* turbopackIgnore: true */ rollbackDir, { recursive: true, force: true });
				} catch {
					/* ignore */
				}
			}
		}
	};

	if (options.dryRun) {
		return runGuarded();
	}

	v2RestoreInFlight = true;
	try {
		return await enqueueNamedSerialWork("backup", () =>
			enqueueLibraryWork(() =>
				enqueueSqliteGoalWork(() =>
					enqueueSqliteLearnerWork(() =>
						enqueueSqliteExamSimWork(() => enqueueSqliteActivityWork(runGuarded)),
					),
				),
			),
		);
	} finally {
		v2RestoreInFlight = false;
	}
}

export async function restoreBackupSnapshotV2Async(options: {
	id: string;
	mode?: BackupRestoreMode;
	dryRun?: boolean;
	dataDir?: string;
	onAfterDbSwapForTest?: () => void;
	onBeforeCommitForTest?: () => void;
}): Promise<BackupImportPreview> {
	const dataDir = path.resolve(/* turbopackIgnore: true */ options.dataDir ?? PATHS.data);
	if (!isValidBackupId(options.id)) throw new Error(`Backup snapshot "${options.id}" was not found.`);
	const dir = backupsDirFor(dataDir);
	const archivePath = path.join(/* turbopackIgnore: true */ dir, `${options.id}.tar.gz`);
	const metaPath = path.join(/* turbopackIgnore: true */ dir, `${options.id}.meta.json`);
	if (!fs.existsSync(/* turbopackIgnore: true */ archivePath) || !fs.existsSync(/* turbopackIgnore: true */ metaPath)) {
		throw new Error(`Backup snapshot "${options.id}" was not found.`);
	}
	const meta = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ metaPath, "utf8")) as BackupSnapshotMeta;
	const legacyLimit = MAX_CORE_SNAPSHOT_BYTES;
	const totalBytes = (meta.counts.libraryBytes ?? 0) + (meta.counts.coreBytes ?? 0);
	return restoreFromArchiveSourceV2Async({
		source: archivePath,
		targetDir: dataDir,
		mode: options.mode ?? "replace",
		dryRun: options.dryRun ?? false,
		safetyReason: "pre-restore",
		safetyLabel: `Auto safety backup before restoring ${options.id}`,
		maxTotalBytes: Math.max(
			legacyLimit,
			Math.min(totalBytes + 16 * 1024 * 1024, resolveLibraryQuotaBytes() + legacyLimit),
		),
		maxEntries: Math.max(20_000, meta.fileCount + 1),
		onAfterDbSwapForTest: options.onAfterDbSwapForTest,
		onBeforeCommitForTest: options.onBeforeCommitForTest,
	});
}
