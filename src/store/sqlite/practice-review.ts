import type { DatabaseSync } from "node:sqlite";
import type { EvidenceEntry } from "../../core/contracts/learner.ts";
import type { PracticeReportView } from "../../core/practice-report.ts";

type Review = PracticeReportView["review"];

export function practiceEvidence(db: DatabaseSync, id: string): EvidenceEntry[] {
	const rows = db.prepare("SELECT payload_json FROM evidence WHERE chat_id = ? ORDER BY rowid").all(id);
	return rows.map(row => JSON.parse(String(row.payload_json)) as EvidenceEntry);
}

export function readPracticeReview(db: DatabaseSync, id: string): Review {
	const row = db.prepare("SELECT payload_json FROM kv_state WHERE key = ?").get("practice_review:" + id);
	return row ? JSON.parse(String(row.payload_json)) : { note: "", markedKeys: [] };
}

export function writePracticeReview(db: DatabaseSync, id: string, review: Review) {
	db.prepare(
		`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
	).run("practice_review:" + id, new Date().toISOString(), JSON.stringify(review));
}
