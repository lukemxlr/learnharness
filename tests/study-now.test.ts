import assert from "node:assert/strict";
import { test } from "node:test";
import { parseStudyBudget, sessionBudgetNote, studyNow } from "../src/core/goals/study-now.ts";
import { calendarPlan } from "../src/core/goals/study-priorities.ts";
import { defaultStudyCalendar } from "../src/core/goals/study-calendar.ts";
import type { StudyTopic } from "../src/core/goals/study-planner.ts";
import type { MasteryStatus } from "../src/core/contracts/learner.ts";

const topic = (id: string, title: string, status: MasteryStatus, opts: { weight?: number; evidenceAt?: string; prereq?: string[]; due?: StudyTopic["due"] } = {}): StudyTopic => ({
	goalId: "g", subject: "PSCD", deadline: "2026-12-21", status, due: opts.due ?? null, exams: 0, sources: [],
	...(opts.evidenceAt ? { evidenceAt: opts.evidenceAt } : {}),
	...(opts.weight !== undefined ? { examStats: { nodeId: id, exercises: 3, sittings: 10, totalSittings: 29, frequency: 0.3, weight: opts.weight,
		weightBasis: "points" as const, trend: "steady" as const, types: [], prerequisites: [], practice: [] } } : {}),
	node: { id, moduleId: "m", title, description: "", operators: [], competencyIds: [], prerequisites: opts.prereq ?? [], estimatedMinutes: 30 },
});

const topics = [
	topic("a", "Diseño con await", "with_hints", { weight: 0.04, evidenceAt: "2026-12-04" }),
	topic("b", "Monitores: ejercicios de diseño", "watchpoint", { weight: 0.2, evidenceAt: "2026-12-09", due: "blind_retest" }),
	topic("c", "Linda: ejercicios", "watchpoint", { weight: 0.19, evidenceAt: "2026-12-15" }),
	topic("d", "Semáforos", "consolidated", { weight: 0.12, evidenceAt: "2026-12-16" }),
	topic("e", "Simulacro cronometrado 1", "untested", { prereq: ["c"] }),
	topic("f", "Consenso", "untested", { prereq: ["c"] }),
];

test("status: weak by exam weight, fading by days without practice, solid apart", () => {
	const now = studyNow(topics, "2026-12-17", { minutes: 45, energy: "normal" });
	assert.equal(now.language, "es");
	assert.equal(now.daysToExam, 4);
	assert.deepEqual(now.weak.map(t => t.nodeId), ["b", "c", "a"]);
	assert.deepEqual(now.solid.map(t => t.nodeId), ["d"]);
	assert.equal(now.notStarted, 1, "the mock exam step is not a topic to learn");
});

test("choices: learn the next topic, weak spot, a different heavy topic for exam practice, and a mock exam", () => {
	const now = studyNow(topics, "2026-12-17", { minutes: 45, energy: "normal" });
	const by = Object.fromEntries(now.choices.map(c => [c.kind, c]));
	assert.equal(by.learn?.nodeId, "f");
	assert.equal(by.weak?.nodeId, "b");
	assert.equal(by.weak?.mode, "blind_retest", "a due check is done from memory");
	assert.equal(by.exam_practice?.nodeId, "c");
	assert.equal(by.exam_practice?.preferExam, true);
	assert.equal(by.mock_exam?.caution, undefined);
});

test("a tired or short day gets short reviews and cautions, never a refusal", () => {
	const now = studyNow(topics, "2026-12-17", { minutes: 20, energy: "tired" });
	const by = Object.fromEntries(now.choices.map(c => [c.kind, c]));
	assert.equal(by.weak?.mode, "refresh_check");
	assert.ok(by.learn?.caution);
	assert.ok(by.mock_exam?.caution);
	assert.equal(by.mock_exam?.minutes, 30);
});

test("budget parsing and the note added to the opening message", () => {
	assert.deepEqual(parseStudyBudget({ minutes: 20, energy: "tired" }), { minutes: 20, energy: "tired" });
	assert.deepEqual(parseStudyBudget({ minutes: 45, energy: "??" }), { minutes: 45, energy: "normal" });
	assert.equal(parseStudyBudget({ minutes: 1 }), undefined);
	assert.equal(parseStudyBudget("x"), undefined);
	assert.match(sessionBudgetNote({ minutes: 20, energy: "tired" }, "es")!, /20 minutos y voy cansado/);
	assert.match(sessionBudgetNote({ minutes: 90, energy: "fresh" }, "en")!, /90 minutes and I have energy/);
	assert.equal(sessionBudgetNote(undefined, "es"), undefined);
});

test("flexible calendar: a past planned session not done is not reported as missed", () => {
	const settings = { ...defaultStudyCalendar(), history: { "2026-12-16": [{ id: '["x"]', goalId: "g", nodeId: "b", mode: "practice" as const, minutes: 30, subject: "PSCD", title: "Monitores" }] } };
	const base = { topics, start: "2026-12-17", settings };
	assert.equal(calendarPlan({ ...base }).missed.length, 1, "without it, the same session is reported as missed");
	assert.deepEqual(calendarPlan({ ...base, flexible: true }).missed, []);
	assert.equal(calendarPlan({ ...base, flexible: true }).options.missed, undefined);
});

test("without weak topics, the weak-spot card offers a fading topic as due, not as weak", () => {
	const solidOnly = [topic("d", "Semáforos", "consolidated", { weight: 0.12, evidenceAt: "2026-12-05" }), topic("f", "Consenso", "untested")];
	const weak = studyNow(solidOnly, "2026-12-17", { minutes: 45, energy: "normal" }).choices.find(c => c.kind === "weak");
	assert.equal(weak?.nodeId, "d");
	assert.match(weak?.why ?? "", /12 (días|days)/);
	assert.doesNotMatch(weak?.why ?? "", /sin ayuda|unaided/);
});
