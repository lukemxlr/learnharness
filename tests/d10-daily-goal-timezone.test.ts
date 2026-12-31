import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";

const coreUrl = pathToFileURL(path.resolve("src/core/daily-goal.ts")).href;

function runInTimezone<T>(timezone: string, body: string): T {
	const script = `
process.env.TZ = ${JSON.stringify(timezone)};
const core = await import(${JSON.stringify(coreUrl)});
${body}
`;
	const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
		cwd: path.resolve("."),
		encoding: "utf8",
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)!) as T;
}

describe("D10 daily goal timezone and DST boundaries", () => {
	it("uses local midnight boundaries across 23- and 25-hour DST days", () => {
		const result = runInTimezone<{
			timezone: string;
			springHours: number;
			fallHours: number;
			springTwoThirty: string;
			springThreeThirty: string;
			fallTwoThirty: string;
			springTimerMinutes: number;
			fallTimerMinutes: number;
		}>("Europe/Berlin", `
const timerMinutes = (dateKey, start, end) => {
	const state = core.createEmptyDailyGoalState("2026-01-01T00:00:00.000Z");
	state.entries = [{
		id: "dst-timer",
		kind: "timer",
		segments: [{ startAt: start.toISOString(), endAt: end.toISOString() }],
		createdAt: start.toISOString(),
		updatedAt: end.toISOString(),
	}];
	return core.projectDailyLearningTime({
		date: dateKey,
		state,
		nowMs: new Date(2027, 0, 1, 12, 0).getTime(),
		activity: { intervals: [], untimed: [] },
	}).totalMinutes;
};
const springBounds = core.dailyGoalDayBoundsMs("2026-03-29");
const fallBounds = core.dailyGoalDayBoundsMs("2026-10-25");
console.log(JSON.stringify({
	timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
	springHours: (springBounds.endMs - springBounds.startMs) / 3_600_000,
	fallHours: (fallBounds.endMs - fallBounds.startMs) / 3_600_000,
	springTwoThirty: new Date(core.parseDailyGoalTimeMs("2026-03-29", "02:30")).toISOString(),
	springThreeThirty: new Date(core.parseDailyGoalTimeMs("2026-03-29", "03:30")).toISOString(),
	fallTwoThirty: new Date(core.parseDailyGoalTimeMs("2026-10-25", "02:30")).toISOString(),
	springTimerMinutes: timerMinutes("2026-03-29", new Date(2026, 2, 29, 1, 30), new Date(2026, 2, 29, 3, 30)),
	fallTimerMinutes: timerMinutes("2026-10-25", new Date(2026, 9, 25, 2, 30), new Date(2026, 9, 25, 3, 30)),
}));
`);
		assert.equal(result.timezone, "Europe/Berlin");
		assert.equal(result.springHours, 23);
		assert.equal(result.fallHours, 25);
		assert.equal(result.springTwoThirty, "2026-03-29T01:30:00.000Z", "nonexistent 02:30 normalizes forward to 03:30 CEST");
		assert.equal(result.springTwoThirty, result.springThreeThirty);
		assert.equal(result.fallTwoThirty, "2026-10-25T00:30:00.000Z", "ambiguous 02:30 deterministically takes the first occurrence (CEST)");
		assert.equal(result.springTimerMinutes, 60, "01:30-03:30 across spring-forward is one real hour");
		assert.equal(result.fallTimerMinutes, 120, "02:30-03:30 across fall-back is two real hours");
	});

	it("attributes the same timer instant to the process-local calendar day", () => {
		const script = `
const segment = { startAt: "2026-12-31T04:30:00.000Z", endAt: "2026-12-31T05:30:00.000Z" };
const state = core.createEmptyDailyGoalState("2026-01-01T00:00:00.000Z");
state.entries = [{ id: "tz-timer", kind: "timer", segments: [segment], createdAt: segment.startAt, updatedAt: segment.endAt }];
const total = (date) => core.projectDailyLearningTime({
	date,
	state,
	nowMs: Date.parse("2027-01-01T12:00:00.000Z"),
	activity: { intervals: [], untimed: [] },
}).totalMinutes;
const instant = new Date(segment.startAt);
const localToday = [instant.getFullYear(), String(instant.getMonth() + 1).padStart(2, "0"), String(instant.getDate()).padStart(2, "0")].join("-");
console.log(JSON.stringify({
	timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
	localToday,
	dec30: total("2026-12-30"),
	dec31: total("2026-12-31"),
}));
`;
		const berlin = runInTimezone<{ timezone: string; localToday: string; dec30: number; dec31: number }>("Europe/Berlin", script);
		const newYork = runInTimezone<{ timezone: string; localToday: string; dec30: number; dec31: number }>("America/New_York", script);
		assert.equal(berlin.timezone, "Europe/Berlin");
		assert.equal(newYork.timezone, "America/New_York");
		assert.equal(berlin.localToday, "2026-12-31");
		assert.equal(berlin.dec30, 0);
		assert.equal(berlin.dec31, 60, "05:30-06:30 Berlin belongs to Dec 31");
		assert.equal(newYork.localToday, "2026-12-30");
		assert.equal(newYork.dec30, 30, "23:30-00:30 New York splits 30/30 across local midnight");
		assert.equal(newYork.dec31, 30);
	});
});
