/**
 * Planned sessions: prior-review items carry their topic (node + competencies), warm-up review
 * questions are credited to that topic and never to the session's own, objectives are written in the
 * course language from the lesson's own sections, and the learner always sees the plan.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, it } from "node:test";
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { LearningGoal, RoadmapNode } from "../src/core/contracts/goals.ts";
import type { PlannedSession } from "../src/core/contracts/learner.ts";

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-review-"));
process.env.LH_DATA_DIR = TEST_ROOT;
process.env.LH_AUTH_FILE = path.join(TEST_ROOT, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
assert.equal(bootstrapProfileStorage(TEST_ROOT).ok, true);
const { stores } = await import("../src/server/stores.ts");
const { recordTurnEvidence } = await import("../src/server/learner-memory.ts");
const { parsePlannedSessionInput } = await import("../src/server/goals.ts");
const { matchReadings, sessionReadingBrief } = await import("../src/server/study-index.ts");
const { tasksForTopic, courseLanguage } = await import("../src/core/goals/study-planner.ts");
const { reviewTargetOfQuestion } = await import("../src/core/goals/review-evidence.ts");
after(() => { closeAllAppDbs(); releaseAllProfileLocks(); fs.rmSync(TEST_ROOT, { recursive: true, force: true }); });

const NOW = "2026-12-15T10:00:00.000Z";
const node = (id: string, title: string, description: string, competencyIds: string[], prerequisites: string[] = []): RoadmapNode =>
	({ id, moduleId: "m", title, description, operators: ["understand"], prerequisites, competencyIds, estimatedMinutes: 60 });
const n9 = node("n9", "Lección 6: exclusión mutua distribuida", "Compara Maekawa y paso de testigo en mensajes.", ["comp_l12"]);
const n10 = node("n10", "Lección 7: algoritmos de consenso", "Compara una ronda, generales bizantinos y algoritmo del Rey.", ["comp_l13"], ["n9"]);
const lessonPages = [
	{ number: 1, text: "# Lecci´on 13: Algoritmos de consenso\n\nCurso 2026/27" },
	{ number: 2, text: "## Contenidos\n\n1 Introducci´on\n\n2 El problema del consenso\n\nAlgoritmo de una ronda\n\nAlgoritmo del Rey" },
	{ number: 3, text: "Lecci´on 13\n\nIntroducci´on\n\n## Sistemas distribuidos" },
	{ number: 4, text: "Lecci´on 13\n\nEl problema del consenso\n\n## Generales bizantinos" },
	{ number: 6, text: "Lecci´on 13\n\nAlgoritmo de una ronda\n\n# Algoritmo de una ronda" },
	{ number: 9, text: "Lecci´on 13\n\nAlgoritmo del Rey\n\n# Algoritmo del Rey" },
];
const lessonDoc = { id: "l13", path: "library://course/Teoría/Lección 7 - Algoritmos de consenso.pdf", kind: "theory" as const, reason: "t", pages: lessonPages };

it("a lesson starts at its first page and lists its main sections; a named section is the start", () => {
	const [read] = matchReadings(n10, [lessonDoc]).sources;
	assert.deepEqual(read!.outline, ["Introducción", "El problema del consenso", "Algoritmo de una ronda", "Algoritmo del Rey"]);
	assert.equal(read!.start, 1, "listing several of the lesson's topics is no section");
	const [rey] = matchReadings({ ...n10, description: "Solo la sección Algoritmo del Rey." }, [lessonDoc]).sources;
	assert.equal(rey!.start, 9);
});

it("teach plans are written in the course language, start at the lesson's first page and carry review targets", () => {
	const [read] = matchReadings(n10, [lessonDoc]).sources;
	const topic = { goalId: "g", subject: "Concurrencia", status: "untested" as const, due: null, exams: 0, node: n10, sources: [{ ...read!, page: 2 }],
		review: { prerequisites: [{ nodeId: "n9", title: n9.title, status: "watchpoint" as const, competencyIds: ["comp_l12"] }], weakSkills: [] } };
	const teach = tasksForTopic(topic).find(t => t.mode === "teach")!;
	assert.equal(teach.objective, "Aprender Lección 7: algoritmos de consenso con Lección 7 - Algoritmos de consenso, p. 1 " +
		"(Introducción, El problema del consenso, Algoritmo de una ronda y Algoritmo del Rey) y saber explicarlo con tus palabras.");
	assert.match(teach.passCriterion, /^Explicar .* al menos 2 de 3 preguntas/);
	assert.deepEqual(teach.sources[0]!.pages, [1]);
	assert.deepEqual(teach.priorReview, ["Requisito previo: Lección 6: exclusión mutua distribuida (necesita práctica)"]);
	assert.deepEqual(teach.priorReviewTargets, [{ item: teach.priorReview[0], nodeId: "n9", competencyIds: ["comp_l12"] }]);
	assert.equal(courseLanguage(["Unit 3: graph algorithms", "library://C/Lecture 3 - Graphs.pdf"]), "en");
});

it("review targets travel as node ids only, for listed review items", () => {
	const parsed = parsePlannedSessionInput({ objective: "o", passCriterion: "p", priorReview: ["a"], sources: [],
		priorReviewTargets: [{ item: "a", nodeId: "n9", competencyIds: ["forged"] }, { item: "not listed", nodeId: "n1" }] });
	assert.deepEqual(parsed!.priorReviewTargets, [{ item: "a", nodeId: "n9" }]);
});

it("the brief names the review topics and asks the tutor to state and check the plan", async () => {
	const planned: PlannedSession = { id: "p", objective: "Aprender X", passCriterion: "2 de 3", priorReview: ["Requisito previo: L12"],
		priorReviewTargets: [{ item: "Requisito previo: L12", nodeId: "n9", competencyIds: ["comp_l12"] }], sources: [] };
	const { brief } = await sessionReadingBrief(n10, "teach", [], false, { planned });
	assert.match(brief, /"priorReviewTopics":\[\{"item":"Requisito previo: L12","nodeId":"n9","competencyIds":\["comp_l12"\]\}\]/);
	assert.match(brief, /credited to that topic's competencies, never to this session's topic/);
	assert.match(brief, /state its objective and pass criterion/);
	assert.match(brief, /check the pass criterion explicitly/);
});

it("matches a question to a review topic by its distinctive words, never on a tie", () => {
	const target = { item: "r", nodeId: "n9", competencyIds: ["comp_l12"] };
	const reviews = [{ target, text: `${n9.title} ${n9.description}` }];
	const session = `${n10.title} ${n10.description}`;
	assert.equal(reviewTargetOfQuestion("Maekawa con N=5: ¿cuántos mensajes se envían?", session, reviews), target);
	assert.equal(reviewTargetOfQuestion("¿Qué hace el algoritmo del Rey con un general traidor?", session, reviews), undefined);
	assert.equal(reviewTargetOfQuestion("Maekawa mensajes", session, [...reviews, { target: { ...target, nodeId: "n8" }, text: n9.description }]), null);
});

it("a warm-up review probe is evidence on the review topic, never on the session topic", () => {
	for (const [id, title] of [["comp_l12", n9.title], ["comp_l13", n10.title]] as const) {
		stores.learnerStore.upsertCompetency({ id, subject: "Concurrencia", topic: title, title, aliases: [], goalIds: ["g1"], roadmapNodeIds: [], createdAt: NOW, updatedAt: NOW });
	}
	const goal = { id: "g1", kind: "exam", title: "Concurrencia", subject: "Concurrencia", status: "active", materials: [],
		scopeContract: { summary: "", includedTopics: [], excludedTopics: [], permittedAids: [], sourceAnchors: [] }, modules: [], nodes: [n9, n10],
		architectRounds: [], advisoryPivots: [], linkedSessionIds: [], linkedExamSimIds: [], createdAt: NOW, updatedAt: NOW } as unknown as LearningGoal;
	stores.goalsStore.saveGoal(goal);
	const item = "Requisito previo: " + n9.title;
	const chat = stores.chatStore.createChat("L13", "teach" as never, { goalId: "g1", roadmapNodeId: "n10", subject: "Concurrencia", topic: n10.title,
		competencyIds: ["comp_l13"], sessionIntent: "teach",
		plannedSession: { id: "p", objective: "o", passCriterion: "c", priorReview: [item], sources: [],
			priorReviewTargets: [{ item, nodeId: "n9", competencyIds: ["comp_l12"] }] } } as never);
	let t = Date.parse(NOW);
	const probe = (id: string, question: string): LhMessage[] => [
		{ id: `${id}-m`, role: "assistant", stopReason: "toolUse", timestamp: ++t, content: [{ type: "toolCall", id, name: "probe", arguments: { question } }] } as unknown as LhMessage,
		{ id: `${id}-r`, role: "toolResult", toolCallId: id, toolName: "probe", isError: false, content: [{ type: "text", text: "{}" }], timestamp: ++t,
			details: { kind: "quiz", tool: "probe", questionText: question, answers: [{ index: 0, label: "8", letter: "A" }], correct: true } } as unknown as LhMessage,
	];
	stores.chatStore.saveMessages(chat.id, [
		...probe("review", "Maekawa con N=5 nodos: ¿cuántos mensajes se envían para entrar en la sección crítica?"),
		...probe("own", "¿Qué garantiza el algoritmo del Rey con un general traidor?"),
	]);
	recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
	const ev = (id: string) => stores.learnerStore.readEvidence().find(e => e.toolCallId === id)!;
	assert.deepEqual(ev("review").competencyIds, ["comp_l12"]);
	assert.equal(ev("review").roadmapNodeId, "n9");
	assert.equal(ev("review").isDiagnostic, true);
	assert.deepEqual(ev("own").competencyIds, ["comp_l13"], "the session's own warm-up probe is unchanged");
	assert.equal(ev("own").roadmapNodeId, "n10");
});

it("the in-chat plan shows the objective, pass criterion and prior review without opening it", async () => {
	const { SessionPlanStatus } = await import("../components/session-plan-status.tsx");
	const plan = { id: "p", objective: "Aprender Lección 7", passCriterion: "Acertar 2 de 3", priorReview: ["Requisito previo: Lección 6"], sources: [] };
	const html = renderToStaticMarkup(<SessionPlanStatus chatId="c1" initial={plan as never} />);
	const { document } = parseHTML(`<html><body>${html}</body></html>`);
	const spec = document.querySelector("[data-testid=session-plan-spec]")!;
	assert.ok(spec && !spec.closest("details"), "visible outside the collapsed sources");
	assert.match(spec.textContent!, /ObjectiveAprender Lección 7Pass whenAcertar 2 de 3Review firstRequisito previo: Lección 6/);
	assert.doesNotMatch(html, /\b(?:text|bg|border)-(?:red|green|amber|yellow|emerald)-\d/);
});
