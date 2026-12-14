import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EvidenceEntry, EvidenceOutcome, PracticeRung } from "../src/core/contracts/learner.ts";
import type { MockExamSimulation } from "../src/core/contracts/exam-sim.ts";
import type { RecommendedAction } from "../src/core/contracts/activity.ts";
import {
	FINAL_REVIEW_WINDOW_DAYS, MOCK_EXAM_NODE_ID, assessChatSession, assessMockExam, completedTasks, detectMissedSessions,
	calendarNextStep, examPrepTasks, mergePlanSnapshot, mockExamPlan, slotOf, topicPerformance,
	type CalendarSessionLink, type ChatSessionEvidence, type PlannedSlot,
} from "../src/core/goals/adaptive-schedule.ts";
import { defaultStudyCalendar, keepServerOwned, parseStudyCalendarSettings, type StudyCalendarSettings } from "../src/core/goals/study-calendar.ts";
import { proposeStudyPriorities, scheduleCalendar } from "../src/core/goals/study-priorities.ts";
import { dayCapacity, plannedTasksForTopic, shiftDay, tasksForTopic, type CalendarTask, type CalendarTaskMode, type StudyTopic } from "../src/core/goals/study-planner.ts";

const today = "2027-01-11"; // Monday
const yesterday = shiftDay(today, -1);
const daily = [60, 60, 60, 60, 60, 60, 60];
const topic = (id: string, over: Partial<StudyTopic> = {}, minutes = 30): StudyTopic => ({
	goalId: "g", subject: "Systems", status: "untested", due: null, exams: 0, sources: [],
	node: { id, moduleId: "m", title: `Topic ${id}`, description: "", operators: [], competencyIds: [], prerequisites: [], estimatedMinutes: minutes },
	...over,
});
const settings = (over: Partial<StudyCalendarSettings> = {}): StudyCalendarSettings => ({ ...defaultStudyCalendar(), weekly: daily, ...over });
let seq = 0;
const evidence = (outcome: EvidenceOutcome, over: Partial<EvidenceEntry> & { rung?: PracticeRung | null } = {}): EvidenceEntry => {
	const { rung = outcome === "solved" ? "R0" : outcome === "solved_with_hints" ? "R3" : null, ...rest } = over;
	seq++;
	return { id: "e" + seq, dedupeKey: "k" + seq, at: `${today}T10:00:00.000Z`, sourceKind: "practice", chatId: "c1", subject: "Systems", topic: "T",
		competencyIds: ["comp"], promptSummary: "Q", original: { outcome, rung, missClass: null, verdict: "", gradingMethod: "ai_assessment" }, adjustments: [], ...rest };
};
const chat = { exists: true, messageCount: 4 };
const link = (over: Partial<CalendarSessionLink> = {}): CalendarSessionLink => ({
	kind: "chat", id: "c1", goalId: "g", nodeId: "a", mode: "teach", date: yesterday, launchedAt: `${yesterday}T09:00:00.000Z`,
	minutes: 30, subject: "Systems", title: "Topic a", outcome: "passed", ...over,
});
const allTasks = (days: { tasks: CalendarTask[] }[]) => days.flatMap(d => d.tasks);
const dayOf = (days: { date: string; tasks: CalendarTask[] }[], pred: (t: CalendarTask) => boolean) => days.find(d => d.tasks.some(pred))?.date;

const judge = (mode: CalendarTaskMode, entries: EvidenceEntry[], over: Partial<ChatSessionEvidence> = {}) =>
	assessChatSession({ mode, chat, evidence: entries, targetCompetencyIds: ["comp"], newWatchpoints: 0, ...over });

describe("session evidence decides a calendar task's status, fail-closed", () => {
	it("a lesson passes only with independent answers: 2 at least, and 2 of every 3 graded", () => {
		const pass = judge("teach", [evidence("solved"), evidence("solved"), evidence("incorrect")],
			{ readStatus: [{ sourceId: "s1", state: "read", updatedAt: "" }, { sourceId: "s2", state: "pending", updatedAt: "" }] });
		assert.deepEqual([pass.outcome, pass.easy, pass.activityDone], ["passed", false, true]);
		assert.equal(pass.summary, "2 of 3 graded answers correct, 2 independent · 1 of 2 planned sources read");
		assert.deepEqual([judge("teach", [evidence("solved"), evidence("solved"), evidence("solved")]).outcome,
			judge("teach", [evidence("solved"), evidence("solved"), evidence("solved")]).easy], ["passed", true]);
		assert.equal(judge("teach", [evidence("solved"), evidence("incorrect"), evidence("incorrect")]).outcome, "not_passed");
	});

	it("help, multiple choice, manual overrides and ambiguous targets never pass a task: they are only attempted", () => {
		const helped = judge("teach", [evidence("solved"), evidence("solved_with_hints"), evidence("solved_with_hints")]);
		assert.deepEqual([helped.outcome, helped.activityDone], ["attempted", true], "correct with help is activity, not proficiency");
		assert.match(helped.summary, /3 of 3 graded answers correct, 1 independent/);
		const nudged = judge("practice", [evidence("solved_with_hints", { rung: "R1" })]);
		assert.equal(nudged.outcome, "attempted");
		assert.match(nudged.summary, /help was used, so it does not count as independent/);
		assert.equal(judge("practice", [evidence("solved", { independence: "assisted" })]).outcome, "attempted");
		assert.equal(judge("practice", [evidence("solved", { sourceKind: "quiz", questionMode: "multiple_choice" })]).outcome, "attempted");
		assert.equal(judge("practice", [evidence("solved", { adjustments: [{ id: "o", at: today, action: "override", reasonCategory: "other", actor: "learner",
			isManualOverride: true, newAssessment: { outcome: "solved", rung: "R0", missClass: null, verdict: "", gradingMethod: "manual" } }] })]).outcome, "attempted");
		assert.equal(judge("practice", [evidence("solved", { cardAssistedCompetencyIds: ["comp"] })]).outcome, "attempted");
		assert.equal(judge("practice", [evidence("solved", { competencyIds: [] })]).outcome, "attempted", "no target: no credit");
		assert.equal(judge("practice", [evidence("solved", { competencyIds: ["comp", "other"] })]).outcome, "attempted", "a target outside the topic: no credit");
		assert.equal(judge("practice", [evidence("solved")], { targetCompetencyIds: [] }).outcome, "attempted", "a topic without competencies cannot pass");
		assert.equal(judge("practice", [evidence("solved")]).outcome, "passed");
	});

	it("opening a session or reading a source is never a pass and does not complete the task", () => {
		const excluded = evidence("solved", { adjustments: [{ id: "a", at: today, action: "exclude", reasonCategory: "typo", actor: "learner", isManualOverride: true }] });
		const diagnostic = evidence("solved", { isDiagnostic: true });
		const ignored = judge("teach", [excluded, diagnostic]);
		assert.deepEqual([ignored.outcome, ignored.activityDone], ["attempted", false]);
		assert.equal(judge("teach", [], { chat: { exists: true, messageCount: 0 } }).outcome, "started");
		const reads = judge("teach", [], { chat: { exists: true, messageCount: 0 }, readStatus: [{ sourceId: "s", state: "read", updatedAt: "" }] });
		assert.deepEqual([reads.outcome, reads.activityDone], ["attempted", false]);
		const gone = judge("practice", [], { chat: { exists: false, messageCount: 0 } });
		assert.deepEqual([gone.outcome, gone.summary], ["started", "The session was deleted"]);
		assert.equal(judge("teach", [evidence("solved")]).outcome, "attempted", "one answer is not enough to judge a lesson");
	});

	it("blind retests allow no help; a new weak point or a mastery drop is never a pass", () => {
		assert.deepEqual([judge("blind_retest", [evidence("solved")]).outcome, judge("blind_retest", [evidence("solved")]).easy], ["passed", true]);
		assert.equal(judge("blind_retest", [evidence("solved_with_hints", { rung: "R1" })]).outcome, "not_passed");
		assert.equal(judge("blind_retest", [evidence("solved"), evidence("incorrect")]).outcome, "not_passed");
		assert.equal(judge("refresh_check", [evidence("solved"), evidence("solved"), evidence("solved_with_hints", { rung: "R1" })]).outcome, "passed");
		const weak = judge("teach", [evidence("solved"), evidence("solved")], { newWatchpoints: 1 });
		assert.equal(weak.outcome, "not_passed");
		assert.match(weak.summary, /1 new weak point recorded/);
		const drop = judge("practice", [evidence("solved")], { statusBefore: "provisional_independent", statusAfter: "with_hints" });
		assert.equal(drop.outcome, "not_passed");
		assert.match(drop.summary, /mastery fell to with hints/);
		assert.equal(judge("practice", [evidence("solved")], { statusBefore: "untested", statusAfter: "watchpoint" }).outcome,
			"passed", "a first assessment from untested is not a drop");
	});

	it("a mock exam is never mastery: graded it is done and attempted (or not passed below half); missed tasks use isExamTaskMissed", () => {
		const sim = (over: Partial<MockExamSimulation>): MockExamSimulation => ({
			id: "s", title: "Mock", subject: "Systems", goalId: "g", sourceMode: "goal_scope", status: "graded", durationMinutes: 60, permittedAids: [], instructions: "",
			tasks: [{ id: "t1", maxPoints: 5, roadmapNodeId: "a" }, { id: "t2", maxPoints: 5, roadmapNodeId: "b" }, { id: "t3", maxPoints: 5 }] as never,
			answers: {}, elapsedSeconds: 0, createdAt: today, updatedAt: today, ...over,
		});
		const result = (taskId: string, awardedPoints: number) => ({ taskId, maxPoints: 5, awardedPoints, needsReview: false, criteria: [], clarifications: [],
			summaryFeedback: "", errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 } });
		const grading = (committed: boolean, awarded: number) => ({ gradedAt: today, model: "m", totalMaxPoints: 15, totalAwardedPoints: awarded,
			provisionalRatio: awarded / 15, needsReviewCount: 0, overallFeedback: "", taskResults: [result("t1", 5), result("t2", 1), result("t3", 0)],
			...(committed ? { committedToMemoryAt: today } : {}) });
		assert.equal(assessMockExam(null).outcome, "started");
		assert.deepEqual([assessMockExam(sim({ status: "draft", grading: undefined })).outcome, assessMockExam(sim({ status: "submitted", grading: undefined })).activityDone],
			["started", false]);
		const high = assessMockExam(sim({ grading: grading(false, 14) }));
		assert.deepEqual([high.outcome, high.activityDone, high.missedExamTasks], ["attempted", true, undefined], "even 93% is not a pass");
		assert.match(high.summary, /Scored 93% · save the results/);
		assert.equal(assessMockExam(sim({ grading: grading(false, 6) })).outcome, "not_passed");
		const saved = assessMockExam(sim({ grading: grading(true, 6) }));
		assert.deepEqual(saved.missedExamTasks, { b: "t2" }, "only missed tasks on a roadmap topic, never a credit for a solved one");
		const review = assessMockExam(sim({ grading: { ...grading(true, 6), taskResults: [result("t1", 5), { ...result("t2", 1), needsReview: true }, result("t3", 0)] } }));
		assert.equal(review.missedExamTasks, undefined, "a task waiting for review is not missed (same predicate as the exam's follow-ups)");
	});

	it("graded work completes a task as activity, separate from its result; checkmarks and reopen override it", () => {
		const state = {
			done: { manual: { date: today, minutes: 10 } },
			links: { passed: link(), failed: link({ outcome: "not_passed" }), helped: link({ outcome: "attempted", activityDone: true }),
				opened: link({ outcome: "attempted" }), reopened: link() },
			reopened: ["reopened"],
		};
		const completed = completedTasks(state);
		assert.deepEqual([...completed.keys()].sort(), ["failed", "helped", "manual", "passed"]);
		assert.equal(completed.get("manual")!.by, "learner");
		assert.deepEqual([completed.get("helped")!.by, completed.get("helped")!.outcome], ["session", "attempted"]);
	});
});

describe("missed sessions are reported and rescheduled first", () => {
	const a = topic("a");
	const b = topic("b");
	const c = topic("c");
	const plannedYesterday = (t: StudyTopic) => slotOf(tasksForTopic(t)[0]!);

	it("a session planned for a past day with no completion, launch or new evidence comes back first", () => {
		const s = settings({ history: { [yesterday]: [plannedYesterday(c)] } });
		const plan = scheduleCalendar({ topics: [a, b, c], start: today, settings: s, horizon: 14 });
		assert.equal(plan.missed.length, 1);
		assert.deepEqual([plan.missed[0]!.date, plan.missed[0]!.slot.nodeId], [yesterday, "c"]);
		const first = plan.days[0]!.tasks[0]!;
		assert.equal(first.topic.node.id, "c", "the missed lesson is scheduled before the others");
		assert.equal(first.missedOn, yesterday);
		assert.match(first.reason, new RegExp(`^Missed on ${yesterday} · rescheduled first`));
		// Without the history the same topics plan in their usual order: nothing rolls forward silently.
		assert.equal(scheduleCalendar({ topics: [a, b, c], start: today, settings: settings(), horizon: 14 }).days[0]!.tasks[0]!.topic.node.id, "a");
	});

	it("is not missed when done, launched, studied since, on a day taken off, or no longer needed", () => {
		const slot = plannedYesterday(c);
		const missed = (s: StudyCalendarSettings, topics = [a, b, c]) => scheduleCalendar({ topics, start: today, settings: s, horizon: 14 }).missed.length;
		const history = { [yesterday]: [slot] };
		assert.equal(missed(settings({ history, done: { [slot.id]: { date: yesterday, minutes: 30, subject: "Systems", title: "c" } } })), 0);
		assert.equal(missed(settings({ history, links: { [slot.id]: link({ nodeId: "c", outcome: "started" }) } })), 0);
		assert.equal(missed(settings({ history, daysOff: [yesterday] })), 0);
		assert.equal(missed(settings({ history }), [a, b, { ...c, status: "with_hints", evidenceAt: `${yesterday}T18:00:00.000Z` }]), 0,
			"evidence on the topic since that day means it was studied");
		assert.equal(missed(settings({ history, subjects: { g: { included: true, priority: "normal", droppedNodeIds: ["c"], shortenedNodeIds: [] } } })), 0);
		assert.equal(missed(settings({ history: { [shiftDay(today, -30)]: [slot] } })), 0, "older than the look-back window");
		// A renamed task (the topic changed status without evidence on that day) still maps to the topic's session of that mode.
		const renamed = { ...slot, id: JSON.stringify(["g", "c", "teach", 0, "with_hints", null, null]) };
		const plan = scheduleCalendar({ topics: [a, b, c], start: today, settings: settings({ history: { [yesterday]: [renamed] } }), horizon: 14 });
		assert.equal(plan.missed[0]!.taskId, slot.id);
	});

	it("missed sessions that no longer fit before the exam feed the priority proposal", () => {
		const exam = shiftDay(today, 2);
		const topics = ["a", "b", "c", "d"].map(id => topic(id, { deadline: exam }));
		const history = { [yesterday]: [slotOf(tasksForTopic(topics[3]!)[1]!)] }; // the practice of d
		const input = { topics, start: today, settings: settings({ weekly: [30, 30, 30, 30, 30, 30, 30], history }), horizon: 14 };
		const plan = scheduleCalendar(input);
		assert.equal(plan.missed.length, 1);
		const proposal = proposeStudyPriorities(input);
		assert.ok(proposal.unscheduledMinutes > 0);
		const d = proposal.ranking.find(r => r.nodeId === "d")!;
		assert.equal(d.missedSessions, 1);
		assert.equal(d.factors.missed, 8);
		assert.match(d.reasons[0]!, new RegExp(`Missed a session planned for ${yesterday}`));
		const drop = proposal.options.find(o => o.kind === "drop_topics");
		assert.ok(!drop || !drop.nodeIds!.includes("d"), "a topic with missed work is not offered to be left out");
		// The lesson of d comes first, so the missed practice waits behind it; if it does not fit it is named in the proposal.
		const unscheduled = new Set(plan.pending.map(t => t.id));
		assert.deepEqual(proposal.missedUnscheduled.map(m => m.taskId), plan.missed.filter(m => unscheduled.has(m.taskId)).map(m => m.taskId));
	});

	it("the plan history freezes past dates and keeps completed or launched sessions of today", () => {
		const slot = (id: string): PlannedSlot => ({ id, goalId: "g", nodeId: id, mode: "teach", minutes: 30, subject: "Systems", title: id });
		const history = { [yesterday]: [slot("old")], [today]: [slot("done-today"), slot("moved")] };
		const next = mergePlanSnapshot(history, today, { [yesterday]: [slot("rewrite")], [today]: [slot("new")], [shiftDay(today, 1)]: [slot("moved")] },
			s => s.id === "done-today");
		assert.deepEqual(next[yesterday]!.map(s => s.id), ["old"], "a past day is never rewritten");
		assert.deepEqual(next[today]!.map(s => s.id), ["done-today", "new"]);
		assert.deepEqual(next[shiftDay(today, 1)]!.map(s => s.id), ["moved"]);
	});
});

describe("replanning from performance", () => {
	const a = topic("a", { status: "with_hints", evidenceAt: `${yesterday}T10:00:00.000Z` });

	it("a session that misses its pass criterion gets a follow-up first, from the next day", () => {
		const failed = link({ outcome: "not_passed", summary: "1 of 3 graded answers correct" });
		const s = settings({ links: { [JSON.stringify(["g", "a", "teach", 0, "untested", null, null])]: failed } });
		const plan = scheduleCalendar({ topics: [a, topic("b"), topic("c")], start: today, settings: s, horizon: 14 });
		const follow = allTasks(plan.days).find(t => t.topic.node.id === "a" && t.kind === "follow_up")!;
		assert.ok(follow, "a follow-up is planned");
		assert.match(follow.reason, /did not meet its pass criterion \(1 of 3 graded answers correct\)/);
		assert.equal(follow.mode, "practice");
		assert.equal(follow.earliest, today);
		assert.ok(follow.priorReview[0]!.startsWith("What went wrong"));
		const followDay = dayOf(plan.days, t => t === follow)!;
		assert.equal(followDay, today, "the follow-up comes first, as soon as it can");
		const retest = dayOf(plan.days, t => t.topic.node.id === "a" && t.mode === "blind_retest")!;
		assert.ok(retest > followDay, `retest ${retest} after the follow-up, with the planner's usual gap`);
		const plain = scheduleCalendar({ topics: [a, topic("b"), topic("c")], start: today, settings: settings(), horizon: 14 });
		assert.ok(!allTasks(plain.days).some(t => t.kind === "follow_up"));
		// Once the follow-up is done the topic is back to its own plan.
		const after = scheduleCalendar({ topics: [a], start: today, settings: { ...s, done: { [follow.id]: { date: today, minutes: 20, subject: "Systems", title: "a" } } }, horizon: 14 });
		assert.ok(!allTasks(after.days).some(t => t.kind === "follow_up"));
		// An attempt (help used, no independent evidence) is not a failure: no follow-up, the memory's own plan applies.
		const helped = scheduleCalendar({ topics: [a], start: today, settings: settings({ links: { t: link({ outcome: "attempted", activityDone: true }) } }), horizon: 14 });
		assert.ok(!allTasks(helped.days).some(t => t.kind === "follow_up"));
	});

	it("an easy pass skips redundant practice; retest timing stays with the learner memory", () => {
		const fresh = topic("a", { status: "provisional_independent", evidenceAt: `${yesterday}T10:00:00.000Z`, exams: 1 });
		const base = plannedTasksForTopic(fresh);
		assert.ok(base.some(t => t.mode === "practice" && t.skippable), "the topic has plain application practice");
		const perf = (easy: boolean) => new Map([[JSON.stringify(["g", "a"]), { outcome: "passed" as const, easy, date: yesterday, mode: "teach" as const, taskId: "t" }]]);
		assert.deepEqual(plannedTasksForTopic(fresh, { performance: perf(false) }), base);
		const easy = plannedTasksForTopic(fresh, { performance: perf(true) });
		assert.ok(!easy.some(t => t.mode === "practice"), "redundant practice is skipped");
		assert.deepEqual(easy.find(t => t.mode === "blind_retest"), base.find(t => t.mode === "blind_retest"),
			"no interval of our own: the retest is unchanged (its due date comes from deriveCompetencyState)");
		const plan = scheduleCalendar({ topics: [fresh], start: today, settings: settings({ links: { t: link({ easy: true }) } }), horizon: 14 });
		assert.ok(!allTasks(plan.days).some(t => t.mode === "practice"));
		// Heavily assessed past-exam practice is never "redundant".
		const heavy = plannedTasksForTopic({ ...fresh, examStats: { exercises: 2, weight: 0.4, frequency: 1, totalSittings: 2, sittings: 2, practice: [], prerequisites: [], types: [] } as never },
			{ performance: perf(true) });
		assert.ok(heavy.some(t => t.mode === "practice" && /Past-exam practice/.test(t.reason)));
	});

	it("a task missed in a saved mock exam gets a follow-up launched through the exam's own follow-up; the latest result wins", () => {
		const mock = link({ kind: "exam_sim", id: "sim", nodeId: undefined, mode: "mock_exam", outcome: "attempted", activityDone: true,
			launchedAt: `${yesterday}T12:00:00.000Z`, missedExamTasks: { a: "task-7" } });
		const perf = topicPerformance({ old: link({ launchedAt: `${yesterday}T08:00:00.000Z` }), mock });
		const own = perf.get(JSON.stringify(["g", "a"]))!;
		assert.deepEqual([own.outcome, own.mode, own.examFollowUp], ["not_passed", "mock_exam", { simId: "sim", examTaskId: "task-7" }]);
		assert.equal(perf.get(JSON.stringify(["g", "b"])), undefined, "a mock exam never credits a topic");
		const tasks = plannedTasksForTopic(a, { performance: perf });
		assert.match(tasks[0]!.reason, /mock exam on .* did not meet its pass criterion \(missed in the mock exam\)/);
		assert.deepEqual(tasks[0]!.examFollowUp, { simId: "sim", examTaskId: "task-7" });
		const later = topicPerformance({ mock, newer: link({ launchedAt: `${today}T08:00:00.000Z`, date: today }) });
		assert.equal(later.get(JSON.stringify(["g", "a"]))!.outcome, "passed");
	});
});

describe("the run-up to each exam", () => {
	const capacity = (weekly: number[], date: string) => dayCapacity(date, weekly);

	it("the number of mock exams depends on the time left", () => {
		assert.deepEqual(mockExamPlan(today, shiftDay(today, 20), d => capacity(daily, d)), { count: 2, minutes: 60 });
		assert.deepEqual(mockExamPlan(today, shiftDay(today, 4), d => capacity(daily, d)), { count: 1, minutes: 60 });
		assert.deepEqual(mockExamPlan(today, shiftDay(today, 1), d => capacity(daily, d)), { count: 0, minutes: 60 }, "no room for a whole mock and anything else");
		assert.deepEqual(mockExamPlan(today, shiftDay(today, 20), () => 20), { count: 0, minutes: 0 }, "a mock needs one sitting of at least 30 minutes");
		assert.equal(mockExamPlan(today, shiftDay(today, 20), () => 200).minutes, 90);
	});

	it("reviews every topic in the last days, weak and heavy first, plus mock exams; never a second recall schedule", () => {
		const exam = shiftDay(today, 20);
		const topics = [
			topic("weak", { deadline: exam, status: "watchpoint", evidenceAt: `${yesterday}T10:00:00.000Z` }),
			topic("solid", { deadline: exam, status: "provisional_independent", evidenceAt: `${yesterday}T10:00:00.000Z`, due: null }),
			topic("new", { deadline: exam }),
			topic("left", { deadline: exam }),
			// The memory already schedules its refresh (nextDueAt): no extra review on top.
			topic("kept", { deadline: exam, status: "consolidated", nextReview: shiftDay(exam, -3) }),
			// Due later in the window per nextDueAt: its final review waits for that date.
			topic("later", { deadline: exam, status: "provisional_independent", nextReview: shiftDay(exam, -2) }),
		];
		const s = settings({ weekly: [120, 120, 120, 120, 120, 120, 120],
			subjects: { g: { included: true, priority: "normal", droppedNodeIds: ["left"], shortenedNodeIds: [] } } });
		const prep = examPrepTasks({ topics, start: today, weekly: s.weekly, opts: { dropped: new Set([JSON.stringify(["g", "left"])]) }, flashcardsDue: 12 });
		const reviews = prep.filter(t => t.kind === "final_review");
		assert.deepEqual(reviews.map(t => t.topic.node.id).sort(), ["later", "new", "solid", "weak"], "one each; none for left-out topics or ones the memory already reviews");
		assert.equal(reviews.find(t => t.topic.node.id === "solid")!.minutes, 10);
		assert.equal(reviews.find(t => t.topic.node.id === "weak")!.minutes, 15);
		assert.equal(reviews.find(t => t.topic.node.id === "later")!.earliest, shiftDay(exam, -2));
		assert.ok(reviews.every(t => t.earliest! >= shiftDay(exam, -FINAL_REVIEW_WINDOW_DAYS)));
		assert.equal(reviews[0]!.priorReview[0], "Your due flashcards first (12 due in Flashcards)", "flashcards are pointed to, not rescheduled");

		const plan = scheduleCalendar({ topics, start: today, settings: s, horizon: 30, examPrep: true, flashcardsDue: 12 });
		const scheduled = plan.days.flatMap(d => d.tasks.map(t => ({ date: d.date, t })));
		const mocks = scheduled.filter(x => x.t.mode === "mock_exam");
		assert.equal(mocks.length, 2);
		assert.ok(mocks.every(m => m.date < exam && m.t.topic.node.id === MOCK_EXAM_NODE_ID));
		assert.ok(mocks[1]!.date > mocks[0]!.date, "the two mocks are on different days");
		assert.ok(mocks[0]!.date >= shiftDay(exam, -8), "the first mock is in the last week, when most topics are learnt");
		assert.match(mocks[0]!.t.passCriterion, /it never counts as mastery/);
		const finals = scheduled.filter(x => x.t.kind === "final_review");
		assert.equal(finals.length, 4, "every final review fits");
		assert.ok(finals.every(f => f.date >= shiftDay(exam, -FINAL_REVIEW_WINDOW_DAYS) && f.date < exam));
		const firstReviewDay = finals[0]!.date;
		assert.equal(finals.filter(f => f.date === firstReviewDay)[0]!.t.topic.node.id, "weak", "weakness ranks first among reviews due the same day");
		assert.ok(!allTasks(scheduleCalendar({ topics, start: today, settings: s, horizon: 30 }).days).some(t => t.kind), "off by default for the bare planner");
		// A graded mock exam completes its task (activity), whatever its result.
		const mockId = mocks[0]!.t.id;
		const after = scheduleCalendar({ topics, start: today, settings: { ...s, links: { [mockId]: link({ kind: "exam_sim", id: "sim", mode: "mock_exam", nodeId: undefined,
			outcome: "attempted", activityDone: true }) } }, horizon: 30, examPrep: true });
		assert.equal(allTasks(after.days).filter(t => t.mode === "mock_exam").length, 1);
	});
});

describe("one next step: the calendar agrees with the recommendation snapshot", () => {
	const action = (over: Partial<RecommendedAction>): RecommendedAction => ({ id: "x", kind: "roadmap_node", title: "Next", reason: "", estimatedMinutes: 25,
		priorityScore: 80, launch: { type: "navigate", href: "/" }, ...over });

	it("maps calendar-plannable steps and leaves out the others", () => {
		assert.deepEqual(calendarNextStep(action({ kind: "blind_retest", goalId: "g", roadmapNodeId: "c", id: "blind_retest:k" })),
			{ id: "blind_retest:k", goalId: "g", nodeId: "c", mode: "blind_retest", title: "Next" });
		assert.equal(calendarNextStep(action({ kind: "roadmap_node", goalId: "g", roadmapNodeId: "c",
			launch: { type: "create_session", kind: "practice", title: "", openingPrompt: "", learningContext: { sessionIntent: "practice" } } }))!.mode, "practice");
		assert.equal(calendarNextStep(action({ kind: "mock_exam", goalId: "g" }))!.mode, "mock_exam");
		for (const kind of ["flashcards", "contrast_drill", "start_session"] as const) assert.equal(calendarNextStep(action({ kind, goalId: "g" })), null, kind);
		assert.equal(calendarNextStep(undefined), null);
	});

	it("the recommended topic is the first session today when it fits; otherwise the calendar says why", () => {
		const topics = [topic("a"), topic("b"), topic("c")];
		const base = scheduleCalendar({ topics, start: today, settings: settings(), horizon: 14 });
		assert.equal(base.days[0]!.tasks[0]!.topic.node.id, "a", "without a next step the planner starts with a");
		const step = calendarNextStep(action({ goalId: "g", roadmapNodeId: "c", id: "roadmap_node:g:c" }))!;
		const plan = scheduleCalendar({ topics, start: today, settings: settings(), horizon: 14, nextStep: step });
		assert.equal(plan.days[0]!.tasks[0]!.topic.node.id, "c");
		assert.match(plan.days[0]!.tasks[0]!.reason, /^Recommended next step/);
		assert.deepEqual([plan.nextStep!.first, plan.nextStep!.date], [true, today]);
		// A day off today: it cannot be first, and the placement says so.
		const off = scheduleCalendar({ topics, start: today, settings: settings({ daysOff: [today] }), horizon: 14, nextStep: step });
		assert.deepEqual([off.nextStep!.first, off.nextStep!.reason], [false, "It does not fit today's time."]);
		assert.ok(off.nextStep!.date! > today, "it is planned later, in the usual order");
		// A recommended mock exam comes now, not at the end of its window.
		const exam = shiftDay(today, 12);
		const dated = topics.map(t => ({ ...t, deadline: exam }));
		const mock = scheduleCalendar({ topics: dated, start: today, settings: settings({ weekly: [90, 90, 90, 90, 90, 90, 90] }), horizon: 14, examPrep: true,
			nextStep: calendarNextStep(action({ kind: "mock_exam", goalId: "g", id: "mock_exam:g" })) });
		assert.equal(mock.days[0]!.tasks[0]!.mode, "mock_exam");
		assert.equal(mock.nextStep!.first, true);
	});
});

describe("availability changes", () => {
	it("completed and passed sessions are preserved; only pending ones move", () => {
		const topics = ["a", "b", "c", "d"].map(id => topic(id, { deadline: shiftDay(today, 30) }));
		const first = scheduleCalendar({ topics, start: today, settings: settings(), horizon: 30 });
		const [manual, passed, attempted] = first.days[0]!.tasks.length >= 2
			? [first.days[0]!.tasks[0]!, first.days[0]!.tasks[1]!, allTasks(first.days)[2]!] : assert.fail("two sessions today");
		const s = settings({
			done: { [manual.id]: { date: today, minutes: manual.minutes, subject: "Systems", title: manual.topic.node.title } },
			links: { [passed.id]: link({ nodeId: passed.topic.node.id, date: today, minutes: passed.minutes, outcome: "passed" }),
				[attempted.id]: link({ nodeId: attempted.topic.node.id, date: today, outcome: "attempted" }) },
			history: { [yesterday]: [] },
		});
		const before = scheduleCalendar({ topics, start: today, settings: s, horizon: 30 });
		// Halve the time and take tomorrow off.
		const changed = { ...s, weekly: [30, 30, 30, 30, 30, 30, 30], daysOff: [shiftDay(today, 1)] };
		const after = scheduleCalendar({ topics, start: today, settings: changed, horizon: 30 });
		const ids = (plan: typeof after) => new Set(allTasks(plan.days).map(t => t.id).concat(plan.pending.map(t => t.id)));
		for (const plan of [before, after]) {
			assert.ok(!ids(plan).has(manual.id) && !ids(plan).has(passed.id), "completed sessions are never planned again");
			assert.ok(ids(plan).has(attempted.id), "an attempt is still pending");
		}
		const completed = completedTasks(changed);
		assert.deepEqual([completed.get(manual.id)!.by, completed.get(passed.id)!.outcome], ["learner", "passed"], "the record of what was done is unchanged");
		assert.deepEqual(changed.links, s.links);
		// Today already used both completed sessions' minutes, so nothing more fits in the new 30 minutes.
		assert.equal(after.days[0]!.tasks.length, 0);
		assert.equal(after.days[1]!.tasks.length, 0, "the day off is free");
		// Pending sessions move later with less time; none is pulled before today.
		const order = (plan: typeof after) => allTasks(plan.days).map(t => t.id);
		assert.ok(after.days.every(d => d.date >= today));
		assert.deepEqual(new Set([...order(after), ...after.pending.map(t => t.id)]), new Set([...order(before), ...before.pending.map(t => t.id)]),
			"the same pending sessions, only on other days");
		const firstDay = (plan: typeof after, id: string) => plan.days.find(d => d.tasks.some(t => t.id === id))?.date ?? "9999";
		for (const id of order(before)) assert.ok(firstDay(after, id) >= firstDay(before, id), `${id} moved later, not earlier`);
		assert.deepEqual(after.missed, [], "a changed availability is not a missed session");
	});

	it("a browser write never drops session links or plan history kept by the server", () => {
		const stored = settings({ links: { t: link() }, history: { [yesterday]: [{ id: "t", goalId: "g", nodeId: "a", mode: "teach", minutes: 30, subject: "Systems", title: "a" }] } });
		const fromBrowser = settings({ weekly: [10, 10, 10, 10, 10, 10, 10], reopened: ["x"] });
		const next = keepServerOwned(fromBrowser, stored);
		assert.deepEqual(next.links, stored.links);
		assert.deepEqual(next.history, stored.history);
		assert.deepEqual([next.weekly[0], next.reopened], [10, ["x"]]);
		const parsed = parseStudyCalendarSettings(next);
		assert.ok(parsed.ok);
		assert.deepEqual(parsed.settings.links, stored.links);
		assert.equal(parseStudyCalendarSettings({ ...next, links: { t: { ...link(), outcome: "maybe" } } }).ok, false);
		assert.equal(parseStudyCalendarSettings({ ...next, history: { "2027-02-30": [] } }).ok, false);
		// A record without the new fields stays exactly as it was.
		const plain = parseStudyCalendarSettings(settings());
		assert.ok(plain.ok && !("links" in plain.settings) && !("history" in plain.settings) && !("reopened" in plain.settings));
	});
});

it("missed detection uses the snapshot of every planned day, also days without a visit", () => {
	const a = topic("a");
	const plan = scheduleCalendar({ topics: [a], start: shiftDay(today, -3), settings: settings(), horizon: 7 });
	// The browser recorded the next days on its last visit, three days ago.
	const history = Object.fromEntries(plan.days.slice(0, 7).map(d => [d.date, d.tasks.map(slotOf)]));
	const missed = detectMissedSessions({ done: {}, history }, today, [a], plannedTasksForTopic(a));
	assert.deepEqual(missed.map(m => m.date), plan.days.slice(0, 3).filter(d => d.tasks.length).map(d => d.date));
});
