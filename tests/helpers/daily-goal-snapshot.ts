import type { DailyGoalSnapshot } from "../../src/core/contracts/daily-goal.ts";

export function todayKey(): string {
	const now = new Date();
	return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function makeDailyGoalSnapshot(over: Partial<DailyGoalSnapshot> = {}): DailyGoalSnapshot {
	const base: DailyGoalSnapshot = {
		date: todayKey(),
		today: todayKey(),
		msUntilMidnight: 3600000,
		goalId: null,
		dailyGoalMinutes: 60,
		totalMinutes: 30,
		remainingMinutes: 30,
		progress: 0.5,
		goalReached: false,
		timedMinutes: 30,
		untimedMinutes: 0,
		correctionMinutes: 0,
		overlapMinutes: 0,
		basis: { estimatedMinutes: 0, timerMinutes: 0, externalMinutes: 30, correctionMinutes: 0, overlapMinutes: 0 },
		timer: { status: "idle", elapsedMs: 0 },
		entries: [],
		goals: [{ id: "goal-1", title: "Fractions", subject: "Mathematics", kind: "learning_goal" }],
	};
	return { ...base, ...over };
}
