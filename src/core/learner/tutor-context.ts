import type { ObservationKind } from "../contracts/learner.ts";
import type { PersonalLearningProfile } from "./personal-profile.ts";

export type TutorField = { key: string; label: string; value: string };
export type TutorReceipt = { id: string; at: string; fields: TutorField[] };
export type ProfileChange = {
	id: string;
	at: string;
	reason: string;
	before: PersonalLearningProfile;
	after: PersonalLearningProfile;
	expiry: Record<string, string>;
};
export type Decision = { id: string; at: string; action: "accept" | "reject"; statement: string; scope: string };
export type TutorRules = { share: boolean; excluded: string[]; manualOnly: boolean; expiry: Record<string, string> };
export type ProfileProposal = {
	id: string;
	kind?: ObservationKind;
	value: string;
	reason: string;
	subject?: string;
	topic?: string;
	at: string;
	expiresAt?: string;
	evidenceCount: number;
	evidenceIds?: string[];
	examples?: Array<{ id: string; label: string }>;
	scaffold: boolean;
};
export type ProfileOverview = {
	rules: TutorRules;
	fields: TutorField[];
	proposals: ProfileProposal[];
	history: ProfileChange[];
	decisions: Decision[];
};
export type TutorContextView = {
	rules: TutorRules;
	fields: TutorField[];
	session: string[];
	preview: TutorField[];
	requests: TutorReceipt[];
	protected: boolean;
};

export const contextGroups = {
	background: "Background",
	goals: "Learning goals",
	subjects: "Subjects and target grades",
	preferences: "Preferences",
	history: "Study history",
};

export function profileFields(profile: PersonalLearningProfile): TutorField[] {
	const fields: TutorField[] = [];
	function add(key: string, name: string, value: string | number | undefined, subject = "") {
		if (value === undefined || value === "") return;
		const label = name.replace(/([A-Z])/g, " $1").toLowerCase();
		fields.push({ key, label: subject + label[0]!.toUpperCase() + label.slice(1), value: String(value) });
	}
	for (const [k, v] of Object.entries(profile.background)) add("background." + k, k === "kind" ? "education" : k, v);
	for (const goal of profile.goals) add("goals." + goal, "Learning goal", goal.replaceAll("_", " "));
	for (const s of profile.subjects) {
		for (const [k, v] of Object.entries(s)) if (k !== "id") add("subjects." + s.id + "." + k, k, v, s.name + " · ");
	}
	for (const [k, v] of Object.entries(profile.preferences)) {
		if (k === "lessonStyles" || k === "strategies") continue;
		add("preferences." + k, k, v as string | number | undefined);
	}
	for (const s of profile.preferences.strategies ?? []) {
		if (!s.active) continue;
		const scopeLabel =
			s.scopeKind === "subjects" && s.subjects.length > 0 ? ` (${s.subjects.join(", ")})` : "";
		const taskLabel = s.taskType ? ` · ${s.taskType}` : "";
		fields.push({
			key: "preferences.strategy." + s.id,
			label: `Learning strategy${scopeLabel}${taskLabel}`,
			value: s.description,
		});
	}
	return fields;
}

export function eligibleProfileFields(
	profile: PersonalLearningProfile,
	rules: TutorRules,
	session: string[],
	subject?: string,
	now = Date.now(),
) {
	if (!rules.share) return [];
	const excluded = new Set([...session, ...rules.excluded]);
	const subjectLower = subject?.trim().toLowerCase();
	const relevant = profile.subjects.filter(
		(s) =>
			s.name.trim().toLowerCase() === subjectLower &&
			!excluded.has("subjects." + s.id) &&
			!excluded.has("subjects." + s.id + ".name"),
	);
	const strategyById = new Map((profile.preferences.strategies ?? []).map((s) => [s.id, s]));
	return profileFields(profile).filter(({ key }) => {
		if (excluded.has(key) || excluded.has(key.split(".")[0]!)) return false;
		if (rules.expiry[key] && Date.parse(rules.expiry[key]!) <= now) return false;
		if (key.startsWith("preferences.strategy.")) {
			const id = key.slice("preferences.strategy.".length);
			const strategy = strategyById.get(id);
			if (!strategy || !strategy.active) return false;
			if (strategy.scopeKind === "all") return true;
			if (!subjectLower) return false;
			return strategy.subjects.some((s) => s.trim().toLowerCase() === subjectLower);
		}
		return (
			!key.startsWith("subjects.") || relevant.some((s) => key.slice(0, key.lastIndexOf(".")) === "subjects." + s.id)
		);
	});
}
