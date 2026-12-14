import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { EvidenceEntry, EvidenceOutcome, PracticeRung } from "../src/core/contracts/learner.ts";

// Server modules capture the data dir at import, so this lives in its own file with a fresh profile.
test("a session launched from the calendar completes its task from its evidence, through the real routes", async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-adaptive-route-"));
	const env = process.env;
	const fetch = globalThis.fetch;
	process.env = { PATH: env.PATH, HOME: dir, NODE_ENV: "test", NODE_TEST_CONTEXT: env.NODE_TEST_CONTEXT,
		LH_DATA_DIR: dir, LH_AUTH_FILE: path.join(dir, "auth.json") };
	fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}");
	globalThis.fetch = async () => { throw new Error("Unexpected network request"); };
	const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
	const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
	const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
	const boot = bootstrapProfileStorage(dir);
	assert.ok(boot.ok);
	boot.lease.release();
	t.after(() => {
		closeAllAppDbs();
		releaseAllProfileLocks();
		process.env = env;
		globalThis.fetch = fetch;
		fs.rmSync(dir, { recursive: true, force: true });
	});
	const { createGoal, stores, analyzeStudyCourse, getStudyRecommendations, commitExamSimulationToMemory } = await import("../src/server/index.ts");
	const { calendarNextStep, completedTasks, slotOf } = await import("../src/core/goals/adaptive-schedule.ts");
	const { scheduleCalendar } = await import("../src/core/goals/study-priorities.ts");
	const { shiftDay } = await import("../src/core/goals/study-planner.ts");
	const calendarRoute = await import("../app/api/study-calendar/route.ts");
	const sessions = await import("../app/api/goals/[id]/sessions/route.ts");
	const simulations = await import("../app/api/exams/simulations/route.ts");
	type Settings = import("../src/core/goals/study-calendar.ts").StudyCalendarSettings;

	const today = new Date().toISOString().slice(0, 10);
	const goal = createGoal({ kind: "exam", title: "Final", subject: "Concurrency", topics: ["Monitores", "Semáforos", "Interbloqueo"],
		examDate: shiftDay(today, 20) });
	const [n1, n2, n3] = goal.nodes;
	const readCalendar = async () => (await (await calendarRoute.GET()).json()) as { settings: Settings; stored: boolean };
	const course = async () => (await analyzeStudyCourse(goal.id))!;
	const plan = async (settings: Settings, extra: Record<string, unknown> = {}) =>
		scheduleCalendar({ topics: (await course()).topics, start: today, settings, horizon: 30, ...extra });
	const launch = async (task: { id: string; mode: string; minutes: number; topic: { node: { id: string; title: string }; status: string } }) => {
		const res = await sessions.POST(new Request("http://localhost/", { method: "POST", body: JSON.stringify({
			nodeId: task.topic.node.id, mode: task.mode,
			plannedSession: { objective: "Learn it", passCriterion: "2 of 3", priorReview: [], sources: [] },
			calendarTask: { id: task.id, date: today, minutes: task.minutes, subject: "Concurrency", title: task.topic.node.title, status: task.topic.status },
		}) }), { params: Promise.resolve({ id: goal.id }) });
		assert.equal(res.status, 201, await res.clone().text());
		return (await res.json()) as { chatId: string; planId?: string };
	};
	let seq = 0;
	const record = (chatId: string, nodeId: string, competencyId: string, outcome: EvidenceOutcome, rung: PracticeRung | null = outcome === "solved" ? "R0" : "R3") => {
		seq++;
		const entry: EvidenceEntry = { id: `ev${seq}`, dedupeKey: `ev${seq}`, at: new Date(Date.now() + seq).toISOString(), sourceKind: "practice", chatId,
			goalId: goal.id, roadmapNodeId: nodeId, subject: "Concurrency", topic: "T", competencyIds: [competencyId], promptSummary: "Q",
			original: { outcome, rung, missClass: outcome === "incorrect" ? "execution" : null, verdict: "", gradingMethod: "ai_assessment" }, adjustments: [] };
		stores.learnerStore.appendEvidence(entry);
	};

	// One next step: with the real recommendation snapshot, the calendar's first session today is the dashboard's next step.
	const snapshot = getStudyRecommendations(new Date());
	const step = calendarNextStep(snapshot.recommendations["45"][0]);
	assert.ok(step, `the snapshot recommends a calendar session: ${JSON.stringify(snapshot.recommendations["45"][0])}`);
	const first = await plan((await readCalendar()).settings, { nextStep: step });
	assert.equal(first.nextStep!.first, true);
	assert.equal(first.days[0]!.tasks[0]!.topic.node.id, step.nodeId);

	// Launch the first lesson: linked, started, still pending.
	const lesson = first.days[0]!.tasks.find(x => x.topic.node.id === n1!.id && x.mode === "teach")!;
	const launched = await launch(lesson);
	assert.ok(launched.planId);
	const chat = stores.chatStore.getChat(launched.chatId)!;
	assert.equal(chat.learningContext?.plannedSession?.calendarTaskId, lesson.id, "the session knows its calendar task");
	let view = await readCalendar();
	const link = view.settings.links?.[lesson.id];
	assert.deepEqual([link?.kind, link?.id, link?.planId, link?.nodeId, link?.outcome], ["chat", launched.chatId, launched.planId, n1!.id, "started"]);
	assert.ok(!completedTasks(view.settings).has(lesson.id), "opening a session does not complete the task");

	// Independent answers on the topic's competency: passed, and the task is complete without a checkmark.
	const c1 = n1!.competencyIds[0]!;
	record(launched.chatId, n1!.id, c1, "solved");
	record(launched.chatId, n1!.id, c1, "solved");
	record(launched.chatId, n1!.id, c1, "incorrect", null);
	view = await readCalendar();
	assert.equal(view.settings.links![lesson.id]!.outcome, "passed");
	assert.equal(view.settings.links![lesson.id]!.activityDone, true);
	assert.equal(view.settings.links![lesson.id]!.summary, "2 of 3 graded answers correct, 2 independent");
	assert.equal(completedTasks(view.settings).get(lesson.id)?.by, "session");
	assert.deepEqual(view.settings.done, {}, "no checkmark was needed");
	const after = await plan(view.settings);
	assert.ok(![...after.days.flatMap(d => d.tasks), ...after.pending].some(x => x.id === lesson.id), "the completed task is not planned again");

	// Help only: done as activity, but no independent evidence, so no pass.
	const practice = after.days.flatMap(d => d.tasks).find(x => x.topic.node.id === n2!.id)!;
	const helped = await launch(practice);
	record(helped.chatId, n2!.id, n2!.competencyIds[0]!, "solved_with_hints", "R1");
	view = await readCalendar();
	assert.deepEqual([view.settings.links![practice.id]!.outcome, view.settings.links![practice.id]!.activityDone], ["attempted", true]);
	assert.match(view.settings.links![practice.id]!.summary!, /help was used/);

	// Wrong answers: not passed, and a follow-up is planned soon.
	const third = (await plan(view.settings)).days.flatMap(d => d.tasks).find(x => x.topic.node.id === n3!.id)!;
	const failed = await launch(third);
	record(failed.chatId, n3!.id, n3!.competencyIds[0]!, "incorrect", null);
	record(failed.chatId, n3!.id, n3!.competencyIds[0]!, "incorrect", null);
	view = await readCalendar();
	assert.equal(view.settings.links![third.id]!.outcome, "not_passed");
	const replanned = await plan(view.settings);
	const followUp = replanned.days.flatMap(d => d.tasks.map(x => ({ date: d.date, x }))).find(({ x }) => x.kind === "follow_up" && x.topic.node.id === n3!.id);
	assert.ok(followUp && followUp.date <= shiftDay(today, 1), "a follow-up within a day");

	// A browser write (stale copy without links) never drops them; reopening is the learner's override.
	const put = await calendarRoute.PUT(new Request("http://localhost/api/study-calendar", { method: "PUT", body: JSON.stringify({
		settings: { weekly: [60, 60, 60, 60, 60, 60, 60], daysOff: [], done: {}, reopened: [lesson.id] }, expectedUpdatedAt: view.settings.updatedAt }) }));
	assert.equal(put.status, 200, await put.clone().text());
	view = await readCalendar();
	assert.deepEqual(Object.keys(view.settings.links!).sort(), [lesson.id, practice.id, third.id].sort());
	assert.ok(!completedTasks(view.settings).has(lesson.id), "reopened by the learner");

	// The plan snapshot: recorded for today on, validated, and never rewriting the past.
	const post = (body: unknown) => calendarRoute.POST(new Request("http://localhost/api/study-calendar", { method: "POST", body: JSON.stringify(body) }));
	const days = Object.fromEntries(replanned.days.slice(0, 3).map(d => [d.date, d.tasks.map(slotOf)]));
	const snap = await post({ action: "snapshot", today, days });
	assert.equal(snap.status, 200, await snap.clone().text());
	assert.deepEqual(Object.keys((await snap.json()).settings.history).sort(), Object.keys(days).filter(d => days[d]!.length).sort());
	assert.equal((await post({ action: "snapshot", today: shiftDay(today, -5), days: {} })).status, 400);
	assert.equal((await post({ action: "snapshot", today, days: { [shiftDay(today, -1)]: [] } })).status, 400, "past dates are refused");
	assert.equal((await post({ action: "other" })).status, 400);

	// A mock exam from the calendar goes through the exam simulation route; its graded and saved results feed the plan.
	const mockTask = { id: JSON.stringify(["mock_exam", goal.id, shiftDay(today, 20), 0]), date: today, minutes: 60, subject: "Concurrency", title: "Mock exam · Concurrency" };
	const created = await simulations.POST(new Request("http://localhost/api/exams/simulations", { method: "POST", body: JSON.stringify({
		goalId: goal.id, subject: "Concurrency", sourceMode: "goal_scope", durationMinutes: 60, templateOnly: true, taskCount: 2, calendarTask: mockTask }) }));
	assert.equal(created.status, 201, await created.clone().text());
	const sim = (await created.json()).simulation as { id: string };
	view = await readCalendar();
	assert.deepEqual([view.settings.links![mockTask.id]!.kind, view.settings.links![mockTask.id]!.id, view.settings.links![mockTask.id]!.outcome],
		["exam_sim", sim.id, "started"]);
	// Grading needs a real model; here the stored result stands in for it. The commit to memory is the real one.
	const stored = stores.examSimStore.getSimulation(sim.id)!;
	const tasks = stored.tasks.map((x, i) => ({ ...x, roadmapNodeId: i === 0 ? n1!.id : n2!.id, competencyIds: [i === 0 ? c1 : n2!.competencyIds[0]!] }));
	const results = tasks.map((x, i) => ({ taskId: x.id, maxPoints: x.maxPoints, awardedPoints: i === 0 ? x.maxPoints : 0, needsReview: false,
		criteria: [], clarifications: [], summaryFeedback: i === 0 ? "Correct." : "Missing the invariant.",
		errorSplit: { conceptual: i === 0 ? 0 : x.maxPoints, execution: 0, careless: 0, omitted: 0 }, missClass: i === 0 ? null : "structural" as const }));
	const total = tasks.reduce((n, x) => n + x.maxPoints, 0);
	stores.examSimStore.saveSimulation({ ...stored, tasks, status: "graded", submittedAt: new Date().toISOString(), grading: {
		gradedAt: new Date().toISOString(), model: "fixture", totalMaxPoints: total, totalAwardedPoints: tasks[0]!.maxPoints,
		provisionalRatio: tasks[0]!.maxPoints / total, needsReviewCount: 0, taskResults: results, overallFeedback: "" } });
	view = await readCalendar();
	assert.equal(view.settings.links![mockTask.id]!.activityDone, true, "a graded mock completes its task");
	assert.notEqual(view.settings.links![mockTask.id]!.outcome, "passed", "a mock exam is never mastery");
	assert.match(view.settings.links![mockTask.id]!.summary!, /save the results to your learning profile/);
	assert.equal(view.settings.links![mockTask.id]!.missedExamTasks, undefined, "nothing feeds the plan before the results are saved");
	await commitExamSimulationToMemory(sim.id);
	view = await readCalendar();
	assert.deepEqual(view.settings.links![mockTask.id]!.missedExamTasks, { [n2!.id]: tasks[1]!.id });
	const withMock = await plan(view.settings, { examPrep: true });
	const mockFollowUp = [...withMock.days.flatMap(d => d.tasks), ...withMock.pending].find(x => x.kind === "follow_up" && x.topic.node.id === n2!.id);
	assert.deepEqual(mockFollowUp?.examFollowUp, { simId: sim.id, examTaskId: tasks[1]!.id }, "launched through the exam's own follow-up");
	assert.ok(!withMock.days.flatMap(d => d.tasks).some(x => x.id === mockTask.id), "the graded mock is not planned again");
});
