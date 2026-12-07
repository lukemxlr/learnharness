/**
 * Crash-safe v2 SQLite backup restore recovery primitives.
 *
 * Strictly decoupled from `backups.ts`, `backups-v2.ts`, `backup-guards.ts`,
 * `stores.ts`, and `learner-memory.ts` so boot-time recovery can run before
 * the store/runtime graph is loaded. Only Node built-ins and the SQLite
 * storage primitives are imported here.
 */

import fs from "node:fs";
import path from "node:path";
import { renameRetryingSync } from "../store/atomic-write.ts";
import { closeAppDb, resolveAppDbPath } from "../store/sqlite/db.ts";
import { isValidExclusiveToken, withExclusiveProfileLockSync } from "../store/sqlite/profile-lock.ts";

export const APP_DB_ARCHIVE_PATH = "learnharness.db";
export const BACKUPS_SUBDIR = ".backups";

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
export const LEGACY_V1_MIGRATED_TOP_DIRS = new Set(["chats", "jobs", "learner", "goals", "exams-sim"]);
export const LEGACY_V1_MIGRATED_TOP_FILES = new Set(["activity-index.json"]);

/** Rebuildable derived search index files cleared during replace-restore (never backed up). */
export const V2_DERIVED_CLEANUP_FILES = ["search.db", "library-search.db"] as const;

export const V2_RESTORE_TARGETS: readonly string[] = [
	APP_DB_ARCHIVE_PATH,
	...V2_FILE_MANAGED_TOP_DIRS,
	...V2_FILE_MANAGED_TOP_FILES,
	...LEGACY_V1_MIGRATED_TOP_DIRS,
	...LEGACY_V1_MIGRATED_TOP_FILES,
	"library",
];

export const RESTORE_ROLLBACK_RE = /^\.restore-rollback-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
export const RESTORE_STAGE_RE = /^\.restore-stage-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
export const RESTORE_TRANSFER_RE = /^\.restore-transfer-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tar\.gz$/;
export const BACKUP_TMP_SNAPSHOT_RE = /^\.snapshot-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.db(?:-(?:wal|shm|journal))?$/;
export const BACKUP_TMP_ARCHIVE_RE = /\.tmp-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const JOURNAL_TMP_PREFIX = ".replace-journal.json.tmp-";
export const RESTORE_COMMITTED_MARKER = ".restore-committed";

export type V2RestoreJournalPhase = "pre_db_swap" | "db_swapped";

const SQLITE_DB_MAGIC = Buffer.from("SQLite format 3\0", "ascii");
const SQLITE_WAL_MAGIC_LE = 0x377f0682;
const SQLITE_WAL_MAGIC_BE = 0x377f0683;
const SQLITE_WAL_FORMAT_VERSION = 3007000;

function backupsDirFor(dataDir: string): string {
	return path.join(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ dataDir), BACKUPS_SUBDIR);
}

export function removeFileQuietly(filePath: string): void {
	try {
		fs.unlinkSync(/* turbopackIgnore: true */ filePath);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
	}
}

export function removeSqliteSidecars(dbPath: string): void {
	removeFileQuietly(`${dbPath}-wal`);
	removeFileQuietly(`${dbPath}-shm`);
	removeFileQuietly(`${dbPath}-journal`);
}

export function readSqliteDbPageSize(dbPath: string): number {
	const fd = fs.openSync(/* turbopackIgnore: true */ dbPath, "r");
	try {
		const header = Buffer.alloc(100);
		const bytesRead = fs.readSync(fd, header, 0, 100, 0);
		if (bytesRead < 100 || !header.subarray(0, 16).equals(SQLITE_DB_MAGIC)) {
			throw new Error(`Inconsistent WAL recovery state: "${dbPath}" is not a valid SQLite database file.`);
		}
		const rawPageSize = header.readUInt16BE(16);
		return rawPageSize === 1 ? 65536 : rawPageSize;
	} finally {
		fs.closeSync(fd);
	}
}

export function validateWalMatchesSqliteDb(dbPath: string, walPath: string): void {
	const dbPageSize = readSqliteDbPageSize(dbPath);
	const fd = fs.openSync(/* turbopackIgnore: true */ walPath, "r");
	try {
		const header = Buffer.alloc(32);
		const bytesRead = fs.readSync(fd, header, 0, 32, 0);
		if (bytesRead < 32) {
			throw new Error(
				`Inconsistent WAL recovery state: "${walPath}" is truncated (${bytesRead} bytes); refusing to delete WAL on suspicion.`,
			);
		}
		const magic = header.readUInt32BE(0);
		const version = header.readUInt32BE(4);
		const walPageSize = header.readUInt32BE(8);
		if ((magic !== SQLITE_WAL_MAGIC_LE && magic !== SQLITE_WAL_MAGIC_BE) || version !== SQLITE_WAL_FORMAT_VERSION) {
			throw new Error(
				`Inconsistent WAL recovery state: "${walPath}" does not have a valid SQLite WAL header; refusing to delete WAL on suspicion.`,
			);
		}
		if (walPageSize !== dbPageSize) {
			throw new Error(
				`Inconsistent WAL recovery state: WAL page size (${walPageSize}) mismatches original DB page size (${dbPageSize}); refusing to delete WAL on suspicion.`,
			);
		}
	} finally {
		fs.closeSync(fd);
	}
}

/**
 * Roll back an interrupted v2 replace/merge restore using `.replace-journal.json`.
 * Derives WAL preservation strictly from the persisted journal `phase` and actual on-disk state
 * (never from in-memory state of a crashed process), keeping a matching WAL with its original DB
 * on pre-DB-swap aborts and aborting clearly without deleting files if disk state is contradictory.
 */
export function rollBackReplaceV2(
	targetDir: string,
	rollbackDir: string,
	journalPath: string,
	exclusiveToken?: symbol,
): void {
	const resolvedTarget = path.resolve(/* turbopackIgnore: true */ targetDir);
	closeAppDb(resolvedTarget);

	const journal = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ journalPath, "utf8")) as {
		targets?: unknown;
		originals?: unknown;
		phase?: unknown;
	};
	const rawTargets = journal?.targets;
	const rawOriginals = journal?.originals;
	const rawPhase = journal?.phase;
	if (
		!Array.isArray(rawTargets) ||
		!Array.isArray(rawOriginals) ||
		!rawTargets.every((item): item is string => typeof item === "string" && V2_RESTORE_TARGETS.includes(item)) ||
		!rawOriginals.every((item): item is string => typeof item === "string" && rawTargets.includes(item)) ||
		(rawPhase !== undefined && rawPhase !== "pre_db_swap" && rawPhase !== "db_swapped")
	) {
		throw new Error("Invalid backup restore journal.");
	}
	const targets: string[] = rawTargets;
	const originals = new Set<string>(rawOriginals);
	const phase = rawPhase as V2RestoreJournalPhase | undefined;

	const liveDbPath = resolveAppDbPath(resolvedTarget);
	const savedDbPath = path.join(/* turbopackIgnore: true */ rollbackDir, APP_DB_ARCHIVE_PATH);
	const hasLiveDb = fs.lstatSync(/* turbopackIgnore: true */ liveDbPath, { throwIfNoEntry: false }) !== undefined;
	const hasSavedDb = fs.lstatSync(/* turbopackIgnore: true */ savedDbPath, { throwIfNoEntry: false }) !== undefined;
	const liveWalPath = `${liveDbPath}-wal`;
	const liveWalStat = fs.statSync(/* turbopackIgnore: true */ liveWalPath, { throwIfNoEntry: false });
	const hasNonEmptyWal = Boolean(liveWalStat && liveWalStat.size > 0);
	const hadOriginalDb = originals.has(APP_DB_ARCHIVE_PATH);

	let preserveTargetWal = false;
	if (phase === "pre_db_swap") {
		if (hadOriginalDb && hasSavedDb && hasLiveDb) {
			throw new Error(
				"Contradictory restore recovery state: journal phase is pre_db_swap, but both live and rollback learnharness.db exist on disk; refusing to delete files on suspicion.",
			);
		}
		if (!hadOriginalDb && (hasLiveDb || hasNonEmptyWal)) {
			throw new Error(
				"Contradictory restore recovery state: journal phase is pre_db_swap with no original DB, but learnharness.db or non-empty WAL exists on disk; refusing to delete files on suspicion.",
			);
		}
		if (hadOriginalDb && !hasSavedDb && !hasLiveDb) {
			throw new Error(`Backup rollback could not locate the original ${APP_DB_ARCHIVE_PATH}.`);
		}
		if (hasNonEmptyWal) {
			const originalDbPath = hasSavedDb ? savedDbPath : liveDbPath;
			validateWalMatchesSqliteDb(originalDbPath, liveWalPath);
		}
		preserveTargetWal = true;
	} else if (phase === undefined && hasNonEmptyWal) {
		throw new Error(
			"Ambiguous restore recovery state: restore journal lacks persisted phase while a non-empty learnharness.db-wal exists on disk; refusing to delete WAL on suspicion.",
		);
	}

	if (!preserveTargetWal) {
		removeSqliteSidecars(liveDbPath);
	}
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
			renameRetryingSync(/* turbopackIgnore: true */ saved, /* turbopackIgnore: true */ live, false, exclusiveToken);
		}
	}

	if (!preserveTargetWal) {
		removeSqliteSidecars(liveDbPath);
	}
	fs.unlinkSync(/* turbopackIgnore: true */ journalPath);
}

export function removeCommittedRollbackDir(rollbackDir: string): void {
	if (!fs.existsSync(/* turbopackIgnore: true */ rollbackDir)) return;
	const markerPath = path.join(/* turbopackIgnore: true */ rollbackDir, RESTORE_COMMITTED_MARKER);
	for (const entry of fs.readdirSync(/* turbopackIgnore: true */ rollbackDir, { withFileTypes: true })) {
		if (entry.name === RESTORE_COMMITTED_MARKER) continue;
		fs.rmSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ rollbackDir, entry.name), {
			recursive: true,
			force: true,
		});
	}
	if (fs.existsSync(/* turbopackIgnore: true */ markerPath)) {
		fs.rmSync(/* turbopackIgnore: true */ markerPath, { force: true });
	}
	fs.rmdirSync(/* turbopackIgnore: true */ rollbackDir, { maxRetries: 3, retryDelay: 50 });
}

/**
 * Recover any interrupted v2 replace-restore on startup BEFORE opening `learnharness.db`.
 */
export function recoverInterruptedBackupRestoreV2(targetDir: string, exclusiveToken?: symbol): void {
	const resolvedTarget = path.resolve(/* turbopackIgnore: true */ targetDir);
	if (!fs.existsSync(/* turbopackIgnore: true */ resolvedTarget)) return;

	const run = (activeToken?: symbol) => {
		// Step 1: Roll back any interrupted swap with an active `.replace-journal.json` FIRST.
		// Contradictory journal/WAL states throw immediately without touching any files.
		for (const entry of fs.readdirSync(/* turbopackIgnore: true */ resolvedTarget, { withFileTypes: true })) {
			const match = RESTORE_ROLLBACK_RE.exec(entry.name);
			if (!match || !entry.isDirectory()) continue;
			const rollbackDir = path.join(/* turbopackIgnore: true */ resolvedTarget, entry.name);
			const journalPath = path.join(/* turbopackIgnore: true */ rollbackDir, ".replace-journal.json");
			if (!fs.existsSync(/* turbopackIgnore: true */ journalPath)) continue;
			const stageDir = path.join(/* turbopackIgnore: true */ resolvedTarget, `.restore-stage-${match[1]}`);
			rollBackReplaceV2(resolvedTarget, rollbackDir, journalPath, activeToken);
			fs.rmSync(/* turbopackIgnore: true */ rollbackDir, { recursive: true, force: true });
			fs.rmSync(/* turbopackIgnore: true */ stageDir, { recursive: true, force: true });
		}

		// Step 2: Validate all remaining unjournaled rollback dirs BEFORE deleting any staging/rollback
		// dirs so a contradictory state never deletes artifacts on suspicion.
		const safeOrphanRollbacks: string[] = [];
		const orphanStageDirs: string[] = [];
		const orphanTransfers: string[] = [];
		for (const entry of fs.readdirSync(/* turbopackIgnore: true */ resolvedTarget, { withFileTypes: true })) {
			if (entry.isFile() && RESTORE_TRANSFER_RE.test(entry.name)) {
				orphanTransfers.push(path.join(/* turbopackIgnore: true */ resolvedTarget, entry.name));
				continue;
			}
			if (entry.isDirectory() && RESTORE_STAGE_RE.test(entry.name)) {
				orphanStageDirs.push(path.join(/* turbopackIgnore: true */ resolvedTarget, entry.name));
				continue;
			}
			if (entry.isDirectory() && RESTORE_ROLLBACK_RE.test(entry.name)) {
				const rollbackDir = path.join(/* turbopackIgnore: true */ resolvedTarget, entry.name);
				const committedMarker = path.join(/* turbopackIgnore: true */ rollbackDir, RESTORE_COMMITTED_MARKER);
				if (fs.existsSync(/* turbopackIgnore: true */ committedMarker)) {
					safeOrphanRollbacks.push(rollbackDir);
					continue;
				}
				const children = fs.readdirSync(/* turbopackIgnore: true */ rollbackDir);
				const nonTempChildren = children.filter((name) => !name.startsWith(JOURNAL_TMP_PREFIX));
				if (nonTempChildren.length > 0) {
					throw new Error(
						`Contradictory restore recovery state: unjournaled rollback directory "${entry.name}" still holds originals without a commit marker; refusing to delete files on suspicion.`,
					);
				}
				safeOrphanRollbacks.push(rollbackDir);
			}
		}
		for (const filePath of orphanTransfers) {
			removeFileQuietly(filePath);
		}
		for (const stageDir of orphanStageDirs) {
			fs.rmSync(/* turbopackIgnore: true */ stageDir, { recursive: true, force: true });
		}
		for (const rollbackDir of safeOrphanRollbacks) {
			removeCommittedRollbackDir(rollbackDir);
		}

		// Step 3: Clean orphaned temporary export snapshots/archives inside `.backups/`.
		const backupsDir = backupsDirFor(resolvedTarget);
		if (fs.existsSync(/* turbopackIgnore: true */ backupsDir)) {
			for (const entry of fs.readdirSync(/* turbopackIgnore: true */ backupsDir, { withFileTypes: true })) {
				if (!entry.isFile()) continue;
				if (BACKUP_TMP_SNAPSHOT_RE.test(entry.name) || BACKUP_TMP_ARCHIVE_RE.test(entry.name)) {
					removeFileQuietly(path.join(/* turbopackIgnore: true */ backupsDir, entry.name));
				}
			}
		}
	};

	if (isValidExclusiveToken(resolvedTarget, exclusiveToken)) {
		run(exclusiveToken);
		return;
	}
	withExclusiveProfileLockSync(resolvedTarget, "backup-recovery", (token) => {
		run(token);
	});
}
