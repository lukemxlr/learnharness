/**
 * Restore/import conflict guards shared by the legacy JSON backup pipeline
 * (`backups.ts`) and the SQLite v2 backup pipeline (`backups-v2.ts`).
 *
 * Kept free of backup-pipeline imports so both can depend on it without
 * creating a module cycle.
 */

import { hasAnyLiveJob } from "../agent/subagents/aborts.ts";
import { extractionStatuses } from "../agent/subagents/extraction.ts";
import { isMemoryCuratorRunning } from "./learner-memory.ts";
import { hasAnyRunningTurn } from "./turn-liveness.ts";

export class BackupConflictError extends Error {
	readonly status = 409;
	constructor(message: string) {
		super(message);
		this.name = "BackupConflictError";
	}
}

let legacyRestoreInFlight = false;

/** Toggle the legacy (v0.8 JSON) restore/import in-flight flag around a non-dry-run restore. */
export function setLegacyRestoreInFlight(active: boolean): void {
	legacyRestoreInFlight = active;
}

export function isLegacyRestoreInFlight(): boolean {
	return legacyRestoreInFlight;
}

/** Refuse destructive restore/import while turns, jobs, extractions, curator, or another restore are active. */
export function assertNoActiveWorkForRestore(dataDir?: string): void {
	if (legacyRestoreInFlight) {
		throw new BackupConflictError("Another backup restore or import is already in progress.");
	}
	assertNoActiveLearningWork(dataDir);
}

export function assertNoActiveLearningWork(_dataDir?: string): void {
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
}
