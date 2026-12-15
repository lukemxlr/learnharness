import assert from "node:assert/strict";
import { test } from "node:test";
import {
	NEW_TOPIC_BONUS, planKey, planTopicLaunch, scheduleStudy, shiftDay, tasksForTopic, type Reading, type StudyTopic,
} from "../src/core/goals/study-planner.ts";

const start = "2027-01-04"; // Monday
const lesson: Reading = { id: "lesson13", path: "library://course/Lección 7 - Algoritmos de consenso.pdf", kind: "theory", page: 1, score: 9, reason: "Lesson" };
const exam: Reading = { id: "exams", path: "library://course/Colección de exámenes.pdf", kind: "exam", page: 12, score: 4, reason: "Past exam", exercise: "Ejercicio 2", points: 3 };
const sheet: Reading = { id: "sheet", path: "library://course/Problemas consenso.pdf", kind: "exercise", page: 3, score: 5, reason: "Problems", exercise: "Problema 1" };

function topic(id: string, over: Partial<StudyTopic> = {}): StudyTopic {
	return {
		goalId: "conc", subject: "Concurrencia", deadline: shiftDay(start, 6), status: "untested", due: null, exams: 0, sources: [lesson, exam],
		node: { id, moduleId: "m", title: "Lección 7: algoritmos de consenso", description: "", operators: ["explicar Paxos"],
			competencyIds: [], prerequisites: [], estimatedMinutes: 40 },
		...over,
	};
}

test("an untested topic started from the topic list gets the calendar's teach plan and its calendar task", () => {
	const t = topic("n10");
	const plan = planTopicLaunch(t, "teach");
	assert.equal(plan.calendar, true);
	assert.equal(plan.task.id, tasksForTopic(t).find(x => x.mode === "teach")!.id, "same id as the calendar task, so evidence links");
	assert.match(plan.task.objective, /^Aprender Lección 7: algoritmos de consenso con Lección 7 - Algoritmos de consenso, p\. 1 y saber explicarlo con tus palabras\.$/);
	assert.equal(plan.task.passCriterion, "Explicar Lección 7: algoritmos de consenso con tus palabras y acertar al menos 2 de 3 preguntas de comprobación.");
	assert.deepEqual(plan.task.sources.map(s => [s.id, s.role, s.pages]), [["lesson13", "read", [1]], ["exams", "exercise", [12]]]);
});

test("a topic not in the calendar still gets a plan, unlinked", () => {
	const t = topic("n10");
	const left = planTopicLaunch(t, "teach", { options: { dropped: new Set([planKey("conc", "n10")]) } });
	assert.equal(left.calendar, false, "left out of the calendar: no calendar task to complete");
	assert.match(left.task.objective, /^Aprender Lección 7/);
	const done = new Set(tasksForTopic(t).map(x => x.id));
	assert.equal(planTopicLaunch(t, "teach", { done }).calendar, false, "already checked off: planned again, not linked");
	// A consolidated topic has no teach task in its plan: one is built for the requested mode.
	const consolidated = topic("n3", { status: "consolidated" });
	const built = planTopicLaunch(consolidated, "teach");
	assert.equal(built.calendar, false);
	assert.equal(built.task.mode, "teach");
	assert.equal(built.task.sources[0]?.id, "lesson13");
});

test("practice and retest launches pick the task of that mode; preferExam picks the past-exam exercise", () => {
	const t = topic("n10", { sources: [lesson, sheet, exam], exams: 2 });
	assert.equal(planTopicLaunch(t, "practice").task.sources[0]?.id, "sheet");
	const examPlan = planTopicLaunch(t, "practice", { preferExam: true });
	assert.equal(examPlan.task.source?.kind, "exam");
	const retest = planTopicLaunch(t, "blind_retest");
	assert.equal(retest.task.mode, "blind_retest");
	assert.deepEqual(retest.task.priorReview, [], "blind retests stay blind");
});

test("with the exam close, never-studied topics outrank short blind retests of studied topics", () => {
	const studied = Array.from({ length: 6 }, (_, i) => topic("s" + i, {
		status: "watchpoint", due: "blind_retest", evidenceAt: "2027-01-01T10:00:00Z", sources: [sheet],
		node: { id: "s" + i, moduleId: "m", title: "Studied topic " + i, description: "", operators: [], competencyIds: [], prerequisites: [], estimatedMinutes: 30 },
	}));
	const fresh = topic("n10");
	// 60 minutes a day for 5 days before the exam: not everything fits.
	const { days, pending } = scheduleStudy([...studied, fresh], start, [60, 60, 60, 60, 60, 60, 60]);
	const first = days[0]!.tasks;
	assert.equal(first[0]?.topic.node.id, "n10", "the new topic's lesson comes first");
	assert.equal(first[0]?.mode, "teach");
	assert.ok(!pending.some(t => t.topic.node.id === "n10" && t.mode === "teach"), "the new topic is not pushed out");
	assert.ok(NEW_TOPIC_BONUS > 28 + 16, "beats a due retest of a weak topic");
	// Far from the exam the bonus does not apply: due retests keep their usual priority.
	const far = scheduleStudy([...studied, topic("n10", { deadline: shiftDay(start, 60) })].map(t => ({ ...t, deadline: shiftDay(start, 60) })),
		start, [60, 60, 60, 60, 60, 60, 60]);
	assert.notEqual(far.days[0]!.tasks[0]?.topic.node.id, "n10");
});

test("glued numbers in file names: '02-Sesiones03-04' is a problem sheet and '05-Leccion05' a lecture", async () => {
	const { classifyReading } = await import("../src/core/goals/study-planner.ts");
	assert.equal(classifyReading("02-Sesiones03-04.pdf"), "exercise");
	assert.equal(classifyReading("03-Sesiones07-08.pdf"), "exercise");
	assert.equal(classifyReading("05-Leccion05 (1).pdf"), "theory");
	assert.equal(classifyReading("Leccion04 (1).pdf"), "theory");
});

test("practice uses the problem sheet before the lab, and reads the prerequisite's lecture when the topic has none", () => {
	const lab: Reading = { id: "lab5", path: "library://course/Enunciado práctica 5.pdf", kind: "lab", page: 1, score: 30, reason: "Lab" };
	const monitors = topic("n6", { status: "watchpoint", sources: [lesson, lab, sheet] });
	const practice = planTopicLaunch(monitors, "practice").task;
	assert.deepEqual(practice.sources.map(s => [s.id, s.role]), [["sheet", "exercise"], ["lesson13", "read"]]);
	// Linda exercises: only a session sheet matches; the theory comes from the prerequisite (Lección 5).
	const leccion11: Reading = { id: "l11", path: "library://course/05-Leccion05.pdf", kind: "theory", page: 1, score: 50, reason: "Lesson" };
	const linda = topic("n17", { status: "watchpoint", sources: [sheet, exam], prerequisiteTheory: [leccion11] });
	assert.deepEqual(planTopicLaunch(linda, "practice").task.sources.map(s => [s.id, s.role]), [["sheet", "exercise"], ["l11", "read"]]);
	assert.deepEqual(planTopicLaunch(linda, "blind_retest").task.sources.map(s => s.id), ["sheet"], "a blind check reads no theory");
	// A lesson is taught from the topic's own file, never from a prerequisite's lecture.
	const review = topic("n13", { sources: [{ ...sheet, id: "repaso", exercise: undefined }], prerequisiteTheory: [leccion11] });
	assert.equal(planTopicLaunch(review, "teach").task.sources[0]?.id, "repaso");
});

test("a mock exam topic is sat under exam conditions, not taught", () => {
	const mock = topic("n11", { sources: [lesson, exam],
		node: { id: "n11", moduleId: "m", title: "Simulacro cronometrado 1: semáforos y monitores", description: "", operators: [], competencyIds: [], prerequisites: [], estimatedMinutes: 80 } });
	const plan = planTopicLaunch(mock, "teach").task;
	assert.match(plan.objective, /^Hacer Simulacro cronometrado 1: semáforos y monitores en condiciones de examen: resolver Ejercicio 2 de Colección de exámenes en 80 minutos/);
	assert.match(plan.passCriterion, /^Terminar en 80 minutos sin pistas/);
	assert.deepEqual(plan.sources.map(s => [s.id, s.role]), [["exams", "exercise"]]);
});
