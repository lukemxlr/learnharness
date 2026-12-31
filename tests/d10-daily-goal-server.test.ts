import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

// Isolate LH_DATA_DIR BEFORE importing server/store modules. Synthetic profile only.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-d10-server-"));
process.env.LH_DATA_DIR = dataDir;

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const boot = bootstrapProfileStorage(dataDir);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed: ${boot.error}`);

const { closeAllAppDbs, closeAppDb } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { stores } = await import("../src/server/stores.ts");
const { createGoal } = await import("../src/server/goals.ts");
const {
	DailyGoalError,
	addDailyGoalCorrection,
	addDailyGoalExternalEntry,
	deleteDailyGoalEntry,
	getDailyGoalSnapshot,
	getDailyLearningTime,
	getDailyLearningTimeSeries,
	pauseDailyGoalTimer,
	resumeDailyGoalTimer,
	setDailyGoalMinutes,
	startDailyGoalTimer,
	stopDailyGoalTimer,
	updateDailyGoalEntry,
} = await import("../src/server/daily-goal.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(dataDir, { recursive: true, force: true });
});

function local(year: number, month: number, day: number, hour: number, minute: number): Date {
	return new Date(year, month - 1, day, hour, minute, 0, 0);
}

describe("D10 server daily goal, timer, external time and corrections", () => {
	it("shares the profile target without copying time logs and keeps entries on profile deletion", async () => {
		const { getPersonalProfile, savePersonalProfile, clearPersonalProfile } = await import("../src/server/personal-profile.ts");
		const date = "2026-12-10";
		savePersonalProfile({ preferences: { dailyGoalMinutes: 45, freeformNotes: "Keep me" } });
		assert.equal(getDailyGoalSnapshot({ date }).dailyGoalMinutes, 45);
		setDailyGoalMinutes(55);
		addDailyGoalExternalEntry({ date, minutes: 25, note: "Private time log" });
		const profile = getPersonalProfile();
		assert.equal(profile.preferences.dailyGoalMinutes, 55);
		assert.equal(profile.preferences.freeformNotes, "Keep me");
		assert.ok(!JSON.stringify(profile).includes("Private time log"));
		assert.throws(() => setDailyGoalMinutes(481), DailyGoalError);
		clearPersonalProfile();
		const result = getDailyGoalSnapshot({ date });
		assert.equal(result.dailyGoalMinutes, null);
		assert.equal(result.totalMinutes, 25);
		assert.equal(result.entries[0]?.note, "Private time log");
		deleteDailyGoalEntry(result.entries[0]!.id);
	});

	it("persists voluntary goal, external time, corrections and edits without touching competency evidence", () => {
		const day = "2026-12-20";
		const now = local(2026, 12, 20, 9, 0);
		const evidenceBefore = stores.learnerStore.readEvidence().length;
		const competenciesBefore = stores.learnerStore.listCompetencies().length;

		setDailyGoalMinutes(60, now);
		addDailyGoalExternalEntry({ minutes: 30, date: day }, local(2026, 12, 20, 9, 1));
		addDailyGoalExternalEntry({ minutes: 30, date: day, startTime: "10:00", activity: "Paper exercises" }, local(2026, 12, 20, 9, 2));
		addDailyGoalExternalEntry({ minutes: 30, date: day, startTime: "10:20" }, local(2026, 12, 20, 9, 3));

		let snapshot = getDailyGoalSnapshot({ date: day, now: local(2026, 12, 20, 12, 0) });
		assert.equal(snapshot.dailyGoalMinutes, 60);
		// Untimed 30 + timed union(10:00-10:50) 50 = 80.
		assert.equal(snapshot.totalMinutes, 80);
		assert.equal(snapshot.goalReached, true);
		assert.equal(snapshot.remainingMinutes, 0);
		assert.equal(snapshot.overlapMinutes, 10);

		const withCorrection = addDailyGoalCorrection({ minutes: -20, date: day, note: "Overlap without a time" }, local(2026, 12, 20, 9, 4));
		const correctionId = withCorrection.entries.find((entry) => entry.kind === "correction")!.id;
		snapshot = getDailyGoalSnapshot({ date: day, now: local(2026, 12, 20, 12, 0) });
		assert.equal(snapshot.totalMinutes, 60);
		assert.equal(snapshot.goalReached, true);

		const timed = withCorrection.entries.find(
			(entry) => entry.kind === "external" && entry.startTime === "10:20",
		)!;
		updateDailyGoalEntry(timed.id, { minutes: 10 }, local(2026, 12, 20, 9, 5));
		snapshot = getDailyGoalSnapshot({ date: day, now: local(2026, 12, 20, 12, 0) });
		// Untimed 30 + union(10:00-10:30) 30 - correction 20 = 40.
		assert.equal(snapshot.totalMinutes, 40);
		const correctionAfterEdit = updateDailyGoalEntry(correctionId, { minutes: -10 }, local(2026, 12, 20, 9, 5));
		assert.equal(correctionAfterEdit.entries.filter((entry) => entry.kind === "correction").length, 1);
		snapshot = getDailyGoalSnapshot({ date: day, now: local(2026, 12, 20, 12, 0) });
		assert.equal(snapshot.totalMinutes, 50, "editing a correction replaces it once");

		deleteDailyGoalEntry(correctionId, local(2026, 12, 20, 9, 6));
		snapshot = getDailyGoalSnapshot({ date: day, now: local(2026, 12, 20, 12, 0) });
		assert.equal(snapshot.totalMinutes, 60);
		assert.equal(snapshot.correctionMinutes, 0);

		assert.throws(() => setDailyGoalMinutes(0, now), (error: unknown) => error instanceof DailyGoalError && error.status === 400);
		assert.throws(
			() => addDailyGoalExternalEntry({ minutes: 0, date: day }, now),
			(error: unknown) => error instanceof DailyGoalError && error.status === 400,
		);
		assert.throws(
			() => addDailyGoalExternalEntry({ minutes: 10, date: day, startTime: "25:00" }, now),
			(error: unknown) => error instanceof DailyGoalError && error.status === 400,
		);
		assert.throws(
			() => addDailyGoalExternalEntry({ minutes: 10, date: day, goalId: "missing-goal" }, now),
			/learning goal/i,
		);
		assert.throws(
			() => addDailyGoalCorrection({ minutes: 0, date: day }, now),
			(error: unknown) => error instanceof DailyGoalError && error.status === 400,
		);

		assert.equal(stores.learnerStore.readEvidence().length, evidenceBefore, "time never writes evidence");
		assert.equal(stores.learnerStore.listCompetencies().length, competenciesBefore, "time never creates competencies");
		setDailyGoalMinutes(null, now);
	});

	it("attributes entries and corrections to an optional learning goal without double counting the day", () => {
		const goal = createGoal({
			kind: "learning_goal",
			title: "D10 synthetic goal",
			subject: "Mathematics",
			topics: ["Fractions"],
		});
		const day = "2026-12-21";
		const now = local(2026, 12, 21, 9, 0);
		setDailyGoalMinutes(45, now);
		addDailyGoalExternalEntry({ minutes: 20, date: day, startTime: "11:00", goalId: goal.id, subject: "Mathematics" }, local(2026, 12, 21, 9, 1));
		addDailyGoalExternalEntry({ minutes: 30, date: day, startTime: "11:10" }, local(2026, 12, 21, 9, 2));
		addDailyGoalCorrection({ minutes: -5, date: day, goalId: goal.id }, local(2026, 12, 21, 9, 3));
		addDailyGoalCorrection({ minutes: -10, date: day }, local(2026, 12, 21, 9, 4));

		const all = getDailyLearningTime({ date: day, now: local(2026, 12, 21, 12, 0) });
		const goalDay = getDailyLearningTime({ date: day, goalId: goal.id, now: local(2026, 12, 21, 12, 0) });
		// Day: union(20 + 30 with 10 overlap) = 40, corrections -15 => 25.
		assert.equal(all.totalMinutes, 25);
		assert.equal(goalDay.totalMinutes, 15);
		const series = getDailyLearningTimeSeries({
			from: day,
			to: day,
			goalId: goal.id,
			now: local(2026, 12, 21, 12, 0),
		});
		assert.equal(series.length, 1);
		assert.equal(series[0]!.totalMinutes, goalDay.totalMinutes, "plan and series share one time basis");

		const goalSnapshot = getDailyGoalSnapshot({ date: day, goalId: goal.id, now: local(2026, 12, 21, 12, 0) });
		assert.equal(goalSnapshot.totalMinutes, 15);
		assert.equal(goalSnapshot.entries.length, 2);
		assert.ok(goalSnapshot.goals.some((option) => option.id === goal.id));
		setDailyGoalMinutes(null, local(2026, 12, 21, 9, 5));
	});

	it("pauses, resumes, survives restart while running across midnight, and stops into one timer entry", () => {
		const day1 = "2026-12-30";
		const day2 = "2026-12-31";
		setDailyGoalMinutes(null, local(2026, 12, 30, 23, 0));
		startDailyGoalTimer({ activity: "Synthetic timer" }, local(2026, 12, 30, 23, 50));
		pauseDailyGoalTimer(local(2026, 12, 30, 23, 55));

		const paused = getDailyGoalSnapshot({ date: day1, now: local(2026, 12, 30, 23, 56) });
		assert.equal(paused.timer.status, "paused");
		assert.equal(paused.timer.elapsedMs, 5 * 60_000);
		assert.equal(paused.totalMinutes, 5);

		resumeDailyGoalTimer(local(2026, 12, 31, 0, 5));
		let running = getDailyGoalSnapshot({ date: day2, now: local(2026, 12, 31, 0, 15) });
		assert.equal(running.timer.status, "running");
		assert.equal(running.timer.elapsedMs, 15 * 60_000);
		assert.equal(running.totalMinutes, 10, "only 00:05-00:15 belongs to the new day");
		assert.equal(getDailyGoalSnapshot({ date: day1, now: local(2026, 12, 31, 0, 15) }).totalMinutes, 5);

		// Simulate a process restart: the next read reopens the profile database.
		closeAppDb(dataDir);
		const restarted = getDailyGoalSnapshot({ date: day2, now: local(2026, 12, 31, 0, 20) });
		assert.equal(restarted.timer.status, "running");
		assert.equal(restarted.totalMinutes, 15);
		assert.equal(restarted.timer.elapsedMs, 20 * 60_000);

		const stopped = stopDailyGoalTimer(local(2026, 12, 31, 0, 20));
		const timerEntries = stopped.entries.filter((entry) => entry.kind === "timer");
		assert.equal(timerEntries.length, 1);
		assert.equal(timerEntries[0]!.segments.length, 2);
		const afterStop = getDailyGoalSnapshot({ date: day2, now: local(2026, 12, 31, 1, 0) });
		assert.equal(afterStop.timer.status, "idle");
		assert.equal(afterStop.totalMinutes, 15);
		const timerView = afterStop.entries.find((entry) => entry.kind === "timer")!;
		assert.equal(timerView.minutes, 20);
		assert.equal(timerView.dayMinutes, 15);

		closeAppDb(dataDir);
		const afterRestart = getDailyGoalSnapshot({ date: day2, now: local(2026, 12, 31, 2, 0) });
		assert.equal(afterRestart.totalMinutes, 15, "completed timer entry survives restart");
		assert.throws(() => pauseDailyGoalTimer(local(2026, 12, 31, 2, 0)), (error: unknown) => error instanceof DailyGoalError && error.status === 409);
	});

	it("uses the chat activity estimate and counts a timer overlap once", async () => {
		const day = "2026-12-22";
		const chat = stores.chatStore.createChat("D10 synthetic session", undefined, { subject: "Biology" });
		stores.chatStore.saveMessages(chat.id, [
			{ id: "u1", role: "user", content: "first", timestamp: local(2026, 12, 22, 10, 0).getTime() },
			{ id: "u2", role: "user", content: "second", timestamp: local(2026, 12, 22, 10, 10).getTime() },
		] as never);
		// Chat burst: 10 min span + 2 min reading pad = 12 min (10:00-10:12).
		startDailyGoalTimer({}, local(2026, 12, 22, 10, 5));
		stopDailyGoalTimer(local(2026, 12, 22, 10, 25));

		const snapshot = getDailyGoalSnapshot({ date: day, now: local(2026, 12, 22, 12, 0) });
		assert.equal(snapshot.basis.estimatedMinutes, 12);
		assert.equal(snapshot.basis.timerMinutes, 20);
		assert.equal(snapshot.overlapMinutes, 7);
		assert.equal(snapshot.totalMinutes, 25);
		assert.equal(snapshot.entries.length, 1);
		assert.equal(snapshot.entries[0]!.kind, "timer");
	});

	it("serves GET and POST /api/daily-goal with validated mutations and no-store snapshots", async () => {
		const { GET, POST } = await import("../app/api/daily-goal/route.ts");
		const day = "2026-12-23";
		const post = async (body: Record<string, unknown>) => POST(new Request("http://localhost/api/daily-goal", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		}));
		const get = () => GET(new Request(`http://localhost/api/daily-goal?date=${day}`));

		let response = await get();
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		let snapshot = await response.json();
		assert.equal(snapshot.date, day);
		assert.equal(snapshot.totalMinutes, 0);

		assert.equal((await post({ action: "setGoal", targetMinutes: 45 })).status, 200);
		assert.equal((await post({ action: "addExternal", minutes: 30, date: day, startTime: "10:00", activity: "GoodNotes" })).status, 200);
		assert.equal((await post({ action: "addExternal", minutes: 30, date: day, startTime: "10:20" })).status, 200);
		snapshot = await (await get()).json();
		assert.equal(snapshot.totalMinutes, 50);
		assert.equal(snapshot.goalReached, true);

		assert.equal((await post({ action: "addCorrection", minutes: -10, date: day })).status, 200);
		snapshot = await (await get()).json();
		assert.equal(snapshot.totalMinutes, 40);

		assert.equal((await post({ action: "startTimer" })).status, 200);
		snapshot = await (await get()).json();
		assert.equal(snapshot.timer.status, "running");
		assert.equal((await post({ action: "pauseTimer" })).status, 200);
		assert.equal((await (await get()).json()).timer.status, "paused");
		assert.equal((await post({ action: "resumeTimer" })).status, 200);
		assert.equal((await (await get()).json()).timer.status, "running");
		assert.equal((await post({ action: "stopTimer" })).status, 200);
		assert.equal((await (await get()).json()).timer.status, "idle");

		assert.equal((await post({ action: "addExternal", minutes: 0, date: day })).status, 400);
		assert.equal((await post({ action: "unknown" })).status, 400);
		assert.equal((await GET(new Request("http://localhost/api/daily-goal?date=2026-02-30"))).status, 400);
	});
});
