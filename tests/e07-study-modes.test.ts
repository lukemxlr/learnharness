import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-e07-"));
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
const { stores } = await import("../src/server/stores.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(tempRoot, { recursive: true, force: true });
});

function resetStudyModes() {
	withAppTransaction((db) => {
		db.prepare("DELETE FROM kv_state WHERE key = 'study_modes'").run();
	});
}

describe("E07 study modes core scheduling, recurrence, exceptions, and overlays", () => {
	it("resolves built-in templates, custom weekly recurrence, date exceptions, and auto-restores normal after expiry", () => {
		const base = core.createDefaultStudyModesState("2026-12-01T10:00:00.000Z");
		assert.ok(base.modes.some((m) => m.id === "normal"));
		assert.ok(base.modes.some((m) => m.id === "vacation" && m.pauseStreak && m.dailyGoalMode === "paused"));
		assert.ok(base.modes.some((m) => m.id === "exam_sprint" && m.mockExams === "prioritize"));

		const customMode: import("../src/core/index.ts").StudyMode = {
			id: "custom_weekend",
			name: "Weekend Light",
			templateKind: "custom",
			dailyGoalMode: "custom",
			dailyGoalMinutes: 15,
			pauseStreak: false,
			reviews: "normal",
			newTopics: "paused",
			reminders: "reduced",
			prioritySubjects: [],
			priorityGoalIds: [],
			mockExams: "paused",
		};
		const state: import("../src/core/index.ts").StudyModesState = {
			...base,
			modes: [...base.modes, customMode],
			schedules: [
				{
					id: "sch_weekly",
					modeId: "custom_weekend",
					kind: "weekly",
					startDate: "2026-12-01",
					weekdays: [5, 6], // Saturday, Sunday
					excludedDates: ["2026-12-12"], // Saturday exception
					status: "active",
					createdAt: "2026-12-01T10:00:00.000Z",
					updatedAt: "2026-12-01T10:00:00.000Z",
				},
				{
					id: "sch_vac",
					modeId: "vacation",
					kind: "range",
					startDate: "2026-12-20",
					endDate: "2026-12-24",
					excludedDates: ["2026-12-22"],
					status: "active",
					createdAt: "2026-12-01T11:00:00.000Z",
					updatedAt: "2026-12-01T11:00:00.000Z",
				},
			],
		};

		// 2026-12-05 is Saturday -> Weekend Light active
		assert.equal(core.resolveActiveStudyMode(state, "2026-12-05")?.mode.id, "custom_weekend");
		// 2026-12-07 is Monday -> Normal (null)
		assert.equal(core.resolveActiveStudyMode(state, "2026-12-07"), null);
		// 2026-12-12 is Saturday but excluded -> Normal (null)
		assert.equal(core.resolveActiveStudyMode(state, "2026-12-12"), null);
		// 2026-12-20 is Sunday AND inside Vacation range -> range takes precedence over weekly
		assert.equal(core.resolveActiveStudyMode(state, "2026-12-20")?.mode.id, "vacation");
		// 2026-12-22 is Tuesday AND excluded from Vacation -> Normal (null)
		assert.equal(core.resolveActiveStudyMode(state, "2026-12-22"), null);
		// 2026-12-25 is day after Vacation endDate -> automatically normal again!
		assert.equal(core.resolveActiveStudyMode(state, "2026-12-25"), null);
		// isDatePausedByStudyMode accurately flags vacation days (excluding exception)
		assert.equal(core.isDatePausedByStudyMode(state, "2026-12-21"), true);
		assert.equal(core.isDatePausedByStudyMode(state, "2026-12-22"), false);
		assert.equal(core.isDatePausedByStudyMode(state, "2026-12-25"), false);
	});

	it("computes upcoming pause wrap-up suggestions (only >= 3 days) and post-pause re-entry with quick review and multi-day plan", () => {
		const base = core.createDefaultStudyModesState("2026-12-01T10:00:00.000Z");
		const shortBreak: import("../src/core/index.ts").StudyModesState = {
			...base,
			schedules: [
				{
					id: "sch_short",
					modeId: "vacation",
					kind: "range",
					startDate: "2026-12-10",
					endDate: "2026-12-11", // 2 days only
					excludedDates: [],
					status: "active",
					createdAt: "2026-12-01T10:00:00.000Z",
					updatedAt: "2026-12-01T10:00:00.000Z",
				},
			],
		};
		assert.equal(core.computeUpcomingPausePrep(shortBreak, "2026-12-08", [], [], []), null, "2-day break should not trigger long-pause prep");

		const longBreak: import("../src/core/index.ts").StudyModesState = {
			...base,
			schedules: [
				{
					id: "sch_long",
					modeId: "vacation",
					kind: "range",
					startDate: "2026-12-10",
					endDate: "2026-12-14", // 5 days
					excludedDates: [],
					status: "active",
					createdAt: "2026-12-01T10:00:00.000Z",
					updatedAt: "2026-12-01T10:00:00.000Z",
				},
			],
		};
		const pool: import("../src/core/index.ts").ReviewPool = {
			topics: [
				{
					title: "Integrals",
					subject: "Mathematics",
					competencyIds: ["c_int"],
					reason: "Due for refresh",
					error: false,
					hiddenWatchpointIds: [],
				},
				{
					title: "Kinematics",
					subject: "Physics",
					competencyIds: ["c_kin"],
					reason: "Open error confirmation",
					error: true,
					hiddenWatchpointIds: [],
				},
			],
			cards: ["card_1", "card_2", "card_3", "card_4"],
			cardGoals: [],
			checksByCard: {},
		};
		const prep = core.computeUpcomingPausePrep(
			longBreak,
			"2026-12-08",
			[],
			[
				{
					id: "c_int",
					subject: "Mathematics",
					topic: "Integrals",
					title: "Integration by parts",
					aliases: [],
					goalIds: [],
					roadmapNodeIds: [],
					createdAt: "2026-11-01T10:00:00.000Z",
					updatedAt: "2026-11-01T10:00:00.000Z",
					state: {
						competencyId: "c_int",
						masteryStatus: "provisional_independent",
						dueState: "blind_retest_due",
						independentProofCount: 1,
						totalEvidenceCount: 1,
						excludedEvidenceCount: 0,
						activeWatchpointCount: 0,
						explanation: "Due",
					},
				},
			],
			[],
		);
		assert.ok(prep, "5-day pause starting in 2 days should offer wrap-up prep");
		assert.equal(prep.pauseDays, 5);
		assert.ok(prep.items.length >= 1);

		// Day after long break ends (2026-12-15) -> post-pause re-entry with quick review + multi-day plan
		const reentry = core.computePostPauseReentry(longBreak, "2026-12-15", pool, [], 25);
		assert.ok(reentry);
		assert.equal(reentry.scheduleId, "sch_long");
		assert.equal(reentry.pauseDays, 5);
		assert.ok(reentry.quickReviewSteps.length >= 1);
		assert.ok(reentry.multiDayPlan.length >= 1);
		assert.equal(reentry.multiDayPlan[0]!.date, "2026-12-15");

		// Finding 2 (P1): corrupted built-in templateKind must be rejected by parseStudyModesState
		const corrupted = {
			...base,
			modes: base.modes.map((m) => (m.id === "vacation" ? { ...m, templateKind: "normal" } : m)),
		};
		assert.equal(core.parseStudyModesState(corrupted).ok, false, "Built-in vacation cannot change templateKind to normal");

		// Finding 3 (P1): weekly vacation (Mondays only Jan 4-10, 2027) = 1 actual paused day -> NO re-entry
		const weeklyMonVac: import("../src/core/index.ts").StudyModesState = {
			...base,
			schedules: [
				{
					id: "sch_mon_only",
					modeId: "vacation",
					kind: "weekly",
					startDate: "2027-01-04",
					endDate: "2027-01-10",
					weekdays: [0],
					excludedDates: [],
					status: "active",
					createdAt: "2027-01-01T10:00:00.000Z",
					updatedAt: "2027-01-01T10:00:00.000Z",
				},
			],
		};
		assert.equal(
			core.computePostPauseReentry(weeklyMonVac, "2027-01-11", pool, [], 25),
			null,
			"Weekly 1-day-per-week vacation must not trigger >=3-day re-entry",
		);

		// Finding 3 (P1): Jan 4-6 Vacation completely overridden by manual Exam phase -> 0 actual paused days -> NO prep, NO re-entry
		const overriddenVac: import("../src/core/index.ts").StudyModesState = {
			...base,
			schedules: [
				{
					id: "sch_vac_overridden",
					modeId: "vacation",
					kind: "range",
					startDate: "2027-01-04",
					endDate: "2027-01-06",
					excludedDates: [],
					status: "active",
					createdAt: "2027-01-01T10:00:00.000Z",
					updatedAt: "2027-01-01T10:00:00.000Z",
				},
				{
					id: "sch_manual_override",
					modeId: "exam_sprint",
					kind: "manual",
					startDate: "2027-01-04",
					endDate: "2027-01-06",
					excludedDates: [],
					status: "active",
					createdAt: "2027-01-02T10:00:00.000Z",
					updatedAt: "2027-01-02T10:00:00.000Z",
				},
			],
		};
		assert.equal(
			core.computeUpcomingPausePrep(overriddenVac, "2027-01-02", [], [], []),
			null,
			"Vacation completely overridden by Exam phase must not trigger pause prep",
		);
		assert.equal(
			core.computePostPauseReentry(overriddenVac, "2027-01-07", pool, [], 25),
			null,
			"Vacation completely overridden by Exam phase must not trigger re-entry",
		);
	});
});

describe("E07 server persistence, non-destructive overlays, rejection safety, and V2 backup", () => {
	beforeEach(() => {
		resetStudyModes();
		server.clearPersonalProfile("all");
	});

	it("rejecting an exam sprint proposal activates nothing, while accepting overlays settings and ending early restores normal values without touching evidence", () => {
		const today = core.toDateKey(new Date());
		const examDate = core.addDailyGoalDays(today, 7);

		// Baseline normal profile
		server.savePersonalProfile({
			...server.getPersonalProfile(),
			preferences: {
				dailyGoalMinutes: 35,
				explanationDepth: "detailed",
				hintStyle: "guided",
			},
		});
		server.changeTutorContext({ action: "share", enabled: true });

		// Create an active exam 7 days away
		const goal = server.createGoal({
			kind: "exam",
			title: "Physics Midterm",
			subject: "Physics",
			examDate,
			topics: ["Kinematics", "Forces"],
		});

		const beforeProposal = server.getStudyModesOverview();
		assert.equal(beforeProposal.active, null);
		assert.equal(beforeProposal.examSprintProposal?.goalId, goal.id);

		// Reject exam sprint proposal -> activates NOTHING!
		const afterReject = server.mutateStudyModes({
			action: "dismiss_exam_proposal",
			goalId: goal.id,
			examDate,
		});
		assert.equal(afterReject.active, null);
		assert.equal(afterReject.examSprintProposal, null);
		assert.equal(server.getDailyLearningTime({ date: today }).goalMinutes, 35);
		assert.equal(server.getPersonalProfile().preferences.explanationDepth, "detailed");

		// Now explicitly accept exam sprint proposal with custom 60 min daily goal
		const afterAccept = server.mutateStudyModes({
			action: "accept_exam_proposal",
			goalId: goal.id,
			startDate: today,
			endDate: examDate,
			dailyGoalMinutes: 60,
		});
		assert.equal(afterAccept.active?.mode.id, "exam_sprint");
		assert.equal(server.getDailyLearningTime({ date: today }).goalMinutes, 60, "Active exam sprint must overlay daily goal");
		assert.equal(
			server.getPersonalProfile().preferences.dailyGoalMinutes,
			35,
			"Saved normal profile daily goal must NOT be overwritten",
		);
		assert.equal(
			server.getPersonalProfile().preferences.explanationDepth,
			"detailed",
			"Saved normal explanation depth must NOT be overwritten",
		);

		// Temporary teaching preferences reach tutor context while active (under C03 share=true)
		const chat = stores.chatStore.createChat("Physics Review", "practice", { subject: "Physics" });
		const activeBrief = server.buildTutorMemoryBriefForChat(chat) ?? "";
		assert.match(activeBrief, /concise/i, "Exam sprint temporary concise preference should overlay tutor context while active");

		// End early -> normal daily goal & normal tutor preferences restored immediately!
		const afterEnd = server.mutateStudyModes({
			action: "end_active_early",
			scheduleId: afterAccept.active!.schedule.id,
		});
		assert.equal(afterEnd.active, null);
		assert.equal(server.getDailyLearningTime({ date: today }).goalMinutes, 35, "Ending early must restore normal daily goal");
		const restoredBrief = server.buildTutorMemoryBriefForChat(chat) ?? "";
		assert.match(restoredBrief, /detailed/i, "Ending early must restore normal explanation depth in tutor context");
		assert.doesNotMatch(restoredBrief, /concise/i);
	});

	it("validates strictly and preserves study_modes across V2 backup export and merge restore", async () => {
		// Reject invalid inputs: punctuation-only priority subject, inverted dates, deleting built-in template, non-string endDate (Finding 7)
		assert.throws(() =>
			server.mutateStudyModes({
				action: "activate_now",
				modeId: "vacation",
				endDate: 123,
			}),
			"Non-string endDate must be rejected instead of silently creating an indefinite activation",
		);
		assert.throws(() =>
			server.mutateStudyModes({
				action: "save_mode",
				mode: {
					id: "custom_bad",
					name: "Bad",
					templateKind: "custom",
					dailyGoalMode: "inherit",
					pauseStreak: false,
					reviews: "normal",
					newTopics: "normal",
					reminders: "normal",
					prioritySubjects: [",,,"],
					priorityGoalIds: [],
					mockExams: "normal",
				},
			}),
		);
		assert.throws(() =>
			server.mutateStudyModes({
				action: "schedule_mode",
				modeId: "vacation",
				kind: "range",
				startDate: "2026-12-20",
				endDate: "2026-12-10",
				excludedDates: [],
			}),
		);
		assert.throws(() => server.mutateStudyModes({ action: "delete_mode", modeId: "vacation" }));

		// Save custom mode + scheduled vacation with exception date
		server.mutateStudyModes({
			action: "save_mode",
			mode: {
				id: "custom_calm",
				name: "Calm Sundays",
				templateKind: "custom",
				dailyGoalMode: "custom",
				dailyGoalMinutes: 20,
				pauseStreak: false,
				reviews: "normal",
				newTopics: "paused",
				reminders: "reduced",
				prioritySubjects: ["Mathematics"],
				priorityGoalIds: [],
				mockExams: "paused",
			},
		});
		server.mutateStudyModes({
			action: "schedule_mode",
			modeId: "vacation",
			kind: "range",
			startDate: "2027-03-01",
			endDate: "2027-03-07",
			excludedDates: ["2027-03-04"],
		});

		const backup = await server.createBackupSnapshotV2Async({ dataDir, reason: "manual", includeLibrary: false });
		assert.ok(backup.id);

		// Actually delete study_modes from SQLite before merge-restore to genuinely prove recovery
		resetStudyModes();
		assert.equal(server.getStudyModesState().schedules.length, 0);
		assert.equal(server.getStudyModesState().modes.some((m) => m.id === "custom_calm"), false);

		const restored = await server.restoreBackupSnapshotV2Async({ id: backup.id, dataDir, mode: "merge" });
		assert.equal(restored.dryRun, false);
		const afterRestore = server.getStudyModesState();
		assert.ok(afterRestore.modes.some((m) => m.id === "custom_calm" && m.dailyGoalMinutes === 20));
		assert.ok(afterRestore.schedules.some((s) => s.modeId === "vacation" && s.excludedDates.includes("2027-03-04")));
	});

	it("preserves normal daily goal across D04 weekly plan accept during Vacation, respects paused days in D04, projects multi-day series per date, and never locks out after 60 cancelled schedules", () => {
		const today = core.toDateKey(new Date());
		const tomorrow = core.addDailyGoalDays(today, 1);
		const yesterday = core.addDailyGoalDays(today, -1);

		// Finding 1 (P1) + Finding 6 (D04 paused days):
		server.savePersonalProfile({
			...server.getPersonalProfile(),
			preferences: { dailyGoalMinutes: 35 },
		});
		const activated = server.mutateStudyModes({ action: "activate_now", modeId: "vacation" });
		assert.equal(activated.active?.mode.id, "vacation");

		const week = server.getWeek();
		const settings = {
			availability: [60, 60, 60, 60, 60, 60, 60],
			daysOff: [],
			unit: 25,
			review: 10,
			mock: 0,
			deadlines: [],
		};
		const planned = core.planWeek(settings, week.goals, week.today, week.target, week.learned, week.modeOverrides);
		assert.equal(planned.days[0]!.available, 0, "Active vacation day must appear as day off in D04 planWeek");
		const status = server.changeWeek({
			action: "accept",
			revision: week.revision,
			today: week.today,
			previousTarget: week.target,
			target: week.target,
			settings,
			units: planned.units,
		});
		assert.equal(status, 200);

		server.mutateStudyModes({ action: "end_active_early", scheduleId: activated.active!.schedule.id });
		assert.equal(
			server.getPersonalProfile().preferences.dailyGoalMinutes,
			35,
			"Accepting D04 weekly plan during Vacation must NEVER overwrite normal daily goal",
		);
		assert.equal(server.getDailyLearningTime({ date: today }).goalMinutes, 35);

		// Finding 5 (P2): multi-day series applies mode overlay per date, not today's overlay to all dates
		server.clearPersonalProfile("all");
		const examToday = server.mutateStudyModes({
			action: "activate_now",
			modeId: "exam_sprint",
			endDate: today,
		});
		assert.equal(examToday.active?.mode.id, "exam_sprint");
		const series = server.getDailyLearningTimeSeries({ from: yesterday, to: tomorrow });
		assert.equal(series.length, 3);
		assert.equal(series[0]!.goalMinutes, null, "Yesterday must not receive today's temporary Exam phase goal");
		assert.equal(series[1]!.goalMinutes, 60, "Today receives active Exam phase 60 min goal");
		assert.equal(series[2]!.goalMinutes, null, "Tomorrow (after endDate) must return null, matching single-day projection");
		server.mutateStudyModes({ action: "end_active_early", scheduleId: examToday.active!.schedule.id });

		// Finding 4 (P1): 60+ cancelled schedules must NOT permanently lock out further activations
		for (let i = 0; i < 65; i++) {
			const res = server.mutateStudyModes({
				action: "schedule_mode",
				modeId: "vacation",
				kind: "range",
				startDate: "2028-01-01",
				endDate: "2028-01-03",
				excludedDates: [],
			});
			const newest = res.state.schedules.at(-1)!;
			server.mutateStudyModes({ action: "cancel_schedule", scheduleId: newest.id });
		}
		const afterManyCancels = server.mutateStudyModes({ action: "activate_now", modeId: "vacation" });
		assert.equal(afterManyCancels.active?.mode.id, "vacation", "Cancelled schedules must never lock out new activations");
	});

	it("allows customizing and resetting the Normal template, enforces reminders/reviewTypes, and rejects corrupted built-in templateKind via save_mode", () => {
		const today = core.toDateKey(new Date());

		// Built-in templateKind mismatch must be rejected on save_mode too
		assert.throws(() =>
			server.mutateStudyModes({
				action: "save_mode",
				mode: {
					id: "vacation",
					name: "Vacation",
					templateKind: "normal",
					dailyGoalMode: "paused",
					pauseStreak: true,
					reviews: "paused",
					newTopics: "paused",
					reminders: "off",
					prioritySubjects: [],
					priorityGoalIds: [],
					mockExams: "paused",
				},
			}),
		);

		// Customize Normal mode: reminders="reduced", reviewTypes=["Errors"], dailyGoalMode="custom" (45 min)
		server.mutateStudyModes({
			action: "save_mode",
			mode: {
				id: "normal",
				name: "Normal",
				templateKind: "normal",
				dailyGoalMode: "custom",
				dailyGoalMinutes: 45,
				pauseStreak: false,
				reviews: "normal",
				newTopics: "normal",
				reminders: "reduced",
				prioritySubjects: [],
				priorityGoalIds: [],
				mockExams: "normal",
				reviewTypes: ["Errors"],
			},
		});

		const effective = core.resolveEffectiveStudyMode(server.getStudyModesState(), today);
		assert.equal(effective?.mode.id, "normal");
		assert.deepEqual(effective?.mode.reviewTypes, ["Errors"]);
		assert.equal(server.getDailyLearningTime({ date: today }).goalMinutes, 45);
		assert.equal(server.getWeek().modeOverrides?.dayTargets?.[today], 45);

		const sampleRecs = {
			"10": [],
			"25": [
				{
					id: "r1",
					kind: "blind_retest" as const,
					title: "Retest A",
					reason: "Due",
					estimatedMinutes: 10,
					priorityScore: 90,
					launch: { type: "navigate" as const, href: "/memory" },
				},
				{
					id: "r2",
					kind: "roadmap_node" as const,
					title: "Topic B",
					reason: "Next",
					estimatedMinutes: 15,
					priorityScore: 70,
					launch: { type: "navigate" as const, href: "/exams" },
				},
			],
			"45": [],
			"60": [],
			"90": [],
			unlimited: [],
		};
		const reducedRecs = core.applyModeToRecommendations(sampleRecs, effective);
		assert.equal(reducedRecs["25"]?.length, 1, "reminders='reduced' should cap proactive suggestions to top 1");

		// reminders="off" suppresses proactive suggestions completely
		server.mutateStudyModes({
			action: "save_mode",
			mode: {
				...effective!.mode,
				reminders: "off",
			},
		});
		const offEffective = core.resolveEffectiveStudyMode(server.getStudyModesState(), today);
		assert.equal(core.applyModeToRecommendations(sampleRecs, offEffective)["25"]?.length, 0);

		// Reset Normal restores defaults
		server.mutateStudyModes({ action: "reset_template", modeId: "normal" });
		const resetEffective = core.resolveEffectiveStudyMode(server.getStudyModesState(), today);
		assert.equal(resetEffective?.mode.reminders, "normal");
		assert.equal(resetEffective?.mode.reviewTypes, undefined);
		assert.equal(resetEffective?.mode.dailyGoalMode, "inherit");
	});

	it("preserves historical overrides across future scheduling, does not resurrect expired pauses on later activations, honors custom Vacation daily goals in D04, and validates activate_now for normal", () => {
		// Counterexample 1 (P1): Vacation Dec 1–12 + manual Exam phase Dec 1–10; scheduling a future Vacation on Dec 18
		// must NOT prune Exam phase and distort Dec 5 daily goal or trigger a false 12-day re-entry.
		const dec01 = new Date("2026-12-01T10:00:00.000Z");
		const dec18 = new Date("2026-12-18T10:00:00.000Z");
		server.mutateStudyModes(
			{
				action: "schedule_mode",
				modeId: "vacation",
				kind: "range",
				startDate: "2026-12-01",
				endDate: "2026-12-12",
				excludedDates: [],
			},
			dec01,
		);
		server.mutateStudyModes(
			{
				action: "activate_now",
				modeId: "exam_sprint",
				endDate: "2026-12-10",
			},
			dec01,
		);
		assert.equal(server.getDailyLearningTime({ date: "2026-12-05", now: dec18 }).goalMinutes, 60);

		const afterFutureSched = server.mutateStudyModes(
			{
				action: "schedule_mode",
				modeId: "vacation",
				kind: "range",
				startDate: "2027-01-10",
				endDate: "2027-01-15",
				excludedDates: [],
			},
			dec18,
		);
		assert.equal(afterFutureSched.reentry, null, "Only 2 days (Dec 11–12) were actually paused, so no re-entry");
		assert.equal(
			server.getDailyLearningTime({ date: "2026-12-05", now: dec18 }).goalMinutes,
			60,
			"Historical Dec 5 daily goal must remain 60 min after scheduling a future Vacation",
		);

		// Counterexample 2 (P1): Expired manual Vacation Dec 1–4; activating Exam phase on Dec 20 must NOT
		// overwrite its end date to Dec 20 and falsely resurrect a 4-day re-entry.
		resetStudyModes();
		const dec20 = new Date("2026-12-20T10:00:00.000Z");
		server.mutateStudyModes(
			{
				action: "activate_now",
				modeId: "vacation",
				endDate: "2026-12-04",
			},
			dec01,
		);
		assert.equal(server.getStudyModesOverview(dec20).reentry, null);
		const afterLateExam = server.mutateStudyModes(
			{
				action: "activate_now",
				modeId: "exam_sprint",
				endDate: "2026-12-28",
			},
			dec20,
		);
		assert.equal(
			afterLateExam.reentry,
			null,
			"Activating Exam phase on Dec 20 must not resurrect an expired Dec 1–4 Vacation as re-entry",
		);

		// Counterexample 3 (P2): Customizing Vacation to 30 min/day must carry 30 min into D04 (not pause all 7 days)
		resetStudyModes();
		const today = core.toDateKey(new Date());
		server.mutateStudyModes({
			action: "save_mode",
			mode: {
				id: "vacation",
				name: "Vacation",
				templateKind: "vacation",
				dailyGoalMode: "custom",
				dailyGoalMinutes: 30,
				pauseStreak: true,
				reviews: "paused",
				newTopics: "paused",
				reminders: "off",
				prioritySubjects: [],
				priorityGoalIds: [],
				mockExams: "paused",
			},
		});
		server.mutateStudyModes({ action: "activate_now", modeId: "vacation" });
		assert.equal(server.getDailyLearningTime({ date: today }).goalMinutes, 30);
		const week = server.getWeek();
		assert.equal(week.modeOverrides?.pausedDays, undefined, "Custom 30 min Vacation must not mark all 7 days as paused in D04");
		assert.equal(week.modeOverrides?.dayTargets?.[today], 30, "D04 must receive Vacation's custom 30 min daily goal");

		// Counterexample 4 (P2): activate_now with modeId="normal" must still validate/reject invalid extra fields (incl. null / "")
		for (const badPayload of [
			{ action: "activate_now", modeId: "normal", endDate: 123 },
			{ action: "activate_now", modeId: "normal", endDate: null },
			{ action: "activate_now", modeId: "normal", endDate: "" },
			{ action: "activate_now", modeId: "normal", linkedGoalId: "" },
		]) {
			assert.throws(
				() => server.mutateStudyModes(badPayload),
				`activate_now for normal with ${JSON.stringify(badPayload)} must throw and leave active Vacation untouched`,
			);
		}
		assert.equal(server.getActiveStudyMode()?.mode.id, "vacation");

		// Counterexample 5 (P1): 60 schedules (historical Exam Dec 1–10 + Vacation Dec 1–12 + 58 future schedules)
		// Adding a 61st schedule on Dec 18 must NEVER prune Exam Dec 1–10 alone and corrupt Dec 5 or Dec 18 re-entry.
		resetStudyModes();
		server.mutateStudyModes({ action: "activate_now", modeId: "exam_sprint", endDate: "2026-12-10" }, dec01);
		server.mutateStudyModes(
			{
				action: "schedule_mode",
				modeId: "vacation",
				kind: "range",
				startDate: "2026-12-01",
				endDate: "2026-12-12",
				excludedDates: [],
			},
			dec01,
		);
		for (let i = 0; i < 58; i++) {
			const start = core.addDailyGoalDays("2027-02-01", i * 3);
			const end = core.addDailyGoalDays(start, 1);
			server.mutateStudyModes(
				{ action: "schedule_mode", modeId: "vacation", kind: "range", startDate: start, endDate: end, excludedDates: [] },
				dec18,
			);
		}
		assert.throws(
			() =>
				server.mutateStudyModes(
					{ action: "schedule_mode", modeId: "vacation", kind: "range", startDate: "2028-06-01", endDate: "2028-06-02", excludedDates: [] },
					dec18,
				),
			"At 60 schedules with protected recent overlap cluster, adding a 61st must reject instead of corrupting Dec 5 / Dec 18",
		);
		assert.equal(server.getDailyLearningTime({ date: "2026-12-05", now: dec18 }).goalMinutes, 60);
		assert.equal(server.getStudyModesOverview(dec18).reentry, null);

		// Once past the re-entry window (Jan 20), adding a 61st future schedule prunes BOTH Dec 1–10 Exam and
		// Dec 1–12 Vacation atomically as one cluster (never leaving Vacation uncovered).
		const jan20 = new Date("2027-01-20T10:00:00.000Z");
		const afterAtomicPrune = server.mutateStudyModes(
			{ action: "schedule_mode", modeId: "vacation", kind: "range", startDate: "2028-06-01", endDate: "2028-06-02", excludedDates: [] },
			jan20,
		);
		assert.equal(afterAtomicPrune.state.schedules.length, 59, "Both overlapping Dec 2026 schedules pruned atomically");
		assert.equal(afterAtomicPrune.reentry, null);

		// 65 consecutive activations on the same day must never lock out (zero-effective-day schedules pruned immediately)
		resetStudyModes();
		for (let i = 0; i < 65; i++) {
			server.mutateStudyModes({ action: "activate_now", modeId: i % 2 === 0 ? "vacation" : "exam_sprint" }, jan20);
		}
		assert.equal(server.getActiveStudyMode(jan20)?.mode.id, "vacation");

		// Counterexample 6 (P1): end_active_early must reject ending a Vacation on an explicitly excluded date (Dec 5),
		// keeping Dec 6–12 intact.
		resetStudyModes();
		const dec05 = new Date("2026-12-05T10:00:00.000Z");
		const dec06 = new Date("2026-12-06T10:00:00.000Z");
		const vacWithExcl = server.mutateStudyModes(
			{
				action: "schedule_mode",
				modeId: "vacation",
				kind: "range",
				startDate: "2026-12-01",
				endDate: "2026-12-12",
				excludedDates: ["2026-12-05"],
			},
			dec01,
		);
		const vacId = vacWithExcl.state.schedules[0]!.id;
		assert.throws(
			() => server.mutateStudyModes({ action: "end_active_early", scheduleId: vacId }, dec05),
			"end_active_early must reject ending a Vacation on an excluded date",
		);
		assert.equal(server.getActiveStudyMode(dec06)?.mode.id, "vacation", "Dec 6–12 Vacation must remain intact");
	});
});
