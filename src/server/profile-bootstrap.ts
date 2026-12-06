import { closeAllAppDbs, openAppDbWithToken } from "../store/sqlite/db.ts";
import {
	migrateLegacyProfileToSqlite,
	type MigrateLegacyProfileResult,
} from "../store/sqlite/migrate-legacy.ts";
import {
	acquireProfileOwnerLock,
	getProfileHealth,
	hasAnyActiveMaintenancePhase,
	ProfileLockError,
	quarantineProfile,
	releaseAllProfileLocks,
	resolveCanonicalProfileDir,
	setProfileBootState,
	withExclusiveProfileLockSync,
	type ProfileOwnerLease,
	type ProfileQuarantineCode,
} from "../store/sqlite/profile-lock.ts";
import { recoverInterruptedBackupRestoreV2 } from "./backup-recovery-v2.ts";

export type BootstrapProfileResult =
	| {
			ok: true;
			dataDir: string;
			lease: ProfileOwnerLease;
			migration: MigrateLegacyProfileResult;
	  }
	| {
			ok: false;
			dataDir: string;
			code: ProfileQuarantineCode;
			error: string;
			lockPath?: string;
	  };

const SHUTDOWN_HOOK_KEY = "__lhProfileShutdownHookRegistered_v1";
const SHUTDOWN_PROMISE_KEY = "__lhProfileShutdownPromise_v1";

function delayMs(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Drain active in-process maintenance boundaries (if any), checkpoint/close all SQLite
 * handles, and release all `.profile.lock` owner leases.
 */
export async function performGracefulProfileShutdown(options?: { maxWaitMs?: number }): Promise<void> {
	const g = globalThis as Record<string, unknown>;
	const existing = g[SHUTDOWN_PROMISE_KEY] as Promise<void> | undefined;
	if (existing) return existing;

	const maxWaitMs = options?.maxWaitMs ?? 15_000;
	const run = (async () => {
		const deadline = Date.now() + maxWaitMs;
		while (hasAnyActiveMaintenancePhase() && Date.now() < deadline) {
			await delayMs(25);
		}
		try {
			closeAllAppDbs();
		} finally {
			releaseAllProfileLocks();
		}
	})();

	g[SHUTDOWN_PROMISE_KEY] = run;
	try {
		await run;
	} finally {
		delete g[SHUTDOWN_PROMISE_KEY];
	}
}

/**
 * Register process-level graceful shutdown handlers (`SIGINT`, `SIGTERM`, Electron IPC
 * `{ type: "lh:shutdown" }`) at most once per Node.js process.
 */
export function registerProfileShutdownHandlersOnce(): void {
	const g = globalThis as Record<string, unknown>;
	if (g[SHUTDOWN_HOOK_KEY]) return;
	g[SHUTDOWN_HOOK_KEY] = true;

	const handleSignal = (signal: string) => {
		void performGracefulProfileShutdown()
			.catch((err) => {
				console.error(`[boot] Graceful shutdown error on ${signal}:`, err);
			})
			.finally(() => {
				process.exit(0);
			});
	};

	process.once("SIGINT", () => handleSignal("SIGINT"));
	process.once("SIGTERM", () => handleSignal("SIGTERM"));
	process.on("message", (msg: unknown) => {
		if (msg && typeof msg === "object" && (msg as { type?: unknown }).type === "lh:shutdown") {
			void performGracefulProfileShutdown()
				.catch((err) => {
					console.error("[boot] Graceful shutdown error on lh:shutdown IPC:", err);
				})
				.finally(() => {
					if (typeof process.send === "function") {
						try {
							process.send({ type: "lh:shutdown-complete" });
						} catch {
							/* ignore IPC disconnect */
						}
					}
					process.exit(0);
				});
		}
	});
}

/**
 * Canonical startup bootstrap sequence for a LearnHarness profile (`LH_DATA_DIR`):
 *
 * 1. Register process shutdown handlers once (`SIGINT`, `SIGTERM`, Electron IPC `lh:shutdown`).
 * 2. Acquire a persistent single-writer `ProfileOwnerLease` (`.profile.lock`).
 * 3. Inside one uninterrupted `withExclusiveProfileLockSync` bracket:
 *    a. Recover interrupted V1/V2 restore journals & `.restore-committed` markers.
 *    b. Migrate legacy v0.8.2 JSON data to SQLite (when `learnharness.db` does not exist yet).
 *    c. Open `learnharness.db` with the exclusive token (validates `user_version` before WAL
 *       and verifies all 13 mandatory tables).
 *    d. Transition `bootState` to `"ready"`.
 *
 * Expected profile/lock/recovery/migration/schema errors NEVER throw uncaught out of boot:
 * they transition the profile to `bootState = "failed"` + quarantined (`503`, `retryable: false`)
 * and return `{ ok: false, ... }`.
 */
export function bootstrapProfileStorage(dataDir: string): BootstrapProfileResult {
	const { dataDir: resolvedDir } = resolveCanonicalProfileDir(dataDir);
	registerProfileShutdownHandlersOnce();

	const currentHealth = getProfileHealth(resolvedDir);
	if (!currentHealth.ok && !currentHealth.retryable) {
		return {
			ok: false,
			dataDir: resolvedDir,
			code: currentHealth.code,
			error: currentHealth.error,
			...(currentHealth.lockPath ? { lockPath: currentHealth.lockPath } : {}),
		};
	}

	setProfileBootState(resolvedDir, "bootstrapping");

	let lease: ProfileOwnerLease;
	try {
		lease = acquireProfileOwnerLock(resolvedDir);
	} catch (err) {
		quarantineProfile(resolvedDir, err, "BOOT_FAILED");
		const health = getProfileHealth(resolvedDir);
		const code: ProfileQuarantineCode =
			!health.ok && !health.retryable
				? health.code
				: err instanceof ProfileLockError
					? "PROFILE_LOCKED"
					: "BOOT_FAILED";
		const error = err instanceof Error ? err.message : String(err);
		const lockPath = err instanceof ProfileLockError ? err.lockPath : undefined;
		return {
			ok: false,
			dataDir: resolvedDir,
			code,
			error,
			...(lockPath ? { lockPath } : {}),
		};
	}

	try {
		const migration = withExclusiveProfileLockSync(resolvedDir, "startup-bootstrap", (token) => {
			recoverInterruptedBackupRestoreV2(resolvedDir, token);
			const migrationResult = migrateLegacyProfileToSqlite(resolvedDir, { _exclusiveToken: token });
			openAppDbWithToken(resolvedDir, token);
			setProfileBootState(resolvedDir, "ready");
			return migrationResult;
		});
		return {
			ok: true,
			dataDir: resolvedDir,
			lease,
			migration,
		};
	} catch (err) {
		quarantineProfile(resolvedDir, err, "BOOT_FAILED");
		const health = getProfileHealth(resolvedDir);
		const code: ProfileQuarantineCode =
			!health.ok && !health.retryable
				? health.code
				: err instanceof ProfileLockError
					? "PROFILE_LOCKED"
					: "BOOT_FAILED";
		const error = err instanceof Error ? err.message : String(err);
		const lockPath = err instanceof ProfileLockError ? err.lockPath : undefined;
		return {
			ok: false,
			dataDir: resolvedDir,
			code,
			error,
			...(lockPath ? { lockPath } : {}),
		};
	}
}
