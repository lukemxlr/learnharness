import type { DatabaseSync } from "node:sqlite";
import {
	createDefaultJournalReviewsState,
	JOURNAL_REVIEWS_VERSION,
	sanitizeJournalReviewsState,
	type JournalReviewsState,
} from "../../core/learner/journal-reviews.ts";

export const JOURNAL_REVIEWS_KV_KEY = "learning_journal";

export function readJournalReviews(db: DatabaseSync): JournalReviewsState {
	const row = db
		.prepare("SELECT payload_json FROM kv_state WHERE key = ?")
		.get(JOURNAL_REVIEWS_KV_KEY) as { payload_json: string } | undefined;
	if (!row) return createDefaultJournalReviewsState();
	try {
		return sanitizeJournalReviewsState(JSON.parse(row.payload_json));
	} catch {
		return createDefaultJournalReviewsState();
	}
}

export function writeJournalReviews(
	db: DatabaseSync,
	state: JournalReviewsState,
	nowIso = new Date().toISOString(),
): JournalReviewsState {
	const normalized: JournalReviewsState = {
		...state,
		reviews: state.reviews.map((r) => (r.sharedReflections.length > 0 ? { ...r, sharedReflections: [] } : r)),
		version: JOURNAL_REVIEWS_VERSION,
		updatedAt: nowIso,
	};
	db.prepare(
		`INSERT INTO kv_state (key, updated_at, payload_json)
		 VALUES (?, ?, ?)
		 ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
	).run(JOURNAL_REVIEWS_KV_KEY, normalized.updatedAt, JSON.stringify(normalized));
	return normalized;
}
