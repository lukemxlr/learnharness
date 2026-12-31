/**
 * D01 pure helpers for guided goal creation: editable plan draft and explicit,
 * one-time profile field adoption. Browser-safe, no storage access.
 */
import {
	EXPLANATION_DEPTHS,
	EXPLANATION_DEPTH_LABELS,
	GOAL_LABELS,
	HINT_STYLES,
	HINT_STYLE_LABELS,
	PERSONAL_PROFILE_DAILY_GOAL_MAX,
	PERSONAL_PROFILE_DAILY_GOAL_MIN,
	PERSONAL_PROFILE_GOALS,
	type PersonalLearningProfile,
	type PersonalProfileSubject,
} from "../learner/personal-profile.ts";
import type {
	GoalAdoptedProfile,
	GoalAdoptedProfileFields,
	GoalProfileFieldKey,
	RoadmapModule,
	RoadmapNode,
	ScopeCoachDraftPlan,
} from "../contracts/goals.ts";

export function buildGoalPlanDraft(params: {
	title: string;
	subject?: string;
	topics: string[];
	excludedTopics?: string[];
	permittedAids?: string[];
	estimatedMinutes?: number;
	operators?: string[];
}): ScopeCoachDraftPlan {
	const cleanTopics = params.topics.map((topic) => topic.trim()).filter(Boolean);
	const effectiveTopics = cleanTopics.length > 0 ? cleanTopics : [`Core concepts of ${params.title.trim() || "this goal"}`];
	const minutes =
		typeof params.estimatedMinutes === "number" && Number.isFinite(params.estimatedMinutes) && params.estimatedMinutes > 0
			? Math.max(5, Math.round(params.estimatedMinutes))
			: 25;
	const operators = params.operators?.map((item) => item.trim()).filter(Boolean) ?? [];
	const modules: RoadmapModule[] = [
		{ id: "mod_core", title: "Core Topics", description: "Main study milestones in order", order: 0 },
	];
	const nodes: RoadmapNode[] = effectiveTopics.map((topic, idx) => ({
		id: `node_${idx + 1}`,
		moduleId: "mod_core",
		title: topic,
		description: `Build solid independent understanding of ${topic}.`,
		operators: operators.length > 0 ? [...operators] : ["explain", "apply"],
		prerequisites: idx > 0 ? [`node_${idx}`] : [],
		competencyIds: [],
		estimatedMinutes: minutes,
	}));
	const subjectPart = params.subject?.trim() ? ` (${params.subject.trim()})` : "";
	return {
		scopeContract: {
			summary: `Study plan covering ${effectiveTopics.length} topic${effectiveTopics.length === 1 ? "" : "s"} for ${params.title.trim() || "this goal"}${subjectPart}.`,
			includedTopics: effectiveTopics,
			excludedTopics: params.excludedTopics ?? [],
			permittedAids: params.permittedAids ?? [],
			sourceAnchors: [],
		},
		modules,
		nodes,
	};
}

export const GOAL_PROFILE_FIELD_LABELS: Record<GoalProfileFieldKey, string> = {
	subjectId: "Profile subject",
	subjectName: "Subject name",
	strengths: "Strengths",
	difficulties: "Difficulties",
	targetGrade: "Target grade",
	instructions: "Subject instructions",
	explanationDepth: "Explanation depth",
	hintStyle: "Hint style",
	dailyGoalMinutes: "Daily study minutes",
	freeformNotes: "Learning notes",
	learningGoals: "Profile goals",
};

export interface GoalProfilePrefill {
	subject?: PersonalProfileSubject;
	fields: GoalAdoptedProfileFields;
	displayValues: Partial<Record<GoalProfileFieldKey, string>>;
}

function normalized(value: string): string {
	return value.trim().toLowerCase();
}

/** Selects matching, non-empty profile fields. Never writes or mutates the profile. */
export function extractGoalProfilePrefill(
	profile: PersonalLearningProfile | null | undefined,
	subjectHint?: string,
): GoalProfilePrefill {
	const fields: GoalAdoptedProfileFields = {};
	const displayValues: Partial<Record<GoalProfileFieldKey, string>> = {};
	if (!profile) return { fields, displayValues };
	const hint = normalized(subjectHint ?? "");
	const subjects = profile.subjects ?? [];
	const subject =
		(hint
			? subjects.find((item) => normalized(item.name) === hint) ??
				subjects.find((item) => normalized(item.name).includes(hint) || hint.includes(normalized(item.name)))
			: undefined) ?? (!hint && subjects.length === 1 ? subjects[0] : undefined);

	if (subject) {
		fields.subjectId = subject.id;
		fields.subjectName = subject.name;
		displayValues.subjectId = subject.id;
		displayValues.subjectName = subject.name;
		for (const key of ["strengths", "difficulties", "targetGrade", "instructions"] as const) {
			const value = subject[key]?.trim();
			if (value) {
				fields[key] = value;
				displayValues[key] = value;
			}
		}
	}
	const preferences = profile.preferences ?? {};
	if (preferences.explanationDepth) {
		fields.explanationDepth = preferences.explanationDepth;
		displayValues.explanationDepth = EXPLANATION_DEPTH_LABELS[preferences.explanationDepth];
	}
	if (preferences.hintStyle) {
		fields.hintStyle = preferences.hintStyle;
		displayValues.hintStyle = HINT_STYLE_LABELS[preferences.hintStyle];
	}
	if (typeof preferences.dailyGoalMinutes === "number") {
		fields.dailyGoalMinutes = preferences.dailyGoalMinutes;
		displayValues.dailyGoalMinutes = `${preferences.dailyGoalMinutes} min`;
	}
	const notes = preferences.freeformNotes?.trim();
	if (notes) {
		fields.freeformNotes = notes;
		displayValues.freeformNotes = notes;
	}
	const learningGoals = [...new Set(profile.goals ?? [])].filter(Boolean);
	if (learningGoals.length > 0) {
		fields.learningGoals = learningGoals;
		displayValues.learningGoals = learningGoals.map((goal) => GOAL_LABELS[goal] ?? goal).join(", ");
	}
	return {
		...(subject ? { subject } : {}),
		fields,
		displayValues,
	};
}

function cleanText(value: unknown, maxLength: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

const EXPLANATION_DEPTH_SET = new Set<string>(EXPLANATION_DEPTHS);
const HINT_STYLE_SET = new Set<string>(HINT_STYLES);
const PROFILE_GOAL_SET = new Set<string>(PERSONAL_PROFILE_GOALS);

export type GoalProfileAdoptionParse =
	| { ok: true; adoptedProfile?: GoalAdoptedProfile }
	| { ok: false; error: string };

/**
 * Validates explicit confirmation and sanitizes only the fields the learner
 * submitted. The personal profile is deliberately never read here.
 */
export function parseGoalProfileAdoption(
	raw: unknown,
	nowIso: string = new Date().toISOString(),
): GoalProfileAdoptionParse {
	if (raw === undefined || raw === null) return { ok: true };
	if (typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "Profile adoption must be an object." };
	}
	const envelope = raw as Record<string, unknown>;
	if (envelope.confirmed !== true) {
		return { ok: false, error: "Profile adoption requires explicit confirmation." };
	}
	if (typeof envelope.fields !== "object" || envelope.fields === null || Array.isArray(envelope.fields)) {
		return { ok: false, error: "Profile adoption fields must be an object." };
	}
	const input = envelope.fields as Record<string, unknown>;
	const fields: GoalAdoptedProfileFields = {};
	const limits = {
		subjectId: 64,
		subjectName: 200,
		strengths: 1000,
		difficulties: 1000,
		targetGrade: 40,
		instructions: 1000,
		freeformNotes: 1000,
	} as const;
	for (const key of Object.keys(limits) as Array<keyof typeof limits>) {
		const value = cleanText(input[key], limits[key]);
		if (value !== undefined) fields[key] = value;
	}
	if (typeof input.explanationDepth === "string" && EXPLANATION_DEPTH_SET.has(input.explanationDepth)) {
		fields.explanationDepth = input.explanationDepth as GoalAdoptedProfileFields["explanationDepth"];
	}
	if (typeof input.hintStyle === "string" && HINT_STYLE_SET.has(input.hintStyle)) {
		fields.hintStyle = input.hintStyle as GoalAdoptedProfileFields["hintStyle"];
	}
	if (
		typeof input.dailyGoalMinutes === "number" &&
		Number.isInteger(input.dailyGoalMinutes) &&
		input.dailyGoalMinutes >= PERSONAL_PROFILE_DAILY_GOAL_MIN &&
		input.dailyGoalMinutes <= PERSONAL_PROFILE_DAILY_GOAL_MAX
	) {
		fields.dailyGoalMinutes = input.dailyGoalMinutes;
	}
	if (Array.isArray(input.learningGoals)) {
		const seen = new Set<string>();
		const learningGoals: NonNullable<GoalAdoptedProfileFields["learningGoals"]> = [];
		for (const item of input.learningGoals) {
			if (typeof item === "string" && PROFILE_GOAL_SET.has(item) && !seen.has(item)) {
				seen.add(item);
				learningGoals.push(item as NonNullable<GoalAdoptedProfileFields["learningGoals"]>[number]);
			}
		}
		if (learningGoals.length > 0) fields.learningGoals = learningGoals;
	}
	if (Object.keys(fields).length === 0) return { ok: true };
	return { ok: true, adoptedProfile: { confirmedAt: nowIso, fields } };
}
