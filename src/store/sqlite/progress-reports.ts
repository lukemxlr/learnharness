import type { DatabaseSync } from "node:sqlite";
import {
	capGeneratedPeriodKeys,
	createDefaultProgressReportsState,
	PROGRESS_REPORTS_VERSION,
	sanitizeProgressReportsState,
	type ProgressReportsState,
} from "../../core/learner/progress-reports.ts";

export const PROGRESS_REPORTS_KV_KEY = "progress_reports";

export function readProgressReports(db: DatabaseSync): ProgressReportsState {
	const row = db
		.prepare("SELECT payload_json FROM kv_state WHERE key = ?")
		.get(PROGRESS_REPORTS_KV_KEY) as { payload_json: string } | undefined;
	if (!row) return createDefaultProgressReportsState();
	try {
		return sanitizeProgressReportsState(JSON.parse(row.payload_json));
	} catch {
		return createDefaultProgressReportsState();
	}
}

export function writeProgressReports(
	db: DatabaseSync,
	state: ProgressReportsState,
	nowIso = new Date().toISOString(),
): ProgressReportsState {
	const normalized: ProgressReportsState = {
		...state,
		schedules: state.schedules.map((s) => ({
			...s,
			generatedPeriodKeys: capGeneratedPeriodKeys(s.generatedPeriodKeys),
		})),
		version: PROGRESS_REPORTS_VERSION,
		updatedAt: nowIso,
	};
	db.prepare(
		`INSERT INTO kv_state (key, updated_at, payload_json)
		 VALUES (?, ?, ?)
		 ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
	).run(PROGRESS_REPORTS_KV_KEY, normalized.updatedAt, JSON.stringify(normalized));
	return normalized;
}
