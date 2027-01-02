import { after, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-e08-streak-"));
const dataDir = path.join(tempRoot, "profile");
const authFile = path.join(tempRoot, "auth.json");
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(authFile, "{}\n");

process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = authFile;

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const boot = bootstrapProfileStorage(dataDir);
assert.equal(boot.ok, true, boot.ok ? "" : boot.error);

const { closeAllAppDbs, withAppTransaction } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const core = await import("../src/core/index.ts");
const server = await import("../src/server/index.ts");
const { STUDY_STREAK_KV_KEY } = await import("../src/store/sqlite/study-streak.ts");
const { STUDY_MODES_KV_KEY } = await import("../src/store/sqlite/study-modes.ts");
const { DAILY_GOAL_KV_KEY } = await import("../src/core/contracts/daily-goal.ts");

function resetAll() {
	withAppTransaction((db) => {
		db.prepare("DELETE FROM kv_state WHERE key IN (?, ?, ?)").run(
			STUDY_STREAK_KV_KEY,
			STUDY_MODES_KV_KEY,
			DAILY_GOAL_KV_KEY,
		);
	});
	server.clearPersonalProfile("all");
}

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe("E08 study streak core rules, pauses, rest days, weekly targets, and milestones", () => {
	it("never breaks an active streak on a missed daily goal by default, bridges rest days and automatically ended E07 vacations, and preserves bestStreak after a break", () => {
		const rules = core.createDefaultStudyStreakRules();
		// Vacation ran Jan 4–6 (automatically ended before Jan 8)
		const studyModes: ReturnType<typeof core.createDefaultStudyModesState> = {
			...core.createDefaultStudyModesState("2027-01-01T10:00:00.000Z"),
			schedules: [
				{
					id: "sch_auto_ended_vac",
					modeId: "vacation",
					kind: "range",
					startDate: "2027-01-04",
					endDate: "2027-01-06",
					excludedDates: [],
					status: "active",
					createdAt: "2027-01-01T10:00:00.000Z",
					updatedAt: "2027-01-01T10:00:00.000Z",
				},
			],
		};

		// Jan 1: 10 min (below 30 min daily goal — must STILL count by default!)
		// Jan 2 (Sat) & Jan 3 (Sun): planned rest weekdays (5, 6)
		// Jan 4–6: auto-ended E07 Vacation pause
		// Jan 7: 15 min (resumes right after auto-ended pause!)
		// Jan 8 (today): 0 min so far (open today — keeps streak of 2 intact!)
		const days = [
			{ date: "2027-01-01", totalMinutes: 10, internalMinutes: 10, externalMinutes: 0, goalMinutes: 30, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
			{ date: "2027-01-02", totalMinutes: 0, internalMinutes: 0, externalMinutes: 0, goalMinutes: 30, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
			{ date: "2027-01-03", totalMinutes: 0, internalMinutes: 0, externalMinutes: 0, goalMinutes: 30, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
			{ date: "2027-01-04", totalMinutes: 0, internalMinutes: 0, externalMinutes: 0, goalMinutes: null, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
			{ date: "2027-01-05", totalMinutes: 0, internalMinutes: 0, externalMinutes: 0, goalMinutes: null, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
			{ date: "2027-01-06", totalMinutes: 0, internalMinutes: 0, externalMinutes: 0, goalMinutes: null, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
			{ date: "2027-01-07", totalMinutes: 15, internalMinutes: 15, externalMinutes: 0, goalMinutes: 30, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
			{ date: "2027-01-08", totalMinutes: 0, internalMinutes: 0, externalMinutes: 0, goalMinutes: 30, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
		];

		const withRest = core.computeStudyStreak({
			days,
			rules: { ...rules, restWeekdays: [5, 6] },
			studyModes,
			today: "2027-01-08",
		});
		assert.equal(withRest.currentStreak, 2, "Missed daily goal, rest weekdays, and auto-ended vacation must keep streak intact");
		assert.equal(withRest.bestStreak, 2);
		assert.equal(withRest.todayStatus, "open");

		// When requireDailyGoal is turned on, Jan 1 & Jan 7 (below 30 min) do not qualify
		const strictGoal = core.computeStudyStreak({
			days,
			rules: { ...rules, restWeekdays: [5, 6], requireDailyGoal: true },
			studyModes,
			today: "2027-01-08",
		});
		assert.equal(strictGoal.currentStreak, 0);

		// After an unprotected missed day (Jan 8 missed, now Jan 9), bestStreak stays visible
		const afterBreak = core.computeStudyStreak({
			days: [
				...days,
				{ date: "2027-01-09", totalMinutes: 0, internalMinutes: 0, externalMinutes: 0, goalMinutes: 30, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
			],
			rules: { ...rules, restWeekdays: [5, 6] },
			studyModes,
			today: "2027-01-09",
		});
		assert.equal(afterBreak.currentStreak, 0);
		assert.equal(afterBreak.bestStreak, 2, "Best streak must remain visible after a break");
	});

	it("respects external time toggle, minimum minutes, D04 planned days off, and weekly day targets", () => {
		const studyModes = core.createDefaultStudyModesState("2027-01-01T10:00:00.000Z");
		// Mon Jan 4..Sun Jan 10: studied Mon(20m internal), Tue(0m — D04 day off), Wed(25m external only), Thu(0m), Fri(20m), Sat(20m), Sun(20m)
		const days = [
			{ date: "2027-01-04", totalMinutes: 20, internalMinutes: 20, externalMinutes: 0, goalMinutes: 30, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
			{ date: "2027-01-05", totalMinutes: 0, internalMinutes: 0, externalMinutes: 0, goalMinutes: 30, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
			{ date: "2027-01-06", totalMinutes: 25, internalMinutes: 0, externalMinutes: 25, goalMinutes: 30, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
			{ date: "2027-01-07", totalMinutes: 0, internalMinutes: 0, externalMinutes: 0, goalMinutes: 30, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
			{ date: "2027-01-08", totalMinutes: 20, internalMinutes: 20, externalMinutes: 0, goalMinutes: 30, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
			{ date: "2027-01-09", totalMinutes: 20, internalMinutes: 20, externalMinutes: 0, goalMinutes: 30, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
			{ date: "2027-01-10", totalMinutes: 20, internalMinutes: 20, externalMinutes: 0, goalMinutes: 30, goalReached: false, practiceSolved: 0, flashcardReviews: 0 },
		];

		// With targetDaysPerWeek=5 + D04 day off on Tue: Mon, Wed(ext), Fri, Sat, Sun = 5 active days -> Thu is bridged!
		const flexible = core.computeStudyStreak({
			days,
			rules: {
				...core.createDefaultStudyStreakRules(),
				minMinutesPerDay: 15,
				targetDaysPerWeek: 5,
				includeExternalTime: true,
			},
			studyModes,
			plannedDaysOff: new Set(["2027-01-05"]),
			today: "2027-01-10",
		});
		assert.equal(flexible.currentStreak, 5);

		// Turning off external time drops Wed, leaving only 4 active days (< 5 target -> streak resets after Thu)
		const noExternal = core.computeStudyStreak({
			days,
			rules: {
				...core.createDefaultStudyStreakRules(),
				minMinutesPerDay: 15,
				targetDaysPerWeek: 5,
				includeExternalTime: false,
			},
			studyModes,
			plannedDaysOff: new Set(["2027-01-05"]),
			today: "2027-01-10",
		});
		assert.equal(noExternal.currentStreak, 3, "Excluding external time leaves Fri–Sun (3 days)");
	});
});

describe("E08 server persistence, anti-duplicate congratulations across vacation and retroactive edits, custom milestones, and V2 backup", () => {
	beforeEach(() => {
		resetAll();
	});

	it("celebrates each milestone once and never fires duplicate congratulations on vacation, auto-ended pause, or retroactive time corrections", () => {
		const today = core.toDateKey(new Date());
		const d1 = core.addDailyGoalDays(today, -5);
		const d2 = core.addDailyGoalDays(today, -4);
		const d3 = core.addDailyGoalDays(today, -3);
		const vacStart = core.addDailyGoalDays(today, -2);
		const vacEnd = core.addDailyGoalDays(today, -1);

		// Log 3 consecutive external study days -> unlocks 3-day streak milestone
		const e1 = server.addDailyGoalExternalEntry({ date: d1, minutes: 20, subject: "Mathematics", activity: "Exercises" });
		server.addDailyGoalExternalEntry({ date: d2, minutes: 20, subject: "Mathematics", activity: "Exercises" });
		server.addDailyGoalExternalEntry({ date: d3, minutes: 20, subject: "Mathematics", activity: "Exercises" });

		// Schedule a vacation on [today-2 .. today-1] that has ALREADY auto-ended before today!
		server.mutateStudyModes(
			{
				action: "schedule_mode",
				modeId: "vacation",
				kind: "range",
				startDate: vacStart,
				endDate: vacEnd,
				excludedDates: [],
			},
			new Date(`${vacStart}T09:00:00.000Z`),
		);

		const first = server.getStudyStreakOverview();
		assert.equal(first.streak.currentStreak, 3, "Auto-ended vacation must bridge the 3-day streak to today");
		const streak3 = first.pendingCelebrations.find((c) => c.milestoneId === "streak:3");
		assert.ok(streak3, "3-day streak milestone should be celebrated once");

		// Dismiss the congratulation
		const afterDismiss = server.mutateStudyStreak({ action: "dismiss_celebration", milestoneId: "streak:3" });
		assert.equal(afterDismiss.pendingCelebrations.some((c) => c.milestoneId === "streak:3"), false);

		// Now activate another vacation AND make a retroactive correction that drops d1 below min, then restores it
		const vacNow = server.mutateStudyModes({ action: "activate_now", modeId: "vacation" });
		const entry1 = e1.entries.find((e) => e.kind === "external" && e.date === d1)!;
		server.deleteDailyGoalEntry(entry1.id);
		assert.equal(server.getStudyStreakOverview().streak.currentStreak, 2);
		server.addDailyGoalExternalEntry({ date: d1, minutes: 25, subject: "Mathematics", activity: "Restored exercises" });
		server.addDailyGoalCorrection({ date: d2, minutes: 10, note: "Retroactive adjustment" });
		server.mutateStudyModes({ action: "end_active_early", scheduleId: vacNow.active!.schedule.id });

		const afterRetroAndVac = server.getStudyStreakOverview();
		assert.equal(afterRetroAndVac.streak.currentStreak, 3);
		assert.equal(
			afterRetroAndVac.pendingCelebrations.some((c) => c.milestoneId === "streak:3"),
			false,
			"Vacation and retroactive correction must NEVER trigger a duplicate congratulation for streak:3",
		);
	});

	it("validates settings/custom milestones strictly, shows remaining progress, and preserves rules + celebrated milestones across V2 backup merge", async () => {
		// Reject invalid rules and custom milestones
		assert.throws(() => server.mutateStudyStreak({ action: "update_rules", rules: { minMinutesPerDay: 0 } }));
		assert.throws(() => server.mutateStudyStreak({ action: "update_rules", rules: { targetDaysPerWeek: 8 } }));
		assert.throws(() => server.mutateStudyStreak({ action: "update_rules", rules: { restWeekdays: [9] } }));
		assert.throws(() =>
			server.mutateStudyStreak({
				action: "add_custom_milestone",
				title: ",,,",
				category: "endurance",
				metric: "active_days",
				target: 10,
			}),
		);
		assert.throws(() =>
			server.mutateStudyStreak({
				action: "add_custom_milestone",
				title: "Math 50h",
				category: "subject_knowledge",
				metric: "subject_hours",
				target: 50,
			}),
			"subject_hours custom milestone requires a valid subject",
		);

		// Configure custom rules (disable animations) + add custom milestone
		server.mutateStudyStreak({
			action: "update_rules",
			rules: {
				minMinutesPerDay: 15,
				restWeekdays: [6],
				animationsEnabled: false,
				celebrationsEnabled: true,
			},
		});
		const withCustom = server.mutateStudyStreak({
			action: "add_custom_milestone",
			title: "10 hours of Physics",
			category: "subject_knowledge",
			metric: "subject_hours",
			target: 10,
			subject: "Physics",
		});
		const customItem = withCustom.milestones.find((m) => m.isCustom && m.title === "10 hours of Physics");
		assert.ok(customItem);
		assert.equal(customItem.target, 10);
		assert.equal(customItem.remaining, 10);
		assert.equal(customItem.achieved, false);

		// Log 2 hours of Physics -> remaining drops from 10 to 8
		const today = core.toDateKey(new Date());
		server.addDailyGoalExternalEntry({ date: today, minutes: 120, subject: "Physics", activity: "Mechanics sheet" });
		const after2h = server.getStudyStreakOverview();
		const updatedCustom = after2h.milestones.find((m) => m.id === customItem.id)!;
		assert.equal(updatedCustom.current, 2);
		assert.equal(updatedCustom.remaining, 8);

		// Also add a 1-day custom milestone, reach it, and dismiss its celebration before V2 backup
		const fast = server.mutateStudyStreak({
			action: "add_custom_milestone",
			title: "First active day",
			category: "endurance",
			metric: "active_days",
			target: 1,
		});
		const fastMilestone = fast.milestones.find((m) => m.title === "First active day")!;
		assert.equal(fastMilestone.achieved, true);
		server.mutateStudyStreak({ action: "dismiss_celebration", milestoneId: fastMilestone.id });

		const backup = await server.createBackupSnapshotV2Async({ dataDir, reason: "manual", includeLibrary: false });
		assert.ok(backup.id);

		// Delete study_streak from SQLite to prove genuine V2 backup merge recovery
		withAppTransaction((db) => {
			db.prepare("DELETE FROM kv_state WHERE key = ?").run(STUDY_STREAK_KV_KEY);
		});
		assert.equal(server.getStudyStreakOverview().state.customMilestones.length, 0);

		const restored = await server.restoreBackupSnapshotV2Async({ id: backup.id, dataDir, mode: "merge" });
		assert.equal(restored.dryRun, false);

		const afterRestore = server.getStudyStreakOverview();
		assert.equal(afterRestore.state.rules.minMinutesPerDay, 15);
		assert.equal(afterRestore.state.rules.animationsEnabled, false);
		assert.deepEqual(afterRestore.state.rules.restWeekdays, [6]);
		assert.ok(afterRestore.state.customMilestones.some((m) => m.title === "10 hours of Physics"));
		assert.equal(
			afterRestore.pendingCelebrations.some((c) => c.milestoneId === fastMilestone.id),
			false,
			"Dismissed celebration must survive V2 backup merge without firing again",
		);
	});

	it("guards against prototype keys, computes exact non-overlapping/midnight/non-future subject hours, enforces minMinutes with requireDailyGoal, prevents un-dismissed re-celebration on drop/restore, preserves all custom milestones on V2 merge, and validates strictly", async () => {
		const today = core.toDateKey(new Date());

		// Finding 1 (P1): dismiss_celebration with inherited Object.prototype key ("constructor") must reject and never corrupt V2 backup
		assert.throws(
			() => server.mutateStudyStreak({ action: "dismiss_celebration", milestoneId: "constructor" }),
			"Inherited prototype property 'constructor' must be rejected by dismiss_celebration",
		);
		const safeBackup = await server.createBackupSnapshotV2Async({ dataDir, reason: "manual", includeLibrary: false });
		const dryRun = await server.restoreBackupSnapshotV2Async({ id: safeBackup.id, dataDir, mode: "merge", dryRun: true });
		assert.equal(dryRun.dryRun, true);

		// Finding 2 (P1):
		// 2a: Two identical timed external Physics entries (11:00–11:30) -> 30 subject minutes (not 60)
		server.addDailyGoalExternalEntry({ date: today, startTime: "11:00", minutes: 30, subject: "Physics", activity: "Sheet A" });
		server.addDailyGoalExternalEntry({ date: today, startTime: "11:00", minutes: 30, subject: "Physics", activity: "Sheet B" });
		// 2b: Mathematics timer crossing midnight (23:30 yesterday -> 00:30 today) -> 60 subject minutes (not 30)
		const yesterday = core.addDailyGoalDays(today, -1);
		const startMidnight = new Date(`${yesterday}T23:30:00`);
		const endMidnight = new Date(startMidnight.getTime() + 60 * 60_000);
		server.startDailyGoalTimer({ subject: "Mathematics", activity: "Late study" }, startMidnight);
		server.stopDailyGoalTimer(endMidnight);
		// 2c: 600 external minutes dated in 2030 must NOT count today or trigger a 10h milestone
		server.addDailyGoalExternalEntry({ date: "2030-05-01", minutes: 600, subject: "Chemistry", activity: "Future plan" });

		const metricsView = server.getStudyStreakOverview();
		assert.equal(metricsView.metrics.subjectMinutes["Physics"], 30, "Overlapping timed external entries must not double-count subject minutes");
		assert.equal(metricsView.metrics.subjectMinutes["Mathematics"], 60, "Midnight-crossing timer must count full 60 minutes across both days");
		assert.equal(metricsView.metrics.subjectMinutes["Chemistry"] ?? 0, 0, "Future-dated 2030 entries must not count today");
		assert.equal(
			metricsView.pendingCelebrations.some((c) => c.milestoneId === "subject_hours:chemistry:10"),
			false,
			"Future-dated 2030 entries must not trigger a 10h congratulation today",
		);

		// Finding 3 (P2): requireDailyGoal=true must STILL enforce minMinutesPerDay
		const streakBoth = core.computeStudyStreak({
			days: [
				{ date: "2027-01-01", totalMinutes: 10, internalMinutes: 10, externalMinutes: 0, goalMinutes: 10, goalReached: true, practiceSolved: 0, flashcardReviews: 0 },
			],
			rules: {
				...core.createDefaultStudyStreakRules(),
				minMinutesPerDay: 30,
				requireDailyGoal: true,
			},
			studyModes: core.createDefaultStudyModesState("2027-01-01T00:00:00.000Z"),
			today: "2027-01-01",
		});
		assert.equal(streakBoth.currentStreak, 0, "10 min meeting a 10-min goal must not qualify when minMinutesPerDay is 30");

		// Finding 4 (P2): Un-dismissed celebration that drops below threshold on delete/edit must NOT re-appear on re-add
		resetAll();
		const m1h = server.mutateStudyStreak({
			action: "add_custom_milestone",
			title: "1 hour Biology",
			category: "subject_knowledge",
			metric: "subject_hours",
			target: 1,
			subject: "Biology",
		});
		const bioId = m1h.milestones.find((m) => m.title === "1 hour Biology")!.id;
		const addedBio = server.addDailyGoalExternalEntry({ date: today, minutes: 60, subject: "Biology", activity: "Reading" });
		const bioEntry = addedBio.entries.find((e) => e.kind === "external" && e.subject === "Biology")!;
		// Banner visible once (not dismissed)
		assert.equal(server.getStudyStreakOverview().pendingCelebrations.some((c) => c.milestoneId === bioId), true);
		// Delete entry -> drops below 1h -> disappears
		server.deleteDailyGoalEntry(bioEntry.id);
		assert.equal(server.getStudyStreakOverview().pendingCelebrations.some((c) => c.milestoneId === bioId), false);
		// Re-add entry -> must NOT re-appear as a duplicate congratulation
		server.addDailyGoalExternalEntry({ date: today, minutes: 60, subject: "Biology", activity: "Re-added" });
		assert.equal(
			server.getStudyStreakOverview().pendingCelebrations.some((c) => c.milestoneId === bioId),
			false,
			"Un-dismissed celebration that disappeared on edit must never re-appear as a duplicate",
		);

		// Also verify built-in dynamic subject_hours milestone (which disappears from milestones list at 0 min!)
		resetAll();
		const added600 = server.addDailyGoalExternalEntry({ date: today, minutes: 600, subject: "Biology", activity: "Deep dive" });
		const bio600 = added600.entries.find((e) => e.kind === "external" && e.subject === "Biology")!;
		assert.equal(
			server.getStudyStreakOverview().pendingCelebrations.some((c) => c.milestoneId === "subject_hours:biology:10"),
			true,
		);
		server.deleteDailyGoalEntry(bio600.id);
		assert.equal(
			server.getStudyStreakOverview().pendingCelebrations.some((c) => c.milestoneId === "subject_hours:biology:10"),
			false,
		);
		server.addDailyGoalExternalEntry({ date: today, minutes: 600, subject: "Biology", activity: "Re-added deep dive" });
		assert.equal(
			server.getStudyStreakOverview().pendingCelebrations.some((c) => c.milestoneId === "subject_hours:biology:10"),
			false,
			"Built-in dynamic subject_hours celebration must never re-appear after dropping to 0 min and re-adding",
		);

		// Finding 5 (P2): V2 merge of 30 local + 1 incoming custom milestones must preserve ALL 31 without silent drop
		const baseState = core.createDefaultStudyStreakState("2027-01-01T10:00:00.000Z");
		const local30 = Array.from({ length: 30 }, (_, i) => ({
			id: `cm_local_${i}`,
			title: `Local goal ${i + 1}`,
			category: "endurance" as const,
			metric: "active_days" as const,
			target: i + 1,
			createdAt: "2027-01-01T10:00:00.000Z",
		}));
		const merged31 = core.mergeStudyStreakStates(
			{ ...baseState, customMilestones: local30 },
			{
				...baseState,
				updatedAt: "2027-01-02T10:00:00.000Z",
				customMilestones: [
					{
						id: "cm_incoming_31",
						title: "Incoming goal 31",
						category: "endurance",
						metric: "active_days",
						target: 99,
						createdAt: "2027-01-02T10:00:00.000Z",
					},
				],
			},
		);
		assert.equal(merged31.customMilestones.length, 31, "V2 merge must preserve all 31 distinct custom milestones");
		assert.equal(core.parseStudyStreakState(merged31).ok, true, "Merged 31 custom milestones must pass V2 parser validation");

		// Finding 7 (P2): Unknown rule keys (both API and parser) and non-ISO timestamps must be rejected strictly
		assert.throws(
			() => server.mutateStudyStreak({ action: "update_rules", rules: { minMinutesPerDays: 45 } }),
			"Unknown rule key 'minMinutesPerDays' must be rejected instead of silently ignored",
		);
		assert.equal(
			core.parseStudyStreakRules({ ...core.createDefaultStudyStreakRules(), minMinutesPerDays: 45 }).ok,
			false,
			"parseStudyStreakRules must reject extra unknown keys like minMinutesPerDays",
		);
		assert.equal(
			core.parseStudyStreakRules({ "": 1, ...core.createDefaultStudyStreakRules(), minMinutesPerDays: 45 }).ok,
			false,
			"parseStudyStreakRules must reject empty-string extra keys",
		);
		assert.equal(
			core.parseCustomActivityMilestone({
				"": 1,
				id: "cm_1",
				title: "Valid",
				category: "endurance",
				metric: "active_days",
				target: 5,
				createdAt: "2027-01-01T10:00:00.000Z",
				extra: true,
			}).ok,
			false,
			"parseCustomActivityMilestone must reject empty-string extra keys",
		);
		assert.equal(
			core.parseStudyStreakState({ "": 1, ...baseState, extra: true }).ok,
			false,
			"parseStudyStreakState must reject empty-string extra keys",
		);
		assert.equal(
			core.parseStudyStreakState({
				...baseState,
				celebratedMilestones: {
					"streak:3": { "": 1, reachedAt: "2027-01-01T10:00:00.000Z", extra: true },
				},
			}).ok,
			false,
			"parseStudyStreakState must reject empty-string extra keys inside celebratedMilestones",
		);
		const badTimestamp = core.parseStudyStreakState({
			...baseState,
			celebratedMilestones: { "streak:3": { reachedAt: "1/2/2026" } },
		});
		assert.equal(badTimestamp.ok, false, "Non-ISO timestamp '1/2/2026' must be rejected by parseStudyStreakState");
	});
});
