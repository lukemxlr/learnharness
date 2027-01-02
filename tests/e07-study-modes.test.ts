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
		// Reject invalid inputs: punctuation-only priority subject, inverted dates, deleting built-in template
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
});
