/**
 * E08 Personal Study Streak, Activity Milestones, Achievement Collection & Congratulations (Zone-3 pure).
 *
 * Design guarantees:
 * - Flexible by default: missed daily goals do NOT break an active streak, external time counts,
 *   planned rest days and E07 study-mode pauses (including automatically ended pauses) bridge seamlessly.
 * - Best streak remains visible after any break. No red alarms, XP, virtual currencies, or leaderboards.
 * - Activity milestones recognize invested time & regularity and NEVER grant competency credit.
 * - Every celebrated milestone is tracked permanently by canonical ID so vacations, recalculations,
 *   and retroactive time corrections never fire duplicate congratulations.
 */

import { weekStartMon, weekdayIndexMon0 } from "../activity/index-model.ts";
import { addDailyGoalDays, isValidDailyGoalDateKey } from "../daily-goal.ts";
import { isPauseMode, resolveModeForDate, type StudyModesState } from "./study-modes.ts";

export const STUDY_STREAK_VERSION = 1 as const;
export const STUDY_STREAK_MIN_MINUTES_MIN = 1;
export const STUDY_STREAK_MIN_MINUTES_MAX = 240;
export const STUDY_STREAK_CUSTOM_MILESTONES_MAX = 30;
/** Higher storage ceiling so V2 backup merges can preserve distinct personal goals from both sides without dropping. */
export const STUDY_STREAK_CUSTOM_MILESTONES_STORAGE_MAX = 200;

export const ACHIEVEMENT_CATEGORIES = [
	"regularity",
	"endurance",
	"subject_knowledge",
	"improvement",
	"independence",
	"exam_prep",
] as const;
export type AchievementCategory = (typeof ACHIEVEMENT_CATEGORIES)[number];

export const ACHIEVEMENT_CATEGORY_LABELS: Readonly<Record<AchievementCategory, string>> = {
	regularity: "Regularity",
	endurance: "Endurance",
	subject_knowledge: "Subject knowledge",
	improvement: "Improvement",
	independence: "Independence",
	exam_prep: "Exam preparation",
};

export const CUSTOM_MILESTONE_METRICS = [
	"active_days",
	"streak_days",
	"total_hours",
	"subject_hours",
	"independent_proofs",
	"overcome_errors",
	"practice_exams",
] as const;
export type CustomMilestoneMetric = (typeof CUSTOM_MILESTONE_METRICS)[number];

export const CUSTOM_MILESTONE_METRIC_LABELS: Readonly<Record<CustomMilestoneMetric, string>> = {
	active_days: "Active study days",
	streak_days: "Study streak (days)",
	total_hours: "Total study hours",
	subject_hours: "Hours in a subject",
	independent_proofs: "Independent proofs",
	overcome_errors: "Confirmed overcome errors",
	practice_exams: "Completed practice exams",
};

export interface StudyStreakRules {
	minMinutesPerDay: number;
	targetDaysPerWeek: number | null;
	/** Mon=0 .. Sun=6 planned rest weekdays that never break the streak. */
	restWeekdays: number[];
	includeExternalTime: boolean;
	requireDailyGoal: boolean;
	celebrationsEnabled: boolean;
	animationsEnabled: boolean;
}

export interface CustomActivityMilestone {
	id: string;
	title: string;
	category: AchievementCategory;
	metric: CustomMilestoneMetric;
	target: number;
	subject?: string;
	createdAt: string;
}

export interface CelebratedMilestoneRecord {
	reachedAt: string;
	dismissedAt?: string;
}

export interface StudyStreakState {
	version: typeof STUDY_STREAK_VERSION;
	rules: StudyStreakRules;
	customMilestones: CustomActivityMilestone[];
	celebratedMilestones: Record<string, CelebratedMilestoneRecord>;
	updatedAt: string;
}

export interface StreakDayInput {
	date: string;
	totalMinutes: number;
	internalMinutes: number;
	externalMinutes: number;
	goalMinutes: number | null;
	goalReached: boolean;
	practiceSolved: number;
	flashcardReviews: number;
}

export type StreakProtectionKind = "study_mode" | "rest_weekday" | "planned_day_off" | "weekly_target";

export interface StreakDayStatus {
	date: string;
	status: "qualified" | "protected" | "open" | "missed";
	effectiveMinutes: number;
	protectedBy?: StreakProtectionKind;
	protectionLabel?: string;
}

export interface StudyStreakSummary {
	currentStreak: number;
	bestStreak: number;
	today: string;
	todayStatus: "qualified" | "protected" | "open";
	todayProtectionLabel?: string;
	todayEffectiveMinutes: number;
	activeDaysInWindow: number;
	recentDays: StreakDayStatus[];
}

export interface AchievementMetrics {
	currentStreak: number;
	bestStreak: number;
	totalActiveDays: number;
	totalMinutes: number;
	subjectMinutes: Record<string, number>;
	consolidatedCompetencies: number;
	overcomeErrors: number;
	independentProofs: number;
	completedPracticeExams: number;
	completedGoals: number;
}

export interface AchievementMilestoneView {
	id: string;
	title: string;
	description: string;
	category: AchievementCategory;
	isCustom: boolean;
	isActivityOnly: boolean;
	metric: CustomMilestoneMetric | "consolidated_competencies" | "completed_goals";
	unit: "days" | "hours" | "proofs" | "errors" | "exams" | "topics" | "goals";
	subject?: string;
	current: number;
	target: number;
	remaining: number;
	progressPct: number;
	achieved: boolean;
	reachedAt?: string;
}

export interface MilestoneCelebration {
	milestoneId: string;
	title: string;
	category: AchievementCategory;
	message: string;
	reachedAt: string;
}

export interface StudyStreakOverview {
	today: string;
	state: StudyStreakState;
	streak: StudyStreakSummary;
	metrics: AchievementMetrics;
	milestones: AchievementMilestoneView[];
	pendingCelebrations: MilestoneCelebration[];
}

export function createDefaultStudyStreakRules(): StudyStreakRules {
	return {
		minMinutesPerDay: 1,
		targetDaysPerWeek: null,
		restWeekdays: [],
		includeExternalTime: true,
		requireDailyGoal: false,
		celebrationsEnabled: true,
		animationsEnabled: true,
	};
}

export function createDefaultStudyStreakState(nowIso = "1970-01-01T00:00:00.000Z"): StudyStreakState {
	return {
		version: STUDY_STREAK_VERSION,
		rules: createDefaultStudyStreakRules(),
		customMilestones: [],
		celebratedMilestones: {},
		updatedAt: nowIso,
	};
}

const CATEGORY_SET = new Set<string>(ACHIEVEMENT_CATEGORIES);
const METRIC_SET = new Set<string>(CUSTOM_MILESTONE_METRICS);
const FORBIDDEN_RECORD_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ALLOWED_RULES_KEYS = new Set([
	"minMinutesPerDay",
	"targetDaysPerWeek",
	"restWeekdays",
	"includeExternalTime",
	"requireDailyGoal",
	"celebrationsEnabled",
	"animationsEnabled",
]);
const ALLOWED_CUSTOM_MILESTONE_KEYS = new Set([
	"id",
	"title",
	"category",
	"metric",
	"target",
	"subject",
	"createdAt",
]);
const ALLOWED_STATE_KEYS = new Set([
	"version",
	"rules",
	"customMilestones",
	"celebratedMilestones",
	"updatedAt",
]);
const ALLOWED_CELEBRATED_RECORD_KEYS = new Set(["reachedAt", "dismissedAt"]);
const STRICT_ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function unknownKey(obj: Record<string, unknown>, allowed: ReadonlySet<string>): string | null {
	for (const key of Object.keys(obj)) {
		if (!allowed.has(key)) return key;
	}
	return null;
}

function hasOwn(obj: object, key: string): boolean {
	return Object.prototype.hasOwnProperty.call(obj, key);
}

function isSafeRecordKey(key: string): boolean {
	return key.trim().length > 0 && key.length <= 160 && !FORBIDDEN_RECORD_KEYS.has(key);
}

function isIsoUtc(value: unknown): value is string {
	if (typeof value !== "string" || !STRICT_ISO_UTC_RE.test(value)) return false;
	const ms = Date.parse(value);
	if (!Number.isFinite(ms)) return false;
	return new Date(ms).toISOString().startsWith(value.slice(0, 19));
}

function hasAlnum(value: string): boolean {
	return /[\p{L}\p{N}]/u.test(value);
}

function slugifySubject(subject: string): string {
	return subject
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9\p{L}]+/gu, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 48);
}

function metricTargetLimit(metric: CustomMilestoneMetric): number {
	switch (metric) {
		case "active_days":
		case "streak_days":
			return 3650;
		case "practice_exams":
			return 1000;
		default:
			return 10000;
	}
}

export function parseStudyStreakRules(
	raw: unknown,
): { ok: true; rules: StudyStreakRules } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "Streak rules must be an object." };
	}
	const obj = raw as Record<string, unknown>;
	const extraRuleKey = unknownKey(obj, ALLOWED_RULES_KEYS);
	if (extraRuleKey !== null) {
		return { ok: false, error: `Unknown streak rule field: ${JSON.stringify(extraRuleKey)}` };
	}
	if (
		typeof obj.minMinutesPerDay !== "number" ||
		!Number.isInteger(obj.minMinutesPerDay) ||
		obj.minMinutesPerDay < STUDY_STREAK_MIN_MINUTES_MIN ||
		obj.minMinutesPerDay > STUDY_STREAK_MIN_MINUTES_MAX
	) {
		return {
			ok: false,
			error: `Minimum learning time must be a whole number between ${STUDY_STREAK_MIN_MINUTES_MIN} and ${STUDY_STREAK_MIN_MINUTES_MAX} minutes.`,
		};
	}
	let targetDaysPerWeek: number | null = null;
	if (obj.targetDaysPerWeek !== null && obj.targetDaysPerWeek !== undefined) {
		if (
			typeof obj.targetDaysPerWeek !== "number" ||
			!Number.isInteger(obj.targetDaysPerWeek) ||
			obj.targetDaysPerWeek < 1 ||
			obj.targetDaysPerWeek > 7
		) {
			return { ok: false, error: "Study days per week must be between 1 and 7, or unset." };
		}
		targetDaysPerWeek = obj.targetDaysPerWeek;
	}
	if (!Array.isArray(obj.restWeekdays)) {
		return { ok: false, error: "restWeekdays must be an array." };
	}
	const restSet = new Set<number>();
	for (const d of obj.restWeekdays) {
		if (typeof d !== "number" || !Number.isInteger(d) || d < 0 || d > 6) {
			return { ok: false, error: "Rest weekdays must be integers from 0 (Mon) to 6 (Sun)." };
		}
		restSet.add(d);
	}
	if (typeof obj.includeExternalTime !== "boolean") {
		return { ok: false, error: "includeExternalTime must be a boolean." };
	}
	if (typeof obj.requireDailyGoal !== "boolean") {
		return { ok: false, error: "requireDailyGoal must be a boolean." };
	}
	if (typeof obj.celebrationsEnabled !== "boolean") {
		return { ok: false, error: "celebrationsEnabled must be a boolean." };
	}
	if (typeof obj.animationsEnabled !== "boolean") {
		return { ok: false, error: "animationsEnabled must be a boolean." };
	}

	return {
		ok: true,
		rules: {
			minMinutesPerDay: obj.minMinutesPerDay,
			targetDaysPerWeek,
			restWeekdays: [...restSet].sort((a, b) => a - b),
			includeExternalTime: obj.includeExternalTime,
			requireDailyGoal: obj.requireDailyGoal,
			celebrationsEnabled: obj.celebrationsEnabled,
			animationsEnabled: obj.animationsEnabled,
		},
	};
}

export function parseCustomActivityMilestone(
	raw: unknown,
): { ok: true; milestone: CustomActivityMilestone } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "Custom milestone must be an object." };
	}
	const obj = raw as Record<string, unknown>;
	const extraMilestoneKey = unknownKey(obj, ALLOWED_CUSTOM_MILESTONE_KEYS);
	if (extraMilestoneKey !== null) {
		return { ok: false, error: `Unknown custom milestone field: ${JSON.stringify(extraMilestoneKey)}` };
	}
	if (typeof obj.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(obj.id.trim())) {
		return { ok: false, error: "Invalid custom milestone id." };
	}
	if (typeof obj.title !== "string" || !obj.title.trim() || !hasAlnum(obj.title.trim()) || obj.title.trim().length > 80) {
		return { ok: false, error: "Enter a valid milestone title." };
	}
	if (typeof obj.category !== "string" || !CATEGORY_SET.has(obj.category)) {
		return { ok: false, error: "Invalid milestone category." };
	}
	if (typeof obj.metric !== "string" || !METRIC_SET.has(obj.metric)) {
		return { ok: false, error: "Invalid milestone metric." };
	}
	const metric = obj.metric as CustomMilestoneMetric;
	const maxTarget = metricTargetLimit(metric);
	if (
		typeof obj.target !== "number" ||
		!Number.isInteger(obj.target) ||
		obj.target < 1 ||
		obj.target > maxTarget
	) {
		return { ok: false, error: `Target must be a whole number between 1 and ${maxTarget}.` };
	}
	let subject: string | undefined;
	if (metric === "subject_hours") {
		if (
			typeof obj.subject !== "string" ||
			!obj.subject.trim() ||
			!hasAlnum(obj.subject.trim()) ||
			obj.subject.trim().length > 120
		) {
			return { ok: false, error: "Choose a valid subject for subject-hour milestones." };
		}
		subject = obj.subject.trim();
	} else if (obj.subject !== undefined) {
		return { ok: false, error: "Subject is only supported for subject-hour milestones." };
	}
	if (!isIsoUtc(obj.createdAt)) {
		return { ok: false, error: "createdAt must be an ISO UTC timestamp." };
	}

	return {
		ok: true,
		milestone: {
			id: obj.id.trim(),
			title: obj.title.trim(),
			category: obj.category as AchievementCategory,
			metric,
			target: obj.target,
			...(subject ? { subject } : {}),
			createdAt: obj.createdAt,
		},
	};
}

export function parseStudyStreakState(
	raw: unknown,
): { ok: true; state: StudyStreakState } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "study_streak must be an object." };
	}
	const obj = raw as Record<string, unknown>;
	const extraStateKey = unknownKey(obj, ALLOWED_STATE_KEYS);
	if (extraStateKey !== null) {
		return { ok: false, error: `Unknown study_streak field: ${JSON.stringify(extraStateKey)}` };
	}
	if (obj.version !== STUDY_STREAK_VERSION) {
		return { ok: false, error: `study_streak.version must be ${STUDY_STREAK_VERSION}.` };
	}
	const parsedRules = parseStudyStreakRules(obj.rules);
	if (!parsedRules.ok) return parsedRules;

	if (!Array.isArray(obj.customMilestones)) {
		return { ok: false, error: "customMilestones must be an array." };
	}
	if (obj.customMilestones.length > STUDY_STREAK_CUSTOM_MILESTONES_STORAGE_MAX) {
		return { ok: false, error: `At most ${STUDY_STREAK_CUSTOM_MILESTONES_STORAGE_MAX} custom milestones are supported.` };
	}
	const customMilestones: CustomActivityMilestone[] = [];
	const seenIds = new Set<string>();
	for (const item of obj.customMilestones) {
		const parsed = parseCustomActivityMilestone(item);
		if (!parsed.ok) return parsed;
		if (seenIds.has(parsed.milestone.id)) {
			return { ok: false, error: `Duplicate custom milestone id: ${parsed.milestone.id}` };
		}
		seenIds.add(parsed.milestone.id);
		customMilestones.push(parsed.milestone);
	}

	if (!obj.celebratedMilestones || typeof obj.celebratedMilestones !== "object" || Array.isArray(obj.celebratedMilestones)) {
		return { ok: false, error: "celebratedMilestones must be an object." };
	}
	const celebratedMilestones: Record<string, CelebratedMilestoneRecord> = {};
	for (const [id, rec] of Object.entries(obj.celebratedMilestones as Record<string, unknown>)) {
		if (!isSafeRecordKey(id) || !rec || typeof rec !== "object" || Array.isArray(rec)) {
			return { ok: false, error: "Invalid celebratedMilestones entry." };
		}
		const recObj = rec as Record<string, unknown>;
		const extraRecKey = unknownKey(recObj, ALLOWED_CELEBRATED_RECORD_KEYS);
		if (extraRecKey !== null) {
			return { ok: false, error: `Unknown celebratedMilestones field: ${JSON.stringify(extraRecKey)}` };
		}
		if (!isIsoUtc(recObj.reachedAt)) {
			return { ok: false, error: "celebratedMilestones.reachedAt must be an ISO UTC timestamp." };
		}
		if (recObj.dismissedAt !== undefined && !isIsoUtc(recObj.dismissedAt)) {
			return { ok: false, error: "celebratedMilestones.dismissedAt must be an ISO UTC timestamp." };
		}
		celebratedMilestones[id] = {
			reachedAt: recObj.reachedAt,
			...(typeof recObj.dismissedAt === "string" ? { dismissedAt: recObj.dismissedAt } : {}),
		};
	}

	if (!isIsoUtc(obj.updatedAt)) {
		return { ok: false, error: "study_streak.updatedAt must be an ISO UTC timestamp." };
	}

	return {
		ok: true,
		state: {
			version: STUDY_STREAK_VERSION,
			rules: parsedRules.rules,
			customMilestones,
			celebratedMilestones,
			updatedAt: obj.updatedAt,
		},
	};
}

export function sanitizeStudyStreakState(raw: unknown): StudyStreakState {
	const parsed = parseStudyStreakState(raw);
	if (parsed.ok) return parsed.state;
	const fallback = createDefaultStudyStreakState();
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
	const obj = raw as Record<string, unknown>;
	const rulesParsed = parseStudyStreakRules(obj.rules);
	const customMilestones: CustomActivityMilestone[] = [];
	const seen = new Set<string>();
	if (Array.isArray(obj.customMilestones)) {
		for (const item of obj.customMilestones) {
			const m = parseCustomActivityMilestone(item);
			if (m.ok && !seen.has(m.milestone.id) && customMilestones.length < STUDY_STREAK_CUSTOM_MILESTONES_STORAGE_MAX) {
				seen.add(m.milestone.id);
				customMilestones.push(m.milestone);
			}
		}
	}
	const celebratedMilestones: Record<string, CelebratedMilestoneRecord> = {};
	if (obj.celebratedMilestones && typeof obj.celebratedMilestones === "object" && !Array.isArray(obj.celebratedMilestones)) {
		for (const [id, rec] of Object.entries(obj.celebratedMilestones as Record<string, unknown>)) {
			if (!isSafeRecordKey(id) || !rec || typeof rec !== "object" || Array.isArray(rec)) continue;
			const r = rec as Record<string, unknown>;
			if (!isIsoUtc(r.reachedAt)) continue;
			celebratedMilestones[id] = {
				reachedAt: r.reachedAt,
				...(isIsoUtc(r.dismissedAt) ? { dismissedAt: r.dismissedAt } : {}),
			};
		}
	}
	return {
		version: STUDY_STREAK_VERSION,
		rules: rulesParsed.ok ? rulesParsed.rules : fallback.rules,
		customMilestones,
		celebratedMilestones,
		updatedAt: isIsoUtc(obj.updatedAt) ? obj.updatedAt : fallback.updatedAt,
	};
}

/** Merges two study_streak states for V2 backup merge-restore, preserving all custom milestones and dismissals. */
export function mergeStudyStreakStates(current: StudyStreakState, incoming: StudyStreakState): StudyStreakState {
	const incomingNewer = Date.parse(incoming.updatedAt) > Date.parse(current.updatedAt);
	const rules = incomingNewer ? incoming.rules : current.rules;

	const customMap = new Map<string, CustomActivityMilestone>();
	for (const m of current.customMilestones) customMap.set(m.id, m);
	for (const m of incoming.customMilestones) {
		if (!customMap.has(m.id) || incomingNewer) {
			customMap.set(m.id, m);
		}
	}

	const celebrated: Record<string, CelebratedMilestoneRecord> = {};
	for (const [id, rec] of Object.entries(current.celebratedMilestones)) {
		if (isSafeRecordKey(id)) celebrated[id] = rec;
	}
	for (const [id, inc] of Object.entries(incoming.celebratedMilestones)) {
		if (!isSafeRecordKey(id)) continue;
		const ex = hasOwn(celebrated, id) ? celebrated[id] : undefined;
		if (!ex) {
			celebrated[id] = inc;
		} else {
			const earliestReached = Date.parse(inc.reachedAt) < Date.parse(ex.reachedAt) ? inc.reachedAt : ex.reachedAt;
			const dismissedAt = ex.dismissedAt ?? inc.dismissedAt;
			celebrated[id] = {
				reachedAt: earliestReached,
				...(dismissedAt ? { dismissedAt } : {}),
			};
		}
	}

	return {
		version: STUDY_STREAK_VERSION,
		rules,
		customMilestones: [...customMap.values()],
		celebratedMilestones: celebrated,
		updatedAt: incomingNewer ? incoming.updatedAt : current.updatedAt,
	};
}

interface InternalDayEval {
	date: string;
	weekStart: string;
	effectiveMinutes: number;
	qualified: boolean;
	studyModePause: boolean;
	protectedBy?: StreakProtectionKind;
	protectionLabel?: string;
}

export function computeStudyStreak(options: {
	days: ReadonlyArray<StreakDayInput>;
	rules: StudyStreakRules;
	studyModes: StudyModesState;
	plannedDaysOff?: ReadonlySet<string>;
	today: string;
}): StudyStreakSummary {
	const { rules, studyModes, plannedDaysOff, today } = options;
	const sorted = [...options.days]
		.filter((d) => isValidDailyGoalDateKey(d.date) && d.date <= today)
		.sort((a, b) => a.date.localeCompare(b.date));

	const evals: InternalDayEval[] = sorted.map((day) => {
		const effectiveMinutes = Math.max(0, Math.round(rules.includeExternalTime ? day.totalMinutes : day.internalMinutes));
		const hasMinActivity =
			effectiveMinutes >= rules.minMinutesPerDay ||
			(rules.minMinutesPerDay <= 1 && (day.practiceSolved > 0 || day.flashcardReviews > 0));
		const qualified =
			rules.requireDailyGoal && day.goalMinutes !== null
				? hasMinActivity && effectiveMinutes >= day.goalMinutes
				: hasMinActivity;

		const modeView = resolveModeForDate(studyModes, day.date);
		const studyModePause = Boolean(modeView && isPauseMode(modeView.mode));
		let protectedBy: StreakProtectionKind | undefined;
		let protectionLabel: string | undefined;
		if (studyModePause && modeView) {
			protectedBy = "study_mode";
			protectionLabel = `Protected by ${modeView.mode.name}`;
		} else if (rules.restWeekdays.includes(weekdayIndexMon0(day.date))) {
			protectedBy = "rest_weekday";
			protectionLabel = "Planned rest day";
		} else if (plannedDaysOff?.has(day.date)) {
			protectedBy = "planned_day_off";
			protectionLabel = "Planned day off";
		}

		return {
			date: day.date,
			weekStart: weekStartMon(day.date),
			effectiveMinutes,
			qualified,
			studyModePause,
			...(protectedBy ? { protectedBy, protectionLabel } : {}),
		};
	});

	// Apply flexible weekly study-day target (targetDaysPerWeek) per Mon–Sun week.
	if (rules.targetDaysPerWeek !== null) {
		const byWeek = new Map<string, InternalDayEval[]>();
		for (const item of evals) {
			const group = byWeek.get(item.weekStart) ?? [];
			group.push(item);
			byWeek.set(item.weekStart, group);
		}
		const currentWeekStart = weekStartMon(today);
		const todayWeekday = weekdayIndexMon0(today); // 0=Mon..6=Sun

		for (const [wkStart, group] of byWeek) {
			const qualifiedCount = group.filter((d) => d.qualified).length;
			const qualifiedDates = new Set(group.filter((d) => d.qualified).map((d) => d.date));
			let studyModePauseDays = 0;
			let futurePauseDays = 0;
			for (let offset = 0; offset < 7; offset++) {
				const wkDate = addDailyGoalDays(wkStart, offset);
				if (qualifiedDates.has(wkDate)) continue;
				const modeView = resolveModeForDate(studyModes, wkDate);
				if (modeView && isPauseMode(modeView.mode)) {
					studyModePauseDays++;
					if (wkDate > today) futurePauseDays++;
				}
			}
			// Study-mode pauses reduce the required active days for that week; regular days off are part of the flexible budget.
			const effectiveTarget = Math.max(0, rules.targetDaysPerWeek - studyModePauseDays);

			let canBridgeWeek = false;
			if (wkStart === currentWeekStart) {
				const todayItem = group.find((d) => d.date === today);
				const remainingWorkDaysAfterToday = Math.max(0, 6 - todayWeekday - futurePauseDays);
				const todayPotential = todayItem && !todayItem.qualified && !todayItem.studyModePause ? 1 : 0;
				canBridgeWeek = qualifiedCount + remainingWorkDaysAfterToday + todayPotential >= effectiveTarget;
			} else {
				canBridgeWeek = qualifiedCount >= effectiveTarget;
			}

			if (canBridgeWeek) {
				for (const item of group) {
					if (!item.qualified && !item.protectedBy) {
						item.protectedBy = "weekly_target";
						item.protectionLabel = `Flexible day (${rules.targetDaysPerWeek} days/week goal)`;
					}
				}
			}
		}
	}

	let running = 0;
	let bestStreak = 0;
	const dayStatuses: StreakDayStatus[] = [];

	for (const item of evals) {
		if (item.qualified) {
			running += 1;
			if (running > bestStreak) bestStreak = running;
			dayStatuses.push({
				date: item.date,
				status: "qualified",
				effectiveMinutes: item.effectiveMinutes,
			});
		} else if (item.protectedBy) {
			dayStatuses.push({
				date: item.date,
				status: "protected",
				effectiveMinutes: item.effectiveMinutes,
				protectedBy: item.protectedBy,
				protectionLabel: item.protectionLabel,
			});
		} else if (item.date === today) {
			// Today is still open — never break an active streak before the day ends.
			dayStatuses.push({
				date: item.date,
				status: "open",
				effectiveMinutes: item.effectiveMinutes,
			});
		} else {
			running = 0;
			dayStatuses.push({
				date: item.date,
				status: "missed",
				effectiveMinutes: item.effectiveMinutes,
			});
		}
	}

	const todayEval = dayStatuses.find((d) => d.date === today);
	const todayStatus: StudyStreakSummary["todayStatus"] =
		todayEval?.status === "qualified"
			? "qualified"
			: todayEval?.status === "protected"
				? "protected"
				: "open";

	return {
		currentStreak: running,
		bestStreak: Math.max(bestStreak, running),
		today,
		todayStatus,
		...(todayEval?.protectionLabel ? { todayProtectionLabel: todayEval.protectionLabel } : {}),
		todayEffectiveMinutes: todayEval?.effectiveMinutes ?? 0,
		activeDaysInWindow: evals.filter((d) => d.qualified).length,
		recentDays: dayStatuses.slice(-14),
	};
}

interface BuiltinMilestoneDef {
	id: string;
	title: string;
	description: string;
	category: AchievementCategory;
	isActivityOnly: boolean;
	metric: AchievementMilestoneView["metric"];
	unit: AchievementMilestoneView["unit"];
	target: number;
	subject?: string;
}

function buildBuiltinMilestones(metrics: AchievementMetrics): BuiltinMilestoneDef[] {
	const list: BuiltinMilestoneDef[] = [
		// Regularity
		{ id: "streak:3", title: "3-day study streak", description: "Stay consistent across 3 active study days.", category: "regularity", isActivityOnly: true, metric: "streak_days", unit: "days", target: 3 },
		{ id: "streak:7", title: "7-day study streak", description: "One full week of steady study rhythm.", category: "regularity", isActivityOnly: true, metric: "streak_days", unit: "days", target: 7 },
		{ id: "streak:14", title: "14-day study streak", description: "Two consecutive weeks of active learning.", category: "regularity", isActivityOnly: true, metric: "streak_days", unit: "days", target: 14 },
		{ id: "streak:30", title: "30-day study streak", description: "A full month of regular study habits.", category: "regularity", isActivityOnly: true, metric: "streak_days", unit: "days", target: 30 },
		{ id: "streak:100", title: "100-day study streak", description: "Long-term learning continuity across 100 active days.", category: "regularity", isActivityOnly: true, metric: "streak_days", unit: "days", target: 100 },

		// Endurance
		{ id: "active_days:10", title: "10 active study days", description: "Showed up to learn on 10 separate days.", category: "endurance", isActivityOnly: true, metric: "active_days", unit: "days", target: 10 },
		{ id: "active_days:50", title: "50 active study days", description: "Sustained learning across 50 active days.", category: "endurance", isActivityOnly: true, metric: "active_days", unit: "days", target: 50 },
		{ id: "active_days:100", title: "100 active study days", description: "Invested steady effort across 100 active days.", category: "endurance", isActivityOnly: true, metric: "active_days", unit: "days", target: 100 },
		{ id: "total_hours:10", title: "10 hours of learning", description: "10 hours of focused study time logged.", category: "endurance", isActivityOnly: true, metric: "total_hours", unit: "hours", target: 10 },
		{ id: "total_hours:50", title: "50 hours of learning", description: "50 hours of focused study time logged.", category: "endurance", isActivityOnly: true, metric: "total_hours", unit: "hours", target: 50 },
		{ id: "total_hours:100", title: "100 hours of learning", description: "100 hours of focused study time logged.", category: "endurance", isActivityOnly: true, metric: "total_hours", unit: "hours", target: 100 },

		// Subject knowledge
		{ id: "consolidated:5", title: "5 consolidated topics", description: "Verified durable understanding in 5 topics.", category: "subject_knowledge", isActivityOnly: false, metric: "consolidated_competencies", unit: "topics", target: 5 },
		{ id: "consolidated:15", title: "15 consolidated topics", description: "Verified durable understanding in 15 topics.", category: "subject_knowledge", isActivityOnly: false, metric: "consolidated_competencies", unit: "topics", target: 15 },
		{ id: "consolidated:30", title: "30 consolidated topics", description: "Verified durable understanding in 30 topics.", category: "subject_knowledge", isActivityOnly: false, metric: "consolidated_competencies", unit: "topics", target: 30 },

		// Improvement (E04 confirmed overcome errors)
		{ id: "overcome_errors:1", title: "First error overcome", description: "Confirmed independent mastery over a past mistake.", category: "improvement", isActivityOnly: false, metric: "overcome_errors", unit: "errors", target: 1 },
		{ id: "overcome_errors:5", title: "5 errors overcome", description: "Turned 5 recurring difficulties into confirmed strengths.", category: "improvement", isActivityOnly: false, metric: "overcome_errors", unit: "errors", target: 5 },
		{ id: "overcome_errors:15", title: "15 errors overcome", description: "Systematically resolved 15 past errors.", category: "improvement", isActivityOnly: false, metric: "overcome_errors", unit: "errors", target: 15 },

		// Independence
		{ id: "independent_proofs:5", title: "5 independent solutions", description: "Solved 5 problems independently without hints.", category: "independence", isActivityOnly: false, metric: "independent_proofs", unit: "proofs", target: 5 },
		{ id: "independent_proofs:25", title: "25 independent solutions", description: "Solved 25 problems independently without hints.", category: "independence", isActivityOnly: false, metric: "independent_proofs", unit: "proofs", target: 25 },
		{ id: "independent_proofs:100", title: "100 independent solutions", description: "Solved 100 problems independently without hints.", category: "independence", isActivityOnly: false, metric: "independent_proofs", unit: "proofs", target: 100 },

		// Exam preparation
		{ id: "practice_exams:1", title: "First practice exam", description: "Completed a full practice exam.", category: "exam_prep", isActivityOnly: false, metric: "practice_exams", unit: "exams", target: 1 },
		{ id: "practice_exams:5", title: "5 practice exams", description: "Built exam familiarity across 5 practice exams.", category: "exam_prep", isActivityOnly: false, metric: "practice_exams", unit: "exams", target: 5 },
		{ id: "completed_goals:1", title: "First learning goal completed", description: "Completed all requirements of a learning goal.", category: "exam_prep", isActivityOnly: false, metric: "completed_goals", unit: "goals", target: 1 },
	];

	// Per-subject time milestones (10h and 50h) for active subjects (activity-only, never alters mastery)
	const seenSlugs = new Set<string>();
	const sortedSubjects = Object.entries(metrics.subjectMinutes)
		.filter(([name, mins]) => name.trim() && name !== "Unassigned" && name !== "Combined time" && mins > 0)
		.sort((a, b) => b[1] - a[1])
		.slice(0, 6);

	for (const [subject] of sortedSubjects) {
		const slug = slugifySubject(subject);
		if (!slug || seenSlugs.has(slug)) continue;
		seenSlugs.add(slug);
		for (const hours of [10, 50]) {
			list.push({
				id: `subject_hours:${slug}:${hours}`,
				title: `${hours} hours of ${subject}`,
				description: `Invested ${hours} hours studying ${subject}.`,
				category: "subject_knowledge",
				isActivityOnly: true,
				metric: "subject_hours",
				unit: "hours",
				target: hours,
				subject,
			});
		}
	}

	return list;
}

function subjectMinutesLookup(subjectMinutes: Record<string, number>, subject?: string): number {
	if (!subject) return 0;
	const target = subject.trim().toLowerCase();
	let total = 0;
	for (const [key, mins] of Object.entries(subjectMinutes)) {
		if (key.trim().toLowerCase() === target) total += mins;
	}
	return total;
}

function currentValueForMetric(
	metric: AchievementMilestoneView["metric"],
	metrics: AchievementMetrics,
	subject?: string,
): number {
	switch (metric) {
		case "streak_days":
			return metrics.bestStreak;
		case "active_days":
			return metrics.totalActiveDays;
		case "total_hours":
			return Math.floor(metrics.totalMinutes / 60);
		case "subject_hours":
			return Math.floor(subjectMinutesLookup(metrics.subjectMinutes, subject) / 60);
		case "consolidated_competencies":
			return metrics.consolidatedCompetencies;
		case "overcome_errors":
			return metrics.overcomeErrors;
		case "independent_proofs":
			return metrics.independentProofs;
		case "practice_exams":
			return metrics.completedPracticeExams;
		case "completed_goals":
			return metrics.completedGoals;
	}
}

function unitForCustomMetric(metric: CustomMilestoneMetric): AchievementMilestoneView["unit"] {
	switch (metric) {
		case "active_days":
		case "streak_days":
			return "days";
		case "total_hours":
		case "subject_hours":
			return "hours";
		case "independent_proofs":
			return "proofs";
		case "overcome_errors":
			return "errors";
		case "practice_exams":
			return "exams";
	}
}

function isActivityOnlyMetric(metric: CustomMilestoneMetric): boolean {
	return metric === "active_days" || metric === "streak_days" || metric === "total_hours" || metric === "subject_hours";
}

function celebrationMessage(milestone: AchievementMilestoneView): string {
	switch (milestone.metric) {
		case "streak_days":
			return `Steady work — you reached ${milestone.target} active study days in a row.`;
		case "active_days":
			return `Well done — you have shown up to study on ${milestone.target} active days.`;
		case "total_hours":
			return `Strong endurance — you have invested ${milestone.target} hours in learning.`;
		case "subject_hours":
			return `Great dedication — ${milestone.target} hours invested in ${milestone.subject ?? "your subject"}.`;
		case "consolidated_competencies":
			return `Solid mastery — ${milestone.target} topics are now independently consolidated.`;
		case "overcome_errors":
			return `Real progress — you confirmed independent mastery over ${milestone.target} past ${milestone.target === 1 ? "error" : "errors"}.`;
		case "independent_proofs":
			return `Growing independence — ${milestone.target} problems solved without hints.`;
		case "practice_exams":
			return `Exam readiness — ${milestone.target} practice ${milestone.target === 1 ? "exam" : "exams"} completed.`;
		case "completed_goals":
			return `Goal achieved — you fulfilled all milestones for a learning goal.`;
	}
}

export function computeAchievementsOverview(options: {
	state: StudyStreakState;
	metrics: AchievementMetrics;
}): {
	milestones: AchievementMilestoneView[];
	newlyAchievedIds: string[];
	droppedPendingIds: string[];
	pendingCelebrations: MilestoneCelebration[];
} {
	const { state, metrics } = options;
	const builtinDefs = buildBuiltinMilestones(metrics);
	const milestones: AchievementMilestoneView[] = [];

	for (const def of builtinDefs) {
		const current = currentValueForMetric(def.metric, metrics, def.subject);
		const remaining = Math.max(0, def.target - current);
		const achieved = current >= def.target;
		const celebrated = hasOwn(state.celebratedMilestones, def.id) ? state.celebratedMilestones[def.id] : undefined;
		milestones.push({
			id: def.id,
			title: def.title,
			description: def.description,
			category: def.category,
			isCustom: false,
			isActivityOnly: def.isActivityOnly,
			metric: def.metric,
			unit: def.unit,
			...(def.subject ? { subject: def.subject } : {}),
			current,
			target: def.target,
			remaining,
			progressPct: Math.min(100, Math.round((current / def.target) * 100)),
			achieved,
			...(celebrated?.reachedAt ? { reachedAt: celebrated.reachedAt } : {}),
		});
	}

	for (const custom of state.customMilestones) {
		const id = `custom:${custom.id}`;
		const current = currentValueForMetric(custom.metric, metrics, custom.subject);
		const remaining = Math.max(0, custom.target - current);
		const achieved = current >= custom.target;
		const celebrated = hasOwn(state.celebratedMilestones, id) ? state.celebratedMilestones[id] : undefined;
		milestones.push({
			id,
			title: custom.title,
			description: custom.subject
				? `Personal goal: ${custom.target} ${unitForCustomMetric(custom.metric)} in ${custom.subject}`
				: `Personal goal: ${custom.target} ${unitForCustomMetric(custom.metric)}`,
			category: custom.category,
			isCustom: true,
			isActivityOnly: isActivityOnlyMetric(custom.metric),
			metric: custom.metric,
			unit: unitForCustomMetric(custom.metric),
			...(custom.subject ? { subject: custom.subject } : {}),
			current,
			target: custom.target,
			remaining,
			progressPct: Math.min(100, Math.round((current / custom.target) * 100)),
			achieved,
			...(celebrated?.reachedAt ? { reachedAt: celebrated.reachedAt } : {}),
		});
	}

	const achievedIds = new Set<string>();
	const newlyAchievedIds: string[] = [];
	const droppedPendingIds: string[] = [];
	const pendingCelebrations: MilestoneCelebration[] = [];
	for (const m of milestones) {
		if (!m.achieved) continue;
		achievedIds.add(m.id);
		const existing = hasOwn(state.celebratedMilestones, m.id) ? state.celebratedMilestones[m.id] : undefined;
		if (!existing) {
			newlyAchievedIds.push(m.id);
		} else if (state.rules.celebrationsEnabled && !existing.dismissedAt) {
			pendingCelebrations.push({
				milestoneId: m.id,
				title: m.title,
				category: m.category,
				message: celebrationMessage(m),
				reachedAt: existing.reachedAt,
			});
		}
	}
	// Close any un-dismissed celebrated milestone that is no longer achieved (including dynamic subject_hours
	// definitions that vanish when subject minutes drop back to 0) so re-crossing never triggers a duplicate.
	for (const [id, rec] of Object.entries(state.celebratedMilestones)) {
		if (!rec.dismissedAt && !achievedIds.has(id)) {
			droppedPendingIds.push(id);
		}
	}

	return { milestones, newlyAchievedIds, droppedPendingIds, pendingCelebrations };
}

export function earliestDateKey(dates: ReadonlyArray<string | undefined>, fallback: string): string {
	let earliest = fallback;
	for (const d of dates) {
		if (d && isValidDailyGoalDateKey(d) && d < earliest) {
			earliest = d;
		}
	}
	return earliest;
}

export function expandDateRangeChunks(from: string, to: string, maxChunkDays = 365): Array<{ from: string; to: string }> {
	if (!isValidDailyGoalDateKey(from) || !isValidDailyGoalDateKey(to) || from > to) return [];
	const chunks: Array<{ from: string; to: string }> = [];
	let cursor = from;
	while (cursor <= to) {
		const candidateEnd = addDailyGoalDays(cursor, maxChunkDays - 1);
		const end = candidateEnd < to ? candidateEnd : to;
		chunks.push({ from: cursor, to: end });
		if (end >= to) break;
		cursor = addDailyGoalDays(end, 1);
	}
	return chunks;
}
