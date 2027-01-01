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
const { createGoal, deleteGoal, updateGoal } = await import("../src/server/goals.ts");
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

it("E01 keeps the explicit subject when filtering time by goal", async () => {
	const {getProgressActivity} = await import("../src/server/progress.ts");
	const date="2024-03-02";
	const goal=createGoal({kind:"learning_goal",title:"Optics",subject:"Physics",topics:["Light"]});
	const entry=addDailyGoalExternalEntry({date,goalId:goal.id,subject:"Math",minutes:30}).entries.at(-1)!;
	try {
		const range={from:date,to:date,goalId:goal.id};
		const result=getProgressActivity(range);
		assert.deepEqual(result.weeklyEffort[0]?.bySubject,{Math:30});
		assert.deepEqual(result.heatmapDays[0]?.bySubjectMinutes,{Math:30});
		assert.equal(getProgressActivity({...range,subjectFilter:"Physics"}).summary.totalMinutes,0);
		assert.equal(getProgressActivity({...range,subjectFilter:"Math"}).summary.totalMinutes,30);
		const second=addDailyGoalExternalEntry({date,goalId:goal.id,minutes:12}).entries.at(-1)!;
		try {
			assert.deepEqual(getProgressActivity(range).weeklyEffort[0]?.bySubject,{Math:30,Physics:12});
		} finally { deleteDailyGoalEntry(second.id); }
	} finally { deleteDailyGoalEntry(entry.id); deleteGoal(goal.id); }
});

it("E01 filters the shared time ledger before overlap and keeps the selected local day", async () => {
	const { getProgressActivity } = await import("../src/server/progress.ts");
	const date = "2024-02-29";
	const goal = createGoal({kind: "learning_goal", title: "Optics", subject: "Physics", topics: ["Light"]});
	const entry = addDailyGoalExternalEntry({date, goalId: goal.id, minutes: 30, startTime: "14:00"}).entries.at(-1)!;
	const other = addDailyGoalExternalEntry({date, subject: "Art", minutes: 30, startTime: "14:20"}).entries.at(-1)!;
	try {
		const range = {from: date, to: date};
		const all = getProgressActivity(range);
		assert.equal(all.heatmapDays.length, 1);
		assert.equal(all.summary.totalMinutes, 50);
		assert.equal(all.summary.totalMinutes, getDailyLearningTime({date}).totalMinutes);
		assert.equal(getProgressActivity({...range, goalId: goal.id}).summary.totalMinutes, 30);
		assert.equal(getProgressActivity({...range, subjectFilter: "physics", kind: "external"}).summary.totalMinutes, 30);
		assert.equal(getProgressActivity({...range, kind: "timer"}).summary.totalMinutes, 0);
		updateDailyGoalEntry(other.id, {minutes: 10});
		assert.equal(getProgressActivity(range).summary.totalMinutes, 30);
		assert.throws(() => getProgressActivity({...range, to: "2024-02-28"}));
	} finally {
		deleteDailyGoalEntry(entry.id);
		deleteDailyGoalEntry(other.id);
		deleteGoal(goal.id);
	}
});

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

	it("keeps running and paused timers out of another goal's snapshot and series", () => {
		const goalA = createGoal({ kind: "learning_goal", title: "D10 timer goal A", subject: "Physics" });
		const goalB = createGoal({ kind: "learning_goal", title: "D10 timer goal B", subject: "Physics" });
		const day = "2026-12-25";
		setDailyGoalMinutes(null, local(2026, 12, 25, 9, 0));
		addDailyGoalExternalEntry({ minutes: 5, date: day, goalId: goalA.id }, local(2026, 12, 25, 9, 1));
		startDailyGoalTimer({ goalId: goalA.id }, local(2026, 12, 25, 10, 0));
		pauseDailyGoalTimer(local(2026, 12, 25, 10, 10));

		const pausedB = getDailyGoalSnapshot({ date: day, goalId: goalB.id, now: local(2026, 12, 25, 10, 15) });
		assert.equal(pausedB.totalMinutes, 0);
		assert.equal(getDailyLearningTime({ date: day, goalId: goalB.id, now: local(2026, 12, 25, 10, 15) }).totalMinutes, 0);
		assert.equal(getDailyLearningTimeSeries({ from: day, to: day, goalId: goalB.id, now: local(2026, 12, 25, 10, 15) })[0]!.totalMinutes, 0);
		assert.equal(getDailyGoalSnapshot({ date: day, goalId: goalA.id, now: local(2026, 12, 25, 10, 15) }).totalMinutes, 15);

		resumeDailyGoalTimer(local(2026, 12, 25, 10, 20));
		const runningB = getDailyGoalSnapshot({ date: day, goalId: goalB.id, now: local(2026, 12, 25, 10, 35) });
		assert.equal(runningB.totalMinutes, 0);
		assert.equal(getDailyGoalSnapshot({ date: day, now: local(2026, 12, 25, 10, 35) }).totalMinutes, 30);

		stopDailyGoalTimer(local(2026, 12, 25, 10, 35));
		const afterStopB = getDailyGoalSnapshot({ date: day, goalId: goalB.id, now: local(2026, 12, 25, 11, 0) });
		assert.equal(afterStopB.totalMinutes, 0);
		assert.equal(afterStopB.entries.length, 0);
		assert.equal(getDailyGoalSnapshot({ date: day, goalId: goalA.id, now: local(2026, 12, 25, 11, 0) }).totalMinutes, 30);

		for (const entry of getDailyGoalSnapshot({ date: day, now: local(2026, 12, 25, 11, 0) }).entries) {
			deleteDailyGoalEntry(entry.id, local(2026, 12, 25, 11, 1));
		}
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

	it("counts same-hour flashcard groups additively and deduplicates a timer overlap once", () => {
		const day = "2026-12-26";
		const now = local(2026, 12, 26, 12, 0);
		const directory = path.join(dataDir, "core-plugin-data", "flashcards");
		const file = path.join(directory, "flashcards.json");
		const reviews = [
			...Array.from({ length: 10 }, () => ({ at: local(2026, 12, 26, 10, 5).toISOString(), propositionId: "p-math" })),
			...Array.from({ length: 10 }, () => ({ at: local(2026, 12, 26, 10, 35).toISOString(), propositionId: "p-bio" })),
		];
		fs.mkdirSync(directory, { recursive: true });
		fs.writeFileSync(file, JSON.stringify({
			revision: 1,
			reviews,
			propositions: { "p-math": { source: { subject: "Mathematics" } }, "p-bio": { source: { subject: "Biology" } } },
		}));
		try {
			const cardsOnly = getDailyGoalSnapshot({ date: day, now });
			assert.equal(cardsOnly.basis.estimatedMinutes, 8, "20 reviews = 8 min across two subjects, counted additively");
			assert.equal(cardsOnly.totalMinutes, 8);

			startDailyGoalTimer({}, local(2026, 12, 26, 10, 2));
			stopDailyGoalTimer(local(2026, 12, 26, 10, 6));
			const withTimer = getDailyGoalSnapshot({ date: day, now });
			assert.equal(withTimer.basis.estimatedMinutes, 8);
			assert.equal(withTimer.basis.timerMinutes, 4);
			assert.equal(withTimer.overlapMinutes, 4);
			assert.equal(withTimer.totalMinutes, 8);
			for (const entry of withTimer.entries) deleteDailyGoalEntry(entry.id, local(2026, 12, 26, 12, 1));
		} finally {
			fs.rmSync(file, { force: true });
		}
	});

	it("anchors a practice exam window to its submission time instead of a later update", () => {
		const day = "2026-12-27";
		const simId = "d10-practice-exam";
		stores.examSimStore.saveSimulation({
			id: simId,
			title: "D10 synthetic practice exam",
			subject: "Mathematics",
			sourceMode: "prompt",
			status: "graded",
			durationMinutes: 60,
			permittedAids: [],
			instructions: "",
			tasks: [],
			answers: {},
			submittedAt: local(2026, 12, 27, 20, 0).toISOString(),
			elapsedSeconds: 3600,
			createdAt: local(2026, 12, 27, 19, 0).toISOString(),
			updatedAt: local(2026, 12, 28, 8, 0).toISOString(),
		});
		try {
			startDailyGoalTimer({}, local(2026, 12, 27, 20, 30));
			stopDailyGoalTimer(local(2026, 12, 27, 21, 0));
			const submittedDay = getDailyGoalSnapshot({ date: day, now: local(2026, 12, 28, 9, 0) });
			assert.equal(submittedDay.basis.estimatedMinutes, 60);
			assert.equal(submittedDay.basis.timerMinutes, 30);
			assert.equal(submittedDay.overlapMinutes, 30);
			assert.equal(submittedDay.totalMinutes, 60);
			assert.equal(getDailyGoalSnapshot({ date: "2026-12-28", now: local(2026, 12, 28, 9, 0) }).totalMinutes, 0);
			for (const entry of submittedDay.entries) deleteDailyGoalEntry(entry.id, local(2026, 12, 28, 9, 1));
		} finally {
			stores.examSimStore.deleteSimulation(simId);
		}
	});

	it("keeps entries editable and named when their goal is archived or deleted", () => {
		const day = "2026-12-28";
		const now = local(2026, 12, 28, 12, 0);
		const archivedGoal = createGoal({ kind: "learning_goal", title: "D10 archived goal", subject: "History" });
		const deletedGoal = createGoal({ kind: "learning_goal", title: "D10 deleted goal", subject: "History" });
		addDailyGoalExternalEntry({ minutes: 20, date: day, startTime: "09:00", goalId: archivedGoal.id, note: "original note" }, local(2026, 12, 28, 9, 0));
		addDailyGoalExternalEntry({ minutes: 15, date: day, startTime: "10:00", goalId: deletedGoal.id, note: "deleted goal note" }, local(2026, 12, 28, 9, 1));

		updateGoal(archivedGoal.id, { status: "archived" });
		let snapshot = getDailyGoalSnapshot({ date: day, now });
		const archivedEntry = snapshot.entries.find((entry) => entry.goalId === archivedGoal.id)!;
		assert.ok(archivedEntry);
		assert.ok(snapshot.goals.some((option) => option.id === archivedGoal.id && option.title === "D10 archived goal" && option.archived === true));

		updateDailyGoalEntry(archivedEntry.id, { note: "edited note", minutes: 25, goalId: archivedGoal.id }, local(2026, 12, 28, 9, 2));
		snapshot = getDailyGoalSnapshot({ date: day, now });
		const archivedEdited = snapshot.entries.find((entry) => entry.id === archivedEntry.id)!;
		assert.equal(archivedEdited.goalId, archivedGoal.id);
		assert.equal(archivedEdited.note, "edited note");
		assert.equal(archivedEdited.minutes, 25);

		updateDailyGoalEntry(archivedEntry.id, { goalId: null }, local(2026, 12, 28, 9, 3));
		snapshot = getDailyGoalSnapshot({ date: day, now });
		assert.equal(snapshot.entries.find((entry) => entry.id === archivedEntry.id)?.goalId, undefined);
		assert.equal(snapshot.entries.find((entry) => entry.id === archivedEntry.id)?.note, "edited note");

		assert.equal(deleteGoal(deletedGoal.id), true);
		snapshot = getDailyGoalSnapshot({ date: day, now });
		const deletedEntry = snapshot.entries.find((entry) => entry.note === "deleted goal note")!;
		assert.equal(deletedEntry.goalId, undefined);
		assert.ok(!snapshot.goals.some((option) => option.id === deletedGoal.id));
		updateDailyGoalEntry(deletedEntry.id, { note: "after delete", minutes: 10, goalId: null }, local(2026, 12, 28, 9, 4));
		snapshot = getDailyGoalSnapshot({ date: day, now });
		const deletedEdited = snapshot.entries.find((entry) => entry.id === deletedEntry.id)!;
		assert.equal(deletedEdited.note, "after delete");
		assert.equal(deletedEdited.minutes, 10);
		assert.equal(deletedEdited.goalId, undefined);

		for (const entry of snapshot.entries) deleteDailyGoalEntry(entry.id, local(2026, 12, 28, 9, 5));
		deleteGoal(archivedGoal.id);
	});

	it("does not mix the global target into goal-filtered snapshots or series", () => {
		const goal = createGoal({ kind: "learning_goal", title: "D10 filtered target goal", subject: "Biology" });
		const day = "2026-12-29";
		const now = local(2026, 12, 29, 12, 0);
		setDailyGoalMinutes(30, local(2026, 12, 29, 9, 0));
		addDailyGoalExternalEntry({ minutes: 10, date: day, startTime: "09:00", goalId: goal.id }, local(2026, 12, 29, 9, 1));
		addDailyGoalExternalEntry({ minutes: 25, date: day, startTime: "10:00" }, local(2026, 12, 29, 9, 2));

		const global = getDailyGoalSnapshot({ date: day, now });
		assert.equal(global.totalMinutes, 35);
		assert.equal(global.dailyGoalMinutes, 30);
		assert.equal(global.remainingMinutes, 0);
		assert.equal(global.goalReached, true);

		const filtered = getDailyGoalSnapshot({ date: day, goalId: goal.id, now });
		assert.equal(filtered.totalMinutes, 10);
		assert.equal(filtered.entries.length, 1);
		assert.equal(filtered.dailyGoalMinutes, null);
		assert.equal(filtered.remainingMinutes, null);
		assert.equal(filtered.progress, null);
		assert.equal(filtered.goalReached, false);
		const filteredSeries = getDailyLearningTimeSeries({ from: day, to: day, goalId: goal.id, now });
		assert.equal(filteredSeries[0]!.goalMinutes, null);
		assert.equal(filteredSeries[0]!.remainingMinutes, null);
		assert.equal(filteredSeries[0]!.progress, null);
		assert.equal(filteredSeries[0]!.goalReached, false);

		for (const entry of global.entries) deleteDailyGoalEntry(entry.id, local(2026, 12, 29, 9, 3));
		setDailyGoalMinutes(null, local(2026, 12, 29, 9, 4));
	});

	it("accepts exactly 366 inclusive days and rejects the 367th", () => {
		const allowed = getDailyLearningTimeSeries({
			from: "2026-01-01",
			to: "2027-01-01",
			now: local(2027, 1, 2, 12, 0),
		});
		assert.equal(allowed.length, 366);
		assert.throws(
			() => getDailyLearningTimeSeries({ from: "2026-01-01", to: "2027-01-02", now: local(2027, 1, 2, 12, 0) }),
			(error: unknown) => error instanceof DailyGoalError && /366 days/.test(error.message),
		);
	});

	it("broadcasts targetChanged only for profile target changes and time updates separately", async () => {
		const { subscribe } = await import("../src/core/events.ts");
		const { clearPersonalProfile, savePersonalProfile } = await import("../src/server/personal-profile.ts");
		const flags: Array<boolean | undefined> = [];
		const unsubscribe = subscribe((event) => {
			if (event.type === "daily-goal-changed") flags.push(event.targetChanged);
		});
		const day = "2026-12-30";
		let entryId = "";
		try {
			setDailyGoalMinutes(40, local(2026, 12, 30, 9, 0));
			setDailyGoalMinutes(40, local(2026, 12, 30, 9, 1));
			setDailyGoalMinutes(41, local(2026, 12, 30, 9, 2));
			const state = addDailyGoalExternalEntry({ minutes: 5, date: day }, local(2026, 12, 30, 9, 3));
			entryId = state.entries.at(-1)!.id;
			savePersonalProfile({ preferences: { dailyGoalMinutes: 50, freeformNotes: "Keep" } });
			clearPersonalProfile();
		} finally {
			unsubscribe();
		}
		assert.deepEqual(flags, [true, true, undefined, true, true], "same-target saves emit nothing; time logs do not claim a target change");
		deleteDailyGoalEntry(entryId, local(2026, 12, 30, 9, 4));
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
