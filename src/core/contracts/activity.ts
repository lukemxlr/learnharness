/**
 * M2 Activity Index & Insights + M4 Dashboard & Recommendations Contracts (Zone-3 pure, browser-safe).
 */

import type { ChatListItem } from "./chat.ts";
import type { GoalWithReadiness } from "./goals.ts";
import type { SessionLearningContext } from "./learner.ts";

export const activityKinds = ["lesson", "practice", "exam", "cards", "external", "timer", "correction"] as const;
export type ActivityKind = typeof activityKinds[number];

export interface ActivityDayBucket {
	time?: import("./daily-goal.ts").DailyLearningTimeDay;
	durations?: Record<string, number>;
	/** YYYY-MM-DD */
	date: string;
	focusedMinutes: number;
	turns: number;
	practiceSolved: number;
	practiceAttempts: number;
	flashcardReviews: number;
	examSimMinutes: number;
	bySubjectMinutes: Record<string, number>;
	sessionIds: string[];
	examSimIds?: string[];
}

export interface ActivityMasteryPoint {
	date: string;
	provisionalCount: number;
	consolidatedCount: number;
	activeWatchpoints: number;
}

export interface ActivitySessionWatermark {
	updatedAt: string;
	messageCount: number;
	subject: string;
	/** Per-day contribution cached so incremental updates can replace cleanly without full scan. */
	dayContributions: Record<string, {
		focusedMinutes: number;
		turns: number;
		practiceSolved: number;
		practiceAttempts: number;
		hours: Record<string, number>;
	}>;
}

export interface ActivityIndex {
	version: 1;
	rebuiltAt: string;
	updatedAt: string;
	sessionWatermarks: Record<string, ActivitySessionWatermark>;
	examSimWatermarks: Record<string, { updatedAt: string; date: string; minutes: number; subject: string }>;
	flashcardsWatermark?: {
		revision: number;
		reviewCount: number;
		byDay: Record<string, number>;
		/** Absent in older indexes. Only explicit sources supply a subject. */
		groups?: Record<string, { subject: string; hour: number; count: number }[]>;
	};
	days: Record<string, ActivityDayBucket>;
	/** Mon=0 .. Sun=6 total focused minutes. */
	weekdayMinutes: [number, number, number, number, number, number, number];
	/** 0..23 total focused minutes. */
	hourMinutes: number[];
}

export interface WeeklyEffortBucket {
	weekStart: string;
	totalMinutes: number;
	bySubject: Record<string, number>;
}

export interface ActivityInsightsPayload {
	goals?: { id: string; title: string }[];
	rangeDays: number;
	subjectFilter: string | null;
	subjects: string[];
	/** Ordered oldest → newest, ready for 7-row calendar heatmap grid. */
	heatmapDays: ActivityDayBucket[];
	/** Track A: Effort / Focus Time by week and subject. */
	weeklyEffort: WeeklyEffortBucket[];
	/** Track B: Cumulative Verified Mastery Progress over time. */
	masterySeries: ActivityMasteryPoint[];
	weekdayMinutes: number[];
	hourMinutes: number[];
	summary: {
		totalMinutes: number;
		activeDays: number;
		sessionsTouched: number;
		practiceSolved: number;
		flashcardReviews: number;
		consolidatedNow: number;
		provisionalNow: number;
	};
	indexUpdatedAt: string;
	/** Optional display title lookup maps so Activity day cards link every concrete session & practice exam by name. */
	sessionTitles?: Record<string, string>;
	examSimTitles?: Record<string, string>;
}

/** Quick choices shown directly on Today. */
export const DIRECT_TIME_BUDGETS = [10, 25, 45] as const;
/** Additional fixed choices offered under "More". */
export const MORE_TIME_BUDGETS = [60, 90] as const;
/** Preselected for every unit. The choice itself stays local to the current unit. */
export const DEFAULT_TIME_BUDGET_MINUTES = 25;
export const MIN_TIME_BUDGET_MINUTES = 1;
export const MAX_TIME_BUDGET_MINUTES = 1440;

export type DirectTimeBudgetMinutes = (typeof DIRECT_TIME_BUDGETS)[number];
export type MoreTimeBudgetMinutes = (typeof MORE_TIME_BUDGETS)[number];
export type PresetTimeBudgetMinutes = DirectTimeBudgetMinutes | MoreTimeBudgetMinutes;
/** Minutes selected for the current unit, including a free custom duration (1–1440). */
export type TimeBudgetMinutes = PresetTimeBudgetMinutes | (number & {});
/** Actual time selection for the current unit. "unlimited" means no time limit. */
export type TimeBudget = TimeBudgetMinutes | "unlimited";
/** Fixed budgets carried by every dashboard or recommendation snapshot. */
export const SNAPSHOT_TIME_BUDGETS = [...DIRECT_TIME_BUDGETS, ...MORE_TIME_BUDGETS, "unlimited"] as const;
export type PresetTimeBudgetKey = `${PresetTimeBudgetMinutes}` | "unlimited";
export type TimeBudgetKey = `${number}` | "unlimited";
export type RecommendationsByBudget =
	& Record<PresetTimeBudgetKey, RecommendedAction[]>
	& Partial<Record<TimeBudgetKey, RecommendedAction[]>>;

export function timeBudgetKey(budget: TimeBudget): TimeBudgetKey {
	return budget === "unlimited" ? "unlimited" : `${budget}` as TimeBudgetKey;
}

/** Parses a query or form value into the actual unit budget; invalid values stay unset. */
export function parseTimeBudget(raw: string | null | undefined): TimeBudget | undefined {
	const value = raw?.trim();
	if (!value) return undefined;
	if (value === "unlimited") return "unlimited";
	if (!/^\d+$/.test(value)) return undefined;
	const minutes = Number(value);
	if (!Number.isSafeInteger(minutes) || minutes < MIN_TIME_BUDGET_MINUTES || minutes > MAX_TIME_BUDGET_MINUTES) return undefined;
	return minutes;
}

export type RecommendedActionKind =
	| "blind_retest"
	| "contrast_drill"
	| "refresh_check"
	| "flashcards"
	| "roadmap_node"
	| "mock_exam"
	| "start_session";

export type RecommendedActionLaunch =
	| {
			type: "create_session";
			kind: "teach" | "practice";
			title: string;
			openingPrompt: string;
			learningContext: SessionLearningContext;
	  }
	| {
			type: "navigate";
			href: string;
	  };

export interface RecommendedAction {
	id: string;
	kind: RecommendedActionKind;
	title: string;
	reason: string;
	estimatedMinutes: number;
	subject?: string;
	goalId?: string;
	roadmapNodeId?: string;
	competencyIds?: string[];
	priorityScore: number;
	/** True when an active teaching lesson already exists for this goal topic and will resume automatically (E2-A). */
	resumable?: boolean;
	launch: RecommendedActionLaunch;
}

export interface FlashcardsDueSummary {
	dueIds?: string[];
	solutionsByCard?: Record<string,string[]>;
	available: boolean;
	enabled: boolean;
	totalCards: number;
	dueNow: number;
	overdueCount: number;
	solutionCompetencyIds?: string[];
	decks: Array<{ id: string; name: string; due: number; total: number }>;
	error?: string;
}

export interface DashboardSnapshot {
	reviewPool?: import("../learner/mixed-review.ts").ReviewPool;
	studyModes?: import("../learner/study-modes.ts").StudyModesOverview;
	studyStreak?: import("../learner/study-streak.ts").StudyStreakOverview;
	unreadPeriodReview?: import("../learner/journal-reviews.ts").PeriodReviewRecord | null;
	isColdStart: boolean;
	exams: GoalWithReadiness[];
	learningGoals: GoalWithReadiness[];
	heatmap12Weeks: ActivityDayBucket[];
	flashcards: FlashcardsDueSummary;
	recentSessions: ChatListItem[];
	/** Recent independent proofs for active skills. Older snapshots omit these. */
	achievements?: Array<{ id: string; title: string; subject: string; at: string; proofCount: number }>;
	recommendationsByBudget: RecommendationsByBudget;
	memorySummary: {
		totalCompetencies: number;
		consolidated: number;
		provisional: number;
		recallOnly?: number;
		withHints?: number;
		needsPractice?: number;
		activeWatchpoints: number;
		dueBlindRetests: number;
		dueRefreshChecks: number;
	};
}
