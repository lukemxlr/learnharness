import type { DatabaseSync } from "node:sqlite";
import {
	createDefaultStudyStreakState,
	sanitizeStudyStreakState,
	STUDY_STREAK_VERSION,
	type StudyStreakState,
} from "../../core/learner/study-streak.ts";

export const STUDY_STREAK_KV_KEY = "study_streak";

export function readStudyStreak(db: DatabaseSync): StudyStreakState {
	const row = db
		.prepare("SELECT payload_json FROM kv_state WHERE key = ?")
		.get(STUDY_STREAK_KV_KEY) as { payload_json: string } | undefined;
	if (!row) return createDefaultStudyStreakState();
	try {
		return sanitizeStudyStreakState(JSON.parse(row.payload_json));
	} catch {
		return createDefaultStudyStreakState();
	}
}

export function writeStudyStreak(db: DatabaseSync, state: StudyStreakState, nowIso = new Date().toISOString()): StudyStreakState {
	const normalized: StudyStreakState = {
		...state,
		version: STUDY_STREAK_VERSION,
		updatedAt: nowIso,
	};
	db.prepare(
		`INSERT INTO kv_state (key, updated_at, payload_json)
		 VALUES (?, ?, ?)
		 ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
	).run(STUDY_STREAK_KV_KEY, normalized.updatedAt, JSON.stringify(normalized));
	return normalized;
}
