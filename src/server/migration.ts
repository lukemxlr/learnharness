import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { ATTACHMENT_URL_RE } from "./attachments.ts";
import { applyLibraryRestore, iterateLibraryArchiveDiskEntries, planLibraryRestore } from "./library.ts";
import path from "node:path";
import {
	attachmentKindForMime,
	attachmentMaxBytesForKind,
	isAttachmentSha256,
	parseAttachmentMetaRecord,
	sanitizeAttachmentFilename,
	type AttachmentMetaRecord,
	type AttachmentMimeType,
} from "../core/contracts/attachments.ts";
import { CURRENT_CHAT_VERSION, type ChatRecord } from "../core/contracts/chat.ts";
import {
	CURRENT_GRAPH_FORMAT_VERSION,
	type CoverageEntry,
	type GraphChain,
	type GraphNode,
	type NotesSource,
	type Position,
	type ProvenancePoint,
	type SessionCheckpoint,
} from "../core/contracts/graph.ts";
import type { JobRecord } from "../core/contracts/jobs.ts";
import {
	MIGRATION_BUNDLE_FORMAT_VERSION,
	canonicalJsonString,
	classifyMigrationPath,
	effectiveChatModifiedAt,
	isValidBundleRelativePath,
	isWindowsFileAccessFolder,
	parseMigrationBundleManifest,
	sanitizeFileAccessSettingsForPlatform,
	type ChatRecordWithModifiedAt,
	type MigrationAttachmentOriginRef,
	type MigrationBundleAttachmentEntry,
	type MigrationBundleManifest,
	type MigrationDiagnostic,
	type MigrationExportReport,
	type MigrationImportReport,
} from "../core/contracts/migration.ts";
import { parseFilePaths } from "../core/file-paths.ts";
import { isValidSegmentPath } from "../core/prompt-segments.ts";
import { sanitizeRenderSettings } from "../core/render-settings.ts";
import { sanitizeUserSettings, type UserSettings } from "../core/settings.ts";
import { emptySourceOrganization, parseSourceOrganization, type SourceOrganization } from "../core/source-organization.ts";
import { isBuiltinThemeId, isThemeId, sanitizeThemeFile } from "../core/themes.ts";
import { removeLeftoverTemps, renameRetryingSync, writeFileAtomicSync } from "../store/atomic-write.ts";
import {
	ProfileLockError,
	acquireProfileOwnerLock,
	assertProfileAccessAllowedReadOnly,
	resolveCanonicalProfileDir,
	type ProfileOwnerLease,
} from "../store/sqlite/profile-lock.ts";
import {
	detectAttachmentMimeType,
	resolveAttachmentFile,
	storeAttachment,
} from "./attachments.ts";

export interface ExportProfileOptions {
	sourceDir: string;
	bundleDir: string;
	sourceFilesRoot?: string;
	sourceOs?: string;
	now?: string;
	/**
	 * Internal test-only fault-injection seam: invoked after every payload file
	 * is written and immediately BEFORE the post-export TOCTOU verification and
	 * `manifest.json` publication. Never used by production callers.
	 */
	_onBeforeFinalize?: () => void;
	/**
	 * Internal test-only fault-injection seam: invoked immediately after every
	 * written bundle payload was verified against `fileChecksums` and BEFORE the
	 * final post-export source/payload verification and `manifest.json` publication.
	 * Never used by production callers.
	 */
	_onAfterBundleVerifyForTest?: (bundleWorkDir?: string) => void;
}

export interface PlanProfileImportOptions {
	bundleDir: string;
	targetDir: string;
	targetPlatform?: string;
}

export interface ImportProfileOptions extends PlanProfileImportOptions {
	dryRun: boolean;
	/**
	 * Internal test-only fault-injection seam: invoked while the exclusive
	 * `.profile.lock` owner lease is held and immediately before the first
	 * target write. Never used by production callers.
	 */
	_onLockAcquired?: (lease: { lockPath: string; dataDir: string }) => void;
}

export type LegacyMigrationGuardCode =
	| "SQLITE_PROFILE_UNSUPPORTED"
	| "PROFILE_RECOVERY_PENDING"
	| "EXPORT_TOCTOU_CONFLICT";

/**
 * Fail-closed guard raised by the legacy offline v0.8 JSON migration tooling.
 * The codes let the CLI print a stable machine-readable rejection reason.
 */
export class LegacyMigrationGuardError extends Error {
	readonly code: LegacyMigrationGuardCode;

	constructor(message: string, code: LegacyMigrationGuardCode) {
		super(message);
		this.name = "LegacyMigrationGuardError";
		this.code = code;
	}
}

const SAFE_RECORD_ID_RE = /^[A-Za-z0-9_-]+$/;
const UNQUOTED_WIN_DRIVE_RE = /(?:^|[\s([{"'])([A-Za-z]:[\\/][^\s`"'<>|*?\r\n]+)/g;
const UNQUOTED_UNC_RE = /(?:^|[\s([{"'])(\\\\[^\\/\s]+[\\/][^\\/\s]+(?:[\\/][^\s`"'<>|*?\r\n]+)+)/g;

function sha256Hex(bytes: Uint8Array | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

const SQLITE_PROFILE_MARKERS = [
	"learnharness.db",
	"learnharness.db-wal",
	"learnharness.db-shm",
	"learnharness.db-journal",
] as const;

const EXPORTABLE_SOURCE_DOMAINS = [
	"chats",
	"jobs",
	"graph",
	"prompts",
	"themes",
	"learner",
	"goals",
	"exams-sim",
	"attachments",
	"library",
] as const;

interface SourceFileSnapshot {
	fullPath: string;
	size: number;
	sha256: string;
}

function isRecoveryPendingMarkerName(name: string): boolean {
	const lower = name.toLowerCase();
	return (
		lower.startsWith(".restore-rollback-") ||
		lower === ".restore-committed" ||
		lower.includes(".migrating-")
	);
}

function isSqliteProfileMarkerName(name: string): boolean {
	const lower = name.toLowerCase();
	return SQLITE_PROFILE_MARKERS.some((marker) => lower === marker);
}

/**
 * Strictly read-only profile-lock guard for offline migration tooling.
 *
 * Unlike `assertProfileAccessAllowedReadOnly` (which deliberately tolerates the
 * current process's own active non-exclusive lease), this guard fails whenever
 * `.profile.lock` exists on disk at all. It creates and deletes ZERO files.
 */
export function assertNoProfileLockReadOnly(dir: string): void {
	assertProfileAccessAllowedReadOnly(dir);
	const { dataDir: resolved, lockPath } = resolveCanonicalProfileDir(dir);
	const lockStat = fs.lstatSync(/* turbopackIgnore: true */ lockPath, { throwIfNoEntry: false });
	if (lockStat) {
		throw new ProfileLockError(
			`Profile "${resolved}" has an active .profile.lock on disk (${lockPath}). The offline v0.8 JSON migration CLI requires a stopped LearnHarness instance; stop all profile processes and remove only the lock file offline before retrying.`,
			resolved,
			process.pid,
			"active",
			lockPath,
		);
	}
}

/**
 * Reject legacy offline v0.8 JSON export/import against directories that now
 * belong to v0.9 SQLite storage or that contain an unresolved restore/migration
 * journal. Strictly read-only: `readdirSync` + `lstatSync` only.
 */
export function assertLegacyProfileDirCompatible(dir: string, mode: "export" | "import"): void {
	const resolvedDir = path.resolve(/* turbopackIgnore: true */ dir);
	const dirStat = fs.lstatSync(/* turbopackIgnore: true */ resolvedDir, { throwIfNoEntry: false });
	if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;

	const markerNames: string[] = [];
	for (const entry of fs.readdirSync(/* turbopackIgnore: true */ resolvedDir, { withFileTypes: true })) {
		const entryStat = fs.lstatSync(
			/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ resolvedDir, entry.name),
			{ throwIfNoEntry: false },
		);
		if (entryStat) markerNames.push(entry.name);
	}

	const sqliteMarker = markerNames.find(isSqliteProfileMarkerName);
	if (sqliteMarker) {
		const action =
			mode === "import"
				? "Use V2 backup/restore instead (POST /api/backups/import or In-App Backup & Restore)."
				: "Use the V2 backup workflow instead (GET /api/backups or POST /api/backups, or In-App Backup).";
		throw new LegacyMigrationGuardError(
			`Profile directory "${resolvedDir}" contains the v0.9 SQLite marker "${sqliteMarker}". The legacy offline v0.8 JSON migration CLI does not support v0.9 SQLite profiles. ${action}`,
			"SQLITE_PROFILE_UNSUPPORTED",
		);
	}

	const recoveryMarker = markerNames.find(isRecoveryPendingMarkerName);
	if (recoveryMarker) {
		throw new LegacyMigrationGuardError(
			`Profile directory "${resolvedDir}" contains the unresolved restore/migration marker "${recoveryMarker}". An interrupted restore or migration must be recovered by LearnHarness v0.9 (or the V2 backup workflow: POST /api/backups/import / In-App Backup & Restore) before the offline v0.8 JSON CLI may ${mode} this profile.`,
			"PROFILE_RECOVERY_PENDING",
		);
	}
}

function snapshotSourceFile(fullPath: string, relPath: string, out: Map<string, SourceFileSnapshot>): void {
	const stat = fs.lstatSync(/* turbopackIgnore: true */ fullPath, { throwIfNoEntry: false });
	if (!stat || stat.isSymbolicLink() || !stat.isFile()) return;
	const bytes = fs.readFileSync(/* turbopackIgnore: true */ fullPath);
	out.set(relPath, { fullPath, size: stat.size, sha256: sha256Hex(bytes) });
}

function snapshotRelevantSourceFiles(realSourceDir: string): Map<string, SourceFileSnapshot> {
	const out = new Map<string, SourceFileSnapshot>();
	snapshotSourceFile(path.join(/* turbopackIgnore: true */ realSourceDir, "settings.json"), "settings.json", out);

	const walk = (dir: string, relPrefix: string): void => {
		const stat = fs.lstatSync(/* turbopackIgnore: true */ dir, { throwIfNoEntry: false });
		if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return;
		for (const entry of fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true })) {
			const rel = `${relPrefix}/${entry.name}`;
			const full = path.join(/* turbopackIgnore: true */ dir, entry.name);
			const entryStat = fs.lstatSync(/* turbopackIgnore: true */ full, { throwIfNoEntry: false });
			if (!entryStat || entryStat.isSymbolicLink()) continue;
			if (entryStat.isDirectory()) walk(full, rel);
			else if (entryStat.isFile()) out.set(rel, { fullPath: full, size: entryStat.size, sha256: sha256Hex(fs.readFileSync(/* turbopackIgnore: true */ full)) });
		}
	};

	for (const domain of EXPORTABLE_SOURCE_DOMAINS) {
		walk(path.join(/* turbopackIgnore: true */ realSourceDir, domain), domain);
	}
	return out;
}

function normalizedPathKey(targetPath: string): string {
	const resolved = path.resolve(/* turbopackIgnore: true */ targetPath);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isSameOrInsidePath(parent: string, candidate: string): boolean {
	const parentKey = normalizedPathKey(parent);
	const candidateKey = normalizedPathKey(candidate);
	if (parentKey === candidateKey) return true;
	const rel = path.relative(/* turbopackIgnore: true */ parentKey, candidateKey);
	return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Resolve the physical (junction/symlink-free) location of a path that may not
 * exist yet. Walks up to the nearest existing ancestor, resolves that ancestor
 * with `realpathSync.native`, and re-appends the non-existent tail segments.
 * This catches Windows junctions and macOS `/var -> /private/var` aliases
 * without needing the full target path to exist.
 */
function resolvePhysicalPath(targetPath: string): string {
	const resolved = path.resolve(/* turbopackIgnore: true */ targetPath);
	const missingSegments: string[] = [];
	let current = resolved;
	while (true) {
		const stat = fs.lstatSync(/* turbopackIgnore: true */ current, { throwIfNoEntry: false });
		if (stat) {
			let physicalAncestor: string;
			try {
				physicalAncestor = fs.realpathSync.native(/* turbopackIgnore: true */ current);
			} catch {
				throw new Error(`Bundle directory path contains an unresolvable symbolic link or junction: ${current}`);
			}
			return path.join(/* turbopackIgnore: true */ physicalAncestor, ...missingSegments);
		}
		const parent = path.dirname(/* turbopackIgnore: true */ current);
		if (parent === current) {
			return path.join(/* turbopackIgnore: true */ current, ...missingSegments);
		}
		missingSegments.unshift(path.basename(/* turbopackIgnore: true */ current));
		current = parent;
	}
}

function assertSourceSnapshotUnchanged(
	preInventory: Map<string, SourceFileSnapshot>,
	postInventory: Map<string, SourceFileSnapshot>,
): void {
	if (preInventory.size !== postInventory.size) {
		throw new LegacyMigrationGuardError(
			`Source profile changed during export (${preInventory.size} relevant files before, ${postInventory.size} after). No manifest was published.`,
			"EXPORT_TOCTOU_CONFLICT",
		);
	}
	for (const [rel, before] of preInventory) {
		const after = postInventory.get(rel);
		if (!after || after.size !== before.size || after.sha256 !== before.sha256) {
			throw new LegacyMigrationGuardError(
				`Source file "${rel}" changed or disappeared during export. No manifest was published.`,
				"EXPORT_TOCTOU_CONFLICT",
			);
		}
	}
}

function verifyReadTimeSourceSnapshots(
	readTimeSnapshots: Map<string, SourceFileSnapshot>,
	readTimeAbsentPaths: Map<string, string>,
	postInventory: Map<string, SourceFileSnapshot>,
): void {
	const postByPathKey = new Map<string, SourceFileSnapshot>();
	for (const snap of postInventory.values()) {
		postByPathKey.set(normalizedPathKey(snap.fullPath), snap);
	}
	for (const [key, absPath] of readTimeAbsentPaths) {
		if (postByPathKey.has(key) || fs.lstatSync(/* turbopackIgnore: true */ absPath, { throwIfNoEntry: false })) {
			throw new LegacyMigrationGuardError(
				`Source file "${absPath}" was absent at read time but exists after export (ABA/TOCTOU). No manifest was published.`,
				"EXPORT_TOCTOU_CONFLICT",
			);
		}
	}
	for (const [key, readSnap] of readTimeSnapshots) {
		const postSnap = postByPathKey.get(key);
		if (postSnap) {
			if (postSnap.size !== readSnap.size || postSnap.sha256 !== readSnap.sha256) {
				throw new LegacyMigrationGuardError(
					`Source file "${readSnap.fullPath}" changed between read time and post-export verification (ABA/TOCTOU). No manifest was published.`,
					"EXPORT_TOCTOU_CONFLICT",
				);
			}
			continue;
		}
		const stat = fs.lstatSync(/* turbopackIgnore: true */ readSnap.fullPath, { throwIfNoEntry: false });
		if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size !== readSnap.size) {
			throw new LegacyMigrationGuardError(
				`Referenced source file "${readSnap.fullPath}" changed or disappeared during export. No manifest was published.`,
				"EXPORT_TOCTOU_CONFLICT",
			);
		}
		if (sha256Hex(fs.readFileSync(/* turbopackIgnore: true */ readSnap.fullPath)) !== readSnap.sha256) {
			throw new LegacyMigrationGuardError(
				`Referenced source file "${readSnap.fullPath}" was modified during export. No manifest was published.`,
				"EXPORT_TOCTOU_CONFLICT",
			);
		}
	}
}

function assertBundleTargetTreeSafe(
	resolvedBundle: string,
	realSourceDir: string,
	relPaths: Iterable<string>,
): void {
	const physicalBundleDir = resolvePhysicalPath(resolvedBundle);
	if (isSameOrInsidePath(realSourceDir, physicalBundleDir)) {
		throw new Error("Bundle directory cannot be inside the source profile directory (it physically resolves into the source profile)");
	}
	const rootStat = fs.lstatSync(/* turbopackIgnore: true */ resolvedBundle, { throwIfNoEntry: false });
	if (!rootStat) return;
	if (rootStat.isSymbolicLink()) {
		throw new Error("Bundle directory cannot be a symbolic link");
	}
	if (!rootStat.isDirectory()) {
		throw new Error(`Bundle directory path is not a directory: ${resolvedBundle}`);
	}
	const physicalBundleRoot = fs.realpathSync.native(/* turbopackIgnore: true */ resolvedBundle);
	if (isSameOrInsidePath(realSourceDir, physicalBundleRoot)) {
		throw new Error("Bundle directory cannot be inside the source profile directory (it physically resolves into the source profile)");
	}
	for (const rel of [...relPaths, "manifest.json"]) {
		const segments = rel.split("/");
		let current = resolvedBundle;
		for (let i = 0; i < segments.length; i++) {
			current = path.join(/* turbopackIgnore: true */ current, segments[i]!);
			const segStat = fs.lstatSync(/* turbopackIgnore: true */ current, { throwIfNoEntry: false });
			if (!segStat) break;
			if (segStat.isSymbolicLink()) {
				throw new Error(`Bundle target path contains a symbolic link or junction: ${current}`);
			}
			let physicalSeg: string;
			try {
				physicalSeg = fs.realpathSync.native(/* turbopackIgnore: true */ current);
			} catch {
				throw new Error(`Bundle target path contains an unresolvable symbolic link or junction: ${current}`);
			}
			if (isSameOrInsidePath(realSourceDir, physicalSeg) || !isSameOrInsidePath(physicalBundleRoot, physicalSeg)) {
				throw new Error(`Bundle target path physically resolves outside the bundle directory or into the source profile: ${current}`);
			}
			if (i < segments.length - 1 && !segStat.isDirectory()) {
				throw new Error(`Bundle target ancestor is not a directory: ${current}`);
			}
		}
	}
}

function verifyBundlePayloadsMatchChecksums(
	bundleRoot: string,
	relPaths: readonly string[],
	fileChecksums: Record<string, string>,
): void {
	for (const rel of relPaths) {
		const full = path.join(/* turbopackIgnore: true */ bundleRoot, ...rel.split("/"));
		const stat = fs.lstatSync(/* turbopackIgnore: true */ full, { throwIfNoEntry: false });
		const expected = fileChecksums[rel];
		if (
			!stat ||
			stat.isSymbolicLink() ||
			!stat.isFile() ||
			!expected ||
			sha256Hex(fs.readFileSync(/* turbopackIgnore: true */ full)) !== expected
		) {
			throw new LegacyMigrationGuardError(
				`Bundle payload "${rel}" changed or disappeared before manifest publication. No manifest was published.`,
				"EXPORT_TOCTOU_CONFLICT",
			);
		}
	}
}

function writePayloadFileAtomicSync(dest: string, bytes: Buffer): void {
	const tmp = `${dest}.tmp-${randomUUID()}`;
	try {
		const fd = fs.openSync(/* turbopackIgnore: true */ tmp, "wx", 0o644);
		try {
			fs.writeFileSync(fd, bytes);
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
		renameRetryingSync(tmp, dest, false);
	} catch (err) {
		try {
			fs.unlinkSync(/* turbopackIgnore: true */ tmp);
		} catch {
			/* ignore */
		}
		throw err;
	}
}

function renameWithWindowsRetrySync(tmp: string, dest: string, beforeAttempt?: () => void): void {
	const deadline = Date.now() + 250;
	for (let delay = 5; ; delay = Math.min(delay * 2, 40)) {
		beforeAttempt?.();
		try {
			fs.renameSync(/* turbopackIgnore: true */ tmp, dest);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			const isTransientWinSharing =
				process.platform === "win32" && (code === "EPERM" || code === "EACCES" || code === "EBUSY");
			if (!isTransientWinSharing || Date.now() >= deadline) {
				throw error;
			}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
		}
	}
}

interface BundleExportLockLease {
	lockPath: string;
	release(): void;
}

function createBundleExportLockFile(lockPath: string, resolvedBundle: string): BundleExportLockLease {
	let fd: number;
	try {
		fd = fs.openSync(/* turbopackIgnore: true */ lockPath, "wx", 0o600);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "EEXIST") {
			throw new LegacyMigrationGuardError(
				`Bundle directory "${resolvedBundle}" is locked by another export in progress (${lockPath}). Wait for the other export to finish (or remove the stale lock file if no export is running) and retry.`,
				"EXPORT_TOCTOU_CONFLICT",
			);
		}
		throw err;
	}
	try {
		fs.writeFileSync(fd, `${JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })}\n`, "utf8");
		fs.fsyncSync(fd);
	} catch (err) {
		try {
			fs.closeSync(fd);
		} catch {
			/* ignore */
		}
		try {
			fs.unlinkSync(/* turbopackIgnore: true */ lockPath);
		} catch {
			/* ignore */
		}
		throw err;
	}
	let released = false;
	return {
		lockPath,
		release() {
			if (released) return;
			released = true;
			try {
				fs.closeSync(fd);
			} catch {
				/* ignore */
			}
			try {
				fs.unlinkSync(/* turbopackIgnore: true */ lockPath);
			} catch {
				/* ignore */
			}
		},
	};
}

function acquireBundleExportLock(
	resolvedBundle: string,
	realSourceDir: string,
	bundleExistedBefore: boolean,
): { lease: BundleExportLockLease; bundleParentReal: string } {
	let bundleParentReal: string;
	let bundleBase: string;
	if (bundleExistedBefore) {
		// Canonicalize the existing bundle path itself via realpathSync.native so
		// Windows NTFS 8.3 short names, long names, and parent aliases all map to
		// the exact same canonical parent + basename lock file.
		const canonicalBundle = fs.realpathSync.native(/* turbopackIgnore: true */ resolvedBundle);
		if (isSameOrInsidePath(realSourceDir, canonicalBundle)) {
			throw new Error("Bundle directory resolves inside the source profile directory");
		}
		bundleParentReal = path.dirname(/* turbopackIgnore: true */ canonicalBundle);
		bundleBase = path.basename(/* turbopackIgnore: true */ canonicalBundle);
	} else {
		const bundleParent = path.dirname(/* turbopackIgnore: true */ resolvedBundle);
		fs.mkdirSync(/* turbopackIgnore: true */ bundleParent, { recursive: true });
		bundleParentReal = fs.realpathSync.native(/* turbopackIgnore: true */ bundleParent);
		bundleBase = path.basename(/* turbopackIgnore: true */ resolvedBundle);
		const physicalBundleCandidate = path.join(/* turbopackIgnore: true */ bundleParentReal, bundleBase);
		if (isSameOrInsidePath(realSourceDir, physicalBundleCandidate)) {
			throw new Error("Bundle directory resolves inside the source profile directory");
		}
		if (isSameOrInsidePath(realSourceDir, bundleParentReal)) {
			throw new Error("Bundle directory parent resolves inside the source profile directory");
		}
	}
	const siblingLockPath =
		bundleBase && !isSameOrInsidePath(realSourceDir, bundleParentReal)
			? path.join(/* turbopackIgnore: true */ bundleParentReal, `.${bundleBase}.lh-export.lock`)
			: null;

	if (siblingLockPath) {
		try {
			const lease = createBundleExportLockFile(siblingLockPath, resolvedBundle);
			// Also fail closed if an in-directory fallback lock already exists inside an existing bundle dir.
			if (bundleExistedBefore) {
				const inDirLockPath = path.join(/* turbopackIgnore: true */ fs.realpathSync.native(/* turbopackIgnore: true */ resolvedBundle), ".lh-export.lock");
				if (fs.lstatSync(/* turbopackIgnore: true */ inDirLockPath, { throwIfNoEntry: false })) {
					lease.release();
					throw new LegacyMigrationGuardError(
						`Bundle directory "${resolvedBundle}" is locked by another export in progress (${inDirLockPath}).`,
						"EXPORT_TOCTOU_CONFLICT",
					);
				}
			}
			return { lease, bundleParentReal };
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			const canFallbackInDir = bundleExistedBefore && (code === "EACCES" || code === "EROFS" || code === "EPERM");
			if (!canFallbackInDir) throw err;
		}
	}

	const physicalBundleRoot = fs.realpathSync.native(/* turbopackIgnore: true */ resolvedBundle);
	if (isSameOrInsidePath(realSourceDir, physicalBundleRoot)) {
		throw new Error("Bundle directory resolves inside the source profile directory");
	}
	const inDirLockPath = path.join(/* turbopackIgnore: true */ physicalBundleRoot, ".lh-export.lock");
	const lease = createBundleExportLockFile(inDirLockPath, resolvedBundle);
	if (siblingLockPath && fs.lstatSync(/* turbopackIgnore: true */ siblingLockPath, { throwIfNoEntry: false })) {
		lease.release();
		throw new LegacyMigrationGuardError(
			`Bundle directory "${resolvedBundle}" is locked by another export in progress (${siblingLockPath}).`,
			"EXPORT_TOCTOU_CONFLICT",
		);
	}
	return {
		lease,
		bundleParentReal,
	};
}

function isPathConfirmedAbsentSync(targetPath: string): boolean {
	try {
		return fs.lstatSync(/* turbopackIgnore: true */ targetPath, { throwIfNoEntry: false }) === undefined;
	} catch {
		return false;
	}
}

function invalidateManifestSync(manifestPath: string): boolean {
	const deadline = Date.now() + 250;
	for (let delay = 5; ; delay = Math.min(delay * 2, 40)) {
		try {
			fs.unlinkSync(/* turbopackIgnore: true */ manifestPath);
			return true;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "ENOENT") return true;
			const isTransientWinSharing =
				process.platform === "win32" && (code === "EPERM" || code === "EACCES" || code === "EBUSY");
			if (!isTransientWinSharing || Date.now() >= deadline) {
				break;
			}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
		}
	}
	// Fallback if unlink failed: rename manifest.json away from the canonical path.
	try {
		fs.renameSync(/* turbopackIgnore: true */ manifestPath, `${manifestPath}.aborted-${randomUUID()}`);
		return true;
	} catch {
		return isPathConfirmedAbsentSync(manifestPath);
	}
}

function rollbackExistingExportBundle(
	resolvedBundle: string,
	writtenPayloadRels: readonly string[],
	backedUpPayloads: ReadonlyMap<string, string>,
	newlyCreatedPayloads: ReadonlySet<string>,
	createdDirs: ReadonlySet<string>,
	publishedManifest: boolean,
	prevManifestBackupPath: string | null,
): { allRestored: boolean; failedRels: string[]; manifestInvalidated: boolean } {
	const manifestPath = path.join(/* turbopackIgnore: true */ resolvedBundle, "manifest.json");
	let manifestInvalidated = true;
	// If no prior manifest existed, remove the newly published manifest FIRST before
	// deleting newly created payloads so readers never see a manifest referencing missing files.
	if (publishedManifest && !prevManifestBackupPath) {
		manifestInvalidated = invalidateManifestSync(manifestPath);
	}

	const failedRels: string[] = [];
	for (const rel of writtenPayloadRels) {
		const full = path.join(/* turbopackIgnore: true */ resolvedBundle, ...rel.split("/"));
		const backupPath = backedUpPayloads.get(rel);
		if (backupPath) {
			try {
				fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(/* turbopackIgnore: true */ full), { recursive: true });
				writePayloadFileAtomicSync(full, fs.readFileSync(/* turbopackIgnore: true */ backupPath));
			} catch {
				failedRels.push(rel);
			}
		} else if (newlyCreatedPayloads.has(rel)) {
			try {
				fs.unlinkSync(/* turbopackIgnore: true */ full);
			} catch {
				/* best-effort cleanup of newly created payload */
			}
		}
	}

	// Restore a prior manifest ONLY AFTER all backed-up payloads are restored; if any
	// payload restore failed, invalidate the manifest rather than leaving a mismatched one.
	if (prevManifestBackupPath) {
		if (failedRels.length === 0) {
			if (publishedManifest) {
				try {
					writePayloadFileAtomicSync(manifestPath, fs.readFileSync(/* turbopackIgnore: true */ prevManifestBackupPath));
				} catch {
					failedRels.push("manifest.json");
					manifestInvalidated = invalidateManifestSync(manifestPath);
				}
			}
		} else {
			manifestInvalidated = invalidateManifestSync(manifestPath);
		}
	}

	// Prune ONLY directories that this export actually created (never pre-existing empty dirs).
	const sortedDirs = [...createdDirs].sort((a, b) => b.length - a.length);
	for (const dir of sortedDirs) {
		try {
			fs.rmdirSync(/* turbopackIgnore: true */ dir);
		} catch {
			/* directory not empty or already removed */
		}
	}
	return {
		allRestored: failedRels.length === 0,
		failedRels,
		manifestInvalidated,
	};
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
	return typeof value === "string";
}

function isSecretName(name: string): boolean {
	const lower = name.toLowerCase();
	if (lower === "auth.json") return true;
	if (lower === "user-auth.json" || lower.startsWith("user-auth.json.")) return true;
	if (lower.endsWith("-credentials.json") || /-credentials\.json\./.test(lower)) return true;
	if (lower === ".env" || lower.startsWith(".env.")) return true;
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

function isSecretRelativePath(relPath: string): boolean {
	const parts = relPath.split("/");
	if (parts[0] === "debug") return true;
	if (isPluginCredentialRelativePath(parts)) return true;
	return parts.some((part) => isSecretName(part));
}

function setOwnProp<T>(obj: Record<string, T>, key: string, value: T): void {
	Object.defineProperty(obj, key, {
		value,
		enumerable: true,
		configurable: true,
		writable: true,
	});
}

function parseTimestampOrNegInf(value: unknown): number {
	if (typeof value !== "string" || value.length === 0) return -Infinity;
	const ms = Date.parse(value);
	return Number.isNaN(ms) ? -Infinity : ms;
}

function pushUniqueError(errors: string[], msg: string): void {
	if (!errors.includes(msg)) {
		errors.push(msg);
	}
}

function isSafeSubpath(rootReal: string, candidate: string): boolean {
	if (rootReal.includes("\0") || candidate.includes("\0")) {
		return false;
	}
	const resolved = path.resolve(/* turbopackIgnore: true */ candidate);
	const rel = path.relative(/* turbopackIgnore: true */ rootReal, resolved);
	if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
		return false;
	}
	const parts = rel === "" ? [] : rel.split(path.sep);
	let current = rootReal;
	const rootStat = fs.lstatSync(/* turbopackIgnore: true */ rootReal, { throwIfNoEntry: false });
	if (!rootStat || rootStat.isSymbolicLink()) return false;
	for (let i = 0; i < parts.length; i++) {
		current = path.join(/* turbopackIgnore: true */ current, parts[i]!);
		const stat = fs.lstatSync(/* turbopackIgnore: true */ current, { throwIfNoEntry: false });
		if (!stat) return true; // non-existent tail is safe from symlink traversal
		if (stat.isSymbolicLink()) return false;
		if (i < parts.length - 1 && !stat.isDirectory()) return false;
	}
	try {
		const real = fs.realpathSync(/* turbopackIgnore: true */ resolved);
		const realRel = path.relative(/* turbopackIgnore: true */ rootReal, real);
		return realRel === "" || (!realRel.startsWith("..") && realRel !== ".." && !path.isAbsolute(realRel));
	} catch {
		return true;
	}
}

function validateTargetSubpath(
	realTargetDir: string,
	relSegments: readonly string[],
	expectedLeafType: "dir" | "file",
	errors: string[],
): boolean {
	const label = relSegments.join("/");
	let current = realTargetDir;
	for (let i = 0; i < relSegments.length; i++) {
		const seg = relSegments[i]!;
		if (!seg || seg === "." || seg === ".." || seg.includes("/") || seg.includes("\\") || seg.includes("\0")) {
			pushUniqueError(errors, `Unsafe target relative path: ${label}`);
			return false;
		}
		current = path.join(/* turbopackIgnore: true */ current, seg);
		const stat = fs.lstatSync(/* turbopackIgnore: true */ current, { throwIfNoEntry: false });
		const partialLabel = relSegments.slice(0, i + 1).join("/");
		if (!stat) {
			if (!isSafeSubpath(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, ...relSegments))) {
				pushUniqueError(errors, `Target path escapes target directory: ${label}`);
				return false;
			}
			return true;
		}
		if (stat.isSymbolicLink()) {
			pushUniqueError(errors, `Target path cannot be a symbolic link: ${partialLabel}`);
			return false;
		}
		const expectedHere = i < relSegments.length - 1 ? "dir" : expectedLeafType;
		if (expectedHere === "dir" && !stat.isDirectory()) {
			pushUniqueError(errors, `Target directory path is not a directory: ${partialLabel}`);
			return false;
		}
		if (expectedHere === "file" && !stat.isFile()) {
			pushUniqueError(errors, `Target file path is not a regular file: ${partialLabel}`);
			return false;
		}
	}
	if (!isSafeSubpath(realTargetDir, current)) {
		pushUniqueError(errors, `Target path resolves outside target directory: ${label}`);
		return false;
	}
	return true;
}

function readFileNoSymlink(rootReal: string, filePath: string): { ok: true; bytes: Buffer; stat: fs.Stats } | { ok: false; reason: "missing" | "symlink" | "not_file" } {
	if (!isSafeSubpath(rootReal, filePath)) {
		return { ok: false, reason: "symlink" };
	}
	const stat = fs.lstatSync(/* turbopackIgnore: true */ filePath, { throwIfNoEntry: false });
	if (!stat) return { ok: false, reason: "missing" };
	if (stat.isSymbolicLink()) return { ok: false, reason: "symlink" };
	if (!stat.isFile()) return { ok: false, reason: "not_file" };
	return { ok: true, bytes: fs.readFileSync(/* turbopackIgnore: true */ filePath), stat };
}

function listDirSafe(rootReal: string, dirPath: string): fs.Dirent[] {
	if (!isSafeSubpath(rootReal, dirPath)) return [];
	const stat = fs.lstatSync(/* turbopackIgnore: true */ dirPath, { throwIfNoEntry: false });
	if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return [];
	return fs.readdirSync(/* turbopackIgnore: true */ dirPath, { withFileTypes: true });
}

function parseJsonlLines(text: string): { lines: unknown[]; corruptCount: number } {
	const lines: unknown[] = [];
	let corruptCount = 0;
	for (const rawLine of text.split(/\r?\n/)) {
		const trimmed = rawLine.trim();
		if (!trimmed) continue;
		try {
			lines.push(JSON.parse(trimmed));
		} catch {
			corruptCount++;
		}
	}
	return { lines, corruptCount };
}

const isProvenancePoint = (v: unknown): v is ProvenancePoint =>
	isPlainRecord(v) && isString(v.chatId) && isString(v.messageId);

const isGraphNode = (v: unknown): v is GraphNode =>
	isPlainRecord(v) &&
	isString(v.id) &&
	isString(v.name) &&
	isString(v.statement) &&
	Array.isArray(v.aliases) &&
	v.aliases.every(isString) &&
	isString(v.createdAt) &&
	Array.isArray(v.provenance) &&
	v.provenance.every(isProvenancePoint);

const isGraphChain = (v: unknown): v is GraphChain =>
	isPlainRecord(v) &&
	isString(v.id) &&
	Array.isArray(v.premises) &&
	v.premises.length > 0 &&
	v.premises.every(isString) &&
	isString(v.conclusion) &&
	Array.isArray(v.provenance) &&
	v.provenance.every(isProvenancePoint) &&
	isString(v.createdAt);

const isCheckpoint = (v: unknown): v is SessionCheckpoint =>
	isPlainRecord(v) && isString(v.chatId) && isString(v.foldedAt);

const isCoverageEntry = (v: unknown): v is CoverageEntry =>
	isPlainRecord(v) &&
	isString(v.chatId) &&
	isString(v.fp) &&
	typeof v.tokens === "number" &&
	Number.isFinite(v.tokens) &&
	isString(v.foldedAt);

const isNotesSource = (v: unknown): v is NotesSource =>
	isPlainRecord(v) && isString(v.id) && isString(v.filePath) && isString(v.importedAt);

const isPosition = (v: unknown): v is Position =>
	isPlainRecord(v) && typeof v.x === "number" && Number.isFinite(v.x) && typeof v.y === "number" && Number.isFinite(v.y);

function chainKey(premises: readonly string[], conclusion: string): string {
	return `${[...premises].sort().join("+")}>${conclusion}`;
}

function samePoint(a: ProvenancePoint, b: ProvenancePoint): boolean {
	return a.chatId === b.chatId && a.messageId === b.messageId;
}

function extractTextPaths(text: string): string[] {
	const found: string[] = [];
	const seen = new Set<string>();
	const add = (p: string): void => {
		const cleaned = p.trim();
		if (cleaned.length > 0 && !seen.has(cleaned)) {
			seen.add(cleaned);
			found.push(cleaned);
		}
	};
	for (const part of parseFilePaths(text)) {
		if (part.kind === "path") add(part.path);
	}
	const stripTrailingPunct = (raw: string): string => raw.replace(/[.,;:!?)]+$/, "");
	for (const re of [UNQUOTED_WIN_DRIVE_RE, UNQUOTED_UNC_RE]) {
		re.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = re.exec(text)) !== null) {
			const candidate = stripTrailingPunct(match[1] ?? "");
			if (candidate) add(candidate);
		}
	}
	return found;
}

interface ScannedReferences {
	attachmentIds: Map<string, MigrationAttachmentOriginRef[]>;
	filePaths: Array<{ path: string; origin: MigrationAttachmentOriginRef }>;
}

function addAttachmentOrigin(
	map: Map<string, MigrationAttachmentOriginRef[]>,
	id: string,
	origin: MigrationAttachmentOriginRef,
): void {
	const existing = map.get(id);
	if (existing) existing.push(origin);
	else map.set(id, [origin]);
}

function walkObjectForAttachmentRefs(
	value: unknown,
	sourceType: "chat" | "job" | "goal" | "exam_sim",
	sourceId: string,
	location: string,
	out: Map<string, MigrationAttachmentOriginRef[]>,
	visited = new Set<unknown>(),
): void {
	if (value === null || value === undefined) return;
	if (typeof value === "string") {
		ATTACHMENT_URL_RE.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = ATTACHMENT_URL_RE.exec(value)) !== null) {
			if (match[1]) {
				addAttachmentOrigin(out, match[1], { sourceType, sourceId, location, originalPath: match[0] });
			}
		}
		return;
	}
	if (typeof value !== "object") return;
	if (visited.has(value)) return;
	visited.add(value);
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			walkObjectForAttachmentRefs(value[i], sourceType, sourceId, `${location}[${i}]`, out, visited);
		}
		return;
	}
	const record = value as Record<string, unknown>;
	if (isAttachmentSha256(record.id) && typeof record.url === "string" && record.url === `/api/attachments/${record.id}`) {
		addAttachmentOrigin(out, record.id, {
			sourceType,
			sourceId,
			location,
			originalPath: typeof record.filename === "string" ? record.filename : record.url,
		});
	}
	for (const [k, v] of Object.entries(record)) {
		walkObjectForAttachmentRefs(v, sourceType, sourceId, `${location}.${k}`, out, visited);
	}
}

function scanChatReferences(
	chat: ChatRecord,
	refs: ScannedReferences,
	diagnostics: MigrationDiagnostic[],
): void {
	const chatId = chat.id;
	if (isPlainRecord(chat.imageSnapshots)) {
		for (const [snapshotId, snap] of Object.entries(chat.imageSnapshots)) {
			if (!isAttachmentSha256(snapshotId)) {
				diagnostics.push({
					code: "corrupt_record",
					severity: "warning",
					location: `chats/${chatId}.json:imageSnapshots.${snapshotId}`,
					chatId,
					message: `Invalid imageSnapshot id '${snapshotId}' in chat ${chatId}.`,
				});
				continue;
			}
			if (isPlainRecord(snap) && typeof snap.data === "string") {
				try {
					const buf = Buffer.from(snap.data, "base64");
					const digest = sha256Hex(buf);
					if (digest !== snapshotId) {
						diagnostics.push({
							code: "corrupt_record",
							severity: "warning",
							location: `chats/${chatId}.json:imageSnapshots.${snapshotId}`,
							chatId,
							attachmentId: snapshotId,
							message: `Image snapshot ${snapshotId} SHA-256 mismatch in chat ${chatId}.`,
						});
					}
				} catch {
					diagnostics.push({
						code: "corrupt_record",
						severity: "warning",
						location: `chats/${chatId}.json:imageSnapshots.${snapshotId}`,
						chatId,
						attachmentId: snapshotId,
						message: `Unreadable base64 image snapshot ${snapshotId} in chat ${chatId}.`,
					});
				}
			}
			addAttachmentOrigin(refs.attachmentIds, snapshotId, {
				sourceType: "chat",
				sourceId: chatId,
				location: `chats/${chatId}.json:imageSnapshots.${snapshotId}`,
			});
		}
	}

	const addFileRef = (rawPath: unknown, location: string): void => {
		if (typeof rawPath !== "string" || rawPath.trim().length === 0) return;
		refs.filePaths.push({
			path: rawPath.trim(),
			origin: { sourceType: "chat", sourceId: chatId, location, originalPath: rawPath.trim() },
		});
	};

	if (Array.isArray(chat.messages)) {
		for (let i = 0; i < chat.messages.length; i++) {
			const msg = chat.messages[i] as unknown;
			if (!isPlainRecord(msg)) continue;
			const baseLoc = `chats/${chatId}.json:messages[${i}]`;
			walkObjectForAttachmentRefs(msg, "chat", chatId, baseLoc, refs.attachmentIds);

			if (msg.role === "user") {
				if (typeof msg.content === "string") {
					for (const p of extractTextPaths(msg.content)) addFileRef(p, `${baseLoc}.content`);
				} else if (Array.isArray(msg.content)) {
					for (let j = 0; j < msg.content.length; j++) {
						const part = msg.content[j];
						if (isPlainRecord(part) && part.type === "text" && typeof part.text === "string") {
							for (const p of extractTextPaths(part.text)) addFileRef(p, `${baseLoc}.content[${j}]`);
						}
					}
				}
			} else if (msg.role === "assistant" && Array.isArray(msg.content)) {
				for (let j = 0; j < msg.content.length; j++) {
					const part = msg.content[j];
					if (!isPlainRecord(part) || part.type !== "toolCall") continue;
					const args = isPlainRecord(part.arguments) ? part.arguments : null;
					if (!args) continue;
					const name = typeof part.name === "string" ? part.name : "";
					if (name === "show_image" || name === "pdf" || name === "read" || name === "ls" || name === "find" || name === "grep") {
						addFileRef(args.path, `${baseLoc}.toolCall(${name}).path`);
					} else if (name === "visual") {
						addFileRef(args.image, `${baseLoc}.toolCall(visual).image`);
					}
				}
			} else if (msg.role === "toolResult") {
				const details = isPlainRecord(msg.details) ? msg.details : null;
				const toolName = typeof msg.toolName === "string" ? msg.toolName : "";
				if (details) {
					if (toolName === "show_image" || toolName === "pdf") {
						addFileRef(details.path, `${baseLoc}.details.path`);
					}
					if (isAttachmentSha256(details.snapshotId)) {
						addAttachmentOrigin(refs.attachmentIds, details.snapshotId, {
							sourceType: "chat",
							sourceId: chatId,
							location: `${baseLoc}.details.snapshotId`,
							originalPath: typeof details.path === "string" ? details.path : undefined,
						});
					}
					if (isPlainRecord(details.image)) {
						addFileRef(details.image.path, `${baseLoc}.details.image.path`);
						if (isAttachmentSha256(details.image.snapshotId)) {
							addAttachmentOrigin(refs.attachmentIds, details.image.snapshotId, {
								sourceType: "chat",
								sourceId: chatId,
								location: `${baseLoc}.details.image.snapshotId`,
								originalPath: typeof details.image.path === "string" ? details.image.path : undefined,
							});
						}
					}
					for (const field of ["text", "other", "thinking", "note", "readingThinking"]) {
						if (typeof details[field] === "string") {
							for (const p of extractTextPaths(details[field] as string)) {
								addFileRef(p, `${baseLoc}.details.${field}`);
							}
						}
					}
				}
			} else if (msg.role === "custom") {
				const details = isPlainRecord(msg.details) ? msg.details : null;
				if (details) {
					if (msg.customType === "subagent-steer" && isPlainRecord(details.result)) {
						addFileRef(details.result.path, `${baseLoc}.details.result.path`);
						if (isPlainRecord(details.result.image)) {
							addFileRef(details.result.image.path, `${baseLoc}.details.result.image.path`);
							if (isAttachmentSha256(details.result.image.snapshotId)) {
								addAttachmentOrigin(refs.attachmentIds, details.result.image.snapshotId, {
									sourceType: "chat",
									sourceId: chatId,
									location: `${baseLoc}.details.result.image.snapshotId`,
								});
							}
						}
					} else if (msg.customType === "practice-thinking" && typeof details.text === "string") {
						for (const p of extractTextPaths(details.text)) {
							addFileRef(p, `${baseLoc}.details.text`);
						}
					} else if (msg.customType === "plugin-problem-submission") {
						if (typeof details.submission === "string") {
							for (const p of extractTextPaths(details.submission)) {
								addFileRef(p, `${baseLoc}.details.submission`);
							}
						}
						if (isPlainRecord(details.thinking) && typeof details.thinking.text === "string") {
							for (const p of extractTextPaths(details.thinking.text)) {
								addFileRef(p, `${baseLoc}.details.thinking.text`);
							}
						}
					}
				}
			}
		}
	}
}

function scanGoalReferences(goal: Record<string, unknown>, goalId: string, refs: ScannedReferences): void {
	const loc = `goals/${goalId}.json`;
	walkObjectForAttachmentRefs(goal, "goal", goalId, loc, refs.attachmentIds);
	if (Array.isArray(goal.materials)) {
		for (let i = 0; i < goal.materials.length; i++) {
			const mat = goal.materials[i];
			if (!isPlainRecord(mat)) continue;
			if (isAttachmentSha256(mat.attachmentId)) {
				addAttachmentOrigin(refs.attachmentIds, mat.attachmentId, {
					sourceType: "goal",
					sourceId: goalId,
					location: `${loc}:materials[${i}].attachmentId`,
					originalPath: typeof mat.filename === "string" ? mat.filename : undefined,
				});
			}
		}
	}
}

function scanExamSimReferences(sim: Record<string, unknown>, simId: string, refs: ScannedReferences): void {
	const loc = `exams-sim/${simId}.json`;
	walkObjectForAttachmentRefs(sim, "exam_sim", simId, loc, refs.attachmentIds);
	if (Array.isArray(sim.sourceAttachmentIds)) {
		for (let i = 0; i < sim.sourceAttachmentIds.length; i++) {
			const attId = sim.sourceAttachmentIds[i];
			if (isAttachmentSha256(attId)) {
				addAttachmentOrigin(refs.attachmentIds, attId, {
					sourceType: "exam_sim",
					sourceId: simId,
					location: `${loc}:sourceAttachmentIds[${i}]`,
				});
			}
		}
	}
	if (isPlainRecord(sim.goodNotesUpload) && isAttachmentSha256(sim.goodNotesUpload.attachmentId)) {
		addAttachmentOrigin(refs.attachmentIds, sim.goodNotesUpload.attachmentId, {
			sourceType: "exam_sim",
			sourceId: simId,
			location: `${loc}:goodNotesUpload.attachmentId`,
			originalPath: typeof sim.goodNotesUpload.filename === "string" ? sim.goodNotesUpload.filename : undefined,
		});
	}
	if (isPlainRecord(sim.answers)) {
		for (const [taskId, ans] of Object.entries(sim.answers)) {
			if (!isPlainRecord(ans) || !Array.isArray(ans.attachmentIds)) continue;
			for (let i = 0; i < ans.attachmentIds.length; i++) {
				const attId = ans.attachmentIds[i];
				if (isAttachmentSha256(attId)) {
					addAttachmentOrigin(refs.attachmentIds, attId, {
						sourceType: "exam_sim",
						sourceId: simId,
						location: `${loc}:answers.${taskId}.attachmentIds[${i}]`,
					});
				}
			}
		}
	}
}

function mergeMigrationJsonArrayById(
	existing: unknown[],
	incoming: unknown[],
	unionArrayFields: readonly string[] = [],
): { merged: Record<string, unknown>[]; addedOrUpdated: number; changed: boolean } {
	const byId = new Map<string, Record<string, unknown>>();
	for (const item of existing) {
		if (isPlainRecord(item) && typeof item.id === "string") {
			byId.set(item.id, item);
		}
	}
	let addedOrUpdated = 0;
	for (const item of incoming) {
		if (!isPlainRecord(item) || typeof item.id !== "string") continue;
		const prev = byId.get(item.id);
		if (!prev) {
			byId.set(item.id, item);
			addedOrUpdated++;
			continue;
		}
		const incomingNewer = parseTimestampOrNegInf(item.updatedAt) > parseTimestampOrNegInf(prev.updatedAt);
		const next: Record<string, unknown> = incomingNewer ? { ...prev, ...item } : { ...item, ...prev };
		for (const field of unionArrayFields) {
			const a = Array.isArray(prev[field]) ? (prev[field] as unknown[]) : [];
			const b = Array.isArray(item[field]) ? (item[field] as unknown[]) : [];
			const union: unknown[] = [];
			const seen = new Set<string>();
			for (const v of [...a, ...b]) {
				const k = typeof v === "string" ? v : canonicalJsonString(v);
				if (!seen.has(k)) {
					seen.add(k);
					union.push(v);
				}
			}
			next[field] = union;
		}
		if (canonicalJsonString(next) !== canonicalJsonString(prev)) {
			byId.set(item.id, next);
			addedOrUpdated++;
		}
	}
	const merged = [...byId.values()];
	const changed = addedOrUpdated > 0 || (existing.length === 0 && merged.length > 0);
	return { merged, addedOrUpdated, changed };
}

const MIGRATION_EXAM_STATUS_RANK: Record<string, number> = {
	draft: 0,
	in_progress: 1,
	submitted: 2,
	graded: 3,
};

function scanJobReferences(job: JobRecord, refs: ScannedReferences): void {
	const loc = `jobs/${job.id}.json`;
	walkObjectForAttachmentRefs(job, "job", job.id, loc, refs.attachmentIds);
	if (isPlainRecord(job.input)) {
		if (typeof job.input.path === "string") {
			refs.filePaths.push({
				path: job.input.path,
				origin: { sourceType: "job", sourceId: job.id, location: `${loc}:input.path`, originalPath: job.input.path },
			});
		}
		if (typeof job.input.image === "string") {
			refs.filePaths.push({
				path: job.input.image,
				origin: { sourceType: "job", sourceId: job.id, location: `${loc}:input.image`, originalPath: job.input.image },
			});
		}
	}
	if (isPlainRecord(job.result)) {
		if (typeof job.result.path === "string") {
			refs.filePaths.push({
				path: job.result.path,
				origin: { sourceType: "job", sourceId: job.id, location: `${loc}:result.path`, originalPath: job.result.path },
			});
		}
		if (isPlainRecord(job.result.image)) {
			if (typeof job.result.image.path === "string") {
				refs.filePaths.push({
					path: job.result.image.path,
					origin: { sourceType: "job", sourceId: job.id, location: `${loc}:result.image.path`, originalPath: job.result.image.path },
				});
			}
			if (isAttachmentSha256(job.result.image.snapshotId)) {
				addAttachmentOrigin(refs.attachmentIds, job.result.image.snapshotId, {
					sourceType: "job",
					sourceId: job.id,
					location: `${loc}:result.image.snapshotId`,
				});
			}
		}
	}
}

function resolveLocalReferencedFile(
	rawPath: string,
	roots: Array<{ dirReal: string }>,
): { resolvedPath: string; rootReal: string } | null {
	if (rawPath.includes("\0")) return null;
	const kind = classifyMigrationPath(rawPath);
	if (kind === "relative") {
		const normalized = rawPath.replace(/\\/g, "/");
		const segments = normalized.split("/").filter((s) => s.length > 0);
		if (segments.some((s) => s === "." || s === "..")) return null;
		for (const root of roots) {
			const candidate = path.join(/* turbopackIgnore: true */ root.dirReal, ...segments);
			if (!isSafeSubpath(root.dirReal, candidate)) continue;
			const stat = fs.lstatSync(/* turbopackIgnore: true */ candidate, { throwIfNoEntry: false });
			if (stat && !stat.isSymbolicLink() && stat.isFile()) {
				return { resolvedPath: candidate, rootReal: root.dirReal };
			}
		}
		return null;
	}
	if (kind === "posix") {
		for (const root of roots) {
			if (!isSafeSubpath(root.dirReal, rawPath)) continue;
			const stat = fs.lstatSync(/* turbopackIgnore: true */ rawPath, { throwIfNoEntry: false });
			if (stat && !stat.isSymbolicLink() && stat.isFile()) {
				return { resolvedPath: rawPath, rootReal: root.dirReal };
			}
		}
		return null;
	}
	if (kind === "windows_drive" || kind === "unc") {
		let tail = rawPath.trim();
		if (kind === "windows_drive") {
			tail = tail.replace(/^[A-Za-z]:[\\/]+/, "");
		} else {
			tail = tail.replace(/^\\\\[^\\/]+[\\/]+[^\\/]+[\\/]?/, "");
		}
		const segments = tail.split(/[\\/]+/).filter((s) => s.length > 0);
		if (segments.length === 0 || segments.some((s) => s === "." || s === "..")) return null;
		for (const root of roots) {
			for (let start = 0; start < segments.length; start++) {
				const candidate = path.join(/* turbopackIgnore: true */ root.dirReal, ...segments.slice(start));
				if (!isSafeSubpath(root.dirReal, candidate)) continue;
				const stat = fs.lstatSync(/* turbopackIgnore: true */ candidate, { throwIfNoEntry: false });
				if (stat && !stat.isSymbolicLink() && stat.isFile()) {
					return { resolvedPath: candidate, rootReal: root.dirReal };
				}
			}
		}
		return null;
	}
	return null;
}

function collectAllFilesRelative(rootReal: string, currentDir: string, relPrefix: string, out: string[]): void {
	for (const entry of listDirSafe(rootReal, currentDir)) {
		const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
		const full = path.join(/* turbopackIgnore: true */ currentDir, entry.name);
		if (entry.isSymbolicLink()) continue;
		if (entry.isDirectory()) {
			collectAllFilesRelative(rootReal, full, rel, out);
		} else if (entry.isFile()) {
			out.push(rel);
		}
	}
}

/**
 * Strictly read-only exporter: reads `sourceDir`, bundles chats, graph,
 * settings, prompts, themes, jobs, and ONLY reachable verified attachments.
 * Never mutates `sourceDir` (and never imports `src/store/graph.ts`).
 */
export function exportProfile(options: ExportProfileOptions): MigrationExportReport {
	const { sourceDir, bundleDir, sourceFilesRoot, sourceOs = process.platform, now = new Date().toISOString() } = options;
	const resolvedSource = path.resolve(/* turbopackIgnore: true */ sourceDir);
	const resolvedBundle = path.resolve(/* turbopackIgnore: true */ bundleDir);

	const sourceStat = fs.lstatSync(/* turbopackIgnore: true */ resolvedSource, { throwIfNoEntry: false });
	if (!sourceStat || sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) {
		throw new Error(`Source profile directory is invalid or missing: ${sourceDir}`);
	}
	const realSourceDir = fs.realpathSync.native(/* turbopackIgnore: true */ resolvedSource);

	const bundleRelToSource = path.relative(/* turbopackIgnore: true */ realSourceDir, resolvedBundle);
	if (bundleRelToSource === "" || (!bundleRelToSource.startsWith("..") && !path.isAbsolute(bundleRelToSource))) {
		throw new Error("Bundle directory cannot be inside the source profile directory");
	}
	// Physical boundary: a lexical check alone is bypassed by Windows junctions or
	// symlinked ancestors that point back into the source profile.
	const physicalBundleDir = resolvePhysicalPath(resolvedBundle);
	if (isSameOrInsidePath(realSourceDir, physicalBundleDir)) {
		throw new Error("Bundle directory cannot be inside the source profile directory (it physically resolves into the source profile)");
	}
	const bundleStat = fs.lstatSync(/* turbopackIgnore: true */ resolvedBundle, { throwIfNoEntry: false });
	if (bundleStat?.isSymbolicLink()) {
		throw new Error("Bundle directory cannot be a symbolic link");
	}

	// Pre-export fail-closed checks (strictly read-only on sourceDir, :ro-safe):
	// never produce a stale v0.8 JSON bundle from a migrated SQLite profile or
	// from a profile with an unresolved restore/migration journal.
	assertNoProfileLockReadOnly(realSourceDir);
	assertLegacyProfileDirCompatible(realSourceDir, "export");
	const preInventory = snapshotRelevantSourceFiles(realSourceDir);
	const readTimeSourceSnapshots = new Map<string, SourceFileSnapshot>();
	const readTimeAbsentPaths = new Map<string, string>();
	const recordReadTimeSnapshot = (fullPath: string, bytes: Buffer): void => {
		const resolvedPath = path.resolve(/* turbopackIgnore: true */ fullPath);
		const key = normalizedPathKey(resolvedPath);
		const next: SourceFileSnapshot = {
			fullPath: resolvedPath,
			size: bytes.byteLength,
			sha256: sha256Hex(bytes),
		};
		const prev = readTimeSourceSnapshots.get(key);
		if (prev && (prev.size !== next.size || prev.sha256 !== next.sha256)) {
			throw new LegacyMigrationGuardError(
				`Source file "${resolvedPath}" changed between reads during export. No manifest was published.`,
				"EXPORT_TOCTOU_CONFLICT",
			);
		}
		readTimeSourceSnapshots.set(key, next);
	};
	const readExportSourceFile = (filePath: string) => {
		const res = readFileNoSymlink(realSourceDir, filePath);
		if (res.ok) recordReadTimeSnapshot(filePath, res.bytes);
		return res;
	};

	const fileResolutionRoots: Array<{ dirReal: string; kind: "files_root" | "source_dir" }> = [];
	let explicitFilesRootReal: string | null = null;
	if (sourceFilesRoot) {
		const rfStat = fs.lstatSync(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ sourceFilesRoot), { throwIfNoEntry: false });
		if (!rfStat || rfStat.isSymbolicLink() || !rfStat.isDirectory()) {
			throw new Error(`sourceFilesRoot is invalid or missing: ${sourceFilesRoot}`);
		}
		explicitFilesRootReal = fs.realpathSync(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ sourceFilesRoot));
		fileResolutionRoots.push({ dirReal: explicitFilesRootReal, kind: "files_root" });
	}
	const defaultSourceFiles = path.join(/* turbopackIgnore: true */ realSourceDir, "source-files");
	const defaultSourceFilesStat = fs.lstatSync(/* turbopackIgnore: true */ defaultSourceFiles, { throwIfNoEntry: false });
	let fallbackSourceFilesReal: string | null = null;
	if (defaultSourceFilesStat && !defaultSourceFilesStat.isSymbolicLink() && defaultSourceFilesStat.isDirectory()) {
		fallbackSourceFilesReal = fs.realpathSync(/* turbopackIgnore: true */ defaultSourceFiles);
		if (fallbackSourceFilesReal !== explicitFilesRootReal) {
			fileResolutionRoots.push({ dirReal: fallbackSourceFilesReal, kind: "files_root" });
		}
	}
	fileResolutionRoots.push({ dirReal: realSourceDir, kind: "source_dir" });

	const diagnostics: MigrationDiagnostic[] = [];
	const excludedSecrets: string[] = [];
	const bundleFiles = new Map<string, Buffer>();
	for (const entry of iterateLibraryArchiveDiskEntries(
		realSourceDir,
		false,
		false,
		undefined,
		(diskPath, rawBytes) => {
			if (rawBytes !== null) {
				recordReadTimeSnapshot(diskPath, rawBytes);
			} else {
				const resolvedPath = path.resolve(/* turbopackIgnore: true */ diskPath);
				readTimeAbsentPaths.set(normalizedPathKey(resolvedPath), resolvedPath);
			}
		},
	)) {
		if ("bytes" in entry) {
			bundleFiles.set(entry.path, entry.bytes);
		} else {
			const bytes = fs.readFileSync(/* turbopackIgnore: true */ entry.diskPath);
			if (bytes.byteLength !== entry.size || sha256Hex(bytes) !== entry.expectedSha256) {
				throw new LegacyMigrationGuardError(
					`Study Library file "${entry.relPath}" changed during export. No manifest was published.`,
					"EXPORT_TOCTOU_CONFLICT",
				);
			}
			recordReadTimeSnapshot(entry.diskPath, bytes);
			bundleFiles.set(entry.path, bytes);
		}
	}

	// Detect top-level secrets / debug dir without reading them
	for (const entry of listDirSafe(realSourceDir, realSourceDir)) {
		if (entry.name === "debug" || isSecretName(entry.name)) {
			excludedSecrets.push(entry.name);
			diagnostics.push({
				code: "excluded_secret",
				severity: "info",
				location: entry.name,
				path: entry.name,
				message: `Excluded secret/debug entry '${entry.name}' from export bundle.`,
			});
		}
	}

	// 1. Settings
	let settingsUpdatedAt: string | undefined;
	const settingsRead = readExportSourceFile(path.join(/* turbopackIgnore: true */ realSourceDir, "settings.json"));
	if (settingsRead.ok) {
		try {
			const parsed = JSON.parse(settingsRead.bytes.toString("utf8"));
			const sanitized = sanitizeUserSettings(parsed);
			if (!sanitized) {
				diagnostics.push({
					code: "corrupt_record",
					severity: "warning",
					location: "settings.json",
					message: "Source settings.json is not a JSON object and was skipped.",
				});
			} else {
				settingsUpdatedAt = settingsRead.stat.mtime.toISOString();
				const rawFa = isPlainRecord(parsed) && isPlainRecord(parsed.agent) ? parsed.agent.fileAccess : undefined;
				if (isPlainRecord(rawFa) && Array.isArray(rawFa.folders)) {
					for (const folder of rawFa.folders) {
						if (typeof folder === "string" && isWindowsFileAccessFolder(folder)) {
							diagnostics.push({
								code: "windows_path",
								severity: "warning",
								location: "settings.json:agent.fileAccess.folders",
								path: folder,
								message: `Legacy Windows file-access folder '${folder}' will be sanitized on Linux import.`,
							});
						}
					}
				}
				bundleFiles.set("settings.json", Buffer.from(`${JSON.stringify(sanitized, null, "\t")}\n`, "utf8"));
			}
		} catch {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: "settings.json",
				message: "Source settings.json contains invalid JSON and was skipped.",
			});
		}
	} else if (settingsRead.reason === "symlink") {
		diagnostics.push({
			code: "symlink_skipped",
			severity: "warning",
			location: "settings.json",
			path: "settings.json",
			message: "Skipped symlinked settings.json.",
		});
	}

	const refs: ScannedReferences = {
		attachmentIds: new Map(),
		filePaths: [],
	};

	// 2. Chats
	let chatsCount = 0;
	const chatRecords: ChatRecord[] = [];
	const chatsDir = path.join(/* turbopackIgnore: true */ realSourceDir, "chats");
	for (const entry of listDirSafe(realSourceDir, chatsDir).sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.name.endsWith(".json")) continue;
		const id = entry.name.slice(0, -5);
		if (!SAFE_RECORD_ID_RE.test(id)) continue;
		const full = path.join(/* turbopackIgnore: true */ chatsDir, entry.name);
		const read = readExportSourceFile(full);
		if (!read.ok) {
			if (read.reason === "symlink") {
				diagnostics.push({
					code: "symlink_skipped",
					severity: "warning",
					location: `chats/${entry.name}`,
					path: `chats/${entry.name}`,
					chatId: id,
					message: `Skipped symlinked chat file chats/${entry.name}.`,
				});
			}
			continue;
		}
		try {
			const parsed = JSON.parse(read.bytes.toString("utf8")) as unknown;
			if (!isPlainRecord(parsed) || typeof parsed.id !== "string" || parsed.id !== id) {
				diagnostics.push({
					code: "corrupt_record",
					severity: "warning",
					location: `chats/${entry.name}`,
					chatId: id,
					message: `Skipped malformed chat record chats/${entry.name}.`,
				});
				continue;
			}
			if (typeof parsed.version === "number" && parsed.version > CURRENT_CHAT_VERSION) {
				diagnostics.push({
					code: "corrupt_record",
					severity: "warning",
					location: `chats/${entry.name}`,
					chatId: id,
					message: `Skipped chat ${id} with unsupported newer schema version ${parsed.version}.`,
				});
				continue;
			}
			const chat = parsed as unknown as ChatRecord;
			chatRecords.push(chat);
			scanChatReferences(chat, refs, diagnostics);
			bundleFiles.set(`chats/${entry.name}`, read.bytes);
			chatsCount++;
		} catch {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: `chats/${entry.name}`,
				chatId: id,
				message: `Skipped invalid JSON in chats/${entry.name}.`,
			});
		}
	}

	// 3. Jobs
	let jobsCount = 0;
	const jobsDir = path.join(/* turbopackIgnore: true */ realSourceDir, "jobs");
	for (const entry of listDirSafe(realSourceDir, jobsDir).sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.name.endsWith(".json")) continue;
		const id = entry.name.slice(0, -5);
		if (!SAFE_RECORD_ID_RE.test(id)) continue;
		const read = readExportSourceFile(path.join(/* turbopackIgnore: true */ jobsDir, entry.name));
		if (!read.ok) {
			if (read.reason === "symlink") {
				diagnostics.push({
					code: "symlink_skipped",
					severity: "warning",
					location: `jobs/${entry.name}`,
					path: `jobs/${entry.name}`,
					message: `Skipped symlinked job file jobs/${entry.name}.`,
				});
			}
			continue;
		}
		try {
			const parsed = JSON.parse(read.bytes.toString("utf8")) as unknown;
			if (!isPlainRecord(parsed) || typeof parsed.id !== "string") continue;
			const job = parsed as unknown as JobRecord;
			scanJobReferences(job, refs);
			bundleFiles.set(`jobs/${entry.name}`, read.bytes);
			jobsCount++;
		} catch {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: `jobs/${entry.name}`,
				message: `Skipped invalid JSON in jobs/${entry.name}.`,
			});
		}
	}

	// 4. Graph (read-only — never imports src/store/graph.ts!)
	const graphDir = path.join(/* turbopackIgnore: true */ realSourceDir, "graph");
	let graphNodesCount = 0;
	let graphChainsCount = 0;
	let graphSessionsCount = 0;
	let graphCoverageCount = 0;
	let graphSourcesCount = 0;
	const legacyLedgers: string[] = [];

	const formatRead = readExportSourceFile(path.join(/* turbopackIgnore: true */ graphDir, "format.json"));
	if (formatRead.ok) {
		try {
			const parsed = JSON.parse(formatRead.bytes.toString("utf8")) as { version?: unknown };
			if (typeof parsed.version === "number" && parsed.version > CURRENT_GRAPH_FORMAT_VERSION) {
				throw new Error(`Source graph format version ${parsed.version} > supported ${CURRENT_GRAPH_FORMAT_VERSION}`);
			}
			bundleFiles.set("graph/format.json", formatRead.bytes);
		} catch (err) {
			if (err instanceof Error && err.message.includes("format version")) throw err;
		}
	}

	const nodesRead = readExportSourceFile(path.join(/* turbopackIgnore: true */ graphDir, "nodes.jsonl"));
	if (nodesRead.ok) {
		const { lines, corruptCount } = parseJsonlLines(nodesRead.bytes.toString("utf8"));
		if (corruptCount > 0) {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: "graph/nodes.jsonl",
				message: `Skipped ${corruptCount} malformed JSONL line(s) in graph/nodes.jsonl.`,
			});
		}
		const valid = lines.filter(isGraphNode);
		graphNodesCount = valid.length;
		bundleFiles.set("graph/nodes.jsonl", Buffer.from(valid.map((r) => JSON.stringify(r)).join("\n") + (valid.length ? "\n" : ""), "utf8"));
	}

	const chainsRead = readExportSourceFile(path.join(/* turbopackIgnore: true */ graphDir, "chains.jsonl"));
	if (chainsRead.ok) {
		const { lines, corruptCount } = parseJsonlLines(chainsRead.bytes.toString("utf8"));
		if (corruptCount > 0) {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: "graph/chains.jsonl",
				message: `Skipped ${corruptCount} malformed JSONL line(s) in graph/chains.jsonl.`,
			});
		}
		const valid = lines.filter(isGraphChain);
		graphChainsCount = valid.length;
		bundleFiles.set("graph/chains.jsonl", Buffer.from(valid.map((r) => JSON.stringify(r)).join("\n") + (valid.length ? "\n" : ""), "utf8"));
	}

	const sessionsRead = readExportSourceFile(path.join(/* turbopackIgnore: true */ graphDir, "sessions.jsonl"));
	if (sessionsRead.ok) {
		const { lines } = parseJsonlLines(sessionsRead.bytes.toString("utf8"));
		const valid = lines.filter(isCheckpoint);
		graphSessionsCount = valid.length;
		bundleFiles.set("graph/sessions.jsonl", Buffer.from(valid.map((r) => JSON.stringify(r)).join("\n") + (valid.length ? "\n" : ""), "utf8"));
	}

	const coverageRead = readExportSourceFile(path.join(/* turbopackIgnore: true */ graphDir, "coverage.jsonl"));
	if (coverageRead.ok) {
		const { lines } = parseJsonlLines(coverageRead.bytes.toString("utf8"));
		const valid = lines.filter(isCoverageEntry);
		graphCoverageCount = valid.length;
		bundleFiles.set("graph/coverage.jsonl", Buffer.from(valid.map((r) => JSON.stringify(r)).join("\n") + (valid.length ? "\n" : ""), "utf8"));
	}

	for (const legacy of ["edges.jsonl", "events.jsonl"]) {
		const legacyRead = readExportSourceFile(path.join(/* turbopackIgnore: true */ graphDir, legacy));
		if (legacyRead.ok) {
			legacyLedgers.push(legacy);
			diagnostics.push({
				code: "legacy_ledger",
				severity: "warning",
				location: `graph/${legacy}`,
				path: `graph/${legacy}`,
				message: `Detected legacy graph ledger graph/${legacy} (source left untouched; modern graph uses chains.jsonl & nodes.jsonl).`,
			});
			const { lines } = parseJsonlLines(legacyRead.bytes.toString("utf8"));
			const seen = new Set<string>();
			const deduped: unknown[] = [];
			for (const line of lines) {
				const key = canonicalJsonString(line);
				if (!seen.has(key)) {
					seen.add(key);
					deduped.push(line);
				}
			}
			bundleFiles.set(`graph/${legacy}`, Buffer.from(deduped.map((r) => JSON.stringify(r)).join("\n") + (deduped.length ? "\n" : ""), "utf8"));
		}
	}

	const sourcesRead = readExportSourceFile(path.join(/* turbopackIgnore: true */ graphDir, "sources.json"));
	if (sourcesRead.ok) {
		try {
			const parsed = JSON.parse(sourcesRead.bytes.toString("utf8")) as unknown;
			if (isPlainRecord(parsed)) {
				const validSources: Record<string, NotesSource> = {};
				for (const [id, src] of Object.entries(parsed)) {
					if (!isNotesSource(src)) continue;
					setOwnProp(validSources, id, src);
					graphSourcesCount++;
					const pKind = classifyMigrationPath(src.filePath);
					if (pKind === "windows_drive" || pKind === "unc") {
						diagnostics.push({
							code: pKind === "unc" ? "unc_path" : "windows_path",
							severity: "warning",
							location: `graph/sources.json:${id}`,
							path: src.filePath,
							message: `Notes source '${id}' references legacy Windows path '${src.filePath}'.`,
						});
					}
					refs.filePaths.push({
						path: src.filePath,
						origin: { sourceType: "source", sourceId: id, location: `graph/sources.json:${id}`, originalPath: src.filePath },
					});
				}
				bundleFiles.set("graph/sources.json", Buffer.from(`${JSON.stringify(validSources, null, "\t")}\n`, "utf8"));
			}
		} catch {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: "graph/sources.json",
				message: "Skipped invalid JSON in graph/sources.json.",
			});
		}
	}

	const orgRead = readExportSourceFile(path.join(/* turbopackIgnore: true */ graphDir, "source-organization.json"));
	if (orgRead.ok) {
		try {
			const parsedOrg = parseSourceOrganization(JSON.parse(orgRead.bytes.toString("utf8")));
			for (const folder of parsedOrg.folders) {
				if (folder.importPath) {
					const pKind = classifyMigrationPath(folder.importPath);
					if (pKind === "windows_drive" || pKind === "unc") {
						diagnostics.push({
							code: pKind === "unc" ? "unc_path" : "windows_path",
							severity: "warning",
							location: `graph/source-organization.json:folders.${folder.id}`,
							path: folder.importPath,
							message: `Source folder '${folder.name}' retains legacy Windows importPath '${folder.importPath}'.`,
						});
					}
				}
			}
			bundleFiles.set("graph/source-organization.json", Buffer.from(`${JSON.stringify(parsedOrg, null, "\t")}\n`, "utf8"));
		} catch {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: "graph/source-organization.json",
				message: "Skipped malformed graph/source-organization.json.",
			});
		}
	}

	const positionsRead = readExportSourceFile(path.join(/* turbopackIgnore: true */ graphDir, "positions.json"));
	if (positionsRead.ok) {
		try {
			const parsed = JSON.parse(positionsRead.bytes.toString("utf8")) as unknown;
			if (isPlainRecord(parsed) && isPlainRecord(parsed.positions)) {
				const cleanPositions: Record<string, Position> = {};
				for (const [k, v] of Object.entries(parsed.positions)) {
					if (isPosition(v)) setOwnProp(cleanPositions, k, { x: v.x, y: v.y });
				}
				const updatedAt = typeof parsed.updatedAt === "string" && !Number.isNaN(Date.parse(parsed.updatedAt))
					? parsed.updatedAt
					: positionsRead.stat.mtime.toISOString();
				bundleFiles.set("graph/positions.json", Buffer.from(`${JSON.stringify({ positions: cleanPositions, updatedAt }, null, "\t")}\n`, "utf8"));
			}
		} catch {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: "graph/positions.json",
				message: "Skipped invalid JSON in graph/positions.json.",
			});
		}
	}

	const renderRead = readExportSourceFile(path.join(/* turbopackIgnore: true */ graphDir, "render-settings.json"));
	if (renderRead.ok) {
		try {
			const sanitized = sanitizeRenderSettings(JSON.parse(renderRead.bytes.toString("utf8")));
			bundleFiles.set("graph/render-settings.json", Buffer.from(`${JSON.stringify(sanitized, null, "\t")}\n`, "utf8"));
		} catch {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: "graph/render-settings.json",
				message: "Skipped invalid JSON in graph/render-settings.json.",
			});
		}
	}

	// 5. Prompts
	let promptsCount = 0;
	const promptsDir = path.join(/* turbopackIgnore: true */ realSourceDir, "prompts");
	const walkPrompts = (dir: string, prefix: string): void => {
		for (const entry of listDirSafe(realSourceDir, dir).sort((a, b) => a.name.localeCompare(b.name))) {
			const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
			const full = path.join(/* turbopackIgnore: true */ dir, entry.name);
			if (entry.isSymbolicLink()) {
				diagnostics.push({
					code: "symlink_skipped",
					severity: "warning",
					location: `prompts/${rel}`,
					path: `prompts/${rel}`,
					message: `Skipped symlinked prompt override prompts/${rel}.`,
				});
				continue;
			}
			if (entry.isDirectory()) {
				walkPrompts(full, rel);
			} else if (entry.isFile() && entry.name.endsWith(".md") && isValidSegmentPath(rel)) {
				const read = readExportSourceFile(full);
				if (read.ok) {
					bundleFiles.set(`prompts/${rel}`, read.bytes);
					promptsCount++;
				}
			}
		}
	};
	walkPrompts(promptsDir, "");

	// 6. Themes
	let themesCount = 0;
	const themesDir = path.join(/* turbopackIgnore: true */ realSourceDir, "themes");
	for (const entry of listDirSafe(realSourceDir, themesDir).sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.name.endsWith(".json")) continue;
		const id = entry.name.slice(0, -5);
		if (!isThemeId(id) || isBuiltinThemeId(id)) continue;
		const read = readExportSourceFile(path.join(/* turbopackIgnore: true */ themesDir, entry.name));
		if (!read.ok) {
			if (read.reason === "symlink") {
				diagnostics.push({
					code: "symlink_skipped",
					severity: "warning",
					location: `themes/${entry.name}`,
					path: `themes/${entry.name}`,
					message: `Skipped symlinked theme themes/${entry.name}.`,
				});
			}
			continue;
		}
		try {
			const sanitized = sanitizeThemeFile(JSON.parse(read.bytes.toString("utf8")));
			if (sanitized) {
				bundleFiles.set(`themes/${entry.name}`, Buffer.from(`${JSON.stringify(sanitized, null, "\t")}\n`, "utf8"));
				themesCount++;
			}
		} catch {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: `themes/${entry.name}`,
				message: `Skipped invalid JSON in themes/${entry.name}.`,
			});
		}
	}

	// 6b. M1–M5 Platform Data: Learner Memory (learner/), Goals (goals/), Mock Exams (exams-sim/)
	let competenciesCount = 0;
	let evidenceEntriesCount = 0;
	let watchpointsCount = 0;
	let observationsCount = 0;
	let goalsCount = 0;
	let examSimsCount = 0;

	const learnerDir = path.join(/* turbopackIgnore: true */ realSourceDir, "learner");
	const learnerJsonArrays: Array<{ file: string; countSetter: (n: number) => void }> = [
		{ file: "competencies.json", countSetter: (n) => { competenciesCount = n; } },
		{ file: "watchpoints.json", countSetter: (n) => { watchpointsCount = n; } },
		{ file: "observations.json", countSetter: (n) => { observationsCount = n; } },
	];
	for (const item of learnerJsonArrays) {
		const read = readExportSourceFile(path.join(/* turbopackIgnore: true */ learnerDir, item.file));
		if (!read.ok) {
			if (read.reason === "symlink") {
				diagnostics.push({
					code: "symlink_skipped",
					severity: "warning",
					location: `learner/${item.file}`,
					path: `learner/${item.file}`,
					message: `Skipped symlinked learner file learner/${item.file}.`,
				});
			}
			continue;
		}
		try {
			const parsed = JSON.parse(read.bytes.toString("utf8")) as unknown;
			if (!Array.isArray(parsed)) {
				diagnostics.push({
					code: "corrupt_record",
					severity: "warning",
					location: `learner/${item.file}`,
					message: `Skipped non-array learner file learner/${item.file}.`,
				});
				continue;
			}
			item.countSetter(parsed.length);
			bundleFiles.set(`learner/${item.file}`, Buffer.from(`${JSON.stringify(parsed, null, "\t")}\n`, "utf8"));
		} catch {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: `learner/${item.file}`,
				message: `Skipped invalid JSON in learner/${item.file}.`,
			});
		}
	}

	const evidenceRead = readExportSourceFile(path.join(/* turbopackIgnore: true */ learnerDir, "evidence.jsonl"));
	if (evidenceRead.ok) {
		const { lines, corruptCount } = parseJsonlLines(evidenceRead.bytes.toString("utf8"));
		if (corruptCount > 0) {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: "learner/evidence.jsonl",
				message: `Skipped ${corruptCount} malformed JSONL line(s) in learner/evidence.jsonl.`,
			});
		}
		const valid = lines.filter((l) => isPlainRecord(l) && typeof l.id === "string");
		evidenceEntriesCount = valid.length;
		bundleFiles.set(
			"learner/evidence.jsonl",
			Buffer.from(valid.map((r) => JSON.stringify(r)).join("\n") + (valid.length ? "\n" : ""), "utf8"),
		);
	} else if (evidenceRead.reason === "symlink") {
		diagnostics.push({
			code: "symlink_skipped",
			severity: "warning",
			location: "learner/evidence.jsonl",
			path: "learner/evidence.jsonl",
			message: "Skipped symlinked learner/evidence.jsonl.",
		});
	}

	const curatorRead = readExportSourceFile(path.join(/* turbopackIgnore: true */ learnerDir, "curator-state.json"));
	if (curatorRead.ok) {
		try {
			const parsed = JSON.parse(curatorRead.bytes.toString("utf8")) as unknown;
			if (isPlainRecord(parsed)) {
				bundleFiles.set("learner/curator-state.json", Buffer.from(`${JSON.stringify(parsed, null, "\t")}\n`, "utf8"));
			}
		} catch {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: "learner/curator-state.json",
				message: "Skipped invalid JSON in learner/curator-state.json.",
			});
		}
	}

	const goalsDir = path.join(/* turbopackIgnore: true */ realSourceDir, "goals");
	for (const entry of listDirSafe(realSourceDir, goalsDir).sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.name.endsWith(".json")) continue;
		const id = entry.name.slice(0, -5);
		if (!SAFE_RECORD_ID_RE.test(id)) continue;
		const read = readExportSourceFile(path.join(/* turbopackIgnore: true */ goalsDir, entry.name));
		if (!read.ok) {
			if (read.reason === "symlink") {
				diagnostics.push({
					code: "symlink_skipped",
					severity: "warning",
					location: `goals/${entry.name}`,
					path: `goals/${entry.name}`,
					message: `Skipped symlinked goal file goals/${entry.name}.`,
				});
			}
			continue;
		}
		try {
			const parsed = JSON.parse(read.bytes.toString("utf8")) as unknown;
			if (!isPlainRecord(parsed) || parsed.id !== id) {
				diagnostics.push({
					code: "corrupt_record",
					severity: "warning",
					location: `goals/${entry.name}`,
					message: `Skipped malformed goal record goals/${entry.name}.`,
				});
				continue;
			}
			scanGoalReferences(parsed, id, refs);
			bundleFiles.set(`goals/${entry.name}`, read.bytes);
			goalsCount++;
		} catch {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: `goals/${entry.name}`,
				message: `Skipped invalid JSON in goals/${entry.name}.`,
			});
		}
	}

	const examsSimDir = path.join(/* turbopackIgnore: true */ realSourceDir, "exams-sim");
	for (const entry of listDirSafe(realSourceDir, examsSimDir).sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.name.endsWith(".json")) continue;
		const id = entry.name.slice(0, -5);
		if (!SAFE_RECORD_ID_RE.test(id)) continue;
		const read = readExportSourceFile(path.join(/* turbopackIgnore: true */ examsSimDir, entry.name));
		if (!read.ok) {
			if (read.reason === "symlink") {
				diagnostics.push({
					code: "symlink_skipped",
					severity: "warning",
					location: `exams-sim/${entry.name}`,
					path: `exams-sim/${entry.name}`,
					message: `Skipped symlinked exam simulation file exams-sim/${entry.name}.`,
				});
			}
			continue;
		}
		try {
			const parsed = JSON.parse(read.bytes.toString("utf8")) as unknown;
			if (!isPlainRecord(parsed) || parsed.id !== id) {
				diagnostics.push({
					code: "corrupt_record",
					severity: "warning",
					location: `exams-sim/${entry.name}`,
					message: `Skipped malformed exam simulation record exams-sim/${entry.name}.`,
				});
				continue;
			}
			scanExamSimReferences(parsed, id, refs);
			bundleFiles.set(`exams-sim/${entry.name}`, read.bytes);
			examSimsCount++;
		} catch {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: `exams-sim/${entry.name}`,
				message: `Skipped invalid JSON in exams-sim/${entry.name}.`,
			});
		}
	}

	// 7. Reachability-filtered attachments & referenced local files
	const bundledAttachments = new Map<string, MigrationBundleAttachmentEntry>();
	const chatSnapshotIds = new Set<string>();
	for (const chat of chatRecords) {
		if (isPlainRecord(chat.imageSnapshots)) {
			for (const k of Object.keys(chat.imageSnapshots)) {
				if (isAttachmentSha256(k)) chatSnapshotIds.add(k);
			}
		}
	}

	for (const [id, origins] of refs.attachmentIds.entries()) {
		const resolved = resolveAttachmentFile(id, realSourceDir);
		if (!resolved) {
			// Inline imageSnapshots live inside chats/<id>.json unless also referenced via /api/attachments/<id>
			const hasExternalAttachmentRef = origins.some((o) =>
				o.originalPath?.startsWith("/api/attachments/") || !o.location.includes(":imageSnapshots."),
			);
			if (hasExternalAttachmentRef && !chatSnapshotIds.has(id)) {
				diagnostics.push({
					code: "missing_attachment_file",
					severity: "warning",
					location: origins[0]?.location ?? `attachments/${id}`,
					attachmentId: id,
					message: `Referenced attachment ${id} was not found in source attachments store.`,
				});
			}
			continue;
		}
		const metaDiskPath = path.join(/* turbopackIgnore: true */ realSourceDir, "attachments", `${id}.meta.json`);
		const metaDiskRead = readExportSourceFile(metaDiskPath);
		if (!metaDiskRead.ok) {
			throw new LegacyMigrationGuardError(
				`Attachment metadata "attachments/${id}.meta.json" changed or disappeared during export. No manifest was published.`,
				"EXPORT_TOCTOU_CONFLICT",
			);
		}
		let verifiedMeta: AttachmentMetaRecord | null = null;
		try {
			verifiedMeta = parseAttachmentMetaRecord(JSON.parse(metaDiskRead.bytes.toString("utf8")));
		} catch {
			verifiedMeta = null;
		}
		if (!verifiedMeta || canonicalJsonString(verifiedMeta) !== canonicalJsonString(resolved.meta)) {
			throw new LegacyMigrationGuardError(
				`Attachment metadata "attachments/${id}.meta.json" changed during export (ABA/TOCTOU). No manifest was published.`,
				"EXPORT_TOCTOU_CONFLICT",
			);
		}
		const bytes = fs.readFileSync(/* turbopackIgnore: true */ resolved.filePath);
		recordReadTimeSnapshot(resolved.filePath, bytes);
		const actualSha = sha256Hex(bytes);
		const sniffed = detectAttachmentMimeType(bytes, {
			filename: resolved.meta.filename,
			declaredMimeType: resolved.meta.mimeType,
		});
		const kind = sniffed ? attachmentKindForMime(sniffed) : null;
		if (actualSha !== id || !sniffed || sniffed !== resolved.meta.mimeType || !kind || bytes.byteLength > attachmentMaxBytesForKind(kind)) {
			diagnostics.push({
				code: "corrupt_record",
				severity: "warning",
				location: `attachments/${id}/${resolved.meta.filename}`,
				attachmentId: id,
				message: `Skipped invalid or corrupted attachment ${id}.`,
			});
			continue;
		}
		const bundlePath = `attachments/${id}/${resolved.meta.filename}`;
		const metaBundlePath = `attachments/${id}.meta.json`;
		bundleFiles.set(bundlePath, bytes);
		bundleFiles.set(metaBundlePath, Buffer.from(`${JSON.stringify(resolved.meta, null, "\t")}\n`, "utf8"));
		bundledAttachments.set(id, {
			id,
			filename: resolved.meta.filename,
			mimeType: resolved.meta.mimeType,
			sizeBytes: resolved.meta.sizeBytes,
			createdAt: resolved.meta.createdAt,
			bundlePath,
			metaBundlePath,
			origins,
		});
	}

	const matchedFilesReal = new Set<string>();
	const seenMissingPaths = new Set<string>();
	const seenRejectedFiles = new Set<string>();
	for (const ref of refs.filePaths) {
		const pKind = classifyMigrationPath(ref.path);
		if (pKind === "windows_drive" || pKind === "unc") {
			if (ref.origin.sourceType !== "source") {
				diagnostics.push({
					code: pKind === "unc" ? "unc_path" : "windows_path",
					severity: "warning",
					location: ref.origin.location,
					path: ref.path,
					...(ref.origin.sourceType === "chat" ? { chatId: ref.origin.sourceId } : {}),
					message: `Legacy ${pKind === "unc" ? "UNC" : "Windows"} path referenced at ${ref.origin.location}: ${ref.path}`,
				});
			}
		}

		if (ref.path.includes("\0")) {
			const rejectKey = `${ref.origin.location}::${ref.path}`;
			if (!seenRejectedFiles.has(rejectKey)) {
				seenRejectedFiles.add(rejectKey);
				diagnostics.push({
					code: "corrupt_record",
					severity: "warning",
					location: ref.origin.location,
					path: ref.path,
					...(ref.origin.sourceType === "chat" ? { chatId: ref.origin.sourceId } : {}),
					message: `Referenced path at ${ref.origin.location} contains a NUL byte and was skipped.`,
				});
			}
			continue;
		}

		const resolved = resolveLocalReferencedFile(ref.path, fileResolutionRoots);
		if (resolved) {
			// A referenced plugin credential file must never be bundled under an attachments/ path.
			// Evaluate every resolution root, not only the matched one: overlapping roots inside
			// the profile can slice the plugin-directory components out of the matched path.
			const isPluginCredentialRef = fileResolutionRoots.some((root) => {
				const rel = path.relative(/* turbopackIgnore: true */ root.dirReal, resolved.resolvedPath);
				if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
				return isPluginCredentialRelativePath(rel.split(path.sep));
			});
			if (isPluginCredentialRef) {
				const rejectKey = `${ref.origin.location}::${ref.path}`;
				if (!seenRejectedFiles.has(rejectKey)) {
					seenRejectedFiles.add(rejectKey);
					diagnostics.push({
						code: "excluded_secret",
						severity: "info",
						location: ref.origin.location,
						path: ref.path,
						...(ref.origin.sourceType === "chat" ? { chatId: ref.origin.sourceId } : {}),
						message: `Referenced local file '${ref.path}' at ${ref.origin.location} is a plugin credential file and was excluded from the export bundle.`,
					});
				}
				continue;
			}
			matchedFilesReal.add(fs.realpathSync(/* turbopackIgnore: true */ resolved.resolvedPath));
			const bytes = fs.readFileSync(/* turbopackIgnore: true */ resolved.resolvedPath);
			const sniffed = detectAttachmentMimeType(bytes, { filename: path.basename(resolved.resolvedPath) });
			if (!sniffed) {
				if (ref.origin.sourceType !== "source" || /\.(?:png|jpe?g|webp|gif|pdf)$/i.test(resolved.resolvedPath)) {
					const rejectKey = `${ref.origin.location}::${ref.path}`;
					if (!seenRejectedFiles.has(rejectKey)) {
						seenRejectedFiles.add(rejectKey);
						diagnostics.push({
							code: "corrupt_record",
							severity: "warning",
							location: ref.origin.location,
							path: ref.path,
							...(ref.origin.sourceType === "chat" ? { chatId: ref.origin.sourceId } : {}),
							message: `Referenced local file '${ref.path}' was not bundled: unsupported or rejected format (failed MIME sniffing).`,
						});
					}
				}
			} else {
				const kind = attachmentKindForMime(sniffed)!;
				const maxBytes = attachmentMaxBytesForKind(kind);
				if (bytes.byteLength > 0 && bytes.byteLength <= maxBytes) {
					const id = sha256Hex(bytes);
					const resolvedPathReal = fs.realpathSync(/* turbopackIgnore: true */ resolved.resolvedPath);
					recordReadTimeSnapshot(resolvedPathReal, bytes);
					const existing = bundledAttachments.get(id);
					if (existing) {
						existing.origins.push(ref.origin);
					} else {
						const safeName = sanitizeAttachmentFilename(path.basename(resolved.resolvedPath), sniffed);
						const meta: AttachmentMetaRecord = {
							id,
							filename: safeName,
							mimeType: sniffed,
							sizeBytes: bytes.byteLength,
							createdAt: fs.statSync(/* turbopackIgnore: true */ resolved.resolvedPath).mtime.toISOString(),
						};
						const bundlePath = `attachments/${id}/${safeName}`;
						const metaBundlePath = `attachments/${id}.meta.json`;
						bundleFiles.set(bundlePath, bytes);
						bundleFiles.set(metaBundlePath, Buffer.from(`${JSON.stringify(meta, null, "\t")}\n`, "utf8"));
						bundledAttachments.set(id, {
							id,
							filename: safeName,
							mimeType: sniffed,
							sizeBytes: bytes.byteLength,
							createdAt: meta.createdAt,
							bundlePath,
							metaBundlePath,
							origins: [ref.origin],
						});
					}
				} else {
					const rejectKey = `${ref.origin.location}::${ref.path}`;
					if (!seenRejectedFiles.has(rejectKey)) {
						seenRejectedFiles.add(rejectKey);
						diagnostics.push({
							code: "corrupt_record",
							severity: "warning",
							location: ref.origin.location,
							path: ref.path,
							...(ref.origin.sourceType === "chat" ? { chatId: ref.origin.sourceId } : {}),
							message: `Referenced local file '${ref.path}' (${bytes.byteLength} bytes) was not bundled: empty or exceeds ${Math.round(maxBytes / (1024 * 1024))} MiB limit.`,
						});
					}
				}
			}
		} else if (ref.origin.sourceType !== "source") {
			const missingKey = `${ref.origin.location}::${ref.path}`;
			if (!seenMissingPaths.has(missingKey)) {
				seenMissingPaths.add(missingKey);
				if (pKind === "windows_drive" || pKind === "unc") {
					diagnostics.push({
						code: "unmapped_windows_path",
						severity: "warning",
						location: ref.origin.location,
						path: ref.path,
						...(ref.origin.sourceType === "chat" ? { chatId: ref.origin.sourceId } : {}),
						message: `Windows/UNC path '${ref.path}' could not be resolved to an existing local file.`,
					});
				}
				diagnostics.push({
					code: "missing_referenced_file",
					severity: "warning",
					location: ref.origin.location,
					path: ref.path,
					...(ref.origin.sourceType === "chat" ? { chatId: ref.origin.sourceId } : {}),
					message: `Referenced file '${ref.path}' was not found during export.`,
				});
			}
		}
	}

	// 8. Identify skipped unreachable / orphan attachments & source-files (never bundled!)
	const skippedOrphanAttachmentIds: string[] = [];
	const attachmentsDir = path.join(/* turbopackIgnore: true */ realSourceDir, "attachments");
	for (const entry of listDirSafe(realSourceDir, attachmentsDir).sort((a, b) => a.name.localeCompare(b.name))) {
		if (entry.isDirectory() && isAttachmentSha256(entry.name)) {
			if (!bundledAttachments.has(entry.name)) {
				skippedOrphanAttachmentIds.push(entry.name);
				diagnostics.push({
					code: "skipped_orphan",
					severity: "info",
					location: `attachments/${entry.name}`,
					attachmentId: entry.name,
					message: `Skipped unreachable orphan attachment ${entry.name}.`,
				});
			}
		}
	}

	const skippedOrphanSourceFiles: string[] = [];
	const orphanScanRoot = explicitFilesRootReal ?? fallbackSourceFilesReal;
	if (orphanScanRoot) {
		const allRootFiles: string[] = [];
		collectAllFilesRelative(orphanScanRoot, orphanScanRoot, "", allRootFiles);
		for (const rel of allRootFiles.sort()) {
			const full = path.join(/* turbopackIgnore: true */ orphanScanRoot, ...rel.split("/"));
			const realFile = fs.realpathSync(/* turbopackIgnore: true */ full);
			if (!matchedFilesReal.has(realFile)) {
				skippedOrphanSourceFiles.push(rel);
				diagnostics.push({
					code: "skipped_orphan",
					severity: "info",
					location: `source-files/${rel}`,
					path: rel,
					message: `Skipped unreferenced orphan file '${rel}'.`,
				});
			}
		}
	}

	const attachmentsList = [...bundledAttachments.values()].sort((a, b) => a.id.localeCompare(b.id));
	const fileChecksums: Record<string, string> = {};
	for (const rel of [...bundleFiles.keys()].sort()) {
		fileChecksums[rel] = sha256Hex(bundleFiles.get(rel)!);
	}

	const manifest: MigrationBundleManifest = {
		formatVersion: MIGRATION_BUNDLE_FORMAT_VERSION,
		exportedAt: now,
		sourceOs,
		counts: {
			chats: chatsCount,
			attachments: attachmentsList.length,
			skippedOrphans: skippedOrphanAttachmentIds.length + skippedOrphanSourceFiles.length,
			graphNodes: graphNodesCount,
			graphChains: graphChainsCount,
			graphSessions: graphSessionsCount,
			graphCoverage: graphCoverageCount,
			graphSources: graphSourcesCount,
			jobs: jobsCount,
			prompts: promptsCount,
			themes: themesCount,
			...(competenciesCount > 0 ? { competencies: competenciesCount } : {}),
			...(evidenceEntriesCount > 0 ? { evidenceEntries: evidenceEntriesCount } : {}),
			...(watchpointsCount > 0 ? { watchpoints: watchpointsCount } : {}),
			...(observationsCount > 0 ? { observations: observationsCount } : {}),
			...(goalsCount > 0 ? { goals: goalsCount } : {}),
			...(examSimsCount > 0 ? { examSims: examSimsCount } : {}),
		},
		...(settingsUpdatedAt ? { settingsUpdatedAt } : {}),
		legacyLedgers,
		attachments: attachmentsList,
		fileChecksums,
		diagnostics,
	};

	// Stage all payloads in a private directory outside sourceDir, verify both
	// source and payloads (TOCTOU), and only then publish into resolvedBundle.
	assertBundleTargetTreeSafe(resolvedBundle, realSourceDir, bundleFiles.keys());

	const verifySourceUnchanged = (includeReadTimeChecks: boolean, phaseMessage: string): void => {
		const srcStat = fs.lstatSync(/* turbopackIgnore: true */ realSourceDir, { throwIfNoEntry: false });
		if (!srcStat || srcStat.isSymbolicLink() || !srcStat.isDirectory()) {
			throw new LegacyMigrationGuardError(
				`Source profile directory "${realSourceDir}" disappeared or became invalid ${phaseMessage}. No manifest was published.`,
				"EXPORT_TOCTOU_CONFLICT",
			);
		}
		assertNoProfileLockReadOnly(realSourceDir);
		assertLegacyProfileDirCompatible(realSourceDir, "export");
		const currentInventory = snapshotRelevantSourceFiles(realSourceDir);
		assertSourceSnapshotUnchanged(preInventory, currentInventory);
		if (includeReadTimeChecks) {
			verifyReadTimeSourceSnapshots(readTimeSourceSnapshots, readTimeAbsentPaths, currentInventory);
		}
	};

	const bundleExistedBefore = fs.lstatSync(/* turbopackIgnore: true */ resolvedBundle, { throwIfNoEntry: false }) !== undefined;
	const { lease: exportLock, bundleParentReal } = acquireBundleExportLock(
		resolvedBundle,
		realSourceDir,
		bundleExistedBefore,
	);
	let stagingDir: string | null = null;
	const stagedPayloadRels: string[] = [];
	const writtenPayloadRels: string[] = [];
	const backedUpPayloads = new Map<string, string>();
	const newlyCreatedPayloads = new Set<string>();
	const createdDirs = new Set<string>();
	let prevManifestBackupPath: string | null = null;
	let publishedByRename = false;
	let publishedManifest = false;
	let preserveBackupStagingDir = false;

	try {
		// Re-verify the entire target tree under the exclusive bundle export lock
		// before creating any staging directory or writing any payload.
		assertBundleTargetTreeSafe(resolvedBundle, realSourceDir, bundleFiles.keys());

		// Create staging directory strictly inside a verified destination parent/root
		// (never os.tmpdir(), which could be redirected into sourceDir via TEMP/TMP).
		const stagingHostDir = bundleExistedBefore
			? fs.realpathSync.native(/* turbopackIgnore: true */ resolvedBundle)
			: bundleParentReal;
		if (isSameOrInsidePath(realSourceDir, stagingHostDir)) {
			throw new Error("Export staging parent resolves inside the source profile directory");
		}
		stagingDir = fs.mkdtempSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ stagingHostDir, ".lh-export-stage-"));
		const physicalStagingDir = fs.realpathSync.native(/* turbopackIgnore: true */ stagingDir);
		if (isSameOrInsidePath(realSourceDir, physicalStagingDir)) {
			throw new Error("Export staging directory resolves inside the source profile directory");
		}
		for (const [rel, bytes] of bundleFiles.entries()) {
			if (!isValidBundleRelativePath(rel)) {
				throw new Error(`Refusing to write unsafe bundle relative path: ${rel}`);
			}
			const dest = path.join(/* turbopackIgnore: true */ stagingDir, ...rel.split("/"));
			fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(/* turbopackIgnore: true */ dest), { recursive: true });
			writePayloadFileAtomicSync(dest, bytes);
			stagedPayloadRels.push(rel);
		}

		options._onBeforeFinalize?.();

		// 1. Verify every staged payload matches the checksum that will be published.
		verifyBundlePayloadsMatchChecksums(stagingDir, stagedPayloadRels, fileChecksums);

		options._onAfterBundleVerifyForTest?.(stagingDir);

		// 2. Post-export TOCTOU verification immediately before publishing:
		//    both the source directory and every staged payload must still match
		//    their verified generation/checksums.
		verifySourceUnchanged(true, "during export");
		verifyBundlePayloadsMatchChecksums(stagingDir, stagedPayloadRels, fileChecksums);
		assertBundleTargetTreeSafe(resolvedBundle, realSourceDir, stagedPayloadRels);

		const manifestBytes = `${JSON.stringify(manifest, null, "\t")}\n`;
		const manifestBuffer = Buffer.from(manifestBytes, "utf8");
		const manifestSha256 = sha256Hex(manifestBuffer);
		const currentBundleStat = fs.lstatSync(/* turbopackIgnore: true */ resolvedBundle, { throwIfNoEntry: false });

		if (!bundleExistedBefore && !currentBundleStat) {
			const stagedManifestPath = path.join(/* turbopackIgnore: true */ stagingDir, "manifest.json");
			writeFileAtomicSync(stagedManifestPath, manifestBytes, { allowInPlaceFallback: true });
			verifySourceUnchanged(true, "before publishing manifest.json");
			renameWithWindowsRetrySync(stagingDir, resolvedBundle, () => {
				verifyBundlePayloadsMatchChecksums(stagingDir!, stagedPayloadRels, fileChecksums);
				assertBundleTargetTreeSafe(resolvedBundle, realSourceDir, stagedPayloadRels);
			});
			publishedByRename = true;
			publishedManifest = true;
		} else {
			// Existing target directory (empty or non-empty, including `--out .`):
			// every ancestor/target segment was verified symlink-free and strictly inside
			// resolvedBundle / outside sourceDir. Back up overwritten files inside stagingDir
			// so a permanent write/rename failure restores a previously valid bundle intact.
			const physicalBundleRoot = fs.realpathSync.native(/* turbopackIgnore: true */ resolvedBundle);
			const prevBackupDir = path.join(/* turbopackIgnore: true */ stagingDir, ".prev-backup");
			const manifestPath = path.join(/* turbopackIgnore: true */ resolvedBundle, "manifest.json");
			const existingManifestStat = fs.lstatSync(/* turbopackIgnore: true */ manifestPath, { throwIfNoEntry: false });
			if (existingManifestStat && !existingManifestStat.isSymbolicLink() && existingManifestStat.isFile()) {
				const backupManifest = path.join(/* turbopackIgnore: true */ prevBackupDir, "manifest.json");
				fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(/* turbopackIgnore: true */ backupManifest), { recursive: true });
				fs.copyFileSync(/* turbopackIgnore: true */ manifestPath, backupManifest);
				prevManifestBackupPath = backupManifest;
			}

			for (const rel of stagedPayloadRels) {
				assertBundleTargetTreeSafe(resolvedBundle, realSourceDir, [rel]);
				const dest = path.join(/* turbopackIgnore: true */ resolvedBundle, ...rel.split("/"));
				const destDir = path.dirname(/* turbopackIgnore: true */ dest);
				// Record ONLY directories that do not exist yet so rollback never deletes
				// pre-existing empty directories inside the destination.
				let dirCursor = destDir;
				while (dirCursor !== resolvedBundle && isSameOrInsidePath(resolvedBundle, dirCursor)) {
					if (!fs.lstatSync(/* turbopackIgnore: true */ dirCursor, { throwIfNoEntry: false })) {
						createdDirs.add(dirCursor);
					} else {
						break;
					}
					const parent = path.dirname(/* turbopackIgnore: true */ dirCursor);
					if (parent === dirCursor) break;
					dirCursor = parent;
				}
				fs.mkdirSync(/* turbopackIgnore: true */ destDir, { recursive: true });
				const physicalDestDir = fs.realpathSync.native(/* turbopackIgnore: true */ destDir);
				if (isSameOrInsidePath(realSourceDir, physicalDestDir) || !isSameOrInsidePath(physicalBundleRoot, physicalDestDir)) {
					throw new Error(`Bundle target directory physically escaped bundle root or entered source profile: ${destDir}`);
				}
				const stagedBytes = fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ stagingDir, ...rel.split("/")));
				if (sha256Hex(stagedBytes) !== fileChecksums[rel]) {
					throw new LegacyMigrationGuardError(
						`Bundle payload "${rel}" changed before publication. No manifest was published.`,
						"EXPORT_TOCTOU_CONFLICT",
					);
				}
				const prevStat = fs.lstatSync(/* turbopackIgnore: true */ dest, { throwIfNoEntry: false });
				if (prevStat && !prevStat.isSymbolicLink() && prevStat.isFile()) {
					const backupFile = path.join(/* turbopackIgnore: true */ prevBackupDir, ...rel.split("/"));
					fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(/* turbopackIgnore: true */ backupFile), { recursive: true });
					fs.copyFileSync(/* turbopackIgnore: true */ dest, backupFile);
					backedUpPayloads.set(rel, backupFile);
				} else if (!prevStat) {
					newlyCreatedPayloads.add(rel);
				}
				writePayloadFileAtomicSync(dest, stagedBytes);
				writtenPayloadRels.push(rel);
			}
			// Run the final source scan FIRST, then verify destination payloads IMMEDIATELY
			// before renaming manifest.json into place so a payload modification during the
			// source scan can never publish even a transient stale manifest.json.
			verifySourceUnchanged(true, "before publishing manifest.json");
			assertBundleTargetTreeSafe(resolvedBundle, realSourceDir, [...writtenPayloadRels, "manifest.json"]);
			verifyBundlePayloadsMatchChecksums(resolvedBundle, writtenPayloadRels, fileChecksums);

			const manifestTmp = `${manifestPath}.tmp-${randomUUID()}`;
			try {
				const fd = fs.openSync(/* turbopackIgnore: true */ manifestTmp, "wx", 0o644);
				try {
					fs.writeFileSync(fd, manifestBuffer);
					fs.fsyncSync(fd);
				} finally {
					fs.closeSync(fd);
				}
				renameWithWindowsRetrySync(manifestTmp, manifestPath, () => {
					assertBundleTargetTreeSafe(resolvedBundle, realSourceDir, ["manifest.json"]);
					verifyBundlePayloadsMatchChecksums(resolvedBundle, writtenPayloadRels, fileChecksums);
				});
				publishedManifest = true;
			} catch (manifestErr) {
				try {
					fs.unlinkSync(/* turbopackIgnore: true */ manifestTmp);
				} catch {
					/* ignore */
				}
				throw manifestErr;
			}
		}

		// 3. Post-publish verification (still holding the exclusive bundle export lock):
		//    verify source, published payloads, and manifest.json integrity so export
		//    never reports success with a tampered/corrupt bundle.
		try {
			verifySourceUnchanged(false, "while publishing manifest.json");
			verifyBundlePayloadsMatchChecksums(resolvedBundle, stagedPayloadRels, fileChecksums);
			const publishedManifestPath = path.join(/* turbopackIgnore: true */ resolvedBundle, "manifest.json");
			const manifestStat = fs.lstatSync(/* turbopackIgnore: true */ publishedManifestPath, { throwIfNoEntry: false });
			if (
				!manifestStat ||
				manifestStat.isSymbolicLink() ||
				!manifestStat.isFile() ||
				sha256Hex(fs.readFileSync(/* turbopackIgnore: true */ publishedManifestPath)) !== manifestSha256
			) {
				throw new LegacyMigrationGuardError(
					"Published manifest.json changed or disappeared during export finalization. No bundle was published.",
					"EXPORT_TOCTOU_CONFLICT",
				);
			}
		} catch (err) {
			if (err instanceof LegacyMigrationGuardError && err.code === "EXPORT_TOCTOU_CONFLICT") throw err;
			throw new LegacyMigrationGuardError(
				`Source profile or bundle changed while publishing manifest.json (${err instanceof Error ? err.message : String(err)}). No bundle was published.`,
				"EXPORT_TOCTOU_CONFLICT",
			);
		}
	} catch (err) {
		if (publishedByRename && !bundleExistedBefore) {
			// Invalidate manifest.json FIRST (non-throwing) so recursive removal is never
			// skipped on a status error, then check final manifest state AFTER rmSync.
			const manifestPath = path.join(/* turbopackIgnore: true */ resolvedBundle, "manifest.json");
			invalidateManifestSync(manifestPath);
			try {
				fs.rmSync(/* turbopackIgnore: true */ resolvedBundle, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
			} catch {
				/* directory may remain partially held on Windows; final manifest state is verified below */
			}
			if (!isPathConfirmedAbsentSync(manifestPath)) {
				const baseMsg = err instanceof Error ? err.message : String(err);
				throw new LegacyMigrationGuardError(
					`${baseMsg} Cleanup could not remove or rename "${manifestPath}"; delete the incomplete bundle directory "${resolvedBundle}" manually.`,
					"EXPORT_TOCTOU_CONFLICT",
				);
			}
		} else if (writtenPayloadRels.length > 0 || publishedManifest) {
			const manifestPath = path.join(/* turbopackIgnore: true */ resolvedBundle, "manifest.json");
			const hasBackups = backedUpPayloads.size > 0 || prevManifestBackupPath !== null;
			// Fail closed: preserve backup copies until rollback confirms every backup was restored.
			if (hasBackups && stagingDir) {
				preserveBackupStagingDir = true;
			}
			const rollback = rollbackExistingExportBundle(
				resolvedBundle,
				writtenPayloadRels,
				backedUpPayloads,
				newlyCreatedPayloads,
				createdDirs,
				publishedManifest,
				prevManifestBackupPath,
			);
			if (rollback.allRestored) {
				preserveBackupStagingDir = false;
			}
			const diagnosticParts: string[] = [];
			if (!rollback.allRestored && stagingDir) {
				const prevBackupDir = path.join(/* turbopackIgnore: true */ stagingDir, ".prev-backup");
				// Clean up only the aborted new staged payloads; keep .prev-backup intact.
				try {
					for (const entry of fs.readdirSync(/* turbopackIgnore: true */ stagingDir)) {
						if (entry === ".prev-backup") continue;
						try {
							fs.rmSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ stagingDir, entry), {
								recursive: true,
								force: true,
							});
						} catch {
							/* best-effort cleanup of non-backup staged entries */
						}
					}
				} catch {
					/* ignore */
				}
				diagnosticParts.push(
					`Rollback could not restore [${rollback.failedRels.join(", ")}]; original backup copies were preserved at "${prevBackupDir}".`,
				);
			}
			if (!rollback.manifestInvalidated) {
				diagnosticParts.push(
					`Warning: "${manifestPath}" could not be removed or verified absent and may still remain on disk.`,
				);
			}
			if (diagnosticParts.length > 0) {
				const baseMsg = err instanceof Error ? err.message : String(err);
				const fullMsg = `${baseMsg} ${diagnosticParts.join(" ")}`;
				if (err instanceof LegacyMigrationGuardError) {
					throw new LegacyMigrationGuardError(fullMsg, err.code);
				}
				throw new Error(fullMsg);
			}
		}
		throw err;
	} finally {
		if (!publishedByRename && !preserveBackupStagingDir && stagingDir) {
			try {
				fs.rmSync(/* turbopackIgnore: true */ stagingDir, { recursive: true, force: true });
			} catch {
				/* best-effort staging cleanup */
			}
		}
		exportLock.release();
	}

	return {
		sourceDir: realSourceDir,
		bundleDir: resolvedBundle,
		manifest,
		diagnostics,
		skippedOrphans: {
			attachmentIds: skippedOrphanAttachmentIds,
			sourceFiles: skippedOrphanSourceFiles,
			totalCount: skippedOrphanAttachmentIds.length + skippedOrphanSourceFiles.length,
		},
		excludedSecrets,
		legacyLedgers,
	};
}

function createEmptyImportReport(
	bundleDir: string,
	targetDir: string,
	targetPlatform: string,
	dryRun: boolean,
): MigrationImportReport {
	return {
		mode: dryRun ? "dry-run" : "apply",
		dryRun,
		bundleDir,
		targetDir,
		targetPlatform,
		bytesWrittenToTarget: 0,
		integrity: { valid: true, errors: [] },
		chats: {
			create: [],
			update: [],
			skipServerNewer: [],
			skipUnchanged: [],
			skipNewerSchema: [],
		},
		attachments: {
			ingest: [],
			alreadyPresent: [],
		},
		graph: {
			nodesAdded: 0,
			nodesSkipped: 0,
			chainsAdded: 0,
			chainsSkipped: 0,
			sessionsAdded: 0,
			sessionsSkipped: 0,
			coverageAdded: 0,
			coverageUpdated: 0,
			coverageSkipped: 0,
			sourcesAdded: 0,
			sourcesUpdated: 0,
			sourcesPreserved: 0,
			sourceOrganizationChanged: false,
			positionsChanged: false,
			renderSettingsChanged: false,
			legacyLedgersDetected: [],
		},
		settings: {
			action: "none",
			strippedWindowsFolders: [],
			preservedRestricted: null,
		},
		jobs: {
			create: [],
			update: [],
			skipServerNewer: [],
			skipUnchanged: [],
		},
		prompts: {
			create: [],
			skipExisting: [],
		},
		themes: {
			create: [],
			skipExisting: [],
		},
		diagnostics: [],
	};
}

interface InternalApplyPlan {
	report: MigrationImportReport;
	library: ReturnType<typeof planLibraryRestore>;
	attachmentsToIngest: Array<{ entry: MigrationBundleAttachmentEntry; bytes: Buffer }>;
	chatsToWrite: Array<{ id: string; jsonText: string }>;
	settingsToWrite: { jsonText: string } | null;
	graphWrites: {
		nodesAppend: GraphNode[];
		chainsAppend: GraphChain[];
		sessionsAppend: SessionCheckpoint[];
		coverageLines: CoverageEntry[] | null;
		coverageAppend: CoverageEntry[];
		sourcesMap: Record<string, NotesSource> | null;
		sourceOrganization: SourceOrganization | null;
		positions: { positions: Record<string, Position>; updatedAt: string } | null;
		renderSettings: ReturnType<typeof sanitizeRenderSettings> | null;
		writeFormatStamp: boolean;
	};
	jobsToWrite: Array<{ id: string; record: JobRecord; jsonText: string }>;
	promptsToWrite: Array<{ segmentPath: string; text: string }>;
	themesToWrite: Array<{ id: string; jsonText: string }>;
	learnerWrites: {
		competenciesJson: string | null;
		evidenceJsonl: string | null;
		watchpointsJson: string | null;
		observationsJson: string | null;
		curatorStateJson: string | null;
	};
	goalsToWrite: Array<{ id: string; jsonText: string }>;
	examSimsToWrite: Array<{ id: string; jsonText: string }>;
}

function inspectBundleTreeForSecurity(
	realBundleDir: string,
	currentDir: string,
	prefix: string,
	errors: string[],
): void {
	const entries = fs.readdirSync(/* turbopackIgnore: true */ currentDir, { withFileTypes: true });
	for (const entry of entries) {
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		const full = path.join(/* turbopackIgnore: true */ currentDir, entry.name);
		const stat = fs.lstatSync(/* turbopackIgnore: true */ full, { throwIfNoEntry: false });
		if (!stat || stat.isSymbolicLink()) {
			errors.push(`Symlink detected inside bundle: ${rel}`);
			continue;
		}
		if (!isValidBundleRelativePath(rel)) {
			errors.push(`Unsafe bundle path detected: ${rel}`);
			continue;
		}
		if (isSecretRelativePath(rel)) {
			errors.push(`Forbidden secret or debug file in bundle: ${rel}`);
			continue;
		}
		if (stat.isDirectory()) {
			inspectBundleTreeForSecurity(realBundleDir, full, rel, errors);
		}
	}
}

function buildImportPlan(options: PlanProfileImportOptions, dryRun: boolean): InternalApplyPlan {
	const targetPlatform = options.targetPlatform ?? process.platform;
	const resolvedBundle = path.resolve(/* turbopackIgnore: true */ options.bundleDir);
	const resolvedTarget = path.resolve(/* turbopackIgnore: true */ options.targetDir);
	const report = createEmptyImportReport(resolvedBundle, resolvedTarget, targetPlatform, dryRun);

	const emptyPlan = (): InternalApplyPlan => ({
		report,
		library: null,
		attachmentsToIngest: [],
		chatsToWrite: [],
		settingsToWrite: null,
		graphWrites: {
			nodesAppend: [],
			chainsAppend: [],
			sessionsAppend: [],
			coverageLines: null,
			coverageAppend: [],
			sourcesMap: null,
			sourceOrganization: null,
			positions: null,
			renderSettings: null,
			writeFormatStamp: false,
		},
		jobsToWrite: [],
		promptsToWrite: [],
		themesToWrite: [],
		learnerWrites: {
			competenciesJson: null,
			evidenceJsonl: null,
			watchpointsJson: null,
			observationsJson: null,
			curatorStateJson: null,
		},
		goalsToWrite: [],
		examSimsToWrite: [],
	});

	const bundleStat = fs.lstatSync(/* turbopackIgnore: true */ resolvedBundle, { throwIfNoEntry: false });
	if (!bundleStat || bundleStat.isSymbolicLink() || !bundleStat.isDirectory()) {
		report.integrity.valid = false;
		report.integrity.errors.push(`Bundle directory is missing or invalid: ${options.bundleDir}`);
		return emptyPlan();
	}
	const realBundleDir = fs.realpathSync(/* turbopackIgnore: true */ resolvedBundle);

	// Check targetDir is not a symlink if it exists, and validate standard target subpaths
	const targetStat = fs.lstatSync(/* turbopackIgnore: true */ resolvedTarget, { throwIfNoEntry: false });
	let realTargetDir: string | null = null;
	if (targetStat) {
		if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
			report.integrity.valid = false;
			report.integrity.errors.push(`Target directory is a symlink or not a directory: ${options.targetDir}`);
			return emptyPlan();
		}
		realTargetDir = fs.realpathSync(/* turbopackIgnore: true */ resolvedTarget);

		validateTargetSubpath(realTargetDir, ["settings.json"], "file", report.integrity.errors);
		for (const dirName of ["chats", "jobs", "prompts", "themes", "graph", "attachments", "learner", "goals", "exams-sim"] as const) {
			validateTargetSubpath(realTargetDir, [dirName], "dir", report.integrity.errors);
		}
		for (const learnerFile of [
			"competencies.json",
			"evidence.jsonl",
			"watchpoints.json",
			"observations.json",
			"curator-state.json",
		] as const) {
			validateTargetSubpath(realTargetDir, ["learner", learnerFile], "file", report.integrity.errors);
		}
		for (const graphFile of [
			"format.json",
			"nodes.jsonl",
			"chains.jsonl",
			"sessions.jsonl",
			"coverage.jsonl",
			"sources.json",
			"source-organization.json",
			"positions.json",
			"render-settings.json",
		] as const) {
			validateTargetSubpath(realTargetDir, ["graph", graphFile], "file", report.integrity.errors);
		}
	}

	// Scan entire bundle tree for symlinks, unsafe paths, or forbidden secret files
	inspectBundleTreeForSecurity(realBundleDir, realBundleDir, "", report.integrity.errors);
	if (report.integrity.errors.length > 0) {
		report.integrity.valid = false;
		return emptyPlan();
	}

	const manifestPath = path.join(/* turbopackIgnore: true */ realBundleDir, "manifest.json");
	const manifestRead = readFileNoSymlink(realBundleDir, manifestPath);
	if (!manifestRead.ok) {
		report.integrity.valid = false;
		report.integrity.errors.push("Bundle manifest.json is missing or unreadable.");
		return emptyPlan();
	}

	let manifest: MigrationBundleManifest;
	try {
		manifest = parseMigrationBundleManifest(JSON.parse(manifestRead.bytes.toString("utf8")));
	} catch (err) {
		report.integrity.valid = false;
		report.integrity.errors.push(err instanceof Error ? err.message : String(err));
		return emptyPlan();
	}

	report.diagnostics.push(...manifest.diagnostics);

	// Verify every fileChecksum
	const bundleBuffers = new Map<string, Buffer>();
	for (const [rel, expectedSha] of Object.entries(manifest.fileChecksums)) {
		if (!isValidBundleRelativePath(rel) || isSecretRelativePath(rel)) {
			report.integrity.errors.push(`Invalid or forbidden path in manifest.fileChecksums: ${rel}`);
			continue;
		}
		const full = path.join(/* turbopackIgnore: true */ realBundleDir, ...rel.split("/"));
		const read = readFileNoSymlink(realBundleDir, full);
		if (!read.ok) {
			report.integrity.errors.push(`Missing or symlinked bundle file: ${rel}`);
			continue;
		}
		const actualSha = sha256Hex(read.bytes);
		if (actualSha !== expectedSha) {
			report.integrity.errors.push(`Checksum mismatch for ${rel}: expected ${expectedSha}, got ${actualSha}`);
			continue;
		}
		bundleBuffers.set(rel, read.bytes);
	}

	// Verify every attachment payload (SHA-256 + magic bytes + polyglot/APNG rejection + size limit)
	const attachmentsToIngest: Array<{ entry: MigrationBundleAttachmentEntry; bytes: Buffer }> = [];
	for (const entry of manifest.attachments) {
		if (!Object.hasOwn(manifest.fileChecksums, entry.bundlePath)) {
			report.integrity.errors.push(`Attachment ${entry.id} missing checksum entry for ${entry.bundlePath}`);
			continue;
		}
		const bytes = bundleBuffers.get(entry.bundlePath);
		if (!bytes) {
			report.integrity.errors.push(`Attachment ${entry.id} payload bytes unavailable for ${entry.bundlePath}`);
			continue;
		}
		const actualSha = sha256Hex(bytes);
		if (actualSha !== entry.id) {
			report.integrity.errors.push(`Attachment ${entry.id} SHA-256 mismatch (got ${actualSha})`);
			continue;
		}
		if (bytes.byteLength !== entry.sizeBytes) {
			report.integrity.errors.push(`Attachment ${entry.id} byte length mismatch`);
			continue;
		}
		const sniffed = detectAttachmentMimeType(bytes, {
			filename: entry.filename,
			declaredMimeType: entry.mimeType,
		});
		if (!sniffed || sniffed !== entry.mimeType) {
			report.integrity.errors.push(`Attachment ${entry.id} failed MIME sniffing (declared ${entry.mimeType}, detected ${sniffed ?? "none"})`);
			continue;
		}
		const kind = attachmentKindForMime(sniffed);
		if (!kind || bytes.byteLength > attachmentMaxBytesForKind(kind)) {
			report.integrity.errors.push(`Attachment ${entry.id} exceeds size limit`);
			continue;
		}
		if (entry.metaBundlePath) {
			if (!Object.hasOwn(manifest.fileChecksums, entry.metaBundlePath)) {
				report.integrity.errors.push(`Attachment ${entry.id} missing checksum entry for ${entry.metaBundlePath}`);
				continue;
			}
			const metaBytes = bundleBuffers.get(entry.metaBundlePath);
			if (!metaBytes) {
				report.integrity.errors.push(`Attachment ${entry.id} missing metadata file ${entry.metaBundlePath}`);
				continue;
			}
			try {
				const parsedMeta = parseAttachmentMetaRecord(JSON.parse(metaBytes.toString("utf8")));
				if (parsedMeta.id !== entry.id) {
					report.integrity.errors.push(`Attachment ${entry.id} meta id mismatch`);
					continue;
				}
			} catch (err) {
				report.integrity.errors.push(`Invalid attachment metadata ${entry.metaBundlePath}: ${err instanceof Error ? err.message : String(err)}`);
				continue;
			}
		}

		// Check target attachment paths for symlinks/escapes and whether already present (strictly read-only)
		let alreadyPresent = false;
		if (realTargetDir) {
			const sanitizedFilename = sanitizeAttachmentFilename(entry.filename, sniffed);
			const dirOk = validateTargetSubpath(realTargetDir, ["attachments", entry.id], "dir", report.integrity.errors);
			const metaOk = validateTargetSubpath(realTargetDir, ["attachments", `${entry.id}.meta.json`], "file", report.integrity.errors);
			const fileOk = validateTargetSubpath(realTargetDir, ["attachments", entry.id, sanitizedFilename], "file", report.integrity.errors);
			let existingMetaFileOk = true;
			if (metaOk) {
				const targetMetaPath = path.join(/* turbopackIgnore: true */ realTargetDir, "attachments", `${entry.id}.meta.json`);
				const targetMetaRead = readFileNoSymlink(realTargetDir, targetMetaPath);
				if (!targetMetaRead.ok && targetMetaRead.reason === "symlink") {
					pushUniqueError(report.integrity.errors, `Target path cannot be a symbolic link: attachments/${entry.id}.meta.json`);
					existingMetaFileOk = false;
				} else if (targetMetaRead.ok) {
					try {
						const existingMeta = parseAttachmentMetaRecord(JSON.parse(targetMetaRead.bytes.toString("utf8")));
						if (
							existingMeta.id === entry.id &&
							!validateTargetSubpath(realTargetDir, ["attachments", entry.id, existingMeta.filename], "file", report.integrity.errors)
						) {
							existingMetaFileOk = false;
						}
					} catch {
						// corrupt existing meta file will be overwritten cleanly if non-symlink
					}
				}
			}
			if (!dirOk || !metaOk || !fileOk || !existingMetaFileOk) {
				continue;
			}
			const existing = resolveAttachmentFile(entry.id, realTargetDir);
			if (existing) {
				const existingBytes = fs.readFileSync(/* turbopackIgnore: true */ existing.filePath);
				if (sha256Hex(existingBytes) === entry.id) {
					alreadyPresent = true;
				}
			}
		}
		if (alreadyPresent) {
			report.attachments.alreadyPresent.push(entry.id);
		} else {
			report.attachments.ingest.push(entry.id);
			attachmentsToIngest.push({ entry, bytes });
		}
	}

	// Check graph format.json compatibility on both bundle and target
	const bundleFormatBytes = bundleBuffers.get("graph/format.json");
	if (bundleFormatBytes) {
		try {
			const parsed = JSON.parse(bundleFormatBytes.toString("utf8")) as { version?: unknown };
			if (typeof parsed.version === "number" && parsed.version > CURRENT_GRAPH_FORMAT_VERSION) {
				report.integrity.errors.push(`Bundle graph format version ${parsed.version} > ${CURRENT_GRAPH_FORMAT_VERSION}`);
			}
		} catch {
			report.integrity.errors.push("Bundle graph/format.json is invalid JSON");
		}
	}
	let targetHasFormatStamp = false;
	if (realTargetDir) {
		const targetFormatRead = readFileNoSymlink(
			realTargetDir,
			path.join(/* turbopackIgnore: true */ realTargetDir, "graph", "format.json"),
		);
		if (targetFormatRead.ok) {
			targetHasFormatStamp = true;
			try {
				const parsed = JSON.parse(targetFormatRead.bytes.toString("utf8")) as { version?: unknown };
				if (typeof parsed.version === "number" && parsed.version > CURRENT_GRAPH_FORMAT_VERSION) {
					report.integrity.errors.push(`Target graph format version ${parsed.version} > ${CURRENT_GRAPH_FORMAT_VERSION}`);
				}
			} catch {
				// corrupt sidecar reads as unstamped v1 per graph-format.ts
			}
		} else if (targetFormatRead.reason === "symlink") {
			report.integrity.errors.push("Target graph/format.json is a symlink");
		}
	}

	if (report.integrity.errors.length > 0) {
		report.integrity.valid = false;
		return emptyPlan();
	}

	const plan = emptyPlan();
	try {
		plan.library = planLibraryRestore(bundleBuffers, resolvedTarget, "merge", !dryRun);
	} catch (error) {
		report.integrity.valid = false;
		report.integrity.errors.push(error instanceof Error ? error.message : "Could not validate Study Library.");
		return emptyPlan();
	}
	plan.attachmentsToIngest = attachmentsToIngest;

	// Plan Chats
	for (const rel of [...bundleBuffers.keys()].filter((k) => k.startsWith("chats/") && k.endsWith(".json")).sort()) {
		const id = rel.slice("chats/".length, -".json".length);
		if (!SAFE_RECORD_ID_RE.test(id)) continue;
		if (realTargetDir && !validateTargetSubpath(realTargetDir, ["chats", `${id}.json`], "file", report.integrity.errors)) {
			continue;
		}
		const incomingBytes = bundleBuffers.get(rel)!;
		let incoming: ChatRecordWithModifiedAt;
		try {
			incoming = JSON.parse(incomingBytes.toString("utf8")) as ChatRecordWithModifiedAt;
		} catch {
			continue;
		}
		if (!realTargetDir) {
			report.chats.create.push(id);
			plan.chatsToWrite.push({ id, jsonText: incomingBytes.toString("utf8") });
			continue;
		}
		const targetChatRead = readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "chats", `${id}.json`));
		if (!targetChatRead.ok) {
			if (targetChatRead.reason === "symlink" || targetChatRead.reason === "not_file") {
				pushUniqueError(report.integrity.errors, `Target chat path is invalid (${targetChatRead.reason}): chats/${id}.json`);
				continue;
			}
			report.chats.create.push(id);
			plan.chatsToWrite.push({ id, jsonText: incomingBytes.toString("utf8") });
			continue;
		}
		let existing: ChatRecordWithModifiedAt;
		try {
			existing = JSON.parse(targetChatRead.bytes.toString("utf8")) as ChatRecordWithModifiedAt;
		} catch {
			report.chats.update.push(id);
			plan.chatsToWrite.push({ id, jsonText: incomingBytes.toString("utf8") });
			continue;
		}
		if (typeof existing.version === "number" && existing.version > CURRENT_CHAT_VERSION) {
			report.chats.skipNewerSchema.push(id);
			continue;
		}
		const existingIso = effectiveChatModifiedAt(existing);
		const incomingIso = effectiveChatModifiedAt(incoming);
		const existingMs = parseTimestampOrNegInf(existingIso);
		const incomingMs = parseTimestampOrNegInf(incomingIso);

		if (existingMs > incomingMs) {
			report.chats.skipServerNewer.push(id);
			report.diagnostics.push({
				code: "newer_server_record",
				severity: "info",
				location: `chats/${id}.json`,
				chatId: id,
				message: `Preserved newer server chat ${id} (${existingIso} > ${incomingIso}).`,
			});
		} else if (existingMs === incomingMs) {
			if (canonicalJsonString(existing) === canonicalJsonString(incoming)) {
				report.chats.skipUnchanged.push(id);
			} else {
				report.chats.skipServerNewer.push(id);
				report.diagnostics.push({
					code: "newer_server_record",
					severity: "info",
					location: `chats/${id}.json`,
					chatId: id,
					message: `Preserved existing server chat ${id} (equal timestamp with differing content).`,
				});
			}
		} else {
			report.chats.update.push(id);
			plan.chatsToWrite.push({ id, jsonText: incomingBytes.toString("utf8") });
		}
	}

	// Plan Settings
	const settingsBytes = bundleBuffers.get("settings.json");
	if (settingsBytes) {
		try {
			const parsed = JSON.parse(settingsBytes.toString("utf8"));
			const sanitized = sanitizeUserSettings(parsed);
			if (sanitized) {
				if (sanitized.agent?.fileAccess) {
					const faSanitized = sanitizeFileAccessSettingsForPlatform(sanitized.agent.fileAccess, targetPlatform);
					sanitized.agent = { ...sanitized.agent, fileAccess: faSanitized.settings };
					report.settings.strippedWindowsFolders = faSanitized.removedWindowsFolders;
					report.settings.preservedRestricted = faSanitized.settings.restricted;
					for (const folder of faSanitized.removedWindowsFolders) {
						report.diagnostics.push({
							code: "incompatible_file_access_folder",
							severity: "warning",
							location: "settings.json:agent.fileAccess.folders",
							path: folder,
							message: `Stripped incompatible Windows folder '${folder}' from fileAccess.folders for ${targetPlatform}.`,
						});
					}
					if (
						faSanitized.removedWindowsFolders.length > 0 &&
						faSanitized.settings.restricted &&
						faSanitized.settings.folders.length === 0
					) {
						report.diagnostics.push({
							code: "file_access_all_folders_stripped",
							severity: "warning",
							location: "settings.json:agent.fileAccess",
							message: "All configured fileAccess folders were Windows paths and were stripped; restricted mode remains enabled with no allowed folders until a server path is added.",
						});
					}
				}
				const incomingSettingsText = `${JSON.stringify(sanitized, null, "\t")}\n`;
				if (realTargetDir && !validateTargetSubpath(realTargetDir, ["settings.json"], "file", report.integrity.errors)) {
					// integrity error already recorded
				} else {
					const targetSettingsRead = realTargetDir
						? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "settings.json"))
						: { ok: false as const, reason: "missing" as const };
					if (!targetSettingsRead.ok) {
						if (targetSettingsRead.reason === "symlink" || targetSettingsRead.reason === "not_file") {
							pushUniqueError(report.integrity.errors, `Target settings.json is invalid (${targetSettingsRead.reason})`);
						} else {
							report.settings.action = "create";
							plan.settingsToWrite = { jsonText: incomingSettingsText };
						}
					} else {
						let existingSettings: UserSettings | null = null;
						try {
							existingSettings = sanitizeUserSettings(JSON.parse(targetSettingsRead.bytes.toString("utf8")));
						} catch {
							existingSettings = null;
						}
						if (existingSettings && canonicalJsonString(existingSettings) === canonicalJsonString(sanitized)) {
							report.settings.action = "skip_unchanged";
						} else {
							const incomingMs = parseTimestampOrNegInf(manifest.settingsUpdatedAt);
							const targetMs = targetSettingsRead.stat.mtimeMs;
							if (existingSettings && (!Number.isFinite(incomingMs) || targetMs >= incomingMs)) {
								report.settings.action = "preserve_server";
								report.diagnostics.push({
									code: "newer_server_record",
									severity: "info",
									location: "settings.json",
									message: "Preserved existing/newer server settings.json.",
								});
							} else {
								report.settings.action = "update";
								plan.settingsToWrite = { jsonText: incomingSettingsText };
							}
						}
					}
				}
			}
		} catch {
			// already sanitized during export
		}
	}

	// Plan Graph
	let anyGraphWrite = false;

	// Legacy ledgers detected in bundle (reported cleanly, never deleted on source, not written as dead files to target)
	for (const legacy of manifest.legacyLedgers) {
		report.graph.legacyLedgersDetected.push(legacy);
		if (!report.diagnostics.some((d) => d.code === "legacy_ledger" && d.location === `graph/${legacy}`)) {
			report.diagnostics.push({
				code: "legacy_ledger",
				severity: "warning",
				location: `graph/${legacy}`,
				path: `graph/${legacy}`,
				message: `Bundle contains retired legacy ledger graph/${legacy}; active graph uses chains.jsonl and nodes.jsonl.`,
			});
		}
	}

	// nodes.jsonl
	const bundleNodesBytes = bundleBuffers.get("graph/nodes.jsonl");
	if (bundleNodesBytes) {
		const targetNodesRaw = realTargetDir
			? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "graph", "nodes.jsonl"))
			: { ok: false as const, reason: "missing" as const };
		if (!targetNodesRaw.ok && (targetNodesRaw.reason === "symlink" || targetNodesRaw.reason === "not_file")) {
			pushUniqueError(report.integrity.errors, `Target graph/nodes.jsonl is invalid (${targetNodesRaw.reason})`);
		}
		const targetNodes = targetNodesRaw.ok
			? parseJsonlLines(targetNodesRaw.bytes.toString("utf8")).lines.filter(isGraphNode)
			: [];
		const mergedNodes = new Map<string, { phrasings: Set<string>; provenance: ProvenancePoint[] }>();
		for (const node of targetNodes) {
			const entry = mergedNodes.get(node.id) ?? { phrasings: new Set<string>(), provenance: [] };
			if (node.statement) entry.phrasings.add(node.statement);
			for (const a of node.aliases) if (a) entry.phrasings.add(a);
			for (const pt of node.provenance) {
				if (!entry.provenance.some((p) => samePoint(p, pt))) entry.provenance.push(pt);
			}
			mergedNodes.set(node.id, entry);
		}
		const incomingNodes = parseJsonlLines(bundleNodesBytes.toString("utf8")).lines.filter(isGraphNode);
		for (const node of incomingNodes) {
			const existing = mergedNodes.get(node.id);
			if (!existing) {
				plan.graphWrites.nodesAppend.push(node);
				report.graph.nodesAdded++;
				anyGraphWrite = true;
				const phrasings = new Set<string>();
				if (node.statement) phrasings.add(node.statement);
				for (const a of node.aliases) if (a) phrasings.add(a);
				mergedNodes.set(node.id, { phrasings, provenance: [...node.provenance] });
			} else {
				const newPhrasing =
					(node.statement.length > 0 && !existing.phrasings.has(node.statement)) ||
					node.aliases.some((a) => a.length > 0 && !existing.phrasings.has(a));
				const newProv = node.provenance.some((pt) => !existing.provenance.some((p) => samePoint(p, pt)));
				if (newPhrasing || newProv) {
					plan.graphWrites.nodesAppend.push(node);
					report.graph.nodesAdded++;
					anyGraphWrite = true;
					if (node.statement) existing.phrasings.add(node.statement);
					for (const a of node.aliases) if (a) existing.phrasings.add(a);
					for (const pt of node.provenance) {
						if (!existing.provenance.some((p) => samePoint(p, pt))) existing.provenance.push(pt);
					}
				} else {
					report.graph.nodesSkipped++;
				}
			}
		}
	}

	// chains.jsonl
	const bundleChainsBytes = bundleBuffers.get("graph/chains.jsonl");
	if (bundleChainsBytes) {
		const targetChainsRaw = realTargetDir
			? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "graph", "chains.jsonl"))
			: { ok: false as const, reason: "missing" as const };
		if (!targetChainsRaw.ok && (targetChainsRaw.reason === "symlink" || targetChainsRaw.reason === "not_file")) {
			pushUniqueError(report.integrity.errors, `Target graph/chains.jsonl is invalid (${targetChainsRaw.reason})`);
		}
		const targetChains = targetChainsRaw.ok
			? parseJsonlLines(targetChainsRaw.bytes.toString("utf8")).lines.filter(isGraphChain)
			: [];
		const byKey = new Map<string, { id: string; provenance: ProvenancePoint[] }>();
		for (const chain of targetChains) {
			const key = chainKey(chain.premises, chain.conclusion);
			const existing = byKey.get(key) ?? { id: chain.id, provenance: [] };
			for (const pt of chain.provenance) {
				if (!existing.provenance.some((p) => samePoint(p, pt))) existing.provenance.push(pt);
			}
			byKey.set(key, existing);
		}
		const incomingChains = parseJsonlLines(bundleChainsBytes.toString("utf8")).lines.filter(isGraphChain);
		for (const chain of incomingChains) {
			const key = chainKey(chain.premises, chain.conclusion);
			const existing = byKey.get(key);
			if (!existing) {
				plan.graphWrites.chainsAppend.push(chain);
				report.graph.chainsAdded++;
				anyGraphWrite = true;
				byKey.set(key, { id: chain.id, provenance: [...chain.provenance] });
			} else {
				const hasNewProv = chain.provenance.some((pt) => !existing.provenance.some((p) => samePoint(p, pt)));
				if (hasNewProv) {
					plan.graphWrites.chainsAppend.push({ ...chain, id: existing.id });
					report.graph.chainsAdded++;
					anyGraphWrite = true;
					for (const pt of chain.provenance) {
						if (!existing.provenance.some((p) => samePoint(p, pt))) existing.provenance.push(pt);
					}
				} else {
					report.graph.chainsSkipped++;
				}
			}
		}
	}

	// sessions.jsonl
	const bundleSessionsBytes = bundleBuffers.get("graph/sessions.jsonl");
	if (bundleSessionsBytes) {
		const targetSessionsRaw = realTargetDir
			? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "graph", "sessions.jsonl"))
			: { ok: false as const, reason: "missing" as const };
		if (!targetSessionsRaw.ok && (targetSessionsRaw.reason === "symlink" || targetSessionsRaw.reason === "not_file")) {
			pushUniqueError(report.integrity.errors, `Target graph/sessions.jsonl is invalid (${targetSessionsRaw.reason})`);
		}
		const targetSessions = targetSessionsRaw.ok
			? parseJsonlLines(targetSessionsRaw.bytes.toString("utf8")).lines.filter(isCheckpoint)
			: [];
		const seen = new Set(targetSessions.map((s) => `${s.chatId}\u0000${s.foldedAt}`));
		const incomingSessions = parseJsonlLines(bundleSessionsBytes.toString("utf8")).lines.filter(isCheckpoint);
		for (const cp of incomingSessions) {
			const key = `${cp.chatId}\u0000${cp.foldedAt}`;
			if (seen.has(key)) {
				report.graph.sessionsSkipped++;
			} else {
				seen.add(key);
				plan.graphWrites.sessionsAppend.push(cp);
				report.graph.sessionsAdded++;
				anyGraphWrite = true;
			}
		}
	}

	// coverage.jsonl
	const bundleCoverageBytes = bundleBuffers.get("graph/coverage.jsonl");
	if (bundleCoverageBytes) {
		const targetCoverageRaw = realTargetDir
			? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "graph", "coverage.jsonl"))
			: { ok: false as const, reason: "missing" as const };
		if (!targetCoverageRaw.ok && (targetCoverageRaw.reason === "symlink" || targetCoverageRaw.reason === "not_file")) {
			pushUniqueError(report.integrity.errors, `Target graph/coverage.jsonl is invalid (${targetCoverageRaw.reason})`);
		}
		const targetCoverage = targetCoverageRaw.ok
			? parseJsonlLines(targetCoverageRaw.bytes.toString("utf8")).lines.filter(isCoverageEntry)
			: [];
		const byKey = new Map<string, CoverageEntry>();
		const orderedKeys: string[] = [];
		for (const entry of targetCoverage) {
			const key = `${entry.chatId}\u0000${entry.fp}`;
			if (!byKey.has(key)) orderedKeys.push(key);
			const prev = byKey.get(key);
			if (!prev || parseTimestampOrNegInf(entry.foldedAt) > parseTimestampOrNegInf(prev.foldedAt)) {
				byKey.set(key, entry);
			}
		}
		let updatedExisting = false;
		const incomingCoverage = parseJsonlLines(bundleCoverageBytes.toString("utf8")).lines.filter(isCoverageEntry);
		for (const entry of incomingCoverage) {
			const key = `${entry.chatId}\u0000${entry.fp}`;
			const existing = byKey.get(key);
			if (!existing) {
				byKey.set(key, entry);
				orderedKeys.push(key);
				plan.graphWrites.coverageAppend.push(entry);
				report.graph.coverageAdded++;
				anyGraphWrite = true;
			} else if (parseTimestampOrNegInf(entry.foldedAt) > parseTimestampOrNegInf(existing.foldedAt)) {
				byKey.set(key, entry);
				updatedExisting = true;
				report.graph.coverageUpdated++;
				anyGraphWrite = true;
			} else {
				report.graph.coverageSkipped++;
			}
		}
		if (updatedExisting) {
			plan.graphWrites.coverageLines = orderedKeys.map((k) => byKey.get(k)!);
		}
	}

	// sources.json
	const bundleSourcesBytes = bundleBuffers.get("graph/sources.json");
	if (bundleSourcesBytes) {
		try {
			const parsedIncoming = JSON.parse(bundleSourcesBytes.toString("utf8")) as Record<string, unknown>;
			const targetSourcesRead = realTargetDir
				? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "graph", "sources.json"))
				: { ok: false as const, reason: "missing" as const };
			if (!targetSourcesRead.ok && (targetSourcesRead.reason === "symlink" || targetSourcesRead.reason === "not_file")) {
				pushUniqueError(report.integrity.errors, `Target graph/sources.json is invalid (${targetSourcesRead.reason})`);
			}
			const mergedSources: Record<string, NotesSource> = {};
			if (targetSourcesRead.ok) {
				try {
					const parsedTarget = JSON.parse(targetSourcesRead.bytes.toString("utf8")) as Record<string, unknown>;
					if (isPlainRecord(parsedTarget)) {
						for (const [k, v] of Object.entries(parsedTarget)) {
							if (isNotesSource(v)) setOwnProp(mergedSources, k, v);
						}
					}
				} catch {
					// ignore corrupt target
				}
			}
			let sourcesChanged = false;
			if (isPlainRecord(parsedIncoming)) {
				for (const [id, rawSrc] of Object.entries(parsedIncoming)) {
					if (!isNotesSource(rawSrc)) continue;
					const existing = Object.hasOwn(mergedSources, id) ? mergedSources[id] : undefined;
					if (!existing) {
						setOwnProp(mergedSources, id, rawSrc);
						report.graph.sourcesAdded++;
						sourcesChanged = true;
					} else {
						const incomingMs = parseTimestampOrNegInf(rawSrc.importedAt);
						const existingMs = parseTimestampOrNegInf(existing.importedAt);
						const unionExtractions = [...(existing.extractions ?? [])];
						const seenStarts = new Set(unionExtractions.map((e) => e.startedAt));
						let extractionsAdded = false;
						for (const ext of rawSrc.extractions ?? []) {
							if (!seenStarts.has(ext.startedAt)) {
								seenStarts.add(ext.startedAt);
								unionExtractions.push(ext);
								extractionsAdded = true;
							}
						}
						if (incomingMs > existingMs) {
							setOwnProp(mergedSources, id, {
								...rawSrc,
								...(unionExtractions.length > 0 ? { extractions: unionExtractions } : {}),
							});
							report.graph.sourcesUpdated++;
							sourcesChanged = true;
						} else if (extractionsAdded) {
							setOwnProp(mergedSources, id, { ...existing, extractions: unionExtractions });
							report.graph.sourcesUpdated++;
							sourcesChanged = true;
						} else {
							report.graph.sourcesPreserved++;
						}
					}
				}
			}
			if (sourcesChanged) {
				plan.graphWrites.sourcesMap = mergedSources;
				anyGraphWrite = true;
			}
		} catch {
			// ignore
		}
	}

	// source-organization.json
	const bundleOrgBytes = bundleBuffers.get("graph/source-organization.json");
	if (bundleOrgBytes) {
		try {
			const incomingOrg = parseSourceOrganization(JSON.parse(bundleOrgBytes.toString("utf8")));
			const targetOrgRead = realTargetDir
				? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "graph", "source-organization.json"))
				: { ok: false as const, reason: "missing" as const };
			if (!targetOrgRead.ok && (targetOrgRead.reason === "symlink" || targetOrgRead.reason === "not_file")) {
				pushUniqueError(report.integrity.errors, `Target graph/source-organization.json is invalid (${targetOrgRead.reason})`);
			}
			let baseOrg: SourceOrganization = emptySourceOrganization();
			let hadTargetOrg = false;
			if (targetOrgRead.ok) {
				try {
					baseOrg = parseSourceOrganization(JSON.parse(targetOrgRead.bytes.toString("utf8")));
					hadTargetOrg = true;
				} catch {
					baseOrg = emptySourceOrganization();
				}
			}
			const folderIds = new Set(baseOrg.folders.map((f) => f.id));
			const mergedFolders = [...baseOrg.folders];
			for (const folder of incomingOrg.folders) {
				if (!folderIds.has(folder.id)) {
					mergedFolders.push(folder);
					folderIds.add(folder.id);
				}
			}
			const mergedPlacements: SourceOrganization["placements"] = {};
			for (const [sourceId, placement] of Object.entries(baseOrg.placements)) {
				if (Object.hasOwn(baseOrg.placements, sourceId)) {
					setOwnProp(mergedPlacements, sourceId, placement);
				}
			}
			for (const [sourceId, placement] of Object.entries(incomingOrg.placements)) {
				if (!Object.hasOwn(mergedPlacements, sourceId)) {
					if (placement.folderId === null || folderIds.has(placement.folderId)) {
						setOwnProp(mergedPlacements, sourceId, placement);
					}
				}
			}
			const mergedOrg = parseSourceOrganization({
				version: 1,
				folders: mergedFolders,
				placements: mergedPlacements,
			});
			if (!hadTargetOrg || canonicalJsonString(mergedOrg) !== canonicalJsonString(baseOrg)) {
				plan.graphWrites.sourceOrganization = mergedOrg;
				report.graph.sourceOrganizationChanged = true;
				anyGraphWrite = true;
			}
		} catch {
			// ignore
		}
	}

	// positions.json
	const bundlePositionsBytes = bundleBuffers.get("graph/positions.json");
	if (bundlePositionsBytes) {
		try {
			const incomingParsed = JSON.parse(bundlePositionsBytes.toString("utf8")) as {
				positions?: Record<string, Position>;
				updatedAt?: string;
			};
			const incomingPos: Record<string, Position> = {};
			if (isPlainRecord(incomingParsed.positions)) {
				for (const [k, v] of Object.entries(incomingParsed.positions)) setOwnProp(incomingPos, k, v);
			}
			const incomingUpdatedAt = typeof incomingParsed.updatedAt === "string" ? incomingParsed.updatedAt : "";
			const targetPosRead = realTargetDir
				? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "graph", "positions.json"))
				: { ok: false as const, reason: "missing" as const };
			if (!targetPosRead.ok) {
				if (targetPosRead.reason === "symlink" || targetPosRead.reason === "not_file") {
					pushUniqueError(report.integrity.errors, `Target graph/positions.json is invalid (${targetPosRead.reason})`);
				} else {
					plan.graphWrites.positions = { positions: incomingPos, updatedAt: incomingUpdatedAt || manifest.exportedAt };
					report.graph.positionsChanged = true;
					anyGraphWrite = true;
				}
			} else {
				const targetParsed = JSON.parse(targetPosRead.bytes.toString("utf8")) as {
					positions?: Record<string, Position>;
					updatedAt?: string;
				};
				const targetPos = isPlainRecord(targetParsed.positions) ? targetParsed.positions : {};
				const targetUpdatedAt = typeof targetParsed.updatedAt === "string" ? targetParsed.updatedAt : "";
				const incomingMs = parseTimestampOrNegInf(incomingUpdatedAt);
				const targetMs = parseTimestampOrNegInf(targetUpdatedAt);
				const mergedPos: Record<string, Position> = {};
				let nextUpdatedAt: string;
				if (incomingMs > targetMs) {
					for (const [k, v] of Object.entries(targetPos)) setOwnProp(mergedPos, k, v);
					for (const [k, v] of Object.entries(incomingPos)) setOwnProp(mergedPos, k, v);
					nextUpdatedAt = incomingUpdatedAt;
				} else {
					for (const [k, v] of Object.entries(incomingPos)) setOwnProp(mergedPos, k, v);
					for (const [k, v] of Object.entries(targetPos)) setOwnProp(mergedPos, k, v);
					nextUpdatedAt = targetUpdatedAt || incomingUpdatedAt || manifest.exportedAt;
				}
				const nextObj = { positions: mergedPos, updatedAt: nextUpdatedAt };
				if (canonicalJsonString(nextObj) !== canonicalJsonString({ positions: targetPos, updatedAt: targetUpdatedAt })) {
					plan.graphWrites.positions = nextObj;
					report.graph.positionsChanged = true;
					anyGraphWrite = true;
				}
			}
		} catch {
			// ignore
		}
	}

	// render-settings.json
	const bundleRenderBytes = bundleBuffers.get("graph/render-settings.json");
	if (bundleRenderBytes) {
		const targetRenderRead = realTargetDir
			? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "graph", "render-settings.json"))
			: { ok: false as const, reason: "missing" as const };
		if (!targetRenderRead.ok) {
			if (targetRenderRead.reason === "symlink" || targetRenderRead.reason === "not_file") {
				pushUniqueError(report.integrity.errors, `Target graph/render-settings.json is invalid (${targetRenderRead.reason})`);
			} else {
				try {
					plan.graphWrites.renderSettings = sanitizeRenderSettings(JSON.parse(bundleRenderBytes.toString("utf8")));
					report.graph.renderSettingsChanged = true;
					anyGraphWrite = true;
				} catch {
					// ignore
				}
			}
		}
	}

	if (anyGraphWrite && !targetHasFormatStamp) {
		plan.graphWrites.writeFormatStamp = true;
	}

	// Plan Jobs
	for (const rel of [...bundleBuffers.keys()].filter((k) => k.startsWith("jobs/") && k.endsWith(".json")).sort()) {
		const id = rel.slice("jobs/".length, -".json".length);
		if (!SAFE_RECORD_ID_RE.test(id)) continue;
		if (realTargetDir && !validateTargetSubpath(realTargetDir, ["jobs", `${id}.json`], "file", report.integrity.errors)) {
			continue;
		}
		const bytes = bundleBuffers.get(rel)!;
		let incoming: JobRecord;
		try {
			incoming = JSON.parse(bytes.toString("utf8")) as JobRecord;
		} catch {
			continue;
		}
		const targetJobRead = realTargetDir
			? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "jobs", `${id}.json`))
			: { ok: false as const, reason: "missing" as const };
		if (!targetJobRead.ok) {
			if (targetJobRead.reason === "symlink" || targetJobRead.reason === "not_file") {
				pushUniqueError(report.integrity.errors, `Target job path is invalid (${targetJobRead.reason}): jobs/${id}.json`);
				continue;
			}
			report.jobs.create.push(id);
			plan.jobsToWrite.push({ id, record: incoming, jsonText: bytes.toString("utf8") });
			continue;
		}
		try {
			const existing = JSON.parse(targetJobRead.bytes.toString("utf8")) as JobRecord;
			const incomingMs = parseTimestampOrNegInf(incoming.updatedAt);
			const existingMs = parseTimestampOrNegInf(existing.updatedAt);
			if (existingMs > incomingMs) {
				report.jobs.skipServerNewer.push(id);
				report.diagnostics.push({
					code: "newer_server_record",
					severity: "info",
					location: `jobs/${id}.json`,
					message: `Preserved newer server job ${id}.`,
				});
			} else if (existingMs === incomingMs) {
				if (canonicalJsonString(existing) === canonicalJsonString(incoming)) {
					report.jobs.skipUnchanged.push(id);
				} else {
					report.jobs.skipServerNewer.push(id);
					report.diagnostics.push({
						code: "newer_server_record",
						severity: "info",
						location: `jobs/${id}.json`,
						message: `Preserved existing server job ${id} (equal timestamp with differing content).`,
					});
				}
			} else {
				report.jobs.update.push(id);
				plan.jobsToWrite.push({ id, record: incoming, jsonText: bytes.toString("utf8") });
			}
		} catch {
			report.jobs.update.push(id);
			plan.jobsToWrite.push({ id, record: incoming, jsonText: bytes.toString("utf8") });
		}
	}

	// Plan Prompts
	for (const rel of [...bundleBuffers.keys()].filter((k) => k.startsWith("prompts/") && k.endsWith(".md")).sort()) {
		const seg = rel.slice("prompts/".length);
		if (!isValidSegmentPath(seg)) continue;
		const promptSegs = ["prompts", ...seg.split("/")];
		if (realTargetDir && !validateTargetSubpath(realTargetDir, promptSegs, "file", report.integrity.errors)) {
			continue;
		}
		const targetPromptRead = realTargetDir
			? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, ...promptSegs))
			: { ok: false as const, reason: "missing" as const };
		if (targetPromptRead.ok) {
			report.prompts.skipExisting.push(seg);
		} else if (targetPromptRead.reason === "symlink" || targetPromptRead.reason === "not_file") {
			pushUniqueError(report.integrity.errors, `Target prompt path is invalid (${targetPromptRead.reason}): prompts/${seg}`);
		} else {
			report.prompts.create.push(seg);
			plan.promptsToWrite.push({ segmentPath: seg, text: bundleBuffers.get(rel)!.toString("utf8") });
		}
	}

	// Plan Themes
	for (const rel of [...bundleBuffers.keys()].filter((k) => k.startsWith("themes/") && k.endsWith(".json")).sort()) {
		const id = rel.slice("themes/".length, -".json".length);
		if (!isThemeId(id) || isBuiltinThemeId(id)) continue;
		if (realTargetDir && !validateTargetSubpath(realTargetDir, ["themes", `${id}.json`], "file", report.integrity.errors)) {
			continue;
		}
		const targetThemeRead = realTargetDir
			? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "themes", `${id}.json`))
			: { ok: false as const, reason: "missing" as const };
		if (targetThemeRead.ok) {
			report.themes.skipExisting.push(id);
		} else if (targetThemeRead.reason === "symlink" || targetThemeRead.reason === "not_file") {
			pushUniqueError(report.integrity.errors, `Target theme path is invalid (${targetThemeRead.reason}): themes/${id}.json`);
		} else {
			try {
				const sanitized = sanitizeThemeFile(JSON.parse(bundleBuffers.get(rel)!.toString("utf8")));
				if (sanitized) {
					report.themes.create.push(id);
					plan.themesToWrite.push({ id, jsonText: `${JSON.stringify(sanitized, null, "\t")}\n` });
				}
			} catch {
				// ignore
			}
		}
	}

	// Plan M1–M5: Learner Memory, Goals, and Exam Simulations
	const hasLearnerInBundle = [...bundleBuffers.keys()].some((k) => k.startsWith("learner/"));
	if (hasLearnerInBundle) {
		const learnerSummary = {
			competenciesMerged: 0,
			evidenceMerged: 0,
			watchpointsMerged: 0,
			observationsMerged: 0,
		};

		const planLearnerArray = (
			filename: "competencies.json" | "watchpoints.json" | "observations.json",
			unionFields: readonly string[],
		): { jsonText: string | null; count: number } => {
			const bundleBytes = bundleBuffers.get(`learner/${filename}`);
			if (!bundleBytes) return { jsonText: null, count: 0 };
			let incoming: unknown[] = [];
			try {
				const parsed = JSON.parse(bundleBytes.toString("utf8")) as unknown;
				if (Array.isArray(parsed)) incoming = parsed;
			} catch {
				return { jsonText: null, count: 0 };
			}
			const targetRead = realTargetDir
				? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "learner", filename))
				: { ok: false as const, reason: "missing" as const };
			if (!targetRead.ok && (targetRead.reason === "symlink" || targetRead.reason === "not_file")) {
				pushUniqueError(report.integrity.errors, `Target learner/${filename} is invalid (${targetRead.reason})`);
				return { jsonText: null, count: 0 };
			}
			let existing: unknown[] = [];
			if (targetRead.ok) {
				try {
					const parsed = JSON.parse(targetRead.bytes.toString("utf8")) as unknown;
					if (Array.isArray(parsed)) existing = parsed;
				} catch {
					existing = [];
				}
			}
			const res = mergeMigrationJsonArrayById(existing, incoming, unionFields);
			if (!res.changed) return { jsonText: null, count: 0 };
			return { jsonText: `${JSON.stringify(res.merged, null, "\t")}\n`, count: res.addedOrUpdated };
		};

		const compPlan = planLearnerArray("competencies.json", ["aliases", "goalIds", "roadmapNodeIds"]);
		plan.learnerWrites.competenciesJson = compPlan.jsonText;
		learnerSummary.competenciesMerged = compPlan.count;

		const wpPlan = planLearnerArray("watchpoints.json", ["competencyIds", "evidenceIds"]);
		plan.learnerWrites.watchpointsJson = wpPlan.jsonText;
		learnerSummary.watchpointsMerged = wpPlan.count;

		const obsPlan = planLearnerArray("observations.json", ["competencyIds", "evidenceIds"]);
		plan.learnerWrites.observationsJson = obsPlan.jsonText;
		learnerSummary.observationsMerged = obsPlan.count;

		const bundleEvidenceBytes = bundleBuffers.get("learner/evidence.jsonl");
		if (bundleEvidenceBytes) {
			const targetEvRead = realTargetDir
				? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "learner", "evidence.jsonl"))
				: { ok: false as const, reason: "missing" as const };
			if (!targetEvRead.ok && (targetEvRead.reason === "symlink" || targetEvRead.reason === "not_file")) {
				pushUniqueError(report.integrity.errors, `Target learner/evidence.jsonl is invalid (${targetEvRead.reason})`);
			} else {
				const existingLines = targetEvRead.ok
					? parseJsonlLines(targetEvRead.bytes.toString("utf8")).lines.filter((l): l is Record<string, unknown> => isPlainRecord(l))
					: [];
				const incomingLines = parseJsonlLines(bundleEvidenceBytes.toString("utf8")).lines.filter(
					(l): l is Record<string, unknown> => isPlainRecord(l),
				);
				const byKey = new Map<string, Record<string, unknown>>();
				for (const item of existingLines) {
					const k = typeof item.dedupeKey === "string" ? item.dedupeKey : typeof item.id === "string" ? item.id : canonicalJsonString(item);
					byKey.set(k, item);
				}
				let mergedCount = 0;
				for (const item of incomingLines) {
					const k = typeof item.dedupeKey === "string" ? item.dedupeKey : typeof item.id === "string" ? item.id : canonicalJsonString(item);
					const prev = byKey.get(k);
					const prevAdj = Array.isArray(prev?.adjustments) ? prev.adjustments.length : 0;
					const incAdj = Array.isArray(item.adjustments) ? item.adjustments.length : 0;
					if (!prev || incAdj > prevAdj) {
						byKey.set(k, item);
						mergedCount++;
					}
				}
				if (mergedCount > 0 || (!targetEvRead.ok && byKey.size > 0)) {
					const allEntries = [...byKey.values()];
					plan.learnerWrites.evidenceJsonl =
						allEntries.map((r) => JSON.stringify(r)).join("\n") + (allEntries.length ? "\n" : "");
					learnerSummary.evidenceMerged = mergedCount;
				}
			}
		}

		const bundleCuratorBytes = bundleBuffers.get("learner/curator-state.json");
		if (bundleCuratorBytes) {
			const targetCurRead = realTargetDir
				? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "learner", "curator-state.json"))
				: { ok: false as const, reason: "missing" as const };
			if (!targetCurRead.ok) {
				if (targetCurRead.reason === "symlink" || targetCurRead.reason === "not_file") {
					pushUniqueError(report.integrity.errors, `Target learner/curator-state.json is invalid (${targetCurRead.reason})`);
				} else {
					plan.learnerWrites.curatorStateJson = bundleCuratorBytes.toString("utf8");
				}
			} else {
				try {
					const inc = JSON.parse(bundleCuratorBytes.toString("utf8")) as { lastRunAt?: string };
					const cur = JSON.parse(targetCurRead.bytes.toString("utf8")) as { lastRunAt?: string };
					if (parseTimestampOrNegInf(inc.lastRunAt) > parseTimestampOrNegInf(cur.lastRunAt)) {
						plan.learnerWrites.curatorStateJson = bundleCuratorBytes.toString("utf8");
					}
				} catch {
					plan.learnerWrites.curatorStateJson = bundleCuratorBytes.toString("utf8");
				}
			}
		}

		report.learner = learnerSummary;
	}

	const goalBundleKeys = [...bundleBuffers.keys()].filter((k) => k.startsWith("goals/") && k.endsWith(".json")).sort();
	if (goalBundleKeys.length > 0) {
		report.goals = { create: [], update: [], skipServerNewer: [], skipUnchanged: [] };
		for (const rel of goalBundleKeys) {
			const id = rel.slice("goals/".length, -".json".length);
			if (!SAFE_RECORD_ID_RE.test(id)) continue;
			if (realTargetDir && !validateTargetSubpath(realTargetDir, ["goals", `${id}.json`], "file", report.integrity.errors)) {
				continue;
			}
			const bytes = bundleBuffers.get(rel)!;
			let incoming: Record<string, unknown>;
			try {
				const parsed = JSON.parse(bytes.toString("utf8")) as unknown;
				if (!isPlainRecord(parsed)) continue;
				incoming = parsed;
			} catch {
				continue;
			}
			const targetRead = realTargetDir
				? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "goals", `${id}.json`))
				: { ok: false as const, reason: "missing" as const };
			if (!targetRead.ok) {
				if (targetRead.reason === "symlink" || targetRead.reason === "not_file") {
					pushUniqueError(report.integrity.errors, `Target goal path is invalid (${targetRead.reason}): goals/${id}.json`);
					continue;
				}
				report.goals.create.push(id);
				plan.goalsToWrite.push({ id, jsonText: bytes.toString("utf8") });
				continue;
			}
			try {
				const existing = JSON.parse(targetRead.bytes.toString("utf8")) as Record<string, unknown>;
				const incomingMs = parseTimestampOrNegInf(incoming.updatedAt);
				const existingMs = parseTimestampOrNegInf(existing.updatedAt);
				if (existingMs > incomingMs) {
					report.goals.skipServerNewer.push(id);
				} else if (existingMs === incomingMs) {
					if (canonicalJsonString(existing) === canonicalJsonString(incoming)) {
						report.goals.skipUnchanged.push(id);
					} else {
						report.goals.skipServerNewer.push(id);
					}
				} else {
					report.goals.update.push(id);
					plan.goalsToWrite.push({ id, jsonText: bytes.toString("utf8") });
				}
			} catch {
				report.goals.update.push(id);
				plan.goalsToWrite.push({ id, jsonText: bytes.toString("utf8") });
			}
		}
	}

	const examSimBundleKeys = [...bundleBuffers.keys()].filter((k) => k.startsWith("exams-sim/") && k.endsWith(".json")).sort();
	if (examSimBundleKeys.length > 0) {
		report.examSims = { create: [], update: [], skipServerNewer: [], skipUnchanged: [] };
		for (const rel of examSimBundleKeys) {
			const id = rel.slice("exams-sim/".length, -".json".length);
			if (!SAFE_RECORD_ID_RE.test(id)) continue;
			if (realTargetDir && !validateTargetSubpath(realTargetDir, ["exams-sim", `${id}.json`], "file", report.integrity.errors)) {
				continue;
			}
			const bytes = bundleBuffers.get(rel)!;
			let incoming: Record<string, unknown>;
			try {
				const parsed = JSON.parse(bytes.toString("utf8")) as unknown;
				if (!isPlainRecord(parsed)) continue;
				incoming = parsed;
			} catch {
				continue;
			}
			const targetRead = realTargetDir
				? readFileNoSymlink(realTargetDir, path.join(/* turbopackIgnore: true */ realTargetDir, "exams-sim", `${id}.json`))
				: { ok: false as const, reason: "missing" as const };
			if (!targetRead.ok) {
				if (targetRead.reason === "symlink" || targetRead.reason === "not_file") {
					pushUniqueError(report.integrity.errors, `Target exam simulation path is invalid (${targetRead.reason}): exams-sim/${id}.json`);
					continue;
				}
				report.examSims.create.push(id);
				plan.examSimsToWrite.push({ id, jsonText: bytes.toString("utf8") });
				continue;
			}
			try {
				const existing = JSON.parse(targetRead.bytes.toString("utf8")) as Record<string, unknown>;
				const exRank = MIGRATION_EXAM_STATUS_RANK[String(existing.status ?? "")] ?? -1;
				const inRank = MIGRATION_EXAM_STATUS_RANK[String(incoming.status ?? "")] ?? -1;
				const incomingMs = parseTimestampOrNegInf(incoming.updatedAt);
				const existingMs = parseTimestampOrNegInf(existing.updatedAt);
				if (inRank > exRank) {
					report.examSims.update.push(id);
					plan.examSimsToWrite.push({ id, jsonText: bytes.toString("utf8") });
				} else if (exRank > inRank) {
					report.examSims.skipServerNewer.push(id);
				} else if (existingMs > incomingMs) {
					report.examSims.skipServerNewer.push(id);
				} else if (existingMs === incomingMs) {
					if (canonicalJsonString(existing) === canonicalJsonString(incoming)) {
						report.examSims.skipUnchanged.push(id);
					} else {
						report.examSims.skipServerNewer.push(id);
					}
				} else {
					report.examSims.update.push(id);
					plan.examSimsToWrite.push({ id, jsonText: bytes.toString("utf8") });
				}
			} catch {
				report.examSims.update.push(id);
				plan.examSimsToWrite.push({ id, jsonText: bytes.toString("utf8") });
			}
		}
	}

	if (report.integrity.errors.length > 0) {
		report.integrity.valid = false;
		return emptyPlan();
	}

	return plan;
}

/**
 * Plan a migration import strictly read-only on `targetDir`.
 * Writes ZERO bytes to `targetDir` (never calls `mkdirSync` on target).
 *
 * Runs the shared fail-closed guards first when the target exists: an active
 * `.profile.lock`, a v0.9 SQLite database marker, or an unresolved
 * restore/migration journal rejects the plan with zero target writes.
 */
export function planProfileImport(options: PlanProfileImportOptions): MigrationImportReport {
	const resolvedTarget = path.resolve(/* turbopackIgnore: true */ options.targetDir);
	const targetStat = fs.lstatSync(/* turbopackIgnore: true */ resolvedTarget, { throwIfNoEntry: false });
	if (targetStat && !targetStat.isSymbolicLink() && targetStat.isDirectory()) {
		assertNoProfileLockReadOnly(resolvedTarget);
		assertLegacyProfileDirCompatible(resolvedTarget, "import");
	}
	return buildImportPlan(options, true).report;
}

/**
 * Execute or dry-run a profile import.
 * - `dryRun: true` writes ZERO bytes to `targetDir` and is strictly read-only.
 * - `dryRun: false` performs a read-only `.profile.lock` pre-check (so even a
 *   same-process active lease fails closed), then acquires the shared OS owner
 *   lease (`acquireProfileOwnerLock`) BEFORE SQLite/recovery marker checks,
 *   planning, validation, and the first write, and holds it until the last
 *   write completes. It refuses to touch v0.9 SQLite profiles, profiles with an
 *   unresolved restore/migration journal, or profiles owned by another live
 *   process.
 *
 * Honest limitation: this legacy offline v0.8 JSON pipeline has NO cross-domain
 * transaction. It is strictly restricted to pure offline v0.8 JSON profiles;
 * v0.9 SQLite profiles must use the transactional V2 backup/restore workflow
 * (`POST /api/backups/import` or In-App Backup & Restore) instead.
 */
export function importProfile(options: ImportProfileOptions): MigrationImportReport {
	if (options.dryRun) {
		return planProfileImport(options);
	}

	const resolvedTarget = path.resolve(/* turbopackIgnore: true */ options.targetDir);
	const targetStat = fs.lstatSync(/* turbopackIgnore: true */ resolvedTarget, { throwIfNoEntry: false });
	if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isDirectory())) {
		// Preserve the existing invalid-target integrity-error contract without
		// acquiring a lease or creating the target.
		const { report } = buildImportPlan(options, false);
		report.bytesWrittenToTarget = 0;
		return report;
	}
	const targetExistedBefore = targetStat !== undefined;

	// Same-process active leases must fail closed too: assertProfileAccessAllowedReadOnly
	// tolerates our own non-exclusive lease, so check the on-disk lock explicitly.
	if (targetExistedBefore) {
		assertNoProfileLockReadOnly(resolvedTarget);
	}

	// Fail-closed TOCTOU protection: hold the shared owner lease before any
	// marker check, planning, validation, or target write. A concurrently
	// starting v0.9 server can therefore never race this import.
	const lease: ProfileOwnerLease = acquireProfileOwnerLock(resolvedTarget);
	let wroteAnyData = false;
	try {
		// Under the held lease, reject SQLite profiles and interrupted
		// restore/migration journals before planning or writing anything.
		assertLegacyProfileDirCompatible(resolvedTarget, "import");

		const plan = buildImportPlan(options, false);
		const { report } = plan;

		if (!report.integrity.valid) {
			report.bytesWrittenToTarget = 0;
			return report;
		}

		options._onLockAcquired?.({ lockPath: lease.lockPath, dataDir: lease.dataDir });
		wroteAnyData = true;

		const targetDir = report.targetDir;
		let bytesWritten = applyLibraryRestore(plan.library, targetDir);

		const ensureDir = (dir: string): void => {
			fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true });
		};

		// 1. Attachments via M1 storeAttachment
		for (const item of plan.attachmentsToIngest) {
			const stored = storeAttachment({
				bytes: item.bytes,
				filename: item.entry.filename,
				mimeType: item.entry.mimeType,
				dataDir: targetDir,
				createdAt: item.entry.createdAt,
			});
			if (!stored.deduplicated) {
				bytesWritten += item.bytes.byteLength + Buffer.byteLength(JSON.stringify(stored.meta, null, "\t") + "\n", "utf8");
			}
		}

		// 2. Chats
		if (plan.chatsToWrite.length > 0) {
			const chatsDir = path.join(/* turbopackIgnore: true */ targetDir, "chats");
			ensureDir(chatsDir);
			for (const item of plan.chatsToWrite) {
				const dest = path.join(/* turbopackIgnore: true */ chatsDir, `${item.id}.json`);
				writeFileAtomicSync(dest, item.jsonText, { allowInPlaceFallback: true });
				bytesWritten += Buffer.byteLength(item.jsonText, "utf8");
			}
		}

		// 3. Settings
		if (plan.settingsToWrite) {
			ensureDir(targetDir);
			const dest = path.join(/* turbopackIgnore: true */ targetDir, "settings.json");
			writeFileAtomicSync(dest, plan.settingsToWrite.jsonText, { allowInPlaceFallback: true });
			bytesWritten += Buffer.byteLength(plan.settingsToWrite.jsonText, "utf8");
		}

		// 4. Graph
		const graphDir = path.join(/* turbopackIgnore: true */ targetDir, "graph");
		const appendJsonlAtomic = (filename: string, newRecords: unknown[]): void => {
			if (newRecords.length === 0) return;
			ensureDir(graphDir);
			const dest = path.join(/* turbopackIgnore: true */ graphDir, filename);
			let existing = "";
			try {
				existing = fs.readFileSync(/* turbopackIgnore: true */ dest, "utf8");
			} catch {
				existing = "";
			}
			const prefix = existing.length > 0 && !existing.endsWith("\n") ? `${existing}\n` : existing;
			const addition = `${newRecords.map((r) => JSON.stringify(r)).join("\n")}\n`;
			const nextText = prefix + addition;
			writeFileAtomicSync(dest, nextText, { allowInPlaceFallback: false });
			removeLeftoverTemps(dest);
			bytesWritten += Buffer.byteLength(addition, "utf8");
		};

		appendJsonlAtomic("nodes.jsonl", plan.graphWrites.nodesAppend);
		appendJsonlAtomic("chains.jsonl", plan.graphWrites.chainsAppend);
		appendJsonlAtomic("sessions.jsonl", plan.graphWrites.sessionsAppend);

		if (plan.graphWrites.coverageLines !== null) {
			ensureDir(graphDir);
			const dest = path.join(/* turbopackIgnore: true */ graphDir, "coverage.jsonl");
			const text = plan.graphWrites.coverageLines.map((r) => JSON.stringify(r)).join("\n") + (plan.graphWrites.coverageLines.length ? "\n" : "");
			writeFileAtomicSync(dest, text, { allowInPlaceFallback: false });
			removeLeftoverTemps(dest);
			bytesWritten += Buffer.byteLength(text, "utf8");
		} else {
			appendJsonlAtomic("coverage.jsonl", plan.graphWrites.coverageAppend);
		}

		if (plan.graphWrites.sourcesMap !== null) {
			ensureDir(graphDir);
			const dest = path.join(/* turbopackIgnore: true */ graphDir, "sources.json");
			const text = `${JSON.stringify(plan.graphWrites.sourcesMap, null, "\t")}\n`;
			writeFileAtomicSync(dest, text, { allowInPlaceFallback: true });
			bytesWritten += Buffer.byteLength(text, "utf8");
		}

		if (plan.graphWrites.sourceOrganization !== null) {
			ensureDir(graphDir);
			const dest = path.join(/* turbopackIgnore: true */ graphDir, "source-organization.json");
			const text = `${JSON.stringify(plan.graphWrites.sourceOrganization, null, "\t")}\n`;
			writeFileAtomicSync(dest, text, { allowInPlaceFallback: false });
			removeLeftoverTemps(dest);
			bytesWritten += Buffer.byteLength(text, "utf8");
		}

		if (plan.graphWrites.positions !== null) {
			ensureDir(graphDir);
			const dest = path.join(/* turbopackIgnore: true */ graphDir, "positions.json");
			const text = `${JSON.stringify(plan.graphWrites.positions, null, "\t")}\n`;
			writeFileAtomicSync(dest, text, { allowInPlaceFallback: false });
			removeLeftoverTemps(dest);
			bytesWritten += Buffer.byteLength(text, "utf8");
		}

		if (plan.graphWrites.renderSettings !== null) {
			ensureDir(graphDir);
			const dest = path.join(/* turbopackIgnore: true */ graphDir, "render-settings.json");
			const text = `${JSON.stringify(plan.graphWrites.renderSettings, null, "\t")}\n`;
			writeFileAtomicSync(dest, text, { allowInPlaceFallback: true });
			bytesWritten += Buffer.byteLength(text, "utf8");
		}

		if (plan.graphWrites.writeFormatStamp) {
			ensureDir(graphDir);
			const dest = path.join(/* turbopackIgnore: true */ graphDir, "format.json");
			const text = `${JSON.stringify({ version: CURRENT_GRAPH_FORMAT_VERSION }, null, "\t")}\n`;
			writeFileAtomicSync(dest, text, { allowInPlaceFallback: true });
			bytesWritten += Buffer.byteLength(text, "utf8");
		}

		// 5. Jobs
		if (plan.jobsToWrite.length > 0) {
			const jobsDir = path.join(/* turbopackIgnore: true */ targetDir, "jobs");
			ensureDir(jobsDir);
			for (const item of plan.jobsToWrite) {
				const strict = item.record.kind === "plugin" || item.record.plugin !== undefined;
				const dest = path.join(/* turbopackIgnore: true */ jobsDir, `${item.id}.json`);
				writeFileAtomicSync(dest, item.jsonText, {
					allowInPlaceFallback: !strict,
					...(strict ? { mode: 0o600 } : {}),
				});
				bytesWritten += Buffer.byteLength(item.jsonText, "utf8");
			}
		}

		// 6. Prompts
		if (plan.promptsToWrite.length > 0) {
			const promptsDir = path.join(/* turbopackIgnore: true */ targetDir, "prompts");
			for (const item of plan.promptsToWrite) {
				const dest = path.join(/* turbopackIgnore: true */ promptsDir, ...item.segmentPath.split("/"));
				ensureDir(path.dirname(/* turbopackIgnore: true */ dest));
				writeFileAtomicSync(dest, item.text, { allowInPlaceFallback: true });
				bytesWritten += Buffer.byteLength(item.text, "utf8");
			}
		}

		// 7. Themes
		if (plan.themesToWrite.length > 0) {
			const themesDir = path.join(/* turbopackIgnore: true */ targetDir, "themes");
			ensureDir(themesDir);
			for (const item of plan.themesToWrite) {
				const dest = path.join(/* turbopackIgnore: true */ themesDir, `${item.id}.json`);
				writeFileAtomicSync(dest, item.jsonText, { allowInPlaceFallback: false });
				removeLeftoverTemps(dest);
				bytesWritten += Buffer.byteLength(item.jsonText, "utf8");
			}
		}

		// 8. M1–M5 Platform Data (learner/, goals/, exams-sim/)
		let anyActivityRelevantWrite = plan.chatsToWrite.length > 0;
		const learnerTargetDir = path.join(/* turbopackIgnore: true */ targetDir, "learner");
		const learnerFileWrites: Array<[string, string | null]> = [
			["competencies.json", plan.learnerWrites.competenciesJson],
			["evidence.jsonl", plan.learnerWrites.evidenceJsonl],
			["watchpoints.json", plan.learnerWrites.watchpointsJson],
			["observations.json", plan.learnerWrites.observationsJson],
			["curator-state.json", plan.learnerWrites.curatorStateJson],
		];
		for (const [filename, text] of learnerFileWrites) {
			if (text === null) continue;
			ensureDir(learnerTargetDir);
			const dest = path.join(/* turbopackIgnore: true */ learnerTargetDir, filename);
			writeFileAtomicSync(dest, text, { allowInPlaceFallback: true });
			bytesWritten += Buffer.byteLength(text, "utf8");
			anyActivityRelevantWrite = true;
		}

		if (plan.goalsToWrite.length > 0) {
			const goalsTargetDir = path.join(/* turbopackIgnore: true */ targetDir, "goals");
			ensureDir(goalsTargetDir);
			for (const item of plan.goalsToWrite) {
				const dest = path.join(/* turbopackIgnore: true */ goalsTargetDir, `${item.id}.json`);
				writeFileAtomicSync(dest, item.jsonText, { allowInPlaceFallback: true });
				bytesWritten += Buffer.byteLength(item.jsonText, "utf8");
				anyActivityRelevantWrite = true;
			}
		}

		if (plan.examSimsToWrite.length > 0) {
			const examsTargetDir = path.join(/* turbopackIgnore: true */ targetDir, "exams-sim");
			ensureDir(examsTargetDir);
			for (const item of plan.examSimsToWrite) {
				const dest = path.join(/* turbopackIgnore: true */ examsTargetDir, `${item.id}.json`);
				writeFileAtomicSync(dest, item.jsonText, { allowInPlaceFallback: true });
				bytesWritten += Buffer.byteLength(item.jsonText, "utf8");
				anyActivityRelevantWrite = true;
			}
		}

		if (anyActivityRelevantWrite) {
			try {
				fs.rmSync(/* turbopackIgnore: true */ path.join(targetDir, "activity-index.json"), { force: true });
			} catch {
				/* ignore */
			}
		}

		report.bytesWrittenToTarget = bytesWritten;
		return report;
	} finally {
		lease.release();
		if (!targetExistedBefore && !wroteAnyData) {
			// The lease created the directory; restore the "target did not exist"
			// contract for rejected bundles (non-recursive on purpose).
			try {
				fs.rmdirSync(/* turbopackIgnore: true */ resolvedTarget);
			} catch {
				/* leave a non-empty/raced directory untouched */
			}
		}
	}
}
