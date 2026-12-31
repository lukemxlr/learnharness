import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	addDailyGoalDays,
	buildDailyGoalEntryViews,
	createEmptyDailyGoalState,
	mergeDailyGoalStates,
	parseDailyGoalState,
	projectDailyLearningTime,
	projectDailyLearningTimeSeries,
} from "../src/core/daily-goal.ts";
import type {
	DailyActivityEstimate,
	DailyGoalEntry,
	DailyGoalState,
	DailyGoalTimer,
} from "../src/core/contracts/daily-goal.ts";

const T0 = "2026-12-30T09:00:00.000Z";

function at(year: number, month: number, day: number, hour: number, minute: number): number {
	return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function isoAt(year: number, month: number, day: number, hour: number, minute: number): string {
	return new Date(at(year, month, day, hour, minute)).toISOString();
}

function external(id: string, minutes: number, date: string, startTime?: string, goalId?: string): DailyGoalEntry {
	return {
		id,
		kind: "external",
		date,
		minutes,
		...(startTime ? { startTime } : {}),
		...(goalId ? { goalId } : {}),
		createdAt: T0,
		updatedAt: T0,
	};
}

function correction(id: string, minutes: number, date: string, goalId?: string): DailyGoalEntry {
	return {
		id,
		kind: "correction",
		date,
		minutes,
		...(goalId ? { goalId } : {}),
		createdAt: T0,
		updatedAt: T0,
	};
}

function timerEntry(id: string, segments: Array<{ startAt: string; endAt: string }>, goalId?: string): DailyGoalEntry {
	return {
		id,
		kind: "timer",
		segments,
		...(goalId ? { goalId } : {}),
		createdAt: segments[0]!.startAt,
		updatedAt: segments.at(-1)!.endAt,
	};
}

function stateWith(over: Partial<DailyGoalState> = {}): DailyGoalState {
	return { ...createEmptyDailyGoalState(T0), ...over };
}

function noActivity(): DailyActivityEstimate {
	return { intervals: [], untimed: [] };
}

describe("D10 core daily learning time", () => {
	it("counts two overlapping half hours once: 30 + 30 - 10 = 50", () => {
		const state = stateWith({
			dailyGoalMinutes: 50,
			entries: [
				external("a", 30, "2026-12-30", "10:00"),
				external("b", 30, "2026-12-30", "10:20"),
			],
		});
		const day = projectDailyLearningTime({
			date: "2026-12-30",
			state,
			nowMs: at(2026, 12, 30, 12, 0),
			activity: noActivity(),
		});
		assert.equal(day.totalMinutes, 50);
		assert.equal(day.timedMinutes, 50);
		assert.equal(day.untimedMinutes, 0);
		assert.equal(day.overlapMinutes, 10);
		assert.equal(day.goalMinutes, 50);
		assert.equal(day.remainingMinutes, 0);
		assert.equal(day.goalReached, true);
		assert.equal(day.basis.externalMinutes, 60);
		assert.equal(day.basis.overlapMinutes, 10);
	});

	it("deduplicates a paused timer against automatic activity while counting only active segments", () => {
		const paused: DailyGoalTimer = {
			status: "paused",
			segments: [
				{ startAt: isoAt(2026, 12, 30, 10, 0), endAt: isoAt(2026, 12, 30, 10, 20) },
				{ startAt: isoAt(2026, 12, 30, 10, 25), endAt: isoAt(2026, 12, 30, 10, 40) },
			],
		};
		const state = stateWith({ timer: paused });
		const activity: DailyActivityEstimate = {
			intervals: [
				{ startMs: at(2026, 12, 30, 10, 10), endMs: at(2026, 12, 30, 10, 30) },
			],
			untimed: [],
		};
		const day = projectDailyLearningTime({
			date: "2026-12-30",
			state,
			nowMs: at(2026, 12, 30, 11, 0),
			activity,
		});
		// Timer 35 min (10:00-10:20 + 10:25-10:40), activity 20 min (10:10-10:30), union 10:00-10:40 = 40.
		assert.equal(day.totalMinutes, 40);
		assert.equal(day.basis.timerMinutes, 35);
		assert.equal(day.basis.estimatedMinutes, 20);
		assert.equal(day.overlapMinutes, 15);
	});

	it("counts untimed time fully, applies a correction once, and keeps date rollover isolated", () => {
		const state = stateWith({
			entries: [
				external("untimed", 30, "2026-12-30"),
				correction("fix", -15, "2026-12-30"),
			],
		});
		const activity: DailyActivityEstimate = {
			intervals: [],
			untimed: [{ date: "2026-12-30", minutes: 10 }],
		};
		const series = projectDailyLearningTimeSeries({
			from: "2026-12-30",
			to: "2026-12-31",
			state,
			nowMs: at(2026, 12, 31, 12, 0),
			activity,
		});
		assert.deepEqual(series.map((day) => day.totalMinutes), [25, 0]);
		assert.equal(series[0]!.untimedMinutes, 40);
		assert.equal(series[0]!.correctionMinutes, -15);
		const sameDayAgain = projectDailyLearningTime({
			date: "2026-12-30",
			state,
			nowMs: at(2026, 12, 31, 12, 0),
			activity,
		});
		assert.equal(sameDayAgain.totalMinutes, series[0]!.totalMinutes, "plan and series use the same day projection");
	});

	it("splits a timer session across local midnight and applies the correction only to its day", () => {
		const state = stateWith({
			entries: [
				timerEntry("night", [
					{ startAt: isoAt(2026, 12, 30, 23, 40), endAt: isoAt(2026, 12, 31, 0, 10) },
				]),
				correction("night-fix", -5, "2026-12-30"),
			],
		});
		const series = projectDailyLearningTimeSeries({
			from: "2026-12-30",
			to: "2026-12-31",
			state,
			nowMs: at(2026, 12, 31, 12, 0),
			activity: noActivity(),
		});
		assert.deepEqual(series.map((day) => day.totalMinutes), [15, 10]);
		assert.equal(dayMinutes(state, "2026-12-30", at(2026, 12, 31, 12, 0)), 15);
	});

	it("uses optional goal attribution without double counting the day total", () => {
		const state = stateWith({
			entries: [
				external("goal-a", 20, "2026-12-30", "10:00", "goal-a"),
				external("global", 30, "2026-12-30", "10:10"),
				correction("goal-fix", -5, "2026-12-30", "goal-a"),
				correction("global-fix", -10, "2026-12-30"),
			],
		});
		const nowMs = at(2026, 12, 30, 12, 0);
		const all = projectDailyLearningTime({ date: "2026-12-30", state, nowMs, activity: noActivity() });
		const goalA = projectDailyLearningTime({ date: "2026-12-30", state, nowMs, activity: noActivity(), goalId: "goal-a" });
		const goalB = projectDailyLearningTime({ date: "2026-12-30", state, nowMs, activity: noActivity(), goalId: "goal-b" });
		assert.equal(all.totalMinutes, 25); // union(20+30 overlap 10)=40, corrections -15
		assert.equal(all.overlapMinutes, 10);
		assert.equal(goalA.totalMinutes, 15); // 20 - 5
		assert.equal(goalB.totalMinutes, 0);
		const views = buildDailyGoalEntryViews({ date: "2026-12-30", state, nowMs, goalId: "goal-a" });
		assert.deepEqual(views.map((entry) => entry.id).sort(), ["goal-a", "goal-fix"]);
	});

	it("does not apply the global daily target to a goal-filtered projection", () => {
		const nowMs = at(2026, 12, 30, 12, 0);
		const state = stateWith({
			dailyGoalMinutes: 30,
			entries: [
				external("goal-a", 10, "2026-12-30", "09:00", "goal-a"),
				external("global", 25, "2026-12-30", "10:00"),
			],
		});
		const global = projectDailyLearningTime({ date: "2026-12-30", state, nowMs, activity: noActivity() });
		assert.equal(global.totalMinutes, 35);
		assert.equal(global.goalMinutes, 30);
		assert.equal(global.remainingMinutes, 0);
		assert.equal(global.goalReached, true);

		const filtered = projectDailyLearningTime({ date: "2026-12-30", state, nowMs, activity: noActivity(), goalId: "goal-a" });
		assert.equal(filtered.totalMinutes, 10);
		assert.equal(filtered.goalMinutes, null);
		assert.equal(filtered.remainingMinutes, null);
		assert.equal(filtered.progress, null);
		assert.equal(filtered.goalReached, false);
		const series = projectDailyLearningTimeSeries({
			from: "2026-12-30",
			to: "2026-12-30",
			state,
			nowMs,
			activity: noActivity(),
			goalId: "goal-a",
		});
		assert.equal(series[0]!.goalMinutes, null);
		assert.equal(series[0]!.remainingMinutes, null);
		assert.equal(series[0]!.progress, null);
		assert.equal(series[0]!.goalReached, false);
	});

	it("excludes a running or paused timer from another goal's filtered time", () => {
		const nowMs = at(2026, 12, 30, 10, 30);
		for (const status of ["running", "paused"] as const) {
			const segments = status === "running"
				? [{ startAt: isoAt(2026, 12, 30, 10, 0) }]
				: [{ startAt: isoAt(2026, 12, 30, 10, 0), endAt: isoAt(2026, 12, 30, 10, 30) }];
			const state = stateWith({
				timer: { status, goalId: "goal-a", segments },
				entries: [external("goal-a-extra", 15, "2026-12-30", undefined, "goal-a")],
			});
			const goalA = projectDailyLearningTime({ date: "2026-12-30", state, nowMs, activity: noActivity(), goalId: "goal-a" });
			const goalB = projectDailyLearningTime({ date: "2026-12-30", state, nowMs, activity: noActivity(), goalId: "goal-b" });
			const all = projectDailyLearningTime({ date: "2026-12-30", state, nowMs, activity: noActivity() });
			assert.equal(goalA.totalMinutes, 45, `${status} timer belongs to goal A`);
			assert.equal(goalA.basis.timerMinutes, 30);
			assert.equal(goalB.totalMinutes, 0, `${status} timer must not leak into goal B`);
			assert.equal(goalB.basis.timerMinutes, 0);
			assert.equal(all.totalMinutes, 45, "unfiltered day still includes the active timer");
		}
		const noGoal = stateWith({
			timer: { status: "running", segments: [{ startAt: isoAt(2026, 12, 30, 10, 0) }] },
			entries: [external("goal-a-extra", 15, "2026-12-30", undefined, "goal-a")],
		});
		assert.equal(
			projectDailyLearningTime({ date: "2026-12-30", state: noGoal, nowMs, activity: noActivity(), goalId: "goal-b" }).totalMinutes,
			0,
			"a timer without a goal is not attributed to a filtered goal",
		);
		assert.equal(
			projectDailyLearningTime({ date: "2026-12-30", state: noGoal, nowMs, activity: noActivity(), goalId: "goal-a" }).totalMinutes,
			15,
			"a timer without a goal is not attributed to goal A either",
		);
	});

	it("counts a running timer up to now and reports paused active time independently of now", () => {
		const running = stateWith({
			timer: {
				status: "running",
				segments: [
					{ startAt: isoAt(2026, 12, 30, 10, 0), endAt: isoAt(2026, 12, 30, 10, 10) },
					{ startAt: isoAt(2026, 12, 30, 10, 20) },
				],
			},
		});
		const day = projectDailyLearningTime({
			date: "2026-12-30",
			state: running,
			nowMs: at(2026, 12, 30, 10, 45),
			activity: noActivity(),
		});
		assert.equal(day.totalMinutes, 35);
		const paused = stateWith({
			timer: {
				status: "paused",
				segments: [
					{ startAt: isoAt(2026, 12, 30, 10, 0), endAt: isoAt(2026, 12, 30, 10, 10) },
					{ startAt: isoAt(2026, 12, 30, 10, 20), endAt: isoAt(2026, 12, 30, 10, 35) },
				],
			},
		});
		assert.equal(
			projectDailyLearningTime({
				date: "2026-12-30",
				state: paused,
				nowMs: at(2026, 12, 30, 23, 0),
				activity: noActivity(),
			}).totalMinutes,
			25,
		);
	});

	it("validates persisted state and merges backup entries by id without dropping either side", () => {
		const local = stateWith({
			updatedAt: isoAt(2026, 12, 30, 11, 0),
			dailyGoalMinutes: 45,
			entries: [
				{ ...external("a", 10, "2026-12-30"), updatedAt: isoAt(2026, 12, 30, 10, 0) },
				external("local-only", 15, "2026-12-30"),
			],
		});
		const incoming = stateWith({
			updatedAt: isoAt(2026, 12, 30, 12, 0),
			dailyGoalMinutes: 60,
			timer: { status: "paused", segments: [{ startAt: isoAt(2026, 12, 30, 12, 0), endAt: isoAt(2026, 12, 30, 12, 5) }] },
			entries: [
				{ ...external("a", 25, "2026-12-30"), updatedAt: isoAt(2026, 12, 30, 12, 0) },
				external("backup-only", 5, "2026-12-30"),
			],
		});
		const merged = mergeDailyGoalStates(local, incoming);
		assert.equal(merged.dailyGoalMinutes, 60);
		assert.equal(merged.timer.status, "paused");
		assert.deepEqual(merged.entries.map((entry) => entry.id).sort(), ["a", "backup-only", "local-only"]);
		const mergedA = merged.entries.find((entry) => entry.id === "a");
		assert.equal(mergedA?.kind, "external");
		if (mergedA?.kind === "external") assert.equal(mergedA.minutes, 25);
		assert.equal(merged.updatedAt, incoming.updatedAt);
		assert.equal(parseDailyGoalState(JSON.parse(JSON.stringify(merged)))?.entries.length, 3);
		assert.equal(parseDailyGoalState({ ...merged, version: 2 }), null);
		assert.equal(parseDailyGoalState({ ...merged, timer: { status: "running", segments: [{ startAt: "bad" }] } }), null);
		assert.equal(parseDailyGoalState({ ...merged, entries: [{ ...external("bad", 0, "2026-12-30") }] }), null);
		assert.equal(addDailyGoalDays("2026-12-31", 1), "2027-01-01");
	});
});

function dayMinutes(state: DailyGoalState, date: string, nowMs: number): number {
	return projectDailyLearningTime({ date, state, nowMs, activity: noActivity() }).totalMinutes;
}
