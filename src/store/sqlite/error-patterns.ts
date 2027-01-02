import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { ErrorPatternDecision } from "../../core/learner/patterns-strategies.ts";

export const errorPatternPrefix = "error_pattern:";
const nonEmpty = z.string().trim().min(1);

export const errorPatternInput = z.object({
	causeKey: nonEmpty.max(120),
	status: z.enum(["confirmed", "dismissed"]),
	label: nonEmpty.max(160),
	note: z.string().trim().max(1000).optional(),
});

export const storedErrorPatternDecision = z.object({
	id: z
		.string()
		.regex(/^pat_[a-z0-9_-]{1,64}$/)
		.max(80),
	causeKey: nonEmpty.max(120),
	status: z.enum(["confirmed", "dismissed"]),
	label: nonEmpty.max(160),
	note: z.string().trim().min(1).max(1000).optional(),
	updatedAt: nonEmpty,
});

export function readErrorPatternDecisions(db: DatabaseSync): ErrorPatternDecision[] {
	return db
		.prepare("SELECT payload_json FROM kv_state WHERE key >= ? AND key < ? ORDER BY updated_at DESC")
		.all(errorPatternPrefix, "error_pattern;")
		.map((row) => storedErrorPatternDecision.parse(JSON.parse(String(row.payload_json))));
}

export function putErrorPatternDecision(db: DatabaseSync, value: ErrorPatternDecision): ErrorPatternDecision {
	const parsed = storedErrorPatternDecision.parse(value);
	const key = errorPatternPrefix + parsed.id;
	db.prepare(
		`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
	).run(key, parsed.updatedAt, JSON.stringify(parsed));
	return parsed;
}
