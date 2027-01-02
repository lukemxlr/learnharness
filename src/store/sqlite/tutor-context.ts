import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { parsePersonalProfileBody, type PersonalLearningProfile } from "../../core/learner/personal-profile.ts";
import type { ProfileChange, TutorRules, TutorReceipt } from "../../core/learner/tutor-context.ts";

export const RULES = "profile_rules";
export const HISTORY = "profile_history";
export const PROPOSALS = "profile_proposals";
export const RECEIPTS = "tutor_requests:";
import { profileFields } from "../../core/learner/tutor-context.ts";
export type { Decision } from "../../core/learner/tutor-context.ts";
export function readContext<T>(db: DatabaseSync, key: string, fallback: T): T {
	const row = db.prepare("SELECT payload_json FROM kv_state WHERE key=?").get(key);
	if (!row) return fallback;
	const payload = JSON.parse(String(row.payload_json));
	return (Array.isArray(fallback) ? payload.entries : payload) as T;
}
export function writeContext(db: DatabaseSync, key: string, value: unknown) {
	db.prepare(
		"INSERT INTO kv_state (key,updated_at,payload_json) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET updated_at=excluded.updated_at,payload_json=excluded.payload_json",
	).run(key, new Date().toISOString(), JSON.stringify(Array.isArray(value) ? { entries: value } : value));
}
export function readRules(db: DatabaseSync): TutorRules {
	return readContext<TutorRules>(db, RULES, { share: false, excluded: [], manualOnly: false, expiry: {} });
}
export function rememberProfile(
	db: DatabaseSync,
	before: PersonalLearningProfile,
	after: PersonalLearningProfile,
	reason: string,
) {
	const comparable = (p: PersonalLearningProfile) => JSON.stringify([p.background, p.goals, p.subjects, p.preferences]);
	if (comparable(before) === comparable(after)) return;
	const history = readContext<ProfileChange[]>(db, HISTORY, []);
	const rules = readRules(db);
	history.unshift({ id: randomUUID(), at: after.updatedAt!, reason, before, after, expiry: { ...rules.expiry } });
	const next = profileFields(after);
	const beforeStrategies = new Map((before.preferences.strategies ?? []).map((s) => [s.id, s]));
	const afterStrategies = new Map((after.preferences.strategies ?? []).map((s) => [s.id, s]));
	const strategyIdentity = (s: { description: string; scopeKind: string; subjects: string[]; taskType?: string }) =>
		JSON.stringify([s.description, s.scopeKind, s.subjects, s.taskType ?? ""]);
	for (const key of Object.keys(rules.expiry)) {
		if (!key.startsWith("preferences.strategy.")) continue;
		const id = key.slice("preferences.strategy.".length);
		const prevStrat = beforeStrategies.get(id);
		const nextStrat = afterStrategies.get(id);
		// Preserve expiry when a strategy is merely paused/reactivated; remove it if deleted or edited.
		if (!nextStrat || (prevStrat && strategyIdentity(prevStrat) !== strategyIdentity(nextStrat))) {
			delete rules.expiry[key];
		}
	}
	for (const field of profileFields(before)) {
		if (field.key.startsWith("preferences.strategy.")) continue;
		if (rules.expiry[field.key] && !next.some((f) => f.key === field.key && f.value === field.value))
			delete rules.expiry[field.key];
	}
	writeContext(db, RULES, rules);
	writeContext(db, HISTORY, history);
}
export function isContextKey(key: string) {
	return [RULES, HISTORY, PROPOSALS].includes(key) || key.startsWith(RECEIPTS);
}
export function validContextData(key: string, raw: unknown): boolean {
	const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
	const date = (v: unknown) => str(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
	if (!raw || typeof raw !== "object") return false;
	if (key === RULES) {
		const r = raw as TutorRules;
		return (
			typeof r.share === "boolean" &&
			typeof r.manualOnly === "boolean" &&
			Array.isArray(r.excluded) &&
			r.excluded.every(str) &&
			!!r.expiry &&
			typeof r.expiry === "object" &&
			!Array.isArray(r.expiry) &&
			Object.values(r.expiry).every(date)
		);
	}
	const entries = (raw as { entries?: unknown }).entries;
	if (!Array.isArray(entries)) return false;
	return entries.every((item) => {
		if (!item || !str(item.id) || !date(item.at)) return false;
		if (key === HISTORY)
			return (
				str(item.reason) &&
				!!item.before &&
				!!item.after &&
				!!item.expiry &&
				typeof item.expiry === "object" &&
				!Array.isArray(item.expiry) &&
				Object.values(item.expiry).every(date) &&
				parsePersonalProfileBody(item.before).ok &&
				parsePersonalProfileBody(item.after).ok
			);
		if (key === PROPOSALS) return ["accept", "reject"].includes(item.action) && str(item.statement) && str(item.scope);
		const receipt = item as TutorReceipt;
		return (
			key.startsWith(RECEIPTS) &&
			Array.isArray(receipt.fields) &&
			receipt.fields.every((f) => f && str(f.key) && str(f.label) && str(f.value))
		);
	});
}
