import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { isValidDailyGoalDateKey } from "../../core/daily-goal.ts";

export const WEEK_KEY = "weekly_plan";
export const date = z.string().refine(isValidDailyGoalDateKey);
const minutes = z.int().min(0).max(1440);
const goalId = z.string().min(1);
export const settingsSchema = z.strictObject({
	availability: z.array(minutes).length(7),
	daysOff: z.array(date),
	unit: minutes.min(1),
	review: minutes,
	mock: minutes,
	deadlines: z.array(z.strictObject({ goalId, date })),
}).refine(value => new Set(value.deadlines.map(d => d.goalId)).size === value.deadlines.length);
export const unitsSchema = z.array(z.strictObject({
	goalId, kind: z.enum(["study", "review", "mock"]), minutes: minutes.min(1), date: date.nullable(),
}));
export const weekSchema = z.strictObject({
	updatedAt: z.iso.datetime(), settings: settingsSchema, units: unitsSchema,
});
export function readWeek(db: DatabaseSync) {
	const row = db.prepare("SELECT payload_json FROM kv_state WHERE key=?").get(WEEK_KEY);
	return row ? weekSchema.parse(JSON.parse(String(row.payload_json))) : null;
}

export function saveWeek(db: DatabaseSync, plan: Omit<z.infer<typeof weekSchema>, "updatedAt">, revision: string | null) {
	const updatedAt = new Date(Math.max(Date.now(), revision ? Date.parse(revision) + 1 : 0)).toISOString();
	db.prepare(`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET updated_at=excluded.updated_at, payload_json=excluded.payload_json`)
		.run(WEEK_KEY, updatedAt, JSON.stringify({ ...plan, updatedAt }));
}
