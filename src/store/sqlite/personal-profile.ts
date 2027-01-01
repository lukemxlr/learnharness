import { emitAppDbEvent } from "./db.ts";
import type { DatabaseSync } from "node:sqlite";
import { HISTORY, PROPOSALS, RULES, readRules, writeContext, rememberProfile } from "./tutor-context.ts";
import {
	createEmptyPersonalProfile,
	sanitizePersonalProfile,
	type PersonalLearningProfile,
} from "../../core/learner/personal-profile.ts";

export const PERSONAL_PROFILE_KV_KEY = "personal_profile";

export function readPersonalProfile(db: DatabaseSync): PersonalLearningProfile {
	const row = db
		.prepare("SELECT updated_at, payload_json FROM kv_state WHERE key = ?")
		.get(PERSONAL_PROFILE_KV_KEY) as { updated_at?: string; payload_json?: string } | undefined;
	if (!row || typeof row.payload_json !== "string") {
		return createEmptyPersonalProfile();
	}
	try {
		const parsed = JSON.parse(row.payload_json) as Record<string, unknown>;
		const sanitized = sanitizePersonalProfile(parsed);
		if (!sanitized.updatedAt && typeof row.updated_at === "string" && row.updated_at.trim()) {
			sanitized.updatedAt = row.updated_at;
		}
		return sanitized;
	} catch {
		return createEmptyPersonalProfile();
	}
}

export function writePersonalProfile(db: DatabaseSync, profile: PersonalLearningProfile, reason = "Profile edit"): PersonalLearningProfile {
	const before = readPersonalProfile(db);
	const updatedAt = new Date(Math.max(Date.now(), Date.parse(before.updatedAt ?? "") + 1 || 0)).toISOString();
	const stored: PersonalLearningProfile = {
		...profile,
		updatedAt,
	};
	db.prepare(
		`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
	).run(PERSONAL_PROFILE_KV_KEY, updatedAt, JSON.stringify(stored));
	rememberProfile(db,before,stored,reason);
	if (before.preferences.dailyGoalMinutes !== stored.preferences.dailyGoalMinutes) emitAppDbEvent("daily-goal-changed", { targetChanged: true });
	return stored;
}

export function deletePersonalProfile(db: DatabaseSync): void {
	if (readPersonalProfile(db).preferences.dailyGoalMinutes !== undefined) emitAppDbEvent("daily-goal-changed", { targetChanged: true });
	const rules = readRules(db);
	db.prepare("DELETE FROM kv_state WHERE key IN (?,?)").run(HISTORY, PROPOSALS);
	// Study history survives profile deletion. Its exclusions must survive too.
	writeContext(db, RULES, { ...rules, share: false, expiry: {},
		excluded: rules.excluded.filter(key => key === "history" || key.startsWith("history.")) });
	db.prepare("DELETE FROM kv_state WHERE key = ?").run(PERSONAL_PROFILE_KV_KEY);
}
