/**
 * M2 Activity Index & Insights + M4 Dashboard & Recommendations Contracts (Zone-3 pure, browser-safe).
 */

import type { ChatListItem } from "./chat.ts";
import type { GoalWithReadiness } from "./goals.ts";
import type { SessionLearningContext } from "./learner.ts";

export interface ActivityDayBucket {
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

export type ExamActivityWatermark = {
	date: string;
	minutes: number;
	subject: string;
} & ({ activityAt: string } | { updatedAt: string }); // Legacy cache entries used the last edit.

export interface ActivityIndex {
	version: 1;
	/** Derived totals only. Absent on profiles using the original calculations. */
	calculationVersion?: number;
	rebuiltAt: string;
	updatedAt: string;
	sessionWatermarks: Record<string, ActivitySessionWatermark>;
	examSimWatermarks: Record<string, ExamActivityWatermark>;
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

export type TimeBudgetMinutes = 10 | 25 | 45;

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
	/** Calendar day used to rank exam recommendations, absent on older servers. */
	examDay?: string;
	isColdStart: boolean;
	exams: GoalWithReadiness[];
	learningGoals: GoalWithReadiness[];
	heatmap12Weeks: ActivityDayBucket[];
	flashcards: FlashcardsDueSummary;
	recentSessions: ChatListItem[];
	recommendationsByBudget: Record<"10" | "25" | "45", RecommendedAction[]>;
	memorySummary: {
		totalCompetencies: number;
		consolidated: number;
		provisional: number;
		withHints?: number;
		needsPractice?: number;
		activeWatchpoints: number;
		dueBlindRetests: number;
		dueRefreshChecks: number;
	};
}
