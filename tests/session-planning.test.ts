import assert from "node:assert/strict";
import { test } from "node:test";
import { tasksForTopic, type Reading, type StudyTopic } from "../src/core/goals/study-planner.ts";
import type { PlannedSession } from "../src/core/contracts/learner.ts";
import { checkPlannedSources, mergePlannedChecks, sessionReadingBrief } from "../src/server/study-index.ts";
import { createGoalMaterialTools, createPlannedSourceReadTracker } from "../src/server/goal-material-tools.ts";
import type { MaterialBundleSource } from "../src/server/material-bundle.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const reading = (id: string, kind: Reading["kind"], extra: Partial<Reading> = {}): Reading =>
	({ id, path: `library://Course/${id}.pdf`, kind, score: 1, reason: "test", ...extra });
const topic: StudyTopic = {
	goalId: "g", subject: "Concurrency", status: "untested", due: null, exams: 2,
	sources: [reading("Tema 4 Monitores", "theory", { page: 12 }), reading("Hoja 3", "exercise", { page: 2, exercise: "Ejercicio 5" })],
	node: { id: "mon", moduleId: "m", title: "Monitores", description: "", operators: ["design a monitor"], competencyIds: [],
		prerequisites: ["sem"], estimatedMinutes: 40 },
	review: {
		prerequisites: [{ nodeId: "sem", title: "Semáforos", status: "with_hints" }, { nodeId: "proc", title: "Procesos", status: "consolidated" }],
		weakSkills: ["Signal vs broadcast"],
		lastSession: { title: "Semáforos", at: "2027-01-03T10:00:00.000Z" },
	},
	examStats: {
		nodeId: "mon", exercises: 2, sittings: 2, totalSittings: 2, frequency: 1, weight: 0.5, weightBasis: "points", trend: "steady",
		types: [{ type: "design", share: 1 }], dominantType: "design", prerequisites: [],
		practice: [{ documentId: "Examen enero 2023", path: "library://Course/Examen enero 2023.pdf", sitting: "January 2023",
			label: "Ejercicio 3", page: 1, points: 4, type: "design", difficulty: "hard" }],
	},
};

test("every calendar task carries a concrete objective, review, measurable pass criterion and sources", () => {
	const tasks = tasksForTopic(topic);
	const teach = tasks.find(t => t.mode === "teach")!;
	assert.equal(teach.objective, "Learn Monitores from Tema 4 Monitores, p. 12 and be able to design a monitor.");
	assert.equal(teach.passCriterion, "Explain Monitores in your own words and answer at least 2 of 3 check questions correctly.");
	assert.deepEqual(teach.priorReview, ["Prerequisite: Semáforos (With Hints)", "Weak point: Signal vs broadcast"]);
	assert.deepEqual(teach.sources.map(s => [s.id, s.role, s.pages, s.exercises]),
		[["Tema 4 Monitores", "read", [12], undefined], ["Hoja 3", "exercise", [2], ["Ejercicio 5"]]]);

	const [practice, pastExam] = tasks.filter(t => t.mode === "practice");
	assert.equal(practice!.objective, "Apply Monitores by solving Ejercicio 5 of Hoja 3.");
	assert.match(practice!.passCriterion, /^Solve Ejercicio 5 of Hoja 3 with at most one small nudge/);
	assert.ok(practice!.priorReview.includes("Previous session: Semáforos (2027-01-03)"));
	assert.equal(pastExam!.objective, `Solve Ejercicio 3 of Examen enero 2023 under exam conditions in ${pastExam!.minutes} minutes.`);
	assert.equal(pastExam!.passCriterion, `Solve Ejercicio 3 of Examen enero 2023 without hints in ${pastExam!.minutes} minutes, scoring at least 2 of 4 points.`);
	assert.deepEqual(pastExam!.sources[0], { id: "Examen enero 2023", path: "library://Course/Examen enero 2023.pdf", kind: "exam",
		role: "exercise", pages: [1], exercises: ["Ejercicio 3"] });

	const retest = tasks.find(t => t.mode === "blind_retest")!;
	assert.deepEqual(retest.priorReview, [], "a blind check shows no weak points beforehand");
	assert.ok(retest.sources.every(s => s.role === "exercise"), "a blind check plans no theory");
	assert.match(retest.passCriterion, /without hints/);

	const [refresh] = tasksForTopic({ ...topic, status: "consolidated", due: "refresh_check" });
	assert.equal(refresh!.mode, "refresh_check");
	assert.equal(refresh!.sources[0]?.role, "read");
	assert.match(refresh!.objective, /^Refresh Monitores with a short recap of Tema 4 Monitores, p\. 12/);
	assert.equal(refresh!.passCriterion, "Answer at least 2 of 3 recall questions without help.");

	const bare = tasksForTopic({ ...topic, sources: [], examStats: undefined, review: undefined, exams: 0 });
	assert.ok(bare.every(t => t.objective && t.passCriterion && Array.isArray(t.sources) && Array.isArray(t.priorReview)));
});

const file = (name: string, text: string): MaterialBundleSource => ({
	sourceId: name, sourceKind: "library_file", displayName: "library://Course/" + name, bytes: Buffer.from(text), mimeType: "text/markdown",
});
const node = topic.node;
const plan = (sources: PlannedSession["sources"], extra: Partial<PlannedSession> = {}): PlannedSession => ({
	id: "p1", objective: "Learn Monitores from Lección 7", passCriterion: "Answer at least 2 of 3 check questions correctly",
	priorReview: ["Prerequisite: Semáforos (With Hints)"], sources, ...extra,
});

test("planned briefs carry objective and criterion and fit teach, practice, retest and refresh", async () => {
	const lesson = file("Lección 07 - Monitores.md", "Monitores y variables de condición");
	const sheet = file("Hoja de problemas 3.md", "Ejercicio 5. Diseñar monitores");
	const planned = plan([
		{ sourceId: lesson.sourceId, path: lesson.displayName, role: "read" },
		{ sourceId: sheet.sourceId, path: sheet.displayName, role: "exercise", exercises: ["Ejercicio 5"] },
	]);
	const brief = async (mode: "teach" | "practice" | "blind_retest" | "refresh_check") =>
		(await sessionReadingBrief(node, mode, [lesson, sheet], false, { planned })).brief;
	const teach = await brief("teach");
	assert.match(teach, /"objective":"Learn Monitores from Lección 7"/);
	assert.match(teach, /"passCriterion":"Answer at least 2 of 3 check questions correctly"/);
	assert.match(teach, /"priorReview":\["Prerequisite: Semáforos \(With Hints\)"\]/);
	assert.ok(teach.indexOf("Lección 07") < teach.indexOf("Hoja de problemas 3"), "planned order is kept");
	assert.match(teach, /"exercises":\["Ejercicio 5"\]/);
	assert.match(teach, /"status":"not read yet"/);
	assert.match(teach, /teach from them and cite the file and page/);
	assert.match(teach, /check the pass criterion explicitly/);
	assert.doesNotMatch(teach, /could NOT be read/);
	assert.match(await brief("practice"), /Keep answers and solutions hidden until the learner has attempted it/);
	const retest = await brief("blind_retest");
	assert.match(retest, /Blind check: .*do not show answers, solutions, worked examples or a theory recap/);
	assert.doesNotMatch(retest, /priorReview|Semáforos/, "a blind check never shows review hints");
	const refresh = await brief("refresh_check");
	assert.match(refresh, /short recap of at most 5 bullet points taken only from the planned pages/);
	assert.match(refresh, /quick review of the priorReview items/);
	// Without a plan, retests and reviews now get a brief too.
	const unplannedRetest = (await sessionReadingBrief(node, "blind_retest", [lesson, sheet])).brief;
	assert.match(unplannedRetest, /recall check/);
	assert.match(unplannedRetest, /Hoja de problemas 3/);
	assert.doesNotMatch(unplannedRetest, /Lección 07/, "no theory is suggested before a blind check");
	const unplannedRefresh = (await sessionReadingBrief(node, "refresh_check", [lesson, sheet])).brief;
	assert.ok(unplannedRefresh.indexOf("Lección 07") >= 0 && unplannedRefresh.indexOf("Lección 07") < unplannedRefresh.indexOf("Hoja de problemas 3"));
	assert.match(unplannedRefresh, /short recap/);
});

test("planned sources that are missing, revoked or scanned are named as failed in the brief", async () => {
	const lesson = file("Lección 07 - Monitores.md", "Monitores y variables de condición");
	const gone: MaterialBundleSource = { ...file("Gone.md", ""), bytes: undefined, readBytes: () => { throw new Error("ENOENT"); } };
	const scan: MaterialBundleSource = { ...file("Scan.pdf", ""), bytes: tinyPdf([{ image: true }]), mimeType: "application/pdf" };
	const planned = plan([
		{ sourceId: lesson.sourceId, path: lesson.displayName, role: "read" },
		{ sourceId: gone.sourceId, path: gone.displayName, role: "read" },
		{ sourceId: "revoked", path: "library://Course/Revoked.md", role: "exercise" },
		{ sourceId: scan.sourceId, path: scan.displayName, role: "read", pages: [1] },
	]);
	const blind = await checkPlannedSources(planned, [lesson, gone, scan], { supportsVision: false });
	assert.deepEqual(blind.map(c => c.available), [true, false, false, false]);
	assert.match(blind[1]!.reason!, /missing or could not be opened/);
	assert.match(blind[2]!.reason!, /no longer permitted/);
	assert.match(blind[3]!.reason!, /Page 1 has no extractable text .*cannot read images/);
	assert.deepEqual(blind[3]!.unreadablePages, [1]);
	const { brief, readStatus } = await sessionReadingBrief(node, "teach", [lesson, gone, scan], false, { planned, supportsVision: false });
	const failedPart = brief.slice(brief.indexOf("could NOT be read"));
	for (const name of ["Gone.md", "Revoked.md", "Scan.pdf"]) assert.match(failedPart, new RegExp(name.replace(".", "\\.")));
	assert.match(brief, /Tell the learner at the start of your reply which planned source could not be read and why\. Do not improvise/);
	assert.deepEqual(readStatus!.map(s => s.state), ["pending", "unavailable", "unavailable", "unavailable"]);
	// A vision model can still read the scanned page; it is told how.
	const vision = await checkPlannedSources(planned, [lesson, gone, scan], { supportsVision: true });
	assert.equal(vision[3]!.available, true);
	assert.match(vision[3]!.reason!, /renderVision: true/);
	// The source comes back: its check-based failure is cleared, a failed tool read is kept.
	const back = mergePlannedChecks({ ...planned, readStatus: [
		{ sourceId: gone.sourceId, state: "unavailable", reason: "The file is missing or could not be opened.", updatedAt: "" },
		{ sourceId: lesson.sourceId, state: "unavailable", reason: "Reading failed: bad bytes", updatedAt: "" },
	] }, [{ sourceId: gone.sourceId, path: gone.displayName, available: true }, { sourceId: lesson.sourceId, path: lesson.displayName, available: true }]);
	assert.deepEqual(back.map(s => s.state), ["unavailable", "pending", "pending", "pending"]);
	assert.equal(back[0]!.reason, "Reading failed: bad bytes");
	assert.equal((await sessionReadingBrief(node, "teach", [], false, { planned })).brief.includes("Planned sources, in order"), false);
});

test("read tracking reuses the coverage tracker and records reads, partial pages and failures", async () => {
	const pdf: MaterialBundleSource = { ...file("Tema.pdf", ""), mimeType: "application/pdf",
		bytes: tinyPdf([1, 2, 3].map(n => ({ runs: [{ x: 30, y: 680, text: `Monitores pagina ${n} con texto suficiente para leer` }] }))) };
	const notes = file("Notes.md", "Variables de condición");
	const missing: MaterialBundleSource = { sourceId: "att-missing", sourceKind: "attachment", displayName: "lost.pdf" };
	const changes: string[][] = [];
	const tracker = createPlannedSourceReadTracker([
		{ sourceId: pdf.sourceId, path: pdf.displayName, role: "read", pages: [2, 3] },
		{ sourceId: notes.sourceId, path: notes.displayName, role: "read" },
		{ sourceId: missing.sourceId, path: missing.displayName, role: "read" },
	], [], statuses => changes.push(statuses.map(s => s.state)));
	const tools = createGoalMaterialTools([pdf, notes, missing], { supportsVision: false, ...tracker.hooks });
	const read = (input: Record<string, unknown>) => tools.read_material_pages!.execute("t", input as never, undefined);
	await read({ source: pdf.sourceId, pages: "2" });
	assert.deepEqual(tracker.statuses()[0], { ...tracker.statuses()[0], state: "partial", pagesRead: [2] });
	await read({ source: pdf.sourceId, pages: "3" });
	assert.equal(tracker.statuses()[0]!.state, "read");
	await read({ source: notes.sourceId });
	assert.equal(tracker.statuses()[1]!.state, "read");
	await read({ source: missing.sourceId });
	assert.equal(tracker.statuses()[2]!.state, "unavailable");
	assert.match(tracker.statuses()[2]!.reason!, /^Reading failed: .*could not be found on disk/);
	assert.deepEqual(changes.at(-1), ["read", "read", "unavailable"]);
	const coverage = tracker.coverage.applyToCoverage([{ sourceId: pdf.sourceId, displayName: pdf.displayName, status: "partial",
		unitsTotal: 3, unitsIncluded: 0, charsTotal: 0, charsIncluded: 0, visualAssetsTotal: 0, visualAssetsInspected: 0, warnings: [] } as never]);
	assert.match(JSON.stringify(coverage), /Inspected pages 2, 3 on demand/);

	// A scanned planned page the model cannot see is unavailable, not read.
	const scan: MaterialBundleSource = { ...file("Scan.pdf", ""), bytes: tinyPdf([{ image: true }]), mimeType: "application/pdf" };
	const scanned = createPlannedSourceReadTracker([{ sourceId: scan.sourceId, path: scan.displayName, role: "read", pages: [1] }]);
	await createGoalMaterialTools([scan], { supportsVision: false, ...scanned.hooks }).read_material_pages!
		.execute("t", { source: scan.sourceId, pages: "1" } as never, undefined);
	assert.equal(scanned.statuses()[0]!.state, "unavailable");
	assert.deepEqual(scanned.statuses()[0]!.unreadablePages, [1]);
});
