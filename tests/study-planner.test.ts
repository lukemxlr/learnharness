import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyReading, scheduleStudy, shiftDay, tasksForTopic, type StudyTopic } from "../src/core/goals/study-planner.ts";
import { inspectStudySources, lessonReadingBrief, matchReadings, studyDigest, suggestSources } from "../src/server/study-index.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const topic: StudyTopic = {
	goalId: "one", subject: "Concurrency", status: "untested", due: null, exams: 0, sources: [],
	node: { id: "n", moduleId: "m", title: "Monitores: ejercicios de diseño", description: "", operators: [],
		competencyIds: [], prerequisites: [], estimatedMinutes: 30 },
};
const start = "2027-01-04"; // Monday
const week = [60, 60, 60, 60, 60, 0, 0];
const file = (name: string, text: string) => ({
	sourceId: name, sourceKind: "library_file" as const, displayName: "library://Course/" + name,
	bytes: Buffer.from(text), mimeType: "text/markdown" as const,
});

test("separates syllabi, papers and solutions and uses Spanish folders", () => {
	assert.equal(classifyReading("Guía docente.pdf"), "syllabus");
	assert.equal(classifyReading("Exámenes anteriores/2025-01-01.pdf"), "exam");
	assert.equal(classifyReading("Exámenes anteriores/SOLUCIÓN.pdf"), "solution");
	assert.equal(classifyReading("Bibliografía/Libro de apoyo.pdf"), "reference");
	assert.equal(classifyReading("Calendario grupo 423.pdf"), "admin");
});

test("indexes beyond 40, maps exercises and points, and excludes duplicate content and answer keys", async () => {
	const files = [
		...Array.from({ length: 45 }, (_, i) => file(i + ".md", "Networking " + i)),
		file("Lección 07 - Monitores.md", "Monitores y variables de condición"),
		file("Sesiones 10-12 - Monitores.md", "Ejercicio 2. Implementar monitores"),
		file("Exámenes anteriores/2026.md", "Ejercicio 3 (4 puntos)\nDiseñar monitores concurrentes"),
		file("Exámenes anteriores/copia.md", "Ejercicio 3 (4 puntos)\nDiseñar monitores concurrentes"),
		file("SOLUCIÓN Monitores.md", "Private answer key"),
	];
	const docs = await inspectStudySources(files);
	const matched = matchReadings(topic.node, docs);
	assert.equal(matched.exams, 1);
	assert.equal(matched.sources[0]?.id, files[45]!.sourceId);
	assert.equal(matched.sources[1]?.kind, "exercise");
	assert.equal(matched.sources[2]?.exercise, "Ejercicio 3");
	assert.equal(matched.sources[2]?.points, 4);
	assert.equal(docs.filter(d => d.duplicate).length, 1);
	assert.equal(suggestSources([topic.node], docs)[0]?.sourceRef, files[45]?.displayName);
	assert.doesNotMatch(studyDigest(docs), /Private answer key/);
	const lesson = await lessonReadingBrief(topic.node, "teach", files);
	assert.ok(lesson.indexOf("Lección 07") < lesson.indexOf("Sesiones 10-12"));
	assert.doesNotMatch(lesson, /SOLUCIÓN/);
	const practice = await lessonReadingBrief(topic.node, "practice", files);
	assert.ok(practice.indexOf("Sesiones 10-12") < practice.indexOf("2026.md"));
	const paper = await lessonReadingBrief(topic.node, "practice", files, true);
	assert.ok(paper.indexOf("2026.md") < paper.indexOf("Sesiones 10-12"));
	const revoked = await lessonReadingBrief({ ...topic.node, sourceRef: files[45]!.displayName }, "teach", files.slice(0, 2));
	assert.doesNotMatch(revoked, /Lección 07/);
	assert.match(revoked, /No confident/);
	assert.equal(await lessonReadingBrief(topic.node, "teach", []), "");
});

test("PDF content beats a partial filename and returns a real page number", async () => {
	const pdf = tinyPdf([{ runs: [{ x: 30, y: 680, text: "Introduction to computer networks and protocol design" }] },
		{ runs: [{ x: 30, y: 680, text: "Distributed mutual exclusion and logical time in networks." }] }]);
	const docs = await inspectStudySources([file("Mutual exclusion.md", "Mutual exclusion"),
		{ ...file("Chapter 12.pdf", ""), bytes: pdf, mimeType: "application/pdf" }]);
	const result = matchReadings({ ...topic.node, title: "Distributed mutual exclusion" }, docs);
	assert.equal(result.sources[0]?.id, "Chapter 12.pdf");
	assert.equal(result.sources[0]?.page, 2);
});

test("exact dates and worksheet ranges beat generic mentions", async () => {
	const docs = await inspectStudySources([file("Sesiones 01-03.md", "Intro"), file("Sesiones 15-16.md", "Linda"),
		file("Exámenes/2026-01-09.md", "January"), file("Exámenes/2026-06-18.md", "June")]);
	assert.equal(matchReadings({ ...topic.node, title: "Linda: ejercicios de las sesiones 15-16" }, docs).sources[0]?.id, "Sesiones 15-16.md");
	assert.equal(matchReadings({ ...topic.node, title: "Simulacro de enero de 2026" }, docs).sources[0]?.id, "Exámenes/2026-01-09.md");
});

test("unreadable sources and scanned pages stay visible and failed reads can be retried", async () => {
	const [scan, broken] = await inspectStudySources([
		{ ...file("Scan.pdf", ""), bytes: tinyPdf([{ image: true }]), mimeType: "application/pdf" },
		{ ...file("Failed.md", ""), readBytes: () => { throw new Error("gone"); } },
	]);
	assert.ok(scan?.visual);
	assert.match(broken!.reason, /Could not read/);
	assert.ok((await inspectStudySources([file("Failed.md", "Restored")]))[0]?.pages.length);
	const abort = new AbortController();
	abort.abort();
	await assert.rejects(inspectStudySources([file("x", "x")], abort.signal), { name: "AbortError" });
});

test("one calendar shares daily capacity, orders prerequisites and stops before exams", () => {
	const prerequisite = { ...topic, node: { ...topic.node, id: "intro" } };
	const child = { ...topic, node: { ...topic.node, prerequisites: ["intro"] } };
	const other = { ...topic, goalId: "two", subject: "Networks", deadline: shiftDay(start, 1) };
	const { days, pending } = scheduleStudy([child, prerequisite, other], start, week, new Set(), 14);
	assert.equal(days[0]!.tasks[0]?.topic, other);
	assert.ok(pending.some(t => t.topic === other));
	assert.ok(days.slice(1).every(d => d.tasks.every(t => t.topic !== other)));
	for (const d of days) assert.ok(d.tasks.reduce((n, t) => n + t.minutes, 0) <= d.available);
	const order = days.flatMap(d => d.tasks.map(t => t.topic));
	assert.ok(order.indexOf(prerequisite) >= 0 && order.indexOf(prerequisite) < order.indexOf(child));
	assert.equal(days[5]?.tasks.length, 0);
	assert.equal(shiftDay("2028-02-28", 1), "2028-02-29");
});

test("weak evidence adds practice and consolidated topics return only when due", () => {
	assert.deepEqual(tasksForTopic({ ...topic, status: "consolidated" }), []);
	assert.deepEqual(tasksForTopic({ ...topic, status: "consolidated", due: "refresh_check" }).map(t => t.mode), ["refresh_check"]);
	const weak = { ...topic, status: "watchpoint" as const, exams: 3 };
	assert.equal(tasksForTopic(weak).filter(t => t.mode === "practice").length, 2);
	const id = tasksForTopic(weak)[0]!.id;
	assert.notEqual(tasksForTopic({ ...weak, evidenceAt: "2027-01-05" })[0]!.id, id);
	const res = scheduleStudy([weak], start, week, new Set([id]), 7, 45, new Set([shiftDay(start, 1)]));
	assert.equal(res.days[0]!.tasks.length, 0);
	assert.equal(res.days[1]!.tasks.length, 0);
	assert.ok(res.days.flatMap(d => d.tasks).every(t => t.id !== id));
	assert.ok(res.days[2]!.tasks.length);
	assert.equal(scheduleStudy([topic], start, Array(7).fill(0)).pending.length, tasksForTopic(topic).length);
});

test("future reviews respect the due date and marking today's lesson complete keeps the gap", () => {
	const review = { ...topic, status: "consolidated" as const, nextReview: "2027-01-07" };
	const { days } = scheduleStudy([review], start, week, new Set(), 5);
	assert.equal(days.flatMap(d => d.tasks).length, 1);
	assert.equal(days[3]?.tasks[0]?.mode, "refresh_check");
	const done = tasksForTopic(topic)[0]!.id;
	const updated = scheduleStudy([topic], start, week, new Set([done]), 7, 30, new Set(), new Map([[done, start]]));
	assert.equal(updated.days[0]!.tasks.length, 0);
	assert.equal(updated.days[1]!.tasks[0]?.mode, "practice");
});

test("excludes timetable and abbreviated answer files, and finds Spanish nominalizations", async () => {
	const docs = await inspectStudySources([file("calendarioTC_2627.pdf", "Decidibilidad"), file("2022-sol_nueva.pdf", "Decidibilidad"),
		file("Notes.md", "Lenguajes decidibles y semidecidibles")]);
	const found = matchReadings({ ...topic.node, title: "Decidibilidad, reconocibilidad y reducciones" }, docs);
	assert.deepEqual(found.sources.map(r => r.id), ["Notes.md"]);
});

test("a file named in the topic description is matched, and glued session numbers match the topic's range", async () => {
	const files = [
		file("Repaso - Cuestiones y ejercicios de concurrencia.md", "Concurrencia frente a paralelismo"),
		file("03-Sesiones07-08.md", "Pares e impares con Linda"),
		file("Otro.md", "Nada que ver"),
	];
	const docs = await inspectStudySources(files);
	const review = { title: "Repaso de errores y esquemas clave", description: "20 dic. Repaso - Cuestiones y ejercicios de concurrencia. Repite sin mirar." };
	assert.deepEqual(matchReadings(review, docs).sources.map(s => s.id), ["Repaso - Cuestiones y ejercicios de concurrencia.md"]);
	const linda = { title: "Linda: ejercicios de las sesiones 15-16 (pares/impares y pantano)", description: "" };
	const sheet = matchReadings(linda, docs).sources[0];
	assert.equal(sheet?.id, "03-Sesiones07-08.md");
	assert.equal(sheet?.kind, "exercise");
	assert.equal(sheet?.reason, "Matching lesson number");
});
