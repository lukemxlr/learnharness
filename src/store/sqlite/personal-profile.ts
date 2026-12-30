import type { DatabaseSync } from "node:sqlite";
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

export function writePersonalProfile(db: DatabaseSync, profile: PersonalLearningProfile): PersonalLearningProfile {
	const updatedAt = new Date().toISOString();
	const stored: PersonalLearningProfile = {
		...profile,
		updatedAt,
	};
	db.prepare(
		`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
	).run(PERSONAL_PROFILE_KV_KEY, updatedAt, JSON.stringify(stored));
	return stored;
}

export function deletePersonalProfile(db: DatabaseSync): void {
	db.prepare("DELETE FROM kv_state WHERE key = ?").run(PERSONAL_PROFILE_KV_KEY);
}
