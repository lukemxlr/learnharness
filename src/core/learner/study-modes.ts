/**
 * E07 Study Modes, Scheduled Pauses, Exam Sprint Proposals & Post-Pause Re-entry (Zone-3 pure).
 *
 * Strictly non-destructive overlay:
 * - Active modes temporarily overlay daily goal, recommendations, weekly off-days, and
 *   optional tutor preferences without overwriting saved normal profile values.
 * - Ending or cancelling a mode immediately restores normal values.
 * - Flashcard schedules (FSRS) and learner evidence are never altered.
 */

import type { RecommendationsByBudget, RecommendedAction } from "../contracts/activity.ts";
import type { GoalWithReadiness } from "../contracts/goals.ts";
import type { CompetencyDerivedState, CompetencyRecord } from "../contracts/learner.ts";
import { addDailyGoalDays, isValidDailyGoalDateKey } from "../daily-goal.ts";
import type { WeekModeOverrides } from "../weekly-plan.ts";
import { planReview, reviewTypes, type ReviewPool, type ReviewStep, type ReviewType } from "./mixed-review.ts";
import {
	EXPLANATION_DEPTHS,
	HINT_STYLES,
	PERSONAL_PROFILE_DAILY_GOAL_MAX,
	PERSONAL_PROFILE_DAILY_GOAL_MIN,
	TERMINOLOGY_LEVELS,
	type ExplanationDepth,
	type HintStyle,
	type PersonalLearningProfile,
	type TerminologyLevel,
} from "./personal-profile.ts";

export const STUDY_MODES_VERSION = 1 as const;
export const STUDY_MODES_MAX_COUNT = 30;
export const STUDY_MODE_SCHEDULES_MAX_COUNT = 60;
export const LONG_PAUSE_MIN_DAYS = 3;
export const PAUSE_PREP_LEAD_DAYS = 7;
export const EXAM_PROPOSAL_LEAD_DAYS = 14;
export const REENTRY_WINDOW_DAYS = 7;

export const BUILTIN_STUDY_MODE_IDS = ["normal", "vacation", "exam_sprint"] as const;
export type BuiltinStudyModeId = (typeof BUILTIN_STUDY_MODE_IDS)[number];

export type StudyModeTemplateKind = "normal" | "vacation" | "exam" | "custom";
export type StudyModeDailyGoalSetting = "inherit" | "paused" | "custom";
export type StudyModeReviewIntensity = "normal" | "intensive" | "paused";
export type StudyModeNewTopicsSetting = "normal" | "reduced" | "paused";
export type StudyModeReminderSetting = "normal" | "reduced" | "off";
export type StudyModeMockExamSetting = "normal" | "prioritize" | "paused";
export type StudyModeScheduleKind = "manual" | "range" | "weekly";
export type StudyModeScheduleStatus = "active" | "ended" | "cancelled";

export interface StudyModeTemporaryPreferences {
	explanationDepth?: ExplanationDepth;
	terminologyLevel?: TerminologyLevel;
	hintStyle?: HintStyle;
}

export interface StudyMode {
	id: string;
	name: string;
	templateKind: StudyModeTemplateKind;
	builtin?: boolean;
	dailyGoalMode: StudyModeDailyGoalSetting;
	dailyGoalMinutes?: number;
	pauseStreak: boolean;
	reviews: StudyModeReviewIntensity;
	newTopics: StudyModeNewTopicsSetting;
	reminders: StudyModeReminderSetting;
	prioritySubjects: string[];
	priorityGoalIds: string[];
	reviewTypes?: ReviewType[];
	mockExams: StudyModeMockExamSetting;
	temporaryPreferences?: StudyModeTemporaryPreferences;
}

export interface StudyModeSchedule {
	id: string;
	modeId: string;
	kind: StudyModeScheduleKind;
	startDate?: string;
	endDate?: string;
	/** 0 = Monday .. 6 = Sunday (required non-empty for kind === "weekly"). */
	weekdays?: number[];
	excludedDates: string[];
	endedEarlyAt?: string;
	status: StudyModeScheduleStatus;
	linkedGoalId?: string;
	/** Optional per-schedule daily goal override (e.g. customized when accepting an exam sprint). */
	dailyGoalMinutesOverride?: number;
	prioritySubjectsOverride?: string[];
	createdAt: string;
	updatedAt: string;
}

export interface StudyModesState {
	version: typeof STUDY_MODES_VERSION;
	modes: StudyMode[];
	schedules: StudyModeSchedule[];
	dismissedExamProposalGoalIds: Record<string, string>;
	dismissedReentryScheduleIds: string[];
	updatedAt: string;
}

export interface ActiveStudyModeView {
	mode: StudyMode;
	schedule: StudyModeSchedule;
	effectiveDailyGoalMode: StudyModeDailyGoalSetting;
	effectiveDailyGoalMinutes?: number;
	effectivePrioritySubjects: string[];
}

export interface PausePrepItem {
	id: string;
	kind: "session" | "check" | "goal";
	title: string;
	reason: string;
	href: string;
}

export interface PausePrepSuggestion {
	scheduleId: string;
	modeName: string;
	startDate: string;
	endDate: string;
	daysUntilStart: number;
	pauseDays: number;
	items: PausePrepItem[];
}

export interface ExamSprintProposal {
	goalId: string;
	goalTitle: string;
	subject: string;
	examDate: string;
	daysRemaining: number;
	suggestedStartDate: string;
	suggestedEndDate: string;
	suggestedDailyGoalMinutes: number;
}

export interface ReentryDayPlan {
	date: string;
	totalMinutes: number;
	items: Array<{ kind: ReviewType; label: string; minutes: number }>;
}

export interface PostPauseReentryView {
	scheduleId: string;
	modeName: string;
	endedOn: string;
	pauseDays: number;
	quickReviewMinutes: number;
	quickReviewSteps: ReviewStep[];
	multiDayPlan: ReentryDayPlan[];
	offerDiagnosticCheck: boolean;
}

export interface StudyModesOverview {
	today: string;
	state: StudyModesState;
	active: ActiveStudyModeView | null;
	upcomingPausePrep: PausePrepSuggestion | null;
	examSprintProposal: ExamSprintProposal | null;
	reentry: PostPauseReentryView | null;
}

export function createBuiltinStudyModes(): StudyMode[] {
	return [
		{
			id: "normal",
			name: "Normal",
			templateKind: "normal",
			builtin: true,
			dailyGoalMode: "inherit",
			pauseStreak: false,
			reviews: "normal",
			newTopics: "normal",
			reminders: "normal",
			prioritySubjects: [],
			priorityGoalIds: [],
			mockExams: "normal",
		},
		{
			id: "vacation",
			name: "Vacation",
			templateKind: "vacation",
			builtin: true,
			dailyGoalMode: "paused",
			pauseStreak: true,
			reviews: "paused",
			newTopics: "paused",
			reminders: "off",
			prioritySubjects: [],
			priorityGoalIds: [],
			mockExams: "paused",
		},
		{
			id: "exam_sprint",
			name: "Exam phase",
			templateKind: "exam",
			builtin: true,
			dailyGoalMode: "custom",
			dailyGoalMinutes: 60,
			pauseStreak: false,
			reviews: "intensive",
			newTopics: "reduced",
			reminders: "normal",
			prioritySubjects: [],
			priorityGoalIds: [],
			reviewTypes: ["Errors", "Application", "Understanding", "Cards"],
			mockExams: "prioritize",
			temporaryPreferences: {
				explanationDepth: "concise",
				hintStyle: "minimal",
			},
		},
	];
}

export function createDefaultStudyModesState(nowIso = "1970-01-01T00:00:00.000Z"): StudyModesState {
	return {
		version: STUDY_MODES_VERSION,
		modes: createBuiltinStudyModes(),
		schedules: [],
		dismissedExamProposalGoalIds: {},
		dismissedReentryScheduleIds: [],
		updatedAt: nowIso,
	};
}

const BUILTIN_SET = new Set<string>(BUILTIN_STUDY_MODE_IDS);
const BUILTIN_TEMPLATE_KINDS: Readonly<Record<BuiltinStudyModeId, StudyModeTemplateKind>> = {
	normal: "normal",
	vacation: "vacation",
	exam_sprint: "exam",
};
const TEMPLATE_KIND_SET = new Set<string>(["normal", "vacation", "exam", "custom"]);
const DAILY_GOAL_MODE_SET = new Set<string>(["inherit", "paused", "custom"]);
const REVIEWS_SET = new Set<string>(["normal", "intensive", "paused"]);
const NEW_TOPICS_SET = new Set<string>(["normal", "reduced", "paused"]);
const REMINDERS_SET = new Set<string>(["normal", "reduced", "off"]);
const MOCK_EXAMS_SET = new Set<string>(["normal", "prioritize", "paused"]);
const SCHEDULE_KIND_SET = new Set<string>(["manual", "range", "weekly"]);
const SCHEDULE_STATUS_SET = new Set<string>(["active", "ended", "cancelled"]);
const REVIEW_TYPE_SET = new Set<string>(reviewTypes);
const DEPTH_SET = new Set<string>(EXPLANATION_DEPTHS);
const TERM_SET = new Set<string>(TERMINOLOGY_LEVELS);
const HINT_SET = new Set<string>(HINT_STYLES);

function isIsoUtc(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function hasAlnum(value: string): boolean {
	return /[\p{L}\p{N}]/u.test(value);
}

function weekdayMon0(dateKey: string): number {
	return (new Date(`${dateKey}T12:00:00Z`).getUTCDay() + 6) % 7;
}

function diffDays(fromDate: string, toDate: string): number {
	const a = Date.parse(`${fromDate}T12:00:00Z`);
	const b = Date.parse(`${toDate}T12:00:00Z`);
	return Math.round((b - a) / 86_400_000);
}

export function parseStudyMode(raw: unknown): { ok: true; mode: StudyMode } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "Study mode must be an object." };
	}
	const obj = raw as Record<string, unknown>;
	if (typeof obj.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(obj.id.trim())) {
		return { ok: false, error: "Study mode id is invalid." };
	}
	const id = obj.id.trim();
	if (typeof obj.name !== "string" || !obj.name.trim() || !hasAlnum(obj.name.trim()) || obj.name.trim().length > 80) {
		return { ok: false, error: "Enter a valid study mode name." };
	}
	const name = obj.name.trim();
	if (typeof obj.templateKind !== "string" || !TEMPLATE_KIND_SET.has(obj.templateKind)) {
		return { ok: false, error: "Invalid study mode templateKind." };
	}
	if (Object.hasOwn(BUILTIN_TEMPLATE_KINDS, id)) {
		if (obj.templateKind !== BUILTIN_TEMPLATE_KINDS[id as BuiltinStudyModeId]) {
			return { ok: false, error: `Built-in mode "${id}" must keep templateKind "${BUILTIN_TEMPLATE_KINDS[id as BuiltinStudyModeId]}".` };
		}
	} else if (obj.templateKind === "normal") {
		return { ok: false, error: "Custom study modes cannot use templateKind 'normal'." };
	}
	if (typeof obj.dailyGoalMode !== "string" || !DAILY_GOAL_MODE_SET.has(obj.dailyGoalMode)) {
		return { ok: false, error: "Invalid dailyGoalMode." };
	}
	let dailyGoalMinutes: number | undefined;
	if (obj.dailyGoalMode === "custom") {
		if (
			typeof obj.dailyGoalMinutes !== "number" ||
			!Number.isInteger(obj.dailyGoalMinutes) ||
			obj.dailyGoalMinutes < PERSONAL_PROFILE_DAILY_GOAL_MIN ||
			obj.dailyGoalMinutes > PERSONAL_PROFILE_DAILY_GOAL_MAX
		) {
			return {
				ok: false,
				error: `Custom daily goal must be between ${PERSONAL_PROFILE_DAILY_GOAL_MIN} and ${PERSONAL_PROFILE_DAILY_GOAL_MAX} minutes.`,
			};
		}
		dailyGoalMinutes = obj.dailyGoalMinutes;
	}
	if (typeof obj.pauseStreak !== "boolean") return { ok: false, error: "pauseStreak must be a boolean." };
	if (typeof obj.reviews !== "string" || !REVIEWS_SET.has(obj.reviews)) return { ok: false, error: "Invalid reviews setting." };
	if (typeof obj.newTopics !== "string" || !NEW_TOPICS_SET.has(obj.newTopics)) return { ok: false, error: "Invalid newTopics setting." };
	if (typeof obj.reminders !== "string" || !REMINDERS_SET.has(obj.reminders)) return { ok: false, error: "Invalid reminders setting." };
	if (typeof obj.mockExams !== "string" || !MOCK_EXAMS_SET.has(obj.mockExams)) return { ok: false, error: "Invalid mockExams setting." };

	const prioritySubjects: string[] = [];
	if (obj.prioritySubjects !== undefined) {
		if (!Array.isArray(obj.prioritySubjects)) return { ok: false, error: "prioritySubjects must be an array." };
		const seen = new Set<string>();
		for (const item of obj.prioritySubjects) {
			if (typeof item !== "string" || !item.trim() || !hasAlnum(item.trim()) || item.trim().length > 120) {
				return { ok: false, error: "Priority subjects must contain valid subject names." };
			}
			const trimmed = item.trim();
			const key = trimmed.toLowerCase();
			if (!seen.has(key)) {
				seen.add(key);
				prioritySubjects.push(trimmed);
			}
		}
		if (prioritySubjects.length > 24) return { ok: false, error: "Too many priority subjects." };
	}

	const priorityGoalIds: string[] = [];
	if (obj.priorityGoalIds !== undefined) {
		if (!Array.isArray(obj.priorityGoalIds)) return { ok: false, error: "priorityGoalIds must be an array." };
		const seen = new Set<string>();
		for (const item of obj.priorityGoalIds) {
			if (typeof item !== "string" || !item.trim() || item.trim().length > 120) {
				return { ok: false, error: "priorityGoalIds must contain non-empty strings." };
			}
			const trimmed = item.trim();
			if (!seen.has(trimmed)) {
				seen.add(trimmed);
				priorityGoalIds.push(trimmed);
			}
		}
	}

	let parsedReviewTypes: ReviewType[] | undefined;
	if (obj.reviewTypes !== undefined) {
		if (!Array.isArray(obj.reviewTypes)) return { ok: false, error: "reviewTypes must be an array." };
		const seen = new Set<string>();
		const list: ReviewType[] = [];
		for (const item of obj.reviewTypes) {
			if (typeof item !== "string" || !REVIEW_TYPE_SET.has(item)) {
				return { ok: false, error: `Invalid reviewType: ${String(item)}.` };
			}
			if (!seen.has(item)) {
				seen.add(item);
				list.push(item as ReviewType);
			}
		}
		if (list.length > 0) parsedReviewTypes = list;
	}

	let temporaryPreferences: StudyModeTemporaryPreferences | undefined;
	if (obj.temporaryPreferences !== undefined) {
		if (!obj.temporaryPreferences || typeof obj.temporaryPreferences !== "object" || Array.isArray(obj.temporaryPreferences)) {
			return { ok: false, error: "temporaryPreferences must be an object." };
		}
		const tp = obj.temporaryPreferences as Record<string, unknown>;
		const nextTp: StudyModeTemporaryPreferences = {};
		if (tp.explanationDepth !== undefined && tp.explanationDepth !== "") {
			if (typeof tp.explanationDepth !== "string" || !DEPTH_SET.has(tp.explanationDepth)) {
				return { ok: false, error: "Invalid temporary explanationDepth." };
			}
			nextTp.explanationDepth = tp.explanationDepth as ExplanationDepth;
		}
		if (tp.terminologyLevel !== undefined && tp.terminologyLevel !== "") {
			if (typeof tp.terminologyLevel !== "string" || !TERM_SET.has(tp.terminologyLevel)) {
				return { ok: false, error: "Invalid temporary terminologyLevel." };
			}
			nextTp.terminologyLevel = tp.terminologyLevel as TerminologyLevel;
		}
		if (tp.hintStyle !== undefined && tp.hintStyle !== "") {
			if (typeof tp.hintStyle !== "string" || !HINT_SET.has(tp.hintStyle)) {
				return { ok: false, error: "Invalid temporary hintStyle." };
			}
			nextTp.hintStyle = tp.hintStyle as HintStyle;
		}
		if (Object.keys(nextTp).length > 0) temporaryPreferences = nextTp;
	}

	return {
		ok: true,
		mode: {
			id,
			name,
			templateKind: obj.templateKind as StudyModeTemplateKind,
			...(BUILTIN_SET.has(id) || obj.builtin === true ? { builtin: true } : {}),
			dailyGoalMode: obj.dailyGoalMode as StudyModeDailyGoalSetting,
			...(dailyGoalMinutes !== undefined ? { dailyGoalMinutes } : {}),
			pauseStreak: obj.pauseStreak,
			reviews: obj.reviews as StudyModeReviewIntensity,
			newTopics: obj.newTopics as StudyModeNewTopicsSetting,
			reminders: obj.reminders as StudyModeReminderSetting,
			prioritySubjects,
			priorityGoalIds,
			...(parsedReviewTypes ? { reviewTypes: parsedReviewTypes } : {}),
			mockExams: obj.mockExams as StudyModeMockExamSetting,
			...(temporaryPreferences ? { temporaryPreferences } : {}),
		},
	};
}

export function parseStudyModeSchedule(
	raw: unknown,
	validModeIds?: ReadonlySet<string>,
): { ok: true; schedule: StudyModeSchedule } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "Schedule must be an object." };
	}
	const obj = raw as Record<string, unknown>;
	if (typeof obj.id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(obj.id.trim())) {
		return { ok: false, error: "Invalid schedule id." };
	}
	if (typeof obj.modeId !== "string" || !obj.modeId.trim()) {
		return { ok: false, error: "Schedule modeId is required." };
	}
	const modeId = obj.modeId.trim();
	if (validModeIds && !validModeIds.has(modeId)) {
		return { ok: false, error: `Unknown study mode: ${modeId}.` };
	}
	if (typeof obj.kind !== "string" || !SCHEDULE_KIND_SET.has(obj.kind)) {
		return { ok: false, error: "Invalid schedule kind." };
	}
	const kind = obj.kind as StudyModeScheduleKind;
	if (typeof obj.status !== "string" || !SCHEDULE_STATUS_SET.has(obj.status)) {
		return { ok: false, error: "Invalid schedule status." };
	}

	const startDate = obj.startDate === undefined || obj.startDate === "" ? undefined : obj.startDate;
	const endDate = obj.endDate === undefined || obj.endDate === "" ? undefined : obj.endDate;
	if (startDate !== undefined && !isValidDailyGoalDateKey(startDate)) {
		return { ok: false, error: "Invalid startDate." };
	}
	if (endDate !== undefined && !isValidDailyGoalDateKey(endDate)) {
		return { ok: false, error: "Invalid endDate." };
	}
	if (kind === "range" && (!startDate || !endDate)) {
		return { ok: false, error: "Date range schedule requires both startDate and endDate." };
	}
	if (kind === "manual" && !startDate) {
		return { ok: false, error: "Manual schedule requires startDate." };
	}
	if (startDate && endDate && endDate < startDate) {
		return { ok: false, error: "endDate cannot be earlier than startDate." };
	}

	let weekdays: number[] | undefined;
	if (kind === "weekly") {
		if (!Array.isArray(obj.weekdays) || obj.weekdays.length === 0) {
			return { ok: false, error: "Weekly schedule requires at least one weekday (0-6)." };
		}
		const seen = new Set<number>();
		for (const d of obj.weekdays) {
			if (typeof d !== "number" || !Number.isInteger(d) || d < 0 || d > 6) {
				return { ok: false, error: "Weekdays must be integers 0 (Mon) through 6 (Sun)." };
			}
			seen.add(d);
		}
		weekdays = [...seen].sort((a, b) => a - b);
	}

	const excludedDates: string[] = [];
	if (obj.excludedDates !== undefined) {
		if (!Array.isArray(obj.excludedDates)) return { ok: false, error: "excludedDates must be an array." };
		const seen = new Set<string>();
		for (const d of obj.excludedDates) {
			if (!isValidDailyGoalDateKey(d)) return { ok: false, error: `Invalid excludedDate: ${String(d)}.` };
			if (!seen.has(d)) {
				seen.add(d);
				excludedDates.push(d);
			}
		}
		excludedDates.sort();
	}

	const endedEarlyAt = obj.endedEarlyAt === undefined || obj.endedEarlyAt === "" ? undefined : obj.endedEarlyAt;
	if (endedEarlyAt !== undefined && !isValidDailyGoalDateKey(endedEarlyAt)) {
		return { ok: false, error: "Invalid endedEarlyAt date." };
	}

	let dailyGoalMinutesOverride: number | undefined;
	if (obj.dailyGoalMinutesOverride !== undefined && obj.dailyGoalMinutesOverride !== null) {
		if (
			typeof obj.dailyGoalMinutesOverride !== "number" ||
			!Number.isInteger(obj.dailyGoalMinutesOverride) ||
			obj.dailyGoalMinutesOverride < PERSONAL_PROFILE_DAILY_GOAL_MIN ||
			obj.dailyGoalMinutesOverride > PERSONAL_PROFILE_DAILY_GOAL_MAX
		) {
			return { ok: false, error: "Invalid dailyGoalMinutesOverride." };
		}
		dailyGoalMinutesOverride = obj.dailyGoalMinutesOverride;
	}

	let prioritySubjectsOverride: string[] | undefined;
	if (obj.prioritySubjectsOverride !== undefined) {
		if (!Array.isArray(obj.prioritySubjectsOverride)) {
			return { ok: false, error: "prioritySubjectsOverride must be an array." };
		}
		const list: string[] = [];
		const seen = new Set<string>();
		for (const item of obj.prioritySubjectsOverride) {
			if (typeof item !== "string" || !item.trim() || !hasAlnum(item.trim()) || item.trim().length > 120) {
				return { ok: false, error: "prioritySubjectsOverride must contain valid subject names." };
			}
			const trimmed = item.trim();
			if (!seen.has(trimmed.toLowerCase())) {
				seen.add(trimmed.toLowerCase());
				list.push(trimmed);
			}
		}
		if (list.length > 0) prioritySubjectsOverride = list;
	}

	const linkedGoalId =
		typeof obj.linkedGoalId === "string" && obj.linkedGoalId.trim() ? obj.linkedGoalId.trim() : undefined;
	if (!isIsoUtc(obj.createdAt) || !isIsoUtc(obj.updatedAt)) {
		return { ok: false, error: "Schedule timestamps must be valid ISO timestamps." };
	}

	return {
		ok: true,
		schedule: {
			id: obj.id.trim(),
			modeId,
			kind,
			...(startDate ? { startDate } : {}),
			...(endDate ? { endDate } : {}),
			...(weekdays ? { weekdays } : {}),
			excludedDates,
			...(endedEarlyAt ? { endedEarlyAt } : {}),
			status: obj.status as StudyModeScheduleStatus,
			...(linkedGoalId ? { linkedGoalId } : {}),
			...(dailyGoalMinutesOverride !== undefined ? { dailyGoalMinutesOverride } : {}),
			...(prioritySubjectsOverride ? { prioritySubjectsOverride } : {}),
			createdAt: obj.createdAt,
			updatedAt: obj.updatedAt,
		},
	};
}

export function parseStudyModesState(raw: unknown): { ok: true; state: StudyModesState } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "Study modes state must be an object." };
	}
	const obj = raw as Record<string, unknown>;
	if (obj.version !== STUDY_MODES_VERSION) {
		return { ok: false, error: `Unsupported study_modes version: ${String(obj.version)}.` };
	}
	if (!Array.isArray(obj.modes) || obj.modes.length > STUDY_MODES_MAX_COUNT) {
		return { ok: false, error: "Invalid study modes list." };
	}
	const modes: StudyMode[] = [];
	const seenModeIds = new Set<string>();
	for (const item of obj.modes) {
		const parsed = parseStudyMode(item);
		if (!parsed.ok) return parsed;
		if (seenModeIds.has(parsed.mode.id)) return { ok: false, error: `Duplicate study mode id: ${parsed.mode.id}.` };
		seenModeIds.add(parsed.mode.id);
		modes.push(parsed.mode);
	}
	for (const builtinId of BUILTIN_STUDY_MODE_IDS) {
		if (!seenModeIds.has(builtinId)) {
			return { ok: false, error: `Missing built-in study mode: ${builtinId}.` };
		}
	}

	if (!Array.isArray(obj.schedules) || obj.schedules.length > STUDY_MODE_SCHEDULES_MAX_COUNT) {
		return { ok: false, error: "Invalid study mode schedules list." };
	}
	const schedules: StudyModeSchedule[] = [];
	const seenScheduleIds = new Set<string>();
	for (const item of obj.schedules) {
		const parsed = parseStudyModeSchedule(item, seenModeIds);
		if (!parsed.ok) return parsed;
		if (seenScheduleIds.has(parsed.schedule.id)) {
			return { ok: false, error: `Duplicate schedule id: ${parsed.schedule.id}.` };
		}
		seenScheduleIds.add(parsed.schedule.id);
		schedules.push(parsed.schedule);
	}

	const dismissedExamProposalGoalIds: Record<string, string> = {};
	if (obj.dismissedExamProposalGoalIds !== undefined) {
		if (
			!obj.dismissedExamProposalGoalIds ||
			typeof obj.dismissedExamProposalGoalIds !== "object" ||
			Array.isArray(obj.dismissedExamProposalGoalIds)
		) {
			return { ok: false, error: "dismissedExamProposalGoalIds must be an object." };
		}
		for (const [goalId, examDate] of Object.entries(obj.dismissedExamProposalGoalIds as Record<string, unknown>)) {
			if (!goalId.trim() || !isValidDailyGoalDateKey(examDate)) {
				return { ok: false, error: "Invalid dismissedExamProposalGoalIds entry." };
			}
			dismissedExamProposalGoalIds[goalId] = examDate;
		}
	}

	const dismissedReentryScheduleIds: string[] = [];
	if (obj.dismissedReentryScheduleIds !== undefined) {
		if (!Array.isArray(obj.dismissedReentryScheduleIds)) {
			return { ok: false, error: "dismissedReentryScheduleIds must be an array." };
		}
		const seen = new Set<string>();
		for (const id of obj.dismissedReentryScheduleIds) {
			if (typeof id !== "string" || !id.trim()) {
				return { ok: false, error: "Invalid dismissedReentryScheduleIds entry." };
			}
			if (!seen.has(id.trim())) {
				seen.add(id.trim());
				dismissedReentryScheduleIds.push(id.trim());
			}
		}
	}

	if (!isIsoUtc(obj.updatedAt)) {
		return { ok: false, error: "study_modes.updatedAt must be a valid ISO timestamp." };
	}

	return {
		ok: true,
		state: {
			version: STUDY_MODES_VERSION,
			modes,
			schedules,
			dismissedExamProposalGoalIds,
			dismissedReentryScheduleIds,
			updatedAt: obj.updatedAt,
		},
	};
}

export function sanitizeStudyModesState(raw: unknown): StudyModesState {
	const parsed = parseStudyModesState(raw);
	if (parsed.ok) return parsed.state;
	const fallback = createDefaultStudyModesState();
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
	const obj = raw as Record<string, unknown>;
	const builtins = new Map(createBuiltinStudyModes().map((m) => [m.id, m]));
	const modes: StudyMode[] = [];
	const seenIds = new Set<string>();
	if (Array.isArray(obj.modes)) {
		for (const item of obj.modes) {
			const res = parseStudyMode(item);
			if (res.ok && !seenIds.has(res.mode.id)) {
				seenIds.add(res.mode.id);
				modes.push(res.mode);
			}
		}
	}
	for (const [id, mode] of builtins) {
		if (!seenIds.has(id)) {
			seenIds.add(id);
			modes.unshift(mode);
		}
	}
	const schedules: StudyModeSchedule[] = [];
	if (Array.isArray(obj.schedules)) {
		for (const item of obj.schedules) {
			const res = parseStudyModeSchedule(item, seenIds);
			if (res.ok) schedules.push(res.schedule);
		}
	}
	return {
		version: STUDY_MODES_VERSION,
		modes,
		schedules,
		dismissedExamProposalGoalIds:
			obj.dismissedExamProposalGoalIds && typeof obj.dismissedExamProposalGoalIds === "object"
				? Object.fromEntries(
						Object.entries(obj.dismissedExamProposalGoalIds as Record<string, unknown>).filter(
							([k, v]) => k.trim().length > 0 && isValidDailyGoalDateKey(v),
						),
					) as Record<string, string>
				: {},
		dismissedReentryScheduleIds: Array.isArray(obj.dismissedReentryScheduleIds)
			? obj.dismissedReentryScheduleIds.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
			: [],
		updatedAt: isIsoUtc(obj.updatedAt) ? obj.updatedAt : fallback.updatedAt,
	};
}

export function scheduleMatchesDate(schedule: StudyModeSchedule, dateKey: string, includeEndedBeforeCutoff = false): boolean {
	if (schedule.status === "cancelled") return false;
	if (!includeEndedBeforeCutoff && schedule.status !== "active") return false;
	if (schedule.endedEarlyAt && dateKey >= schedule.endedEarlyAt) return false;
	if (schedule.excludedDates.includes(dateKey)) return false;
	if (schedule.startDate && dateKey < schedule.startDate) return false;
	if (schedule.endDate && dateKey > schedule.endDate) return false;
	if (schedule.kind === "weekly") {
		return Boolean(schedule.weekdays?.includes(weekdayMon0(dateKey)));
	}
	return true;
}

const SCHEDULE_KIND_RANK: Record<StudyModeScheduleKind, number> = {
	manual: 3,
	range: 2,
	weekly: 1,
};

function resolveModeForDateInternal(
	state: StudyModesState,
	dateKey: string,
	includeEndedBeforeCutoff: boolean,
): ActiveStudyModeView | null {
	if (!isValidDailyGoalDateKey(dateKey)) return null;
	const modeById = new Map(state.modes.map((m) => [m.id, m]));
	const matching = state.schedules
		.filter((s) => scheduleMatchesDate(s, dateKey, includeEndedBeforeCutoff) && modeById.has(s.modeId))
		.sort(
			(a, b) =>
				SCHEDULE_KIND_RANK[b.kind] - SCHEDULE_KIND_RANK[a.kind] ||
				Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
		);
	const top = matching[0];
	if (!top) return null;
	const mode = modeById.get(top.modeId)!;
	if (mode.id === "normal" || mode.templateKind === "normal") return null;

	const effectiveDailyGoalMode: StudyModeDailyGoalSetting =
		top.dailyGoalMinutesOverride !== undefined ? "custom" : mode.dailyGoalMode;
	const effectiveDailyGoalMinutes =
		effectiveDailyGoalMode === "custom" ? (top.dailyGoalMinutesOverride ?? mode.dailyGoalMinutes) : undefined;
	const effectivePrioritySubjects =
		top.prioritySubjectsOverride && top.prioritySubjectsOverride.length > 0
			? top.prioritySubjectsOverride
			: mode.prioritySubjects;

	return {
		mode,
		schedule: top,
		effectiveDailyGoalMode,
		...(effectiveDailyGoalMinutes !== undefined ? { effectiveDailyGoalMinutes } : {}),
		effectivePrioritySubjects,
	};
}

export function resolveActiveStudyMode(state: StudyModesState, today: string): ActiveStudyModeView | null {
	return resolveModeForDateInternal(state, today, false);
}

/** Resolves whichever mode applied on a given date (including ended schedules before their endedEarlyAt cutoff). */
export function resolveModeForDate(state: StudyModesState, dateKey: string): ActiveStudyModeView | null {
	return resolveModeForDateInternal(state, dateKey, true);
}

/** Returns the active scheduled/manual mode, or the customizable "normal" template settings when in Normal mode. */
export function resolveEffectiveStudyMode(state: StudyModesState, today: string): ActiveStudyModeView | null {
	const active = resolveActiveStudyMode(state, today);
	if (active) return active;
	const normalMode = state.modes.find((m) => m.id === "normal");
	if (!normalMode) return null;
	return {
		mode: normalMode,
		schedule: {
			id: "normal",
			modeId: normalMode.id,
			kind: "manual",
			excludedDates: [],
			status: "active",
			createdAt: state.updatedAt,
			updatedAt: state.updatedAt,
		},
		effectiveDailyGoalMode: normalMode.dailyGoalMode,
		...(normalMode.dailyGoalMinutes !== undefined ? { effectiveDailyGoalMinutes: normalMode.dailyGoalMinutes } : {}),
		effectivePrioritySubjects: normalMode.prioritySubjects,
	};
}

export function effectiveDailyGoalForDate(
	state: StudyModesState,
	normalTarget: number | null,
	dateKey: string,
): number | null {
	const active = resolveModeForDate(state, dateKey) ?? resolveEffectiveStudyMode(state, dateKey);
	return applyModeToDailyGoalTarget(normalTarget, active).effectiveTarget;
}

export function computeWeekModeOverrides(state: StudyModesState, today: string): WeekModeOverrides {
	const pausedDays: string[] = [];
	const dayTargets: Record<string, number | null> = {};
	for (let i = 0; i < 7; i++) {
		const date = addDailyGoalDays(today, i);
		const resolved = resolveEffectiveStudyMode(state, date);
		if (!resolved) continue;
		if (resolved.effectiveDailyGoalMode === "paused") {
			pausedDays.push(date);
			dayTargets[date] = null;
		} else if (resolved.effectiveDailyGoalMode === "custom" && resolved.effectiveDailyGoalMinutes !== undefined) {
			dayTargets[date] = resolved.effectiveDailyGoalMinutes;
		}
	}
	return {
		...(pausedDays.length > 0 ? { pausedDays } : {}),
		...(Object.keys(dayTargets).length > 0 ? { dayTargets } : {}),
	};
}

export function isPauseMode(mode: StudyMode): boolean {
	return mode.templateKind === "vacation" || mode.dailyGoalMode === "paused" || mode.pauseStreak;
}

export function isDatePausedByStudyMode(state: StudyModesState, dateKey: string): boolean {
	const active = resolveActiveStudyMode(state, dateKey);
	return Boolean(active && isPauseMode(active.mode));
}

function countActualPausedDaysForSchedule(
	state: StudyModesState,
	schedule: StudyModeSchedule,
	fromDate: string,
	toDate: string,
	includeEndedBeforeCutoff: boolean,
): number {
	if (toDate < fromDate) return 0;
	const span = Math.min(366, diffDays(fromDate, toDate) + 1);
	let count = 0;
	for (let i = 0; i < span; i++) {
		const dateKey = addDailyGoalDays(fromDate, i);
		const resolved = resolveModeForDateInternal(state, dateKey, includeEndedBeforeCutoff);
		if (resolved && resolved.schedule.id === schedule.id && isPauseMode(resolved.mode)) {
			count++;
		}
	}
	return count;
}

export function computeUpcomingPausePrep(
	state: StudyModesState,
	today: string,
	goals: readonly GoalWithReadiness[],
	competencies: ReadonlyArray<CompetencyRecord & { state: CompetencyDerivedState }>,
	recentSessions: ReadonlyArray<{ id: string; title: string; pendingProblem?: boolean; pendingQuestion?: boolean }>,
): PausePrepSuggestion | null {
	if (!isValidDailyGoalDateKey(today)) return null;
	const modeById = new Map(state.modes.map((m) => [m.id, m]));
	const upcoming = state.schedules
		.filter((s) => {
			if (s.status !== "active" || s.kind !== "range" || !s.startDate || !s.endDate) return false;
			const mode = modeById.get(s.modeId);
			if (!mode || !isPauseMode(mode)) return false;
			const lead = diffDays(today, s.startDate);
			if (lead < 1 || lead > PAUSE_PREP_LEAD_DAYS) return false;
			return countActualPausedDaysForSchedule(state, s, s.startDate, s.endDate, false) >= LONG_PAUSE_MIN_DAYS;
		})
		.sort((a, b) => a.startDate!.localeCompare(b.startDate!))[0];

	if (!upcoming || !upcoming.startDate || !upcoming.endDate) return null;
	const mode = modeById.get(upcoming.modeId)!;
	const pauseDays = countActualPausedDaysForSchedule(state, upcoming, upcoming.startDate, upcoming.endDate, false);
	const items: PausePrepItem[] = [];

	for (const session of recentSessions) {
		if (items.length >= 4) break;
		if (session.pendingProblem || session.pendingQuestion) {
			items.push({
				id: `session:${session.id}`,
				kind: "session",
				title: session.title,
				reason: "Finish this open session before your pause starts.",
				href: `/chat/${encodeURIComponent(session.id)}`,
			});
		}
	}
	for (const comp of competencies) {
		if (items.length >= 4) break;
		if (comp.archived || comp.mergedIntoId) continue;
		if (comp.state.dueState !== "none") {
			items.push({
				id: `check:${comp.id}`,
				kind: "check",
				title: `${comp.subject} · ${comp.title}`,
				reason: comp.state.dueReason || "Complete this due check before your break.",
				href: "/memory?tab=improve",
			});
		}
	}
	for (const { goal, readiness } of goals) {
		if (items.length >= 4) break;
		if (goal.status !== "active") continue;
		if (readiness.daysRemaining !== null && readiness.daysRemaining >= 0 && readiness.daysRemaining <= pauseDays + 14) {
			items.push({
				id: `goal:${goal.id}`,
				kind: "goal",
				title: goal.title,
				reason: `Scheduled in ${readiness.daysRemaining} days — wrap up one section before pausing.`,
				href: `/exams/${encodeURIComponent(goal.id)}`,
			});
		}
	}

	return {
		scheduleId: upcoming.id,
		modeName: mode.name,
		startDate: upcoming.startDate,
		endDate: upcoming.endDate,
		daysUntilStart: diffDays(today, upcoming.startDate),
		pauseDays,
		items,
	};
}

export function computeExamSprintProposal(
	state: StudyModesState,
	today: string,
	goals: readonly GoalWithReadiness[],
): ExamSprintProposal | null {
	if (!isValidDailyGoalDateKey(today)) return null;
	const examMode = state.modes.find((m) => m.id === "exam_sprint" || m.templateKind === "exam");
	const activeNow = resolveActiveStudyMode(state, today);
	if (activeNow && activeNow.mode.templateKind === "exam") return null;

	const candidates = goals
		.filter(({ goal }) => goal.status === "active" && goal.kind === "exam" && isValidDailyGoalDateKey(goal.examDate))
		.map(({ goal }) => ({
			goal,
			daysRemaining: diffDays(today, goal.examDate!),
		}))
		.filter(({ goal, daysRemaining }) => {
			if (daysRemaining < 1 || daysRemaining > EXAM_PROPOSAL_LEAD_DAYS) return false;
			if (state.dismissedExamProposalGoalIds[goal.id] === goal.examDate) return false;
			const alreadyScheduled = state.schedules.some(
				(s) =>
					s.status === "active" &&
					s.linkedGoalId === goal.id &&
					(!s.endDate || s.endDate >= today),
			);
			return !alreadyScheduled;
		})
		.sort((a, b) => a.daysRemaining - b.daysRemaining);

	const nearest = candidates[0];
	if (!nearest) return null;
	return {
		goalId: nearest.goal.id,
		goalTitle: nearest.goal.title,
		subject: nearest.goal.subject,
		examDate: nearest.goal.examDate!,
		daysRemaining: nearest.daysRemaining,
		suggestedStartDate: today,
		suggestedEndDate: nearest.goal.examDate!,
		suggestedDailyGoalMinutes: examMode?.dailyGoalMinutes ?? 60,
	};
}

export function computePostPauseReentry(
	state: StudyModesState,
	today: string,
	reviewPool: ReviewPool,
	goals: readonly GoalWithReadiness[],
	dailyMinutes = 25,
): PostPauseReentryView | null {
	if (!isValidDailyGoalDateKey(today)) return null;
	if (isDatePausedByStudyMode(state, today)) return null;
	const dismissed = new Set(state.dismissedReentryScheduleIds);
	const modeById = new Map(state.modes.map((m) => [m.id, m]));

	const endedPauses: Array<{ schedule: StudyModeSchedule; mode: StudyMode; endedOn: string; pauseDays: number }> = [];
	for (const schedule of state.schedules) {
		if (dismissed.has(schedule.id) || schedule.status === "cancelled") continue;
		const mode = modeById.get(schedule.modeId);
		if (!mode || !isPauseMode(mode) || !schedule.startDate) continue;

		let endedOn: string | undefined;
		let pauseDays = 0;
		if (schedule.endedEarlyAt && schedule.endedEarlyAt <= today) {
			endedOn =
				schedule.endDate && schedule.endDate < schedule.endedEarlyAt ? schedule.endDate : schedule.endedEarlyAt;
			const dayBeforeEnd = addDailyGoalDays(schedule.endedEarlyAt, -1);
			const lastPausedDay = schedule.endDate && schedule.endDate < dayBeforeEnd ? schedule.endDate : dayBeforeEnd;
			pauseDays = countActualPausedDaysForSchedule(state, schedule, schedule.startDate, lastPausedDay, true);
		} else if (schedule.endDate && schedule.endDate < today) {
			endedOn = schedule.endDate;
			pauseDays = countActualPausedDaysForSchedule(state, schedule, schedule.startDate, schedule.endDate, true);
		}
		if (!endedOn || pauseDays < LONG_PAUSE_MIN_DAYS) continue;
		const daysSinceEnd = diffDays(endedOn, today);
		if (daysSinceEnd < 0 || daysSinceEnd > REENTRY_WINDOW_DAYS) continue;
		endedPauses.push({ schedule, mode, endedOn, pauseDays });
	}

	endedPauses.sort((a, b) => b.endedOn.localeCompare(a.endedOn));
	const latest = endedPauses[0];
	if (!latest) return null;

	const safeDailyMinutes = Math.max(10, Math.min(120, Math.round(dailyMinutes || 25)));
	const quickReviewMinutes = Math.min(15, safeDailyMinutes);
	const quickReviewSteps = planReview(reviewPool, quickReviewMinutes);

	const allSteps = [
		...planReview({ ...reviewPool, cards: [] }, "unlimited"),
		...planReview(reviewPool, "unlimited", { types: ["Cards"] }),
	];
	const targetDays = Math.min(5, Math.max(2, Math.ceil(latest.pauseDays / 2)));
	const multiDayPlan: ReentryDayPlan[] = [];
	let stepIdx = 0;
	for (let dayOffset = 0; dayOffset < targetDays && stepIdx < allSteps.length; dayOffset++) {
		const date = addDailyGoalDays(today, dayOffset);
		const items: ReentryDayPlan["items"] = [];
		let used = 0;
		while (stepIdx < allSteps.length) {
			const step = allSteps[stepIdx]!;
			if (used > 0 && used + step.minutes > safeDailyMinutes) break;
			items.push({
				kind: step.kind,
				label: step.topic ? `${step.topic.subject} · ${step.topic.title}` : `Due flashcards (${step.cardIds?.length ?? 0})`,
				minutes: step.minutes,
			});
			used += step.minutes;
			stepIdx++;
		}
		if (items.length > 0) {
			multiDayPlan.push({ date, totalMinutes: used, items });
		}
	}

	return {
		scheduleId: latest.schedule.id,
		modeName: latest.mode.name,
		endedOn: latest.endedOn,
		pauseDays: latest.pauseDays,
		quickReviewMinutes,
		quickReviewSteps,
		multiDayPlan,
		offerDiagnosticCheck:
			reviewPool.topics.length > 0 || goals.some((g) => g.goal.status === "active"),
	};
}

export function applyModeToDailyGoalTarget(
	normalTarget: number | null,
	active: ActiveStudyModeView | null,
): { effectiveTarget: number | null; paused: boolean; normalTarget: number | null } {
	if (!active) return { effectiveTarget: normalTarget, paused: false, normalTarget };
	if (active.effectiveDailyGoalMode === "paused") {
		return { effectiveTarget: null, paused: true, normalTarget };
	}
	if (active.effectiveDailyGoalMode === "custom" && active.effectiveDailyGoalMinutes !== undefined) {
		return { effectiveTarget: active.effectiveDailyGoalMinutes, paused: false, normalTarget };
	}
	return { effectiveTarget: normalTarget, paused: false, normalTarget };
}

export function applyModeToProfileForTutor(
	profile: PersonalLearningProfile,
	active: ActiveStudyModeView | null,
): PersonalLearningProfile {
	const tp = active?.mode.temporaryPreferences;
	if (!tp) return profile;
	return {
		...profile,
		preferences: {
			...profile.preferences,
			...(tp.explanationDepth ? { explanationDepth: tp.explanationDepth } : {}),
			...(tp.terminologyLevel ? { terminologyLevel: tp.terminologyLevel } : {}),
			...(tp.hintStyle ? { hintStyle: tp.hintStyle } : {}),
		},
	};
}

export function applyModeToRecommendations(
	recommendations: RecommendationsByBudget,
	active: ActiveStudyModeView | null,
): RecommendationsByBudget {
	if (!active) return recommendations;
	const { mode, effectivePrioritySubjects } = active;
	const prioritySubjects = new Set(effectivePrioritySubjects.map((s) => s.trim().toLowerCase()));
	const priorityGoals = new Set(mode.priorityGoalIds);

	const filterAndRank = (actions: RecommendedAction[]): RecommendedAction[] => {
		if (mode.reminders === "off") return [];
		const next: RecommendedAction[] = [];
		for (const action of actions) {
			const isNewTopic = action.kind === "roadmap_node" || action.kind === "start_session";
			const isReview =
				action.kind === "blind_retest" ||
				action.kind === "contrast_drill" ||
				action.kind === "refresh_check" ||
				action.kind === "flashcards";
			const isMock = action.kind === "mock_exam";

			if (isNewTopic && mode.newTopics === "paused") continue;
			if (isReview && mode.reviews === "paused") continue;
			if (isMock && mode.mockExams === "paused") continue;

			let delta = 0;
			if (isNewTopic && mode.newTopics === "reduced") delta -= 20;
			if (isReview && mode.reviews === "intensive") delta += 15;
			if (isMock && mode.mockExams === "prioritize") delta += 25;
			if (action.subject && prioritySubjects.has(action.subject.trim().toLowerCase())) delta += 20;
			if (action.goalId && priorityGoals.has(action.goalId)) delta += 25;

			next.push(delta === 0 ? action : { ...action, priorityScore: action.priorityScore + delta });
		}
		const sorted = next.sort((a, b) => b.priorityScore - a.priorityScore);
		return mode.reminders === "reduced" ? sorted.slice(0, 1) : sorted;
	};

	const result = {} as Record<string, RecommendedAction[]>;
	for (const [key, list] of Object.entries(recommendations)) {
		if (!list) continue;
		result[key] = filterAndRank(list);
	}
	return result as RecommendationsByBudget;
}
