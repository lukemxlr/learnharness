import { AsyncLocalStorage } from "node:async_hooks";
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
	readonly status = 409;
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

export type ProfileBootState = "uninitialized" | "bootstrapping" | "ready" | "failed";
export type ProfileQuarantineCode = "PROFILE_LOCKED" | "PROFILE_QUARANTINED" | "BOOT_FAILED";
export type ProfileMaintenancePhase = "idle" | "draining" | "exclusive" | "reloading";

export interface ProfileLifecycleState {
	dataDir: string;
	bootState: ProfileBootState;
	serviceReady: boolean;
	quarantinedReason: string | null;
	quarantinedCode: ProfileQuarantineCode | null;
	quarantinedLockPath: string | null;
	maintenancePhase: ProfileMaintenancePhase;
	activeLongRunningOps: Set<symbol>;
}

export type ProfileHealthResult =
	| { ok: true; status: 200 }
	| {
			ok: false;
			status: 503;
			retryable: true;
			code: "BOOT_IN_PROGRESS";
			error: string;
	  }
	| {
			ok: false;
			status: 503;
			retryable: false;
			code: ProfileQuarantineCode;
			error: string;
			lockPath?: string;
	  };

/**
 * Thrown when a profile has failed bootstrap or entered quarantine after a fatal
 * lock, recovery, migration, schema, or rollback failure. Always maps to HTTP 503
 * with `retryable: false`.
 */
export class ProfileQuarantinedError extends Error {
	readonly status = 503;
	readonly retryable = false;
	readonly code: ProfileQuarantineCode;
	readonly dataDir: string;
	readonly lockPath: string | null;

	constructor(
		message: string,
		dataDir: string,
		code: ProfileQuarantineCode = "PROFILE_QUARANTINED",
		lockPath: string | null = null,
	) {
		super(message);
		this.name = "ProfileQuarantinedError";
		this.dataDir = dataDir;
		this.code = code;
		this.lockPath = lockPath;
	}
}

/**
 * Thrown when a regular caller tries to access SQLite or profile services before
 * `bootstrapProfileStorage(dataDir)` has completed successfully. Maps to HTTP 503
 * with `retryable: true`.
 */
export class ProfileNotBootstrappedError extends Error {
	readonly status = 503;
	readonly retryable = true;
	readonly code = "BOOT_IN_PROGRESS" as const;
	readonly dataDir: string;

	constructor(message: string, dataDir: string) {
		super(message);
		this.name = "ProfileNotBootstrappedError";
		this.dataDir = dataDir;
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
const LIFECYCLE_REGISTRY_KEY = "__lhProfileLifecycleRegistry_v1";
const SHUTTING_DOWN_KEY = "__lhProfileProcessShuttingDown_v1";
const EXIT_HOOK_KEY = "__lhProfileLockExitHookRegistered_v1";
const ADMITTED_LOCAL_WORK_ALS_KEY = "__lhAdmittedLocalWorkAls_v1";
const ACTIVE_LOCAL_WORK_COUNT_KEY = "__lhActiveLocalWorkCount_v1";
const PROFILE_RELOAD_SCOPE_ALS_KEY = "__lhProfileReloadScopeAls_v1";

function getAdmittedLocalWorkAls(): AsyncLocalStorage<Set<string>> {
	const g = globalThis as Record<string, unknown>;
	let als = g[ADMITTED_LOCAL_WORK_ALS_KEY] as AsyncLocalStorage<Set<string>> | undefined;
	if (!als) {
		als = new AsyncLocalStorage<Set<string>>();
		g[ADMITTED_LOCAL_WORK_ALS_KEY] = als;
	}
	return als;
}

function getProfileReloadScopeAls(): AsyncLocalStorage<string> {
	const g = globalThis as Record<string, unknown>;
	let als = g[PROFILE_RELOAD_SCOPE_ALS_KEY] as AsyncLocalStorage<string> | undefined;
	if (!als) {
		als = new AsyncLocalStorage<string>();
		g[PROFILE_RELOAD_SCOPE_ALS_KEY] = als;
	}
	return als;
}

/** Increment the process-wide counter of admitted local Class-B queue work items. */
export function incrementActiveLocalWork(): void {
	const g = globalThis as Record<string, unknown>;
	const current = typeof g[ACTIVE_LOCAL_WORK_COUNT_KEY] === "number" ? (g[ACTIVE_LOCAL_WORK_COUNT_KEY] as number) : 0;
	g[ACTIVE_LOCAL_WORK_COUNT_KEY] = current + 1;
}

/** Decrement the process-wide counter of admitted local Class-B queue work items. */
export function decrementActiveLocalWork(): void {
	const g = globalThis as Record<string, unknown>;
	const current = typeof g[ACTIVE_LOCAL_WORK_COUNT_KEY] === "number" ? (g[ACTIVE_LOCAL_WORK_COUNT_KEY] as number) : 0;
	g[ACTIVE_LOCAL_WORK_COUNT_KEY] = Math.max(0, current - 1);
}

/** Report whether any already-admitted local Class-B queue work is still in flight or queued. */
export function hasAnyActiveLocalWork(): boolean {
	const g = globalThis as Record<string, unknown>;
	return typeof g[ACTIVE_LOCAL_WORK_COUNT_KEY] === "number" && (g[ACTIVE_LOCAL_WORK_COUNT_KEY] as number) > 0;
}

/** Run `fn` inside an already-admitted local queue continuation scope for `dataDir`. */
export function runWithAdmittedLocalWork<T>(dataDir: string | undefined, fn: () => T): T {
	const als = getAdmittedLocalWorkAls();
	const { key } = resolveCanonicalProfileDir(dataDir);
	const next = new Set<string>(als.getStore());
	next.add(key);
	return als.run(next, fn);
}

/** Run `fn` inside a wildcard admitted-queue scope (used strictly by `withAllProfileWorkQueues`). */
export function runWithAnyAdmittedLocalWork<T>(fn: () => T): T {
	const als = getAdmittedLocalWorkAls();
	const next = new Set<string>(als.getStore());
	next.add("*");
	return als.run(next, fn);
}

/** Report whether the current async execution is inside an already-admitted local queue continuation for `dataDir`. */
export function isInsideAdmittedLocalWork(dataDir?: string): boolean {
	const store = getAdmittedLocalWorkAls().getStore();
	if (!store || store.size === 0) return false;
	if (store.has("*")) return true;
	const { key } = resolveCanonicalProfileDir(dataDir);
	return store.has(key);
}

/**
 * Run the internal post-commit plugin reload before notifying external readers
 * inside a narrow, explicit reload scope for `dataDir` while external routes remain blocked (`409`).
 */
export async function withProfileReloadScope<T>(dataDir: string, fn: () => Promise<T> | T): Promise<T> {
	const { key } = resolveCanonicalProfileDir(dataDir);
	return await getProfileReloadScopeAls().run(key, fn);
}

/** Report whether the current async execution is inside the internal post-commit reload scope for `dataDir`. */
export function isInsideProfileReloadScope(dataDir?: string): boolean {
	const activeKey = getProfileReloadScopeAls().getStore();
	if (!activeKey) return false;
	const { key } = resolveCanonicalProfileDir(dataDir);
	return activeKey === key;
}

function getLockRegistry(): Map<string, ProfileLockEntry> {
	const g = globalThis as Record<string, unknown>;
	let registry = g[LOCK_REGISTRY_KEY] as Map<string, ProfileLockEntry> | undefined;
	if (!registry) {
		registry = new Map<string, ProfileLockEntry>();
		g[LOCK_REGISTRY_KEY] = registry;
	}
	return registry;
}

function getLifecycleRegistry(): Map<string, ProfileLifecycleState> {
	const g = globalThis as Record<string, unknown>;
	let registry = g[LIFECYCLE_REGISTRY_KEY] as Map<string, ProfileLifecycleState> | undefined;
	if (!registry) {
		registry = new Map<string, ProfileLifecycleState>();
		g[LIFECYCLE_REGISTRY_KEY] = registry;
	}
	return registry;
}

function getOrCreateLifecycleState(dataDir?: string): { key: string; state: ProfileLifecycleState } {
	const { dataDir: resolved, key } = resolveCanonicalProfileDir(dataDir);
	const registry = getLifecycleRegistry();
	let state = registry.get(key);
	if (!state) {
		state = {
			dataDir: resolved,
			bootState: "uninitialized",
			serviceReady: false,
			quarantinedReason: null,
			quarantinedCode: null,
			quarantinedLockPath: null,
			maintenancePhase: "idle",
			activeLongRunningOps: new Set<symbol>(),
		};
		registry.set(key, state);
	}
	return { key, state };
}

function ensureProcessExitCleanup(): void {
	const g = globalThis as Record<string, unknown>;
	if (g[EXIT_HOOK_KEY]) return;
	g[EXIT_HOOK_KEY] = true;
	process.once("exit", () => {
		releaseAllProfileLocks();
	});
}

function canonicalizePath(targetPath: string): string {
	const resolved = path.resolve(/* turbopackIgnore: true */ targetPath);
	try {
		return fs.realpathSync.native(/* turbopackIgnore: true */ resolved);
	} catch {
		const suffix: string[] = [];
		let cur = resolved;
		while (true) {
			const parent = path.dirname(cur);
			if (parent === cur) return resolved;
			suffix.unshift(path.basename(cur));
			cur = parent;
			try {
				const realAncestor = fs.realpathSync.native(/* turbopackIgnore: true */ cur);
				return path.join(/* turbopackIgnore: true */ realAncestor, ...suffix);
			} catch {
				// walk up to nearest existing ancestor
			}
		}
	}
}

export function normalizeProfilePathKey(targetPath: string): string {
	const canonical = canonicalizePath(targetPath);
	return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

export function resolveCanonicalProfileDir(dataDir?: string): { dataDir: string; key: string; lockPath: string } {
	const canonical = canonicalizePath(dataDir ?? PATHS.data);
	const key = process.platform === "win32" ? canonical.toLowerCase() : canonical;
	const lockPath = path.join(/* turbopackIgnore: true */ canonical, PROFILE_LOCK_FILENAME);
	return { dataDir: canonical, key, lockPath };
}

function resolveProfileDir(dataDir?: string): { dataDir: string; key: string; lockPath: string } {
	return resolveCanonicalProfileDir(dataDir);
}

function isSameOrInsideDir(targetKey: string, dirKey: string): boolean {
	if (targetKey === dirKey) return true;
	const prefix = dirKey.endsWith(path.sep) ? dirKey : `${dirKey}${path.sep}`;
	return targetKey.startsWith(prefix);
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
	const { dataDir: resolved, key } = resolveCanonicalProfileDir(dataDir);
	const hasValidToken = exclusiveToken !== undefined && isValidExclusiveToken(resolved, exclusiveToken);
	const inAdmittedLocal = isInsideAdmittedLocalWork(resolved);
	const inReloadScope = isInsideProfileReloadScope(resolved);
	if (isProcessShuttingDown() && !hasValidToken && !inAdmittedLocal && !inReloadScope) {
		throw new ProfileQuarantinedError(
			`Server is shutting down; writes to profile "${resolved}" are blocked.`,
			resolved,
			"PROFILE_QUARANTINED",
			null,
		);
	}
	const state = getLifecycleRegistry().get(key);
	if (state) {
		if (isProfileQuarantinedState(state)) {
			throw buildQuarantinedError(resolved, state);
		}
		if (state.maintenancePhase === "exclusive" && !hasValidToken) {
			throw new ProfileExclusiveLockError(
				`Profile "${resolved}" is locked for exclusive maintenance; concurrent writes are blocked.`,
				resolved,
				"exclusive-maintenance",
			);
		}
		if (state.maintenancePhase === "draining" && !hasValidToken && !inAdmittedLocal) {
			throw new ProfileExclusiveLockError(
				`Profile "${resolved}" is draining for maintenance; new operations are blocked.`,
				resolved,
				"maintenance-draining",
			);
		}
		if (state.maintenancePhase === "reloading" && !hasValidToken && !inReloadScope) {
			throw new ProfileExclusiveLockError(
				`Profile "${resolved}" is reloading after maintenance; new operations are blocked.`,
				resolved,
				"maintenance-reloading",
			);
		}
	}
	const entry = ensureProcessEntry(resolved);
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

/** Mark this process as shutting down so no new DB opens or profile writes are admitted. */
export function beginProcessShutdown(): void {
	(globalThis as Record<string, unknown>)[SHUTTING_DOWN_KEY] = true;
}

/** Report whether graceful process shutdown has closed profile admission. */
export function isProcessShuttingDown(): boolean {
	return Boolean((globalThis as Record<string, unknown>)[SHUTTING_DOWN_KEY]);
}

/** Reset the process-level shutdown admission flag (test helper only). */
export function resetProcessShutdownForTest(): void {
	delete (globalThis as Record<string, unknown>)[SHUTTING_DOWN_KEY];
}

/** Report whether any tracked profile in this process currently holds an active exclusive lock. */
export function hasAnyExclusiveProfileLock(): boolean {
	for (const entry of getLockRegistry().values()) {
		if (entry.exclusiveToken !== null) return true;
	}
	return false;
}

function isProfileQuarantinedState(state: ProfileLifecycleState): boolean {
	return state.quarantinedReason !== null || state.bootState === "failed";
}

function buildQuarantinedError(resolvedDir: string, state: ProfileLifecycleState): ProfileQuarantinedError {
	return new ProfileQuarantinedError(
		state.quarantinedReason ?? `Profile "${resolvedDir}" is quarantined or failed to initialize.`,
		resolvedDir,
		state.quarantinedCode ?? (state.bootState === "failed" ? "BOOT_FAILED" : "PROFILE_QUARANTINED"),
		state.quarantinedLockPath,
	);
}

/** Update the storage bootstrap state for `dataDir` (used by `profile-bootstrap.ts`). */
export function setProfileBootState(dataDir: string, bootState: ProfileBootState): void {
	const { state } = getOrCreateLifecycleState(dataDir);
	state.bootState = bootState;
	if (bootState !== "ready") {
		state.serviceReady = false;
	}
}

/** Read the current storage boot state for `dataDir` without creating an entry. */
export function getProfileBootState(dataDir?: string): ProfileBootState {
	const { key } = resolveCanonicalProfileDir(dataDir);
	return getLifecycleRegistry().get(key)?.bootState ?? "uninitialized";
}

/**
 * Mark `dataDir` as fully service-ready after both storage bootstrap (`bootState === "ready"`)
 * and post-boot runtime initialization in `instrumentation.ts` have succeeded.
 */
export function markProfileServiceReady(dataDir?: string): void {
	const { dataDir: resolved, key } = resolveCanonicalProfileDir(dataDir);
	const state = getLifecycleRegistry().get(key);
	if (state && isProfileQuarantinedState(state)) {
		throw buildQuarantinedError(resolved, state);
	}
	if (!state || state.bootState !== "ready") {
		throw new ProfileNotBootstrappedError(
			`Cannot mark profile "${resolved}" service-ready before storage bootstrap completes (bootState=${state?.bootState ?? "uninitialized"}).`,
			resolved,
		);
	}
	state.serviceReady = true;
}

/**
 * Transition `dataDir` into permanent quarantined/failed state (`503`, `retryable: false`).
 * Subsequent regular DB opens, file writes, and `/api/health` calls fail closed.
 */
export function quarantineProfile(
	dataDir: string,
	err: unknown,
	codeOverride?: ProfileQuarantineCode,
): void {
	const { state } = getOrCreateLifecycleState(dataDir);
	const message = err instanceof Error ? err.message : String(err);
	const lockPath =
		err instanceof ProfileLockError
			? err.lockPath
			: err instanceof ProfileQuarantinedError
				? err.lockPath
				: state.quarantinedLockPath;
	let code: ProfileQuarantineCode;
	if (err instanceof ProfileLockError) {
		code = "PROFILE_LOCKED";
	} else if (codeOverride) {
		code = codeOverride;
	} else if (err instanceof ProfileQuarantinedError) {
		code = err.code;
	} else if (state.bootState !== "ready") {
		code = "BOOT_FAILED";
	} else {
		code = "PROFILE_QUARANTINED";
	}
	state.serviceReady = false;
	if (state.bootState !== "ready" || code === "BOOT_FAILED") {
		state.bootState = "failed";
	}
	state.quarantinedReason = message;
	state.quarantinedCode = code;
	state.quarantinedLockPath = lockPath ?? null;
}

/**
 * Strictly read-only health view for `GET /api/health` (opens zero DBs and touches zero lock files).
 * Distinguishes:
 * 1. Ready (`200`, `{ ok: true }`)
 * 2. Temporary boot-in-progress (`503`, `retryable: true`, `code: "BOOT_IN_PROGRESS"`)
 * 3. Permanent boot/quarantine failure (`503`, `retryable: false`, `code`, `error`, `lockPath?`)
 */
export function getProfileHealth(dataDir?: string): ProfileHealthResult {
	if (isProcessShuttingDown()) {
		return {
			ok: false,
			status: 503,
			retryable: false,
			code: "PROFILE_QUARANTINED",
			error: "Server is shutting down; profile access is closed.",
		};
	}
	const { key } = resolveCanonicalProfileDir(dataDir);
	const state = getLifecycleRegistry().get(key);
	if (!state) {
		return {
			ok: false,
			status: 503,
			retryable: true,
			code: "BOOT_IN_PROGRESS",
			error: "Profile storage bootstrap has not completed yet.",
		};
	}
	if (isProfileQuarantinedState(state)) {
		const code: ProfileQuarantineCode =
			state.quarantinedCode ?? (state.bootState === "failed" ? "BOOT_FAILED" : "PROFILE_QUARANTINED");
		const result: ProfileHealthResult = {
			ok: false,
			status: 503,
			retryable: false,
			code,
			error: state.quarantinedReason ?? "Profile storage is quarantined or failed to initialize.",
		};
		if (state.quarantinedLockPath) {
			result.lockPath = state.quarantinedLockPath;
		}
		return result;
	}
	if (state.bootState === "ready" && state.serviceReady) {
		return { ok: true, status: 200 };
	}
	return {
		ok: false,
		status: 503,
		retryable: true,
		code: "BOOT_IN_PROGRESS",
		error:
			state.bootState === "ready"
				? "Runtime services are still initializing."
				: "Profile storage is still bootstrapping.",
	};
}

/**
 * Enforce that `dataDir` has completed storage bootstrap and is not quarantined.
 * Only an active, matching `exclusiveToken` (e.g. during `bootstrapProfileStorage`)
 * may bypass the `bootState !== "ready"` check, and never after quarantine or shutdown.
 */
export function assertProfileReady(dataDir?: string, exclusiveToken?: symbol): void {
	const { dataDir: resolved, key } = resolveCanonicalProfileDir(dataDir);
	const hasValidToken = exclusiveToken !== undefined && isValidExclusiveToken(resolved, exclusiveToken);
	const inAdmittedLocal = isInsideAdmittedLocalWork(resolved);
	const inReloadScope = isInsideProfileReloadScope(resolved);
	if (isProcessShuttingDown() && !hasValidToken && !inAdmittedLocal && !inReloadScope) {
		throw new ProfileQuarantinedError(
			`Server is shutting down; access to profile "${resolved}" is closed.`,
			resolved,
			"PROFILE_QUARANTINED",
			null,
		);
	}
	const state = getLifecycleRegistry().get(key);
	if (state && isProfileQuarantinedState(state)) {
		throw buildQuarantinedError(resolved, state);
	}
	if (hasValidToken) {
		return;
	}
	if (!state || state.bootState !== "ready") {
		throw new ProfileNotBootstrappedError(
			`Profile "${resolved}" is not bootstrapped yet (bootState=${state?.bootState ?? "uninitialized"}).`,
			resolved,
		);
	}
}

/**
 * Guard file writers against mutating any file inside a quarantined, shutting-down, draining,
 * reloading, or exclusively locked profile directory before their first filesystem side effect
 * (`mkdir`, `open`, `rename`, `unlink`).
 */
export function assertProfilePathWritable(targetPath: string, exclusiveToken?: symbol): void {
	const targetKey = normalizeProfilePathKey(targetPath);

	for (const [profileKey, state] of getLifecycleRegistry().entries()) {
		if (!isSameOrInsideDir(targetKey, profileKey)) continue;
		const hasValidToken = isValidExclusiveToken(state.dataDir, exclusiveToken);
		const inAdmittedLocal = isInsideAdmittedLocalWork(state.dataDir);
		const inReloadScope = isInsideProfileReloadScope(state.dataDir);
		if (isProcessShuttingDown() && !hasValidToken && !inAdmittedLocal && !inReloadScope) {
			throw new ProfileQuarantinedError(
				`Server is shutting down; writes to profile "${state.dataDir}" are blocked.`,
				state.dataDir,
				"PROFILE_QUARANTINED",
				null,
			);
		}
		if (isProfileQuarantinedState(state)) {
			throw buildQuarantinedError(state.dataDir, state);
		}
		if (state.maintenancePhase === "exclusive" && !hasValidToken) {
			throw new ProfileExclusiveLockError(
				`Profile "${state.dataDir}" is in exclusive maintenance; concurrent file writes are blocked.`,
				state.dataDir,
				"exclusive-maintenance",
			);
		}
		if (state.maintenancePhase === "draining" && !hasValidToken && !inAdmittedLocal) {
			throw new ProfileExclusiveLockError(
				`Profile "${state.dataDir}" is draining for maintenance; new file writes are blocked.`,
				state.dataDir,
				"maintenance-draining",
			);
		}
		if (state.maintenancePhase === "reloading" && !hasValidToken && !inReloadScope) {
			throw new ProfileExclusiveLockError(
				`Profile "${state.dataDir}" is reloading after maintenance; new file writes are blocked.`,
				state.dataDir,
				"maintenance-reloading",
			);
		}
	}

	for (const [profileKey, entry] of getLockRegistry().entries()) {
		if (!isSameOrInsideDir(targetKey, profileKey)) continue;
		const hasValidToken = entry.exclusiveToken !== null && entry.exclusiveToken === exclusiveToken;
		const inAdmittedLocal = isInsideAdmittedLocalWork(entry.dataDir);
		const inReloadScope = isInsideProfileReloadScope(entry.dataDir);
		if (isProcessShuttingDown() && !hasValidToken && !inAdmittedLocal && !inReloadScope) {
			throw new ProfileQuarantinedError(
				`Server is shutting down; writes to profile "${entry.dataDir}" are blocked.`,
				entry.dataDir,
				"PROFILE_QUARANTINED",
				null,
			);
		}
		if (entry.exclusiveToken !== null && entry.exclusiveToken !== exclusiveToken) {
			throw new ProfileExclusiveLockError(
				`Profile "${entry.dataDir}" is locked for exclusive maintenance (${entry.exclusiveReason ?? "maintenance"}); concurrent file writes are blocked.`,
				entry.dataDir,
				entry.exclusiveReason ?? "maintenance",
			);
		}
	}
}

/** Read the current maintenance phase for `dataDir` without creating an entry. */
export function getMaintenancePhase(dataDir?: string): ProfileMaintenancePhase {
	const { key } = resolveCanonicalProfileDir(dataDir);
	return getLifecycleRegistry().get(key)?.maintenancePhase ?? "idle";
}

/** Update the maintenance phase for `dataDir` (`idle` | `draining` | `exclusive` | `reloading`). */
export function setMaintenancePhase(dataDir: string, phase: ProfileMaintenancePhase): void {
	const { state } = getOrCreateLifecycleState(dataDir);
	state.maintenancePhase = phase;
}

/** Report whether any tracked profile in this process is currently in a non-idle maintenance phase. */
export function hasAnyActiveMaintenancePhase(): boolean {
	for (const state of getLifecycleRegistry().values()) {
		if (state.maintenancePhase !== "idle") return true;
	}
	return false;
}

/**
 * Enforce that `dataDir` is ready, not quarantined/shutting down, and in `idle` maintenance
 * phase (neither `draining`, `exclusive`, nor `reloading`, and no exclusive lock held).
 * Used at the synchronous admission boundary of Class-A operations.
 */
export function assertProfileAdmitsOperation(dataDir?: string): void {
	assertProfileReady(dataDir);
	const { dataDir: resolved, key } = resolveCanonicalProfileDir(dataDir);
	const state = getLifecycleRegistry().get(key);
	if (state && state.maintenancePhase !== "idle") {
		throw new ProfileExclusiveLockError(
			`Profile "${resolved}" is currently in maintenance phase "${state.maintenancePhase}"; new operations are blocked.`,
			resolved,
			`maintenance-${state.maintenancePhase}`,
		);
	}
	if (isProfileExclusiveLocked(resolved)) {
		throw new ProfileExclusiveLockError(
			`Profile "${resolved}" is locked for exclusive maintenance; new operations are blocked.`,
			resolved,
			"exclusive-maintenance",
		);
	}
}

/**
 * Enforce that a new root Class-B serial queue operation may be admitted for `dataDir`.
 * Rejects immediately with 503 during shutdown/quarantine or 409 during `draining`/`exclusive`/`reloading`
 * or an active exclusive lock. Already-admitted Class-B roots propagate via `AsyncLocalStorage` in
 * `queues.ts` so nested continuations (e.g. `learner -> exam-sim`) finish deadlock-free during `draining`.
 */
export function assertProfileAdmitsRootQueueWork(dataDir?: string): void {
	const { dataDir: resolved, key } = resolveCanonicalProfileDir(dataDir);
	if (isProcessShuttingDown()) {
		throw new ProfileQuarantinedError(
			`Server is shutting down; queued work for profile "${resolved}" is closed.`,
			resolved,
			"PROFILE_QUARANTINED",
			null,
		);
	}
	const state = getLifecycleRegistry().get(key);
	if (state) {
		if (isProfileQuarantinedState(state)) {
			throw buildQuarantinedError(resolved, state);
		}
		if (state.maintenancePhase !== "idle") {
			throw new ProfileExclusiveLockError(
				`Profile "${resolved}" is currently in maintenance phase "${state.maintenancePhase}"; new queued work is blocked.`,
				resolved,
				`maintenance-${state.maintenancePhase}`,
			);
		}
	}
	if (isProfileExclusiveLocked(resolved)) {
		throw new ProfileExclusiveLockError(
			`Profile "${resolved}" is locked for exclusive maintenance; new queued work is blocked.`,
			resolved,
			"exclusive-maintenance",
		);
	}
}

/**
 * Admission gate for new external work on the `"backup"` serial queue.
 * Rejects immediately with 503 during process shutdown or profile quarantine
 * BEFORE incrementing `activeLocalWorkCount` or chaining onto a busy `"backup"`
 * queue, while still allowing backup operations to serialize behind an active
 * restore when the process is healthy.
 */
export function assertProfileAdmitsBackupQueueWork(dataDir?: string): void {
	const { dataDir: resolved, key } = resolveCanonicalProfileDir(dataDir);
	if (isProcessShuttingDown()) {
		throw new ProfileQuarantinedError(
			`Server is shutting down; queued backup work for profile "${resolved}" is closed.`,
			resolved,
			"PROFILE_QUARANTINED",
			null,
		);
	}
	const state = getLifecycleRegistry().get(key);
	if (state && isProfileQuarantinedState(state)) {
		throw buildQuarantinedError(resolved, state);
	}
}

/** Register an active long-running (Class A) profile operation synchronously before its first profile-dependent await. */
export function beginLongRunningProfileOperation(dataDir?: string, label?: string): symbol {
	assertProfileAdmitsOperation(dataDir);
	const { state } = getOrCreateLifecycleState(dataDir);
	const token = Symbol(label ? `lh-long-op:${label}` : "lh-long-op");
	state.activeLongRunningOps.add(token);
	return token;
}

/**
 * Register a Class-A operation ONLY when `dataDir` is tracked by the profile lifecycle registry
 * (all live/bootstrapped/locked/quarantined profiles). Untracked standalone test directories return `null`.
 */
export function beginLongRunningIfTrackedProfile(dataDir: string, label: string): symbol | null {
	const { dataDir: resolved, key } = resolveCanonicalProfileDir(dataDir);
	if (!getLifecycleRegistry().has(key) && !getLockRegistry().has(key)) {
		return null;
	}
	return beginLongRunningProfileOperation(resolved, label);
}

/** Unregister a previously registered long-running (Class A) profile operation. */
export function endLongRunningProfileOperation(token: symbol, dataDir?: string): void {
	const { key } = resolveCanonicalProfileDir(dataDir);
	const state = getLifecycleRegistry().get(key);
	state?.activeLongRunningOps.delete(token);
}

/**
 * Run an async or sync Class-A operation under synchronous admission checking and tracking.
 * Admission (`bootState === "ready"`, `!quarantined`, `maintenancePhase === "idle"`) and
 * registration execute synchronously before `fn()` starts and are released in `finally`.
 */
export async function withLongRunningProfileOperation<T>(
	label: string,
	fn: () => Promise<T> | T,
	dataDir?: string,
): Promise<T> {
	const token = beginLongRunningProfileOperation(dataDir, label);
	try {
		return await fn();
	} finally {
		endLongRunningProfileOperation(token, dataDir);
	}
}

/** Report whether any long-running (Class A) profile operation is currently active for `dataDir`. */
export function hasActiveLongRunningOperations(dataDir?: string): boolean {
	const { key } = resolveCanonicalProfileDir(dataDir);
	const state = getLifecycleRegistry().get(key);
	return Boolean(state && state.activeLongRunningOps.size > 0);
}

/** A private transfer snapshot has no future boot. Drop its lifecycle entry
 * only after its lease and all database handles have been released. */
export function forgetTransferSnapshot(dataDir: string): void {
	const { key } = resolveCanonicalProfileDir(dataDir);
	if (getLockRegistry().has(key) || getLifecycleRegistry().get(key)?.activeLongRunningOps.size) {
		throw new Error("Cannot discard an active transfer snapshot");
	}
	getLifecycleRegistry().delete(key);
}

/** Reset the in-memory lifecycle state for `dataDir` (test helper only). */
export function resetProfileLifecycleForTest(dataDir?: string): void {
	const { key } = resolveCanonicalProfileDir(dataDir);
	getLifecycleRegistry().delete(key);
}

/**
 * Process-global admission bridge for Zone-2 agent modules (`src/agent/**`) which must not
 * import `src/store/**` or `src/server/**` directly (ESLint 4-zone import law).
 */
export interface ProfileAdmissionBridge {
	beginLongRunning(label: string, dataDir?: string): () => void;
}

const ADMISSION_BRIDGE_KEY = "__lhProfileAdmissionBridge_v1";
(globalThis as Record<string, unknown>)[ADMISSION_BRIDGE_KEY] = {
	beginLongRunning(label: string, dataDir?: string): () => void {
		const token = beginLongRunningProfileOperation(dataDir, label);
		let released = false;
		return () => {
			if (released) return;
			released = true;
			endLongRunningProfileOperation(token, dataDir);
		};
	},
} satisfies ProfileAdmissionBridge;
