import assert from "node:assert/strict";
import { test } from "node:test";
import {
	analyzeExams, classifyExercise, estimateDifficulty, parsePoints, summarizeExamAnalysis, type ExamDocument,
} from "../src/core/goals/exam-analysis.ts";
import { examPriority, scheduleStudy, tasksForTopic, type StudyTopic } from "../src/core/goals/study-planner.ts";
import type { RoadmapNode } from "../src/core/contracts/goals.ts";
import { examAnalysisDocuments, inspectStudySources, rateMaterials } from "../src/server/study-index.ts";

const node = (id: string, title: string, prerequisites: string[] = []): RoadmapNode => ({
	id, moduleId: "m", title, description: "", operators: [], competencyIds: [], prerequisites, estimatedMinutes: 30,
});
const exam = (id: string, path: string, ...pages: string[]): ExamDocument => ({
	id, path: "library://Concurrencia/Exámenes/" + path, pages: pages.map((text, i) => ({ number: i + 1, text })),
});

const nodes = [
	node("sem", "Semáforos"),
	node("mon", "Monitores"),
	node("plan", "Planificación de procesos"),
	node("mem", "Memoria virtual"),
];

const enero2023 = exam("e1", "Examen enero 2023.pdf", [
	"# Examen de Concurrencia — Convocatoria ordinaria",
	"Duración: 3 horas. Total 10 puntos.",
	"## Ejercicio 1 (2,5 puntos)",
	"Explica qué es un semáforo y define las operaciones wait y signal. Razona las ventajas frente a la espera activa.",
	"## Ejercicio 2 (4,5 puntos)",
	"Implementa un monitor en Java que resuelva el problema del buffer acotado usando semáforos para la exclusión mutua.",
	"a) Escribe el código del monitor.",
	"b) Justifica que no hay interbloqueo.",
	"c) Indica la complejidad de cada operación.",
	"## Ejercicio 3 (3 puntos)",
	"Dada la tabla de procesos, simula paso a paso la planificación de procesos con Round Robin (quantum 2) y dibuja el diagrama de Gantt.",
	"Calcula el tiempo medio de espera. P1 llega en 0 con ráfaga 5, P2 en 1 con 3, P3 en 2 con 8, P4 en 3 con 6.",
].join("\n"));

const junio2023 = exam("e2", "Examen junio 2023.pdf",
	"Convocatoria extraordinaria\nPregunta 1. (3 pts)\nDiseña un monitor para un puente de un solo carril. Los monitores deben usar variables de condición; usa semáforos solo para la exclusión mutua.",
	"Pregunta 2 (2 puntos)\nCalcula los fallos de página de la memoria virtual con LRU para la cadena de referencias 1 2 3 4 1 2 5 1 2 3 4 5 y 3 marcos.\n" +
	"Pregunta 3 (5 puntos)\nSimula la planificación de procesos SJF para los procesos del ejercicio anterior. Calcula el tiempo de retorno de cada proceso y su tiempo de espera.");

const parcial2024 = exam("e3", "Parcial 1 2024.pdf",
	"Exercise 1\nImplement monitores for the readers-writers problem. Monitores must use semaforos for mutual exclusion and condition variables for waiting.\n" +
	"Exercise 2\nSimulate the planificación de procesos with priorities and compute the average waiting time for four processes.");

test("splits Spanish and English exams into exercises with points, pages and sittings", () => {
	const analysis = analyzeExams([enero2023, junio2023, parcial2024], nodes);
	assert.equal(analysis.sittings.length, 3);
	assert.deepEqual(analysis.sittings.map(s => s.label), ["Ordinaria January 2023", "Extraordinaria June 2023", "Parcial 1 2024"]);
	assert.deepEqual(analysis.sittings.map(s => s.year), [2023, 2023, 2024]);
	const e1 = analysis.exercises.filter(e => e.documentId === "e1");
	assert.deepEqual(e1.map(e => e.label), ["Ejercicio 1", "Ejercicio 2", "Ejercicio 3"]);
	assert.deepEqual(e1.map(e => e.points), [2.5, 4.5, 3]);
	const e2 = analysis.exercises.filter(e => e.documentId === "e2");
	assert.deepEqual(e2.map(e => [e.label, e.points, e.page]), [["Pregunta 1", 3, 1], ["Pregunta 2", 2, 2], ["Pregunta 3", 5, 2]]);
	const e3 = analysis.exercises.filter(e => e.documentId === "e3");
	assert.deepEqual(e3.map(e => [e.label, e.points]), [["Exercise 1", undefined], ["Exercise 2", undefined]]);
	// The preamble ("Total 10 puntos") is not an exercise.
	assert.equal(analysis.exercises.length, 8);
	assert.equal(e1[1]!.subparts, 3);
});

test("parses comma and dot decimals and the usual point markers", () => {
	assert.equal(parsePoints("Ejercicio 3 (2,5 puntos)"), 2.5);
	assert.equal(parsePoints("Problema 2 — 1.75 pts"), 1.75);
	assert.equal(parsePoints("Question 4 [3 points]"), 3);
	assert.equal(parsePoints("Aufgabe 1 (4 Punkte)"), 4);
	assert.equal(parsePoints("Cuestión 2 [1,5 p]"), 1.5);
	assert.equal(parsePoints("Pregunta 5. Puntuación: 2"), 2);
	assert.equal(parsePoints("Ejercicio 1 (1 punto)"), 1);
	assert.equal(parsePoints("Ejercicio 3: el proceso 4 llega en 2"), undefined);
});

test("splits headings in markdown, roman numerals and continuations, and keeps points from a marking table", () => {
	const doc = exam("t", "Examen final 2022.md",
		"| Ejercicio 1: 2 puntos |\n| Ejercicio 2: 8 puntos |\n\n**Problema I.** Calcula los fallos de página de la memoria virtual con FIFO y tres marcos para la cadena dada.",
		"Problema II\nDemuestra que el algoritmo de memoria virtual óptimo no sufre la anomalía de Belady. Razona con detalle cada paso del argumento.\n" +
		"Problema II (continuación)\nComo segundo paso, considera ahora cuatro marcos y repite el razonamiento sobre la memoria virtual.");
	const analysis = analyzeExams([doc], nodes);
	assert.deepEqual(analysis.exercises.map(e => e.label), ["Ejercicio 1", "Ejercicio 2", "Problema 1", "Problema 2"]);
	assert.equal(analysis.exercises[3]!.page, 2);
	assert.equal(analysis.exercises[3]!.heading, "Problema II");
	assert.match(analysis.exercises[2]!.heading, /^Problema I\./);
	assert.equal(analysis.exercises.filter(e => e.label === "Problema 2").length, 1, "the continuation joins its exercise");
	assert.equal(analysis.sittings[0]!.session, "Final");

	const table = exam("u", "Examen enero 2021.md",
		"Ejercicio 1: 4 puntos\nEjercicio 2: 6 puntos\n\nEjercicio 1\nExplica los semáforos binarios y generales y cuándo usar cada uno en la práctica.\n" +
		"Ejercicio 2\nImplementa un monitor que resuelva el problema de los filósofos con semáforos.");
	const parsed = analyzeExams([table], nodes);
	assert.deepEqual(parsed.exercises.map(e => [e.label, e.points]), [["Ejercicio 1", 4], ["Ejercicio 2", 6]]);
});

test("sums sub-part points when the heading has none", () => {
	const doc = exam("s", "Examen junio 2022.md",
		"Ejercicio 1\nSobre la memoria virtual:\na) (1 punto) Define paginación bajo demanda.\nb) (1,5 puntos) Calcula los fallos de página con LRU.\nc) (0,5 puntos) Compara con FIFO.");
	const [exercise] = analyzeExams([doc], nodes).exercises;
	assert.equal(exercise!.subparts, 3);
	assert.equal(exercise!.points, 3);
});

test("a paper without exercise headings counts as one whole-exam exercise", () => {
	const doc = exam("w", "Examen mayo 2020.md", "Responde: ¿qué ventajas tiene la memoria virtual frente al intercambio de procesos completos?");
	const analysis = analyzeExams([doc], nodes);
	assert.equal(analysis.exercises.length, 1);
	assert.equal(analysis.exercises[0]!.label, "Whole exam");
	assert.deepEqual(analysis.exercises[0]!.topics, ["mem"]);
});

test("maps exercises to plan topics accent-insensitively, with singular/plural forms", () => {
	const analysis = analyzeExams([enero2023, junio2023, parcial2024], nodes);
	const topicsOf = (label: string, doc: string) => analysis.exercises.find(e => e.label === label && e.documentId === doc)!.topics;
	assert.deepEqual(topicsOf("Ejercicio 1", "e1"), ["sem"]);
	// "Implementa un monitor … usando semáforos": monitor is singular in the text, plural in the plan.
	// Both terms fully match; the topic named first is the main one, the other is related.
	assert.deepEqual(topicsOf("Ejercicio 2", "e1"), ["mon"]);
	assert.deepEqual(analysis.exercises.find(e => e.label === "Ejercicio 2" && e.documentId === "e1")!.related, ["sem"]);
	assert.deepEqual(topicsOf("Ejercicio 3", "e1"), ["plan"]);
	assert.deepEqual(topicsOf("Pregunta 2", "e2"), ["mem"]);
	// English paper with Spanish topic words (no accents) still maps.
	assert.deepEqual(topicsOf("Exercise 2", "e3"), ["plan"]);
	assert.equal(analysis.unmatched, 0);
});

test("frequency counts sittings and weight is the share of points", () => {
	const analysis = analyzeExams([enero2023, junio2023], nodes);
	assert.equal(analysis.weightBasis, "points");
	const total = 2.5 + 4.5 + 3 + 3 + 2 + 5;
	const plan = analysis.topics.plan!;
	assert.equal(plan.exercises, 2);
	assert.equal(plan.sittings, 2);
	assert.equal(plan.totalSittings, 2);
	assert.equal(plan.frequency, 1);
	assert.ok(Math.abs(plan.weight - 8 / total) < 1e-9);
	const mem = analysis.topics.mem!;
	assert.equal(mem.frequency, 0.5);
	assert.ok(Math.abs(mem.weight - 2 / total) < 1e-9);
	assert.equal(mem.lastYear, 2023);
	assert.equal(mem.lastSitting, "Extraordinaria June 2023");
	// Shares never exceed the whole, even when an exercise has two main topics.
	const sum = Object.values(analysis.topics).reduce((s, t) => s + t.weight, 0);
	assert.ok(sum <= 1 + 1e-9);
});

test("falls back to the share of exercises without points, and imputes missing points in mixed papers", () => {
	const plain = analyzeExams([parcial2024], nodes);
	assert.equal(plain.weightBasis, "exercises");
	assert.equal(plain.topics.plan!.weight, 0.5);
	const mixed = analyzeExams([enero2023, parcial2024], nodes);
	assert.equal(mixed.weightBasis, "mixed");
	// Parcial exercises take the overall average (10 / 3 points each).
	const avg = 10 / 3;
	const total = 10 + 2 * avg;
	assert.ok(Math.abs(mixed.topics.plan!.weight - (3 + avg) / total) < 1e-9);
});

test("trend compares recent sittings against older ones", () => {
	const old = (id: string, name: string, body: string) => exam(id, name, "Ejercicio 1 (5 puntos)\n" + body);
	const memory = "Calcula los fallos de página de la memoria virtual con LRU.";
	const sems = "Explica los semáforos y sus operaciones atómicas en detalle.";
	const analysis = analyzeExams([
		old("a", "Examen enero 2019.md", memory), old("b", "Examen enero 2020.md", memory),
		old("c", "Examen enero 2023.md", sems), old("d", "Examen enero 2024.md", sems),
	], nodes);
	assert.equal(analysis.topics.mem!.trend, "falling");
	assert.equal(analysis.topics.sem!.trend, "rising");
	assert.equal(analysis.topics.plan!.trend, "steady");
	assert.equal(analyzeExams([old("x", "Examen.md", memory)], nodes).topics.mem!.trend, "unknown");
});

test("classifies exercise types in Spanish and English", () => {
	assert.equal(classifyExercise("Explica qué es un semáforo y define wait y signal.").type, "theory");
	assert.equal(classifyExercise("Implementa en Java una función que ordene el vector.").type, "code");
	assert.equal(classifyExercise("Write a function that returns the median.\n```c\nint median(int *v);\n```").type, "code");
	assert.equal(classifyExercise("Demuestra por inducción que T(n) = O(n log n).").type, "proof");
	assert.equal(classifyExercise("Prove that the language is not regular.").type, "proof");
	assert.equal(classifyExercise("Simula paso a paso la ejecución y dibuja el diagrama de Gantt.").type, "trace");
	assert.equal(classifyExercise("What is printed by the following program? Trace it step by step.").type, "trace");
	assert.equal(classifyExercise("Diseña el diagrama de clases UML del sistema de reservas.").type, "design");
	assert.equal(classifyExercise("Calcula el tiempo medio de espera para los procesos dados.").type, "problem");
	assert.equal(classifyExercise("Preguntas tipo test. Marca la respuesta correcta.").type, "short_questions");
	const many = "Cuestiones\na) uno dos\nb) tres cuatro\nc) cinco seis\nd) siete ocho\ne) nueve diez";
	assert.equal(classifyExercise(many, "Cuestión 1", 5).type, "short_questions");
	// Generic "Problema" heading without keywords is a problem; a bare "Pregunta" a theory question.
	assert.equal(classifyExercise("El sistema tiene tres procesos.", "Problema 1").type, "problem");
	assert.equal(classifyExercise("El sistema tiene tres procesos.", "Pregunta 1").type, "theory");
	const analysis = analyzeExams([enero2023], nodes);
	assert.deepEqual(analysis.exercises.map(e => e.type), ["theory", "code", "trace"]);
});

test("estimates difficulty from points, length, sub-parts and wording, with a justification", () => {
	const hard = estimateDifficulty({
		text: "Demuestra que el algoritmo es correcto e implementa una versión eficiente. " + "palabra ".repeat(200),
		points: 4, averagePoints: 2, subparts: 4, type: "proof",
	});
	assert.equal(hard.level, "hard");
	assert.match(hard.justification, /^Hard: 4 pts, 2× the paper's average; long statement/);
	assert.match(hard.justification, /4 sub-parts/);
	assert.match(hard.justification, /asks to demuestra, implementa, eficiente/);
	const easy = estimateDifficulty({ text: "Define semáforo.", points: 0.5, averagePoints: 2, subparts: 0, type: "theory" });
	assert.equal(easy.level, "easy");
	assert.match(easy.justification, /^Easy: .*short statement.*recall wording \(define\)/);
	const analysis = analyzeExams([enero2023], nodes);
	const [e1, e2] = analysis.exercises;
	assert.ok(e2!.difficulty.score > e1!.difficulty.score, "the long multi-part implementation outranks the definition");
	assert.equal(analysis.topics.mon!.difficulty?.level, e2!.difficulty.level);
	assert.match(analysis.topics.mon!.difficulty!.justification, /Hardest: Ejercicio 2 \(Ordinaria January 2023\)/);
});

test("infers prerequisites from co-occurrence and keeps plan prerequisites", () => {
	const plan = [node("sem", "Semáforos"), node("mon", "Monitores", []), node("mem", "Memoria virtual"), node("plan", "Planificación de procesos", ["mem"])];
	const analysis = analyzeExams([enero2023, junio2023, parcial2024], plan);
	const mon = analysis.topics.mon!;
	const inferred = mon.prerequisites.find(p => p.inferred);
	assert.equal(inferred?.nodeId, "sem");
	assert.match(inferred!.evidence, /past-exam exercises on this topic also use "Semáforos"/);
	// The reverse direction is not suggested, and no topic gets itself.
	assert.ok(!analysis.topics.sem!.prerequisites.some(p => p.nodeId === "mon"));
	const planTopic = analysis.topics.plan!;
	assert.deepEqual(planTopic.prerequisites, [{ nodeId: "mem", title: "Memoria virtual", inferred: false, evidence: "In the study plan" }]);
	// A higher threshold drops the suggestion.
	assert.equal(analyzeExams([enero2023, junio2023, parcial2024], plan, { minPrerequisiteSupport: 9 }).inferredPrerequisites.length, 0);
});

test("no past exams gives an empty analysis", () => {
	const analysis = analyzeExams([], nodes);
	assert.deepEqual(analysis.sittings, []);
	assert.deepEqual(analysis.topics, {});
	assert.deepEqual(summarizeExamAnalysis(analysis), { sittings: [], exercises: 0, unmatched: 0, weightBasis: "exercises" });
	assert.deepEqual(analyzeExams([exam("empty", "Examen 2020.pdf", "   ")], nodes).sittings, []);
});

test("practice lists the dominant type first and high-weight topics get past-exam practice", () => {
	const analysis = analyzeExams([enero2023, junio2023, parcial2024], nodes);
	const plan = analysis.topics.plan!;
	assert.equal(plan.dominantType, "trace");
	assert.equal(plan.practice[0]!.type, "trace");
	assert.equal(plan.practice[0]!.sitting, "Parcial 1 2024", "newest sitting first");
	const topic: StudyTopic = { goalId: "g", subject: "SO", status: "consolidated", due: null, exams: 0, sources: [], node: nodes[2]!, examStats: plan };
	const tasks = tasksForTopic({ ...topic, status: "with_hints" });
	const past = tasks.find(t => t.reason.startsWith("Past-exam practice"));
	assert.ok(past, "heavy topic gets a past-exam practice task");
	assert.equal(past!.source?.kind, "exam");
	assert.equal(past!.source?.exercise, "Exercise 2");
	assert.match(past!.reason, /Trace \/ simulation · \d+% of exam points, 3\/3 sittings/);
	const light = tasksForTopic({ ...topic, status: "with_hints", examStats: { ...plan, weight: 0.05, frequency: 0.2, sittings: 1 } });
	assert.ok(!light.some(t => t.reason.startsWith("Past-exam practice")));
});

test("prioritization follows exam weight", () => {
	const base = analyzeExams([enero2023, junio2023], nodes).topics.mem!;
	const make = (id: string, weight: number, frequency: number): StudyTopic => ({
		goalId: "g", subject: "S" + id, deadline: "2027-03-01", status: "consolidated", due: "refresh_check", exams: 0, sources: [],
		node: node(id, "Topic " + id), examStats: { ...base, nodeId: id, weight, frequency },
	});
	const first = (a: StudyTopic, b: StudyTopic) => scheduleStudy([a, b], "2027-01-04", [15, 15, 15, 15, 15, 15, 15], new Set(), 1).days[0]!.tasks[0]!.topic.node.id;
	assert.equal(first(make("a", 0.4, 1), make("b", 0.05, 0.5)), "a");
	assert.equal(first(make("a", 0.05, 0.5), make("b", 0.4, 1)), "b");
	assert.ok(examPriority(make("a", 0.4, 1)) > examPriority(make("a", 0.05, 0.5)));
	// Without an analysis the matching file count still applies.
	assert.equal(examPriority({ exams: 3 }), 9);
});

test("server input excludes answer keys and hidden copies, and feeds real extracted pages", async () => {
	const file = (name: string, text: string) => ({
		sourceId: name, sourceKind: "library_file" as const, displayName: "library://SO/" + name, bytes: Buffer.from(text), mimeType: "text/markdown" as const,
	});
	const text = "Ejercicio 1 (2,5 puntos)\nCalcula los fallos de página de la memoria virtual con LRU.";
	const docs = rateMaterials(await inspectStudySources([
		file("Exámenes/Examen enero 2023.md", text), file("Exámenes/Examen enero 2023 copia.md", text),
		file("Exámenes/Solución enero 2023.md", text), file("Tema 3 Memoria virtual.md", "Memoria virtual y paginación"),
	]), nodes);
	const input = examAnalysisDocuments(docs);
	assert.deepEqual(input.map(d => d.id), ["Exámenes/Examen enero 2023.md"]);
	const analysis = analyzeExams(input, nodes);
	assert.equal(analysis.topics.mem!.weight, 1);
	assert.equal(analysis.exercises[0]!.points, 2.5);
});
