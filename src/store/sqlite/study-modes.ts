import type { DatabaseSync } from "node:sqlite";
import {
	createDefaultStudyModesState,
	parseStudyModesState,
	sanitizeStudyModesState,
	type StudyModesState,
} from "../../core/learner/study-modes.ts";

export const STUDY_MODES_KV_KEY = "study_modes";

export function readStudyModes(db: DatabaseSync): StudyModesState {
	const row = db
		.prepare("SELECT updated_at, payload_json FROM kv_state WHERE key = ?")
		.get(STUDY_MODES_KV_KEY) as { updated_at?: string; payload_json?: string } | undefined;
	if (!row || typeof row.payload_json !== "string") {
		return createDefaultStudyModesState();
	}
	try {
		return sanitizeStudyModesState(JSON.parse(row.payload_json));
	} catch {
		return createDefaultStudyModesState();
	}
}

export function writeStudyModes(db: DatabaseSync, state: StudyModesState): StudyModesState {
	const prev = readStudyModes(db);
	const updatedAt = new Date(Math.max(Date.now(), Date.parse(prev.updatedAt) + 1 || 0)).toISOString();
	const next: StudyModesState = { ...state, updatedAt };
	const parsed = parseStudyModesState(next);
	if (!parsed.ok) {
		throw new Error(parsed.error);
	}
	db.prepare(
		`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
	).run(STUDY_MODES_KV_KEY, updatedAt, JSON.stringify(parsed.state));
	return parsed.state;
}
