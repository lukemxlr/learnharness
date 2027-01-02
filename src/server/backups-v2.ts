/**
 * v2 SQLite-Backed Profile Backup Export, Streaming Replace & Merge Restore (v2 & v0.8/v1),
 * Crash-Safe Recovery, and Chunked Desktop->Server Import (M0-06a + M0-06b).
 *
 * This module is the live backup pipeline since the M0-07 cutover and MUST NOT import from
 * the legacy JSON pipeline (`src/server/backups.ts`).
 */

import { countFlashcardsJson, mergeFlashcardsJson, preserveCardArchives } from "./flashcard-backup.ts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { StringDecoder } from "node:string_decoder";
import { readPersonalProfile } from "../store/sqlite/personal-profile.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { hadLibraryBackup, listBackupSnapshotsInDir } from "./backup-inventory.ts";
import { stores } from "./stores.ts";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import { collectAttachmentIdsFromValue, readAttachmentMeta, resolveAttachmentFile } from "./attachments.ts";
import { isAttachmentSha256, parseAttachmentMetaRecord } from "../core/contracts/attachments.ts";
import {
	isValidBackupId,
	parseBackupSections,
	type BackupSection,
	type BackupCounts,
	type BackupImportPreview,
	type BackupReason,
	type BackupRestoreMode,
	type BackupSnapshotMeta,
} from "../core/contracts/backups.ts";
import { CURRENT_CHAT_VERSION } from "../core/contracts/chat.ts";
import { DAILY_GOAL_KV_KEY } from "../core/contracts/daily-goal.ts";
import { parseMilestones } from "../core/goals/milestones.ts";
import { errorPrefix, storedNote } from "../store/sqlite/error-notes.ts";
import { WEEK_KEY, weekSchema } from "../store/sqlite/weekly-plan.ts";
import { mergeDailyGoalStates, parseDailyGoalState } from "../core/daily-goal.ts";
import type { MockExamSimulation } from "../core/contracts/exam-sim.ts";
import type { NotesSource, Position } from "../core/contracts/graph.ts";
import type { LearningGoal } from "../core/contracts/goals.ts";
import type {
	CompetencyRecord,
	CuratorRunState,
	EvidenceAdjustment,
	EvidenceEntry,
	LearnerObservation,
	Watchpoint,
} from "../core/contracts/learner.ts";
import type { LibraryCatalog } from "../core/contracts/library.ts";
import { parsePersonalProfileBody, PERSONAL_PROFILE_VERSION } from "../core/learner/personal-profile.ts";
import { PERSONAL_PROFILE_KV_KEY } from "../store/sqlite/personal-profile.ts";
import { parseStudyModesState, STUDY_MODES_VERSION } from "../core/learner/study-modes.ts";
import { STUDY_MODES_KV_KEY } from "../store/sqlite/study-modes.ts";
import {
	mergeStudyStreakStates,
	parseStudyStreakState,
	STUDY_STREAK_VERSION,
} from "../core/learner/study-streak.ts";
import { readStudyStreak, STUDY_STREAK_KV_KEY } from "../store/sqlite/study-streak.ts";
import {
	JOURNAL_REVIEWS_VERSION,
	mergeJournalReviewsStates,
	parseJournalReviewsState,
} from "../core/learner/journal-reviews.ts";
import { JOURNAL_REVIEWS_KV_KEY, readJournalReviews } from "../store/sqlite/journal-reviews.ts";
import {
	mergeProgressReportsStates,
	parseProgressReportsState,
	PROGRESS_REPORTS_VERSION,
} from "../core/learner/progress-reports.ts";
import { PROGRESS_REPORTS_KV_KEY, readProgressReports } from "../store/sqlite/progress-reports.ts";
import {
	hasBackgroundUsageTable,
	mergeBackgroundUsageEvents,
	validateBackgroundUsageEventsTable,
} from "../store/sqlite/background-usage.ts";
import { isContextKey, validContextData, readRules, writeContext, RECEIPTS, RULES } from "../store/sqlite/tutor-context.ts";
import { errorPatternPrefix, storedErrorPatternDecision } from "../store/sqlite/error-patterns.ts";
import {
	canonicalBundlePathKey,
	canonicalJsonString,
	effectiveChatModifiedAt,
	isValidBundleRelativePath,
	sanitizeFileAccessSettingsForPlatform,
	type ChatRecordWithModifiedAt,
} from "../core/contracts/migration.ts";
import { sanitizeUserSettings } from "../core/settings.ts";
import { parseGoalAdoptedProfileSnapshot } from "../core/goals/creation.ts";
import {
	emptySourceOrganization,
	parseSourceOrganization,
	type SourceOrganization,
} from "../core/source-organization.ts";
import { sanitizeThemeFile } from "../core/themes.ts";
import { renameRetryingSync, writeFileAtomicSync } from "../store/atomic-write.ts";
import {
	closeAppDb,
	CURRENT_DB_SCHEMA_VERSION,
	hasActiveAppTransaction,
	openAppDbWithToken,
	resolveAppDbPath,
	snapshotAppDb,
	verifyDbIntegrity,
	withAppReadTransaction,
} from "../store/sqlite/db.ts";
import { ensureSettingsV2Initialized } from "./profile-bootstrap.ts";
import { enqueueSqliteActivityWork } from "../store/sqlite/activity-index.ts";
import {
	EXAM_SIM_SUMMARY_PROJECTION_META_KEY,
	EXAM_SIM_SUMMARY_PROJECTION_VERSION,
	toExamSimulationSummary,
} from "../store/exam-sim-summary.ts";
import { enqueueSqliteExamSimWork } from "../store/sqlite/exam-sim.ts";
import { enqueueSqliteGoalWork } from "../store/sqlite/goals.ts";
import { enqueueSqliteLearnerWork } from "../store/sqlite/learner.ts";
import { hasLegacyJsonData, migrateLegacyProfileToSqlite } from "../store/sqlite/migrate-legacy.ts";
import {
	assertProfileAccessAllowedReadOnly,
	assertProfileAdmitsRootQueueWork,
	assertProfileReady,
	assertProfileWritable,
	getMaintenancePhase,
	isProfileExclusiveLocked,
	isValidExclusiveToken,
	PROFILE_LOCK_FILENAME,
	ProfileExclusiveLockError,
	ProfileLockError,
	ProfileNotBootstrappedError,
	ProfileQuarantinedError,
	quarantineProfile,
	setMaintenancePhase,
	withExclusiveProfileLock,
	withExclusiveProfileLockSync,
	withProfileReloadScope,
} from "../store/sqlite/profile-lock.ts";
import { enqueueNamedSerialWork, withRestoreBackupQueueLifecycle } from "../store/sqlite/queues.ts";
import { assertAppDbTablesExistForVersion, ensureAppDbSchema, readDbSchemaVersion } from "../store/sqlite/schema.ts";
import { extractTarGzToDir, writeTarGzFile, type StagedTarEntryMeta, type TarWriteEntry } from "./backup-archive.ts";
import { assertNoActiveWorkForRestore, BackupConflictError } from "./backup-guards.ts";
import {
	APP_DB_ARCHIVE_PATH,
	BACKUPS_SUBDIR,
	LEGACY_V1_MIGRATED_TOP_DIRS,
	LEGACY_V1_MIGRATED_TOP_FILES,
	removeCommittedRollbackDir,
	removeFileQuietly,
	removeSqliteSidecars,
	recoverInterruptedBackupRestoreV2,
	RESTORE_COMMITTED_MARKER,
	rollBackReplaceV2,
	V2_DERIVED_CLEANUP_FILES,
	V2_FILE_MANAGED_TOP_DIRS,
	V2_FILE_MANAGED_TOP_FILES,
	V2_RESTORE_TARGETS,
} from "./backup-recovery-v2.ts";
import {
	assembleBackupTransferToFile,
	enqueueLibraryWork,
	inspectLibraryStorageStats,
	isLibraryArchivePath,
	iterateLibraryArchiveDiskEntries,
	LIBRARY_ARCHIVE_CATALOG,
	libraryFilesDir,
	libraryRootDir,
	LibraryValidationError,
	planLibraryRestore,
	readLibraryUsage,
	readLibraryTransfer,
	resolveLibraryQuotaBytes,
	withPinnedLibraryTransfer,
} from "./library.ts";

export {
	APP_DB_ARCHIVE_PATH,
	recoverInterruptedBackupRestoreV2,
	rollBackReplaceV2,
	V2_FILE_MANAGED_TOP_DIRS,
	V2_FILE_MANAGED_TOP_FILES,
	V2_RESTORE_TARGETS,
};

export const BACKUP_ARCHIVE_FORMAT_VERSION_V1 = 1 as const;
export const BACKUP_ARCHIVE_FORMAT_VERSION_V2 = 2 as const;

const MANIFEST_FILENAME = "backup-manifest.json";
const MAX_STORED_BACKUPS = 12;
const MAX_CORE_SNAPSHOT_BYTES = 256 * 1024 * 1024;
const MAX_SNAPSHOT_ENTRIES = 100_000 - 1;
const MAX_MANIFEST_BYTES = 32 * 1024 * 1024;
const MAX_SMALL_JSON_META_BYTES = 2 * 1024 * 1024;
const MAX_PROFILE_JSON_BYTES = 16 * 1024 * 1024;
const STREAM_CHUNK_BYTES = 64 * 1024;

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

/** Backup/restore request was not found (missing, deleted, or invalid ID). */
export class BackupNotFoundError extends Error {
	readonly status = 404;
	constructor(message: string) {
		super(message);
		this.name = "BackupNotFoundError";
	}
}

/** Backup/restore payload exceeds an enforced size or storage-quota limit. */
export class BackupPayloadTooLargeError extends Error {
	readonly status = 413;
	constructor(message: string) {
		super(message);
		this.name = "BackupPayloadTooLargeError";
	}
}

const SIZE_LIMIT_MESSAGE_RE =
	/256\s*MiB|storage quota|maximum profile size|maximum allowed size|exceeds (?:the )?(?:maximum|supported archive entry limit)/i;

/**
 * Map a backup-pipeline error to the canonical HTTP status contract:
 * `503` lock/quarantine/boot, `409` conflict/maintenance, `404` missing, `413` size/quota,
 * `LibraryValidationError.statusCode` otherwise, and `defaultStatus` for unknown errors.
 */
export function getBackupHttpStatus(err: unknown, defaultStatus = 500): number {
	if (
		err instanceof ProfileLockError ||
		err instanceof ProfileQuarantinedError ||
		err instanceof ProfileNotBootstrappedError
	) {
		return 503;
	}
	if (err instanceof BackupConflictError || err instanceof ProfileExclusiveLockError) return 409;
	if (err instanceof BackupNotFoundError) return 404;
	if (err instanceof BackupPayloadTooLargeError) return 413;
	if (err instanceof LibraryValidationError) return err.statusCode;
	const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
	if (message && SIZE_LIMIT_MESSAGE_RE.test(message)) return 413;
	return defaultStatus;
}

function sha256Hex(bytes: Buffer | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function readBoundedBufferSync(filePath: string, maxBytes: number, label: string): Buffer {
	const stat = fs.statSync(/* turbopackIgnore: true */ filePath);
	if (stat.size > maxBytes) {
		throw new Error(`${label} exceeds maximum supported size (${Math.round(maxBytes / (1024 * 1024))} MiB).`);
	}
	return fs.readFileSync(/* turbopackIgnore: true */ filePath);
}

function readBoundedUtf8FileSync(filePath: string, maxBytes: number, label: string): string {
	return readBoundedBufferSync(filePath, maxBytes, label).toString("utf8");
}

function assertSufficientDiskSpace(dirPath: string, requiredBytes: number, operation: string): void {
	if (requiredBytes <= 0 || typeof fs.statfsSync !== "function") return;
	let probeDir = path.resolve(/* turbopackIgnore: true */ dirPath);
	while (!fs.existsSync(/* turbopackIgnore: true */ probeDir)) {
		const parent = path.dirname(probeDir);
		if (parent === probeDir) return;
		probeDir = parent;
	}
	let stat: fs.StatsFs;
	try {
		stat = fs.statfsSync(/* turbopackIgnore: true */ probeDir);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException | null)?.code;
		if (code === "ENOSYS" || code === "ENOTSUP" || code === "EOPNOTSUPP") return;
		throw err;
	}
	const availableBytes = Number(stat.bavail) * Number(stat.bsize);
	if (Number.isFinite(availableBytes) && availableBytes < requiredBytes) {
		const err = new Error(
			`ENOSPC: Insufficient disk space for ${operation} (need at least ${Math.ceil(requiredBytes / (1024 * 1024))} MiB, available ${Math.floor(availableBytes / (1024 * 1024))} MiB).`,
		) as NodeJS.ErrnoException;
		err.code = "ENOSPC";
		err.errno = -28;
		err.syscall = "statfs";
		err.path = probeDir;
		throw err;
	}
}

function forEachFileLineSync(filePath: string, onLine: (line: string) => void): void {
	const fd = fs.openSync(/* turbopackIgnore: true */ filePath, "r");
	const buf = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
	const decoder = new StringDecoder("utf8");
	let remainder = "";
	try {
		for (;;) {
			const bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
			if (bytesRead <= 0) break;
			const text = remainder + decoder.write(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
			let start = 0;
			for (;;) {
				const nl = text.indexOf("\n", start);
				if (nl === -1) break;
				const line = nl > start && text.charCodeAt(nl - 1) === 0x0d ? text.slice(start, nl - 1) : text.slice(start, nl);
				onLine(line);
				start = nl + 1;
			}
			remainder = text.slice(start);
		}
		const tail = remainder + decoder.end();
		if (tail.length > 0) {
			onLine(tail.endsWith("\r") ? tail.slice(0, -1) : tail);
		}
	} finally {
		fs.closeSync(fd);
	}
}

function writeBufferAllSync(fd: number, data: Buffer): void {
	let offset = 0;
	while (offset < data.length) {
		const written = fs.writeSync(fd, data, offset, data.length - offset);
		if (!written || written <= 0) {
			throw new Error("Short write while writing backup file.");
		}
		offset += written;
	}
}

function forEachJsonlRecordInFileSync(
	filePath: string,
	onRecord: (record: Record<string, unknown>, rawTrimmedLine: string) => void,
): void {
	forEachFileLineSync(filePath, (line) => {
		const trimmed = line.trim();
		if (!trimmed) return;
		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed) as unknown;
		} catch {
			/* ignore malformed line */
			return;
		}
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			onRecord(parsed as Record<string, unknown>, trimmed);
		}
	});
}

function countJsonlLinesFromFile(filePath: string): number {
	let count = 0;
	forEachFileLineSync(filePath, (line) => {
		if (line.trim().length > 0) count++;
	});
	return count;
}

function isSecretName(name: string): boolean {
	const lower = name.toLowerCase();
	if (lower.startsWith("auth.json")) return true;
	if (lower.startsWith("user-auth.json")) return true;
	if (lower.includes("-credentials.json")) return true;
	if (lower.startsWith(".env")) return true;
	return false;
}

const PLUGIN_CREDENTIAL_TEMP = /^\.credentials\.json-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/i;

/** Plugin credential files (authoring convention) at data-relative plugin data locations. */
function isPluginCredentialRelativePath(parts: string[]): boolean {
	const name = (parts[parts.length - 1] ?? "").toLowerCase();
	if (name !== "credentials.json" && !PLUGIN_CREDENTIAL_TEMP.test(name)) return false;
	if (parts.length === 3) return parts[0]!.toLowerCase() === "core-plugin-data";
	if (parts.length === 4) return parts[0]!.toLowerCase() === "plugins" && parts[2]!.toLowerCase() === "data";
	return false;
}

function isSqliteSidecarOrTempName(name: string): boolean {
	const lower = name.toLowerCase();
	if (
		lower === PROFILE_LOCK_FILENAME ||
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
		lower.startsWith("search.db") ||
		lower.startsWith("library-search.db") ||
		lower === "fts.db" ||
		lower.endsWith("-search.db") ||
		lower.endsWith(".fts.db") ||
		lower.startsWith("search-index.")
	) {
		return true;
	}
	return false;
}

function isDerivedOrForbiddenPath(relPath: string, allowExtractedAttachment = false): boolean {
	const parts = relPath.split("/");
	if (isPluginCredentialRelativePath(parts)) return true;
	if (parts.some((p) => isSecretName(p) || isSqliteSidecarOrTempName(p) || isDerivedSearchIndexName(p))) {
		return true;
	}
	const top = parts[0]!;
	if (top === BACKUPS_SUBDIR || top === "debug" || top.startsWith(".restore-")) return true;
	if (!allowExtractedAttachment && relPath.toLowerCase().endsWith(".extracted.json")) return true;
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

/** Materialize a private SQLite snapshot as a standalone DELETE-mode file without sidecars. */
function normalizeStandaloneSqliteSidecars(dbPath: string): void {
	if (
		!fs.existsSync(/* turbopackIgnore: true */ `${dbPath}-wal`) &&
		!fs.existsSync(/* turbopackIgnore: true */ `${dbPath}-shm`)
	) {
		return;
	}
	const db = new DatabaseSync(dbPath);
	try {
		db.exec("PRAGMA busy_timeout = 5000;");
		db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
		db.exec("PRAGMA journal_mode = DELETE;");
	} finally {
		db.close();
	}
	removeSqliteSidecars(dbPath);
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

function createConsistentDbSnapshot(dataDir: string, tmpSnapshotPath: string, exclusiveToken?: symbol): void {
	const liveDbPath = resolveAppDbPath(dataDir);
	if (fs.existsSync(/* turbopackIgnore: true */ liveDbPath)) {
		snapshotAppDb(tmpSnapshotPath, dataDir, exclusiveToken);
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

type StoredJsonRecord = Record<string, unknown>;

function stagedSemanticFailure(dbPath: string, location: string, detail: string): never {
	throw new Error(`Staged learnharness.db failed semantic validation (${location}): ${detail}.`);
}

function parseStoredJson(raw: unknown, dbPath: string, location: string): unknown {
	if (typeof raw !== "string" || raw.length === 0) {
		stagedSemanticFailure(dbPath, location, "expected non-empty JSON text");
	}
	try {
		return JSON.parse(raw) as unknown;
	} catch {
		stagedSemanticFailure(dbPath, location, "invalid JSON syntax");
	}
}

function asStoredObject(value: unknown, dbPath: string, location: string): StoredJsonRecord {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		stagedSemanticFailure(dbPath, location, "expected a JSON object");
	}
	return value as StoredJsonRecord;
}

function asStoredArray(value: unknown, dbPath: string, location: string): unknown[] {
	if (!Array.isArray(value)) {
		stagedSemanticFailure(dbPath, location, "expected a JSON array");
	}
	return value;
}

function storedString(record: StoredJsonRecord, key: string, dbPath: string, location: string): string {
	const value = record[key];
	if (typeof value !== "string") {
		stagedSemanticFailure(dbPath, location, `${key} must be a string`);
	}
	return value;
}

function storedId(record: StoredJsonRecord, key: string, dbPath: string, location: string): string {
	const value = storedString(record, key, dbPath, location);
	if (value.length === 0) {
		stagedSemanticFailure(dbPath, location, `${key} must not be empty`);
	}
	return value;
}

function optionalStoredString(record: StoredJsonRecord, key: string, dbPath: string, location: string): void {
	const value = record[key];
	if (value !== undefined && typeof value !== "string") {
		stagedSemanticFailure(dbPath, location, `${key} must be a string when present`);
	}
}

function storedNumber(record: StoredJsonRecord, key: string, dbPath: string, location: string): number {
	const value = record[key];
	if (typeof value !== "number" || !Number.isFinite(value)) {
		stagedSemanticFailure(dbPath, location, `${key} must be a finite number`);
	}
	return value;
}

function storedBoolean(record: StoredJsonRecord, key: string, dbPath: string, location: string): void {
	if (typeof record[key] !== "boolean") {
		stagedSemanticFailure(dbPath, location, `${key} must be a boolean`);
	}
}

function storedArrayField(record: StoredJsonRecord, key: string, dbPath: string, location: string): unknown[] {
	return asStoredArray(record[key], dbPath, `${location}.${key}`);
}

function storedStringArrayField(
	record: StoredJsonRecord,
	key: string,
	dbPath: string,
	location: string,
): string[] {
	const values = storedArrayField(record, key, dbPath, location);
	for (const [index, value] of values.entries()) {
		if (typeof value !== "string") {
			stagedSemanticFailure(dbPath, `${location}.${key}[${index}]`, "expected a string");
		}
	}
	return values as string[];
}

function asStoredRecordArray(value: unknown, dbPath: string, location: string): StoredJsonRecord[] {
	return asStoredArray(value, dbPath, location).map((item, index) =>
		asStoredObject(item, dbPath, `${location}[${index}]`),
	);
}

function storedRecordArrayField(
	record: StoredJsonRecord,
	key: string,
	dbPath: string,
	location: string,
): StoredJsonRecord[] {
	return asStoredRecordArray(record[key], dbPath, `${location}.${key}`);
}

function storedObjectField(
	record: StoredJsonRecord,
	key: string,
	dbPath: string,
	location: string,
): StoredJsonRecord {
	return asStoredObject(record[key], dbPath, `${location}.${key}`);
}

function optionalStoredObjectField(
	record: StoredJsonRecord,
	key: string,
	dbPath: string,
	location: string,
): void {
	if (record[key] !== undefined) {
		asStoredObject(record[key], dbPath, `${location}.${key}`);
	}
}

function requirePayloadIdMatchesRow(
	payload: StoredJsonRecord,
	rowId: string,
	dbPath: string,
	location: string,
): void {
	const payloadId = storedId(payload, "id", dbPath, location);
	if (payloadId !== rowId) {
		stagedSemanticFailure(dbPath, location, `payload id "${payloadId}" does not match row id "${rowId}"`);
	}
}

function validateChatJsonColumns(db: DatabaseSync, dbPath: string): void {
	const stmt = db.prepare(
		"SELECT id, learning_context_json, settings_json, tree_json, turns_json, extractions_json, side_chats_json FROM chats",
	);
	for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
		const id = String(row.id);
		const location = `chats[${id}]`;
		for (const column of ["learning_context_json", "settings_json"]) {
			if (row[column] !== null) {
				asStoredObject(parseStoredJson(row[column], dbPath, `${location}.${column}`), dbPath, `${location}.${column}`);
			}
		}
		if (row.tree_json !== null) {
			const treeLocation = `${location}.tree_json`;
			const tree = asStoredObject(parseStoredJson(row.tree_json, dbPath, treeLocation), dbPath, treeLocation);
			storedNumber(tree, "version", dbPath, treeLocation);
			for (const [index, node] of storedRecordArrayField(tree, "nodes", dbPath, treeLocation).entries()) {
				storedId(node, "id", dbPath, `${treeLocation}.nodes[${index}]`);
			}
			for (const [index, edge] of storedRecordArrayField(tree, "edges", dbPath, treeLocation).entries()) {
				storedString(edge, "from", dbPath, `${treeLocation}.edges[${index}]`);
				storedString(edge, "to", dbPath, `${treeLocation}.edges[${index}]`);
			}
		}
		if (row.turns_json !== null) {
			const turnsLocation = `${location}.turns_json`;
			for (const [index, turn] of asStoredRecordArray(
				parseStoredJson(row.turns_json, dbPath, turnsLocation),
				dbPath,
				turnsLocation,
			).entries()) {
				const turnLocation = `${turnsLocation}[${index}]`;
				for (const key of ["id", "messageId", "at", "model"]) {
					storedString(turn, key, dbPath, turnLocation);
				}
				storedRecordArrayField(turn, "steps", dbPath, turnLocation);
			}
		}
		if (row.extractions_json !== null) {
			const extractionsLocation = `${location}.extractions_json`;
			for (const [index, extraction] of asStoredRecordArray(
				parseStoredJson(row.extractions_json, dbPath, extractionsLocation),
				dbPath,
				extractionsLocation,
			).entries()) {
				const extractionLocation = `${extractionsLocation}[${index}]`;
				storedNumber(extraction, "startedAt", dbPath, extractionLocation);
				storedString(extraction, "at", dbPath, extractionLocation);
				storedNumber(extraction, "durationMs", dbPath, extractionLocation);
				const stages = storedObjectField(extraction, "stages", dbPath, extractionLocation);
				for (const stageName of ["extractor", "auditor"]) {
					const stage = storedObjectField(stages, stageName, dbPath, `${extractionLocation}.stages`);
					storedString(stage, "model", dbPath, `${extractionLocation}.stages.${stageName}`);
					storedRecordArrayField(stage, "steps", dbPath, `${extractionLocation}.stages.${stageName}`);
				}
			}
		}
		if (row.side_chats_json !== null) {
			const sideChatsLocation = `${location}.side_chats_json`;
			for (const [threadIndex, thread] of asStoredRecordArray(
				parseStoredJson(row.side_chats_json, dbPath, sideChatsLocation),
				dbPath,
				sideChatsLocation,
			).entries()) {
				const threadLocation = `${sideChatsLocation}[${threadIndex}]`;
				storedId(thread, "id", dbPath, threadLocation);
				for (const [messageIndex, message] of storedRecordArrayField(
					thread,
					"messages",
					dbPath,
					threadLocation,
				).entries()) {
					storedString(message, "role", dbPath, `${threadLocation}.messages[${messageIndex}]`);
				}
			}
		}
	}
}

function validateChatMessageJsonColumns(db: DatabaseSync, dbPath: string): void {
	const stmt = db.prepare("SELECT chat_id, messages_json FROM chat_messages");
	for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
		const location = `chat_messages[${String(row.chat_id)}]`;
		const messages = asStoredArray(
			parseStoredJson(row.messages_json, dbPath, `${location}.messages_json`),
			dbPath,
			`${location}.messages_json`,
		);
		for (const [index, message] of messages.entries()) {
			const messageRecord = asStoredObject(message, dbPath, `${location}.messages_json[${index}]`);
			storedId(messageRecord, "id", dbPath, `${location}.messages_json[${index}]`);
			storedString(messageRecord, "role", dbPath, `${location}.messages_json[${index}]`);
		}
	}
}

function validateJobJsonColumns(db: DatabaseSync, dbPath: string): void {
	const stmt = db.prepare("SELECT id, payload_json FROM jobs");
	for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
		const id = String(row.id);
		const location = `jobs[${id}]`;
		const payload = asStoredObject(parseStoredJson(row.payload_json, dbPath, location), dbPath, location);
		requirePayloadIdMatchesRow(payload, id, dbPath, location);
		for (const key of ["kind", "chatId", "toolCallId", "status", "activity", "createdAt", "updatedAt"]) {
			storedString(payload, key, dbPath, location);
		}
	}
}

function validateCompetencyJsonColumns(db: DatabaseSync, dbPath: string): void {
	const stmt = db.prepare("SELECT id, payload_json FROM competencies");
	for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
		const id = String(row.id);
		const location = `competencies[${id}]`;
		const payload = asStoredObject(parseStoredJson(row.payload_json, dbPath, location), dbPath, location);
		requirePayloadIdMatchesRow(payload, id, dbPath, location);
		for (const key of ["subject", "topic", "title", "createdAt", "updatedAt"]) {
			storedString(payload, key, dbPath, location);
		}
		for (const key of ["aliases", "goalIds", "roadmapNodeIds"]) {
			storedStringArrayField(payload, key, dbPath, location);
		}
		optionalStoredString(payload, "mergedIntoId", dbPath, location);
		if (payload.archived !== undefined) {
			storedBoolean(payload, "archived", dbPath, location);
		}
	}
}

function validateEvidenceJsonColumns(db: DatabaseSync, dbPath: string): void {
	const stmt = db.prepare("SELECT id, payload_json FROM evidence");
	for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
		const id = String(row.id);
		const location = `evidence[${id}]`;
		const payload = asStoredObject(parseStoredJson(row.payload_json, dbPath, location), dbPath, location);
		requirePayloadIdMatchesRow(payload, id, dbPath, location);
		for (const key of ["dedupeKey", "at", "sourceKind", "subject", "topic", "promptSummary"]) {
			storedString(payload, key, dbPath, location);
		}
		storedStringArrayField(payload, "competencyIds", dbPath, location);
		const original = storedObjectField(payload, "original", dbPath, location);
		for (const key of ["outcome", "verdict", "gradingMethod"]) {
			storedString(original, key, dbPath, `${location}.original`);
		}
		for (const [index, adjustment] of storedRecordArrayField(payload, "adjustments", dbPath, location).entries()) {
			optionalStoredObjectField(adjustment, "newAssessment", dbPath, `${location}.adjustments[${index}]`);
		}
	}
}

function validateWatchpointJsonColumns(db: DatabaseSync, dbPath: string): void {
	const stmt = db.prepare("SELECT id, payload_json FROM watchpoints");
	for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
		const id = String(row.id);
		const location = `watchpoints[${id}]`;
		const payload = asStoredObject(parseStoredJson(row.payload_json, dbPath, location), dbPath, location);
		requirePayloadIdMatchesRow(payload, id, dbPath, location);
		for (const key of [
			"subject",
			"topic",
			"title",
			"pattern",
			"missClass",
			"status",
			"createdAt",
			"updatedAt",
			"source",
		]) {
			storedString(payload, key, dbPath, location);
		}
		for (const key of ["competencyIds", "evidenceIds"]) {
			storedStringArrayField(payload, key, dbPath, location);
		}
		optionalStoredString(payload, "resolvedByEvidenceId", dbPath, location);
		optionalStoredString(payload, "resolvedAt", dbPath, location);
	}
}

function validateObservationJsonColumns(db: DatabaseSync, dbPath: string): void {
	const stmt = db.prepare("SELECT id, payload_json FROM observations");
	for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
		const id = String(row.id);
		const location = `observations[${id}]`;
		const payload = asStoredObject(parseStoredJson(row.payload_json, dbPath, location), dbPath, location);
		requirePayloadIdMatchesRow(payload, id, dbPath, location);
		for (const key of [
			"kind",
			"scope",
			"statement",
			"falsificationCondition",
			"status",
			"createdAt",
			"updatedAt",
		]) {
			storedString(payload, key, dbPath, location);
		}
		for (const key of ["competencyIds", "evidenceIds"]) {
			storedStringArrayField(payload, key, dbPath, location);
		}
		for (const key of ["subject", "topic", "expiresAt", "archivedReason"]) {
			optionalStoredString(payload, key, dbPath, location);
		}
	}
}

function validateGoalJsonColumns(db: DatabaseSync, dbPath: string): void {
	const stmt = db.prepare("SELECT id, payload_json FROM goals");
	for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
		const id = String(row.id);
		const location = `goals[${id}]`;
		const payload = asStoredObject(parseStoredJson(row.payload_json, dbPath, location), dbPath, location);
		try {
			if (payload.milestones !== undefined) parseMilestones(null,payload.milestones);
			if (payload.milestoneHistory !== undefined) {
				if (!Array.isArray(payload.milestoneHistory)) throw new Error();
				for (const revision of payload.milestoneHistory) {
					if (!isStrictIsoUtcTimestamp(revision.at)) throw new Error();
					parseMilestones(null,revision.criteria);
				}
			}
		} catch {
			stagedSemanticFailure(dbPath,location,"Invalid milestone criteria");
		}
		requirePayloadIdMatchesRow(payload, id, dbPath, location);
		for (const key of ["kind", "title", "subject", "status", "createdAt", "updatedAt"]) {
			storedString(payload, key, dbPath, location);
		}
		for (const key of ["materials", "architectRounds", "advisoryPivots"]) {
			storedRecordArrayField(payload, key, dbPath, location);
		}
		for (const key of ["linkedSessionIds", "linkedExamSimIds"]) {
			storedStringArrayField(payload, key, dbPath, location);
		}
		if (payload.linkedCardIds !== undefined) {
			const cardIds = storedStringArrayField(payload, "linkedCardIds", dbPath, location);
			if (cardIds.some((cardId) => cardId.trim().length === 0)) {
				stagedSemanticFailure(dbPath, `${location}.linkedCardIds`, "card IDs must not be empty");
			}
		}
		if (payload.adoptedProfile !== undefined) {
			const profile = storedObjectField(payload, "adoptedProfile", dbPath, location);
			const parsedProfile = parseGoalAdoptedProfileSnapshot(profile);
			if (!parsedProfile.ok) {
				stagedSemanticFailure(dbPath, `${location}.adoptedProfile`, parsedProfile.error);
			}
		}
		const scope = storedObjectField(payload, "scopeContract", dbPath, location);
		const scopeLocation = `${location}.scopeContract`;
		storedString(scope, "summary", dbPath, scopeLocation);
		for (const key of ["includedTopics", "excludedTopics", "permittedAids"]) {
			storedStringArrayField(scope, key, dbPath, scopeLocation);
		}
		for (const [index, anchor] of storedRecordArrayField(scope, "sourceAnchors", dbPath, scopeLocation).entries()) {
			storedString(anchor, "topic", dbPath, `${scopeLocation}.sourceAnchors[${index}]`);
			for (const key of ["attachmentId", "filename", "pages"]) {
				optionalStoredString(anchor, key, dbPath, `${scopeLocation}.sourceAnchors[${index}]`);
			}
		}
		for (const [index, module] of storedRecordArrayField(payload, "modules", dbPath, location).entries()) {
			const moduleLocation = `${location}.modules[${index}]`;
			storedId(module, "id", dbPath, moduleLocation);
			storedString(module, "title", dbPath, moduleLocation);
			storedNumber(module, "order", dbPath, moduleLocation);
		}
		for (const [index, node] of storedRecordArrayField(payload, "nodes", dbPath, location).entries()) {
			const nodeLocation = `${location}.nodes[${index}]`;
			storedId(node, "id", dbPath, nodeLocation);
			for (const key of ["moduleId", "title", "description"]) {
				storedString(node, key, dbPath, nodeLocation);
			}
			for (const key of ["operators", "prerequisites", "competencyIds"]) {
				storedStringArrayField(node, key, dbPath, nodeLocation);
			}
			storedNumber(node, "estimatedMinutes", dbPath, nodeLocation);
		}
	}
}

function examSummaryProjectionIsCurrent(db: DatabaseSync): boolean {
	const row = db
		.prepare("SELECT value FROM schema_meta WHERE key = ?")
		.get(EXAM_SIM_SUMMARY_PROJECTION_META_KEY) as { value?: unknown } | undefined;
	const version = Number(row?.value);
	return Number.isInteger(version) && version === EXAM_SIM_SUMMARY_PROJECTION_VERSION;
}

function validateExamSimulationJsonColumns(db: DatabaseSync, dbPath: string, projectionIsCurrent: boolean): void {
	const stmt = db.prepare("SELECT id, summary_json, payload_json FROM exam_simulations");
	for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
		const id = String(row.id);
		const location = `exam_simulations[${id}]`;
		const payload = asStoredObject(parseStoredJson(row.payload_json, dbPath, location), dbPath, location);
		requirePayloadIdMatchesRow(payload, id, dbPath, location);
		for (const key of ["title", "subject", "sourceMode", "status", "instructions", "createdAt", "updatedAt"]) {
			storedString(payload, key, dbPath, location);
		}
		for (const key of ["goalId", "submittedAt"]) {
			optionalStoredString(payload, key, dbPath, location);
		}
		if (payload.durationMinutes !== null) {
			storedNumber(payload, "durationMinutes", dbPath, location);
		}
		storedStringArrayField(payload, "permittedAids", dbPath, location);
		storedNumber(payload, "elapsedSeconds", dbPath, location);
		storedObjectField(payload, "answers", dbPath, location);
		for (const [index, task] of storedRecordArrayField(payload, "tasks", dbPath, location).entries()) {
			const taskLocation = `${location}.tasks[${index}]`;
			storedId(task, "id", dbPath, taskLocation);
			for (const key of ["title", "prompt"]) {
				storedString(task, key, dbPath, taskLocation);
			}
			for (const key of ["number", "maxPoints", "estimatedMinutes"]) {
				storedNumber(task, key, dbPath, taskLocation);
			}
			for (const key of ["operators", "competencyIds"]) {
				storedStringArrayField(task, key, dbPath, taskLocation);
			}
		}
		if (payload.grading !== undefined) {
			const grading = storedObjectField(payload, "grading", dbPath, location);
			for (const key of ["gradedAt", "model", "overallFeedback"]) {
				storedString(grading, key, dbPath, `${location}.grading`);
			}
			for (const key of ["totalMaxPoints", "totalAwardedPoints", "provisionalRatio", "needsReviewCount"]) {
				storedNumber(grading, key, dbPath, `${location}.grading`);
			}
			for (const [index, taskResult] of storedRecordArrayField(
				grading,
				"taskResults",
				dbPath,
				`${location}.grading`,
			).entries()) {
				const resultLocation = `${location}.grading.taskResults[${index}]`;
				storedString(taskResult, "taskId", dbPath, resultLocation);
				const errorSplit = storedObjectField(taskResult, "errorSplit", dbPath, resultLocation);
				for (const key of ["conceptual", "execution", "careless", "omitted"]) {
					storedNumber(errorSplit, key, dbPath, `${resultLocation}.errorSplit`);
				}
				for (const [criterionIndex, criterion] of storedRecordArrayField(taskResult, "criteria", dbPath, resultLocation).entries()) {
					const criterionLocation = `${resultLocation}.criteria[${criterionIndex}]`;
					for (const key of ["criterionId", "description", "status", "feedback"]) {
						storedString(criterion, key, dbPath, criterionLocation);
					}
					for (const key of ["maxPoints", "awardedPoints"]) {
						storedNumber(criterion, key, dbPath, criterionLocation);
					}
				}
				for (const [clarificationIndex, clarification] of storedRecordArrayField(taskResult, "clarifications", dbPath, resultLocation).entries()) {
					const clarificationLocation = `${resultLocation}.clarifications[${clarificationIndex}]`;
					for (const key of ["id", "at", "learnerNote", "actor"]) {
						storedString(clarification, key, dbPath, clarificationLocation);
					}
					for (const key of ["previousPoints", "newPoints"]) {
						storedNumber(clarification, key, dbPath, clarificationLocation);
					}
				}
			}
		}
		if (payload.goodNotesUpload !== undefined) {
			const upload = storedObjectField(payload, "goodNotesUpload", dbPath, location);
			for (const [index, page] of storedRecordArrayField(
				upload,
				"pages",
				dbPath,
				`${location}.goodNotesUpload`,
			).entries()) {
				const pageLocation = `${location}.goodNotesUpload.pages[${index}]`;
				storedNumber(page, "page", dbPath, pageLocation);
				storedString(page, "classification", dbPath, pageLocation);
				storedStringArrayField(page, "taskIds", dbPath, pageLocation);
			}
		}

		// Missing or stale projection markers mean the stored summary is derived cache data;
		// the T10 reader rebuilds every row from payload_json without trusting it.
		if (projectionIsCurrent) {
			const summaryLocation = `${location}.summary_json`;
			const summary = asStoredObject(
				parseStoredJson(row.summary_json, dbPath, summaryLocation),
				dbPath,
				summaryLocation,
			);
			requirePayloadIdMatchesRow(summary, id, dbPath, summaryLocation);
			for (const key of ["title", "subject", "status", "createdAt", "updatedAt"]) {
				storedString(summary, key, dbPath, summaryLocation);
			}
			for (const key of ["goalId", "submittedAt"]) {
				optionalStoredString(summary, key, dbPath, summaryLocation);
			}
			for (const key of ["taskCount", "totalPoints", "needsReviewCount"]) {
				storedNumber(summary, key, dbPath, summaryLocation);
			}
			if (summary.durationMinutes !== null) {
				storedNumber(summary, "durationMinutes", dbPath, summaryLocation);
			}
			if (summary.scoreRatio !== null) {
				storedNumber(summary, "scoreRatio", dbPath, summaryLocation);
			}
			storedBoolean(summary, "committedToMemory", dbPath, summaryLocation);

			let expected: unknown;
			try {
				expected = toExamSimulationSummary(payload as unknown as MockExamSimulation);
			} catch {
				stagedSemanticFailure(dbPath, location, "payload cannot be projected to an exam summary");
			}
			if (canonicalJsonString(summary) !== canonicalJsonString(expected)) {
				stagedSemanticFailure(dbPath, summaryLocation, "stored summary is inconsistent with payload_json");
			}
		}
	}
}

const STRICT_ISO_UTC_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;

function isStrictIsoUtcTimestamp(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const match = STRICT_ISO_UTC_RE.exec(value);
	if (!match) return false;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const hour = Number(match[4]);
	const minute = Number(match[5]);
	const second = Number(match[6]);
	const ms = match[7] ? Number(match[7].padEnd(3, "0")) : 0;
	const parsed = new Date(Date.UTC(year, month - 1, day, hour, minute, second, ms));
	return (
		!Number.isNaN(parsed.getTime()) &&
		parsed.getUTCFullYear() === year &&
		parsed.getUTCMonth() === month - 1 &&
		parsed.getUTCDate() === day &&
		parsed.getUTCHours() === hour &&
		parsed.getUTCMinutes() === minute &&
		parsed.getUTCSeconds() === second &&
		parsed.getUTCMilliseconds() === ms
	);
}

const PRACTICE_REVIEW_KEY_PREFIX = "practice_review:";
const PRACTICE_REVIEW_KEY_END = "practice_review;";

function validateKvStateJsonColumns(db: DatabaseSync, dbPath: string): void {
	const stmt = db.prepare("SELECT key, updated_at, payload_json FROM kv_state");
	for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
		const key = String(row.key);
		const location = `kv_state[${key}]`;
		const payload = asStoredObject(parseStoredJson(row.payload_json, dbPath, location), dbPath, location);
		if (key.startsWith(errorPrefix)) {
			const parsed = storedNote.safeParse(payload);
			if (!parsed.success || errorPrefix + parsed.data.id !== key || !isStrictIsoUtcTimestamp(row.updated_at) || parsed.data.updatedAt !== row.updated_at)
				stagedSemanticFailure(dbPath,location,"Invalid error entry");
		} else if (key.startsWith(errorPatternPrefix)) {
			const parsed = storedErrorPatternDecision.safeParse(payload);
			if (!parsed.success || errorPatternPrefix + parsed.data.id !== key || !isStrictIsoUtcTimestamp(row.updated_at) || parsed.data.updatedAt !== row.updated_at)
				stagedSemanticFailure(dbPath, location, "Invalid error pattern decision");
		} else if (isContextKey(key)) {
			if (!isStrictIsoUtcTimestamp(row.updated_at) || !validContextData(key,payload)) {
				stagedSemanticFailure(dbPath,location,"Invalid tutor context data");
			}
		} else if (key === "curator_state") {
			for (const field of [
				"lastRunAt",
				"lastContentFingerprint",
				"lastStatus",
				"lastError",
				"lastSummary",
				"legacyRepairV080At",
			]) {
				optionalStoredString(payload, field, dbPath, location);
			}
		} else if (key.startsWith(PRACTICE_REVIEW_KEY_PREFIX)) {
			storedString(payload, "note", dbPath, location);
			storedStringArrayField(payload, "markedKeys", dbPath, location);
		} else if (key === PERSONAL_PROFILE_KV_KEY) {
			if (!isStrictIsoUtcTimestamp(row.updated_at)) {
				stagedSemanticFailure(dbPath, location, "kv_state.updated_at must be a valid ISO-8601 UTC timestamp");
			}
			if (payload.version !== PERSONAL_PROFILE_VERSION) {
				stagedSemanticFailure(dbPath, location, `personal_profile.version must be ${PERSONAL_PROFILE_VERSION}`);
			}
			const parsed = parsePersonalProfileBody(payload);
			if (!parsed.ok) {
				stagedSemanticFailure(dbPath, location, parsed.error);
			}
			if (!isStrictIsoUtcTimestamp(payload.updatedAt)) {
				stagedSemanticFailure(dbPath, location, "personal_profile.updatedAt must be a valid ISO-8601 UTC timestamp");
			}
			if (payload.updatedAt !== row.updated_at) {
				stagedSemanticFailure(dbPath, location, "personal_profile.updatedAt disagrees with kv_state.updated_at");
			}
		} else if (key === WEEK_KEY) {
			if (!weekSchema.safeParse(payload).success || payload.updatedAt !== row.updated_at) {
				stagedSemanticFailure(dbPath, location, "Invalid weekly plan");
			}
		} else if (key === STUDY_MODES_KV_KEY) {
			if (!isStrictIsoUtcTimestamp(row.updated_at)) {
				stagedSemanticFailure(dbPath, location, "kv_state.updated_at must be a valid ISO-8601 UTC timestamp");
			}
			if (payload.version !== STUDY_MODES_VERSION) {
				stagedSemanticFailure(dbPath, location, `study_modes.version must be ${STUDY_MODES_VERSION}`);
			}
			const parsed = parseStudyModesState(payload);
			if (!parsed.ok) stagedSemanticFailure(dbPath, location, parsed.error);
			if (parsed.state.updatedAt !== row.updated_at) {
				stagedSemanticFailure(dbPath, location, "study_modes.updatedAt disagrees with kv_state.updated_at");
			}
		} else if (key === STUDY_STREAK_KV_KEY) {
			if (!isStrictIsoUtcTimestamp(row.updated_at)) {
				stagedSemanticFailure(dbPath, location, "kv_state.updated_at must be a valid ISO-8601 UTC timestamp");
			}
			if (payload.version !== STUDY_STREAK_VERSION) {
				stagedSemanticFailure(dbPath, location, `study_streak.version must be ${STUDY_STREAK_VERSION}`);
			}
			const parsed = parseStudyStreakState(payload);
			if (!parsed.ok) stagedSemanticFailure(dbPath, location, parsed.error);
			if (parsed.state.updatedAt !== row.updated_at) {
				stagedSemanticFailure(dbPath, location, "study_streak.updatedAt disagrees with kv_state.updated_at");
			}
		} else if (key === JOURNAL_REVIEWS_KV_KEY) {
			if (!isStrictIsoUtcTimestamp(row.updated_at)) {
				stagedSemanticFailure(dbPath, location, "kv_state.updated_at must be a valid ISO-8601 UTC timestamp");
			}
			if (payload.version !== JOURNAL_REVIEWS_VERSION) {
				stagedSemanticFailure(dbPath, location, `learning_journal.version must be ${JOURNAL_REVIEWS_VERSION}`);
			}
			const parsed = parseJournalReviewsState(payload);
			if (!parsed.ok) stagedSemanticFailure(dbPath, location, parsed.error);
			if (parsed.state.updatedAt !== row.updated_at) {
				stagedSemanticFailure(dbPath, location, "learning_journal.updatedAt disagrees with kv_state.updated_at");
			}
		} else if (key === PROGRESS_REPORTS_KV_KEY) {
			if (!isStrictIsoUtcTimestamp(row.updated_at)) {
				stagedSemanticFailure(dbPath, location, "kv_state.updated_at must be a valid ISO-8601 UTC timestamp");
			}
			if (payload.version !== PROGRESS_REPORTS_VERSION) {
				stagedSemanticFailure(dbPath, location, `progress_reports.version must be ${PROGRESS_REPORTS_VERSION}`);
			}
			const parsed = parseProgressReportsState(payload);
			if (!parsed.ok) stagedSemanticFailure(dbPath, location, parsed.error);
			if (parsed.state.updatedAt !== row.updated_at) {
				stagedSemanticFailure(dbPath, location, "progress_reports.updatedAt disagrees with kv_state.updated_at");
			}
		} else if (key === DAILY_GOAL_KV_KEY) {
			if (!isStrictIsoUtcTimestamp(row.updated_at)) {
				stagedSemanticFailure(dbPath, location, "kv_state.updated_at must be a valid ISO-8601 UTC timestamp");
			}
			const parsed = parseDailyGoalState(payload);
			if (!parsed) stagedSemanticFailure(dbPath, location, "Invalid daily goal data");
			if (parsed.updatedAt !== row.updated_at) {
				stagedSemanticFailure(dbPath, location, "daily_goal.updatedAt disagrees with kv_state.updated_at");
			}
		}
	}
}

function validateStoredJsonPayloads(db: DatabaseSync, dbPath: string): void {
	validateChatJsonColumns(db, dbPath);
	validateChatMessageJsonColumns(db, dbPath);
	validateJobJsonColumns(db, dbPath);
	validateCompetencyJsonColumns(db, dbPath);
	validateEvidenceJsonColumns(db, dbPath);
	validateWatchpointJsonColumns(db, dbPath);
	validateObservationJsonColumns(db, dbPath);
	validateGoalJsonColumns(db, dbPath);
	validateExamSimulationJsonColumns(db, dbPath, examSummaryProjectionIsCurrent(db));
	validateKvStateJsonColumns(db, dbPath);
	if (hasBackgroundUsageTable(db)) {
		try {
			validateBackgroundUsageEventsTable(db);
		} catch (err) {
			stagedSemanticFailure(
				dbPath,
				"background_usage_events",
				err instanceof Error ? err.message : String(err),
			);
		}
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
		assertAppDbTablesExistForVersion(db, version);
		let fkViolationCount = 0;
		for (const _violation of db.prepare("PRAGMA foreign_key_check").iterate()) {
			void _violation;
			fkViolationCount++;
		}
		if (fkViolationCount > 0) {
			throw new Error(`Staged learnharness.db failed foreign key check (${fkViolationCount} violation(s)).`);
		}
		validateStoredJsonPayloads(db, dbPath);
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

function collectReferencedAttachmentIdsFromDb(dbPath: string): Set<string> {
	const ids = new Set<string>();
	const db = new DatabaseSync(dbPath, { readOnly: true });
	try {
		const scanColumns = (sql: string, cols: readonly { name: string; json: boolean }[]): void => {
			for (const row of db.prepare(sql).iterate() as Iterable<Record<string, unknown>>) {
				for (const col of cols) {
					const raw = row[col.name];
					if (typeof raw !== "string" || raw.length === 0) continue;
					if (col.json) {
						try {
							collectAttachmentIdsFromValue(JSON.parse(raw), ids);
						} catch {
							// Fall back to scanning raw text for /api/attachments/<id> URLs if JSON is malformed.
							collectAttachmentIdsFromValue(raw, ids);
						}
					} else {
						collectAttachmentIdsFromValue(raw, ids);
					}
				}
			}
		};
		scanColumns(
			"SELECT title, learning_context_json, settings_json, tree_json, turns_json, extractions_json, side_chats_json FROM chats",
			[
				{ name: "title", json: false },
				{ name: "learning_context_json", json: true },
				{ name: "settings_json", json: true },
				{ name: "tree_json", json: true },
				{ name: "turns_json", json: true },
				{ name: "extractions_json", json: true },
				{ name: "side_chats_json", json: true },
			],
		);
		scanColumns("SELECT messages_json FROM chat_messages", [{ name: "messages_json", json: true }]);
		scanColumns("SELECT payload_json FROM jobs", [{ name: "payload_json", json: true }]);
		scanColumns("SELECT payload_json FROM competencies", [{ name: "payload_json", json: true }]);
		scanColumns("SELECT payload_json FROM evidence", [{ name: "payload_json", json: true }]);
		scanColumns("SELECT payload_json FROM watchpoints", [{ name: "payload_json", json: true }]);
		scanColumns("SELECT payload_json FROM observations", [{ name: "payload_json", json: true }]);
		scanColumns("SELECT payload_json FROM goals", [{ name: "payload_json", json: true }]);
		scanColumns("SELECT summary_json, payload_json FROM exam_simulations", [
			{ name: "summary_json", json: true },
			{ name: "payload_json", json: true },
		]);
		scanColumns("SELECT payload_json FROM kv_state", [{ name: "payload_json", json: true }]);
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

function countFlashcardsJsonFromFile(filePath: string): number {
	try {
		return countFlashcardsJson(Buffer.from(readBoundedUtf8FileSync(filePath, MAX_PROFILE_JSON_BYTES, "flashcards.json"), "utf8"));
	} catch {
		return 0;
	}
}

function createV2FileCounter(dbCounts: Pick<BackupCounts, "chats" | "jobs" | "competencies" | "evidenceEntries" | "goals" | "examSims">) {
	const counts: BackupCounts = {
		...emptyCounts(),
		...dbCounts,
	};
	const seenAttachments = new Set<string>();

	function addEntry(relPath: string, size: number, bytes?: Buffer, diskPath?: string): void {
		if (relPath === LIBRARY_ARCHIVE_CATALOG) {
			if (bytes) {
				const catalog = JSON.parse(bytes.toString("utf8")) as { entries?: Array<{ kind?: string }> };
				if (!Array.isArray(catalog?.entries)) throw new Error("Invalid Study Library archive catalog.");
				counts.libraryFolders = catalog.entries.filter((item) => item?.kind === "folder").length;
			} else if (diskPath) {
				const catalog = JSON.parse(
					readBoundedUtf8FileSync(diskPath, MAX_PROFILE_JSON_BYTES, LIBRARY_ARCHIVE_CATALOG),
				) as { entries?: Array<{ kind?: string }> };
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
		else if (relPath === "graph/nodes.jsonl") {
			if (diskPath) counts.graphNodes = countJsonlLinesFromFile(diskPath);
			else if (bytes) counts.graphNodes = countJsonlLines(bytes);
		} else if (relPath === "graph/chains.jsonl") {
			if (diskPath) counts.graphChains = countJsonlLinesFromFile(diskPath);
			else if (bytes) counts.graphChains = countJsonlLines(bytes);
		} else if (relPath === "core-plugin-data/flashcards/flashcards.json") {
			if (diskPath) counts.flashcards = countFlashcardsJsonFromFile(diskPath);
			else if (bytes) counts.flashcards = countFlashcardsJson(bytes);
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

interface ManagedV2DiskFile {
	path: string;
	diskPath: string;
	size: number;
	mtimeMs: number;
}

function isCanonicalExtractedAttachmentPath(rel: string, attachmentsBaseDir: string): boolean {
	if (!rel.startsWith("attachments/") || !rel.toLowerCase().endsWith(".extracted.json")) return false;
	const parts = rel.split("/");
	return parts.length === 3 && isAttachmentSha256(parts[1]!) && readAttachmentMeta(parts[1]!, attachmentsBaseDir)?.filename === parts[2];
}

function collectManagedV2FilesForTopItem(baseDir: string, topItem: string): ManagedV2DiskFile[] {
	const resolved = path.resolve(/* turbopackIgnore: true */ baseDir);
	const topAbs = path.join(/* turbopackIgnore: true */ resolved, topItem);
	const topStat = fs.lstatSync(/* turbopackIgnore: true */ topAbs, { throwIfNoEntry: false });
	if (!topStat || topStat.isSymbolicLink()) return [];
	if (isSecretName(topItem) || isSqliteSidecarOrTempName(topItem) || isDerivedSearchIndexName(topItem)) return [];

	const files: ManagedV2DiskFile[] = [];
	if (topStat.isFile()) {
		if (V2_FILE_MANAGED_TOP_FILES.has(topItem) && isAllowedV2ExportFilePath(topItem)) {
			files.push({ path: topItem, diskPath: topAbs, size: topStat.size, mtimeMs: topStat.mtimeMs });
		}
		return files;
	}
	if (!topStat.isDirectory() || !V2_FILE_MANAGED_TOP_DIRS.has(topItem)) return [];

	const walk = (absDir: string, relPrefix: string): void => {
		const dirents = fs.readdirSync(/* turbopackIgnore: true */ absDir, { withFileTypes: true });
		dirents.sort((a, b) => a.name.localeCompare(b.name));
		for (const d of dirents) {
			if (d.isSymbolicLink()) continue;
			if (isSecretName(d.name) || isSqliteSidecarOrTempName(d.name) || isDerivedSearchIndexName(d.name)) continue;
			const rel = `${relPrefix}/${d.name}`;
			const abs = path.join(/* turbopackIgnore: true */ absDir, d.name);
			if (d.isDirectory()) {
				walk(abs, rel);
			} else if (d.isFile()) {
				if (!isCanonicalExtractedAttachmentPath(rel, resolved) && !isAllowedV2ExportFilePath(rel)) continue;
				const stat = fs.lstatSync(/* turbopackIgnore: true */ abs);
				if (stat.isSymbolicLink() || !stat.isFile()) continue;
				files.push({ path: rel, diskPath: abs, size: stat.size, mtimeMs: stat.mtimeMs });
			}
		}
	};
	walk(topAbs, topItem);
	return files;
}

function collectManagedV2Files(dataDir: string): ManagedV2DiskFile[] {
	const resolved = path.resolve(/* turbopackIgnore: true */ dataDir);
	if (!fs.existsSync(/* turbopackIgnore: true */ resolved)) return [];
	const topItems = [...V2_FILE_MANAGED_TOP_FILES, ...V2_FILE_MANAGED_TOP_DIRS].sort((a, b) => a.localeCompare(b));
	const files: ManagedV2DiskFile[] = [];
	for (const topItem of topItems) {
		files.push(...collectManagedV2FilesForTopItem(resolved, topItem));
	}
	return files;
}

/** Reuse the restore preview's WAL-safe reader without checkpointing the live
 * profile or rotating its backups. The caller owns an empty private directory. */
export function stageTransferSnapshot(dataDir: string, stage: string) {
	if (!fs.lstatSync(stage).isDirectory() || fs.readdirSync(stage).length) throw new Error("Expected empty transfer staging directory");
	assertDryRunProfileAccess(dataDir);
	assertNoActiveWorkForRestore(dataDir);
	const dbPath = resolveAppDbPath(dataDir);
	for (const file of [dbPath, dbPath + "-wal", dbPath + "-journal"]) {
		if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Linked database file");
	}
	if (!fs.statSync(dbPath).isFile()) throw new Error("Missing SQLite profile");
	const items = [...V2_FILE_MANAGED_TOP_FILES, ...V2_FILE_MANAGED_TOP_DIRS, "library"];
	const before = items.map(item => fingerprintManagedItem(dataDir, item));
	const token = createReadOnlyDbSnapshotForDryRun(dataDir, resolveAppDbPath(stage), stage);
	const files = collectManagedV2Files(dataDir);
	for (const file of files) {
		if (file.path.startsWith("core-plugin-data/") && /\.(?:[cm]?js|[cm]?ts|jsx|tsx|wasm|node|exe|dll|cmd|bat|ps1|sh)$/i.test(file.path)) {
			throw new Error("Executable plugin data cannot be transferred");
		}
		const digest = copyFileAndHashSha256(file.diskPath, path.join(/* turbopackIgnore: true */ stage, file.path));
		if (digest !== hashFileStreamedSha256(file.diskPath)) throw new BackupConflictError("File changed during transfer");
	}
	for (const entry of iterateLibraryArchiveDiskEntries(dataDir, false, false, size => {
		if (size > resolveLibraryQuotaBytes()) throw new Error("Study Library exceeds its storage quota.");
	})) {
		if ("bytes" in entry) {
			fs.mkdirSync(path.join(/* turbopackIgnore: true */ stage, "library"), { recursive: true });
			fs.writeFileSync(path.join(/* turbopackIgnore: true */ stage, LIBRARY_ARCHIVE_CATALOG), entry.bytes, { flag: "wx" });
		} else if (copyFileAndHashSha256(entry.diskPath, path.join(/* turbopackIgnore: true */ stage, "library", "files", entry.relPath)) !== entry.expectedSha256) {
			throw new BackupConflictError("Library file changed during transfer");
		}
	}
	const hash = createHash("sha256").update(JSON.stringify(token));
	for (const fp of before) hash.update(JSON.stringify([fp.kind, [...fp.files]]));
	return {
		revision: hash.digest("hex"),
		paths: files.map(file => file.path),
		verify() {
			assertDryRunProfileAccess(dataDir);
			assertNoActiveWorkForRestore(dataDir);
			assertDryRunDbConsistencyUnchanged(dataDir, token);
			items.forEach((item, index) => {
				if (!fingerprintsEqual(before[index]!, fingerprintManagedItem(dataDir, item))) {
					throw new BackupConflictError("Profile changed during transfer: " + item);
				}
			});
		},
	};
}

function backupsDirFor(dataDir: string): string {
	return path.join(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ dataDir), BACKUPS_SUBDIR);
}

function makeBackupId(reason: BackupReason, now: Date): string {
	const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
	const suffix = randomBytes(3).toString("hex");
	return `${reason}_${stamp}_${suffix}`;
}

function pruneOldBackups(dir: string, keepId: string, automaticKeep?: number): void {
	const automatic = automaticKeep !== undefined;
	const metas = listBackupSnapshotsInDir(dir).filter(m =>
		(m.reason === "scheduled" || m.reason === "pre-update") === automatic);
	if (automatic) {
		// Never remove the newly published archive, even after a clock rollback.
		for (const item of metas.filter(m => m.id !== keepId).slice(automaticKeep - 1)) {
			if (!item.id.startsWith(item.reason + "_")) continue;
			fs.rmSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, item.id + ".tar.gz"), { force: true });
			fs.rmSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, item.id + ".meta.json"), { force: true });
		}
		return;
	}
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
			fs.rmSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, `${item.id}.tar.gz`), { force: true });
			fs.rmSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, `${item.id}.meta.json`), { force: true });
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
	/** Internal token passed when an exclusive maintenance holder takes a pre-swap safety snapshot. */
	_exclusiveToken?: symbol;
}): BackupSnapshotMeta {
	const dataDir = path.resolve(/* turbopackIgnore: true */ options.dataDir ?? PATHS.data);
	assertProfileWritable(dataDir, options._exclusiveToken);
	const now = options.now ?? new Date();
	const id = makeBackupId(options.reason, now);
	const includesLibrary = options.includeLibrary !== false;
	const automatic = options.reason === "scheduled" || options.reason === "pre-update";
	const dir = backupsDirFor(dataDir);
	fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true, mode: 0o700 });

	const tmpDbSnapshot = path.join(/* turbopackIgnore: true */ dir, `.snapshot-${randomUUID()}.db`);
	const archivePath = path.join(/* turbopackIgnore: true */ dir, `${id}.tar.gz`);
	const metaPath = path.join(/* turbopackIgnore: true */ dir, `${id}.meta.json`);
	const tempArchivePath = `${archivePath}.tmp-${randomUUID()}`;

	try {
		// Pre-flight disk check for the uncompressed VACUUM INTO snapshot before allocating temp files.
		const liveDbPath = resolveAppDbPath(dataDir);
		const liveDbStat = fs.statSync(/* turbopackIgnore: true */ liveDbPath, { throwIfNoEntry: false });
		const liveWalStat = fs.statSync(/* turbopackIgnore: true */ `${liveDbPath}-wal`, { throwIfNoEntry: false });
		const estimatedSnapshotBytes = (liveDbStat?.size ?? 0) + (liveWalStat?.size ?? 0) + 1024 * 1024;
		assertSufficientDiskSpace(dir, estimatedSnapshotBytes, "creating backup snapshot");

		// Step 1: Capture atomic SQLite snapshot FIRST via VACUUM INTO so every file reference
		// recorded in the DB snapshot is already present on disk when we stream files below.
		createConsistentDbSnapshot(dataDir, tmpDbSnapshot, options._exclusiveToken);
		const dbSnapshotStat = fs.statSync(/* turbopackIgnore: true */ tmpDbSnapshot);
		if (dbSnapshotStat.size > MAX_CORE_SNAPSHOT_BYTES) {
			throw new Error("Database snapshot exceeds the 256 MiB limit for profile data outside Study Library.");
		}
		const dbCounts = readDbCountsReadOnly(tmpDbSnapshot);
		const referencedAttachmentIds = collectReferencedAttachmentIdsFromDb(tmpDbSnapshot);

		options.onAfterDbSnapshotForTest?.();

		const { counts, addEntry } = createV2FileCounter(dbCounts);
		const fileChecksums: Record<string, string> = {};
		const packedAttachmentBinaries = new Map<string, Map<string, number>>();
		const packedRootAttachmentMeta = new Map<string, { filename: string; sizeBytes: number }>();
		const packedNestedAttachmentMeta = new Map<string, { filename: string; sizeBytes: number }>();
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

		function verifyAttachmentEntryOnExport(relPath: string, diskPath: string, sizeBytes: number, digest: string): void {
			if (!relPath.startsWith("attachments/")) return;
			const parts = relPath.split("/");
			if (parts.length === 2 && parts[1]!.endsWith(".meta.json")) {
				const attId = parts[1]!.slice(0, -".meta.json".length);
				if (!isAttachmentSha256(attId)) {
					throw new Error(`Backup consistency error: invalid attachment metadata path ${relPath}`);
				}
				const metaBytes = readBoundedBufferSync(diskPath, MAX_SMALL_JSON_META_BYTES, relPath);
				if (sha256Hex(metaBytes) !== digest) {
					throw new Error(`Backup consistency error: attachment metadata ${relPath} changed during export.`);
				}
				const parsed = parseAttachmentMetaRecord(JSON.parse(metaBytes.toString("utf8")));
				if (!parsed || parsed.id !== attId) {
					throw new Error(`Backup consistency error: invalid attachment metadata for ${attId}`);
				}
				packedRootAttachmentMeta.set(attId, { filename: parsed.filename, sizeBytes: parsed.sizeBytes });
				return;
			}
			if (parts.length === 3 && isAttachmentSha256(parts[1]!)) {
				const attId = parts[1]!;
				const filename = parts[2]!;
				if (filename === "meta.json" && digest !== attId) {
					const metaBytes = readBoundedBufferSync(diskPath, MAX_SMALL_JSON_META_BYTES, relPath);
					if (sha256Hex(metaBytes) !== digest) {
						throw new Error(`Backup consistency error: attachment metadata ${relPath} changed during export.`);
					}
					const parsed = parseAttachmentMetaRecord(JSON.parse(metaBytes.toString("utf8")));
					if (!parsed || parsed.id !== attId) {
						throw new Error(`Backup consistency error: invalid attachment metadata for ${attId}`);
					}
					packedNestedAttachmentMeta.set(attId, { filename: parsed.filename, sizeBytes: parsed.sizeBytes });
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
				files.set(filename, sizeBytes);
			}
		}

		function verifyReferencedAttachmentsPacked(): void {
			for (const [attId, meta] of [...packedRootAttachmentMeta.entries(), ...packedNestedAttachmentMeta.entries()]) {
				const files = packedAttachmentBinaries.get(attId);
				const actualSize = files?.get(meta.filename);
				if (actualSize === undefined || actualSize !== meta.sizeBytes) {
					throw new Error(
						`Backup consistency error: attachment ${attId} (${meta.filename}) binary is missing or changed size during export.`,
					);
				}
			}
			for (const attId of referencedAttachmentIds) {
				const meta = packedRootAttachmentMeta.get(attId);
				if (!meta) {
					throw new Error(
						`Backup consistency error: database snapshot references attachment ${attId}, whose metadata file attachments/${attId}.meta.json is missing or deleted before packing.`,
					);
				}
				const files = packedAttachmentBinaries.get(attId);
				if (!files || files.get(meta.filename) !== meta.sizeBytes) {
					throw new Error(
						`Backup consistency error: database snapshot references attachment ${attId} (${meta.filename}), whose binary is missing or changed before packing.`,
					);
				}
			}
		}

		function* archiveEntries(): Generator<TarWriteEntry> {
			const managedFiles = collectManagedV2Files(dataDir);
			const coreBytesTotal = dbSnapshotStat.size + managedFiles.reduce((sum, file) => sum + file.size, 0);
			// The SQLite staging copy already occupies disk. Allow room for the archive,
			// including incompressible attachments, library files and tar headers.
			assertSufficientDiskSpace(dir, Math.ceil(coreBytesTotal * 1.02) + 1024 * 1024 +
				managedFiles.length * 1024, "writing backup archive");
			if (coreBytesTotal > MAX_CORE_SNAPSHOT_BYTES) {
				throw new Error("Backup exceeds the 256 MiB limit for profile data outside Study Library.");
			}

			if (++fileCount > MAX_SNAPSHOT_ENTRIES) {
				throw new Error("Backup exceeds the supported archive entry limit.");
			}
			yield {
				path: APP_DB_ARCHIVE_PATH,
				diskPath: tmpDbSnapshot,
				size: dbSnapshotStat.size,
				mtimeMs: now.getTime(),
				onDigested: (digest, actualSize) => {
					addEntry(APP_DB_ARCHIVE_PATH, actualSize);
					fileChecksums[APP_DB_ARCHIVE_PATH] = digest;
				},
			};

			for (const file of managedFiles) {
				if (++fileCount > MAX_SNAPSHOT_ENTRIES) {
					throw new Error("Backup exceeds the supported archive entry limit.");
				}
				yield {
					path: file.path,
					diskPath: file.diskPath,
					size: file.size,
					mtimeMs: file.mtimeMs,
					onDigested: (digest, actualSize) => {
						verifyAttachmentEntryOnExport(file.path, file.diskPath, actualSize, digest);
						addEntry(file.path, actualSize, undefined, file.diskPath);
						fileChecksums[file.path] = digest;
					},
				};
			}

			if (includesLibrary) {
				for (const libEntry of iterateLibraryArchiveDiskEntries(dataDir, true, automatic ? "index" : false, (size) => {
					if (size > resolveLibraryQuotaBytes()) throw new Error("Study Library exceeds its storage quota.");
					assertSufficientDiskSpace(dir, Math.ceil(size * 1.02) + 1024 * 1024, "writing library archive");
				})) {
					if (++fileCount > MAX_SNAPSHOT_ENTRIES) {
						throw new Error("Backup exceeds the supported archive entry limit.");
					}
					if ("bytes" in libEntry) {
						const digest = sha256Hex(libEntry.bytes);
						addEntry(libEntry.path, libEntry.bytes.length, libEntry.bytes);
						fileChecksums[libEntry.path] = digest;
						yield { path: libEntry.path, bytes: libEntry.bytes };
					} else {
						yield {
							path: libEntry.path,
							diskPath: libEntry.diskPath,
							size: libEntry.size,
							onDigested: (digest, actualSize) => {
								if (digest !== libEntry.expectedSha256) {
									throw new Error(`Study Library file changed during backup: ${libEntry.relPath}`);
								}
								addEntry(libEntry.path, actualSize);
								fileChecksums[libEntry.path] = digest;
							},
						};
					}
				}
			}

			verifyReferencedAttachmentsPacked();
			yield {
				path: MANIFEST_FILENAME,
				bytes: Buffer.from(`${JSON.stringify(manifest, null, "\t")}\n`, "utf8"),
				mtimeMs: now.getTime(),
			};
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

		renameRetryingSync(
			/* turbopackIgnore: true */ tempArchivePath,
			/* turbopackIgnore: true */ archivePath,
			false,
			options._exclusiveToken,
		);
		try {
			writeFileAtomicSync(metaPath, `${JSON.stringify(meta, null, "\t")}\n`, {
				mode: 0o600,
				exclusiveToken: options._exclusiveToken,
			});
		} catch (err) {
			fs.rmSync(/* turbopackIgnore: true */ archivePath, { force: true });
			throw err;
		}
		// Defer automatic rotation until a replace preview has verified the full archive.
		if (!automatic) pruneOldBackups(dir, id);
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
	const resolved = path.resolve(/* turbopackIgnore: true */ options.dataDir ?? PATHS.data);
	assertProfileAdmitsRootQueueWork(resolved);
	return enqueueNamedSerialWork(
		"backup",
		() => {
			assertProfileAdmitsRootQueueWork(resolved);
			return enqueueLibraryWork(() =>
				enqueueSqliteGoalWork(() =>
					enqueueSqliteLearnerWork(() =>
						enqueueSqliteExamSimWork(() =>
							enqueueSqliteActivityWork(() => createBackupSnapshotV2({ ...options, dataDir: resolved })),
						),
					),
				),
			);
		},
		resolved,
	);
}

/** Metadata only. Never copy profile text or tutor requests into the inventory. */
export function privacySummary() {
	const tutor = resolveRoleSpec("teacher", stores.settingsStore.readSettings());
	return withAppReadTransaction(db => {
		const rules = readRules(db);
		return {
			dataDir: PATHS.data,
			backupDir: backupsDirFor(PATHS.data),
			tutor: tutor ? tutor.provider + " / " + tutor.id : null,
			sharing: rules.share,
			exclusions: rules.excluded.length,
			profileUpdatedAt: readPersonalProfile(db).updatedAt ?? null,
		};
	});
}

/** Count SQLite + file-based domains of the live profile in one consistent read snapshot. */
export function inspectDataDirCountsV2(dataDir?: string): BackupCounts {
	const resolved = path.resolve(/* turbopackIgnore: true */ dataDir ?? PATHS.data);
	assertProfileReady(resolved);
	assertProfileAccessAllowedReadOnly(resolved);
	const dbCounts = withAppReadTransaction((db) => {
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
	}, resolved);
	const { counts, addEntry } = createV2FileCounter(dbCounts);
	const dbStat = fs.statSync(/* turbopackIgnore: true */ resolveAppDbPath(resolved), { throwIfNoEntry: false });
	if (dbStat) counts.coreBytes = (counts.coreBytes ?? 0) + dbStat.size;
	for (const file of collectManagedV2Files(resolved)) {
		addEntry(file.path, file.size, undefined, file.diskPath);
	}
	return { ...counts, ...inspectLibraryStorageStats(resolved) };
}

/** List stored V1 and V2 backup snapshots after read-only/quarantine checks. */
export function listBackupSnapshotsV2(dataDir?: string): BackupSnapshotMeta[] {
	const resolved = path.resolve(/* turbopackIgnore: true */ dataDir ?? PATHS.data);
	assertProfileReady(resolved);
	assertProfileAccessAllowedReadOnly(resolved);
	return listBackupSnapshotsInDir(backupsDirFor(resolved));
}

function webStreamFromOpenFd(fd: number): ReadableStream<Uint8Array> {
	const nodeStream = fs.createReadStream("", { fd, autoClose: true, highWaterMark: STREAM_CHUNK_BYTES });
	let fdClosed = false;
	nodeStream.once("close", () => {
		fdClosed = true;
	});
	return new ReadableStream<Uint8Array>({
		start(controller) {
			nodeStream.on("data", (chunk) => {
				const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
				controller.enqueue(new Uint8Array(buf));
				nodeStream.pause();
			});
			nodeStream.on("end", () => {
				try {
					controller.close();
				} catch {
					/* already closed/cancelled */
				}
			});
			nodeStream.on("error", (err) => {
				try {
					controller.error(err);
				} catch {
					/* already closed/cancelled */
				}
			});
		},
		pull() {
			nodeStream.resume();
		},
		cancel() {
			nodeStream.destroy();
			if (fdClosed) return;
			return new Promise<void>((resolve) => nodeStream.once("close", () => resolve()));
		},
	});
}

/**
 * Open a stored backup archive for streaming. Uses a concrete file descriptor so a slow or
 * cancelled HTTP stream releases the Windows handle deterministically.
 */
export async function openBackupArchiveStreamV2(
	id: string,
	dataDir?: string,
): Promise<{ meta: BackupSnapshotMeta; sizeBytes: number; stream: ReadableStream<Uint8Array> } | null> {
	if (!isValidBackupId(id)) return null;
	const resolved = path.resolve(/* turbopackIgnore: true */ dataDir ?? PATHS.data);
	return enqueueNamedSerialWork(
		"backup",
		() => {
			assertProfileReady(resolved);
			assertProfileAdmitsRootQueueWork(resolved);
			assertProfileAccessAllowedReadOnly(resolved);
			const dir = backupsDirFor(resolved);
			const archivePath = path.join(/* turbopackIgnore: true */ dir, `${id}.tar.gz`);
			const metaPath = path.join(/* turbopackIgnore: true */ dir, `${id}.meta.json`);
			if (
				!fs.existsSync(/* turbopackIgnore: true */ archivePath) ||
				!fs.existsSync(/* turbopackIgnore: true */ metaPath)
			) {
				return null;
			}
			const meta = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ metaPath, "utf8")) as BackupSnapshotMeta;
			const fd = fs.openSync(/* turbopackIgnore: true */ archivePath, "r");
			let stat: fs.Stats;
			try {
				stat = fs.fstatSync(fd);
				if (!stat.isFile()) {
					fs.closeSync(fd);
					return null;
				}
			} catch (err) {
				try {
					fs.closeSync(fd);
				} catch {
					/* ignore */
				}
				throw err;
			}
			return { meta, sizeBytes: stat.size, stream: webStreamFromOpenFd(fd) };
		},
		resolved,
	);
}

/** Delete a stored backup snapshot under the `backup` serialization. */
export async function deleteBackupSnapshotV2(id: string, dataDir?: string): Promise<boolean> {
	if (!isValidBackupId(id)) return false;
	const resolved = path.resolve(/* turbopackIgnore: true */ dataDir ?? PATHS.data);
	return enqueueNamedSerialWork(
		"backup",
		() => {
			assertProfileReady(resolved);
			assertProfileAdmitsRootQueueWork(resolved);
			assertProfileWritable(resolved);
			const dir = backupsDirFor(resolved);
			const archivePath = path.join(/* turbopackIgnore: true */ dir, `${id}.tar.gz`);
			const metaPath = path.join(/* turbopackIgnore: true */ dir, `${id}.meta.json`);
			if (
				!fs.existsSync(/* turbopackIgnore: true */ archivePath) &&
				!fs.existsSync(/* turbopackIgnore: true */ metaPath)
			) {
				return false;
			}
			fs.rmSync(/* turbopackIgnore: true */ archivePath, { force: true });
			fs.rmSync(/* turbopackIgnore: true */ metaPath, { force: true });
			return true;
		},
		resolved,
	);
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
			if (manifestMeta.size > MAX_MANIFEST_BYTES) {
				throw new Error(
					`backup-manifest.json exceeds maximum supported size (${Math.round(MAX_MANIFEST_BYTES / (1024 * 1024))} MiB).`,
				);
			}
			const parsed = JSON.parse(
				readBoundedUtf8FileSync(manifestMeta.diskPath, MAX_MANIFEST_BYTES, MANIFEST_FILENAME),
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
	const stagedRootAttachmentMeta = new Map<string, { filename: string; sizeBytes: number }>();
	const stagedAttachmentBinaries = new Map<string, Map<string, number>>();

	const stagedByPath = new Map(staged.map((e) => [e.path, e]));
	const isCanonicalExtractedAttachmentEntry = (entry: StagedTarEntryMeta): boolean => {
		if (!entry.path.startsWith("attachments/") || !entry.path.toLowerCase().endsWith(".extracted.json")) return false;
		if (isDerivedOrForbiddenPath(entry.path, true)) return false;
		const parts = entry.path.split("/");
		if (parts.length !== 3 || !isAttachmentSha256(parts[1]!) || entry.sha256 !== parts[1]) return false;
		const metaEntry = stagedByPath.get(`attachments/${parts[1]}.meta.json`);
		if (!metaEntry) return false;
		try {
			const parsed = parseAttachmentMetaRecord(
				JSON.parse(readBoundedUtf8FileSync(metaEntry.diskPath, MAX_SMALL_JSON_META_BYTES, metaEntry.path)),
			);
			return parsed.id === parts[1] && parsed.filename === parts[2];
		} catch {
			return false;
		}
	};

	for (const entry of staged) {
		if (entry.path === MANIFEST_FILENAME) continue;
		if (!isCanonicalExtractedAttachmentEntry(entry) && !isAllowed(entry.path)) {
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
						JSON.parse(readBoundedUtf8FileSync(entry.diskPath, MAX_SMALL_JSON_META_BYTES, entry.path)),
					);
					if (!parsed || parsed.id !== attId) throw new Error("invalid metadata");
					stagedRootAttachmentMeta.set(attId, { filename: parsed.filename, sizeBytes: parsed.sizeBytes });
				} catch {
					throw new Error(`Invalid attachment metadata in backup: ${entry.path}`);
				}
			} else if (parts.length === 3 && isAttachmentSha256(parts[1] ?? "")) {
				const attId = parts[1]!;
				const filename = parts[2]!;
				if (filename === "meta.json" && entry.sha256 !== attId) {
					try {
						const parsed = parseAttachmentMetaRecord(
							JSON.parse(readBoundedUtf8FileSync(entry.diskPath, MAX_SMALL_JSON_META_BYTES, entry.path)),
						);
						if (!parsed || parsed.id !== attId) throw new Error("invalid metadata");
					} catch {
						throw new Error(`Invalid attachment metadata in backup: ${entry.path}`);
					}
				} else {
					if (entry.sha256 !== attId) {
						throw new Error(
							`Backup attachment integrity check failed: binary ${entry.path} SHA-256 (${entry.sha256}) does not match attachment ID ${attId}.`,
						);
					}
					let files = stagedAttachmentBinaries.get(attId);
					if (!files) {
						files = new Map<string, number>();
						stagedAttachmentBinaries.set(attId, files);
					}
					files.set(filename, entry.size);
				}
			} else {
				throw new Error(`Invalid attachment path in backup: ${entry.path}`);
			}
		}
		dataEntries.push(entry);
		byPath.set(entry.path, entry);
	}

	for (const [attId, meta] of stagedRootAttachmentMeta.entries()) {
		const files = stagedAttachmentBinaries.get(attId);
		if (!files || files.get(meta.filename) !== meta.sizeBytes) {
			throw new Error(
				`Backup attachment integrity check failed: metadata attachments/${attId}.meta.json references ${meta.filename} (${meta.sizeBytes} bytes), which is missing or size-mismatched in archive.`,
			);
		}
	}

	if (manifest) {
		if (typeof manifest.includesLibrary === "boolean" && manifest.includesLibrary !== byPath.has(LIBRARY_ARCHIVE_CATALOG)) {
			throw new Error("Backup manifest and Study Library contents do not match.");
		}
		if (manifest.fileChecksums && typeof manifest.fileChecksums === "object") {
			const manifestPaths = new Map<string, string>();
			for (const relPath of Object.keys(manifest.fileChecksums)) {
				if (!isValidBundleRelativePath(relPath)) {
					throw new Error(`Invalid bundle relative path in backup manifest: ${relPath}`);
				}
				const key = canonicalBundlePathKey(relPath);
				const previous = manifestPaths.get(key);
				if (previous !== undefined) {
					throw new Error(
						`Duplicate case-folded path in backup manifest: ${relPath} (collides with ${previous})`,
					);
				}
				manifestPaths.set(key, relPath);
			}
			for (const [relPath, expectedHash] of Object.entries(manifest.fileChecksums)) {
				const entry = byPath.get(relPath);
				if (!entry) {
					// Historical V1 archives may include now-excluded derived/cache entries in their manifest.
					// Plugin credential entries are likewise tolerated in V2 archives written before
					// their exclusion. Only tolerate entries that were actually staged (and removed
					// as disallowed, with a warning) and match their hash; secrets are never persisted.
					if (formatVersion === BACKUP_ARCHIVE_FORMAT_VERSION_V1 || isPluginCredentialRelativePath(relPath.split("/"))) {
						const skipped = stagedByPath.get(relPath);
						if (skipped && skipped.path !== MANIFEST_FILENAME) {
							if (skipped.sha256 !== expectedHash) {
								throw new Error(`Backup integrity check failed: checksum mismatch for ${relPath}`);
							}
							continue;
						}
					}
					throw new Error(`Backup integrity check failed: missing file ${relPath}`);
				}
				if (entry.sha256 !== expectedHash) {
					throw new Error(`Backup integrity check failed: checksum mismatch for ${relPath}`);
				}
			}
		}
	}

	return { formatVersion, dataEntries, warnings, manifest };
}

function verifyReferencedAttachmentsResolvable(
	dbPath: string,
	primaryDir: string,
	options?: {
		knownSha256ByRelPath?: ReadonlyMap<string, string>;
	},
): void {
	const referencedIds = collectReferencedAttachmentIdsFromDb(dbPath);
	for (const attId of referencedIds) {
		const resolved = resolveAttachmentFile(attId, primaryDir);
		if (!resolved) {
			throw new Error(
				`Backup attachment integrity check failed: database references attachment ${attId}, which cannot be resolved via resolveAttachmentFile() (missing binary or attachments/${attId}.meta.json).`,
			);
		}
		const relPath = `attachments/${attId}/${resolved.meta.filename}`;
		const actualSha =
			options?.knownSha256ByRelPath?.get(relPath) ??
			hashFileStreamedSha256(resolved.filePath);
		if (actualSha !== attId) {
			throw new Error(
				`Backup attachment integrity check failed: binary for referenced attachment ${attId} (${resolved.meta.filename}) SHA-256 (${actualSha}) does not match attachment ID.`,
			);
		}
	}
}

function isNonSymlinkTargetEntry(baseDir: string, relPath: string): boolean {
	let current = baseDir;
	const parts = relPath.split("/");
	for (let i = 0; i < parts.length; i++) {
		current = path.join(/* turbopackIgnore: true */ current, parts[i]!);
		const st = fs.lstatSync(/* turbopackIgnore: true */ current, { throwIfNoEntry: false });
		if (!st || st.isSymbolicLink()) return false;
		if (i < parts.length - 1 && !st.isDirectory()) return false;
	}
	return true;
}

/**
 * Dry-run merge attachment integrity check with exact per-path precedence matching
 * `prepareMergedFilesInStaging()` (existing non-symlink target path wins, even if it is a colliding directory or corrupt file).
 */
function verifyDryRunMergedAttachmentsResolvable(
	dbPath: string,
	targetDir: string,
	stageDir: string,
	stagedSha256ByRelPath: ReadonlyMap<string, string>,
): void {
	const referencedIds = collectReferencedAttachmentIdsFromDb(dbPath);
	for (const attId of referencedIds) {
		const hasTargetMeta = isNonSymlinkTargetEntry(targetDir, `attachments/${attId}.meta.json`);
		const meta = hasTargetMeta ? readAttachmentMeta(attId, targetDir) : readAttachmentMeta(attId, stageDir);
		if (!meta) {
			throw new Error(
				`Backup attachment integrity check failed: database references attachment ${attId}, whose metadata attachments/${attId}.meta.json cannot be resolved in merged profile.`,
			);
		}
		const targetAttDir = path.join(/* turbopackIgnore: true */ targetDir, "attachments", attId);
		const targetAttDirStat = isNonSymlinkTargetEntry(targetDir, `attachments/${attId}`)
			? fs.lstatSync(/* turbopackIgnore: true */ targetAttDir, { throwIfNoEntry: false })
			: undefined;
		if (targetAttDirStat && (!targetAttDirStat.isDirectory() || targetAttDirStat.isSymbolicLink())) {
			throw new Error(
				`Backup attachment integrity check failed: target path attachments/${attId} collides with attachment directory.`,
			);
		}
		const targetBinPath = path.join(/* turbopackIgnore: true */ targetAttDir, meta.filename);
		const targetBinStat = isNonSymlinkTargetEntry(targetDir, `attachments/${attId}/${meta.filename}`)
			? fs.lstatSync(/* turbopackIgnore: true */ targetBinPath, { throwIfNoEntry: false })
			: undefined;
		if (targetBinStat !== undefined) {
			if (!targetBinStat.isFile() || targetBinStat.isSymbolicLink() || targetBinStat.size !== meta.sizeBytes) {
				throw new Error(
					`Backup attachment integrity check failed: target path attachments/${attId}/${meta.filename} cannot be resolved as a valid attachment file.`,
				);
			}
			const actualSha = hashFileStreamedSha256(targetBinPath);
			if (actualSha !== attId) {
				throw new Error(
					`Backup attachment integrity check failed: binary for referenced attachment ${attId} (${meta.filename}) SHA-256 (${actualSha}) does not match attachment ID.`,
				);
			}
			continue;
		}
		const stageBinPath = path.join(/* turbopackIgnore: true */ stageDir, "attachments", attId, meta.filename);
		const stageBinStat = fs.lstatSync(/* turbopackIgnore: true */ stageBinPath, { throwIfNoEntry: false });
		if (!stageBinStat || !stageBinStat.isFile() || stageBinStat.isSymbolicLink() || stageBinStat.size !== meta.sizeBytes) {
			throw new Error(
				`Backup attachment integrity check failed: database references attachment ${attId}, which cannot be resolved via resolveAttachmentFile() (missing binary or attachments/${attId}.meta.json).`,
			);
		}
		const relPath = `attachments/${attId}/${meta.filename}`;
		const actualSha = stagedSha256ByRelPath.get(relPath) ?? hashFileStreamedSha256(stageBinPath);
		if (actualSha !== attId) {
			throw new Error(
				`Backup attachment integrity check failed: binary for referenced attachment ${attId} (${meta.filename}) SHA-256 (${actualSha}) does not match attachment ID.`,
			);
		}
	}
}

function computeRestoredCounts(stagedDbPath: string, dataEntries: readonly StagedTarEntryMeta[], learning = true): BackupCounts {
	const dbCounts = learning ? readDbCountsReadOnly(stagedDbPath) : emptyCounts();
	const { counts, addEntry } = createV2FileCounter(dbCounts);
	for (const entry of dataEntries) {
		if (
			entry.path === LIBRARY_ARCHIVE_CATALOG ||
			entry.path === "graph/nodes.jsonl" ||
			entry.path === "graph/chains.jsonl" ||
			entry.path === "core-plugin-data/flashcards/flashcards.json"
		) {
			addEntry(entry.path, entry.size, undefined, entry.diskPath);
		} else if (entry.path !== APP_DB_ARCHIVE_PATH) {
			addEntry(entry.path, entry.size);
		}
	}
	if (learning) counts.coreBytes = (counts.coreBytes ?? 0) + fs.statSync(/* turbopackIgnore: true */ stagedDbPath).size;
	return counts;
}

const EXAM_STATUS_RANK: Readonly<Record<string, number>> = {
	draft: 0,
	in_progress: 1,
	submitted: 2,
	graded: 3,
};

function parseTimestampMs(value: unknown): number {
	if (typeof value !== "string" || !value) return -Infinity;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : -Infinity;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function setOwnProp<T>(obj: Record<string, T>, key: string, value: T): void {
	Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

const isNotesSourceLike = (value: unknown): value is NotesSource =>
	isPlainObject(value) &&
	typeof value.id === "string" &&
	typeof value.filePath === "string" &&
	typeof value.importedAt === "string";

/** Mirrors the legacy importer's graph/sources.json rule: newer importedAt owns
 * the head, extractions union by startedAt in target-first order. */
function mergeGraphSourcesText(existingText: string, incomingText: string): string | null {
	let existingParsed: unknown;
	try {
		existingParsed = JSON.parse(existingText) as unknown;
	} catch {
		// Like the legacy importer, recover corrupt target sources from valid incoming sources.
		existingParsed = {};
	}
	const incomingParsed = JSON.parse(incomingText) as unknown;
	if (!isPlainObject(existingParsed) || !isPlainObject(incomingParsed)) return null;
	const mergedSources: Record<string, NotesSource> = {};
	for (const [id, src] of Object.entries(existingParsed)) {
		if (isNotesSourceLike(src)) setOwnProp(mergedSources, id, src);
	}
	let changed = false;
	for (const [id, rawSrc] of Object.entries(incomingParsed)) {
		if (!isNotesSourceLike(rawSrc)) continue;
		const existing = Object.hasOwn(mergedSources, id) ? mergedSources[id] : undefined;
		if (!existing) {
			setOwnProp(mergedSources, id, rawSrc);
			changed = true;
			continue;
		}
		const unionExtractions = [...(existing.extractions ?? [])];
		const seenStarts = new Set(unionExtractions.map((ext) => ext.startedAt));
		let extractionsAdded = false;
		for (const ext of rawSrc.extractions ?? []) {
			if (!seenStarts.has(ext.startedAt)) {
				seenStarts.add(ext.startedAt);
				unionExtractions.push(ext);
				extractionsAdded = true;
			}
		}
		if (parseTimestampMs(rawSrc.importedAt) > parseTimestampMs(existing.importedAt)) {
			setOwnProp(mergedSources, id, {
				...rawSrc,
				...(unionExtractions.length > 0 ? { extractions: unionExtractions } : {}),
			});
			changed = true;
		} else if (extractionsAdded) {
			setOwnProp(mergedSources, id, { ...existing, extractions: unionExtractions });
			changed = true;
		}
	}
	return changed ? `${JSON.stringify(mergedSources, null, "\t")}\n` : null;
}

/** Target folders and placements are authoritative; only missing folders and
 * conflict-free missing placements are added from the incoming profile. */
function mergeGraphSourceOrganizationText(existingText: string, incomingText: string): string | null {
	let baseOrg: SourceOrganization;
	try {
		baseOrg = parseSourceOrganization(JSON.parse(existingText));
	} catch {
		baseOrg = emptySourceOrganization();
	}
	const incomingOrg = parseSourceOrganization(JSON.parse(incomingText));
	const folderIds = new Set(baseOrg.folders.map((folder) => folder.id));
	const mergedFolders = [...baseOrg.folders];
	for (const folder of incomingOrg.folders) {
		if (!folderIds.has(folder.id)) {
			mergedFolders.push(folder);
			folderIds.add(folder.id);
		}
	}
	const mergedPlacements: SourceOrganization["placements"] = {};
	for (const [sourceId, placement] of Object.entries(baseOrg.placements)) {
		setOwnProp(mergedPlacements, sourceId, placement);
	}
	for (const [sourceId, placement] of Object.entries(incomingOrg.placements)) {
		if (!Object.hasOwn(mergedPlacements, sourceId) && (placement.folderId === null || folderIds.has(placement.folderId))) {
			setOwnProp(mergedPlacements, sourceId, placement);
		}
	}
	const mergedOrg = parseSourceOrganization({ version: 1, folders: mergedFolders, placements: mergedPlacements });
	return canonicalJsonString(mergedOrg) === canonicalJsonString(baseOrg)
		? null
		: `${JSON.stringify(mergedOrg, null, "\t")}\n`;
}

/** Positions union per node key; the file-wide updatedAt decides the winner,
 * with the target preferred on equal timestamps. */
function mergeGraphPositionsText(existingText: string, incomingText: string): string | null {
	const targetParsed = JSON.parse(existingText) as unknown;
	const incomingParsed = JSON.parse(incomingText) as unknown;
	if (!isPlainObject(targetParsed) || !isPlainObject(incomingParsed)) return null;
	const targetPos = isPlainObject(targetParsed.positions) ? targetParsed.positions : {};
	const incomingPos = isPlainObject(incomingParsed.positions) ? incomingParsed.positions : {};
	const targetUpdatedAt = typeof targetParsed.updatedAt === "string" ? targetParsed.updatedAt : "";
	const incomingUpdatedAt = typeof incomingParsed.updatedAt === "string" ? incomingParsed.updatedAt : "";
	const incomingNewer = parseTimestampMs(incomingUpdatedAt) > parseTimestampMs(targetUpdatedAt);
	const mergedPositions: Record<string, Position> = {};
	const ordered = incomingNewer
		? [targetPos, incomingPos]
		: [incomingPos, targetPos];
	for (const positions of ordered) {
		for (const [key, value] of Object.entries(positions)) {
			if (isPlainObject(value) && typeof value.x === "number" && typeof value.y === "number") {
				setOwnProp(mergedPositions, key, { x: value.x, y: value.y });
			}
		}
	}
	const nextUpdatedAt = incomingNewer ? incomingUpdatedAt : targetUpdatedAt || incomingUpdatedAt;
	const nextObj = { positions: mergedPositions, updatedAt: nextUpdatedAt };
	if (canonicalJsonString(nextObj) === canonicalJsonString({ positions: targetPos, updatedAt: targetUpdatedAt })) {
		return null;
	}
	return `${JSON.stringify(nextObj, null, "\t")}\n`;
}

function unionStringArray(existing: unknown, incoming: unknown): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const list of [existing, incoming]) {
		if (!Array.isArray(list)) continue;
		for (const item of list) {
			if (typeof item !== "string" || !item || seen.has(item)) continue;
			seen.add(item);
			out.push(item);
		}
	}
	return out;
}

function mergeRecordByUpdatedAtWithUnions<T extends { updatedAt?: string }>(
	existing: T,
	incoming: T,
	unionFields: readonly string[],
): T {
	const incomingNewer = parseTimestampMs(incoming.updatedAt) > parseTimestampMs(existing.updatedAt);
	const merged: Record<string, unknown> = incomingNewer
		? { ...(existing as Record<string, unknown>), ...(incoming as Record<string, unknown>) }
		: { ...(incoming as Record<string, unknown>), ...(existing as Record<string, unknown>) };
	for (const field of unionFields) {
		merged[field] = unionStringArray(
			(existing as Record<string, unknown>)[field],
			(incoming as Record<string, unknown>)[field],
		);
	}
	return merged as T;
}

function evidenceAdjustmentKey(adj: EvidenceAdjustment): string {
	return typeof adj.id === "string" && adj.id.length > 0 ? adj.id : canonicalJsonString(adj);
}

/**
 * Merges append-only correction histories without re-timestamping them: array order is the applied
 * order (`isEvidenceExcluded`/`effectiveAssessmentOf` read it backwards), regardless of `at`.
 * Shared correction IDs anchor the two sequences, so each history keeps its order instead of the
 * result depending on merge direction. Corrections from only one history are interleaved with the
 * target history first, matching the previous merge order.
 */
function mergeEvidenceAdjustments(
	existing: readonly EvidenceAdjustment[],
	incoming: readonly EvidenceAdjustment[],
): EvidenceAdjustment[] {
	const byKey = new Map<string, EvidenceAdjustment>();
	const collect = (list: readonly EvidenceAdjustment[]): string[] => {
		const keys: string[] = [];
		const seen = new Set<string>();
		for (const adj of list) {
			const key = evidenceAdjustmentKey(adj);
			const previous = byKey.get(key);
			if (!previous) {
				byKey.set(key, adj);
			} else if (canonicalJsonString(previous) !== canonicalJsonString(adj)) {
				throw new Error(`Evidence adjustment ID conflict: "${key}" carries different payloads.`);
			}
			if (!seen.has(key)) {
				seen.add(key);
				keys.push(key);
			}
		}
		return keys;
	};
	const existingKeys = collect(existing);
	const incomingKeys = collect(incoming);
	const existingPositions = new Map<string, number>(existingKeys.map((key, index) => [key, index] as const));
	const incomingPositions = new Map<string, number>(incomingKeys.map((key, index) => [key, index] as const));
	const mergedKeys: string[] = [];
	let existingIndex = 0;
	let incomingIndex = 0;
	while (existingIndex < existingKeys.length || incomingIndex < incomingKeys.length) {
		if (existingIndex >= existingKeys.length) {
			mergedKeys.push(incomingKeys[incomingIndex++]!);
			continue;
		}
		if (incomingIndex >= incomingKeys.length) {
			mergedKeys.push(existingKeys[existingIndex++]!);
			continue;
		}
		const existingKey = existingKeys[existingIndex]!;
		const incomingKey = incomingKeys[incomingIndex]!;
		if (existingKey === incomingKey) {
			mergedKeys.push(existingKey);
			existingIndex++;
			incomingIndex++;
			continue;
		}
		const existingKeyPendingInIncoming = (incomingPositions.get(existingKey) ?? -1) >= incomingIndex;
		const incomingKeyPendingInExisting = (existingPositions.get(incomingKey) ?? -1) >= existingIndex;
		if (existingKeyPendingInIncoming && incomingKeyPendingInExisting) {
			throw new Error(
				`Evidence adjustment order conflict: "${existingKey}" and "${incomingKey}" appear in opposite orders.`,
			);
		}
		// Take the head the other history does not constrain yet. Independent heads keep the
		// existing-first order; only shared corrections move the insertion point.
		if (existingKeyPendingInIncoming) {
			mergedKeys.push(incomingKey);
			incomingIndex++;
		} else {
			mergedKeys.push(existingKey);
			existingIndex++;
		}
	}
	return mergedKeys.map((key) => byKey.get(key)!);
}

interface SqliteMergeStats {
	chatsCreated: number;
	chatsUpdated: number;
	chatsSkipped: number;
}

interface FullChatDbRow {
	id: string;
	version: number;
	title: string;
	kind: string;
	auto_title_pending: number;
	created_at: string;
	updated_at: string;
	modified_at: string;
	message_count: number;
	phase: string;
	pending_question: number;
	pending_problem: number;
	goal_id: string | null;
	roadmap_node_id: string | null;
	subject: string | null;
	topic: string | null;
	learning_context_json: string | null;
	settings_json: string | null;
	tree_json: string | null;
	turns_json: string | null;
	extractions_json: string | null;
	side_chats_json: string | null;
}

function parseChatActivityArray(value: string | null): unknown[] {
	if (typeof value !== "string" || value.length === 0) return [];
	try {
		const parsed = JSON.parse(value) as unknown;
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

function effectiveChatRowModifiedAt(row: FullChatDbRow): string {
	return effectiveChatModifiedAt({
		id: row.id,
		title: row.title,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		modifiedAt: row.modified_at,
		messages: [],
		sideChats: parseChatActivityArray(row.side_chats_json) as ChatRecordWithModifiedAt["sideChats"],
		turns: parseChatActivityArray(row.turns_json) as ChatRecordWithModifiedAt["turns"],
		extractions: parseChatActivityArray(row.extractions_json) as ChatRecordWithModifiedAt["extractions"],
	});
}

/**
 * Atomically merges `incomingDbPath` into `mergedDbPath` inside ONE SQLite transaction,
 * respecting every per-domain conflict rule and preserving all evidence & adjustments losslessly.
 * Flushes WAL to `DELETE` mode, closes handle, and verifies DB + FK integrity before returning.
 */
function mergeSqliteDatabasesInStaging(mergedDbPath: string, incomingDbPath: string): SqliteMergeStats {
	const stats: SqliteMergeStats = { chatsCreated: 0, chatsUpdated: 0, chatsSkipped: 0 };
	const targetDb = new DatabaseSync(mergedDbPath);
	const incomingDb = new DatabaseSync(incomingDbPath, { readOnly: true });
	try {
		targetDb.exec("PRAGMA journal_mode = WAL;");
		targetDb.exec("PRAGMA foreign_keys = ON;");
		targetDb.exec("PRAGMA busy_timeout = 5000;");
		targetDb.exec("PRAGMA synchronous = FULL;");
		ensureAppDbSchema(targetDb);

		targetDb.exec("BEGIN IMMEDIATE;");
		try {
			// 1. Chats (+ chat_messages + chat_image_snapshots)
			const incomingChatsStmt = incomingDb.prepare("SELECT * FROM chats");
			const selectTargetChat = targetDb.prepare("SELECT * FROM chats WHERE id = ?");
			const upsertChat = targetDb.prepare(
				`INSERT INTO chats (
					id, version, title, kind, auto_title_pending,
					created_at, updated_at, modified_at,
					message_count, phase, pending_question, pending_problem,
					goal_id, roadmap_node_id, subject, topic,
					learning_context_json, settings_json, tree_json,
					turns_json, extractions_json, side_chats_json
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					version = excluded.version,
					title = excluded.title,
					kind = excluded.kind,
					auto_title_pending = excluded.auto_title_pending,
					created_at = excluded.created_at,
					updated_at = excluded.updated_at,
					modified_at = excluded.modified_at,
					message_count = excluded.message_count,
					phase = excluded.phase,
					pending_question = excluded.pending_question,
					pending_problem = excluded.pending_problem,
					goal_id = excluded.goal_id,
					roadmap_node_id = excluded.roadmap_node_id,
					subject = excluded.subject,
					topic = excluded.topic,
					learning_context_json = excluded.learning_context_json,
					settings_json = excluded.settings_json,
					tree_json = excluded.tree_json,
					turns_json = excluded.turns_json,
					extractions_json = excluded.extractions_json,
					side_chats_json = excluded.side_chats_json`,
			);
			const selectIncomingMsg = incomingDb.prepare("SELECT messages_json FROM chat_messages WHERE chat_id = ?");
			const upsertMsg = targetDb.prepare(
				`INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)
				ON CONFLICT(chat_id) DO UPDATE SET messages_json = excluded.messages_json`,
			);
			const selectIncomingSnaps = incomingDb.prepare(
				"SELECT snapshot_id, mime_type, data, width, height FROM chat_image_snapshots WHERE chat_id = ?",
			);
			const upsertSnap = targetDb.prepare(
				`INSERT OR REPLACE INTO chat_image_snapshots (chat_id, snapshot_id, mime_type, data, width, height)
				VALUES (?, ?, ?, ?, ?, ?)`,
			);

			for (const inc of incomingChatsStmt.iterate() as Iterable<FullChatDbRow>) {
				const existing = selectTargetChat.get(inc.id) as FullChatDbRow | undefined;
				let shouldWrite = false;
				if (!existing) {
					shouldWrite = true;
					stats.chatsCreated++;
				} else if (existing.version > CURRENT_CHAT_VERSION) {
					stats.chatsSkipped++;
				} else {
					const incMs = parseTimestampMs(effectiveChatRowModifiedAt(inc));
					const exMs = parseTimestampMs(effectiveChatRowModifiedAt(existing));
					if (incMs > exMs) {
						shouldWrite = true;
						stats.chatsUpdated++;
					} else {
						stats.chatsSkipped++;
					}
				}
				if (shouldWrite) {
					upsertChat.run(
						inc.id,
						inc.version,
						inc.title,
						inc.kind,
						inc.auto_title_pending,
						inc.created_at,
						inc.updated_at,
						inc.modified_at,
						inc.message_count,
						inc.phase,
						inc.pending_question,
						inc.pending_problem,
						inc.goal_id,
						inc.roadmap_node_id,
						inc.subject,
						inc.topic,
						inc.learning_context_json,
						inc.settings_json,
						inc.tree_json,
						inc.turns_json,
						inc.extractions_json,
						inc.side_chats_json,
					);
					const msgRow = selectIncomingMsg.get(inc.id) as { messages_json: string } | undefined;
					upsertMsg.run(inc.id, msgRow?.messages_json ?? "[]");
					for (const s of selectIncomingSnaps.iterate(inc.id) as Iterable<{
						snapshot_id: string;
						mime_type: string;
						data: string;
						width: number | null;
						height: number | null;
					}>) {
						upsertSnap.run(inc.id, s.snapshot_id, s.mime_type, s.data, s.width, s.height);
					}
				}
			}

			// 2. Jobs (newer updated_at wins; equal preserves target)
			const incomingJobsStmt = incomingDb.prepare(
				"SELECT id, chat_id, tool_call_id, kind, status, created_at, updated_at, payload_json FROM jobs",
			);
			const selectTargetJob = targetDb.prepare("SELECT updated_at FROM jobs WHERE id = ?");
			const upsertJob = targetDb.prepare(
				`INSERT INTO jobs (id, chat_id, tool_call_id, kind, status, created_at, updated_at, payload_json)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					chat_id = excluded.chat_id,
					tool_call_id = excluded.tool_call_id,
					kind = excluded.kind,
					status = excluded.status,
					created_at = excluded.created_at,
					updated_at = excluded.updated_at,
					payload_json = excluded.payload_json`,
			);
			for (const job of incomingJobsStmt.iterate() as Iterable<{
				id: string;
				chat_id: string;
				tool_call_id: string;
				kind: string;
				status: string;
				created_at: string;
				updated_at: string;
				payload_json: string;
			}>) {
				const existing = selectTargetJob.get(job.id) as { updated_at: string } | undefined;
				if (!existing || parseTimestampMs(job.updated_at) > parseTimestampMs(existing.updated_at)) {
					upsertJob.run(
						job.id,
						job.chat_id,
						job.tool_call_id,
						job.kind,
						job.status,
						job.created_at,
						job.updated_at,
						job.payload_json,
					);
				}
			}

			// 3. Competencies (updatedAt + union aliases, goalIds, roadmapNodeIds)
			const incomingCompsStmt = incomingDb.prepare("SELECT payload_json FROM competencies ORDER BY rowid ASC");
			const selectTargetComp = targetDb.prepare("SELECT payload_json FROM competencies WHERE id = ?");
			const upsertComp = targetDb.prepare(
				`INSERT INTO competencies (id, subject, topic, title, archived, merged_into_id, updated_at, payload_json)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					subject = excluded.subject,
					topic = excluded.topic,
					title = excluded.title,
					archived = excluded.archived,
					merged_into_id = excluded.merged_into_id,
					updated_at = excluded.updated_at,
					payload_json = excluded.payload_json`,
			);
			for (const row of incomingCompsStmt.iterate() as Iterable<{ payload_json: string }>) {
				const inc = JSON.parse(row.payload_json) as CompetencyRecord;
				const exRow = selectTargetComp.get(inc.id) as { payload_json: string } | undefined;
				const next = exRow
					? mergeRecordByUpdatedAtWithUnions(JSON.parse(exRow.payload_json) as CompetencyRecord, inc, [
							"aliases",
							"goalIds",
							"roadmapNodeIds",
						])
					: inc;
				upsertComp.run(
					next.id,
					next.subject,
					next.topic,
					next.title,
					next.archived ? 1 : 0,
					next.mergedIntoId ?? null,
					next.updatedAt,
					JSON.stringify(next),
				);
			}

			// 4. Evidence (+ evidence_competencies): dedupe_key match, immutable original, FULL union of adjustments[] & competencyIds[]!
			const incomingEvidenceStmt = incomingDb.prepare("SELECT payload_json FROM evidence ORDER BY rowid ASC");
			const selectTargetEvByKey = targetDb.prepare("SELECT id, payload_json FROM evidence WHERE dedupe_key = ?");
			const selectTargetEvById = targetDb.prepare("SELECT id, payload_json FROM evidence WHERE id = ?");
			const insertEv = targetDb.prepare(
				`INSERT INTO evidence (
					id, dedupe_key, at, source_kind, chat_id, exam_sim_id, goal_id, roadmap_node_id, subject, payload_json
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			);
			const updateEvPayload = targetDb.prepare("UPDATE evidence SET payload_json = ? WHERE id = ?");
			const insertEvComp = targetDb.prepare(
				"INSERT OR IGNORE INTO evidence_competencies (evidence_id, competency_id) VALUES (?, ?)",
			);
			// Source -> target evidence ID mapping for every incoming row, so dependent records never keep dangling source IDs.
			const evidenceIdRemap = new Map<string, string>();
			for (const row of incomingEvidenceStmt.iterate() as Iterable<{ payload_json: string }>) {
				const inc = JSON.parse(row.payload_json) as EvidenceEntry;
				const exRow =
					(selectTargetEvByKey.get(inc.dedupeKey) as { id: string; payload_json: string } | undefined) ??
					(selectTargetEvById.get(inc.id) as { id: string; payload_json: string } | undefined);
				evidenceIdRemap.set(inc.id, exRow ? exRow.id : inc.id);
				if (!exRow) {
					insertEv.run(
						inc.id,
						inc.dedupeKey,
						inc.at,
						inc.sourceKind,
						inc.chatId ?? null,
						inc.examSimId ?? null,
						inc.goalId ?? null,
						inc.roadmapNodeId ?? null,
						inc.subject,
						JSON.stringify(inc),
					);
					for (const cid of inc.competencyIds) {
						insertEvComp.run(inc.id, cid);
					}
				} else {
					const existing = JSON.parse(exRow.payload_json) as EvidenceEntry;
					const mergedAdjustments = mergeEvidenceAdjustments(existing.adjustments ?? [], inc.adjustments ?? []);
					const mergedCompIds = unionStringArray(existing.competencyIds, inc.competencyIds);
					const updated: EvidenceEntry = {
						...existing,
						// Immutable audit rule: original assessment is NEVER overwritten.
						original: existing.original,
						competencyIds: mergedCompIds,
						adjustments: mergedAdjustments,
					};
					updateEvPayload.run(JSON.stringify(updated), existing.id);
					for (const cid of mergedCompIds) {
						insertEvComp.run(existing.id, cid);
					}
				}
			}

			const remapEvidenceId = (id: string): string => evidenceIdRemap.get(id) ?? id;
			const remapEvidenceIdList = (ids: readonly string[]): string[] => [...new Set(ids.map(remapEvidenceId))];
			// Existing target IDs belong to the target namespace; only repair dangling source references.
			const remapTargetEvidenceId = (id: string): string => selectTargetEvById.get(id) ? id : remapEvidenceId(id);

			// 5. Watchpoints (updatedAt + union competencyIds, evidenceIds)
			const incomingWpsStmt = incomingDb.prepare("SELECT payload_json FROM watchpoints ORDER BY rowid ASC");
			const selectTargetWp = targetDb.prepare("SELECT payload_json FROM watchpoints WHERE id = ?");
			const upsertWp = targetDb.prepare(
				`INSERT INTO watchpoints (id, subject, status, updated_at, payload_json)
				VALUES (?, ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					subject = excluded.subject,
					status = excluded.status,
					updated_at = excluded.updated_at,
					payload_json = excluded.payload_json`,
			);
			for (const row of incomingWpsStmt.iterate() as Iterable<{ payload_json: string }>) {
				const inc = JSON.parse(row.payload_json) as Watchpoint;
				inc.evidenceIds = remapEvidenceIdList(inc.evidenceIds);
				if (inc.resolvedByEvidenceId) inc.resolvedByEvidenceId = remapEvidenceId(inc.resolvedByEvidenceId);
				const exRow = selectTargetWp.get(inc.id) as { payload_json: string } | undefined;
				const existing = exRow ? (JSON.parse(exRow.payload_json) as Watchpoint) : null;
				if (existing) {
					existing.evidenceIds = [...new Set(existing.evidenceIds.map(remapTargetEvidenceId))];
					if (existing.resolvedByEvidenceId) {
						existing.resolvedByEvidenceId = remapTargetEvidenceId(existing.resolvedByEvidenceId);
					}
				}
				const next = existing
					? mergeRecordByUpdatedAtWithUnions(existing, inc, ["competencyIds", "evidenceIds"])
					: inc;
				upsertWp.run(next.id, next.subject, next.status, next.updatedAt, JSON.stringify(next));
			}

			// 6. Observations (updatedAt + union competencyIds, evidenceIds)
			const incomingObsStmt = incomingDb.prepare("SELECT payload_json FROM observations ORDER BY rowid ASC");
			const selectTargetObs = targetDb.prepare("SELECT payload_json FROM observations WHERE id = ?");
			const upsertObs = targetDb.prepare(
				`INSERT INTO observations (id, status, updated_at, payload_json)
				VALUES (?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					status = excluded.status,
					updated_at = excluded.updated_at,
					payload_json = excluded.payload_json`,
			);
			for (const row of incomingObsStmt.iterate() as Iterable<{ payload_json: string }>) {
				const inc = JSON.parse(row.payload_json) as LearnerObservation;
				inc.evidenceIds = remapEvidenceIdList(inc.evidenceIds);
				const exRow = selectTargetObs.get(inc.id) as { payload_json: string } | undefined;
				const existing = exRow ? (JSON.parse(exRow.payload_json) as LearnerObservation) : null;
				if (existing) existing.evidenceIds = [...new Set(existing.evidenceIds.map(remapTargetEvidenceId))];
				const next = existing
					? mergeRecordByUpdatedAtWithUnions(existing, inc, ["competencyIds", "evidenceIds"])
					: inc;
				upsertObs.run(next.id, next.status, next.updatedAt, JSON.stringify(next));
			}

			// 7. kv_state: curator_state (newer lastRunAt + preserve legacyRepairV080At),
			//    practice_review:<chatId> (newer updated_at wins; equal preserves target),
			//    & invalidate activity_index
			const incCuratorRow = incomingDb
				.prepare("SELECT payload_json FROM kv_state WHERE key = 'curator_state'")
				.get() as { payload_json: string } | undefined;
			if (incCuratorRow) {
				const incCurator = JSON.parse(incCuratorRow.payload_json) as CuratorRunState;
				const exCuratorRow = targetDb
					.prepare("SELECT payload_json FROM kv_state WHERE key = 'curator_state'")
					.get() as { payload_json: string } | undefined;
				let mergedCurator: CuratorRunState;
				if (!exCuratorRow) {
					mergedCurator = incCurator;
				} else {
					const exCurator = JSON.parse(exCuratorRow.payload_json) as CuratorRunState;
					const base =
						parseTimestampMs(incCurator.lastRunAt) > parseTimestampMs(exCurator.lastRunAt)
							? { ...exCurator, ...incCurator }
							: { ...incCurator, ...exCurator };
					const repairAt = exCurator.legacyRepairV080At ?? incCurator.legacyRepairV080At;
					mergedCurator = repairAt ? { ...base, legacyRepairV080At: repairAt } : base;
				}
				targetDb
					.prepare(
						`INSERT INTO kv_state (key, updated_at, payload_json) VALUES ('curator_state', ?, ?)
						ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
					)
					.run(new Date().toISOString(), JSON.stringify(mergedCurator));
			}
			const mergeNote = targetDb.prepare(`INSERT INTO kv_state(key,updated_at,payload_json) VALUES (?,?,?)
				ON CONFLICT(key) DO UPDATE SET updated_at=excluded.updated_at,payload_json=excluded.payload_json
				WHERE excluded.updated_at > kv_state.updated_at`);
			for (const row of incomingDb.prepare("SELECT key,updated_at,payload_json FROM kv_state WHERE key>=? AND key<?").iterate(errorPrefix,"error_note;")) {
				mergeNote.run(row.key!,row.updated_at!,row.payload_json!);
			}
			for (const row of incomingDb.prepare("SELECT key,updated_at,payload_json FROM kv_state WHERE key>=? AND key<?").iterate(errorPatternPrefix, "error_pattern;")) {
				mergeNote.run(row.key!, row.updated_at!, row.payload_json!);
			}
			const incomingPracticeReviewsStmt = incomingDb.prepare(
				`SELECT kv.key, kv.updated_at, kv.payload_json
				FROM kv_state kv
				INNER JOIN chats c ON c.id = substr(kv.key, ${PRACTICE_REVIEW_KEY_PREFIX.length + 1})
				WHERE kv.key >= ? AND kv.key < ?`,
			);
			const selectTargetChatVersion = targetDb.prepare("SELECT version FROM chats WHERE id = ?");
			const selectTargetKvUpdatedAt = targetDb.prepare("SELECT updated_at FROM kv_state WHERE key = ?");
			const upsertKvState = targetDb.prepare(
				`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
				ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
			);
			for (const row of incomingPracticeReviewsStmt.iterate(
				PRACTICE_REVIEW_KEY_PREFIX,
				PRACTICE_REVIEW_KEY_END,
			) as Iterable<{ key: string; updated_at: string; payload_json: string }>) {
				const chatId = row.key.slice(PRACTICE_REVIEW_KEY_PREFIX.length);
				if (!chatId) continue;
				const targetChat = selectTargetChatVersion.get(chatId) as { version: number } | undefined;
				if (!targetChat || targetChat.version > CURRENT_CHAT_VERSION) continue;
				const existing = selectTargetKvUpdatedAt.get(row.key) as { updated_at: string } | undefined;
				if (!existing || parseTimestampMs(row.updated_at) > parseTimestampMs(existing.updated_at)) {
					upsertKvState.run(row.key, row.updated_at, row.payload_json);
				}
			}
			const week = incomingDb.prepare("SELECT updated_at, payload_json FROM kv_state WHERE key=?").get(WEEK_KEY);
			if (week) {
				const local = selectTargetKvUpdatedAt.get(WEEK_KEY);
				if (!local || parseTimestampMs(String(week.updated_at)) > parseTimestampMs(String(local.updated_at))) {
					upsertKvState.run(WEEK_KEY, week.updated_at!, week.payload_json!);
				}
			}
			let importedProfile = false;
			const incPersonalProfile = incomingDb
				.prepare("SELECT updated_at, payload_json FROM kv_state WHERE key = ?")
				.get(PERSONAL_PROFILE_KV_KEY) as { updated_at: string; payload_json: string } | undefined;
			if (incPersonalProfile) {
				const parsedIncProfile = parsePersonalProfileBody(JSON.parse(incPersonalProfile.payload_json));
				if (parsedIncProfile.ok && isStrictIsoUtcTimestamp(incPersonalProfile.updated_at)) {
					const exPersonalProfile = selectTargetKvUpdatedAt.get(PERSONAL_PROFILE_KV_KEY) as
						| { updated_at: string }
						| undefined;
					if (
						!exPersonalProfile ||
						parseTimestampMs(incPersonalProfile.updated_at) > parseTimestampMs(exPersonalProfile.updated_at)
					) {
						importedProfile = true;
						const normalizedPayload = {
							...parsedIncProfile.profile,
							updatedAt: incPersonalProfile.updated_at,
						};
						upsertKvState.run(
							PERSONAL_PROFILE_KV_KEY,
							incPersonalProfile.updated_at,
							JSON.stringify(normalizedPayload),
						);
					}
				}
			}
			const incStudyModes = incomingDb
				.prepare("SELECT updated_at, payload_json FROM kv_state WHERE key = ?")
				.get(STUDY_MODES_KV_KEY) as { updated_at: string; payload_json: string } | undefined;
			if (incStudyModes) {
				const parsedStudyModes = parseStudyModesState(JSON.parse(incStudyModes.payload_json));
				if (parsedStudyModes.ok && isStrictIsoUtcTimestamp(incStudyModes.updated_at)) {
					const exStudyModes = selectTargetKvUpdatedAt.get(STUDY_MODES_KV_KEY) as
						| { updated_at: string }
						| undefined;
					if (
						!exStudyModes ||
						parseTimestampMs(incStudyModes.updated_at) > parseTimestampMs(exStudyModes.updated_at)
					) {
						upsertKvState.run(
							STUDY_MODES_KV_KEY,
							incStudyModes.updated_at,
							JSON.stringify({ ...parsedStudyModes.state, updatedAt: incStudyModes.updated_at }),
						);
					}
				}
			}
			const incStudyStreak = incomingDb
				.prepare("SELECT updated_at, payload_json FROM kv_state WHERE key = ?")
				.get(STUDY_STREAK_KV_KEY) as { updated_at: string; payload_json: string } | undefined;
			if (incStudyStreak) {
				const parsedStudyStreak = parseStudyStreakState(JSON.parse(incStudyStreak.payload_json));
				if (parsedStudyStreak.ok && isStrictIsoUtcTimestamp(incStudyStreak.updated_at)) {
					const currentStreak = readStudyStreak(targetDb);
					const mergedStreak = mergeStudyStreakStates(currentStreak, {
						...parsedStudyStreak.state,
						updatedAt: incStudyStreak.updated_at,
					});
					const validatedMergedStreak = parseStudyStreakState(mergedStreak);
					if (!validatedMergedStreak.ok) {
						throw new Error(`Study streak merge failed: ${validatedMergedStreak.error}`);
					}
					upsertKvState.run(
						STUDY_STREAK_KV_KEY,
						validatedMergedStreak.state.updatedAt,
						JSON.stringify(validatedMergedStreak.state),
					);
				}
			}
			const incJournal = incomingDb
				.prepare("SELECT updated_at, payload_json FROM kv_state WHERE key = ?")
				.get(JOURNAL_REVIEWS_KV_KEY) as { updated_at: string; payload_json: string } | undefined;
			if (incJournal) {
				const parsedJournal = parseJournalReviewsState(JSON.parse(incJournal.payload_json));
				if (parsedJournal.ok && isStrictIsoUtcTimestamp(incJournal.updated_at)) {
					const currentJournal = readJournalReviews(targetDb);
					const mergedJournal = mergeJournalReviewsStates(currentJournal, {
						...parsedJournal.state,
						updatedAt: incJournal.updated_at,
					});
					const validatedMergedJournal = parseJournalReviewsState(mergedJournal);
					if (!validatedMergedJournal.ok) {
						throw new Error(`Learning journal merge failed: ${validatedMergedJournal.error}`);
					}
					upsertKvState.run(
						JOURNAL_REVIEWS_KV_KEY,
						validatedMergedJournal.state.updatedAt,
						JSON.stringify(validatedMergedJournal.state),
					);
				}
			}
			const incReports = incomingDb
				.prepare("SELECT updated_at, payload_json FROM kv_state WHERE key = ?")
				.get(PROGRESS_REPORTS_KV_KEY) as { updated_at: string; payload_json: string } | undefined;
			if (incReports) {
				const parsedReports = parseProgressReportsState(JSON.parse(incReports.payload_json));
				if (parsedReports.ok && isStrictIsoUtcTimestamp(incReports.updated_at)) {
					const currentReports = readProgressReports(targetDb);
					const mergedReports = mergeProgressReportsStates(currentReports, {
						...parsedReports.state,
						updatedAt: incReports.updated_at,
					});
					const validatedMergedReports = parseProgressReportsState(mergedReports);
					if (!validatedMergedReports.ok) {
						throw new Error(`Progress reports merge failed: ${validatedMergedReports.error}`);
					}
					upsertKvState.run(
						PROGRESS_REPORTS_KV_KEY,
						validatedMergedReports.state.updatedAt,
						JSON.stringify(validatedMergedReports.state),
					);
				}
			}
			const incomingDailyGoalRow = incomingDb
				.prepare("SELECT payload_json FROM kv_state WHERE key = ?")
				.get(DAILY_GOAL_KV_KEY) as { payload_json: string } | undefined;
			if (incomingDailyGoalRow) {
				try {
					const incomingDailyGoal = parseDailyGoalState(JSON.parse(incomingDailyGoalRow.payload_json));
					if (incomingDailyGoal) {
						const localDailyGoalRow = targetDb
							.prepare("SELECT payload_json FROM kv_state WHERE key = ?")
							.get(DAILY_GOAL_KV_KEY) as { payload_json: string } | undefined;
						let localDailyGoal = null;
						if (localDailyGoalRow) {
							try {
								localDailyGoal = parseDailyGoalState(JSON.parse(localDailyGoalRow.payload_json));
							} catch {
								localDailyGoal = null;
							}
						}
						const mergedDailyGoal = localDailyGoal
							? mergeDailyGoalStates(localDailyGoal, incomingDailyGoal)
							: incomingDailyGoal;
						upsertKvState.run(DAILY_GOAL_KV_KEY, mergedDailyGoal.updatedAt, JSON.stringify(mergedDailyGoal));
					}
				} catch {
					/* validated staging rejects corrupt daily_goal payloads; legacy archives simply lack the key */
				}
			}
			for (const row of incomingDb.prepare("SELECT key,updated_at,payload_json FROM kv_state").iterate()) {
				const key = String(row.key);
				if (!isContextKey(key)) continue;
				if (key.startsWith(RECEIPTS) && !selectTargetChatVersion.get(key.slice(RECEIPTS.length))) continue;
				if (key === RULES) {
					if (selectTargetKvUpdatedAt.get(key)) continue;
					const rules = readRules(incomingDb);
					writeContext(targetDb, RULES, { ...rules, share: false });
					continue;
				}
				type Entry = { id: string; at: string };
				const local = targetDb.prepare("SELECT payload_json FROM kv_state WHERE key=?").get(key);
				const entries: Entry[] = local ? JSON.parse(String(local.payload_json)).entries : [];
				const known = new Set(entries.map(entry => entry.id));
				const incoming: Entry[] = JSON.parse(String(row.payload_json)).entries;
				const combined = entries.concat(incoming.filter(entry => !known.has(entry.id)));
				writeContext(targetDb, key, combined.sort((a,b) => b.at.localeCompare(a.at)));
			}
			if (importedProfile) {
				const local = readRules(targetDb);
				const incoming = readRules(incomingDb);
				writeContext(targetDb, RULES, {
					...local, share: false, expiry: incoming.expiry,
					excluded: [...new Set([...local.excluded, ...incoming.excluded])],
				});
			}
			mergeBackgroundUsageEvents(targetDb, incomingDb);
			// Always invalidate rebuildable activity_index after merge so /activity reflects merged data cleanly.
			targetDb.prepare("DELETE FROM kv_state WHERE key = 'activity_index'").run();

			// 8. Goals (strict incoming updatedAt > existing updatedAt)
			const incomingGoalsStmt = incomingDb.prepare("SELECT payload_json FROM goals ORDER BY rowid ASC");
			const selectTargetGoal = targetDb.prepare("SELECT updated_at FROM goals WHERE id = ?");
			const upsertGoal = targetDb.prepare(
				`INSERT INTO goals (id, kind, status, subject, exam_date, updated_at, payload_json)
				VALUES (?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					kind = excluded.kind,
					status = excluded.status,
					subject = excluded.subject,
					exam_date = excluded.exam_date,
					updated_at = excluded.updated_at,
					payload_json = excluded.payload_json`,
			);
			for (const row of incomingGoalsStmt.iterate() as Iterable<{ payload_json: string }>) {
				const inc = JSON.parse(row.payload_json) as LearningGoal;
				const ex = selectTargetGoal.get(inc.id) as { updated_at: string } | undefined;
				if (!ex || parseTimestampMs(inc.updatedAt) > parseTimestampMs(ex.updated_at)) {
					const examDateCol = inc.examDate && inc.examDate.length > 0 ? inc.examDate : null;
					upsertGoal.run(inc.id, inc.kind, inc.status, inc.subject, examDateCol, inc.updatedAt, JSON.stringify(inc));
				}
			}

			// 9. Exam Simulations (higher status rank beats updatedAt; same rank -> newer updatedAt wins; always recompute summary_json!)
			const incomingSimsStmt = incomingDb.prepare("SELECT payload_json FROM exam_simulations ORDER BY rowid ASC");
			const selectTargetSim = targetDb.prepare("SELECT status, updated_at FROM exam_simulations WHERE id = ?");
			const upsertSim = targetDb.prepare(
				`INSERT INTO exam_simulations (id, goal_id, status, subject, created_at, updated_at, summary_json, payload_json)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					goal_id = excluded.goal_id,
					status = excluded.status,
					subject = excluded.subject,
					created_at = excluded.created_at,
					updated_at = excluded.updated_at,
					summary_json = excluded.summary_json,
					payload_json = excluded.payload_json`,
			);
			for (const row of incomingSimsStmt.iterate() as Iterable<{ payload_json: string }>) {
				const inc = JSON.parse(row.payload_json) as MockExamSimulation;
				const ex = selectTargetSim.get(inc.id) as { status: string; updated_at: string } | undefined;
				let shouldWrite = false;
				if (!ex) {
					shouldWrite = true;
				} else {
					const exRank = EXAM_STATUS_RANK[ex.status] ?? -1;
					const inRank = EXAM_STATUS_RANK[inc.status] ?? -1;
					if (inRank !== exRank) {
						shouldWrite = inRank > exRank;
					} else {
						shouldWrite = parseTimestampMs(inc.updatedAt) > parseTimestampMs(ex.updated_at);
					}
				}
				if (shouldWrite) {
					upsertSim.run(
						inc.id,
						inc.goalId ?? null,
						inc.status,
						inc.subject,
						inc.createdAt,
						inc.updatedAt,
						JSON.stringify(toExamSimulationSummary(inc)),
						JSON.stringify(inc),
					);
				}
			}

			let fkViolationCount = 0;
			for (const _violation of targetDb.prepare("PRAGMA foreign_key_check").iterate()) {
				void _violation;
				fkViolationCount++;
			}
			if (fkViolationCount > 0) {
				throw new Error(`Merged database failed foreign key check (${fkViolationCount} violation(s)).`);
			}

			targetDb.exec("COMMIT;");
		} catch (err) {
			try {
				targetDb.exec("ROLLBACK;");
			} catch {
				/* ignore rollback error */
			}
			throw err;
		}

		// Flush WAL completely and exit WAL mode so merged learnharness.db is a clean standalone single file.
		const ckpt = targetDb.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as
			| { busy?: unknown; log?: unknown; checkpointed?: unknown }
			| undefined;
		const busy = Number(ckpt?.busy ?? -1);
		const logFrames = Number(ckpt?.log ?? -1);
		const checkpointedFrames = Number(ckpt?.checkpointed ?? -1);
		if (busy !== 0 || logFrames < 0 || checkpointedFrames !== logFrames) {
			throw new Error(
				`WAL checkpoint after SQLite merge was incomplete (busy=${busy}, log=${logFrames}, checkpointed=${checkpointedFrames}).`,
			);
		}
		targetDb.exec("PRAGMA journal_mode = DELETE;");
	} finally {
		try { incomingDb.close(); } catch { /* ignore */ }
		try { targetDb.close(); } catch { /* ignore */ }
	}
	removeSqliteSidecars(mergedDbPath);
	verifyStagedSqliteDb(mergedDbPath);
	return stats;
}

function copyFileAndHashSha256(srcPath: string, destPath: string): string {
	fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(destPath), { recursive: true });
	const hash = createHash("sha256");
	const buf = Buffer.allocUnsafe(64 * 1024);
	const inFd = fs.openSync(/* turbopackIgnore: true */ srcPath, "r");
	let outFd: number | null = null;
	try {
		outFd = fs.openSync(/* turbopackIgnore: true */ destPath, "wx", 0o600);
		for (;;) {
			const bytesRead = fs.readSync(inFd, buf, 0, buf.length, null);
			if (bytesRead <= 0) break;
			const slice = bytesRead === buf.length ? buf : buf.subarray(0, bytesRead);
			hash.update(slice);
			writeBufferAllSync(outFd, slice);
		}
	} finally {
		if (outFd !== null) {
			try {
				fs.closeSync(outFd);
			} catch {
				/* ignore */
			}
		}
		try {
			fs.closeSync(inFd);
		} catch {
			/* ignore */
		}
	}
	return hash.digest("hex");
}

interface DryRunDbConsistencyToken {
	dbExists: boolean;
	mainSha: string | null;
	walNonEmpty: boolean;
	walSha: string | null;
}

function assertDryRunDbConsistencyUnchanged(dataDir: string, token: DryRunDbConsistencyToken): void {
	const liveDbPath = resolveAppDbPath(dataDir);
	const liveWalPath = `${liveDbPath}-wal`;
	const liveJournalPath = `${liveDbPath}-journal`;
	const journalStat = fs.statSync(/* turbopackIgnore: true */ liveJournalPath, { throwIfNoEntry: false });
	if (journalStat && journalStat.size > 0) {
		throw new BackupConflictError(
			"Live database rollback journal appeared concurrently during dry-run preview; aborting inconsistent preview.",
		);
	}
	const dbExistsNow = fs.existsSync(/* turbopackIgnore: true */ liveDbPath);
	if (dbExistsNow !== token.dbExists) {
		throw new BackupConflictError(
			"Live database changed concurrently during dry-run preview; aborting inconsistent preview.",
		);
	}
	if (dbExistsNow && hashFileStreamedSha256(liveDbPath) !== token.mainSha) {
		throw new BackupConflictError(
			"Live database changed concurrently during dry-run preview; aborting inconsistent preview.",
		);
	}
	const walStatNow = fs.statSync(/* turbopackIgnore: true */ liveWalPath, { throwIfNoEntry: false });
	const walNonEmptyNow = Boolean(walStatNow && walStatNow.size > 0);
	if (walNonEmptyNow !== token.walNonEmpty) {
		throw new BackupConflictError(
			"Live database WAL changed concurrently during dry-run preview; aborting inconsistent preview.",
		);
	}
	if (walNonEmptyNow && hashFileStreamedSha256(liveWalPath) !== token.walSha) {
		throw new BackupConflictError(
			"Live database WAL contents changed concurrently during dry-run preview; aborting inconsistent preview.",
		);
	}
}

function createReadOnlyDbSnapshotForDryRun(
	dataDir: string,
	destSnapshotPath: string,
	dryRunWorkDir: string,
	onDuringDbCopyForTest?: () => void,
): DryRunDbConsistencyToken {
	assertDryRunProfileAccess(dataDir);
	if (hasActiveAppTransaction(dataDir)) {
		throw new BackupConflictError(
			"Cannot create a dry-run database snapshot while a database transaction is active.",
		);
	}

	const liveDbPath = resolveAppDbPath(dataDir);
	const liveWalPath = `${liveDbPath}-wal`;
	const liveJournalPath = `${liveDbPath}-journal`;

	const assertNoPendingRollbackJournal = (): void => {
		const journalStat = fs.statSync(/* turbopackIgnore: true */ liveJournalPath, { throwIfNoEntry: false });
		if (journalStat && journalStat.size > 0) {
			throw new BackupConflictError(
				"Live database has a pending rollback journal (-journal); cannot create a consistent read-only preview snapshot.",
			);
		}
	};

	assertNoPendingRollbackJournal();

	if (!fs.existsSync(/* turbopackIgnore: true */ liveDbPath)) {
		const walStat = fs.statSync(/* turbopackIgnore: true */ liveWalPath, { throwIfNoEntry: false });
		if (walStat && walStat.size > 0) {
			throw new BackupConflictError(
				"Live database is missing while a non-empty WAL sidecar exists; cannot create a consistent preview snapshot.",
			);
		}
		createEmptyStandaloneDb(destSnapshotPath);
		return { dbExists: false, mainSha: null, walNonEmpty: false, walSha: null };
	}

	// NEVER open liveDbPath with SQLite during dry-run (not even via an already-open WAL handle,
	// because VACUUM INTO updates live -shm bytes!). Instead, stream-copy liveDbPath (+ liveWalPath
	// when non-empty) into a private temp directory in os.tmpdir() and verify SHA-256 stability
	// across the entire copy window so any concurrent write or WAL checkpoint aborts cleanly.
	const preWalStat = fs.statSync(/* turbopackIgnore: true */ liveWalPath, { throwIfNoEntry: false });
	const preHadNonEmptyWal = Boolean(preWalStat && preWalStat.size > 0);

	const walCopyDir = path.join(/* turbopackIgnore: true */ dryRunWorkDir, `.ro-db-copy-${randomUUID()}`);
	fs.mkdirSync(/* turbopackIgnore: true */ walCopyDir, { recursive: true });
	const walCopyDbPath = path.join(/* turbopackIgnore: true */ walCopyDir, APP_DB_ARCHIVE_PATH);

	try {
		const mainShaDuringCopy = copyFileAndHashSha256(liveDbPath, walCopyDbPath);

		onDuringDbCopyForTest?.();

		const midWalStat = fs.statSync(/* turbopackIgnore: true */ liveWalPath, { throwIfNoEntry: false });
		const midHasNonEmptyWal = Boolean(midWalStat && midWalStat.size > 0);
		if (midHasNonEmptyWal !== preHadNonEmptyWal) {
			throw new BackupConflictError(
				"Live database WAL changed concurrently during dry-run snapshot; aborting preview.",
			);
		}

		let walShaDuringCopy: string | null = null;
		if (preHadNonEmptyWal) {
			try {
				walShaDuringCopy = copyFileAndHashSha256(liveWalPath, `${walCopyDbPath}-wal`);
			} catch (copyErr) {
				throw new BackupConflictError(
					`Live database WAL changed concurrently during dry-run snapshot (${copyErr instanceof Error ? copyErr.message : String(copyErr)}); aborting preview.`,
				);
			}
		}

		// Post-copy consistency verification: prove main DB and WAL did not drift during copy.
		assertDryRunProfileAccess(dataDir);
		const token: DryRunDbConsistencyToken = {
			dbExists: true,
			mainSha: mainShaDuringCopy,
			walNonEmpty: preHadNonEmptyWal,
			walSha: walShaDuringCopy,
		};
		assertDryRunDbConsistencyUnchanged(dataDir, token);

		// Materialize verified standalone snapshot strictly from our private temp copy in os.tmpdir().
		fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(destSnapshotPath), { recursive: true });
		if (preHadNonEmptyWal) {
			const db = new DatabaseSync(walCopyDbPath);
			try {
				db.exec("PRAGMA busy_timeout = 5000;");
				db.prepare("VACUUM INTO ?").run(destSnapshotPath);
			} finally {
				db.close();
			}
		} else {
			fs.renameSync(/* turbopackIgnore: true */ walCopyDbPath, /* turbopackIgnore: true */ destSnapshotPath);
		}

		const integrity = verifyDbIntegrity(destSnapshotPath);
		if (!integrity.ok) {
			throw new Error(`Database snapshot failed integrity check: ${integrity.details.join("; ")}`);
		}
		return token;
	} finally {
		try {
			fs.rmSync(/* turbopackIgnore: true */ walCopyDir, { recursive: true, force: true });
		} catch {
			/* ignore */
		}
	}
}

function linkOrCopyFile(src: string, dest: string): void {
	fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dest), { recursive: true });
	// Always unlink any pre-existing staged path first so copyFileSync fallback can NEVER
	// truncate/overwrite a hardlinked live inode!
	removeFileQuietly(dest);
	try {
		fs.linkSync(/* turbopackIgnore: true */ src, /* turbopackIgnore: true */ dest);
	} catch {
		fs.copyFileSync(/* turbopackIgnore: true */ src, /* turbopackIgnore: true */ dest);
	}
}

function cloneTreeLinkOrCopy(srcDir: string, destDir: string): void {
	const srcStat = fs.lstatSync(/* turbopackIgnore: true */ srcDir, { throwIfNoEntry: false });
	if (!srcStat || srcStat.isSymbolicLink() || !srcStat.isDirectory()) return;
	fs.mkdirSync(/* turbopackIgnore: true */ destDir, { recursive: true });
	for (const entry of fs.readdirSync(/* turbopackIgnore: true */ srcDir, { withFileTypes: true })) {
		if (entry.isSymbolicLink()) continue;
		const src = path.join(/* turbopackIgnore: true */ srcDir, entry.name);
		const dest = path.join(/* turbopackIgnore: true */ destDir, entry.name);
		if (entry.isDirectory()) {
			cloneTreeLinkOrCopy(src, dest);
		} else if (entry.isFile()) {
			linkOrCopyFile(src, dest);
		}
	}
}

/**
 * Deep-copy a small/mutable directory tree into staging WITHOUT hardlinks so
 * staged edits can never share an inode with live profile files.
 */
function cloneTreeCopy(srcDir: string, destDir: string): void {
	const srcStat = fs.lstatSync(/* turbopackIgnore: true */ srcDir, { throwIfNoEntry: false });
	if (!srcStat || srcStat.isSymbolicLink() || !srcStat.isDirectory()) return;
	fs.mkdirSync(/* turbopackIgnore: true */ destDir, { recursive: true });
	for (const entry of fs.readdirSync(/* turbopackIgnore: true */ srcDir, { withFileTypes: true })) {
		if (entry.isSymbolicLink()) continue;
		const src = path.join(/* turbopackIgnore: true */ srcDir, entry.name);
		const dest = path.join(/* turbopackIgnore: true */ destDir, entry.name);
		if (entry.isDirectory()) {
			cloneTreeCopy(src, dest);
		} else if (entry.isFile()) {
			fs.copyFileSync(/* turbopackIgnore: true */ src, /* turbopackIgnore: true */ dest);
		}
	}
}

function createLazyJsonlAppender(targetPath: string, exclusiveToken?: symbol) {
	let tmpPath: string | null = null;
	let fd: number | null = null;
	let count = 0;

	const ensureOpen = (): number => {
		if (fd !== null) return fd;
		tmpPath = `${targetPath}.tmp-${randomUUID()}`;
		fd = fs.openSync(/* turbopackIgnore: true */ tmpPath, "wx", 0o600);
		if (fs.existsSync(/* turbopackIgnore: true */ targetPath)) {
			forEachJsonlRecordInFileSync(targetPath, (rec) => {
				writeBufferAllSync(fd!, Buffer.from(`${JSON.stringify(rec)}\n`, "utf8"));
			});
		}
		return fd;
	};

	return {
		append(record: Record<string, unknown>): void {
			const handle = ensureOpen();
			writeBufferAllSync(handle, Buffer.from(`${JSON.stringify(record)}\n`, "utf8"));
			count++;
		},
		commit(): boolean {
			if (fd === null || tmpPath === null) return false;
			const handle = fd;
			const tmp = tmpPath;
			fd = null;
			fs.fsyncSync(handle);
			fs.closeSync(handle);
			renameRetryingSync(/* turbopackIgnore: true */ tmp, /* turbopackIgnore: true */ targetPath, false, exclusiveToken);
			tmpPath = null;
			return count > 0;
		},
		abort(): void {
			if (fd !== null) {
				try { fs.closeSync(fd); } catch { /* ignore */ }
				fd = null;
			}
			if (tmpPath !== null) {
				removeFileQuietly(tmpPath);
				tmpPath = null;
			}
		},
	};
}

function writeStreamedJsonlAtomicSync(
	targetPath: string,
	emit: (writeLine: (line: string) => void) => void,
	exclusiveToken?: symbol,
): void {
	const tmpPath = `${targetPath}.tmp-${randomUUID()}`;
	const fd = fs.openSync(/* turbopackIgnore: true */ tmpPath, "wx", 0o600);
	let closed = false;
	try {
		emit((line) => {
			writeBufferAllSync(fd, Buffer.from(`${line}\n`, "utf8"));
		});
		fs.fsyncSync(fd);
		fs.closeSync(fd);
		closed = true;
		renameRetryingSync(/* turbopackIgnore: true */ tmpPath, /* turbopackIgnore: true */ targetPath, false, exclusiveToken);
	} catch (err) {
		if (!closed) {
			try { fs.closeSync(fd); } catch { /* ignore */ }
		}
		removeFileQuietly(tmpPath);
		throw err;
	}
}

function withTempGraphIndexDb<T>(workDir: string, fn: (db: DatabaseSync) => T): T {
	const tmpDbPath = path.join(/* turbopackIgnore: true */ workDir, `.jsonl-idx-${randomUUID()}.db`);
	const db = new DatabaseSync(tmpDbPath);
	try {
		db.exec("PRAGMA journal_mode = OFF;");
		db.exec("PRAGMA synchronous = OFF;");
		db.exec("PRAGMA temp_store = FILE;");
		db.exec("PRAGMA cache_size = -4000;");
		return fn(db);
	} finally {
		try {
			db.close();
		} catch {
			/* ignore */
		}
		removeFileQuietly(tmpDbPath);
		removeSqliteSidecars(tmpDbPath);
	}
}

function toUtf16Key(value: string): Buffer {
	return Buffer.from(value, "utf16le");
}

function provenanceKey(pt: unknown): string {
	return canonicalJsonString(pt);
}

interface StagedFileMergeResult {
	mergedTopItems: string[];
	attachmentsIngested: number;
	graphNodesAdded: number;
	graphChainsAdded: number;
	flashcardsRestored: number;
}

/**
 * Merges all incoming file-based managed domains (`attachments`, `graph`, `core-plugin-data`,
 * `plugins-state.json`, `settings.json`, `prompts`, `themes`, `library`) into `mergedOutDir`
 * WITHOUT mutating any live file in `targetDir` yet. Uses hardlinks for existing large blobs
 * (`attachments/` and `library/files/`) so merge staging stays O(1) disk & constant RAM.
 */
function normalizeTreeKindKey(relPath: string): string {
	return process.platform === "win32" ? relPath.toLowerCase() : relPath;
}

/**
 * Pure read-only walk of an existing directory tree returning `"file" | "dir"` per relative path.
 * Used by merge dry-run to detect ancestor and target file/folder collisions without creating hardlinks.
 */
function collectReadOnlyTreeKinds(rootDir: string): Map<string, "file" | "dir"> {
	const kinds = new Map<string, "file" | "dir">();
	const rootStat = fs.lstatSync(/* turbopackIgnore: true */ rootDir, { throwIfNoEntry: false });
	if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return kinds;
	const walk = (absDir: string, relPrefix: string): void => {
		for (const entry of fs.readdirSync(/* turbopackIgnore: true */ absDir, { withFileTypes: true })) {
			if (entry.isSymbolicLink()) continue;
			const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
			const key = normalizeTreeKindKey(rel);
			if (entry.isDirectory()) {
				kinds.set(key, "dir");
				walk(path.join(/* turbopackIgnore: true */ absDir, entry.name), rel);
			} else if (entry.isFile()) {
				kinds.set(key, "file");
			}
		}
	};
	walk(rootDir, "");
	return kinds;
}

/**
 * Mirror the filesystem path-collision constraints of `mkdirSync(..., { recursive: true })` and
 * `linkOrCopyFile` without touching disk, catching both ancestor file-vs-dir collisions (e.g.
 * existing file `topic.md` blocking `topic.md/child.md`) and direct file-vs-dir collisions.
 */
function reserveDryRunPathInTreeKinds(
	kinds: Map<string, "file" | "dir">,
	relPath: string,
	itemKind: "file" | "folder",
): void {
	const parts = relPath.split("/");
	for (let i = 1; i < parts.length; i++) {
		const ancestor = parts.slice(0, i).join("/");
		const ancestorKey = normalizeTreeKindKey(ancestor);
		const existingAncestorKind = kinds.get(ancestorKey);
		if (existingAncestorKind === "file") {
			const err = new Error(
				`EEXIST: Study Library path conflict during merge preview — cannot create "${relPath}" because "${ancestor}" already exists as a file.`,
			) as NodeJS.ErrnoException;
			err.code = "EEXIST";
			throw err;
		}
		if (!existingAncestorKind) {
			kinds.set(ancestorKey, "dir");
		}
	}

	const targetKey = normalizeTreeKindKey(relPath);
	const existingTargetKind = kinds.get(targetKey);
	if (itemKind === "folder") {
		if (existingTargetKind === "file") {
			const err = new Error(
				`EEXIST: Study Library path conflict during merge preview — cannot create folder "${relPath}" because a file already exists at that path.`,
			) as NodeJS.ErrnoException;
			err.code = "EEXIST";
			throw err;
		}
		kinds.set(targetKey, "dir");
		return;
	}

	if (existingTargetKind === "dir") {
		const err = new Error(
			`EISDIR: Study Library path conflict during merge preview — cannot create file "${relPath}" because a folder already exists at that path.`,
		) as NodeJS.ErrnoException;
		err.code = "EISDIR";
		throw err;
	}
	kinds.set(targetKey, "file");
}

function prepareMergedFilesInStaging(opts: {
	targetDir: string;
	mergedOutDir: string;
	dataEntries: readonly StagedTarEntryMeta[];
	libraryPlan: { catalog: LibraryCatalog; files: Map<string, Buffer | string> } | null;
	dryRun?: boolean;
	exclusiveToken?: symbol;
}): StagedFileMergeResult {
	const { targetDir, mergedOutDir, dataEntries, libraryPlan, dryRun = false, exclusiveToken } = opts;
	const mergedTopItems = new Set<string>();
	let attachmentsIngested = 0;
	let graphNodesAdded = 0;
	let graphChainsAdded = 0;
	let flashcardsRestored = 0;

	// 1. Attachments (content-addressed union; dry-run checks existence & path collisions strictly read-only with ZERO live hardlinks)
	const incomingAttEntries = dataEntries.filter((e) => e.path.startsWith("attachments/"));
	if (incomingAttEntries.length > 0) {
		const targetAttRoot = path.join(/* turbopackIgnore: true */ targetDir, "attachments");
		const outAttRoot = path.join(/* turbopackIgnore: true */ mergedOutDir, "attachments");
		const dryRunAttTreeKinds = dryRun ? collectReadOnlyTreeKinds(targetAttRoot) : null;
		if (!dryRun) {
			cloneTreeLinkOrCopy(targetAttRoot, outAttRoot);
		}
		const newlyIngestedIds = new Set<string>();
		for (const entry of incomingAttEntries) {
			const relParts = entry.path.split("/");
			const checkPath = dryRun
				? path.join(/* turbopackIgnore: true */ targetDir, ...relParts)
				: path.join(/* turbopackIgnore: true */ mergedOutDir, ...relParts);
			const alreadyExists = dryRun
				? isNonSymlinkTargetEntry(targetDir, entry.path)
				: fs.existsSync(/* turbopackIgnore: true */ checkPath);
			if (!alreadyExists) {
				if (dryRun) {
					reserveDryRunPathInTreeKinds(dryRunAttTreeKinds!, relParts.slice(1).join("/"), "file");
				} else {
					linkOrCopyFile(entry.diskPath, checkPath);
				}
				if (relParts.length === 3 && isAttachmentSha256(relParts[1]!) && (relParts[2] !== "meta.json" || entry.sha256 === relParts[1])) {
					newlyIngestedIds.add(relParts[1]!);
				}
			}
		}
		attachmentsIngested = newlyIngestedIds.size;
		if (!dryRun && fs.existsSync(/* turbopackIgnore: true */ outAttRoot)) mergedTopItems.add("attachments");
	}

	// 2. Graph (deduplicated append/merge into mergedOutDir/graph)
	const incomingGraphEntries = dataEntries.filter((e) => e.path.startsWith("graph/"));
	if (incomingGraphEntries.length > 0) {
		const targetGraphDir = path.join(/* turbopackIgnore: true */ targetDir, "graph");
		const outGraphDir = path.join(/* turbopackIgnore: true */ mergedOutDir, "graph");
		cloneTreeCopy(targetGraphDir, outGraphDir);
		fs.mkdirSync(/* turbopackIgnore: true */ outGraphDir, { recursive: true });
		let graphChanged = false;

		const incByRel = new Map(incomingGraphEntries.map((e) => [e.path, e]));

		// graph/nodes.jsonl (bounded-RAM streaming merge via on-disk SQLite scratch index)
		const incNodesEntry = incByRel.get("graph/nodes.jsonl");
		if (incNodesEntry) {
			const outNodesPath = path.join(/* turbopackIgnore: true */ outGraphDir, "nodes.jsonl");
			withTempGraphIndexDb(mergedOutDir, (idxDb) => {
				idxDb.exec(`
					CREATE TABLE nodes (id BLOB PRIMARY KEY);
					CREATE TABLE node_phrasings (id BLOB NOT NULL, v BLOB NOT NULL, PRIMARY KEY (id, v));
					CREATE TABLE node_prov (id BLOB NOT NULL, v BLOB NOT NULL, PRIMARY KEY (id, v));
				`);
				const hasNode = idxDb.prepare("SELECT 1 FROM nodes WHERE id = ?");
				const insNode = idxDb.prepare("INSERT OR IGNORE INTO nodes (id) VALUES (?)");
				const hasPhrasing = idxDb.prepare("SELECT 1 FROM node_phrasings WHERE id = ? AND v = ?");
				const insPhrasing = idxDb.prepare("INSERT OR IGNORE INTO node_phrasings (id, v) VALUES (?, ?)");
				const hasProv = idxDb.prepare("SELECT 1 FROM node_prov WHERE id = ? AND v = ?");
				const insProv = idxDb.prepare("INSERT OR IGNORE INTO node_prov (id, v) VALUES (?, ?)");

				if (fs.existsSync(/* turbopackIgnore: true */ outNodesPath)) {
					idxDb.exec("BEGIN;");
					try {
						forEachJsonlRecordInFileSync(outNodesPath, (node) => {
							if (typeof node.id !== "string") return;
							const idKey = toUtf16Key(node.id);
							insNode.run(idKey);
							if (typeof node.statement === "string" && node.statement) insPhrasing.run(idKey, toUtf16Key(node.statement));
							if (Array.isArray(node.aliases)) {
								for (const a of node.aliases) if (typeof a === "string" && a) insPhrasing.run(idKey, toUtf16Key(a));
							}
							if (Array.isArray(node.provenance)) {
								for (const p of node.provenance) insProv.run(idKey, toUtf16Key(provenanceKey(p)));
							}
						});
						idxDb.exec("COMMIT;");
					} catch (err) {
						try { idxDb.exec("ROLLBACK;"); } catch { /* ignore */ }
						throw err;
					}
				}

				const appender = createLazyJsonlAppender(outNodesPath, exclusiveToken);
				idxDb.exec("BEGIN;");
				try {
					forEachJsonlRecordInFileSync(incNodesEntry.diskPath, (node) => {
						if (typeof node.id !== "string") return;
						const idKey = toUtf16Key(node.id);
						const exists = hasNode.get(idKey) !== undefined;
						const stmt = typeof node.statement === "string" ? node.statement : "";
						const aliases = Array.isArray(node.aliases) ? node.aliases.filter((a): a is string => typeof a === "string") : [];
						const provList = Array.isArray(node.provenance) ? node.provenance : [];
						if (!exists) {
							appender.append(node);
							graphNodesAdded++;
							insNode.run(idKey);
							if (stmt) insPhrasing.run(idKey, toUtf16Key(stmt));
							for (const a of aliases) if (a) insPhrasing.run(idKey, toUtf16Key(a));
							for (const p of provList) insProv.run(idKey, toUtf16Key(provenanceKey(p)));
						} else {
							const hasNewPhrasing =
								(stmt.length > 0 && hasPhrasing.get(idKey, toUtf16Key(stmt)) === undefined) ||
								aliases.some((a) => a.length > 0 && hasPhrasing.get(idKey, toUtf16Key(a)) === undefined);
							const hasNewProv = provList.some((p) => hasProv.get(idKey, toUtf16Key(provenanceKey(p))) === undefined);
							if (hasNewPhrasing || hasNewProv) {
								appender.append(node);
								graphNodesAdded++;
								if (stmt) insPhrasing.run(idKey, toUtf16Key(stmt));
								for (const a of aliases) if (a) insPhrasing.run(idKey, toUtf16Key(a));
								for (const p of provList) insProv.run(idKey, toUtf16Key(provenanceKey(p)));
							}
						}
					});
					idxDb.exec("COMMIT;");
					if (appender.commit()) graphChanged = true;
				} catch (err) {
					try { idxDb.exec("ROLLBACK;"); } catch { /* ignore */ }
					throw err;
				} finally {
					appender.abort();
				}
			});
		}

		// graph/chains.jsonl (bounded-RAM streaming merge via on-disk SQLite scratch index)
		const incChainsEntry = incByRel.get("graph/chains.jsonl");
		if (incChainsEntry) {
			const outChainsPath = path.join(/* turbopackIgnore: true */ outGraphDir, "chains.jsonl");
			const makeChainKey = (c: Record<string, unknown>) => {
				const premises = Array.isArray(c.premises) ? [...c.premises.map(String)].sort() : [];
				return `${premises.join("\0")}=>${String(c.conclusion ?? "")}`;
			};
			withTempGraphIndexDb(mergedOutDir, (idxDb) => {
				idxDb.exec(`
					CREATE TABLE chains (k BLOB PRIMARY KEY, id BLOB NOT NULL);
					CREATE TABLE chain_prov (k BLOB NOT NULL, v BLOB NOT NULL, PRIMARY KEY (k, v));
				`);
				const getChain = idxDb.prepare("SELECT id FROM chains WHERE k = ?");
				const insChain = idxDb.prepare("INSERT OR IGNORE INTO chains (k, id) VALUES (?, ?)");
				const hasProv = idxDb.prepare("SELECT 1 FROM chain_prov WHERE k = ? AND v = ?");
				const insProv = idxDb.prepare("INSERT OR IGNORE INTO chain_prov (k, v) VALUES (?, ?)");

				if (fs.existsSync(/* turbopackIgnore: true */ outChainsPath)) {
					idxDb.exec("BEGIN;");
					try {
						forEachJsonlRecordInFileSync(outChainsPath, (chain) => {
							const k = toUtf16Key(makeChainKey(chain));
							insChain.run(k, toUtf16Key(String(chain.id ?? "")));
							if (Array.isArray(chain.provenance)) {
								for (const p of chain.provenance) insProv.run(k, toUtf16Key(provenanceKey(p)));
							}
						});
						idxDb.exec("COMMIT;");
					} catch (err) {
						try { idxDb.exec("ROLLBACK;"); } catch { /* ignore */ }
						throw err;
					}
				}

				const appender = createLazyJsonlAppender(outChainsPath, exclusiveToken);
				idxDb.exec("BEGIN;");
				try {
					forEachJsonlRecordInFileSync(incChainsEntry.diskPath, (chain) => {
						const k = toUtf16Key(makeChainKey(chain));
						const ex = getChain.get(k) as { id: Uint8Array } | undefined;
						const provList = Array.isArray(chain.provenance) ? chain.provenance : [];
						if (!ex) {
							appender.append(chain);
							graphChainsAdded++;
							insChain.run(k, toUtf16Key(String(chain.id ?? "")));
							for (const p of provList) insProv.run(k, toUtf16Key(provenanceKey(p)));
						} else {
							const hasNewProv = provList.some((p) => hasProv.get(k, toUtf16Key(provenanceKey(p))) === undefined);
							if (hasNewProv) {
								appender.append({ ...chain, id: Buffer.from(ex.id).toString("utf16le") });
								graphChainsAdded++;
								for (const p of provList) insProv.run(k, toUtf16Key(provenanceKey(p)));
							}
						}
					});
					idxDb.exec("COMMIT;");
					if (appender.commit()) graphChanged = true;
				} catch (err) {
					try { idxDb.exec("ROLLBACK;"); } catch { /* ignore */ }
					throw err;
				} finally {
					appender.abort();
				}
			});
		}

		// graph/sessions.jsonl (bounded-RAM streaming merge via on-disk SQLite scratch index)
		const incSessionsEntry = incByRel.get("graph/sessions.jsonl");
		if (incSessionsEntry) {
			const outSessionsPath = path.join(/* turbopackIgnore: true */ outGraphDir, "sessions.jsonl");
			withTempGraphIndexDb(mergedOutDir, (idxDb) => {
				idxDb.exec("CREATE TABLE seen (k BLOB PRIMARY KEY);");
				const insSeen = idxDb.prepare("INSERT OR IGNORE INTO seen (k) VALUES (?)");
				if (fs.existsSync(/* turbopackIgnore: true */ outSessionsPath)) {
					idxDb.exec("BEGIN;");
					try {
						forEachJsonlRecordInFileSync(outSessionsPath, (s) => {
							insSeen.run(toUtf16Key(`${String(s.chatId ?? "")}\0${String(s.foldedAt ?? "")}`));
						});
						idxDb.exec("COMMIT;");
					} catch (err) {
						try { idxDb.exec("ROLLBACK;"); } catch { /* ignore */ }
						throw err;
					}
				}
				const appender = createLazyJsonlAppender(outSessionsPath, exclusiveToken);
				idxDb.exec("BEGIN;");
				try {
					forEachJsonlRecordInFileSync(incSessionsEntry.diskPath, (s) => {
						const k = toUtf16Key(`${String(s.chatId ?? "")}\0${String(s.foldedAt ?? "")}`);
						if (Number(insSeen.run(k).changes) === 0) return;
						appender.append(s);
					});
					idxDb.exec("COMMIT;");
					if (appender.commit()) graphChanged = true;
				} catch (err) {
					try { idxDb.exec("ROLLBACK;"); } catch { /* ignore */ }
					throw err;
				} finally {
					appender.abort();
				}
			});
		}

		// graph/coverage.jsonl (bounded-RAM streaming merge via on-disk SQLite scratch index,
		// keeping exact JS Map insertion order and newest foldedAt per chatId+fp)
		const incCovEntry = incByRel.get("graph/coverage.jsonl");
		if (incCovEntry) {
			const outCovPath = path.join(/* turbopackIgnore: true */ outGraphDir, "coverage.jsonl");
			withTempGraphIndexDb(mergedOutDir, (idxDb) => {
				idxDb.exec(`
					CREATE TABLE cov (
						seq INTEGER PRIMARY KEY AUTOINCREMENT,
						k BLOB NOT NULL UNIQUE,
						folded_at_ms REAL,
						line TEXT NOT NULL
					);
				`);
				const upsertExisting = idxDb.prepare(`
					INSERT INTO cov (k, folded_at_ms, line) VALUES (?, ?, ?)
					ON CONFLICT(k) DO UPDATE SET folded_at_ms = excluded.folded_at_ms, line = excluded.line
				`);
				const getExisting = idxDb.prepare("SELECT folded_at_ms FROM cov WHERE k = ?");
				const insertIncoming = idxDb.prepare("INSERT INTO cov (k, folded_at_ms, line) VALUES (?, ?, ?)");
				const updateIncoming = idxDb.prepare("UPDATE cov SET folded_at_ms = ?, line = ? WHERE k = ?");

				if (fs.existsSync(/* turbopackIgnore: true */ outCovPath)) {
					idxDb.exec("BEGIN;");
					try {
						forEachJsonlRecordInFileSync(outCovPath, (c) => {
							const k = toUtf16Key(`${String(c.chatId ?? "")}\0${String(c.fp ?? "")}`);
							const ms = parseTimestampMs(c.foldedAt);
							upsertExisting.run(k, Number.isFinite(ms) ? ms : null, JSON.stringify(c));
						});
						idxDb.exec("COMMIT;");
					} catch (err) {
						try { idxDb.exec("ROLLBACK;"); } catch { /* ignore */ }
						throw err;
					}
				}

				let covChanged = false;
				idxDb.exec("BEGIN;");
				try {
					forEachJsonlRecordInFileSync(incCovEntry.diskPath, (c) => {
						const k = toUtf16Key(`${String(c.chatId ?? "")}\0${String(c.fp ?? "")}`);
						const incMs = parseTimestampMs(c.foldedAt);
						const incDbMs = Number.isFinite(incMs) ? incMs : null;
						const prev = getExisting.get(k) as { folded_at_ms: number | null } | undefined;
						if (!prev) {
							insertIncoming.run(k, incDbMs, JSON.stringify(c));
							covChanged = true;
						} else {
							const prevMs = prev.folded_at_ms === null ? -Infinity : Number(prev.folded_at_ms);
							if (incMs > prevMs) {
								updateIncoming.run(incDbMs, JSON.stringify(c), k);
								covChanged = true;
							}
						}
					});
					idxDb.exec("COMMIT;");
				} catch (err) {
					try { idxDb.exec("ROLLBACK;"); } catch { /* ignore */ }
					throw err;
				}

				if (covChanged) {
					writeStreamedJsonlAtomicSync(
						outCovPath,
						(writeLine) => {
							for (const row of idxDb.prepare("SELECT line FROM cov ORDER BY seq ASC").iterate() as Iterable<{ line: string }>) {
								writeLine(row.line);
							}
						},
						exclusiveToken,
					);
					graphChanged = true;
				}
			});
		}

		// Semantic merges for graph metadata; every other graph file keeps existing-or-add-missing below.
		const mergeJsonGraphEntry = (
			relPath: string,
			merge: (existingText: string, incomingText: string) => string | null,
		): void => {
			const entry = incByRel.get(relPath);
			if (!entry) return;
			const dest = path.join(/* turbopackIgnore: true */ outGraphDir, path.basename(relPath));
			if (!fs.existsSync(/* turbopackIgnore: true */ dest)) return;
			const existingText = fs.readFileSync(/* turbopackIgnore: true */ dest, "utf8");
			const incomingText = fs.readFileSync(/* turbopackIgnore: true */ entry.diskPath, "utf8");
			let mergedText: string | null = null;
			try {
				mergedText = merge(existingText, incomingText);
			} catch {
				/* keep existing file on malformed incoming data */
				return;
			}
			if (mergedText !== null && mergedText !== existingText) {
				writeFileAtomicSync(dest, mergedText, { exclusiveToken });
				graphChanged = true;
			}
		};
		mergeJsonGraphEntry("graph/sources.json", mergeGraphSourcesText);
		mergeJsonGraphEntry("graph/source-organization.json", mergeGraphSourceOrganizationText);
		mergeJsonGraphEntry("graph/positions.json", mergeGraphPositionsText);

		// Other graph files (format.json, render-settings.json, etc.): keep existing or add missing
		for (const entry of incomingGraphEntries) {
			if (
				entry.path === "graph/nodes.jsonl" ||
				entry.path === "graph/chains.jsonl" ||
				entry.path === "graph/sessions.jsonl" ||
				entry.path === "graph/coverage.jsonl"
			) {
				continue;
			}
			const dest = path.join(/* turbopackIgnore: true */ mergedOutDir, ...entry.path.split("/"));
			if (!fs.existsSync(/* turbopackIgnore: true */ dest)) {
				linkOrCopyFile(entry.diskPath, dest);
				graphChanged = true;
			}
		}
		if (graphChanged && !fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ outGraphDir, "format.json"))) {
			writeFileAtomicSync(path.join(/* turbopackIgnore: true */ outGraphDir, "format.json"), `${JSON.stringify({ version: 1 })}\n`, {
				exclusiveToken,
			});
		}
		if (fs.existsSync(/* turbopackIgnore: true */ outGraphDir)) mergedTopItems.add("graph");
	}

	// 3. core-plugin-data (including Flashcards v1 merge)
	const incomingPluginEntries = dataEntries.filter((e) => e.path.startsWith("core-plugin-data/"));
	const cardPath = "core-plugin-data/flashcards/flashcards.json";
	const incomingCards = incomingPluginEntries.find(e => e.path === cardPath);
	const incomingNodes = incomingGraphEntries.find(e => e.path === "graph/nodes.jsonl");
	const targetCards = path.join(/* turbopackIgnore: true */ targetDir, cardPath);
	const targetNodes = path.join(/* turbopackIgnore: true */ targetDir, "graph", "nodes.jsonl");
	const withArchives = (bytes: Buffer, nodes?: string) => preserveCardArchives(bytes, visit => {
		if (nodes && fs.existsSync(nodes)) forEachJsonlRecordInFileSync(nodes, visit);
	});
	const existing = (incomingCards || incomingNodes) && fs.existsSync(targetCards) ? fs.readFileSync(targetCards) : null;
	const original = existing && withArchives(existing, targetNodes);
	if (incomingPluginEntries.length > 0 || existing !== original) {
		const targetPluginDir = path.join(/* turbopackIgnore: true */ targetDir, "core-plugin-data");
		const outPluginDir = path.join(/* turbopackIgnore: true */ mergedOutDir, "core-plugin-data");
		cloneTreeCopy(targetPluginDir, outPluginDir);
		for (const entry of incomingPluginEntries) {
			if (entry === incomingCards) continue;
			const dest = path.join(/* turbopackIgnore: true */ mergedOutDir, ...entry.path.split("/"));
			fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dest), { recursive: true });
			if (!fs.existsSync(/* turbopackIgnore: true */ dest)) linkOrCopyFile(entry.diskPath, dest);
		}
		const merged = incomingCards && mergeFlashcardsJson(original,
			withArchives(fs.readFileSync(incomingCards.diskPath), incomingNodes?.diskPath));
		flashcardsRestored = merged?.addedOrUpdated ?? 0;
		const text = merged?.mergedText ?? original?.toString("utf8");
		if (text !== undefined && text !== existing?.toString("utf8")) {
			const dest = path.join(/* turbopackIgnore: true */ mergedOutDir, cardPath);
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			writeFileAtomicSync(dest, text, { exclusiveToken, mode: 0o600 });
		}
		if (fs.existsSync(/* turbopackIgnore: true */ outPluginDir)) mergedTopItems.add("core-plugin-data");
	}

	// 4. plugins-state.json ({ ...incoming, ...existing })
	const incPluginState = dataEntries.find((e) => e.path === "plugins-state.json");
	if (incPluginState) {
		const incomingRaw = readBoundedUtf8FileSync(incPluginState.diskPath, MAX_PROFILE_JSON_BYTES, "plugins-state.json");
		const existingPath = path.join(/* turbopackIgnore: true */ targetDir, "plugins-state.json");
		const existingRaw = fs.existsSync(/* turbopackIgnore: true */ existingPath)
			? readBoundedUtf8FileSync(existingPath, MAX_PROFILE_JSON_BYTES, "plugins-state.json")
			: null;
		let mergedState: Record<string, unknown> | null = null;
		try {
			const incomingState = JSON.parse(incomingRaw) as Record<string, unknown>;
			const existingState = existingRaw !== null ? (JSON.parse(existingRaw) as Record<string, unknown>) : {};
			mergedState = { ...incomingState, ...existingState };
		} catch {
			/* ignore malformed plugins-state.json */
		}
		if (mergedState !== null) {
			writeFileAtomicSync(
				path.join(/* turbopackIgnore: true */ mergedOutDir, "plugins-state.json"),
				`${JSON.stringify(mergedState, null, "\t")}\n`,
				{ exclusiveToken },
			);
			mergedTopItems.add("plugins-state.json");
		}
	}

	// 5. settings.json (preserve existing server settings; sanitize & create only if absent on server)
	const incSettings = dataEntries.find((e) => e.path === "settings.json");
	if (incSettings && !fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ targetDir, "settings.json"))) {
		const rawSettingsText = readBoundedUtf8FileSync(incSettings.diskPath, MAX_PROFILE_JSON_BYTES, "settings.json");
		let parsedSettingsJson: unknown = undefined;
		let settingsJsonValid = false;
		try {
			parsedSettingsJson = JSON.parse(rawSettingsText);
			settingsJsonValid = true;
		} catch {
			/* ignore malformed settings.json */
		}
		if (settingsJsonValid) {
			const parsed = sanitizeUserSettings(parsedSettingsJson);
			if (parsed) {
				if (parsed.agent?.fileAccess) {
					const { settings: sanitizedAccess } = sanitizeFileAccessSettingsForPlatform(parsed.agent.fileAccess, process.platform);
					parsed.agent = { ...parsed.agent, fileAccess: sanitizedAccess };
				}
				writeFileAtomicSync(
					path.join(/* turbopackIgnore: true */ mergedOutDir, "settings.json"),
					`${JSON.stringify(parsed, null, "\t")}\n`,
					{ exclusiveToken },
				);
				mergedTopItems.add("settings.json");
			}
		}
	}

	// 6. prompts/ & themes/ (preserve existing, add missing)
	const incPrompts = dataEntries.filter((e) => e.path.startsWith("prompts/"));
	if (incPrompts.length > 0) {
		cloneTreeCopy(
			path.join(/* turbopackIgnore: true */ targetDir, "prompts"),
			path.join(/* turbopackIgnore: true */ mergedOutDir, "prompts"),
		);
		for (const entry of incPrompts) {
			const dest = path.join(/* turbopackIgnore: true */ mergedOutDir, ...entry.path.split("/"));
			if (!fs.existsSync(/* turbopackIgnore: true */ dest)) {
				fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dest), { recursive: true });
				fs.copyFileSync(/* turbopackIgnore: true */ entry.diskPath, /* turbopackIgnore: true */ dest);
			}
		}
		mergedTopItems.add("prompts");
	}
	const incThemes = dataEntries.filter((e) => e.path.startsWith("themes/"));
	if (incThemes.length > 0) {
		cloneTreeCopy(
			path.join(/* turbopackIgnore: true */ targetDir, "themes"),
			path.join(/* turbopackIgnore: true */ mergedOutDir, "themes"),
		);
		for (const entry of incThemes) {
			const dest = path.join(/* turbopackIgnore: true */ mergedOutDir, ...entry.path.split("/"));
			if (!fs.existsSync(/* turbopackIgnore: true */ dest)) {
				const rawThemeText = readBoundedUtf8FileSync(entry.diskPath, MAX_SMALL_JSON_META_BYTES, entry.path);
				let rawThemeJson: unknown = undefined;
				let themeJsonValid = false;
				try {
					rawThemeJson = JSON.parse(rawThemeText);
					themeJsonValid = true;
				} catch {
					/* ignore malformed theme */
				}
				if (themeJsonValid) {
					const sanitized = sanitizeThemeFile(rawThemeJson);
					if (sanitized) {
						fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dest), { recursive: true });
						writeFileAtomicSync(dest, `${JSON.stringify(sanitized, null, "\t")}\n`, { exclusiveToken });
					}
				}
			}
		}
		mergedTopItems.add("themes");
	}

	// 7. Study Library merge: apply the complete planLibraryRestore() tree (final paths, sources,
	// newer bytes) instead of re-reading the target catalog and skipping existing ids/paths.
	// Dry-run validates the same plan strictly read-only with ZERO live hardlinks.
	if (libraryPlan) {
		const outLibRoot = path.join(/* turbopackIgnore: true */ mergedOutDir, "library");
		const outLibFiles = path.join(/* turbopackIgnore: true */ outLibRoot, "files");
		// The complete plan is written into a brand-new staging tree, so live paths freed by moves are
		// not reserved. Validate only the final plan's own file/folder kinds before creating anything.
		const plannedLibTreeKinds = new Map<string, "file" | "dir">();
		if (!dryRun) fs.mkdirSync(/* turbopackIgnore: true */ outLibFiles, { recursive: true });

		for (const item of libraryPlan.catalog.entries) {
			const dest = path.resolve(/* turbopackIgnore: true */ outLibFiles, ...item.relPath.split("/"));
			if (!dest.startsWith(`${outLibFiles}${path.sep}`)) {
				throw new Error(`Unsafe library path in backup: ${item.relPath}`);
			}
			reserveDryRunPathInTreeKinds(plannedLibTreeKinds, item.relPath, item.kind);
			if (item.kind === "folder") {
				if (!dryRun) fs.mkdirSync(/* turbopackIgnore: true */ dest, { recursive: true });
				continue;
			}
			const source = libraryPlan.files.get(item.id);
			if (!source) throw new Error(`Missing Study Library file in backup: ${item.id}`);
			if (dryRun) {
				continue;
			} else if (typeof source === "string") {
				linkOrCopyFile(source, dest);
			} else {
				fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dest), { recursive: true });
				fs.writeFileSync(/* turbopackIgnore: true */ dest, source);
			}
		}

		if (!dryRun) {
			// The merged tree lives in a new staging directory, so inherited local disk identities from
			// either profile are stale. Reconcile rebuilds them from the final target on first access.
			const mergedCatalog: LibraryCatalog = {
				...libraryPlan.catalog,
				entries: libraryPlan.catalog.entries.map((entry) =>
					entry.kind === "folder" ? { ...entry, diskIdentity: undefined } : entry,
				),
			};
			writeFileAtomicSync(
				path.join(/* turbopackIgnore: true */ outLibRoot, "catalog.json"),
				`${JSON.stringify(mergedCatalog, null, "\t")}\n`,
				{ exclusiveToken },
			);
			mergedTopItems.add("library");
		}
	}

	return {
		mergedTopItems: [...mergedTopItems],
		attachmentsIngested,
		graphNodesAdded,
		graphChainsAdded,
		flashcardsRestored,
	};
}

interface ManagedItemFingerprint {
	exists: boolean;
	kind: "none" | "file" | "dir";
	files: Map<string, string>;
}

interface ManagedMergeBaseline {
	dbExists: boolean;
	dbSha256: string | null;
	items: Map<string, ManagedItemFingerprint>;
}

export function hashFileStreamedSha256(filePath: string): string {
	const hash = createHash("sha256");
	const buf = Buffer.allocUnsafe(64 * 1024);
	const fd = fs.openSync(/* turbopackIgnore: true */ filePath, "r");
	try {
		for (;;) {
			const bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
			if (bytesRead <= 0) break;
			hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
		}
	} finally {
		fs.closeSync(fd);
	}
	return hash.digest("hex");
}

function isLargeImmutableBlobPath(topItem: string, relPath: string): boolean {
	if (topItem === "library" && relPath.startsWith("files/")) return true;
	if (topItem === "attachments" && !relPath.endsWith(".meta.json")) return true;
	return false;
}

function fingerprintManagedItem(rootDir: string, item: string): ManagedItemFingerprint {
	const fullPath = path.join(/* turbopackIgnore: true */ rootDir, item);
	const st = fs.lstatSync(/* turbopackIgnore: true */ fullPath, { throwIfNoEntry: false });
	if (!st) {
		return { exists: false, kind: "none", files: new Map() };
	}
	const files = new Map<string, string>();
	if (st.isFile()) {
		files.set(item, `sha256:${hashFileStreamedSha256(fullPath)}`);
		return { exists: true, kind: "file", files };
	}
	if (!st.isDirectory()) {
		files.set(item, `other:${st.mode}:${st.size}`);
		return { exists: true, kind: "file", files };
	}

	const walk = (absDir: string, relPrefix: string): void => {
		const entries = fs.readdirSync(/* turbopackIgnore: true */ absDir, { withFileTypes: true });
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			if (entry.isSymbolicLink()) continue;
			const absChild = path.join(/* turbopackIgnore: true */ absDir, entry.name);
			const relChild = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				walk(absChild, relChild);
			} else if (entry.isFile()) {
				if (isLargeImmutableBlobPath(item, relChild)) {
					const fst = fs.statSync(/* turbopackIgnore: true */ absChild);
					files.set(relChild, `blob:${fst.size}:${Math.trunc(fst.mtimeMs)}:${fst.ino}`);
				} else {
					files.set(relChild, `sha256:${hashFileStreamedSha256(absChild)}`);
				}
			}
		}
	};
	walk(fullPath, "");
	return { exists: true, kind: "dir", files };
}

function fingerprintsEqual(a: ManagedItemFingerprint, b: ManagedItemFingerprint): boolean {
	if (a.exists !== b.exists || a.kind !== b.kind || a.files.size !== b.files.size) {
		return false;
	}
	for (const [rel, fp] of a.files.entries()) {
		if (b.files.get(rel) !== fp) return false;
	}
	return true;
}

function captureManagedMergeBaseline(targetDir: string): ManagedMergeBaseline {
	const liveDbPath = resolveAppDbPath(targetDir);
	const walPath = `${liveDbPath}-wal`;
	const walStat = fs.statSync(/* turbopackIgnore: true */ walPath, { throwIfNoEntry: false });
	if (walStat && walStat.size > 0) {
		throw new BackupConflictError(
			"Live database WAL is not empty after flush; concurrent database writer detected.",
		);
	}
	const dbExists = fs.existsSync(/* turbopackIgnore: true */ liveDbPath);
	const dbSha256 = dbExists ? hashFileStreamedSha256(liveDbPath) : null;

	const items = new Map<string, ManagedItemFingerprint>();
	const trackedTopItems = [
		...V2_FILE_MANAGED_TOP_FILES,
		...V2_FILE_MANAGED_TOP_DIRS,
		"library",
	];
	for (const item of trackedTopItems) {
		items.set(item, fingerprintManagedItem(targetDir, item));
	}
	return { dbExists, dbSha256, items };
}

function verifyManagedMergeBaselineAfterDetach(
	baseline: ManagedMergeBaseline,
	targetDir: string,
	rollbackDir: string,
	targets: readonly string[],
): void {
	// If a rogue external writer reopened WAL right after closeAndFlushLiveDb, abort & roll back.
	const liveWalStat = fs.statSync(/* turbopackIgnore: true */ `${resolveAppDbPath(targetDir)}-wal`, {
		throwIfNoEntry: false,
	});
	if (liveWalStat && liveWalStat.size > 0) {
		throw new BackupConflictError(
			"Live database WAL changed concurrently between merge snapshot and swap; aborting merge to prevent lost update.",
		);
	}

	const detachedDbPath = path.join(/* turbopackIgnore: true */ rollbackDir, APP_DB_ARCHIVE_PATH);
	const detachedDbExists = fs.existsSync(/* turbopackIgnore: true */ detachedDbPath);
	if (detachedDbExists !== baseline.dbExists) {
		throw new BackupConflictError(
			"Live database changed concurrently between merge snapshot and swap; aborting merge to prevent lost update.",
		);
	}
	if (detachedDbExists) {
		const detachedSha = hashFileStreamedSha256(detachedDbPath);
		if (detachedSha !== baseline.dbSha256) {
			throw new BackupConflictError(
				"Live database changed concurrently between merge snapshot and swap; aborting merge to prevent lost update.",
			);
		}
	}

	for (const item of targets) {
		if (item === APP_DB_ARCHIVE_PATH) continue;
		const expected = baseline.items.get(item) ?? { exists: false, kind: "none" as const, files: new Map<string, string>() };
		const actual = fingerprintManagedItem(rollbackDir, item);
		if (!fingerprintsEqual(expected, actual)) {
			throw new BackupConflictError(
				`Live profile item "${item}" changed concurrently between merge snapshot and swap; aborting merge to prevent lost update.`,
			);
		}
	}
}

function sanitizeStagedSettingsJson(dataEntries: StagedTarEntryMeta[], exclusiveToken?: symbol): void {
	const stagedSettings = dataEntries.find((e) => e.path === "settings.json");
	if (!stagedSettings) return;
	const rawText = readBoundedUtf8FileSync(stagedSettings.diskPath, MAX_PROFILE_JSON_BYTES, "settings.json");
	let rawJson: unknown;
	try {
		rawJson = JSON.parse(rawText);
	} catch {
		/* fall through to raw staged bytes on malformed JSON */
		return;
	}
	const parsed = sanitizeUserSettings(rawJson);
	if (parsed) {
		if (parsed.agent?.fileAccess) {
			const { settings: sanitizedAccess } = sanitizeFileAccessSettingsForPlatform(
				parsed.agent.fileAccess,
				process.platform,
			);
			parsed.agent = { ...parsed.agent, fileAccess: sanitizedAccess };
		}
		writeFileAtomicSync(stagedSettings.diskPath, `${JSON.stringify(parsed, null, "\t")}\n`, { exclusiveToken });
		stagedSettings.size = fs.statSync(/* turbopackIgnore: true */ stagedSettings.diskPath).size;
	}
}

function enforceReplaceCoreCap(stageDir: string, stagedDbPath: string): void {
	const managedFiles = collectManagedV2Files(stageDir);
	const coreBytes =
		fs.statSync(/* turbopackIgnore: true */ stagedDbPath).size +
		managedFiles.reduce((sum, file) => sum + file.size, 0);
	if (coreBytes > MAX_CORE_SNAPSHOT_BYTES) {
		throw new Error("Restoring this backup would exceed the 256 MiB limit for profile data outside Study Library.");
	}
}

function measureDryRunMergedAttachmentBytes(
	targetDir: string,
	stageDir: string,
	dataEntries: readonly StagedTarEntryMeta[],
): number {
	const effectiveMetaCache = new Map<string, ReturnType<typeof readAttachmentMeta>>();
	const getEffectiveMeta = (attId: string): ReturnType<typeof readAttachmentMeta> => {
		if (effectiveMetaCache.has(attId)) return effectiveMetaCache.get(attId)!;
		const hasTargetMeta = isNonSymlinkTargetEntry(targetDir, `attachments/${attId}.meta.json`);
		const meta = hasTargetMeta ? readAttachmentMeta(attId, targetDir) : readAttachmentMeta(attId, stageDir);
		effectiveMetaCache.set(attId, meta);
		return meta;
	};
	const isExportableMergedAttachment = (rel: string): boolean => {
		if (isAllowedV2ExportFilePath(rel)) return true;
		if (!rel.startsWith("attachments/") || !rel.toLowerCase().endsWith(".extracted.json")) return false;
		const parts = rel.split("/");
		return parts.length === 3 && isAttachmentSha256(parts[1]!) && getEffectiveMeta(parts[1]!)?.filename === parts[2];
	};

	const sizesByRel = new Map<string, number>();
	const targetAttRoot = path.join(/* turbopackIgnore: true */ targetDir, "attachments");
	const rootStat = fs.lstatSync(/* turbopackIgnore: true */ targetAttRoot, { throwIfNoEntry: false });
	if (rootStat && !rootStat.isSymbolicLink() && rootStat.isDirectory()) {
		const walk = (absDir: string, relPrefix: string): void => {
			for (const d of fs.readdirSync(/* turbopackIgnore: true */ absDir, { withFileTypes: true })) {
				if (d.isSymbolicLink()) continue;
				if (isSecretName(d.name) || isSqliteSidecarOrTempName(d.name) || isDerivedSearchIndexName(d.name)) continue;
				const rel = `${relPrefix}/${d.name}`;
				const abs = path.join(/* turbopackIgnore: true */ absDir, d.name);
				if (d.isDirectory()) {
					walk(abs, rel);
				} else if (d.isFile()) {
					if (!isExportableMergedAttachment(rel)) continue;
					const stat = fs.lstatSync(/* turbopackIgnore: true */ abs);
					if (stat.isSymbolicLink() || !stat.isFile()) continue;
					sizesByRel.set(rel, stat.size);
				}
			}
		};
		walk(targetAttRoot, "attachments");
	}
	for (const entry of dataEntries) {
		if (!entry.path.startsWith("attachments/")) continue;
		if (isNonSymlinkTargetEntry(targetDir, entry.path)) continue;
		if (!isExportableMergedAttachment(entry.path)) continue;
		sizesByRel.set(entry.path, entry.size);
	}
	let total = 0;
	for (const size of sizesByRel.values()) total += size;
	return total;
}

function measureMergedCoreBytes(opts: {
	mergedDbPath: string;
	targetDir: string;
	stageDir: string;
	mergedOutDir: string;
	mergedTopItems: readonly string[];
	dataEntries: readonly StagedTarEntryMeta[];
	dryRun: boolean;
}): number {
	let total = fs.statSync(/* turbopackIgnore: true */ opts.mergedDbPath).size;
	const mergedSet = new Set(opts.mergedTopItems);
	const allCoreTopItems = [...V2_FILE_MANAGED_TOP_FILES, ...V2_FILE_MANAGED_TOP_DIRS];

	for (const topItem of allCoreTopItems) {
		if (topItem === "attachments" && opts.dryRun) {
			total += measureDryRunMergedAttachmentBytes(opts.targetDir, opts.stageDir, opts.dataEntries);
			continue;
		}
		const sourceBase = mergedSet.has(topItem) ? opts.mergedOutDir : opts.targetDir;
		for (const file of collectManagedV2FilesForTopItem(sourceBase, topItem)) {
			total += file.size;
		}
	}
	return total;
}

function enforceMergedCoreCap(opts: {
	mergedDbPath: string;
	targetDir: string;
	stageDir: string;
	mergedOutDir: string;
	mergedTopItems: readonly string[];
	dataEntries: readonly StagedTarEntryMeta[];
	dryRun: boolean;
}): void {
	let coreBytes = measureMergedCoreBytes(opts);
	if (coreBytes <= MAX_CORE_SNAPSHOT_BYTES) return;

	// If SQLite freelist pages from overwritten rows push the staged DB just over 256 MiB,
	// compact in staging via VACUUM before rejecting so exportable merged profiles are not falsely blocked.
	const dbSize = fs.statSync(/* turbopackIgnore: true */ opts.mergedDbPath).size;
	let reclaimableBytes = 0;
	const roDb = new DatabaseSync(opts.mergedDbPath, { readOnly: true });
	try {
		const freelist = Number((roDb.prepare("PRAGMA freelist_count").get() as { freelist_count?: unknown } | undefined)?.freelist_count ?? 0);
		const pageSize = Number((roDb.prepare("PRAGMA page_size").get() as { page_size?: unknown } | undefined)?.page_size ?? 4096);
		if (Number.isFinite(freelist) && Number.isFinite(pageSize) && freelist > 0 && pageSize > 0) {
			reclaimableBytes = freelist * pageSize;
		}
	} finally {
		roDb.close();
	}

	if (reclaimableBytes > 0 && coreBytes - reclaimableBytes <= MAX_CORE_SNAPSHOT_BYTES) {
		assertSufficientDiskSpace(path.dirname(opts.mergedDbPath), dbSize, "compacting merged database");
		const rwDb = new DatabaseSync(opts.mergedDbPath);
		try {
			rwDb.exec("PRAGMA busy_timeout = 5000;");
			rwDb.exec("VACUUM;");
		} finally {
			rwDb.close();
		}
		removeSqliteSidecars(opts.mergedDbPath);
		coreBytes = measureMergedCoreBytes(opts);
	}

	if (coreBytes > MAX_CORE_SNAPSHOT_BYTES) {
		throw new Error("Merging this backup would exceed the 256 MiB limit for profile data outside Study Library.");
	}
}

function stageReplaceLibraryInStaging(
	stageDir: string,
	library: { catalog: LibraryCatalog; files: Map<string, Buffer | string> },
	exclusiveToken?: symbol,
): string {
	const stagedLibRoot = path.join(/* turbopackIgnore: true */ stageDir, ".replace-library");
	const stagedLibFilesRoot = path.join(/* turbopackIgnore: true */ stagedLibRoot, "files");
	const plannedLibTreeKinds = new Map<string, "file" | "dir">();
	fs.mkdirSync(/* turbopackIgnore: true */ stagedLibFilesRoot, { recursive: true });
	for (const item of library.catalog.entries) {
		const dest = path.resolve(/* turbopackIgnore: true */ stagedLibFilesRoot, ...item.relPath.split("/"));
		if (!dest.startsWith(`${stagedLibFilesRoot}${path.sep}`)) {
			throw new Error(`Unsafe library path in backup: ${item.relPath}`);
		}
		reserveDryRunPathInTreeKinds(plannedLibTreeKinds, item.relPath, item.kind);
		if (item.kind === "folder") {
			fs.mkdirSync(/* turbopackIgnore: true */ dest, { recursive: true });
		} else {
			const stagedFile = path.join(/* turbopackIgnore: true */ stageDir, "library", "files", item.id);
			if (!fs.existsSync(/* turbopackIgnore: true */ stagedFile)) {
				throw new Error(`Missing Study Library file in backup: ${item.id}`);
			}
			fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dest), { recursive: true });
			renameRetryingSync(/* turbopackIgnore: true */ stagedFile, /* turbopackIgnore: true */ dest, false, exclusiveToken);
		}
	}
	writeFileAtomicSync(
		path.join(/* turbopackIgnore: true */ stagedLibRoot, "catalog.json"),
		`${JSON.stringify(library.catalog, null, "\t")}\n`,
		{ exclusiveToken },
	);
	return stagedLibRoot;
}

function assertDryRunProfileAccess(targetDir: string): void {
	if (getMaintenancePhase(targetDir) !== "idle" || isProfileExclusiveLocked(targetDir)) {
		throw new BackupConflictError("Another backup restore or import is already in progress.");
	}
	assertProfileAdmitsRootQueueWork(targetDir);
	assertProfileAccessAllowedReadOnly(targetDir);
}

/**
 * Streaming, crash-safe Replace-Restore AND Merge-Restore of a v2 SQLite backup OR a v0.8 (v1) legacy JSON backup.
 *
 * - Enforces single-writer OS process ownership (`.profile.lock`) and in-process exclusive access
 *   for the entire non-dry-run restore lifecycle (from target read through commit or rollback).
 * - In merge mode, captures a pre-merge baseline fingerprint of the flushed live DB and managed files
 *   and re-verifies after detaching originals into `rollbackDir` before committing, preventing lost
 *   updates even if an external process bypassed `.profile.lock`.
 * - Constant-memory `.tar.gz` extraction to `.restore-stage-<uuid>` (preserves 2 GiB Study Library budget).
 * - v1 archives are converted inside staging via M0-05 `migrateLegacyProfileToSqlite()` (strict validation;
 *   any corrupt JSON/JSONL or unsupported version aborts cleanly before live data is touched).
 * - Both `replace` and `merge` compute the full target DB + file set inside staging BEFORE touching
 *   live `targetDir`, then perform a single journaled swap (`.restore-rollback-<uuid>/.replace-journal.json`).
 * - Crash at ANY point before journal deletion recovers to 100% consistent pre-operation state via
 *   `recoverInterruptedBackupRestoreV2()` (zero half-imported DB rows or files).
 */
export async function restoreFromArchiveSourceV2Async(options: {
	sections?: BackupSection[];
	source: string | Buffer;
	targetDir?: string;
	mode: BackupRestoreMode;
	dryRun: boolean;
	safetyReason: BackupReason;
	safetyLabel?: string;
	maxTotalBytes?: number;
	maxEntries?: number;
	/** Test-only seam fired right AFTER dry-run archive extraction/validation and BEFORE any live profile reads. */
	onAfterDryRunExtractForTest?: () => void | Promise<void>;
	/** Internal hook used by `restoreBackupSnapshotV2Async` to verify the selected backup ID was not deleted or replaced during dry-run. */
	_verifyArchiveSourceForDryRun?: () => void;
	/** Internal hook assembling a transfer archive INSIDE the exclusive restore lock & after startup recovery. */
	_prepareTempArchive?: (destPath: string) => Promise<void> | void;
	/** Internal hook resolving the archive source (and limits) INSIDE the `backup` serialization. */
	_resolveRestoreSource?: () => { source: string | Buffer; maxTotalBytes: number; maxEntries: number };
	/** Post-commit hook (plugin reload) run while admission stays closed in the `"reloading"` phase. */
	postCommitReload?: () => Promise<void>;
	/** Test-only seam fired in dry-run merge right AFTER main DB copy and BEFORE WAL copy. */
	onDuringDryRunDbCopyForTest?: () => void;
	/** Test-only seam fired right AFTER merge staging copy is built and BEFORE swap begins. */
	onAfterMergeStagingForTest?: () => void | Promise<void>;
	/** Test-only fault-injection seam fired right AFTER `.replace-journal.json` is written and BEFORE detaching originals or swapping DB. */
	onAfterJournalWriteForTest?: () => void;
	/** Test-only fault-injection seam fired right AFTER learnharness.db is swapped and BEFORE files are swapped. */
	onAfterDbSwapForTest?: () => void;
	/** Test-only fault-injection seam fired right after all files are swapped and BEFORE journal commit. */
	onBeforeCommitForTest?: () => void;
}): Promise<BackupImportPreview> {
	const sections = parseBackupSections(options.sections);
	if (sections && options.mode !== "merge") throw new TypeError("Selective restore requires merge mode.");
	const learning = !sections || sections.includes("learning");
	const wholeLibrary = !sections || sections.includes("library");
	const targetDir = path.resolve(/* turbopackIgnore: true */ options.targetDir ?? PATHS.data);

	if (!options.dryRun) {
		if (getMaintenancePhase(targetDir) !== "idle" || isProfileExclusiveLocked(targetDir)) {
			throw new BackupConflictError("Another backup restore or import is already in progress.");
		}
		assertProfileAdmitsRootQueueWork(targetDir);
		assertNoActiveWorkForRestore(targetDir);
	}

	const runGuarded = async (exclusiveToken?: symbol): Promise<BackupImportPreview> => {
		if (options.dryRun) {
			assertDryRunProfileAccess(targetDir);
		} else {
			try {
				recoverInterruptedBackupRestoreV2(targetDir, exclusiveToken);
			} catch (recoveryErr) {
				// A failed live recovery leaves the profile in an unknown swap state: quarantine it
				// BEFORE the exclusive lock is released so every subsequent access fails closed (503).
				quarantineProfile(targetDir, recoveryErr);
				throw recoveryErr;
			}
		}
		const resolvedSource = options._resolveRestoreSource?.();
		const maxTotalBytes =
			resolvedSource?.maxTotalBytes ??
			options.maxTotalBytes ??
			resolveLibraryQuotaBytes() + MAX_CORE_SNAPSHOT_BYTES + MAX_MANIFEST_BYTES;
		const maxEntries = resolvedSource?.maxEntries ?? options.maxEntries ?? 100_000;
		const restoreId = randomUUID();
		// Dry-run stages strictly in os.tmpdir() so live targetDir is never written to (not even staging dirs).
		const stageDir = options.dryRun
			? path.join(/* turbopackIgnore: true */ os.tmpdir(), `lh-restore-dryrun-${restoreId}`)
			: path.join(/* turbopackIgnore: true */ targetDir, `.restore-stage-${restoreId}`);
		const rollbackDir = path.join(/* turbopackIgnore: true */ targetDir, `.restore-rollback-${restoreId}`);
		const journalPath = path.join(/* turbopackIgnore: true */ rollbackDir, ".replace-journal.json");
		const preparedArchivePath = options._prepareTempArchive
			? options.dryRun
				? path.join(/* turbopackIgnore: true */ os.tmpdir(), `lh-transfer-import-v2-${restoreId}.tar.gz`)
				: path.join(/* turbopackIgnore: true */ targetDir, `.restore-transfer-${restoreId}.tar.gz`)
			: null;
		if (!options.dryRun) {
			fs.mkdirSync(/* turbopackIgnore: true */ targetDir, { recursive: true });
		}

		try {
			let extractSource: string | Buffer = resolvedSource?.source ?? options.source;
			if (options._prepareTempArchive && preparedArchivePath) {
				await options._prepareTempArchive(preparedArchivePath);
				extractSource = preparedArchivePath;
			}
			const staged = await extractTarGzToDir(extractSource, stageDir, {
				maxTotalBytes,
				maxEntries,
				onBeforeExtract: ({ totalBytes }) => {
					assertSufficientDiskSpace(path.dirname(stageDir), totalBytes, "extracting backup archive");
				},
			});
			// Release assembled multi-part transfer archive immediately after extraction to minimize peak disk footprint.
			if (preparedArchivePath) {
				removeFileQuietly(preparedArchivePath);
			}
			if (!options.dryRun) assertNoActiveWorkForRestore(targetDir);

			const { formatVersion, dataEntries: allEntries, warnings } = validateStagedArchiveForV2Restore(staged);
			// Validate the full archive first. Use the same selection for preview and the journaled merge.
			const dataEntries = sections ? allEntries.filter(({ path }) => {
				if (path.startsWith("library/")) return wholeLibrary || learning;
				if (/^(prompts|themes)\//.test(path)) return sections.includes("templates");
				return learning && (path === APP_DB_ARCHIVE_PATH || /^(attachments|graph|core-plugin-data)\//.test(path));
			}) : allEntries;
			const libraryEntries = new Map(
				dataEntries.filter((e) => e.path.startsWith("library/")).map((e) => [e.path, e.diskPath]),
			);
			const hasLibrary = libraryEntries.has(LIBRARY_ARCHIVE_CATALOG);
			if (sections?.includes("library") && !hasLibrary) throw new Error("This archive excludes Study Library.");
			if (!hasLibrary && !sections) {
				warnings.push("This backup excludes Study Library. The current Library will be kept.");
			}

			// Prepare & strictly verify <stageDir>/learnharness.db BEFORE any live targetDir reads!
			const stagedDbPath = resolveAppDbPath(stageDir);
			if (formatVersion === BACKUP_ARCHIVE_FORMAT_VERSION_V1) {
				if (hasLegacyJsonData(stageDir)) {
					migrateLegacyProfileToSqlite(stageDir);
				} else {
					createEmptyStandaloneDb(stagedDbPath);
				}
			}
			verifyStagedSqliteDb(stagedDbPath);
			const stagedSha256ByRelPath = new Map(dataEntries.map((e) => [e.path, e.sha256]));
			if (options.mode === "replace") {
				// Sanitize settings.json inside staging BEFORE measuring the 256 MiB core cap so
				// dry-run, live replace, and subsequent exports always evaluate the exact final bytes.
				sanitizeStagedSettingsJson(dataEntries, exclusiveToken);
				enforceReplaceCoreCap(stageDir, stagedDbPath);
				verifyReferencedAttachmentsResolvable(stagedDbPath, stageDir, {
					knownSha256ByRelPath: stagedSha256ByRelPath,
				});
			}

			const counts = computeRestoredCounts(stagedDbPath, dataEntries, learning);
			let requiredIds: Set<string> | undefined;
			if (sections && learning) {
				const db = new DatabaseSync(stagedDbPath, { readOnly: true });
				try {
					requiredIds = new Set<string>();
					const usage = readLibraryUsage(stageDir, { db, required: requiredIds });
					for (const id of Object.keys(usage)) requiredIds.add(id);
				} finally {
					db.close();
				}
				warnings.push("Learning data includes chats, progress, graph, cards, attachments and linked Study Library materials.");
			}
			const mergeLearning = (dest: string) => learning ? mergeSqliteDatabasesInStaging(dest, stagedDbPath)
				: { chatsCreated: 0, chatsUpdated: 0, chatsSkipped: 0 };
			const nowIso = new Date().toISOString();

			let dryRunPreReadFiles: Map<string, ManagedItemFingerprint> | null = null;
			if (options.dryRun) {
				await options.onAfterDryRunExtractForTest?.();
				// Re-verify profile ownership, absence of in-process maintenance, and that any selected backup ID
				// still matches the extracted archive right BEFORE first live targetDir read.
				assertDryRunProfileAccess(targetDir);
				options._verifyArchiveSourceForDryRun?.();
				if (options.mode === "merge") {
					dryRunPreReadFiles = new Map();
					for (const item of [...V2_FILE_MANAGED_TOP_FILES, ...V2_FILE_MANAGED_TOP_DIRS, "library"]) {
						dryRunPreReadFiles.set(item, fingerprintManagedItem(targetDir, item));
					}
				}
			}

			const library = planLibraryRestore(libraryEntries, targetDir, options.mode, !options.dryRun, {
				skipExcludedEntries: formatVersion === BACKUP_ARCHIVE_FORMAT_VERSION_V1,
				requiredIds,
				linkedOnly: !wholeLibrary,
				onSelection(entries) {
					counts.libraryFiles = entries.filter(e => e.kind === "file").length;
					counts.libraryFolders = entries.length - counts.libraryFiles;
					counts.libraryBytes = entries.reduce((sum, e) => sum + (e.sizeBytes ?? 0), 0);
				},
			});

			// ─── MERGE MODE (atomic transactional SQLite + staged file merge with crash-safe journaled swap) ───
			if (options.mode === "merge") {
				const mergedOutDir = path.join(/* turbopackIgnore: true */ stageDir, ".merged-out");
				fs.mkdirSync(/* turbopackIgnore: true */ mergedOutDir, { recursive: true });
				const mergedDbPath = resolveAppDbPath(mergedOutDir);

				if (options.dryRun) {
					// Strictly read-only dry-run: never open live DB with SQLite, never hardlink or mutate live files/sidecars.
					const dbConsistencyToken = createReadOnlyDbSnapshotForDryRun(
						targetDir,
						mergedDbPath,
						stageDir,
						options.onDuringDryRunDbCopyForTest,
					);
					// Validate the existing live target BEFORE merging so a corrupt target record can never be
					// hidden by an incoming overwrite. The snapshot above is private and read-only.
					normalizeStandaloneSqliteSidecars(mergedDbPath);
					verifyStagedSqliteDb(mergedDbPath);
					const dbStats = mergeLearning(mergedDbPath);
					const fileStats = prepareMergedFilesInStaging({
						targetDir,
						mergedOutDir,
						dataEntries,
						libraryPlan: library,
						dryRun: true,
					});
					if (learning) verifyReferencedAttachmentsResolvable(stagedDbPath, stageDir, {
						knownSha256ByRelPath: stagedSha256ByRelPath,
					});
					if (learning) verifyDryRunMergedAttachmentsResolvable(mergedDbPath, targetDir, stageDir, stagedSha256ByRelPath);
					else verifyReferencedAttachmentsResolvable(mergedDbPath, targetDir);
					enforceMergedCoreCap({
						mergedDbPath,
						targetDir,
						stageDir,
						mergedOutDir,
						mergedTopItems: fileStats.mergedTopItems,
						dataEntries,
						dryRun: true,
					});
					// Re-verify ownership, absence of concurrent maintenance, selected backup identity, DB/WAL stability, and file stability AFTER all live reads.
					assertDryRunProfileAccess(targetDir);
					options._verifyArchiveSourceForDryRun?.();
					assertDryRunDbConsistencyUnchanged(targetDir, dbConsistencyToken);
					if (dryRunPreReadFiles) {
						for (const [item, beforeFp] of dryRunPreReadFiles.entries()) {
							const afterFp = fingerprintManagedItem(targetDir, item);
							if (!fingerprintsEqual(beforeFp, afterFp)) {
								throw new BackupConflictError(
									`Live profile item "${item}" changed concurrently during dry-run preview; aborting inconsistent preview.`,
								);
							}
						}
					}
					return {
						dryRun: true,
						mode: "merge",
						counts,
						chatsCreated: dbStats.chatsCreated,
						chatsUpdated: dbStats.chatsUpdated,
						chatsSkipped: dbStats.chatsSkipped,
						attachmentsIngested: fileStats.attachmentsIngested,
						graphNodesAdded: fileStats.graphNodesAdded,
						graphChainsAdded: fileStats.graphChainsAdded,
						flashcardsRestored: fileStats.flashcardsRestored,
						bytesWritten: 0,
						warnings,
					};
				}

				// Fail fast on incomplete/unresolvable incoming DB attachment references BEFORE taking safety backup.
				if (learning) verifyReferencedAttachmentsResolvable(stagedDbPath, stageDir, {
					knownSha256ByRelPath: stagedSha256ByRelPath,
				});

				// Step 1: Take verified pre-merge safety backup while holding the exclusive profile lock.
				const safetyBackup = createBackupSnapshotV2({
					dataDir: targetDir,
					reason: options.safetyReason,
					label: options.safetyLabel ?? `Before merge (${nowIso})`,
					_exclusiveToken: exclusiveToken,
				});

				// Step 2: Flush WAL, exit WAL mode, close live DB handle, and capture exact pre-merge baseline.
				closeAndFlushLiveDb(targetDir);
				const baseline = captureManagedMergeBaseline(targetDir);

				// Step 3: Copy the flushed standalone live DB (never reopening live DB in WAL mode) into staging,
				// merge incoming DB in ONE SQLite transaction, and stage merged file trees without touching live files.
				const liveDbPath = resolveAppDbPath(targetDir);
				if (baseline.dbExists) {
					assertSufficientDiskSpace(
						mergedOutDir,
						fs.statSync(/* turbopackIgnore: true */ liveDbPath).size,
						"copying database for merge",
					);
					fs.copyFileSync(/* turbopackIgnore: true */ liveDbPath, /* turbopackIgnore: true */ mergedDbPath);
					verifyStagedSqliteDb(mergedDbPath);
				} else {
					createEmptyStandaloneDb(mergedDbPath);
				}
				const dbStats = mergeLearning(mergedDbPath);
				// Incoming staged DB is no longer needed after merge; reclaim up to 256 MiB before file staging & swap.
				removeFileQuietly(stagedDbPath);
				const fileStats = prepareMergedFilesInStaging({
					targetDir,
					mergedOutDir,
					dataEntries,
					libraryPlan: library,
					exclusiveToken,
				});
				const effectiveMergedAttDir = fileStats.mergedTopItems.includes("attachments") ? mergedOutDir : targetDir;
				verifyReferencedAttachmentsResolvable(mergedDbPath, effectiveMergedAttDir);
				enforceMergedCoreCap({
					mergedDbPath,
					targetDir,
					stageDir,
					mergedOutDir,
					mergedTopItems: fileStats.mergedTopItems,
					dataEntries,
					dryRun: false,
				});

				await options.onAfterMergeStagingForTest?.();

				// Step 4: Flush again right before swap so any external WAL commit lands in liveDbPath
				// (where post-detach baseline verification will deterministically catch and preserve it).
				closeAndFlushLiveDb(targetDir);

				// Journaled swap of merged learnharness.db + every merged file-based top item
				assertSufficientDiskSpace(targetDir, 64 * 1024, "writing merge restore journal");
				fs.mkdirSync(/* turbopackIgnore: true */ rollbackDir, { recursive: true });
				const targets = [APP_DB_ARCHIVE_PATH, ...fileStats.mergedTopItems];
				const originals = targets.filter((item) =>
					fs.lstatSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ targetDir, item), {
						throwIfNoEntry: false,
					}),
				);
				writeFileAtomicSync(journalPath, JSON.stringify({ version: 2, targets, originals, phase: "pre_db_swap" }), {
					exclusiveToken,
				});
				options.onAfterJournalWriteForTest?.();

				try {
					for (const item of originals) {
						renameRetryingSync(
							/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ targetDir, item),
							/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ rollbackDir, item),
							false,
							exclusiveToken,
						);
					}

					// Step 5: Verify detached originals in rollbackDir match our exact pre-merge baseline.
					// If ANY concurrent DB or file write landed between merge-copy and detach, abort and roll back
					// so every committed change survives intact.
					verifyManagedMergeBaselineAfterDetach(baseline, targetDir, rollbackDir, targets);

					removeSqliteSidecars(resolveAppDbPath(targetDir));
					for (const derived of V2_DERIVED_CLEANUP_FILES) {
						const derivedPath = path.join(/* turbopackIgnore: true */ targetDir, derived);
						removeFileQuietly(derivedPath);
						removeSqliteSidecars(derivedPath);
					}

					// Persist phase transition BEFORE placing the merged DB so startup recovery knows
					// whether any live WAL belongs to the original DB or the swapped DB.
					writeFileAtomicSync(journalPath, JSON.stringify({ version: 2, targets, originals, phase: "db_swapped" }), {
						exclusiveToken,
					});

					// Phase 2a: Swap merged learnharness.db first
					renameRetryingSync(
						/* turbopackIgnore: true */ mergedDbPath,
						/* turbopackIgnore: true */ resolveAppDbPath(targetDir),
						false,
						exclusiveToken,
					);

					options.onAfterDbSwapForTest?.();

					// Phase 2b: Swap merged file-based dirs/files
					for (const item of fileStats.mergedTopItems) {
						const src = path.join(/* turbopackIgnore: true */ mergedOutDir, item);
						if (fs.existsSync(/* turbopackIgnore: true */ src)) {
							renameRetryingSync(
								/* turbopackIgnore: true */ src,
								/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ targetDir, item),
								false,
								exclusiveToken,
							);
						}
					}

					let bytesWritten = fs.statSync(/* turbopackIgnore: true */ resolveAppDbPath(targetDir)).size;
					if (sections && !wholeLibrary) bytesWritten += counts.libraryBytes ?? 0;
					for (const e of dataEntries) {
						if (sections && !wholeLibrary && e.path.startsWith("library/")) continue;
						if (e.path !== APP_DB_ARCHIVE_PATH) bytesWritten += e.size;
					}

					options.onBeforeCommitForTest?.();

					// Commit point: atomically rename journal to `.restore-committed` (zero disk allocation)
					// so startup recovery can unambiguously distinguish post-commit cleanup from lost journals.
					renameRetryingSync(
						/* turbopackIgnore: true */ journalPath,
						/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ rollbackDir, RESTORE_COMMITTED_MARKER),
						false,
						exclusiveToken,
					);

					return {
						dryRun: false,
						mode: "merge",
						safetyBackup,
						counts,
						chatsCreated: dbStats.chatsCreated,
						chatsUpdated: dbStats.chatsUpdated,
						chatsSkipped: dbStats.chatsSkipped,
						attachmentsIngested: fileStats.attachmentsIngested,
						graphNodesAdded: fileStats.graphNodesAdded,
						graphChainsAdded: fileStats.graphChainsAdded,
						flashcardsRestored: fileStats.flashcardsRestored,
						bytesWritten,
						warnings,
					};
				} catch (swapErr) {
					try {
						rollBackReplaceV2(targetDir, rollbackDir, journalPath, exclusiveToken);
					} catch (rollbackErr) {
						// A failed rollback can leave original data half-detached: quarantine before unlock.
						quarantineProfile(targetDir, rollbackErr);
						throw rollbackErr;
					}
					throw swapErr;
				}
			}

			// ─── REPLACE MODE ───
			if (options.dryRun) {
				// Re-verify ownership, absence of concurrent maintenance, and selected backup identity right AFTER live library check.
				assertDryRunProfileAccess(targetDir);
				options._verifyArchiveSourceForDryRun?.();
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
			// A lost library must not block recovery from an archive containing it.
			// lstat distinguishes absence from permission errors and dangling links.
			const libraryRoot = hasLibrary && fs.lstatSync(libraryRootDir(targetDir), { throwIfNoEntry: false });
			const missingLibrary = hasLibrary && (libraryRoot
				? libraryRoot.isDirectory() && !fs.lstatSync(libraryFilesDir(targetDir), { throwIfNoEntry: false })
				: hadLibraryBackup(targetDir));
			const safetyBackup = createBackupSnapshotV2({
				dataDir: targetDir,
				includeLibrary: !missingLibrary,
				reason: options.safetyReason,
				label: options.safetyLabel ?? `Before replace restore (${nowIso})`,
				_exclusiveToken: exclusiveToken,
			});

			// Checkpoint WAL, exit WAL mode, and release all handles on live learnharness.db before moving it.
			closeAndFlushLiveDb(targetDir);

			// Reconstruct Study Library inside staging BEFORE writing the swap journal so Phase 2c
			// is a single O(1) directory rename with zero disk allocations inside the swap window.
			const stagedReplaceLibraryDir = library ? stageReplaceLibraryInStaging(stageDir, library, exclusiveToken) : null;

			// Phase 1: Journal & move existing managed live targets into sibling rollbackDir.
			assertSufficientDiskSpace(targetDir, 64 * 1024, "writing replace restore journal");
			fs.mkdirSync(/* turbopackIgnore: true */ rollbackDir, { recursive: true });
			const targets = V2_RESTORE_TARGETS.filter((item) => item !== "library" || hasLibrary);
			const originals = targets.filter((item) =>
				fs.lstatSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ targetDir, item), {
					throwIfNoEntry: false,
				}),
			);
			if (missingLibrary && originals.includes("library") !== Boolean(libraryRoot)) {
				throw new BackupConflictError("Study Library changed during restore. Retry to refresh the safety backup.");
			}
			writeFileAtomicSync(journalPath, JSON.stringify({ version: 2, targets, originals, phase: "pre_db_swap" }), {
				exclusiveToken,
			});
			options.onAfterJournalWriteForTest?.();

			let replaceResult: BackupImportPreview;
			try {
				for (const item of originals) {
					const live = path.join(/* turbopackIgnore: true */ targetDir, item);
					const saved = path.join(/* turbopackIgnore: true */ rollbackDir, item);
					renameRetryingSync(/* turbopackIgnore: true */ live, /* turbopackIgnore: true */ saved, false, exclusiveToken);
				}

				// Keep the detached remainder outside the archive. A catalog without its
				// files is not restorable. Any copy failure still rolls back the swap.
				if (missingLibrary && libraryRoot) {
					const previous = libraryRootDir(rollbackDir);
					if (fs.lstatSync(libraryFilesDir(rollbackDir), { throwIfNoEntry: false })) {
						throw new BackupConflictError("Study Library files appeared during restore. Retry the restore.");
					}
					const name = safetyBackup.id + ".library";
					const staged = path.join(/* turbopackIgnore: true */ stageDir, name);
					fs.cpSync(previous, staged, {
						recursive: true,
						force: false,
						errorOnExist: true,
						filter(source) {
							const stat = fs.lstatSync(source);
							if (!stat.isDirectory() && !stat.isFile()) throw new BackupConflictError("Unsupported Study Library entry.");
							return true;
						},
					});
					renameRetryingSync(staged, path.join(/* turbopackIgnore: true */ backupsDirFor(targetDir), name), false, exclusiveToken);
					warnings.push(`Study Library files were missing. Remaining metadata saved in ${BACKUPS_SUBDIR}/${name}.`);
				}

				// Clear any leftover WAL/SHM sidecars and rebuildable derived search indexes before placing new DB/files.
				removeSqliteSidecars(resolveAppDbPath(targetDir));
				for (const derived of V2_DERIVED_CLEANUP_FILES) {
					const derivedPath = path.join(/* turbopackIgnore: true */ targetDir, derived);
					removeFileQuietly(derivedPath);
					removeSqliteSidecars(derivedPath);
				}

				writeFileAtomicSync(journalPath, JSON.stringify({ version: 2, targets, originals, phase: "db_swapped" }), {
					exclusiveToken,
				});

				// Phase 2a: Move verified standalone learnharness.db into live targetDir.
				renameRetryingSync(
					/* turbopackIgnore: true */ stagedDbPath,
					/* turbopackIgnore: true */ resolveAppDbPath(targetDir),
					false,
					exclusiveToken,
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
							exclusiveToken,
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
							exclusiveToken,
						);
					}
				}

				// Phase 2c: Move pre-built Study Library into targetDir with a single O(1) directory rename.
				if (stagedReplaceLibraryDir) {
					renameRetryingSync(
						/* turbopackIgnore: true */ stagedReplaceLibraryDir,
						/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ targetDir, "library"),
						false,
						exclusiveToken,
					);
				}

				let bytesWritten = fs.statSync(/* turbopackIgnore: true */ resolveAppDbPath(targetDir)).size;
				for (const e of dataEntries) {
					if (e.path !== APP_DB_ARCHIVE_PATH) bytesWritten += e.size;
				}

				options.onBeforeCommitForTest?.();

				// Commit point: atomically rename journal to `.restore-committed` (zero disk allocation)
				// so startup recovery can unambiguously distinguish post-commit cleanup from lost journals.
				renameRetryingSync(
					/* turbopackIgnore: true */ journalPath,
					/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ rollbackDir, RESTORE_COMMITTED_MARKER),
					false,
					exclusiveToken,
				);

				replaceResult = {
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
				try {
					rollBackReplaceV2(targetDir, rollbackDir, journalPath, exclusiveToken);
				} catch (rollbackErr) {
					// A failed rollback can leave original data half-detached: quarantine before unlock.
					quarantineProfile(targetDir, rollbackErr);
					throw rollbackErr;
				}
				throw swapErr;
			}
			// Preserve implicit extraction-on for restored pre-v2 file-less backups before admission reopens,
			// then flush/close back to DELETE journal mode so no -wal/-shm sidecars remain after replace.
			if (exclusiveToken) {
				try {
					ensureSettingsV2Initialized(targetDir, openAppDbWithToken(targetDir, exclusiveToken), {
						existingProfile: true,
						exclusiveToken,
					});
				} finally {
					closeAndFlushLiveDb(targetDir);
				}
			}
			return replaceResult;
		} finally {
			if (!fs.existsSync(/* turbopackIgnore: true */ journalPath)) {
				if (preparedArchivePath) {
					removeFileQuietly(preparedArchivePath);
				}
				try {
					fs.rmSync(/* turbopackIgnore: true */ stageDir, { recursive: true, force: true });
				} catch {
					/* ignore */
				}
				try {
					removeCommittedRollbackDir(rollbackDir);
				} catch {
					/* ignore */
				}
			}
		}
	};

	if (options.dryRun) {
		return runGuarded();
	}

	// Synchronously enter `draining` BEFORE awaiting any queue so new Class-A & Class-B roots
	// are rejected immediately with 409 while already-admitted Class-B queues finish deadlock-free.
	setMaintenancePhase(targetDir, "draining");
	return withRestoreBackupQueueLifecycle(async (withStoreQueues) => {
		let committed: BackupImportPreview;
		try {
			committed = await withStoreQueues(async () => {
				// Second synchronous Class-A check after all Class-B work queues have drained.
				assertNoActiveWorkForRestore(targetDir);
				setMaintenancePhase(targetDir, "exclusive");
				try {
					return await withExclusiveProfileLock(
						targetDir,
						options.mode === "merge" ? "backup-merge" : "backup-replace",
						(exclusiveToken) => runGuarded(exclusiveToken),
					);
				} catch (err) {
					if (err instanceof ProfileExclusiveLockError) {
						throw new BackupConflictError(err.message);
					}
					throw err;
				}
			});
		} catch (err) {
			setMaintenancePhase(targetDir, "idle");
			throw err;
		}

		// The swap is committed and store queues are released. Keep admission closed in `"reloading"`
		// (still inside the outer `"backup"` queue so queued backup ops like DELETE wait cleanly until `"idle"`).
		setMaintenancePhase(targetDir, "reloading");
		try {
			return await withProfileReloadScope(targetDir, async () => {
				if (options.postCommitReload) {
					try {
						await options.postCommitReload();
					} catch (reloadErr) {
						// The restore already committed: report an explicit follow-up failure, never a false rollback error.
						const message = reloadErr instanceof Error ? reloadErr.message : String(reloadErr);
						committed.pluginReloadError = message;
						committed.warnings.push(`Restore committed, but plugin reload failed: ${message}`);
					}
				}
				return committed;
			});
		} finally {
			setMaintenancePhase(targetDir, "idle");
			// Subscribers immediately read the profile. Publish only once those reads are admitted.
			if (options.postCommitReload) emit("plugins-changed", {});
			emit("activity-index-changed", {});
			emit("chats-changed", {});
			emit("jobs-changed", {});
			emit("sources-changed", {});
			emit("learner-memory-changed", {});
			emit("goals-changed", {});
			emit("daily-goal-changed", { targetChanged: true });
			emit("exam-sim-changed", {});
			emit("library-changed", {});
		}
	});
}

function isMissingArchiveOpenError(err: unknown, expectedArchivePath: string): boolean {
	if (!err || typeof err !== "object") return false;
	const errno = err as NodeJS.ErrnoException;
	if (errno.code !== "ENOENT") return false;
	if (errno.syscall !== undefined && errno.syscall !== "open") return false;
	if (typeof errno.path !== "string") return false;
	const actual = path.resolve(/* turbopackIgnore: true */ errno.path);
	const expected = path.resolve(/* turbopackIgnore: true */ expectedArchivePath);
	return process.platform === "win32" ? actual.toLowerCase() === expected.toLowerCase() : actual === expected;
}

export async function restoreBackupSnapshotV2Async(options: SnapshotRestoreOptions) {
	return restoreSnapshot(options);
}

export async function verifyAndRotateAutomaticBackup(dataDir: string, id: string, keep: number) {
	if (!Number.isInteger(keep) || keep < 1 || keep > 100 || !/^(scheduled|pre-update)_/.test(id)) {
		throw new Error("Invalid automatic backup");
	}
	let verified = false;
	try {
		await restoreSnapshot({ dataDir, id, mode: "replace", dryRun: true }, () => {
			verified = true;
			pruneOldBackups(backupsDirFor(dataDir), id, keep);
		});
	} catch (error) {
		if (!verified) await deleteBackupSnapshotV2(id, dataDir).catch(() => false);
		throw error;
	}
}

interface SnapshotRestoreOptions {
	sections?: BackupSection[];
	id: string;
	mode?: BackupRestoreMode;
	dryRun?: boolean;
	dataDir?: string;
	onAfterDryRunExtractForTest?: () => void | Promise<void>;
	onAfterDbSwapForTest?: () => void;
	onBeforeCommitForTest?: () => void;
	postCommitReload?: () => Promise<void>;
}

async function restoreSnapshot(options: SnapshotRestoreOptions, onVerified?: () => void): Promise<BackupImportPreview> {
	const dataDir = path.resolve(/* turbopackIgnore: true */ options.dataDir ?? PATHS.data);
	const isDryRun = options.dryRun ?? false;
	if (!isValidBackupId(options.id)) {
		throw new BackupNotFoundError(`Backup snapshot "${options.id}" was not found.`);
	}
	if (!isDryRun) {
		// Preserve the pre-cutover ownership check before any live restore work begins.
		assertProfileAccessAllowedReadOnly(dataDir);
	}

	const readSelectedSnapshot = (): {
		archivePath: string;
		metaPath: string;
		meta: BackupSnapshotMeta;
		maxTotalBytes: number;
		maxEntries: number;
	} => {
		const dir = backupsDirFor(dataDir);
		const archivePath = path.join(/* turbopackIgnore: true */ dir, `${options.id}.tar.gz`);
		const metaPath = path.join(/* turbopackIgnore: true */ dir, `${options.id}.meta.json`);
		if (
			!fs.existsSync(/* turbopackIgnore: true */ archivePath) ||
			!fs.existsSync(/* turbopackIgnore: true */ metaPath)
		) {
			throw new BackupNotFoundError(`Backup snapshot "${options.id}" was not found.`);
		}
		const meta = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ metaPath, "utf8")) as BackupSnapshotMeta;
		const legacyLimit = MAX_CORE_SNAPSHOT_BYTES;
		const totalBytes = (meta.counts.libraryBytes ?? 0) + (meta.counts.coreBytes ?? 0);
		return {
			archivePath,
			metaPath,
			meta,
			maxTotalBytes: Math.max(
				legacyLimit + MAX_MANIFEST_BYTES,
				Math.min(
					totalBytes + MAX_MANIFEST_BYTES,
					resolveLibraryQuotaBytes() + legacyLimit + MAX_MANIFEST_BYTES,
				),
			),
			maxEntries: Math.max(20_000, meta.fileCount + 1),
		};
	};

	if (isDryRun) {
		// Fail fast with 409 before queuing behind an already-active restore.
		assertDryRunProfileAccess(dataDir);
		// Dry-run preview must serialize against `deleteBackupSnapshotV2`/`pruneOldBackups` so the
		// selected archive cannot vanish or be replaced while the preview is computed.
		return enqueueNamedSerialWork(
			"backup",
			async () => {
				assertDryRunProfileAccess(dataDir);
				const selected = readSelectedSnapshot();
				const initialMetaSha = hashFileStreamedSha256(selected.metaPath);
				const initialArchiveSha = hashFileStreamedSha256(selected.archivePath);
				const verifySelectedBackupUnchanged = () => {
					if (
						!fs.existsSync(/* turbopackIgnore: true */ selected.archivePath) ||
						!fs.existsSync(/* turbopackIgnore: true */ selected.metaPath)
					) {
						throw new BackupConflictError(
							`Backup snapshot "${options.id}" was deleted or removed during preview; aborting.`,
						);
					}
					if (
						hashFileStreamedSha256(selected.metaPath) !== initialMetaSha ||
						hashFileStreamedSha256(selected.archivePath) !== initialArchiveSha
					) {
						throw new BackupConflictError(
							`Backup snapshot "${options.id}" was replaced or modified under the same ID during preview; aborting.`,
						);
					}
				};
				const preview = await restoreFromArchiveSourceV2Async({
					source: selected.archivePath,
					sections: options.sections,
					targetDir: dataDir,
					mode: options.mode ?? "replace",
					dryRun: true,
					safetyReason: "pre-restore",
					safetyLabel: `Auto safety backup before restoring ${options.id}`,
					maxTotalBytes: selected.maxTotalBytes,
					maxEntries: selected.maxEntries,
					onAfterDryRunExtractForTest: options.onAfterDryRunExtractForTest,
					_verifyArchiveSourceForDryRun: verifySelectedBackupUnchanged,
				}).catch((err: unknown) => {
					if (isMissingArchiveOpenError(err, selected.archivePath)) {
						throw new BackupConflictError(
							`Backup snapshot "${options.id}" was deleted or removed before preview could open it; aborting.`,
						);
					}
					throw err;
				});
				if (onVerified) {
					assertProfileWritable(dataDir);
					verifySelectedBackupUnchanged();
					onVerified();
				}
				return preview;
			},
			dataDir,
		);
	}

	// Apply: resolve the backup ID, read metadata, and compute limits INSIDE `runGuarded`, which
	// already runs under `withAllProfileWorkQueues` -> `backup`, guaranteeing strict serialization
	// against deletion/pruning for the entire restore.
	return restoreFromArchiveSourceV2Async({
		source: "",
		targetDir: dataDir,
		mode: options.mode ?? "replace",
		sections: options.sections,
		dryRun: false,
		safetyReason: "pre-restore",
		safetyLabel: `Auto safety backup before restoring ${options.id}`,
		_resolveRestoreSource: () => {
			const selected = readSelectedSnapshot();
			return {
				source: selected.archivePath,
				maxTotalBytes: selected.maxTotalBytes,
				maxEntries: selected.maxEntries,
			};
		},
		onAfterDbSwapForTest: options.onAfterDbSwapForTest,
		onBeforeCommitForTest: options.onBeforeCommitForTest,
		postCommitReload: options.postCommitReload,
	});
}

/**
 * Streaming archive import entrypoint (v1 or v2 `.tar.gz` file path or Buffer) routed directly
 * through `restoreFromArchiveSourceV2Async`.
 */
export async function importBackupArchiveV2Async(options: {
	sections?: BackupSection[];
	source: string | Buffer;
	mode?: BackupRestoreMode;
	dryRun?: boolean;
	dataDir?: string;
	reason?: BackupReason;
	onAfterDryRunExtractForTest?: () => void | Promise<void>;
	onAfterMergeStagingForTest?: () => void | Promise<void>;
	onAfterJournalWriteForTest?: () => void;
	onAfterDbSwapForTest?: () => void;
	onBeforeCommitForTest?: () => void;
	postCommitReload?: () => Promise<void>;
}): Promise<BackupImportPreview> {
	const maxTotalBytes = resolveLibraryQuotaBytes() + MAX_CORE_SNAPSHOT_BYTES + MAX_MANIFEST_BYTES;
	if (Buffer.isBuffer(options.source) && options.source.length > maxTotalBytes) {
		throw new BackupPayloadTooLargeError("Backup archive exceeds the maximum profile size.");
	}
	return restoreFromArchiveSourceV2Async({
		source: options.source,
		sections: options.sections,
		targetDir: options.dataDir ?? PATHS.data,
		mode: options.mode ?? "merge",
		dryRun: options.dryRun ?? false,
		safetyReason: options.reason ?? "pre-restore",
		safetyLabel: "Auto safety backup before archive import",
		maxTotalBytes,
		maxEntries: 100_000,
		onAfterDryRunExtractForTest: options.onAfterDryRunExtractForTest,
		onAfterMergeStagingForTest: options.onAfterMergeStagingForTest,
		onAfterJournalWriteForTest: options.onAfterJournalWriteForTest,
		onAfterDbSwapForTest: options.onAfterDbSwapForTest,
		onBeforeCommitForTest: options.onBeforeCommitForTest,
		postCommitReload: options.postCommitReload,
	});
}

/**
 * Atomic, streaming multi-part archive transfer ingest used by Desktop -> Server migration
 * (`electron/local-migrate-v2.cjs`) and large archive uploads.
 * Stream-assembles staged parts directly to a temp archive in `os.tmpdir()` (zero full-profile RAM
 * buffering, zero pre-uploaded target attachments) and activates strictly via `restoreFromArchiveSourceV2Async`.
 */
export async function importArchiveTransferV2Async(options: {
	sections?: BackupSection[];
	archiveTransferId: string;
	partCount: number;
	expectedArchiveSha256?: string;
	mode?: BackupRestoreMode;
	dryRun?: boolean;
	dataDir?: string;
	reason?: BackupReason;
	onAfterDryRunExtractForTest?: () => void | Promise<void>;
	onAfterMergeStagingForTest?: () => void | Promise<void>;
	onAfterJournalWriteForTest?: () => void;
	onAfterDbSwapForTest?: () => void;
	onBeforeCommitForTest?: () => void;
	postCommitReload?: () => Promise<void>;
}): Promise<BackupImportPreview> {
	const dataDir = path.resolve(/* turbopackIgnore: true */ options.dataDir ?? PATHS.data);
	const isDryRun = options.dryRun ?? false;
	const maxTotalBytes = resolveLibraryQuotaBytes() + MAX_CORE_SNAPSHOT_BYTES + MAX_MANIFEST_BYTES;
	return restoreFromArchiveSourceV2Async({
		source: "",
		targetDir: dataDir,
		mode: options.mode ?? "merge",
		sections: options.sections,
		dryRun: isDryRun,
		safetyReason: options.reason ?? "pre-migration",
		safetyLabel: "Auto safety backup before local-to-server migration",
		maxTotalBytes,
		maxEntries: 100_000,
		_prepareTempArchive: async (destPath) => {
			await assembleBackupTransferToFile(options.archiveTransferId, options.partCount, destPath, dataDir, {
				expectedSha256: options.expectedArchiveSha256,
				maxBytes: maxTotalBytes,
			});
		},
		onAfterDryRunExtractForTest: options.onAfterDryRunExtractForTest,
		onAfterMergeStagingForTest: options.onAfterMergeStagingForTest,
		onAfterJournalWriteForTest: options.onAfterJournalWriteForTest,
		onAfterDbSwapForTest: options.onAfterDbSwapForTest,
		onBeforeCommitForTest: options.onBeforeCommitForTest,
		postCommitReload: options.postCommitReload,
	});
}

const LEGACY_DESKTOP_UPGRADE_HINT =
	"Update the LearnHarness Desktop app to v0.9 or newer and retry the migration, or import a full .tar.gz backup archive instead.";

const LEGACY_DESKTOP_PAYLOAD_MESSAGE =
	`Backup attachment integrity check failed: this migration payload is incomplete (it references attachments without their binary files). ${LEGACY_DESKTOP_UPGRADE_HINT}`;

function assertChunkedPayloadAttachmentsSelfContained(entries: readonly TarWriteEntry[]): void {
	const byPath = new Map(entries.map((entry) => [entry.path, entry] as const));
	const attachmentIds = new Set<string>();
	for (const entry of entries) {
		const match = /^attachments\/([a-f0-9]{64})\.meta\.json$/.exec(entry.path);
		if (match) attachmentIds.add(match[1]!);
	}
	const dbEntry = byPath.get(APP_DB_ARCHIVE_PATH);
	if (dbEntry) {
		const tmpDbPath = path.join(/* turbopackIgnore: true */ os.tmpdir(), `lh-chunked-db-check-${randomUUID()}.db`);
		try {
			let bytes: Buffer;
			if ("bytes" in dbEntry) bytes = dbEntry.bytes;
			else bytes = fs.readFileSync(dbEntry.diskPath);
			fs.writeFileSync(/* turbopackIgnore: true */ tmpDbPath, bytes);
			for (const id of collectReferencedAttachmentIdsFromDb(tmpDbPath)) attachmentIds.add(id);
		} finally {
			removeFileQuietly(tmpDbPath);
		}
	}
	if (attachmentIds.size === 0) return;
	// Incoming chunked payloads MUST be 100% self-contained (never rely on pre-uploaded target attachments).
	const missing = [...attachmentIds].filter(
		(id) => !entries.some((entry) => entry.path.startsWith(`attachments/${id}/`)),
	);
	if (missing.length > 0) throw new Error(LEGACY_DESKTOP_PAYLOAD_MESSAGE);
}

/**
 * Chunked profile import entrypoint for small JSON-array payloads (and optional staged library file paths).
 * Supports BOTH v0.8 JSON payloads and v0.9 `learnharness.db` payloads, routing directly through the
 * crash-safe `restoreFromArchiveSourceV2Async` engine with strict self-contained attachment validation.
 */
export async function importChunkedProfileV2Async(options: {
	files: ReadonlyArray<{ path: string; contentBase64: string }>;
	mode?: BackupRestoreMode;
	dryRun?: boolean;
	dataDir?: string;
	libraryFiles?: ReadonlyMap<string, Buffer | string>;
	libraryTransferId?: string;
	reason?: BackupReason;
	onAfterDbSwapForTest?: () => void;
	onBeforeCommitForTest?: () => void;
	postCommitReload?: () => Promise<void>;
}): Promise<BackupImportPreview> {
	function* buildEntries(): Generator<TarWriteEntry> {
		for (const file of options.files) {
			if (!file || typeof file.path !== "string" || typeof file.contentBase64 !== "string") {
				throw new Error("Invalid file entry in migration payload.");
			}
			yield {
				path: file.path,
				bytes: Buffer.from(file.contentBase64, "base64"),
			};
		}
		for (const [file, source] of options.libraryFiles ?? []) {
			if (typeof source === "string") {
				yield { path: file, diskPath: source };
			} else {
				yield { path: file, bytes: source };
			}
		}
	}

	const dataDir = path.resolve(/* turbopackIgnore: true */ options.dataDir ?? PATHS.data);
	const isDryRun = options.dryRun ?? false;
	const assembleArchive = async (destPath: string): Promise<void> => {
		const entries = [...buildEntries()];
		if (options.libraryTransferId) {
			// Resolve (and pin) the staged legacy transfer only inside the guarded assembly phase.
			for (const [file, diskPath] of readLibraryTransfer(options.libraryTransferId, dataDir)) {
				entries.push({ path: file, diskPath });
			}
		}
		assertChunkedPayloadAttachmentsSelfContained(entries);
		writeTarGzFile(destPath, entries);
	};
	return restoreFromArchiveSourceV2Async({
		source: "",
		targetDir: dataDir,
		mode: options.mode ?? "merge",
		dryRun: isDryRun,
		safetyReason: options.reason ?? "pre-migration",
		safetyLabel: "Auto safety backup before local-to-server migration",
		_prepareTempArchive: (destPath) =>
			options.libraryTransferId
				? withPinnedLibraryTransfer(options.libraryTransferId, dataDir, () => assembleArchive(destPath))
				: assembleArchive(destPath),
		onAfterDbSwapForTest: options.onAfterDbSwapForTest,
		onBeforeCommitForTest: options.onBeforeCommitForTest,
		postCommitReload: options.postCommitReload,
	}).catch((err: unknown) => {
		if (
			err instanceof Error &&
			/Backup attachment integrity check failed/i.test(err.message) &&
			!err.message.includes("LearnHarness Desktop app")
		) {
			throw new Error(`${err.message} ${LEGACY_DESKTOP_UPGRADE_HINT}`);
		}
		throw err;
	});
}
