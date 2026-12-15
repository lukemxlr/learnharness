import assert from "node:assert/strict";
import { test } from "node:test";
import {
	analyzeExams, exerciseHeading, headingExerciseIds, idRanges, typeIndex, type ExamDocument,
} from "../src/core/goals/exam-analysis.ts";
import { headConcept, tasksForTopic, type StudyTopic } from "../src/core/goals/study-planner.ts";
import { splitTextSections, TEXT_SECTION_MAX_CHARS } from "../src/core/goals/text-sections.ts";
import type { RoadmapNode } from "../src/core/contracts/goals.ts";
import {
	applyExamOverlaps, checkPlannedSources, inspectStudySources, matchCourseReadings, matchReadings, textIndexPages,
	type IndexedDocument,
} from "../src/server/study-index.ts";
import { createGoalMaterialTools } from "../src/server/goal-material-tools.ts";

const node = (id: string, title: string, description = "", prerequisites: string[] = []): RoadmapNode => ({
	id, moduleId: "m", title, description, operators: [], competencyIds: [], prerequisites, estimatedMinutes: 30,
});
const doc = (id: string, path: string, kind: IndexedDocument["kind"], ...pages: string[]): IndexedDocument => ({
	id, path: "library://Concurrencia/" + path, kind, reason: "", pages: pages.map((text, i) => ({ number: i + 1, text })),
});
const md = (name: string, text: string) => ({
	sourceId: name, sourceKind: "library_file" as const, displayName: "library://Concurrencia/" + name,
	bytes: Buffer.from(text), mimeType: "text/markdown" as const,
});

const MESES = ["febrero", "septiembre"];
const TEMAS = ["semáforos", "monitores", "Linda", "canales síncronos", "algoritmos distribuidos"];

/** A synthetic collection of 30 sittings × 5 exercises (E1–E150), over 120 000 characters. */
function coleccion() {
	const out = [
		"# Colección de enunciados de exámenes de Concurrencia",
		"",
		"Recopilación de convocatorias anteriores, con un identificador por ejercicio.",
		"",
	];
	let id = 0;
	for (let year = 2011; year <= 2025; year++) {
		for (const [i, mes] of MESES.entries()) {
			out.push(`# Concurrencia — ${i + 1}ª Convocatoria · ${3 + i} de ${mes} de ${year}`, "");
			for (let k = 1; k <= 5; k++) {
				id++;
				const tema = TEMAS[(k - 1) % TEMAS.length]!;
				out.push(`## Ejercicio ${k} (2 puntos) · [E${id}]`, "", `**Tipo:** ${tema}`, "");
				for (let p = 0; p < 6; p++) {
					out.push(`Apartado ${p + 1} del ejercicio ${id} de ${year}: un sistema con ${id + p} procesos concurrentes comparte un recurso ` +
						`y debe coordinarse mediante ${tema}. Describe el invariante ${p} del enunciado ${id}, justifica la ausencia de bloqueo ` +
						`y razona la equidad del acceso para la variante ${year * 10 + p}.`);
				}
				out.push("");
			}
		}
	}
	return out.join("\n");
}
const COLECCION = coleccion();

test("a topic's head concept wins over incidental words: the Monitores lecture, not the one that mentions master-worker", () => {
	const docs = [
		doc("l07", "Teoría/Lección 07 - Monitores.pdf", "theory",
			"Lección 07. Monitores: definición, variables de condición y semántica de señalización.",
			"Ejemplo: lectores y escritores con un monitor."),
		doc("l09", "Teoría/Lección 09 - Paso síncrono de mensajes.pdf", "theory",
			"Lección 09. Canales síncronos.",
			"Esquema master worker: el master reparte 100 ficheros entre trabajadores; cada worker devuelve su resultado por un canal."),
	];
	const puente = node("n15", "Monitores: master-worker (100 ficheros, 4 trabajadores) y puente de un solo sentido");
	assert.deepEqual(headConcept(puente), ["monitores"]);
	assert.deepEqual(headConcept(node("x", "Paso de testigo: problemas completos")), ["paso", "testigo"]);
	assert.deepEqual(headConcept(node("x", "Simulacro cronometrado 1: semáforos y monitores")), []);
	assert.deepEqual(headConcept(node("x", "Lección 6: algoritmos de exclusión mutua")), []);
	const { sources } = matchReadings(puente, docs);
	const theory = sources.filter(s => s.kind === "theory");
	assert.equal(theory[0]?.id, "l07", "the lecture named after the head concept comes first");
	assert.equal(theory[0]?.page, 1, "and it is read from its start");
	assert.ok(theory[0]!.score > (theory.find(s => s.id === "l09")?.score ?? 0));
	// A singular form in the file name still names the concept.
	const singular = matchReadings(puente, [doc("m", "Teoría/Tema 7 - El monitor.pdf", "theory", "Tema 7. El monitor como mecanismo.")]);
	assert.equal(singular.sources[0]?.id, "m");
});

test("a topic on the same concept as its prerequisite also considers the prerequisite's lecture", () => {
	const docs = [
		doc("t7", "Apuntes/Tema 7.pdf", "theory", "Tema 7\n\nLos monitores encapsulan datos compartidos; los monitores usan variables de condición."),
		doc("t9", "Apuntes/Tema 9.pdf", "theory", "Tema 9. Un puente estrecho de un solo sentido con canales."),
	];
	const base = node("mon", "Monitores: ejercicios de diseño");
	const puente = node("puente", "Monitores: puente de un solo sentido", "", ["mon"]);
	// On its own terms the puente topic only finds the lecture on channels.
	assert.equal(matchReadings(puente, docs).sources.some(s => s.id === "t7"), false);
	const course = matchCourseReadings([base, puente], docs);
	const lecture = course.get("puente")!.sources.find(s => s.id === "t7");
	assert.ok(lecture, "the prerequisite's lecture on the same concept is a candidate");
	assert.equal(lecture.reason, "Lecture of the prerequisite on the same concept");
});

test("a Markdown collection over 120 000 characters is split into bounded sections and every exercise E1–E150 is indexed", async () => {
	assert.ok(COLECCION.length > 120_000);
	const { pages, limited } = textIndexPages(COLECCION);
	assert.equal(limited, false);
	assert.ok(pages.length >= 150);
	assert.ok(pages.every(p => p.text.length <= TEXT_SECTION_MAX_CHARS));
	const last = pages.find(p => p.text.includes("[E150]"))!;
	assert.match(last.heading!, /2ª Convocatoria · 4 de septiembre de 2025 › Ejercicio 5 \(2 puntos\) · \[E150\]/);
	assert.equal(last.anchor, "ejercicio-5-2-puntos--e150");
	// Section numbers are stable: the same text gives the same numbering.
	assert.deepEqual(splitTextSections(COLECCION).map(s => s.number), pages.map(p => p.number));

	const [indexed] = await inspectStudySources([md("Exámenes/Colección de enunciados.md", COLECCION)]);
	assert.equal(indexed!.kind, "exam");
	assert.equal(indexed!.reason.includes("partial index"), false);
	assert.equal(indexed!.pages.reduce((n, p) => n + p.text.length, 0) >= COLECCION.length - 200, true, "nothing is cut off");

	const analysis = analyzeExams([{ id: indexed!.id, path: indexed!.path, pages: indexed!.pages }], [node("sem", "Semáforos")]);
	assert.equal(analysis.exercises.length, 150);
	const labels = analysis.exercises.map(e => e.label);
	assert.equal(labels[0], "E1");
	assert.equal(labels.at(-1), "E150");
	assert.equal(analysis.exercises.at(-1)!.exerciseId, "E150");
	assert.equal(analysis.exercises[0]!.points, 2);
	// Each sitting comes from its top-level heading, not from the file name.
	assert.equal(analysis.sittings.length, 30);
	assert.equal(analysis.sittings[0]!.label, "Convocatoria 1 February 2011");
	assert.equal(analysis.sittings.at(-1)!.label, "Convocatoria 2 September 2025");
	// The appendix-free headings close each exercise: no exercise swallows the next sitting.
	assert.ok(analysis.exercises.every(e => e.words < 400));
});

test("exercise ids are read from headings in every common form, never from lists, prose or code", () => {
	assert.deepEqual(exerciseHeading("## Ejercicio 3 (1.5 ptos.) · [E119]"), { label: "E119", number: 3, id: "E119" });
	assert.deepEqual(exerciseHeading("### [E124] Sastrería: programar el monitor"), { label: "E124", number: 124, id: "E124" });
	assert.deepEqual(exerciseHeading("E7. Calcula el tiempo de espera medio."), { label: "E7", number: 7, id: "E007" });
	assert.deepEqual(exerciseHeading("Ejercicio 119 (2 puntos)"), { label: "Ejercicio 119", number: 119 });
	assert.equal(exerciseHeading("- `[E002]` 1ª Conv. 11/12 · Ejercicio 2 — Permutar un vector"), undefined);
	assert.equal(exerciseHeading("- E001 · línea 278 · Exclusión mutua"), undefined);
	assert.equal(exerciseHeading("### Anexo en C++ ([E005], traducción del Java de arriba)"), undefined);
	assert.deepEqual(headingExerciseIds([
		"## Ejercicio 1 · [E12]", "```", "## Ejercicio 2 · [E13]", "```", "### [E0140] Otro", "Véase el [E15] en prosa.",
	].join("\n")), ["E012", "E140"]);
	assert.equal(idRanges(["E001", "E002", "E003", "E045", "E047", "E048"]), "E001–E003, E045, E047–E048");
});

test("exercises a mock exam names by id become its timed sources, in the Markdown sections that hold them", async () => {
	const docs = await inspectStudySources([
		md("Exámenes/Colección de enunciados.md", COLECCION),
		md("Teoría/Lección 05 - Semáforos.md", "# Semáforos\n\nOperaciones wait y signal sobre semáforos generales y binarios."),
	]);
	const mock = node("sim1", "Simulacro cronometrado 1: semáforos y monitores",
		"Colección de enunciados hasta 2025. Busca E119 y E124 en el Markdown. 60 min sin ayudas.");
	const { sources } = matchReadings(mock, docs);
	const paper = sources.find(s => s.kind === "exam")!;
	assert.deepEqual(paper.exercises, ["E119", "E124"]);
	assert.equal(paper.reason, "Exercises named in the topic");
	const collection = docs.find(d => d.kind === "exam")!;
	const sectionOf = (id: string) => collection.pages.find(p => p.heading?.endsWith(`[${id}]`))!.number;
	assert.deepEqual(paper.pages, [sectionOf("E119"), sectionOf("E124")]);
	assert.match(paper.section!, /\[E119\]$/);

	const topic: StudyTopic = { goalId: "g", subject: "Concurrencia", status: "untested", due: null, exams: 1, sources, node: mock };
	const sit = tasksForTopic(topic)[0]!;
	const planned = sit.sources.find(s => s.role === "exercise")!;
	assert.deepEqual(planned.exercises, ["E119", "E124"]);
	assert.deepEqual(planned.pages, paper.pages);
	assert.match(sit.objective, /resolver E119 y E124 de Colección de enunciados en \d+ minutos/);

	// The exam analysis links the named exercises to the mock too.
	const analysis = analyzeExams([{ id: collection.id, path: collection.path, pages: collection.pages }],
		[mock, node("sem", "Semáforos")]);
	assert.deepEqual(analysis.topics.sim1!.practice.map(p => p.label).sort(), ["E119", "E124"]);

	// A session brief names the planned sections, and the tool reads them by the same numbers.
	const sourcesForTools = [md("Exámenes/Colección de enunciados.md", COLECCION)];
	const checks = await checkPlannedSources({ id: "plan-1", objective: "o", passCriterion: "p", priorReview: [],
		sources: [{ sourceId: sourcesForTools[0]!.sourceId, path: collection.path, role: "exercise", pages: paper.pages, exercises: paper.exercises }] },
	sourcesForTools);
	assert.equal(checks[0]!.available, true);
	assert.match(checks[0]!.sections![0]!, /\[E119\]$/);
	const read: number[][] = [];
	const tools = createGoalMaterialTools(sourcesForTools, { supportsVision: false, onMaterialInspected: info => read.push(info.pagesRead) });
	const result = await tools.read_material_pages!.execute("c1", { source: sourcesForTools[0]!.sourceId, pages: String(paper.pages![0]) });
	const text = (result.content[0] as { text: string }).text;
	assert.match(text, new RegExp(`--- Section ${paper.pages![0]} · .*\\[E119\\]`));
	assert.ok(text.includes("## Ejercicio 4 (2 puntos) · [E119]"));
	assert.equal(text.includes("[E120]"), false, "one section, one exercise");
	assert.deepEqual(read, [[paper.pages![0]]]);
	const search = await tools.search_study_material!.execute("c2", { query: "enunciado 124" });
	assert.match((search.content[0] as { text: string }).text, /section \d+ \(Ejercicio 4 \(2 puntos\) · \[E124\]\)/);
});

test("a Markdown index by type decides the topic of the exercises it lists", () => {
	const text = [
		"# Colección de exámenes",
		"## Índice por tipo de ejercicio",
		"### Semáforos (1 en temario)",
		"- `[E001]` 1ª Conv. · Ejercicio 1 — Barrera con semáforos",
		"### Monitores (2 en temario)",
		"- `[E002]` 1ª Conv. · Ejercicio 2 — Aparcamiento",
		"- ❌ `[E003]` 1ª Conv. · Ejercicio 3 — Puente",
		"# Examen — 1ª Convocatoria · 2 de febrero de 2022",
		"## Ejercicio 1 (2 puntos) · [E001]",
		"Sincroniza N procesos en una barrera usando semáforos generales y binarios; los semáforos deben evitar la espera activa.",
		"## Ejercicio 2 (3 puntos) · [E002]",
		"Un aparcamiento con plazas limitadas: los coches esperan con semáforos según la primera idea del enunciado, " +
			"pero la solución pedida es un monitor con variables de condición, sin semáforos ni espera activa.",
		"## Ejercicio 3 (3 puntos) · [E003]",
		"Un puente de un solo sentido: diseña la sincronización de los coches que cruzan en ambos sentidos con un monitor.",
	].join("\n");
	const exam: ExamDocument = { id: "c", path: "library://Concurrencia/Exámenes/Colección.md",
		pages: textIndexPages(text).pages };
	const index = typeIndex(exam);
	assert.deepEqual(index.get("E001"), ["Semáforos (1 en temario)"]);
	assert.deepEqual(index.get("E002"), ["Monitores (2 en temario)"]);
	const nodes = [node("sem", "Semáforos: ejercicios básicos"), node("mon", "Monitores: ejercicios de diseño")];
	const analysis = analyzeExams([exam], nodes);
	const byId = new Map(analysis.exercises.map(e => [e.exerciseId, e]));
	assert.deepEqual(byId.get("E001")!.topics, ["sem"]);
	// Its text names semáforos more often, but the file's own index files it under Monitores.
	assert.deepEqual(byId.get("E002")!.topics, ["mon"]);
	assert.deepEqual(byId.get("E002")!.categories, ["Monitores (2 en temario)"]);
	assert.deepEqual(byId.get("E003")!.topics, ["mon"]);
	// The index sections are not exercises.
	assert.equal(analysis.exercises.length, 3);
});

test("the same exercises as PDF and Markdown count once, from the Markdown, and the review says so", () => {
	const enunciados = [
		"Sincroniza N procesos en una barrera reutilizable usando semáforos; ningún proceso puede adelantarse a la siguiente ronda de la barrera.",
		"Diseña un monitor que gestione un aparcamiento de capacidad limitada con prioridad para los vehículos de emergencia que llegan.",
		"Con el modelo Linda, escribe los procesos productor y consumidor que intercambian tuplas numeradas sin perder ninguna tupla.",
		"Implementa con canales síncronos un servidor que atiende peticiones de reserva de tres tipos de recurso distintos en orden.",
	];
	const pdf: ExamDocument = { id: "pdf", path: "library://Concurrencia/Exámenes/Colección.pdf", pages: [
		{ number: 1, text: `CONC 1ª Convocatoria 21-22 (02/02/22)\n\n## Ejercicio 1 (2 puntos)\n\n${enunciados[0]}\n\n## Ejercicio 2 (3 puntos)\n\n${enunciados[1]}` },
		{ number: 2, text: `CONC 2ª Convocatoria 21-22 (07/09/22)\n\n## Ejercicio 1 (2 puntos)\n\n${enunciados[2]}` },
		{ number: 3, text: `CONC 2ª Convocatoria 21-22 (07/09/22)\n\n## Ejercicio 2 (3 puntos)\n\n${enunciados[3]}` },
	] };
	const mdText = [
		"# CONC — 1ª Convocatoria 21/22 · 2 de febrero de 2022",
		"## Ejercicio 1 (2 puntos) · [E001]", "**Tipo:** Semáforos", enunciados[0],
		"## Ejercicio 2 (3 puntos) · [E002]", "**Tipo:** Monitores", enunciados[1],
		"# CONC — 2ª Convocatoria 21/22 · 7 de septiembre de 2022",
		"## Ejercicio 1 (2 puntos) · [E003]", "**Tipo:** Linda", enunciados[2],
		"## Ejercicio 2 (3 puntos) · [E004]", "**Tipo:** Canales", enunciados[3],
	].join("\n\n");
	const mdDoc: ExamDocument = { id: "md", path: "library://Concurrencia/Exámenes/Colección.md", pages: textIndexPages(mdText).pages };
	const nodes = [node("sem", "Semáforos"), node("mon", "Monitores"), node("linda", "Linda"), node("can", "Canales síncronos")];
	const analysis = analyzeExams([pdf, mdDoc], nodes);
	assert.equal(analysis.exercises.length, 4, "each exercise counts once");
	assert.equal(analysis.duplicates, 4);
	assert.ok(analysis.exercises.every(e => e.documentId === "md"), "the better-structured copy is kept");
	assert.deepEqual(analysis.sittings.map(s => s.label), ["Convocatoria 1 February 2022", "Convocatoria 2 September 2022"]);
	assert.equal(analysis.topics.sem!.exercises, 1);
	const pdfOverlap = analysis.overlaps.find(o => o.documentId === "pdf")!;
	assert.deepEqual({ shared: pdfOverlap.shared, total: pdfOverlap.total, countedHere: pdfOverlap.countedHere, ids: pdfOverlap.ids },
		{ shared: 4, total: 4, countedHere: false, ids: "E001–E004" });

	const docs: IndexedDocument[] = [
		{ ...pdf, kind: "exam", reason: "", suggestedWorth: "essential", worth: "essential" },
		{ ...mdDoc, kind: "exam", reason: "", suggestedWorth: "essential", worth: "essential" },
	];
	applyExamOverlaps(docs, analysis);
	assert.equal(docs[0]!.suggestedWorth, "complementary", "the PDF copy is no longer essential, and nothing is deleted");
	assert.match(docs[0]!.worthReason!, /Same exercises as Colección\.md \(E001–E004\): 4 of 4, counted once from that file/);
	assert.equal(docs[1]!.suggestedWorth, "essential");
	assert.equal(docs[1]!.overlaps![0]!.countedHere, true);
	// Exercise references come from the Markdown.
	const exam = matchReadings(node("mon", "Monitores"), docs).sources.find(s => s.kind === "exam")!;
	assert.equal(exam.id, "md");
	assert.equal(exam.exercise, "E002");
});

test("an index file that only lists exercise ids of other files is not a sitting", () => {
	const collection: ExamDocument = { id: "c", path: "library://Concurrencia/Exámenes/Colección.md", pages: textIndexPages([
		"# Examen — 1ª Convocatoria · 2 de febrero de 2022",
		"## Ejercicio 1 · [E001]", "Sincroniza procesos con semáforos en una barrera reutilizable sin espera activa.",
		"## Ejercicio 2 · [E002]", "Diseña un monitor para un aparcamiento con plazas limitadas y prioridades.",
		"## Ejercicio 3 · [E003]", "Escribe productor y consumidor con Linda sin perder tuplas ni duplicarlas.",
	].join("\n")).pages };
	const index: ExamDocument = { id: "i", path: "library://Concurrencia/Exámenes/Índice breve de exámenes.md", pages: textIndexPages([
		"# Ejercicios por identificador",
		"- E001 · línea 3 · Barrera con semáforos",
		"- E002 · línea 5 · Aparcamiento con monitor",
		"- E003 · línea 7 · Productor y consumidor en Linda",
	].join("\n")).pages };
	const analysis = analyzeExams([collection, index], [node("sem", "Semáforos")]);
	assert.deepEqual(analysis.indexes, ["i"]);
	assert.equal(analysis.exercises.length, 3);
	assert.equal(analysis.sittings.length, 1);
});
