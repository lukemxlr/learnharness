import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { classifyReading, tasksForTopic, type StudyTopic } from "../src/core/goals/study-planner.ts";
import { markObsoleteVersions, versionInfo } from "../src/core/goals/material-versions.ts";
import { inspectStudySources, lessonReadingBrief, matchReadings, rateMaterials, resetStudyIndexMemoryCache, studyDigest } from "../src/server/study-index.ts";
import {
	persistExtraction, pruneStudyIndexCache, readPersistedExtraction, studyIndexCacheDir,
	STUDY_INDEX_CONVERTER_VERSION, STUDY_INDEX_MAX_ENTRY_BYTES,
} from "../src/server/study-index-cache.ts";
import {
	assembleMaterialBundle, balancePlanSources, isExamSpecificName, isReferenceBookName, preRankMaterialSources,
	type MaterialBundleSource,
} from "../src/server/material-bundle.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const file = (name: string, text: string) => ({
	sourceId: name, sourceKind: "library_file" as const, displayName: "library://Course/" + name,
	bytes: Buffer.from(text), mimeType: "text/markdown" as const,
});
const node = (title: string, id = title) => ({
	id, moduleId: "m", title, description: "", operators: [], competencyIds: [], prerequisites: [], estimatedMinutes: 30,
});

test("classifies theory and lab material from Spanish and English names, and the name beats its folder", () => {
	for (const name of ["Teoría/Tema 3 - Semáforos.pdf", "Apuntes de la asignatura.pdf", "Transparencias T2.pptx",
		"Lección 4.pdf", "Slides week 2.pdf", "Lecture 5 - Scheduling.pdf", "tema1.pdf"]) {
		assert.equal(classifyReading(name), "theory", name);
	}
	for (const name of ["Práctica 3 - Sockets.pdf", "Laboratorio 2.pdf", "Lab 4 handout.pdf", "Guion de prácticas.pdf",
		"Enunciado de la práctica 1.pdf", "Prácticas/Entrega.pdf", "Praktikum 2.pdf"]) {
		assert.equal(classifyReading(name), "lab", name);
	}
	assert.equal(classifyReading("Prácticas/Problemas tema 3.pdf"), "exercise");
	assert.equal(classifyReading("Teoría/Hoja de problemas 2.pdf"), "exercise");
	assert.equal(classifyReading("Libro de teoría.pdf"), "reference");
	assert.equal(classifyReading("Examen práctica 2023.pdf"), "exam");
	assert.equal(classifyReading("Soluciones práctica 3.pdf"), "solution");
	assert.equal(classifyReading("Temario.pdf"), "syllabus");
	assert.equal(classifyReading("Intro.md"), "lesson");
	assert.equal(classifyReading("Intro.md", "Práctica 5: hilos y cerrojos"), "lab");
	assert.equal(classifyReading("Intro.md", "Tema 2. Procesos"), "theory");
});

test("lab topics read the matching lab handout and practice tasks use labs", async () => {
	const docs = await inspectStudySources([
		file("Tema 4 - Sockets.md", "Sockets TCP y UDP"),
		file("Práctica 2 - Sockets.md", "Sockets: servidor de eco"),
		file("Práctica 3 - Sockets.md", "Sockets: chat concurrente"),
		file("Problemas sockets.md", "Ejercicio 1. Sockets"),
	]);
	const lab = matchReadings(node("Práctica 3: sockets"), docs);
	assert.equal(lab.sources[0]?.id, "Práctica 3 - Sockets.md");
	assert.ok(!lab.sources.some(s => s.id === "Práctica 2 - Sockets.md"), "a different lab number is not offered");
	const theory = matchReadings(node("Sockets"), docs);
	assert.equal(theory.sources[0]?.kind, "theory");
	const topic: StudyTopic = { goalId: "g", subject: "Redes", status: "untested", due: null, exams: 0, node: node("Sockets"),
		sources: [{ id: "t", path: "t", kind: "theory", score: 1, reason: "" }, { id: "l", path: "l", kind: "lab", score: 1, reason: "" }] };
	assert.equal(tasksForTopic(topic).find(t => t.mode === "practice")?.source?.id, "l");
	const brief = await lessonReadingBrief(node("Práctica 3: sockets"), "practice", [file("Práctica 3 - Sockets.md", "Sockets: chat")]);
	assert.match(brief, /"kind":"lab"/);
});

test("marks older years, versions, old/draft names and download copies, but never treats past papers as versions", () => {
	const paths = [
		"Tema 3 2019.pdf", "Tema 3 2023.pdf", "Apuntes_v1.pdf", "Apuntes_v2.pdf", "Práctica 2_old.pdf", "Práctica 2.pdf",
		"Guion borrador.pdf", "Transparencias (1).pdf", "Transparencias.pdf", "Old/Tema 5.pdf", "Tema 5.pdf",
		"Guía docente 2019-20.pdf", "Guía docente 2023-2024.pdf", "Exámenes/Examen enero 2019.pdf", "Exámenes/Examen enero 2023.pdf",
		"Examen final 2023.pdf", "Examen 2023.pdf", "Tema 3.pptx", "Hoja problemas - copia.pdf", "Hoja problemas.pdf",
	].map(p => "library://Course/" + p);
	const docs = markObsoleteVersions(paths.map(p => ({ path: p, kind: classifyReading(p) } as { path: string; kind: ReturnType<typeof classifyReading>; obsolete?: { reason: string; by?: string } })));
	const of = (name: string) => docs.find(d => d.path === "library://Course/" + name)!.obsolete;
	assert.deepEqual(of("Tema 3 2019.pdf"), { reason: "Older year (2019 vs 2023)", by: "library://Course/Tema 3 2023.pdf" });
	assert.equal(of("Tema 3 2023.pdf"), undefined);
	assert.equal(of("Tema 3.pptx"), undefined, "a different format is not a version");
	assert.match(of("Apuntes_v1.pdf")!.reason, /Older version \(v1 vs v2\)/);
	assert.equal(of("Práctica 2_old.pdf")!.by, "library://Course/Práctica 2.pdf");
	assert.deepEqual(of("Guion borrador.pdf"), { reason: 'Marked "borrador"' });
	assert.equal(of("Transparencias (1).pdf")!.reason, "Download copy");
	assert.equal(of("Hoja problemas - copia.pdf")!.by, "library://Course/Hoja problemas.pdf");
	assert.equal(of("Tema 5.pdf"), undefined);
	assert.deepEqual(of("Old/Tema 5.pdf"), { reason: 'Marked "old"', by: "library://Course/Tema 5.pdf" });
	assert.match(of("Guía docente 2019-20.pdf")!.reason, /2019 vs 2023/);
	for (const exam of ["Exámenes/Examen enero 2019.pdf", "Exámenes/Examen enero 2023.pdf", "Examen final 2023.pdf", "Examen 2023.pdf"]) {
		assert.equal(of(exam), undefined, exam);
	}
	assert.equal(versionInfo("library://C/2023.pdf", "theory").key, "", "a bare year is not a name to group by");
});

test("near duplicates: same normalized text and pages contained in a larger file are marked, originals kept", async () => {
	const body = "Los semáforos son contadores protegidos con operaciones atómicas wait y signal. ".repeat(4);
	const page = (n: number) => `Página ${n}: ` + "Monitores, variables de condición y exclusión mutua en sistemas concurrentes. ".repeat(2);
	const pages = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ runs: [{ x: 30, y: 680, text: page(from + i) }] }));
	const docs = await inspectStudySources([
		file("Semáforos.md", body),
		file("Semaforos export.md", body.toUpperCase().replaceAll(".", " ;")),
		{ ...file("Monitores completo.pdf", ""), bytes: tinyPdf(pages(1, 6)), mimeType: "application/pdf" },
		{ ...file("Monitores extracto.pdf", ""), bytes: tinyPdf(pages(2, 5)), mimeType: "application/pdf" },
	]);
	const by = (id: string) => docs.find(d => d.id === id)!;
	assert.equal(by("Semáforos.md").nearDuplicate, undefined);
	assert.equal(by("Semaforos export.md").nearDuplicate, true);
	assert.equal(by("Semaforos export.md").duplicateOf, "library://Course/Semáforos.md");
	assert.equal(by("Monitores extracto.pdf").nearDuplicate, true);
	assert.equal(by("Monitores completo.pdf").nearDuplicate, undefined);
	rateMaterials(docs, [node("Semáforos")]);
	assert.equal(by("Semaforos export.md").worth, "redundant");
	assert.ok(!matchReadings(node("Semáforos"), docs).sources.some(s => s.id === "Semaforos export.md"));
	assert.equal(docs.length, 4, "nothing is removed from the index");
});

test("rates every file with a justification and the learner's override drives planning", async () => {
	const files = [
		file("Guía docente.md", "Temario: semáforos, monitores"),
		file("Tema 1 - Semáforos.md", "Semáforos y exclusión mutua"),
		file("Apuntes hilos 2019.md", "Hilos: versión antigua del curso"),
		file("Apuntes hilos 2023.md", "Hilos explicados con ejemplos"),
		file("Tema 2 - Monitores.md", "Monitores y variables de condición"),
		file("Ejercicios monitores.md", "Ejercicio 1. Monitores"),
		file("Práctica 1.md", "Implementar un buffer acotado"),
		file("Exámenes/Examen junio 2024.md", "Ejercicio 2 (3 puntos) Monitores"),
		file("Exámenes/Examen junio 2012.md", "Ejercicio 1 Semáforos"),
		file("Horario de tutorías.md", "Lunes 10:00"),
		file("Soluciones examen junio 2024.md", "Respuesta"),
		file("Bibliografía/Manual.md", "Referencia"),
		file("Tema 9 - Redes.md", "Protocolos de red"),
		{ ...file("Escaneado.md", ""), readBytes: () => { throw new Error("gone"); } },
	];
	const nodes = [node("Semáforos", "sem"), node("Monitores", "mon")];
	const docs = rateMaterials(await inspectStudySources(files), nodes);
	const by = (id: string) => docs.find(d => d.id === id)!;
	const expect: Record<string, string> = {
		"Guía docente.md": "essential", "Tema 1 - Semáforos.md": "essential", "Apuntes hilos 2019.md": "redundant", "Apuntes hilos 2023.md": "on_demand",
		"Tema 2 - Monitores.md": "essential", "Ejercicios monitores.md": "essential", "Práctica 1.md": "complementary",
		"Exámenes/Examen junio 2024.md": "essential", "Exámenes/Examen junio 2012.md": "complementary",
		"Horario de tutorías.md": "discarded", "Soluciones examen junio 2024.md": "on_demand", "Bibliografía/Manual.md": "on_demand",
		"Tema 9 - Redes.md": "on_demand", "Escaneado.md": "on_demand",
	};
	for (const [id, worth] of Object.entries(expect)) {
		assert.equal(by(id).worth, worth, id + ": " + by(id).worthReason);
		assert.ok(by(id).worthReason!.length > 10, id);
		assert.equal(by(id).override, undefined);
	}
	assert.match(by("Apuntes hilos 2019.md").worthReason!, /Older year \(2019 vs 2023\).*Apuntes hilos 2023/);
	assert.match(by("Tema 2 - Monitores.md").worthReason!, /Main source for 1 planned topic\. All of them appear in past exams/);
	assert.match(by("Escaneado.md").worthReason!, /Could not be read/);
	assert.match(by("Exámenes/Examen junio 2012.md").worthReason!, /2012.*2024/);

	// Overrides: discard the main theory file, promote the on-demand manual, restore the older notes.
	const overrides = {
		"Tema 1 - Semáforos.md": { worth: "discarded" as const, note: "Lo da otro profesor", updatedAt: "2026-12-14T00:00:00Z" },
		"Bibliografía/Manual.md": { worth: "essential" as const, updatedAt: "2026-12-14T00:00:00Z" },
	};
	rateMaterials(docs, nodes, overrides);
	assert.equal(by("Tema 1 - Semáforos.md").worth, "discarded");
	assert.equal(by("Tema 1 - Semáforos.md").suggestedWorth, "essential", "the computed rating stays visible");
	assert.equal(by("Tema 1 - Semáforos.md").override?.note, "Lo da otro profesor");
	const sem = matchReadings(node("Semáforos"), docs);
	assert.ok(!sem.sources.some(s => s.id === "Tema 1 - Semáforos.md"), "a discarded file leaves the reading list");
	assert.notEqual(sem.sources[0]?.id, "Tema 1 - Semáforos.md");
	// Even an explicit topic source is dropped once the learner discards it.
	assert.ok(!matchReadings({ ...node("Semáforos"), sourceRef: "library://Course/Tema 1 - Semáforos.md" }, docs).sources
		.some(s => s.id === "Tema 1 - Semáforos.md"));
	assert.doesNotMatch(studyDigest(docs), /Tema 1 - Semáforos|Apuntes hilos 2019|Horario/);

	// Planning brief: discarded/redundant held out (originals retained), essential first, on-demand last.
	const sources: MaterialBundleSource[] = files.map(f => {
		const d = by(f.sourceId);
		return { ...f, planningKind: d.duplicate ? "duplicate" as const : d.kind, planningWorth: d.worth, planningOverride: !!d.override };
	});
	const ranked = balancePlanSources(sources).map(s => s.sourceId);
	assert.ok(ranked.indexOf("Tema 2 - Monitores.md") < ranked.indexOf("Tema 9 - Redes.md"));
	assert.ok(ranked.indexOf("Escaneado.md") > ranked.indexOf("Práctica 1.md"));
	const bundle = await assembleMaterialBundle(sources, { maxTextChars: 50_000, maxImages: 0, supportsVision: false });
	const held = (id: string) => bundle.coverage.find(c => c.sourceId === id)!.warnings.join(" ");
	assert.match(held("Tema 1 - Semáforos.md"), /Held out .*discarded by you.*Original retained/);
	assert.match(held("Apuntes hilos 2019.md"), /Held out .*redundant\)/);
	assert.match(held("Horario de tutorías.md"), /Held out/);
	assert.doesNotMatch(bundle.text, /Lo da otro profesor|Lunes 10:00/);
	assert.match(bundle.text, /Referencia/, "the promoted manual is in the brief");
	// An override back to a usable worth brings an answer key into the brief but never into reading lists.
	const solution = sources.find(s => s.sourceId === "Soluciones examen junio 2024.md")!;
	const withKey = await assembleMaterialBundle([{ ...solution, planningWorth: "complementary", planningOverride: true }],
		{ maxTextChars: 1000, maxImages: 0, supportsVision: false });
	assert.match(withKey.text, /Respuesta/);
});

test("Spanish file names rank exam-specific and reference material without obvious false positives", () => {
	for (const name of ["Examen enero 2023.pdf", "exámenes_resueltos.pdf", "Primer parcial.pdf", "parcial2.pdf",
		"Convocatoria extraordinaria.pdf", "Soluciones T3.pdf", "Solución.pdf", "Simulacro.pdf", "Resumen tema 4.pdf",
		"Junio 2022.pdf", "2021-septiembre.pdf", "Guía docente.pdf", "Relación de problemas 2.pdf", "Boletín 3.pdf"]) {
		assert.ok(isExamSpecificName(name), name);
	}
	for (const name of ["Ecuaciones en derivadas parciales.pdf", "Calendario enero.pdf", "Ecuaciones diferenciales ordinarias.pdf",
		"Junio.pdf", "Tema 3 - Funciones.pdf", "Examinador.pdf"]) {
		assert.ok(!isExamSpecificName(name), name);
	}
	for (const name of ["Libro de Álgebra.pdf", "Manual de C.pdf", "Bibliografía.pdf", "Cálculo, 3ª edición.pdf"]) {
		assert.ok(isReferenceBookName(name), name);
	}
	for (const name of ["Librería estándar.pdf", "Manualidades.pdf", "Tema 1.pdf"]) assert.ok(!isReferenceBookName(name), name);
	const sources = ["Libro de Álgebra.pdf", "Tema 1.pdf", "Examen junio 2023.pdf"].map(n => ({ sourceKind: "attachment" as const, sourceId: n, displayName: n }));
	assert.deepEqual(preRankMaterialSources(sources).map(s => s.sourceId), ["Examen junio 2023.pdf", "Tema 1.pdf", "Libro de Álgebra.pdf"]);
});

test("the page index survives a restart, keyed by content hash and converter version, within size bounds", async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-index-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const pdf = tinyPdf([{ runs: [{ x: 30, y: 680, text: "Persisted page about deadlock detection" }] },
		{ runs: [{ x: 30, y: 680, text: "Second page on banker's algorithm" }] }]);
	const hash = createHash("sha256").update(pdf).digest("hex");
	const source = { ...file("Deadlock.pdf", ""), bytes: pdf, mimeType: "application/pdf" as const };
	const [first] = await inspectStudySources([source], undefined, { dataDir: dir });
	assert.equal(first!.pages.length, 2);
	const stored = path.join(studyIndexCacheDir(dir), hash + ".json");
	assert.ok(fs.existsSync(stored));
	assert.ok(stored.startsWith(path.join(dir, "library", "cache")), "a derived path that backups skip");
	const entry = JSON.parse(fs.readFileSync(stored, "utf8"));
	assert.equal(entry.version, STUDY_INDEX_CONVERTER_VERSION);
	assert.doesNotMatch(fs.readFileSync(stored, "utf8"), /Deadlock\.pdf|library:\/\//, "no file names or paths are stored");

	// "Restart": memory is gone and the bytes cannot be read; the content hash finds the persisted pages.
	resetStudyIndexMemoryCache();
	const unreadable = { ...source, bytes: undefined, contentHash: hash, readBytes: () => { throw new Error("no re-conversion"); } };
	const [restored] = await inspectStudySources([unreadable], undefined, { dataDir: dir });
	assert.deepEqual(restored!.pages, first!.pages);
	assert.equal(restored!.unreadable, undefined);

	// Old converter versions, foreign hashes and corrupt files are ignored.
	resetStudyIndexMemoryCache();
	fs.writeFileSync(stored, JSON.stringify({ ...entry, version: STUDY_INDEX_CONVERTER_VERSION - 1 }));
	assert.equal(readPersistedExtraction(dir, hash), null);
	assert.equal((await inspectStudySources([unreadable], undefined, { dataDir: dir }))[0]!.unreadable, true);
	fs.writeFileSync(stored, JSON.stringify({ ...entry, hash: "0".repeat(64) }));
	assert.equal(readPersistedExtraction(dir, hash), null);
	fs.writeFileSync(stored, "{not json");
	assert.equal(readPersistedExtraction(dir, hash), null);
	fs.writeFileSync(stored, JSON.stringify({ ...entry, pages: [{ number: -1, text: "x" }] }));
	assert.equal(readPersistedExtraction(dir, hash), null);
	assert.equal(readPersistedExtraction(dir, "../../etc/passwd"), null);

	// Re-reading the bytes rewrites a valid entry atomically (no temp files left).
	resetStudyIndexMemoryCache();
	await inspectStudySources([source], undefined, { dataDir: dir });
	assert.equal(readPersistedExtraction(dir, hash)?.pages.length, 2);
	assert.deepEqual(fs.readdirSync(studyIndexCacheDir(dir)), [hash + ".json"]);

	// Size bounds: oversize entries are not written; pruning keeps the newest entries within limits.
	const big = "a".repeat(64);
	assert.equal(persistExtraction(dir, big, { pages: [{ text: "x".repeat(STUDY_INDEX_MAX_ENTRY_BYTES) }], visual: false, limited: true }), false);
	const hashes = ["b", "c", "d"].map(c => c.repeat(64));
	hashes.forEach((h, i) => {
		assert.ok(persistExtraction(dir, h, { pages: [{ text: "page " + i }], visual: false, limited: false }));
		const at = new Date(Date.now() - (10 - i) * 60_000);
		fs.utimesSync(path.join(studyIndexCacheDir(dir), h + ".json"), at, at);
	});
	pruneStudyIndexCache(dir, { bytes: Number.MAX_SAFE_INTEGER, entries: 2 });
	const left = fs.readdirSync(studyIndexCacheDir(dir)).sort();
	assert.equal(left.length, 2);
	assert.ok(!left.includes(hashes[0] + ".json"), "the oldest entry is pruned first");
	assert.ok(left.includes(hash + ".json"));
});
