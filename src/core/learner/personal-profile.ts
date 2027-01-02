/**
 * C02 Voluntary Personal Learning Profile (Zone-3 pure, browser-safe).
 *
 * Strictly separated from verified mastery (`competencies`, `evidence`, `watchpoints`)
 * and shared with a tutor only through the explicit context policy.
 */

import { validDefaults, type Defaults } from "../lesson-controls.ts";
export const PERSONAL_PROFILE_VERSION = 1 as const;
export const PERSONAL_PROFILE_DAILY_GOAL_MIN = 5;
export const PERSONAL_PROFILE_DAILY_GOAL_MAX = 480;
export const PERSONAL_PROFILE_MAX_SUBJECTS = 24;
export const PERSONAL_PROFILE_MAX_STRATEGIES = 50;

export const STRATEGY_SCOPE_KINDS = ["all", "subjects"] as const;
export type StrategyScopeKind = (typeof STRATEGY_SCOPE_KINDS)[number];

export const STRATEGY_HELPFULNESS_RATINGS = ["unrated", "helpful", "mixed", "not_helpful"] as const;
export type StrategyHelpfulness = (typeof STRATEGY_HELPFULNESS_RATINGS)[number];

export const STRATEGY_ORIGINS = ["self", "tutor"] as const;
export type StrategyOrigin = (typeof STRATEGY_ORIGINS)[number];

export const STRATEGY_HELPFULNESS_LABELS: Record<StrategyHelpfulness, string> = {
	unrated: "Not rated yet",
	helpful: "Helps me",
	mixed: "Mixed results",
	not_helpful: "Did not help",
};

export interface PersonalLearningStrategy {
	id: string;
	description: string;
	scopeKind: StrategyScopeKind;
	subjects: string[];
	taskType?: string;
	active: boolean;
	origin: StrategyOrigin;
	sourceObservationId?: string;
	usageCount: number;
	lastUsedAt?: string;
	subjectiveRating: StrategyHelpfulness;
	subjectiveNote?: string;
	createdAt: string;
	updatedAt: string;
}

export const PERSONAL_PROFILE_BACKGROUND_KINDS = [
	"school",
	"university",
	"vocational",
	"professional",
	"self_study",
	"other",
] as const;
export type PersonalProfileBackgroundKind = (typeof PERSONAL_PROFILE_BACKGROUND_KINDS)[number];

export const PERSONAL_PROFILE_BACKGROUND_FIELDS = [
	"country",
	"region",
	"schoolType",
	"gradeLevel",
	"courses",
	"fieldOfStudy",
	"semester",
	"degreeGoal",
	"profession",
	"focusAreas",
] as const;
export type PersonalProfileBackgroundField = (typeof PERSONAL_PROFILE_BACKGROUND_FIELDS)[number];

export const PERSONAL_PROFILE_GOALS = [
	"exam_prep",
	"better_grades",
	"fill_gaps",
	"long_term_mastery",
	"career_change",
	"curiosity",
] as const;
export type PersonalProfileGoal = (typeof PERSONAL_PROFILE_GOALS)[number];

export const EXPLANATION_DEPTHS = ["concise", "balanced", "detailed"] as const;
export type ExplanationDepth = (typeof EXPLANATION_DEPTHS)[number];

export const TERMINOLOGY_LEVELS = ["plain", "balanced", "technical"] as const;
export type TerminologyLevel = (typeof TERMINOLOGY_LEVELS)[number];

export const HINT_STYLES = ["minimal", "guided", "step_by_step"] as const;
export type HintStyle = (typeof HINT_STYLES)[number];

export const ADDRESS_FORMS = ["informal", "formal"] as const;
export type AddressForm = (typeof ADDRESS_FORMS)[number];

export const TEACHING_LANGUAGES = ["auto", "de", "en"] as const;
export type TeachingLanguage = (typeof TEACHING_LANGUAGES)[number];

export const PERSONAL_PROFILE_SECTIONS = ["background", "goals_subjects", "preferences", "all"] as const;
export type PersonalProfileSection = (typeof PERSONAL_PROFILE_SECTIONS)[number];

export interface PersonalProfileBackground {
	kind?: PersonalProfileBackgroundKind;
	country?: string;
	region?: string;
	schoolType?: string;
	gradeLevel?: string;
	courses?: string;
	fieldOfStudy?: string;
	semester?: string;
	degreeGoal?: string;
	profession?: string;
	focusAreas?: string;
}

export interface PersonalProfileSubject {
	id: string;
	name: string;
	strengths?: string;
	difficulties?: string;
	targetGrade?: string;
	instructions?: string;
}

export interface PersonalProfilePreferences {
	lessonStyles?: Defaults;
	explanationDepth?: ExplanationDepth;
	terminologyLevel?: TerminologyLevel;
	hintStyle?: HintStyle;
	addressForm?: AddressForm;
	teachingLanguage?: TeachingLanguage;
	dailyGoalMinutes?: number;
	freeformNotes?: string;
	strategies?: PersonalLearningStrategy[];
}

export interface PersonalLearningProfile {
	version: typeof PERSONAL_PROFILE_VERSION;
	onboardingSkipped: boolean;
	background: PersonalProfileBackground;
	goals: PersonalProfileGoal[];
	subjects: PersonalProfileSubject[];
	preferences: PersonalProfilePreferences;
	updatedAt: string | null;
}

export const BACKGROUND_KIND_LABELS: Record<PersonalProfileBackgroundKind, { label: string; description: string }> = {
	school: { label: "School", description: "Primary, secondary, or high school" },
	university: { label: "University / College", description: "Bachelor, Master, doctorate, or lectures" },
	vocational: { label: "Vocational training", description: "Apprenticeship, trade, or dual program" },
	professional: { label: "Professional / Continuing education", description: "Certifications, upskilling, or work topics" },
	self_study: { label: "Self-study", description: "Independent learning outside formal programs" },
	other: { label: "Other", description: "Custom learning path" },
};

export const GOAL_LABELS: Record<PersonalProfileGoal, string> = {
	exam_prep: "Prepare for exams",
	better_grades: "Improve grades",
	fill_gaps: "Close knowledge gaps",
	long_term_mastery: "Build deep long-term mastery",
	career_change: "Career growth or transition",
	curiosity: "Learn out of curiosity",
};

export const EXPLANATION_DEPTH_LABELS: Record<ExplanationDepth, string> = {
	concise: "Concise (key points first)",
	balanced: "Balanced",
	detailed: "Detailed (step-by-step derivations)",
};

export const TERMINOLOGY_LEVEL_LABELS: Record<TerminologyLevel, string> = {
	plain: "Plain language",
	balanced: "Balanced (explain terms)",
	technical: "Technical / formal terminology",
};

export const HINT_STYLE_LABELS: Record<HintStyle, string> = {
	minimal: "Minimal nudges",
	guided: "Guided questions",
	step_by_step: "Step-by-step scaffolding",
};

export const ADDRESS_FORM_LABELS: Record<AddressForm, string> = {
	informal: "Informal (Du / first-name)",
	formal: "Formal (Sie / formal)",
};

export const TEACHING_LANGUAGE_LABELS: Record<TeachingLanguage, string> = {
	auto: "Match my message language",
	de: "German (Deutsch)",
	en: "English",
};

const BACKGROUND_FIELDS_BY_KIND: Record<PersonalProfileBackgroundKind, readonly PersonalProfileBackgroundField[]> = {
	school: ["country", "region", "schoolType", "gradeLevel", "courses"],
	university: ["fieldOfStudy", "semester", "degreeGoal", "focusAreas"],
	vocational: ["profession", "focusAreas"],
	professional: ["profession", "focusAreas"],
	self_study: ["focusAreas"],
	other: ["focusAreas"],
};

const BACKGROUND_KIND_SET = new Set<string>(PERSONAL_PROFILE_BACKGROUND_KINDS);
const GOAL_SET = new Set<string>(PERSONAL_PROFILE_GOALS);
const EXPLANATION_DEPTH_SET = new Set<string>(EXPLANATION_DEPTHS);
const TERMINOLOGY_LEVEL_SET = new Set<string>(TERMINOLOGY_LEVELS);
const HINT_STYLE_SET = new Set<string>(HINT_STYLES);
const ADDRESS_FORM_SET = new Set<string>(ADDRESS_FORMS);
const TEACHING_LANGUAGE_SET = new Set<string>(TEACHING_LANGUAGES);
const STRATEGY_SCOPE_SET = new Set<string>(STRATEGY_SCOPE_KINDS);
const STRATEGY_HELPFULNESS_SET = new Set<string>(STRATEGY_HELPFULNESS_RATINGS);
const STRATEGY_ORIGIN_SET = new Set<string>(STRATEGY_ORIGINS);

const FIELD_MAX_LENGTH = 200;
const LONG_FIELD_MAX_LENGTH = 1000;
const TARGET_GRADE_MAX_LENGTH = 40;
const SUBJECT_NAME_MAX_LENGTH = 120;
const STRATEGY_DESCRIPTION_MAX_LENGTH = 500;
const STRATEGY_TASK_TYPE_MAX_LENGTH = 120;
const STRATEGY_NOTE_MAX_LENGTH = 500;

export function relevantBackgroundFields(kind: PersonalProfileBackgroundKind | undefined): PersonalProfileBackgroundField[] {
	if (!kind || !BACKGROUND_KIND_SET.has(kind)) return [];
	return [...BACKGROUND_FIELDS_BY_KIND[kind]];
}

export function validateDailyGoalInput(raw: string): { ok: true; value?: number } | { ok: false; error: string } {
	const trimmed = raw.trim();
	if (!trimmed) return { ok: true, value: undefined };
	if (!/^\d+$/.test(trimmed)) {
		return {
			ok: false,
			error: `Enter whole minutes between ${PERSONAL_PROFILE_DAILY_GOAL_MIN} and ${PERSONAL_PROFILE_DAILY_GOAL_MAX}.`,
		};
	}
	const mins = Number(trimmed);
	if (!Number.isInteger(mins) || mins < PERSONAL_PROFILE_DAILY_GOAL_MIN || mins > PERSONAL_PROFILE_DAILY_GOAL_MAX) {
		return {
			ok: false,
			error: `Daily goal must be between ${PERSONAL_PROFILE_DAILY_GOAL_MIN} and ${PERSONAL_PROFILE_DAILY_GOAL_MAX} minutes.`,
		};
	}
	return { ok: true, value: mins };
}

export function createEmptyPersonalProfile(): PersonalLearningProfile {
	return {
		version: PERSONAL_PROFILE_VERSION,
		onboardingSkipped: false,
		background: {},
		goals: [],
		subjects: [],
		preferences: {},
		updatedAt: null,
	};
}

export function isPersonalProfileEmpty(profile: PersonalLearningProfile): boolean {
	const hasBackground =
		Boolean(profile.background.kind) ||
		PERSONAL_PROFILE_BACKGROUND_FIELDS.some((field) => {
			const val = profile.background[field];
			return typeof val === "string" && val.trim().length > 0;
		});
	if (hasBackground) return false;
	if (profile.goals.length > 0) return false;
	if (profile.subjects.length > 0) return false;
	const p = profile.preferences;
	if (
		p.lessonStyles ||
		p.explanationDepth ||
		p.terminologyLevel ||
		p.hintStyle ||
		p.addressForm ||
		p.teachingLanguage ||
		typeof p.dailyGoalMinutes === "number" ||
		(typeof p.freeformNotes === "string" && p.freeformNotes.trim().length > 0) ||
		(Array.isArray(p.strategies) && p.strategies.length > 0)
	) {
		return false;
	}
	return true;
}

function cleanString(value: unknown, maxLen: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function slugSubjectId(name: string, index: number, used: Set<string>): string {
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "_")
			.replace(/^_+|_+$/g, "")
			.slice(0, 32) || `subject_${index + 1}`;
	let candidate = `sub_${base}`;
	let suffix = 2;
	while (used.has(candidate)) {
		candidate = `sub_${base}_${suffix++}`;
	}
	used.add(candidate);
	return candidate;
}

function strategyIdHash(input: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

function slugStrategyId(description: string, index: number, used: Set<string>): string {
	// Never embed description words into strategy IDs so keys cannot leak hints under spoiler protection.
	let candidate = `strat_${strategyIdHash(`${index}:${description}`)}`;
	let suffix = 2;
	while (used.has(candidate)) {
		candidate = `strat_${strategyIdHash(`${index}:${description}:${suffix++}`)}`;
	}
	used.add(candidate);
	return candidate;
}

function isMeaningfulSubjectName(value: string): boolean {
	return /[\p{L}\p{N}]/u.test(value);
}

function isIsoDateString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function sanitizeStrategies(raw: unknown): PersonalLearningStrategy[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const usedIds = new Set<string>();
	const strategies: PersonalLearningStrategy[] = [];
	const fallbackNow = new Date().toISOString();
	for (let i = 0; i < raw.length && strategies.length < PERSONAL_PROFILE_MAX_STRATEGIES; i++) {
		const item = raw[i];
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const obj = item as Record<string, unknown>;
		const description = cleanString(obj.description, STRATEGY_DESCRIPTION_MAX_LENGTH);
		if (!description) continue;
		const scopeKind: StrategyScopeKind =
			typeof obj.scopeKind === "string" && STRATEGY_SCOPE_SET.has(obj.scopeKind)
				? (obj.scopeKind as StrategyScopeKind)
				: "all";
		const subjects: string[] = [];
		if (scopeKind === "subjects" && Array.isArray(obj.subjects)) {
			const seenSub = new Set<string>();
			for (const s of obj.subjects) {
				const cleaned = cleanString(s, SUBJECT_NAME_MAX_LENGTH);
				if (!cleaned || !isMeaningfulSubjectName(cleaned)) continue;
				const key = cleaned.toLowerCase();
				if (seenSub.has(key)) continue;
				seenSub.add(key);
				subjects.push(cleaned);
				if (subjects.length >= PERSONAL_PROFILE_MAX_SUBJECTS) break;
			}
		}
		if (scopeKind === "subjects" && subjects.length === 0) continue;
		const effectiveScopeKind: StrategyScopeKind = scopeKind;
		const rawId = cleanString(obj.id, 64);
		const id =
			rawId && /^[a-zA-Z0-9_-]+$/.test(rawId) && !usedIds.has(rawId)
				? (usedIds.add(rawId), rawId)
				: slugStrategyId(description, i, usedIds);
		const taskType = cleanString(obj.taskType, STRATEGY_TASK_TYPE_MAX_LENGTH);
		const active = typeof obj.active === "boolean" ? obj.active : true;
		const origin: StrategyOrigin =
			typeof obj.origin === "string" && STRATEGY_ORIGIN_SET.has(obj.origin) ? (obj.origin as StrategyOrigin) : "self";
		const sourceObservationId = cleanString(obj.sourceObservationId, 120);
		const usageCount =
			typeof obj.usageCount === "number" && Number.isInteger(obj.usageCount) && obj.usageCount >= 0 ? obj.usageCount : 0;
		const lastUsedAt = isIsoDateString(obj.lastUsedAt) ? obj.lastUsedAt : undefined;
		const subjectiveRating: StrategyHelpfulness =
			typeof obj.subjectiveRating === "string" && STRATEGY_HELPFULNESS_SET.has(obj.subjectiveRating)
				? (obj.subjectiveRating as StrategyHelpfulness)
				: "unrated";
		const subjectiveNote = cleanString(obj.subjectiveNote, STRATEGY_NOTE_MAX_LENGTH);
		const createdAt = isIsoDateString(obj.createdAt) ? obj.createdAt : fallbackNow;
		const updatedAt = isIsoDateString(obj.updatedAt) ? obj.updatedAt : createdAt;
		strategies.push({
			id,
			description,
			scopeKind: effectiveScopeKind,
			subjects: effectiveScopeKind === "subjects" ? subjects : [],
			...(taskType ? { taskType } : {}),
			active,
			origin,
			...(sourceObservationId ? { sourceObservationId } : {}),
			usageCount,
			...(lastUsedAt ? { lastUsedAt } : {}),
			subjectiveRating,
			...(subjectiveNote ? { subjectiveNote } : {}),
			createdAt,
			updatedAt,
		});
	}
	return strategies.length > 0 ? strategies : undefined;
}

export function sanitizePersonalProfile(raw: unknown): PersonalLearningProfile {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return createEmptyPersonalProfile();
	}
	const obj = raw as Record<string, unknown>;
	const onboardingSkipped = obj.onboardingSkipped === true;

	const background: PersonalProfileBackground = {};
	if (obj.background && typeof obj.background === "object" && !Array.isArray(obj.background)) {
		const rawBg = obj.background as Record<string, unknown>;
		if (typeof rawBg.kind === "string" && BACKGROUND_KIND_SET.has(rawBg.kind)) {
			const kind = rawBg.kind as PersonalProfileBackgroundKind;
			background.kind = kind;
			for (const field of BACKGROUND_FIELDS_BY_KIND[kind]) {
				const maxLen = field === "courses" || field === "focusAreas" ? LONG_FIELD_MAX_LENGTH : FIELD_MAX_LENGTH;
				const cleaned = cleanString(rawBg[field], maxLen);
				if (cleaned !== undefined) background[field] = cleaned;
			}
		}
	}

	const goals: PersonalProfileGoal[] = [];
	if (Array.isArray(obj.goals)) {
		const seen = new Set<string>();
		for (const item of obj.goals) {
			if (typeof item === "string" && GOAL_SET.has(item) && !seen.has(item)) {
				seen.add(item);
				goals.push(item as PersonalProfileGoal);
			}
		}
	}

	const subjects: PersonalProfileSubject[] = [];
	if (Array.isArray(obj.subjects)) {
		const usedIds = new Set<string>();
		for (let i = 0; i < obj.subjects.length && subjects.length < PERSONAL_PROFILE_MAX_SUBJECTS; i++) {
			const item = obj.subjects[i];
			if (!item || typeof item !== "object" || Array.isArray(item)) continue;
			const rawSub = item as Record<string, unknown>;
			const name = cleanString(rawSub.name, SUBJECT_NAME_MAX_LENGTH);
			if (!name) continue;
			const rawId = cleanString(rawSub.id, 64);
			let id: string;
			if (rawId && !usedIds.has(rawId)) {
				usedIds.add(rawId);
				id = rawId;
			} else {
				id = slugSubjectId(name, i, usedIds);
			}
			const entry: PersonalProfileSubject = { id, name };
			const strengths = cleanString(rawSub.strengths, LONG_FIELD_MAX_LENGTH);
			const difficulties = cleanString(rawSub.difficulties, LONG_FIELD_MAX_LENGTH);
			const targetGrade = cleanString(rawSub.targetGrade, TARGET_GRADE_MAX_LENGTH);
			const instructions = cleanString(rawSub.instructions, LONG_FIELD_MAX_LENGTH);
			if (strengths !== undefined) entry.strengths = strengths;
			if (difficulties !== undefined) entry.difficulties = difficulties;
			if (targetGrade !== undefined) entry.targetGrade = targetGrade;
			if (instructions !== undefined) entry.instructions = instructions;
			subjects.push(entry);
		}
	}

	const preferences: PersonalProfilePreferences = {};
	if (obj.preferences && typeof obj.preferences === "object" && !Array.isArray(obj.preferences)) {
		const rawPref = obj.preferences as Record<string, unknown>;
		if (validDefaults(rawPref.lessonStyles)) preferences.lessonStyles = rawPref.lessonStyles;
		if (typeof rawPref.explanationDepth === "string" && EXPLANATION_DEPTH_SET.has(rawPref.explanationDepth)) {
			preferences.explanationDepth = rawPref.explanationDepth as ExplanationDepth;
		}
		if (typeof rawPref.terminologyLevel === "string" && TERMINOLOGY_LEVEL_SET.has(rawPref.terminologyLevel)) {
			preferences.terminologyLevel = rawPref.terminologyLevel as TerminologyLevel;
		}
		if (typeof rawPref.hintStyle === "string" && HINT_STYLE_SET.has(rawPref.hintStyle)) {
			preferences.hintStyle = rawPref.hintStyle as HintStyle;
		}
		if (typeof rawPref.addressForm === "string" && ADDRESS_FORM_SET.has(rawPref.addressForm)) {
			preferences.addressForm = rawPref.addressForm as AddressForm;
		}
		if (typeof rawPref.teachingLanguage === "string" && TEACHING_LANGUAGE_SET.has(rawPref.teachingLanguage)) {
			preferences.teachingLanguage = rawPref.teachingLanguage as TeachingLanguage;
		}
		if (
			typeof rawPref.dailyGoalMinutes === "number" &&
			Number.isInteger(rawPref.dailyGoalMinutes) &&
			rawPref.dailyGoalMinutes >= PERSONAL_PROFILE_DAILY_GOAL_MIN &&
			rawPref.dailyGoalMinutes <= PERSONAL_PROFILE_DAILY_GOAL_MAX
		) {
			preferences.dailyGoalMinutes = rawPref.dailyGoalMinutes;
		}
		const freeformNotes = cleanString(rawPref.freeformNotes, LONG_FIELD_MAX_LENGTH);
		if (freeformNotes !== undefined) preferences.freeformNotes = freeformNotes;
		const strategies = sanitizeStrategies(rawPref.strategies);
		if (strategies !== undefined) preferences.strategies = strategies;
	}

	const updatedAt = typeof obj.updatedAt === "string" && obj.updatedAt.trim().length > 0 ? obj.updatedAt : null;

	return {
		version: PERSONAL_PROFILE_VERSION,
		onboardingSkipped,
		background,
		goals,
		subjects,
		preferences,
		updatedAt,
	};
}

export type ParsePersonalProfileResult =
	| { ok: true; profile: PersonalLearningProfile }
	| { ok: false; error: string };

function expectOptionalString(value: unknown, label: string, maxLen: number): { ok: true; value?: string } | { ok: false; error: string } {
	if (value === undefined || value === null || value === "") return { ok: true, value: undefined };
	if (typeof value !== "string") return { ok: false, error: `${label} must be a string.` };
	const trimmed = value.trim();
	if (!trimmed) return { ok: true, value: undefined };
	if (trimmed.length > maxLen) return { ok: false, error: `${label} exceeds maximum length of ${maxLen} characters.` };
	return { ok: true, value: trimmed };
}

export function parsePersonalProfileBody(raw: unknown): ParsePersonalProfileResult {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "Personal profile payload must be a JSON object." };
	}
	const obj = raw as Record<string, unknown>;

	if (obj.version !== undefined && obj.version !== PERSONAL_PROFILE_VERSION) {
		return { ok: false, error: `Unsupported personal profile version: ${String(obj.version)}.` };
	}
	if (obj.onboardingSkipped !== undefined && typeof obj.onboardingSkipped !== "boolean") {
		return { ok: false, error: "onboardingSkipped must be a boolean." };
	}
	const onboardingSkipped = obj.onboardingSkipped === true;

	const background: PersonalProfileBackground = {};
	if (obj.background !== undefined) {
		if (!obj.background || typeof obj.background !== "object" || Array.isArray(obj.background)) {
			return { ok: false, error: "background must be an object." };
		}
		const rawBg = obj.background as Record<string, unknown>;
		if (rawBg.kind !== undefined && rawBg.kind !== null && rawBg.kind !== "") {
			if (typeof rawBg.kind !== "string" || !BACKGROUND_KIND_SET.has(rawBg.kind)) {
				return { ok: false, error: `Invalid background kind: ${String(rawBg.kind)}.` };
			}
			const kind = rawBg.kind as PersonalProfileBackgroundKind;
			background.kind = kind;
			for (const field of BACKGROUND_FIELDS_BY_KIND[kind]) {
				const maxLen = field === "courses" || field === "focusAreas" ? LONG_FIELD_MAX_LENGTH : FIELD_MAX_LENGTH;
				const checked = expectOptionalString(rawBg[field], `background.${field}`, maxLen);
				if (!checked.ok) return checked;
				if (checked.value !== undefined) background[field] = checked.value;
			}
		}
	}

	const goals: PersonalProfileGoal[] = [];
	if (obj.goals !== undefined) {
		if (!Array.isArray(obj.goals)) {
			return { ok: false, error: "goals must be an array." };
		}
		const seen = new Set<string>();
		for (const item of obj.goals) {
			if (typeof item !== "string" || !GOAL_SET.has(item)) {
				return { ok: false, error: `Invalid learning goal: ${String(item)}.` };
			}
			if (!seen.has(item)) {
				seen.add(item);
				goals.push(item as PersonalProfileGoal);
			}
		}
	}

	const subjects: PersonalProfileSubject[] = [];
	if (obj.subjects !== undefined) {
		if (!Array.isArray(obj.subjects)) {
			return { ok: false, error: "subjects must be an array." };
		}
		if (obj.subjects.length > PERSONAL_PROFILE_MAX_SUBJECTS) {
			return { ok: false, error: `At most ${PERSONAL_PROFILE_MAX_SUBJECTS} subjects are supported.` };
		}
		const usedIds = new Set<string>();
		for (let i = 0; i < obj.subjects.length; i++) {
			const item = obj.subjects[i];
			if (!item || typeof item !== "object" || Array.isArray(item)) {
				return { ok: false, error: `subjects[${i}] must be an object.` };
			}
			const rawSub = item as Record<string, unknown>;
			if (typeof rawSub.name !== "string" || rawSub.name.trim().length === 0) {
				return { ok: false, error: `subjects[${i}].name is required.` };
			}
			const name = rawSub.name.trim();
			if (name.length > SUBJECT_NAME_MAX_LENGTH) {
				return { ok: false, error: `subjects[${i}].name exceeds ${SUBJECT_NAME_MAX_LENGTH} characters.` };
			}
			const idCheck = expectOptionalString(rawSub.id, `subjects[${i}].id`, 64);
			if (!idCheck.ok) return idCheck;
			const id = idCheck.value && !usedIds.has(idCheck.value)
				? (usedIds.add(idCheck.value), idCheck.value)
				: slugSubjectId(name, i, usedIds);

			const strengths = expectOptionalString(rawSub.strengths, `subjects[${i}].strengths`, LONG_FIELD_MAX_LENGTH);
			if (!strengths.ok) return strengths;
			const difficulties = expectOptionalString(rawSub.difficulties, `subjects[${i}].difficulties`, LONG_FIELD_MAX_LENGTH);
			if (!difficulties.ok) return difficulties;
			const targetGrade = expectOptionalString(rawSub.targetGrade, `subjects[${i}].targetGrade`, TARGET_GRADE_MAX_LENGTH);
			if (!targetGrade.ok) return targetGrade;
			const instructions = expectOptionalString(rawSub.instructions, `subjects[${i}].instructions`, LONG_FIELD_MAX_LENGTH);
			if (!instructions.ok) return instructions;

			const entry: PersonalProfileSubject = { id, name };
			if (strengths.value !== undefined) entry.strengths = strengths.value;
			if (difficulties.value !== undefined) entry.difficulties = difficulties.value;
			if (targetGrade.value !== undefined) entry.targetGrade = targetGrade.value;
			if (instructions.value !== undefined) entry.instructions = instructions.value;
			subjects.push(entry);
		}
	}

	const preferences: PersonalProfilePreferences = {};
	if (obj.preferences !== undefined) {
		if (!obj.preferences || typeof obj.preferences !== "object" || Array.isArray(obj.preferences)) {
			return { ok: false, error: "preferences must be an object." };
		}
		const rawPref = obj.preferences as Record<string, unknown>;
		const checkEnum = <T extends string>(
			val: unknown,
			set: ReadonlySet<string>,
			label: string,
		): { ok: true; value?: T } | { ok: false; error: string } => {
			if (val === undefined || val === null || val === "") return { ok: true, value: undefined };
			if (typeof val !== "string" || !set.has(val)) return { ok: false, error: `Invalid ${label}: ${String(val)}.` };
			return { ok: true, value: val as T };
		};

		if (rawPref.lessonStyles !== undefined) {
			if (!validDefaults(rawPref.lessonStyles)) return { ok: false, error: "Invalid lesson styles." };
			preferences.lessonStyles = rawPref.lessonStyles;
		}
		const depth = checkEnum<ExplanationDepth>(rawPref.explanationDepth, EXPLANATION_DEPTH_SET, "preferences.explanationDepth");
		if (!depth.ok) return depth;
		if (depth.value) preferences.explanationDepth = depth.value;

		const term = checkEnum<TerminologyLevel>(rawPref.terminologyLevel, TERMINOLOGY_LEVEL_SET, "preferences.terminologyLevel");
		if (!term.ok) return term;
		if (term.value) preferences.terminologyLevel = term.value;

		const hint = checkEnum<HintStyle>(rawPref.hintStyle, HINT_STYLE_SET, "preferences.hintStyle");
		if (!hint.ok) return hint;
		if (hint.value) preferences.hintStyle = hint.value;

		const addr = checkEnum<AddressForm>(rawPref.addressForm, ADDRESS_FORM_SET, "preferences.addressForm");
		if (!addr.ok) return addr;
		if (addr.value) preferences.addressForm = addr.value;

		const lang = checkEnum<TeachingLanguage>(rawPref.teachingLanguage, TEACHING_LANGUAGE_SET, "preferences.teachingLanguage");
		if (!lang.ok) return lang;
		if (lang.value) preferences.teachingLanguage = lang.value;

		if (rawPref.dailyGoalMinutes !== undefined && rawPref.dailyGoalMinutes !== null && rawPref.dailyGoalMinutes !== "") {
			if (
				typeof rawPref.dailyGoalMinutes !== "number" ||
				!Number.isInteger(rawPref.dailyGoalMinutes) ||
				rawPref.dailyGoalMinutes < PERSONAL_PROFILE_DAILY_GOAL_MIN ||
				rawPref.dailyGoalMinutes > PERSONAL_PROFILE_DAILY_GOAL_MAX
			) {
				return {
					ok: false,
					error: `preferences.dailyGoalMinutes must be an integer between ${PERSONAL_PROFILE_DAILY_GOAL_MIN} and ${PERSONAL_PROFILE_DAILY_GOAL_MAX}.`,
				};
			}
			preferences.dailyGoalMinutes = rawPref.dailyGoalMinutes;
		}

		const notes = expectOptionalString(rawPref.freeformNotes, "preferences.freeformNotes", LONG_FIELD_MAX_LENGTH);
		if (!notes.ok) return notes;
		if (notes.value !== undefined) preferences.freeformNotes = notes.value;

		if (rawPref.strategies !== undefined) {
			if (!Array.isArray(rawPref.strategies)) {
				return { ok: false, error: "preferences.strategies must be an array." };
			}
			if (rawPref.strategies.length > PERSONAL_PROFILE_MAX_STRATEGIES) {
				return { ok: false, error: `At most ${PERSONAL_PROFILE_MAX_STRATEGIES} learning strategies are supported.` };
			}
			const strategies: PersonalLearningStrategy[] = [];
			const usedStrategyIds = new Set<string>();
			for (let i = 0; i < rawPref.strategies.length; i++) {
				const item = rawPref.strategies[i];
				if (!item || typeof item !== "object" || Array.isArray(item)) {
					return { ok: false, error: `preferences.strategies[${i}] must be an object.` };
				}
				const rawStrat = item as Record<string, unknown>;
				if (typeof rawStrat.description !== "string" || rawStrat.description.trim().length === 0) {
					return { ok: false, error: `preferences.strategies[${i}].description is required.` };
				}
				const description = rawStrat.description.trim();
				if (description.length > STRATEGY_DESCRIPTION_MAX_LENGTH) {
					return {
						ok: false,
						error: `preferences.strategies[${i}].description exceeds ${STRATEGY_DESCRIPTION_MAX_LENGTH} characters.`,
					};
				}
				const idCheck = expectOptionalString(rawStrat.id, `preferences.strategies[${i}].id`, 64);
				if (!idCheck.ok) return idCheck;
				if (idCheck.value && !/^[a-zA-Z0-9_-]+$/.test(idCheck.value)) {
					return { ok: false, error: `preferences.strategies[${i}].id contains invalid characters.` };
				}
				const id =
					idCheck.value && !usedStrategyIds.has(idCheck.value)
						? (usedStrategyIds.add(idCheck.value), idCheck.value)
						: slugStrategyId(description, i, usedStrategyIds);

				const scopeKind = rawStrat.scopeKind;
				if (typeof scopeKind !== "string" || !STRATEGY_SCOPE_SET.has(scopeKind)) {
					return { ok: false, error: `Invalid preferences.strategies[${i}].scopeKind: ${String(scopeKind)}.` };
				}
				const stratSubjects: string[] = [];
				if (rawStrat.subjects !== undefined) {
					if (!Array.isArray(rawStrat.subjects)) {
						return { ok: false, error: `preferences.strategies[${i}].subjects must be an array.` };
					}
					const seenSub = new Set<string>();
					for (const sub of rawStrat.subjects) {
						if (typeof sub !== "string" || !sub.trim() || !isMeaningfulSubjectName(sub.trim())) {
							return { ok: false, error: `preferences.strategies[${i}].subjects must contain valid subject names.` };
						}
						const trimmedSub = sub.trim();
						if (trimmedSub.length > SUBJECT_NAME_MAX_LENGTH) {
							return {
								ok: false,
								error: `preferences.strategies[${i}].subjects entry exceeds ${SUBJECT_NAME_MAX_LENGTH} characters.`,
							};
						}
						const subKey = trimmedSub.toLowerCase();
						if (!seenSub.has(subKey)) {
							seenSub.add(subKey);
							stratSubjects.push(trimmedSub);
						}
					}
				}
				if (scopeKind === "subjects" && stratSubjects.length === 0) {
					return { ok: false, error: `preferences.strategies[${i}] requires at least one subject for subject scope.` };
				}
				if (stratSubjects.length > PERSONAL_PROFILE_MAX_SUBJECTS) {
					return { ok: false, error: `preferences.strategies[${i}] exceeds maximum subject count.` };
				}

				const taskType = expectOptionalString(
					rawStrat.taskType,
					`preferences.strategies[${i}].taskType`,
					STRATEGY_TASK_TYPE_MAX_LENGTH,
				);
				if (!taskType.ok) return taskType;
				if (typeof rawStrat.active !== "boolean") {
					return { ok: false, error: `preferences.strategies[${i}].active must be a boolean.` };
				}
				if (typeof rawStrat.origin !== "string" || !STRATEGY_ORIGIN_SET.has(rawStrat.origin)) {
					return { ok: false, error: `Invalid preferences.strategies[${i}].origin: ${String(rawStrat.origin)}.` };
				}
				const sourceObservationId = expectOptionalString(
					rawStrat.sourceObservationId,
					`preferences.strategies[${i}].sourceObservationId`,
					120,
				);
				if (!sourceObservationId.ok) return sourceObservationId;
				if (
					typeof rawStrat.usageCount !== "number" ||
					!Number.isInteger(rawStrat.usageCount) ||
					rawStrat.usageCount < 0
				) {
					return { ok: false, error: `preferences.strategies[${i}].usageCount must be a non-negative integer.` };
				}
				if (rawStrat.lastUsedAt !== undefined && rawStrat.lastUsedAt !== null && rawStrat.lastUsedAt !== "") {
					if (!isIsoDateString(rawStrat.lastUsedAt)) {
						return { ok: false, error: `preferences.strategies[${i}].lastUsedAt must be a valid timestamp.` };
					}
				}
				if (
					typeof rawStrat.subjectiveRating !== "string" ||
					!STRATEGY_HELPFULNESS_SET.has(rawStrat.subjectiveRating)
				) {
					return {
						ok: false,
						error: `Invalid preferences.strategies[${i}].subjectiveRating: ${String(rawStrat.subjectiveRating)}.`,
					};
				}
				const subjectiveNote = expectOptionalString(
					rawStrat.subjectiveNote,
					`preferences.strategies[${i}].subjectiveNote`,
					STRATEGY_NOTE_MAX_LENGTH,
				);
				if (!subjectiveNote.ok) return subjectiveNote;
				if (!isIsoDateString(rawStrat.createdAt)) {
					return { ok: false, error: `preferences.strategies[${i}].createdAt must be a valid timestamp.` };
				}
				if (!isIsoDateString(rawStrat.updatedAt)) {
					return { ok: false, error: `preferences.strategies[${i}].updatedAt must be a valid timestamp.` };
				}

				strategies.push({
					id,
					description,
					scopeKind: scopeKind as StrategyScopeKind,
					subjects: scopeKind === "subjects" ? stratSubjects : [],
					...(taskType.value !== undefined ? { taskType: taskType.value } : {}),
					active: rawStrat.active,
					origin: rawStrat.origin as StrategyOrigin,
					...(sourceObservationId.value !== undefined ? { sourceObservationId: sourceObservationId.value } : {}),
					usageCount: rawStrat.usageCount,
					...(isIsoDateString(rawStrat.lastUsedAt) ? { lastUsedAt: rawStrat.lastUsedAt } : {}),
					subjectiveRating: rawStrat.subjectiveRating as StrategyHelpfulness,
					...(subjectiveNote.value !== undefined ? { subjectiveNote: subjectiveNote.value } : {}),
					createdAt: rawStrat.createdAt,
					updatedAt: rawStrat.updatedAt,
				});
			}
			if (strategies.length > 0) preferences.strategies = strategies;
		}
	}

	const updatedAt = typeof obj.updatedAt === "string" && obj.updatedAt.trim().length > 0 ? obj.updatedAt : null;

	return {
		ok: true,
		profile: {
			version: PERSONAL_PROFILE_VERSION,
			onboardingSkipped,
			background,
			goals,
			subjects,
			preferences,
			updatedAt,
		},
	};
}

export function clearPersonalProfileSection(
	profile: PersonalLearningProfile,
	section: PersonalProfileSection,
): PersonalLearningProfile {
	if (section === "all") {
		return createEmptyPersonalProfile();
	}
	if (section === "background") {
		return { ...profile, background: {} };
	}
	if (section === "goals_subjects") {
		return { ...profile, goals: [], subjects: [] };
	}
	return { ...profile, preferences: {} };
}

export function summarizePersonalProfile(profile: PersonalLearningProfile): string {
	if (isPersonalProfileEmpty(profile)) {
		return profile.onboardingSkipped ? "Skipped — optional to fill in anytime" : "Not set yet — optional";
	}
	const parts: string[] = [];
	if (profile.background.kind) {
		const kindLabel = BACKGROUND_KIND_LABELS[profile.background.kind].label;
		const detail =
			profile.background.fieldOfStudy ??
			profile.background.schoolType ??
			profile.background.profession ??
			profile.background.focusAreas;
		parts.push(detail ? `${kindLabel} (${detail})` : kindLabel);
	}
	if (profile.subjects.length > 0) {
		const names = profile.subjects.slice(0, 2).map((s) => s.name);
		const suffix = profile.subjects.length > 2 ? ` +${profile.subjects.length - 2}` : "";
		parts.push(`${names.join(", ")}${suffix}`);
	} else if (profile.goals.length > 0) {
		parts.push(`${profile.goals.length} ${profile.goals.length === 1 ? "goal" : "goals"}`);
	}
	if (typeof profile.preferences.dailyGoalMinutes === "number") {
		parts.push(`${profile.preferences.dailyGoalMinutes} min/day`);
	}
	const activeStrategies = (profile.preferences.strategies ?? []).filter((s) => s.active).length;
	if (activeStrategies > 0) {
		parts.push(`${activeStrategies} ${activeStrategies === 1 ? "strategy" : "strategies"}`);
	}
	return parts.length > 0 ? parts.join(" · ") : "Preferences saved";
}
