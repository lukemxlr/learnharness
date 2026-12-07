/**
 * Restore/import conflict guards shared by the legacy JSON backup pipeline
 * (`backups.ts`) and the SQLite v2 backup pipeline (`backups-v2.ts`).
 *
 * Kept free of backup-pipeline imports so both can depend on it without
 * creating a module cycle.
 */

import { hasAnyLiveJob } from "../agent/subagents/aborts.ts";
import { extractionStatuses } from "../agent/subagents/extraction.ts";
import { hasActiveLongRunningOperations } from "../store/sqlite/profile-lock.ts";
import { hasAnyCompactionInFlight } from "./compaction.ts";
import { isMemoryCuratorRunning } from "./learner-memory.ts";
import { pluginWorkerActivities } from "./plugin-worker-activity.ts";
import { hasAnyRunningTurn } from "./turn-liveness.ts";

export class BackupConflictError extends Error {
	readonly status = 409;
	constructor(message: string) {
		super(message);
		this.name = "BackupConflictError";
	}
}

const LEGACY_RESTORE_IN_FLIGHT_KEY = "__lhLegacyRestoreInFlight_v1";

function isLegacyRestoreFlagSet(): boolean {
	return Boolean((globalThis as Record<string, unknown>)[LEGACY_RESTORE_IN_FLIGHT_KEY]);
}

/** Toggle the legacy (v0.8 JSON) restore/import in-flight flag around a non-dry-run restore. */
export function setLegacyRestoreInFlight(active: boolean): void {
	if (active) (globalThis as Record<string, unknown>)[LEGACY_RESTORE_IN_FLIGHT_KEY] = true;
	else delete (globalThis as Record<string, unknown>)[LEGACY_RESTORE_IN_FLIGHT_KEY];
}

export function isLegacyRestoreInFlight(): boolean {
	return isLegacyRestoreFlagSet();
}

/** Refuse destructive restore/import while turns, jobs, extractions, curator, or another restore are active. */
export function assertNoActiveWorkForRestore(dataDir?: string): void {
	if (isLegacyRestoreFlagSet()) {
		throw new BackupConflictError("Another backup restore or import is already in progress.");
	}
	assertNoActiveLearningWork(dataDir);
}

/**
 * Refuse destructive restore/import while ANY Class-A (long-running / external
 * async) work is active. Never waits on or blocks already-admitted local
 * Class-B queue work — the restore drain handles those separately.
 */
export function assertNoActiveLearningWork(dataDir?: string): void {
	if (hasActiveLongRunningOperations(dataDir)) {
		throw new BackupConflictError(
			"Cannot restore a backup while a long-running provider or background operation is running. Wait for it to finish or stop it first.",
		);
	}
	if (hasAnyRunningTurn()) {
		throw new BackupConflictError("Cannot restore a backup while a study session is actively generating a reply. Wait for it to finish or stop it first.");
	}
	if (hasAnyLiveJob()) {
		throw new BackupConflictError("Cannot restore a backup while a background assistant job is running. Wait for it to finish or cancel it first.");
	}
	if (extractionStatuses().length > 0) {
		throw new BackupConflictError("Cannot restore a backup while knowledge graph extraction is running. Try again in a moment.");
	}
	if (isMemoryCuratorRunning()) {
		throw new BackupConflictError("Cannot restore a backup while the Learning Profile update is running. Try again in a moment.");
	}
	if (hasAnyCompactionInFlight()) {
		throw new BackupConflictError("Cannot restore a backup while conversation compaction is running. Try again in a moment.");
	}
	if (pluginWorkerActivities().length > 0) {
		throw new BackupConflictError("Cannot restore a backup while a plugin worker is active. Wait for it to finish or stop it first.");
	}
	if (((globalThis as Record<string, unknown>).__lhActivePluginCalls_v1 as Set<symbol> | undefined)?.size) {
		throw new BackupConflictError("Cannot restore a backup while a plugin action is running. Try again in a moment.");
	}
}
