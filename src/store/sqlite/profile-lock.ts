import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";

export const PROFILE_LOCK_FILENAME = ".profile.lock";

export type ProfileLockFailureReason = "active" | "stale" | "unreadable" | "lost";

/**
 * Thrown when a profile directory (`LH_DATA_DIR`) cannot be acquired because another active process
 * owns it, because a stale/unreadable `.profile.lock` remains on disk (automatic takeover is
 * intentionally disabled), or because lock ownership was lost externally.
 */
export class ProfileLockError extends Error {
	readonly code = "PROFILE_LOCKED";
	readonly dataDir: string;
	readonly lockPath: string;
	readonly ownerPid: number | null;
	readonly reason: ProfileLockFailureReason;

	constructor(
		message: string,
		dataDir: string,
		ownerPid: number | null = null,
		reason: ProfileLockFailureReason = "active",
		lockPath?: string,
	) {
		super(message);
		this.name = "ProfileLockError";
		this.dataDir = dataDir;
		this.ownerPid = ownerPid;
		this.reason = reason;
		this.lockPath = lockPath ?? path.join(/* turbopackIgnore: true */ dataDir, PROFILE_LOCK_FILENAME);
	}
}

/**
 * Thrown when an in-process caller tries to open or mutate a profile while an exclusive
 * maintenance operation (backup restore/merge, recovery, or legacy migration) holds the profile.
 */
export class ProfileExclusiveLockError extends Error {
	readonly code = "PROFILE_EXCLUSIVE_LOCK";
	readonly dataDir: string;
	readonly reason: string;

	constructor(message: string, dataDir: string, reason: string) {
		super(message);
		this.name = "ProfileExclusiveLockError";
		this.dataDir = dataDir;
		this.reason = reason;
	}
}

export interface ProfileOwnerLease {
	readonly dataDir: string;
	readonly lockPath: string;
	readonly ownerToken: string;
	release(): void;
}

interface ProfileLockFilePayload {
	version: 1;
	pid: number;
	ownerToken: string;
	acquiredAt: string;
}

interface ProfileLockEntry {
	key: string;
	dataDir: string;
	lockPath: string;
	fd: number;
	ownerToken: string;
	acquiredAt: string;
	explicitRefs: number;
	dbRefs: number;
	exclusiveToken: symbol | null;
	exclusiveReason: string | null;
}

const LOCK_REGISTRY_KEY = "__lhProfileLockRegistry_v1";
const EXIT_HOOK_KEY = "__lhProfileLockExitHookRegistered_v1";

function getLockRegistry(): Map<string, ProfileLockEntry> {
	const g = globalThis as Record<string, unknown>;
	let registry = g[LOCK_REGISTRY_KEY] as Map<string, ProfileLockEntry> | undefined;
	if (!registry) {
		registry = new Map<string, ProfileLockEntry>();
		g[LOCK_REGISTRY_KEY] = registry;
	}
	return registry;
}

function ensureProcessExitCleanup(): void {
	const g = globalThis as Record<string, unknown>;
	if (g[EXIT_HOOK_KEY]) return;
	g[EXIT_HOOK_KEY] = true;
	process.once("exit", () => {
		releaseAllProfileLocks();
	});
}

function resolveProfileDir(dataDir?: string): { dataDir: string; key: string; lockPath: string } {
	const resolved = path.resolve(/* turbopackIgnore: true */ dataDir ?? PATHS.data);
	const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
	const lockPath = path.join(/* turbopackIgnore: true */ resolved, PROFILE_LOCK_FILENAME);
	return { dataDir: resolved, key, lockPath };
}

function sleepSyncMs(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Conservatively determine whether `pid` is still running on this host.
 * Only `ESRCH` confirms that the process does not exist; `EPERM` or any unexpected error
 * is treated conservatively as alive.
 */
function isProcessAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === "ESRCH") return false;
		return true;
	}
}

function readLockFilePayload(lockPath: string): ProfileLockFilePayload | null {
	try {
		const raw = fs.readFileSync(/* turbopackIgnore: true */ lockPath, "utf8").trim();
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<ProfileLockFilePayload>;
		if (
			parsed &&
			parsed.version === 1 &&
			typeof parsed.pid === "number" &&
			Number.isInteger(parsed.pid) &&
			parsed.pid > 0 &&
			typeof parsed.ownerToken === "string" &&
			parsed.ownerToken.length > 0
		) {
			return {
				version: 1,
				pid: parsed.pid,
				ownerToken: parsed.ownerToken,
				acquiredAt: typeof parsed.acquiredAt === "string" ? parsed.acquiredAt : "",
			};
		}
		return null;
	} catch {
		return null;
	}
}

function readLockFilePayloadWithWait(lockPath: string): ProfileLockFilePayload | null {
	// A racing creator may have just executed openSync("wx") and be writing its payload right now.
	const delays = [0, 5, 10, 20, 40, 40];
	for (const delay of delays) {
		if (delay > 0) sleepSyncMs(delay);
		if (!fs.lstatSync(/* turbopackIgnore: true */ lockPath, { throwIfNoEntry: false })) return null;
		const payload = readLockFilePayload(lockPath);
		if (payload) return payload;
	}
	return null;
}

function buildExistingLockError(dataDir: string, lockPath: string, existing: ProfileLockFilePayload | null): ProfileLockError {
	const recoveryHint =
		`Automatic takeover is disabled. Stop all LearnHarness processes for this profile and prevent automatic restarts ` +
		`(for example, quit all LearnHarness.exe / local Node processes on Windows, or run "sudo systemctl stop learnharness" on a Linux server). ` +
		`Only after confirming no process is running for this profile (if unsure, leave "${lockPath}" untouched), ` +
		`remove ONLY "${lockPath}" offline — never delete database sidecars (-wal/-shm/-journal) or restore journals (.restore-rollback-*). ` +
		`See docs/setup-and-operation.md (Section 6.4) for the full offline recovery procedure.`;

	if (!existing) {
		return new ProfileLockError(
			`Profile "${dataDir}" has an empty, unreadable, or incomplete lock file (${lockPath}). ${recoveryHint}`,
			dataDir,
			null,
			"unreadable",
			lockPath,
		);
	}

	// If same PID holds it without being in this isolate's registry, another Worker/isolate owns it.
	if (existing.pid === process.pid || isProcessAlive(existing.pid)) {
		return new ProfileLockError(
			`Profile "${dataDir}" is already owned by active process PID ${existing.pid} (${lockPath}). Concurrent multi-process access to the same profile is not supported.`,
			dataDir,
			existing.pid,
			"active",
			lockPath,
		);
	}

	return new ProfileLockError(
		`Profile "${dataDir}" has a stale lock file from terminated process PID ${existing.pid} (${lockPath}). ${recoveryHint}`,
		dataDir,
		existing.pid,
		"stale",
		lockPath,
	);
}

/**
 * Atomically create `.profile.lock` via `openSync("wx")`.
 *
 * Automatic stale-lock takeover is intentionally DISABLED: unlinking an existing lock path during
 * acquisition has an inherent TOCTOU race across processes (on both POSIX and Windows where libuv
 * opens files with `FILE_SHARE_DELETE`). Stale or empty/unreadable locks block cleanly and must be
 * recovered offline per `docs/setup-and-operation.md` (Section 6.4) only after confirming all
 * profile processes and automatic restarts are stopped.
 */
function createOsLockEntry(dataDir: string, key: string, lockPath: string): ProfileLockEntry {
	fs.mkdirSync(/* turbopackIgnore: true */ dataDir, { recursive: true });
	ensureProcessExitCleanup();

	const ownerToken = randomUUID();
	const acquiredAt = new Date().toISOString();
	const payload: ProfileLockFilePayload = {
		version: 1,
		pid: process.pid,
		ownerToken,
		acquiredAt,
	};

	let fd: number | null = null;
	try {
		fd = fs.openSync(/* turbopackIgnore: true */ lockPath, "wx", 0o600);
		fs.writeFileSync(fd, `${JSON.stringify(payload)}\n`, "utf8");
		fs.fsyncSync(fd);
		return {
			key,
			dataDir,
			lockPath,
			fd,
			ownerToken,
			acquiredAt,
			explicitRefs: 0,
			dbRefs: 0,
			exclusiveToken: null,
			exclusiveReason: null,
		};
	} catch (err) {
		if (fd !== null) {
			// We created this file exclusively via "wx" and failed before publishing ownership;
			// close and unlink our own incomplete file only if it is empty or matches our token.
			const onDisk = readLockFilePayload(lockPath);
			const isOursOrEmpty = onDisk === null || onDisk.ownerToken === ownerToken;
			if (process.platform !== "win32" && isOursOrEmpty) {
				try {
					fs.unlinkSync(/* turbopackIgnore: true */ lockPath);
				} catch {
					/* ignore */
				}
			}
			try {
				fs.closeSync(fd);
			} catch {
				/* ignore */
			}
			if (process.platform === "win32" && isOursOrEmpty) {
				try {
					const afterClose = readLockFilePayload(lockPath);
					if (afterClose === null || afterClose.ownerToken === ownerToken) {
						fs.unlinkSync(/* turbopackIgnore: true */ lockPath);
					}
				} catch {
					/* ignore */
				}
			}
		}

		const code = (err as NodeJS.ErrnoException).code;
		if (code !== "EEXIST") throw err;

		const existing = readLockFilePayloadWithWait(lockPath);
		throw buildExistingLockError(dataDir, lockPath, existing);
	}
}

function ensureProcessEntry(dataDir?: string): ProfileLockEntry {
	const { dataDir: resolved, key, lockPath } = resolveProfileDir(dataDir);
	const registry = getLockRegistry();
	const existing = registry.get(key);
	if (existing) {
		const onDisk = readLockFilePayload(existing.lockPath);
		if (!onDisk || onDisk.ownerToken !== existing.ownerToken) {
			throw new ProfileLockError(
				`Profile ownership lock for "${resolved}" was lost or replaced externally (${lockPath}).`,
				resolved,
				onDisk?.pid ?? null,
				"lost",
				lockPath,
			);
		}
		return existing;
	}
	const created = createOsLockEntry(resolved, key, lockPath);
	registry.set(key, created);
	return created;
}

function releaseEntryIfUnused(entry: ProfileLockEntry): void {
	if (entry.explicitRefs > 0 || entry.dbRefs > 0 || entry.exclusiveToken !== null) {
		return;
	}
	const registry = getLockRegistry();
	if (registry.get(entry.key) === entry) {
		registry.delete(entry.key);
	}

	if (process.platform !== "win32") {
		try {
			const onDisk = readLockFilePayload(entry.lockPath);
			if (onDisk?.ownerToken === entry.ownerToken) {
				fs.unlinkSync(/* turbopackIgnore: true */ entry.lockPath);
			}
		} catch {
			/* ignore */
		}
		try {
			fs.closeSync(entry.fd);
		} catch {
			/* ignore */
		}
		return;
	}

	// On Windows, close the held handle before unlinking, then verify ownerToken still matches.
	try {
		fs.closeSync(entry.fd);
	} catch {
		/* ignore */
	}
	try {
		const onDisk = readLockFilePayload(entry.lockPath);
		if (onDisk?.ownerToken === entry.ownerToken) {
			fs.unlinkSync(/* turbopackIgnore: true */ entry.lockPath);
		}
	} catch {
		/* ignore */
	}
}

/**
 * Explicitly acquire single-writer process ownership for `dataDir`.
 * An explicit lease remains held across `closeAppDb()` until `lease.release()` or process exit.
 */
export function acquireProfileOwnerLock(dataDir?: string): ProfileOwnerLease {
	const entry = ensureProcessEntry(dataDir);
	entry.explicitRefs++;
	let released = false;
	return {
		dataDir: entry.dataDir,
		lockPath: entry.lockPath,
		ownerToken: entry.ownerToken,
		release() {
			if (released) return;
			released = true;
			entry.explicitRefs = Math.max(0, entry.explicitRefs - 1);
			releaseEntryIfUnused(entry);
		},
	};
}

/** Release one explicit process-owner lease reference for `dataDir` (if held). */
export function releaseProfileOwnerLock(dataDir?: string): void {
	const { key } = resolveProfileDir(dataDir);
	const entry = getLockRegistry().get(key);
	if (!entry) return;
	entry.explicitRefs = Math.max(0, entry.explicitRefs - 1);
	releaseEntryIfUnused(entry);
}

/**
 * Strictly read-only access check (used by dry-run previews):
 * - Creates or deletes ZERO files in `dataDir`.
 * - Rejects with `ProfileExclusiveLockError` if this process holds an exclusive maintenance lock.
 * - Rejects with `ProfileLockError` if `.profile.lock` exists on disk and does not belong to this
 *   process's active lease (whether owned by another live process, stale, or unreadable).
 */
export function assertProfileAccessAllowedReadOnly(dataDir?: string): void {
	const { dataDir: resolved, key, lockPath } = resolveProfileDir(dataDir);
	const entry = getLockRegistry().get(key);
	if (entry) {
		if (entry.exclusiveToken !== null) {
			throw new ProfileExclusiveLockError(
				`Profile "${entry.dataDir}" is locked for exclusive maintenance (${entry.exclusiveReason ?? "maintenance"}); concurrent access is blocked.`,
				entry.dataDir,
				entry.exclusiveReason ?? "maintenance",
			);
		}
		const onDisk = readLockFilePayload(entry.lockPath);
		if (!onDisk || onDisk.ownerToken !== entry.ownerToken) {
			throw new ProfileLockError(
				`Profile ownership lock for "${resolved}" was lost or replaced externally (${lockPath}).`,
				resolved,
				onDisk?.pid ?? null,
				"lost",
				lockPath,
			);
		}
		return;
	}

	if (!fs.lstatSync(/* turbopackIgnore: true */ lockPath, { throwIfNoEntry: false })) {
		return;
	}

	const existing = readLockFilePayloadWithWait(lockPath);
	if (!existing && !fs.lstatSync(/* turbopackIgnore: true */ lockPath, { throwIfNoEntry: false })) {
		return;
	}
	throw buildExistingLockError(resolved, lockPath, existing);
}

/**
 * Verify that this process owns `dataDir` and that no exclusive maintenance operation
 * (restore/merge/migration/recovery) is blocking regular writers.
 *
 * File writers and SQLite entrypoints share this single guard primitive.
 */
export function assertProfileWritable(dataDir?: string, exclusiveToken?: symbol): void {
	const entry = ensureProcessEntry(dataDir);
	if (entry.exclusiveToken !== null && entry.exclusiveToken !== exclusiveToken) {
		throw new ProfileExclusiveLockError(
			`Profile "${entry.dataDir}" is locked for exclusive maintenance (${entry.exclusiveReason ?? "maintenance"}); concurrent writes are blocked.`,
			entry.dataDir,
			entry.exclusiveReason ?? "maintenance",
		);
	}
	// If no long-lived owner lease or open DB holds this entry yet, keep the check side-effect-free on disk.
	releaseEntryIfUnused(entry);
}

/** Internal hook used by `src/store/sqlite/db.ts` when opening a SQLite connection. */
export function acquireImplicitDbProfileLock(dataDir?: string, exclusiveToken?: symbol): void {
	const entry = ensureProcessEntry(dataDir);
	if (entry.exclusiveToken !== null && entry.exclusiveToken !== exclusiveToken) {
		releaseEntryIfUnused(entry);
		throw new ProfileExclusiveLockError(
			`Profile "${entry.dataDir}" is locked for exclusive maintenance (${entry.exclusiveReason ?? "maintenance"}); cannot open database concurrently.`,
			entry.dataDir,
			entry.exclusiveReason ?? "maintenance",
		);
	}
	entry.dbRefs++;
}

/** Internal hook used by `src/store/sqlite/db.ts` when closing a SQLite connection. */
export function releaseImplicitDbProfileLock(dataDir?: string): void {
	const { key } = resolveProfileDir(dataDir);
	const entry = getLockRegistry().get(key);
	if (!entry) return;
	entry.dbRefs = Math.max(0, entry.dbRefs - 1);
	releaseEntryIfUnused(entry);
}

/** Check whether an exclusive maintenance operation currently owns `dataDir` in this process. */
export function isProfileExclusiveLocked(dataDir?: string): boolean {
	const { key } = resolveProfileDir(dataDir);
	return getLockRegistry().get(key)?.exclusiveToken !== null && getLockRegistry().has(key);
}

/** Validate an internal exclusive maintenance token against the active exclusive lock on `dataDir`. */
export function isValidExclusiveToken(dataDir: string, token?: symbol): boolean {
	if (!token) return false;
	const { key } = resolveProfileDir(dataDir);
	const entry = getLockRegistry().get(key);
	return Boolean(entry && entry.exclusiveToken === token);
}

/**
 * Run a synchronous maintenance section with full single-process + in-process exclusive access
 * to `dataDir`. Blocks all other OS processes via `.profile.lock` AND blocks all other in-process
 * writers via `exclusiveToken`.
 */
export function withExclusiveProfileLockSync<T>(
	dataDir: string,
	reason: string,
	fn: (exclusiveToken: symbol) => T,
): T {
	const entry = ensureProcessEntry(dataDir);
	if (entry.exclusiveToken !== null) {
		throw new ProfileExclusiveLockError(
			`Profile "${entry.dataDir}" is already locked for exclusive maintenance (${entry.exclusiveReason ?? "maintenance"}).`,
			entry.dataDir,
			entry.exclusiveReason ?? "maintenance",
		);
	}
	const token = Symbol(`lh-profile-exclusive:${reason}`);
	entry.exclusiveToken = token;
	entry.exclusiveReason = reason;
	try {
		return fn(token);
	} finally {
		if (entry.exclusiveToken === token) {
			entry.exclusiveToken = null;
			entry.exclusiveReason = null;
		}
		releaseEntryIfUnused(entry);
	}
}

/**
 * Run an asynchronous maintenance section with full single-process + in-process exclusive access
 * to `dataDir`. Holds `.profile.lock` continuously across DB close/flush and file swaps until
 * commit or rollback completes.
 */
export async function withExclusiveProfileLock<T>(
	dataDir: string,
	reason: string,
	fn: (exclusiveToken: symbol) => Promise<T> | T,
): Promise<T> {
	const entry = ensureProcessEntry(dataDir);
	if (entry.exclusiveToken !== null) {
		throw new ProfileExclusiveLockError(
			`Profile "${entry.dataDir}" is already locked for exclusive maintenance (${entry.exclusiveReason ?? "maintenance"}).`,
			entry.dataDir,
			entry.exclusiveReason ?? "maintenance",
		);
	}
	const token = Symbol(`lh-profile-exclusive:${reason}`);
	entry.exclusiveToken = token;
	entry.exclusiveReason = reason;
	try {
		return await fn(token);
	} finally {
		if (entry.exclusiveToken === token) {
			entry.exclusiveToken = null;
			entry.exclusiveReason = null;
		}
		releaseEntryIfUnused(entry);
	}
}

/** Force-release all profile locks held by this process (called on process exit and in tests). */
export function releaseAllProfileLocks(): void {
	const registry = getLockRegistry();
	const entries = [...registry.values()];
	for (const entry of entries) {
		entry.explicitRefs = 0;
		entry.dbRefs = 0;
		entry.exclusiveToken = null;
		entry.exclusiveReason = null;
		releaseEntryIfUnused(entry);
	}
}
