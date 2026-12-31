/**
 * D10 — voluntary daily learning goal, activity estimate, pausable timer,
 * external entries and per-day corrections (pure, browser-safe contracts).
 */

export const DAILY_GOAL_VERSION = 1 as const;
export const DAILY_GOAL_KV_KEY = "daily_goal";

export interface DailyGoalTimerSegment {
	/** ISO timestamp; the final running segment has no endAt yet. */
	startAt: string;
	endAt?: string;
}

export type DailyGoalTimerStatus = "idle" | "running" | "paused";

export interface DailyGoalTimer {
	status: DailyGoalTimerStatus;
	segments: DailyGoalTimerSegment[];
	goalId?: string;
	subject?: string;
	activity?: string;
	note?: string;
}

interface DailyGoalEntryBase {
	id: string;
	goalId?: string;
	subject?: string;
	activity?: string;
	note?: string;
	createdAt: string;
	updatedAt: string;
}

export interface DailyGoalExternalEntry extends DailyGoalEntryBase {
	kind: "external";
	/** Local calendar day YYYY-MM-DD. */
	date: string;
	/** Positive duration in whole minutes. Without startTime it counts in full on date. */
	minutes: number;
	/** Optional local start time HH:MM. With startTime the entry spans [start, start + minutes). */
	startTime?: string;
}

export interface DailyGoalCorrectionEntry extends DailyGoalEntryBase {
	kind: "correction";
	date: string;
	/** Signed whole minutes; negative values reduce the day's total. */
	minutes: number;
}

export interface DailyGoalTimerEntry extends DailyGoalEntryBase {
	kind: "timer";
	/** Closed active segments; pauses are gaps between segments and never count. */
	segments: DailyGoalTimerSegment[];
}

export type DailyGoalEntry = DailyGoalExternalEntry | DailyGoalCorrectionEntry | DailyGoalTimerEntry;

export interface DailyGoalState {
	version: typeof DAILY_GOAL_VERSION;
	updatedAt: string;
	dailyGoalMinutes: number | null;
	timer: DailyGoalTimer;
	entries: DailyGoalEntry[];
}

export interface DailyGoalActivityInterval {
	startMs: number;
	endMs: number;
	goalId?: string | null;
}

export interface DailyGoalUntimedActivity {
	/** Local calendar day YYYY-MM-DD. */
	date: string;
	minutes: number;
	goalId?: string | null;
}

/** Automatic activity estimate inputs collected from chats, exam simulations and flashcards. */
export interface DailyActivityEstimate {
	intervals: DailyGoalActivityInterval[];
	untimed: DailyGoalUntimedActivity[];
}

/** The shared daily time projection used by Today, plans and streaks. */
export interface DailyLearningTimeDay {
	date: string;
	goalId: string | null;
	totalMinutes: number;
	goalMinutes: number | null;
	remainingMinutes: number | null;
	/** totalMinutes / goalMinutes, or null when no goal is set. */
	progress: number | null;
	goalReached: boolean;
	timedMinutes: number;
	untimedMinutes: number;
	correctionMinutes: number;
	overlapMinutes: number;
	basis: {
		estimatedMinutes: number;
		timerMinutes: number;
		externalMinutes: number;
		correctionMinutes: number;
		overlapMinutes: number;
	};
}

export interface DailyGoalEntryView {
	id: string;
	kind: DailyGoalEntry["kind"];
	date: string;
	/** Original entry duration (for timer: total active minutes across all days). */
	minutes: number;
	/** Effective minutes attributed to the requested day (after clipping/deduplication by source). */
	dayMinutes: number;
	startTime?: string;
	goalId?: string;
	subject?: string;
	activity?: string;
	note?: string;
	segments?: DailyGoalTimerSegment[];
	createdAt: string;
	updatedAt: string;
}

export interface DailyGoalTimerView {
	status: DailyGoalTimerStatus;
	elapsedMs: number;
	startedAt?: string;
	goalId?: string;
	subject?: string;
	activity?: string;
	note?: string;
}

export interface DailyGoalOption {
	id: string;
	title: string;
	subject: string;
	kind: "exam" | "learning_goal";
	/** Archived goals stay listed only while existing time entries still reference them. */
	archived?: boolean;
}

export interface DailyGoalSnapshot {
	/** Time until the next midnight in the server's calendar at snapshot creation. */
	msUntilMidnight: number;
	date: string;
	today: string;
	goalId: string | null;
	dailyGoalMinutes: number | null;
	totalMinutes: number;
	remainingMinutes: number | null;
	progress: number | null;
	goalReached: boolean;
	timedMinutes: number;
	untimedMinutes: number;
	correctionMinutes: number;
	overlapMinutes: number;
	basis: DailyLearningTimeDay["basis"];
	timer: DailyGoalTimerView;
	entries: DailyGoalEntryView[];
	goals: DailyGoalOption[];
}
