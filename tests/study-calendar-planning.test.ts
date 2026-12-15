import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultStudyCalendar, scheduleOptionsFor, withDateMinutes, type StudyCalendarSettings } from "../src/core/goals/study-calendar.ts";
import {
	applyPriorityOption, planCoverage, proposeStudyPriorities, rankTopicPriorities, scheduleCalendar,
} from "../src/core/goals/study-priorities.ts";
import { SHORT_REVIEW_MINUTES, dayCapacity, plannedTasksForTopic, scheduleStudy, shiftDay, tasksForTopic, type StudyTopic } from "../src/core/goals/study-planner.ts";
import type { TopicExamStats } from "../src/core/goals/exam-analysis.ts";

const start = "2027-01-04"; // Monday
const week = [60, 60, 60, 60, 60, 0, 0];
const topic = (goalId: string, subject: string, id: string, over: Partial<StudyTopic> = {}, minutes = 30): StudyTopic => ({
	goalId, subject, status: "untested", due: null, exams: 0, sources: [],
	node: { id, moduleId: "m", title: `${subject} ${id}`, description: "", operators: [], competencyIds: [], prerequisites: [], estimatedMinutes: minutes },
	...over,
});
const stats = (weight: number, frequency: number): TopicExamStats => ({
	sittings: Math.round(frequency * 4), totalSittings: 4, frequency, weight, weightBasis: "points", exercises: weight > 0 ? 2 : 0,
	types: [], practice: [], prerequisites: [], trend: "steady",
} as unknown as TopicExamStats);
const settings = (over: Partial<StudyCalendarSettings> = {}): StudyCalendarSettings => ({ ...defaultStudyCalendar(), weekly: week, ...over });
const minutes = (tasks: readonly { minutes: number }[]) => tasks.reduce((n, t) => n + t.minutes, 0);

test("per-date minutes replace the weekday default; a day off still wins", () => {
	const dateMinutes = { [start]: 0, [shiftDay(start, 1)]: 150, [shiftDay(start, 5)]: 45, [shiftDay(start, 2)]: 120 };
	assert.equal(dayCapacity(start, week, new Set(), dateMinutes), 0);
	assert.equal(dayCapacity(shiftDay(start, 1), week, new Set(), dateMinutes), 150);
	assert.equal(dayCapacity(shiftDay(start, 2), week, new Set([shiftDay(start, 2)]), dateMinutes), 0);
	assert.equal(dayCapacity(shiftDay(start, 3), week, new Set(), dateMinutes), 60, "dates without an override keep the weekday default");

	const topics = Array.from({ length: 6 }, (_, i) => topic("g", "Algebra", "n" + i));
	const { days } = scheduleStudy(topics, start, week, new Set(), 7, 0, new Set([shiftDay(start, 2)]), new Map(), { dateMinutes });
	assert.deepEqual(days.map(d => d.available), [0, 150, 0, 60, 60, 45, 0]);
	assert.equal(days[0]!.tasks.length, 0);
	assert.ok(minutes(days[1]!.tasks) > 60 && minutes(days[1]!.tasks) <= 150, "the extra minutes are used");
	assert.ok(days[5]!.tasks.length > 0, "a Saturday override opens a normally free day");
	for (const d of days) assert.ok(minutes(d.tasks) <= d.available);
	// Same through the settings helpers.
	const viaSettings = scheduleCalendar({ topics, start, settings: withDateMinutes(settings({ daysOff: [shiftDay(start, 2)] }), shiftDay(start, 1), 150), horizon: 7 });
	assert.equal(viaSettings.days[1]!.available, 150);
	assert.equal(withDateMinutes(withDateMinutes(settings(), start, 10), start, null).dateMinutes[start], undefined);
});

test("two close exams interleave: neither subject is starved while the other is heavily weighted", () => {
	// Networks has the nearer exam and every topic is heavily assessed: without balancing it would take every slot.
	const nets = Array.from({ length: 8 }, (_, i) => topic("nets", "Networks", "n" + i, { deadline: shiftDay(start, 9), examStats: stats(0.4, 1) }));
	const os = Array.from({ length: 8 }, (_, i) => topic("os", "Systems", "o" + i, { deadline: shiftDay(start, 10) }));
	const daily = [90, 90, 90, 90, 90, 90, 90];
	const { days } = scheduleStudy([...nets, ...os], start, daily, new Set(), 9);
	const share = (subject: string, upTo: number) => days.slice(0, upTo).flatMap(d => d.tasks).filter(t => t.topic.subject === subject).length;
	// Every 2-day window gives both subjects at least one session.
	for (let i = 0; i + 2 <= days.length; i++) {
		const window = days.slice(i, i + 2).flatMap(d => d.tasks.map(t => t.topic.subject));
		assert.ok(window.includes("Networks") && window.includes("Systems"), `days ${i}-${i + 1}: ${window.join(", ")}`);
	}
	// Over the run-up neither subject gets less than a third of the sessions.
	const total = share("Networks", 9) + share("Systems", 9);
	assert.ok(share("Systems", 9) >= total / 3 && share("Networks", 9) >= total / 3, `${share("Networks", 9)} vs ${share("Systems", 9)}`);
	// The day before an exam still belongs to that exam.
	const eve = days[8]!.tasks.map(t => t.topic.subject);
	assert.ok(eve.length && eve.every(s => s === "Networks"), eve.join(", "));
});

test("subject choices: excluded subjects and dropped topics leave the plan, short reviews shrink lessons, priority reorders", () => {
	const a = topic("a", "Algebra", "a1", { deadline: shiftDay(start, 20) });
	const prereq = topic("a", "Algebra", "a0");
	const child = topic("a", "Algebra", "a2", {}, 30);
	child.node.prerequisites = ["a0"];
	const b = topic("b", "Biology", "b1", { deadline: shiftDay(start, 20) });
	const base = settings({ subjects: {
		a: { included: true, priority: "normal", droppedNodeIds: ["a0"], shortenedNodeIds: ["a1"] },
		b: { included: false, priority: "normal", droppedNodeIds: [], shortenedNodeIds: [] },
	} });
	const opts = scheduleOptionsFor(base);
	assert.deepEqual(plannedTasksForTopic(b, opts), []);
	assert.deepEqual(plannedTasksForTopic(prereq, opts), []);
	const short = plannedTasksForTopic(a, opts).find(t => t.mode === "teach")!;
	assert.equal(short.minutes, SHORT_REVIEW_MINUTES);
	assert.equal(short.id, tasksForTopic(a).find(t => t.mode === "teach")!.id, "condensing keeps the task id so checkmarks stay valid");
	const { days } = scheduleCalendar({ topics: [a, prereq, child, b], start, settings: base, horizon: 14 });
	const planned = days.flatMap(d => d.tasks);
	assert.ok(planned.some(t => t.topic === child), "a dropped prerequisite does not block the topics after it");
	assert.ok(!planned.some(t => t.topic === b || t.topic === prereq));
	// Priority: a low-priority subject waits for an equal high-priority one.
	const x = topic("x", "Xenon", "x1"), y = topic("y", "Yttrium", "y1");
	const first = (s: StudyCalendarSettings) => scheduleCalendar({ topics: [x, y], start, settings: s, horizon: 1 }).days[0]!.tasks[0]!.topic.goalId;
	assert.equal(first(settings({ weekly: Array(7).fill(30), subjects: { x: { included: true, priority: "low", droppedNodeIds: [], shortenedNodeIds: [] } } })), "y");
	assert.equal(first(settings({ weekly: Array(7).fill(30), subjects: { y: { included: true, priority: "low", droppedNodeIds: [], shortenedNodeIds: [] } } })), "x");
});

test("when time does not fit, topics are ranked and concrete options free the minutes they claim", () => {
	const deadline = shiftDay(start, 5); // Mon–Fri before the exam
	const heavy = topic("g", "Concurrency", "heavy", { deadline, examStats: stats(0.5, 1), sources: [{ id: "f1", path: "a", kind: "theory", score: 1, reason: "" }] });
	const weak = topic("g", "Concurrency", "weak", { deadline, status: "watchpoint" });
	const low1 = topic("g", "Concurrency", "low1", { deadline, examStats: stats(0, 0) });
	const low2 = topic("g", "Concurrency", "low2", { deadline, examStats: stats(0, 0) });
	const optional = topic("g", "Concurrency", "opt", { deadline, examStats: stats(0, 0) });
	optional.node.optional = true;
	const basis = topic("g", "Concurrency", "basis", { deadline, examStats: stats(0, 0) });
	const built = topic("g", "Concurrency", "built", { deadline, examStats: stats(0.2, 0.75) });
	built.node.prerequisites = ["basis"];
	const topics = [heavy, weak, low1, low2, optional, basis, built];
	const input = { topics, start, settings: settings({ weekly: [90, 90, 90, 90, 90, 0, 0] }),
		documents: [{ id: "f1", worth: "essential" as const }], horizon: 30 };

	const ranking = rankTopicPriorities(input);
	assert.equal(ranking[0]!.nodeId, "heavy", "heavily assessed, essential material and near exam ranks first");
	assert.deepEqual(ranking[0]!.factors, { proximity: 30, examWeight: 24, masteryGap: 20, worth: 10 });
	assert.match(ranking[0]!.reasons.join(" · "), /Exam in 5 days · 50% of past exams, in 4\/4 sittings · Not started · Best material: essential/);
	assert.equal(ranking.at(-1)!.nodeId, "opt", "optional topics come last");
	assert.equal(ranking.find(r => r.nodeId === "basis")!.prerequisiteOfPlanned, true);

	const proposal = proposeStudyPriorities(input);
	const before = proposal.coverage[0]!;
	assert.ok(before.unscheduledMinutes > 0 && before.coverage < 1);
	assert.equal(proposal.unscheduledMinutes, before.unscheduledMinutes);
	assert.deepEqual(proposal.options.map(o => o.id), ["drop_topics:g", "shorten_lessons:g", "add_time:g"]);
	// Deterministic: the same input proposes the same options.
	assert.deepEqual(proposeStudyPriorities(input).options, proposal.options);

	const drop = proposal.options[0]!;
	assert.ok(!drop.nodeIds!.includes("heavy") && !drop.nodeIds!.includes("basis"), "never drops heavy topics or prerequisites of kept ones");
	assert.equal(drop.nodeIds![0], "opt", "drops the lowest-ranked first");
	const droppedMinutes = minutes(topics.filter(t => drop.nodeIds!.includes(t.node.id)).flatMap(t => tasksForTopic(t)));
	assert.equal(drop.minutes, droppedMinutes);
	assert.ok(drop.minutes >= before.unscheduledMinutes, "drops enough to cover the gap");
	assert.match(drop.title, new RegExp(`Leave out ${drop.nodeIds!.length} low-weight topics? of Concurrency`));
	const afterDrop = planCoverage({ ...input, settings: applyPriorityOption(input.settings, drop) })[0]!;
	assert.equal(afterDrop.plannedMinutes, before.plannedMinutes - drop.minutes, "applying frees exactly the minutes it claims");
	assert.deepEqual(drop.projected[0], afterDrop);
	assert.ok(afterDrop.coverage > before.coverage);
	// New topics are packed first with the exam this close (NEW_TOPIC_BONUS), so two topics free enough time.
	assert.deepEqual(drop.nodeIds, ["opt", "weak"]);
	assert.equal(afterDrop.coverage, 1, "everything left fits once the low-weight topics are out");
	assert.equal(afterDrop.topicsLeftOut, 2);

	const shorten = proposal.options[1]!;
	const applied = applyPriorityOption(input.settings, shorten);
	assert.deepEqual(applied.subjects.g!.shortenedNodeIds, [...shorten.nodeIds!].sort());
	const afterShort = planCoverage({ ...input, settings: applied })[0]!;
	assert.equal(afterShort.plannedMinutes, before.plannedMinutes - shorten.minutes);
	assert.match(shorten.title, /into 15-minute reviews/);

	const add = proposal.options[2]!;
	assert.deepEqual(Object.keys(add.dates!), [0, 1, 2, 3, 4].map(i => shiftDay(start, i)), "only days before the exam");
	const extra = add.dates![start]! - 90;
	assert.equal(extra % 5, 0);
	assert.equal(add.minutes, extra * 5);
	assert.ok(add.minutes >= before.unscheduledMinutes);
	const withTime = applyPriorityOption(input.settings, add);
	const days = scheduleCalendar({ ...input, settings: withTime }).days.slice(0, 5);
	assert.equal(minutes(days.map(d => ({ minutes: d.available }))), 5 * 90 + add.minutes, "the added minutes are available");
	assert.deepEqual(add.projected, planCoverage({ ...input, settings: withTime }));

	// Once everything fits there is nothing to propose.
	assert.deepEqual(proposeStudyPriorities({ ...input, settings: settings({ weekly: Array(7).fill(600) }) }).options, []);
});

test("options are per subject and an excluded subject gets none", () => {
	const deadline = shiftDay(start, 3);
	const topics = [
		...Array.from({ length: 4 }, (_, i) => topic("a", "Algebra", "a" + i, { deadline })),
		...Array.from({ length: 4 }, (_, i) => topic("b", "Biology", "b" + i, { deadline })),
	];
	const input = { topics, start, settings: settings({ weekly: Array(7).fill(60) }), horizon: 10 };
	const ids = proposeStudyPriorities(input).options.map(o => o.id);
	assert.ok(ids.some(id => id.endsWith(":a")) && ids.some(id => id.endsWith(":b")), ids.join(", "));
	const excluded = proposeStudyPriorities({ ...input, settings: { ...input.settings,
		subjects: { b: { included: false, priority: "normal", droppedNodeIds: [], shortenedNodeIds: [] } } } });
	assert.ok(excluded.options.every(o => o.goalId === "a"));
	assert.equal(excluded.coverage.find(c => c.goalId === "b")!.topicsLeftOut, 4);
});
