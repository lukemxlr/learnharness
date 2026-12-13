/**
 * A02 (M1 · #16): vom tatsächlichen Aufgabenaufruf bis zum richtigen Lernziel.
 *
 * Exercises the REAL admission tools (problem / plugin pose execute, not just
 * pre-saved chats) through to evidence capture (`recordTurnEvidence`), with an
 * EMPTY knowledge graph: competencies A and B are offered, a normal task, a
 * contrast drill and a plugin task each target A — only A may be credited.
 * Unknown/ambiguous targets get no collective credit; teach/plugin questions
 * fail closed with several session competencies; a pose straddling a
 * compaction marker still attributes; new profiles start without automatic
 * graph extraction while existing effective settings are preserved.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { Type } from "typebox";
import type { LhMessage } from "../src/core/native-messages.ts";

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-a02-"));
process.env.LH_DATA_DIR = TEST_ROOT;
process.env.LH_AUTH_FILE = path.join(TEST_ROOT, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(TEST_ROOT);
assert.equal(boot.ok, true, "test profile bootstrap must succeed");

const { stores } = await import("../src/server/stores.ts");
const { recordTurnEvidence, rebindInferredChatEvidence } = await import("../src/server/learner-memory.ts");
const { problemTool } = await import("../src/agent/tools/practice.ts");
import type { PracticeGate, PracticeTargetContext } from "../src/agent/tools/practice.ts";
const { pluginProblemTools } = await import("../src/agent/plugin-problem-tools.ts");
const { buildTutorMemoryBrief } = await import("../src/core/learner/brief.ts");
const { resolveSettings } = await import("../src/core/settings-resolution.ts");
const { readSettings } = await import("../src/store/settings.ts");
const { SETTINGS_FILE } = await import("../config.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

const TS = (min: number) => Date.parse(`2026-12-12T10:${String(min).padStart(2, "0")}:00Z`);

/** Production-shaped validators: active competencies + whole graph (here: empty). */
function targetsWith(graphNodes: PracticeTargetContext["graphNodes"]): PracticeTargetContext {
	return {
		graphNodes,
		competencies: () =>
			stores.learnerStore
				.listCompetencies()
				.filter((c) => !c.archived && !c.mergedIntoId)
				.map((c) => ({ id: c.id, title: c.title })),
	};
}

const emptyGraph = targetsWith(() => []);

/** Direct upserts: ensureCompetency dedupes by topic, so A/B need their own records. */
function mkComp(id: string, title: string, topic: string) {
	const now = new Date(TS(0)).toISOString();
	return stores.learnerStore.upsertCompetency({ id, subject: "Chemistry", topic, title, aliases: [], goalIds: [], roadmapNodeIds: [], createdAt: now, updatedAt: now });
}
const compA02 = () => mkComp("comp_a02_a", "Flammenprobe", "Flammenprobe");
const compB02 = () => mkComp("comp_a02_b", "Faellung", "Faellung");

function seedWatchpoints(compA: string, compB: string) {
	const now = new Date(TS(0)).toISOString();
	stores.learnerStore.saveWatchpoints([
		{ id: "wp_a02_a", subject: "Chemistry", topic: "Nachweisreaktionen", competencyIds: [compA], title: "Flammenprobe gap", pattern: "Confuses flame colours", missClass: "discrimination", status: "active", evidenceIds: [], createdAt: now, updatedAt: now, source: "curator" },
		{ id: "wp_a02_b", subject: "Chemistry", topic: "Nachweisreaktionen", competencyIds: [compB], title: "Faellung gap", pattern: "Misses precipitate cue", missClass: "cue", status: "active", evidenceIds: [], createdAt: now, updatedAt: now, source: "curator" },
	]);
}

async function poseNative(gate: PracticeGate, targets: PracticeTargetContext, raw: Record<string, unknown>) {
	const tool = problemTool(gate, targets);
	const prepared = (tool.prepareArguments ? tool.prepareArguments(raw) : raw) as never;
	const res = await tool.execute("pose-call", prepared);
	return { res, prepared };
}

function savePoseConclude(chatId: string, opts: {
	poseId: string; concludeId: string; min: number; poseName?: string; poseArgs: Record<string, unknown>;
	ackDetails?: unknown; extraBetween?: LhMessage[];
}) {
	const plugin = (opts.ackDetails as { pluginProblem?: { problemId: string; pluginId: string; typeId: string; contractVersion: number } } | undefined)?.pluginProblem;
	const learnerAnswer: LhMessage = plugin
		? { id: `${opts.poseId}-sub`, role: "custom", customType: "plugin-problem-submission", timestamp: TS(opts.min) + 500,
			details: { kind: "plugin-problem-submission", problemId: plugin.problemId, pluginId: plugin.pluginId, typeId: plugin.typeId, contractVersion: plugin.contractVersion, submission: "answer", thinking: "", submittedAt: new Date(TS(opts.min) + 500).toISOString() } } as unknown as LhMessage
		: { id: `${opts.poseId}-ans`, role: "custom", customType: "practice-thinking", timestamp: TS(opts.min) + 500,
			details: { problemCallId: opts.poseId, text: "Learner answer" } } as unknown as LhMessage;
	const msgs: LhMessage[] = [
		{ id: `${opts.poseId}-m`, role: "assistant", stopReason: "toolUse", timestamp: TS(opts.min), content: [{ type: "toolCall", id: opts.poseId, name: opts.poseName ?? "problem", arguments: opts.poseArgs }] } as LhMessage,
		{ id: `${opts.poseId}-ack`, role: "toolResult", toolCallId: opts.poseId, toolName: opts.poseName ?? "problem", isError: false, content: [{ type: "text", text: "Problem posed" }], ...(opts.ackDetails ? { details: opts.ackDetails } : {}), timestamp: TS(opts.min) } as LhMessage,
		learnerAnswer,
		...(opts.extraBetween ?? []),
		{ id: `${opts.concludeId}-m`, role: "assistant", stopReason: "stop", timestamp: TS(opts.min + 1), content: [{ type: "toolCall", id: opts.concludeId, name: "conclude", arguments: { outcome: "solved", rung: "R0", missClass: null, verdict: "Clean independent solution." } }] } as unknown as LhMessage,
		{ id: `${opts.concludeId}-ack`, role: "toolResult", toolCallId: opts.concludeId, toolName: "conclude", isError: false, content: [], timestamp: TS(opts.min + 1) },
	];
	stores.chatStore.saveMessages(chatId, msgs);
	recordTurnEvidence(stores.chatStore.getChat(chatId)!);
	return stores.learnerStore.readEvidence().find((e) => e.toolCallId === opts.concludeId);
}

describe("A02 target attribution (empty graph)", () => {
	it("normal task, contrast drill and plugin task targeting A credit only A", async () => {
		const compA = compA02();
		const compB = compB02();
		seedWatchpoints(compA.id, compB.id);

		// ── Normal practice task, posed through the real problem tool ──
		const gateN: PracticeGate = { problemActive: false };
		const { res: resN, prepared: prepN } = await poseNative(gateN, emptyGraph, {
			statement: "Welche Farbe zeigt die Flammenprobe fuer Natrium?", mode: "recall", target: [compA.id], modelSolution: "Orange-gelb.",
		});
		assert.equal((resN.details as { invalidInput?: unknown })?.invalidInput ?? resN.isError, undefined, "competency target must be admitted with an empty graph");
		assert.equal(gateN.problemActive, true);
		const chatN = stores.chatStore.createChat("A02 normal", "practice", { subject: "Chemistry", topic: "Nachweisreaktionen", competencyIds: [compA.id, compB.id], sessionIntent: "practice" });
		const evN = savePoseConclude(chatN.id, { poseId: "a02-n-pose", concludeId: "a02-n-conc", min: 2, poseArgs: prepN as Record<string, unknown> });
		assert.deepEqual(evN?.competencyIds, [compA.id], "normal task must credit only A");
		const wpsN = stores.learnerStore.listWatchpoints();
		assert.equal(wpsN.find((w) => w.id === "wp_a02_a")?.status, "resolved", "watchpoint A resolves");
		assert.equal(wpsN.find((w) => w.id === "wp_a02_b")?.status, "active", "watchpoint B stays active");

		// ── Contrast drill ──
		const gateC: PracticeGate = { problemActive: false };
		const { res: resC, prepared: prepC } = await poseNative(gateC, emptyGraph, {
			statement: "Flammenprobe oder Faellung?", mode: "discrimination", target: ["Flammenprobe"], modelSolution: "Flammenprobe.",
		});
		assert.equal((resC.details as { invalidInput?: unknown })?.invalidInput ?? resC.isError, undefined, "competency title target must be admitted");
		assert.deepEqual((prepC as { target?: string[] }).target, [compA.id], "title normalizes to the competency id inside its own namespace");
		const chatC = stores.chatStore.createChat("A02 contrast", "practice", { subject: "Chemistry", topic: "Nachweisreaktionen", competencyIds: [compA.id, compB.id], sessionIntent: "contrast_drill" });
		const evC = savePoseConclude(chatC.id, { poseId: "a02-c-pose", concludeId: "a02-c-conc", min: 5, poseArgs: prepC as Record<string, unknown> });
		assert.deepEqual(evC?.competencyIds, [compA.id], "contrast drill must credit only A");

		// ── Plugin practice task, posed through the real plugin tool ──
		const gateP: PracticeGate = { problemActive: false };
		const tools = pluginProblemTools([{
			pluginId: "a02-fixture",
			definition: { id: "code", label: "Code", contractVersion: 1, tool: { toolName: "problem_code_a02", description: "Pose code" }, problemSchema: Type.Object({}), submissionSchema: Type.String({ minLength: 1 }) } as never,
			signal: new AbortController().signal,
			requireActive: () => {},
		}], chatC.id, gateP, emptyGraph);
		const pluginTool = tools[0]!;
		const rawPlugin = { statement: "Implementiere f.", mode: "composition", target: [compA.id], modelSolution: "Die Loesung.", payload: {} };
		const preparedPlugin = pluginTool.prepareArguments ? pluginTool.prepareArguments(rawPlugin) : rawPlugin;
		const resP = await pluginTool.execute("a02-p-pose", preparedPlugin, undefined);
		assert.equal((resP.details as { invalidInput?: unknown })?.invalidInput ?? resP.isError, undefined, "plugin competency target must be admitted with an empty graph");
		const snapshot = (resP.details as { pluginProblem?: { input?: { target?: string[] } } })?.pluginProblem;
		assert.deepEqual(snapshot?.input?.target, [compA.id], "plugin snapshot carries the competency target");
		const chatP = stores.chatStore.createChat("A02 plugin", "practice", { subject: "Chemistry", topic: "Nachweisreaktionen", competencyIds: [compA.id, compB.id], sessionIntent: "practice" });
		const evP = savePoseConclude(chatP.id, {
			poseId: "a02-p-pose", concludeId: "a02-p-conc", min: 8, poseName: "problem_code_a02",
			poseArgs: { ...rawPlugin, target: snapshot!.input!.target },
			ackDetails: { pluginProblem: snapshot },
		});
		assert.deepEqual(evP?.competencyIds, [compA.id], "plugin task must credit only A");
		assert.equal(stores.learnerStore.listWatchpoints().find((w) => w.id === "wp_a02_b")?.status, "active", "watchpoint B never resolved by A-targeted tasks");
	});

	it("unknown, ambiguous and cross-namespace targets are rejected at admission", async () => {
		const compA = compA02();
		const now = new Date(TS(0)).toISOString();
		for (const [id, subject] of [["comp_a02_dup1", "Physics"], ["comp_a02_dup2", "Biology"]] as const) {
			stores.learnerStore.upsertCompetency({ id, subject, topic: "Doppelt", title: "Doppelt", aliases: [], goalIds: [], roadmapNodeIds: [], createdAt: now, updatedAt: now });
		}
		const graphTargets = targetsWith(() => [{ id: "n_a02_1", name: "Flammenprobe" }]);

		for (const [label, targets, target] of [
			["unknown token", targetsWith(() => []), ["gibts-nicht"]],
			["ambiguous competency title", targetsWith(() => []), ["Doppelt"]],
			["name in both namespaces", graphTargets, ["Flammenprobe"]],
		] as const) {
			const gate: PracticeGate = { problemActive: false };
			const { res } = await poseNative(gate, targets, { statement: "s", mode: "recall", target, modelSolution: "m" });
			assert.ok((res.details as { invalidInput?: unknown })?.invalidInput ?? res.isError, `${label} must be rejected`);
			assert.equal(gate.problemActive, false, `${label} must not activate a problem`);
		}
		void compA;
	});

	it("untagged multi-competency poses fail closed; untagged single-competency poses credit the focus", async () => {
		const compA = compA02();
		const compB = compB02();

		const gateMulti: PracticeGate = { problemActive: false };
		const { res: resMulti, prepared: prepMulti } = await poseNative(gateMulti, emptyGraph, { statement: "s", mode: "recall", modelSolution: "m" });
		assert.equal((resMulti.details as { invalidInput?: unknown })?.invalidInput ?? resMulti.isError, undefined, "untagged pose stays admissible");
		const chatMulti = stores.chatStore.createChat("A02 untagged multi", "practice", { subject: "Chemistry", topic: "Nachweisreaktionen", competencyIds: [compA.id, compB.id], sessionIntent: "practice" });
		const evMulti = savePoseConclude(chatMulti.id, { poseId: "a02-u-pose", concludeId: "a02-u-conc", min: 12, poseArgs: prepMulti as Record<string, unknown> });
		assert.deepEqual(evMulti?.competencyIds, [], "no collective credit for an untagged multi-competency task");

		const gateSingle: PracticeGate = { problemActive: false };
		const { prepared: prepSingle } = await poseNative(gateSingle, emptyGraph, { statement: "s", mode: "recall", modelSolution: "m" });
		const chatSingle = stores.chatStore.createChat("A02 untagged single", "practice", { subject: "Chemistry", topic: "Nachweisreaktionen", competencyIds: [compA.id], sessionIntent: "practice" });
		const evSingle = savePoseConclude(chatSingle.id, { poseId: "a02-s-pose", concludeId: "a02-s-conc", min: 15, poseArgs: prepSingle as Record<string, unknown> });
		assert.deepEqual(evSingle?.competencyIds, [compA.id], "single-competency session focus still credits");
	});

	it("a graph-only target keeps the graph trace but credits no competency", async () => {
		const graphTargets = targetsWith(() => [{ id: "n_a02_1", name: "Flammenprobe" }]);
		const gate: PracticeGate = { problemActive: false };
		const { res, prepared } = await poseNative(gate, graphTargets, { statement: "s", mode: "recall", target: ["n_a02_1"], modelSolution: "m" });
		assert.equal((res.details as { invalidInput?: unknown })?.invalidInput ?? res.isError, undefined, "graph target stays admissible in its own namespace");
		const chat = stores.chatStore.createChat("A02 graph start", "practice", { subject: "Chemistry", topic: "Nachweisreaktionen", competencyIds: [compA02().id, compB02().id], sessionIntent: "practice" });
		const ev = savePoseConclude(chat.id, { poseId: "a02-g-pose", concludeId: "a02-g-conc", min: 18, poseArgs: prepared as Record<string, unknown> });
		assert.deepEqual(ev?.competencyIds, [], "graph propositions never auto-credit a competency");
	});

	it("attribution survives a compaction marker between pose and conclude; the brief carries competency ids", async () => {
		const compA = compA02();
		const compB = compB02();
		const gate: PracticeGate = { problemActive: false };
		const { prepared } = await poseNative(gate, emptyGraph, { statement: "s", mode: "recall", target: [compA.id], modelSolution: "m" });
		const chat = stores.chatStore.createChat("A02 compaction", "practice", { subject: "Chemistry", topic: "Nachweisreaktionen", competencyIds: [compA.id, compB.id], sessionIntent: "practice" });
		const compaction: LhMessage = { id: "a02-compact-1", role: "custom", customType: "compaction", content: "Earlier practice summarized.", display: true, details: { firstKeptMessageId: "a02-x-pose-m" }, timestamp: TS(21) } as LhMessage;
		const ev = savePoseConclude(chat.id, { poseId: "a02-x-pose", concludeId: "a02-x-conc", min: 20, poseArgs: prepared as Record<string, unknown>, extraBetween: [compaction] });
		assert.deepEqual(ev?.competencyIds, [compA.id], "pose before the compaction cut still attributes to A only");

		const state = { masteryStatus: "watchpoint" as const, dueState: "none" as const, independentProofCount: 0, totalEvidenceCount: 1, excludedEvidenceCount: 0, activeWatchpointCount: 1, explanation: "" };
		const brief = buildTutorMemoryBrief({
			competencies: [{ ...compA, state }, { ...compB, state }] as never,
			watchpoints: [], observations: [],
			learningContext: { subject: "Chemistry", topic: "Nachweisreaktionen", competencyIds: [compA.id, compB.id], sessionIntent: "practice" },
		});
		assert.ok(brief?.includes(compA.id), "brief offers competency A by id (survives compaction as a per-turn prompt segment)");
		assert.ok(brief?.includes(compB.id), "brief offers competency B by id");
	});

	it("evidence attribution strips model debris like admission (persisted args are raw)", () => {
		const compA = compA02();
		const compB = compB02();
		const chat = stores.chatStore.createChat("A02 debris", "practice", { subject: "Chemistry", topic: "Nachweisreaktionen", competencyIds: [compA.id, compB.id], sessionIntent: "practice" });
		const ev = savePoseConclude(chat.id, { poseId: "a02-d-pose", concludeId: "a02-d-conc", min: 35, poseArgs: { statement: "s", mode: "recall", target: [`"${compA.id}"`], modelSolution: "m" } });
		assert.deepEqual(ev?.competencyIds, [compA.id], "debris-wrapped competency id attributes like at admission");
	});

	it("teach quiz/explain/plugin-question fail closed with several competencies, single focus unchanged", async () => {
		const compA = compA02();
		const compB = compB02();
		const mk = (suffix: string, competencyIds: string[]) => {
			const chat = stores.chatStore.createChat(`A02 teach ${suffix}`, undefined, { subject: "Chemistry", topic: "Nachweisreaktionen", competencyIds });
			const occurrence = { messageId: `tq-${suffix}-3`, contentIndex: 0, toolCallId: `tq-${suffix}-code`, toolName: "coding_question" };
			const identity = { questionId: "q1", pluginId: "coding-questions", typeId: "coding", contractVersion: 1 };
			const input = { question: "Implementiere f(n)", type: "check" as const, nodeId: "node", payload: {} };
			stores.chatStore.saveMessages(chat.id, [
				{ id: `tq-${suffix}-1`, role: "assistant", stopReason: "toolUse", timestamp: TS(25), content: [{ type: "toolCall", id: `tq-${suffix}-quiz`, name: "quiz", arguments: { question: "Welche Farbe?" } }] },
				{ id: `tq-${suffix}-2`, role: "toolResult", toolCallId: `tq-${suffix}-quiz`, toolName: "quiz", isError: false, content: [{ type: "text", text: "ok" }], details: { kind: "quiz", tool: "quiz", correct: true, questionText: "Welche Farbe?", answeredAt: "2026-12-12T10:26:00Z" }, timestamp: TS(26) },
				{ id: occurrence.messageId, role: "assistant", stopReason: "toolUse", timestamp: TS(27),
					content: [{ type: "toolCall", id: occurrence.toolCallId, name: occurrence.toolName, arguments: input }],
					lhQuestions: { "0": { ...identity, occurrence, protocolVersion: 2, variant: "teach", label: "Coding", input,
						questionSchema: { type: "object" }, answerSchema: { type: "string" },
						showThinking: true, requiresAnswerRefinement: false, requiresGrading: true } } },
				{ id: `tq-${suffix}-4`, role: "toolResult", toolCallId: occurrence.toolCallId, toolName: occurrence.toolName,
					lhQuestionOccurrence: occurrence, isError: false, content: [{ type: "text", text: "passed" }],
					details: { kind: "plugin-question", ...identity, answer: "code", grading: { result: { status: "passed" } }, answeredAt: "2026-12-12T10:28:00Z" }, timestamp: TS(28) },
				{ id: `exp-${suffix}`, role:"assistant", stopReason:"toolUse", timestamp:TS(29), content:[{type:"toolCall",id:"ex",name:"explain",arguments:{question:"Why?"}}] },
				{ id: "answer", role:"toolResult", toolCallId:"ex", toolName:"explain", isError:false, content:[], timestamp:TS(30), details:{kind:"explain",text:"Ions"} },
				{ id: "grade", role:"assistant", stopReason:"toolUse", timestamp:TS(31), content:[{type:"toolCall",id:"gr",name:"grade_recall",arguments:{toolCallId:"ex",outcome:"solved",verdict:"Correct"}}] },
				{ id: "graded", role:"toolResult", toolCallId:"gr", toolName:"grade_recall", isError:false, content:[], timestamp:TS(32) },
			] as LhMessage[]);
			recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
			return { chatId: chat.id, entries: stores.learnerStore.readEvidence().filter((e) => e.chatId === chat.id) };
		};
		const multi = mk("multi", [compA.id, compB.id]);
		assert.equal(multi.entries.length, 3, "interactions and evidence entries are preserved");
		assert.equal(multi.entries.find(e=>e.toolCallId==="ex")?.adjustments[0]?.newAssessment?.outcome,"solved");
		assert.ok(multi.entries.every((e) => e.competencyIds.length === 0), "multi-competency teach evidence confirms no competency");
		// The metadata rebind must not resurrect credit onto fail-closed entries:
		// empty competencyIds satisfy `every(placeholder)` vacuously — they stay empty.
		await rebindInferredChatEvidence(multi.chatId, "Chemistry", "Nachweisreaktionen");
		const afterRebind = stores.learnerStore.readEvidence().filter((e) => e.chatId === multi.chatId);
		assert.ok(afterRebind.every((e) => e.competencyIds.length === 0), "rebind leaves unattributed entries unattributed");

		const single = mk("single", [compA.id]);
		assert.ok(single.entries.length > 0 && single.entries.every((e) => e.competencyIds.length === 1), "single-competency teach evidence unchanged");
	});

	it("free session without a plan credits the inferred single topic competency", async () => {
		const gate: PracticeGate = { problemActive: false };
		const { prepared } = await poseNative(gate, emptyGraph, { statement: "s", mode: "recall", modelSolution: "m" });
		const chat = stores.chatStore.createChat("A02 free", "practice", { subject: "Geography", topic: "Flussdelta" });
		const ev = savePoseConclude(chat.id, { poseId: "a02-f-pose", concludeId: "a02-f-conc", min: 32, poseArgs: prepared as Record<string, unknown> });
		assert.equal(ev?.competencyIds.length, 1, "fallback topic competency is created and credited");
		assert.equal(ev?.topic, "Flussdelta");
	});

	it("new profiles start without automatic extraction; existing effective settings are preserved (v1→v2 stamp)", async () => {
		assert.equal(resolveSettings(null).graph.enabled, false, "no stored record (new profile) resolves to extraction off");

		// B1 regression (independent review): a file-less profile's FIRST write is a
		// non-graph section PUT — it must land at the current version, or the next
		// read would lazy-stamp extraction ON.
		fs.rmSync(SETTINGS_FILE, { force: true });
		const sectionRoute = await import("../app/api/settings/[section]/route.ts");
		const putRes = await sectionRoute.PUT(
			new Request("http://test/api/settings/general", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ startPage: "dashboard" }) }),
			{ params: Promise.resolve({ section: "general" }) },
		);
		assert.equal(putRes.status, 200, "first section write on a file-less profile succeeds");
		const afterFirstWrite = readSettings();
		assert.equal(afterFirstWrite?.version, 2, "first write lands at v2, not a v1 fallback");
		assert.equal(afterFirstWrite?.graph?.enabled, undefined, "no graph key is stamped onto a new profile");
		assert.equal(resolveSettings(afterFirstWrite).graph.enabled, false, "new profile stays extraction-off after its first write");
		assert.equal(resolveSettings({ version: 2, graph: { enabled: true } }).graph.enabled, true, "explicit on preserved");
		assert.equal(resolveSettings({ version: 2, graph: { enabled: false } }).graph.enabled, false, "explicit off preserved");

		// Legacy v1 record without the graph key: the old factory default (on) was its
		// effective setting, so the lazy migration stamps it explicitly instead of flipping.
		fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ version: 1, general: { startPage: "dashboard" } }));
		const migrated = readSettings();
		assert.equal(migrated?.version, 2, "v1 record is stamped to v2");
		assert.equal(migrated?.graph?.enabled, true, "implicit-on legacy profile keeps its effective setting");
		const onDisk = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8")) as { version?: number; graph?: { enabled?: boolean } };
		assert.equal(onDisk.version, 2, "migration persists the stamp");
		assert.equal(onDisk.graph?.enabled, true);

		fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ version: 1, graph: { enabled: false } }));
		const optedOut = readSettings();
		assert.equal(optedOut?.version, 2);
		assert.equal(optedOut?.graph?.enabled, false, "explicit opt-out survives the stamp untouched");
	});

	it("preserves implicit extraction-on for existing file-less profiles across first boot, unrelated PUT and restart, unlike new profiles", () => {
		const runStep = (dataDir: string, code: string) => {
			const res = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
				env: { ...process.env, LH_DATA_DIR: dataDir, LH_AUTH_FILE: path.join(dataDir, "auth.json") },
				encoding: "utf8",
				timeout: 60_000,
			});
			assert.ifError(res.error);
			assert.equal(res.status, 0, res.stderr);
			return JSON.parse(res.stdout.trim()) as { beforePut: boolean; afterPut: boolean; startPage?: string };
		};
		const bootAndPut = `
			import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";
			import { closeAllAppDbs } from "./src/store/sqlite/db.ts";
			import { releaseAllProfileLocks } from "./src/store/sqlite/profile-lock.ts";
			import { effectiveSettings } from "./src/server/stores.ts";
			import { PUT } from "./app/api/settings/[section]/route.ts";
			const boot = bootstrapProfileStorage(process.env.LH_DATA_DIR);
			if (!boot.ok) throw new Error(boot.error);
			const beforePut = effectiveSettings().graph.enabled;
			const res = await PUT(new Request("http://test/api/settings/general", {
				method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ startPage: "dashboard" }),
			}), { params: Promise.resolve({ section: "general" }) });
			if (res.status !== 200) throw new Error("PUT failed: " + res.status);
			const eff = effectiveSettings();
			closeAllAppDbs(); releaseAllProfileLocks();
			console.log(JSON.stringify({ beforePut, afterPut: eff.graph.enabled, startPage: eff.general.startPage }));
		`;
		const rebootRead = `
			import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";
			import { closeAllAppDbs } from "./src/store/sqlite/db.ts";
			import { releaseAllProfileLocks } from "./src/store/sqlite/profile-lock.ts";
			import { effectiveSettings } from "./src/server/stores.ts";
			const boot = bootstrapProfileStorage(process.env.LH_DATA_DIR);
			if (!boot.ok) throw new Error(boot.error);
			const eff = effectiveSettings();
			closeAllAppDbs(); releaseAllProfileLocks();
			console.log(JSON.stringify({ beforePut: eff.graph.enabled, afterPut: eff.graph.enabled, startPage: eff.general.startPage }));
		`;

		// 1. Existing pre-v2 SQLite profile with a chat and NO settings.json
		const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-a02-legacy-"));
		const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-a02-fresh-"));
		try {
			fs.writeFileSync(path.join(legacyDir, "auth.json"), "{}\n");
			fs.writeFileSync(path.join(freshDir, "auth.json"), "{}\n");
			// Seed a pre-v2 SQLite profile (has a chat, no settings.json, no settings_v2_initialized stamp)
			const seedRes = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
				import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";
				import { closeAllAppDbs, getAppDb } from "./src/store/sqlite/db.ts";
				import { releaseAllProfileLocks } from "./src/store/sqlite/profile-lock.ts";
				import { stores } from "./src/server/stores.ts";
				bootstrapProfileStorage(process.env.LH_DATA_DIR);
				stores.chatStore.createChat("Legacy session", "teach");
				getAppDb(process.env.LH_DATA_DIR).prepare("DELETE FROM schema_meta WHERE key = 'settings_v2_initialized'").run();
				closeAllAppDbs(); releaseAllProfileLocks();
			`], { env: { ...process.env, LH_DATA_DIR: legacyDir, LH_AUTH_FILE: path.join(legacyDir, "auth.json") }, encoding: "utf8", timeout: 60_000 });
			assert.equal(seedRes.status, 0, seedRes.stderr);
			assert.equal(fs.existsSync(path.join(legacyDir, "settings.json")), false);

			// Legacy file-less profile keeps implicit extraction ON across boot, unrelated PUT and restart
			assert.deepEqual(runStep(legacyDir, bootAndPut), { beforePut: true, afterPut: true, startPage: "dashboard" });
			assert.deepEqual(runStep(legacyDir, rebootRead), { beforePut: true, afterPut: true, startPage: "dashboard" });

			// Brand-new profile starts OFF, stays OFF after creating a chat + restart without settings.json, and after unrelated PUT + restart
			const freshChatRes = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
				import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";
				import { closeAllAppDbs } from "./src/store/sqlite/db.ts";
				import { releaseAllProfileLocks } from "./src/store/sqlite/profile-lock.ts";
				import { effectiveSettings, stores } from "./src/server/stores.ts";
				bootstrapProfileStorage(process.env.LH_DATA_DIR);
				stores.chatStore.createChat("New session", "teach");
				const enabled = effectiveSettings().graph.enabled;
				closeAllAppDbs(); releaseAllProfileLocks();
				if (enabled !== false) throw new Error("new profile should start off");
			`], { env: { ...process.env, LH_DATA_DIR: freshDir, LH_AUTH_FILE: path.join(freshDir, "auth.json") }, encoding: "utf8", timeout: 60_000 });
			assert.equal(freshChatRes.status, 0, freshChatRes.stderr);
			assert.equal(fs.existsSync(path.join(freshDir, "settings.json")), false);
			assert.deepEqual(runStep(freshDir, bootAndPut), { beforePut: false, afterPut: false, startPage: "dashboard" });
			assert.deepEqual(runStep(freshDir, rebootRead), { beforePut: false, afterPut: false, startPage: "dashboard" });
		} finally {
			fs.rmSync(legacyDir, { recursive: true, force: true });
			fs.rmSync(freshDir, { recursive: true, force: true });
		}
	});

	it("preserves implicit extraction-on after live-replace restore of a file-less pre-v2 backup, while a file-less v2 backup stays off", () => {
		const runStep = (dataDir: string, code: string) => {
			const res = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
				env: { ...process.env, LH_DATA_DIR: dataDir, LH_AUTH_FILE: path.join(dataDir, "auth.json") },
				encoding: "utf8",
				timeout: 60_000,
			});
			assert.ifError(res.error);
			assert.equal(res.status, 0, res.stderr);
			return JSON.parse(res.stdout.trim()) as { afterRestore: boolean; afterPut: boolean; startPage?: string };
		};
		const restoreAndPut = (preV2: boolean) => `
			import fs from "node:fs";
			import path from "node:path";
			import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";
			import { createBackupSnapshotV2, restoreBackupSnapshotV2Async } from "./src/server/backups-v2.ts";
			import { closeAllAppDbs, getAppDb } from "./src/store/sqlite/db.ts";
			import { releaseAllProfileLocks } from "./src/store/sqlite/profile-lock.ts";
			import { effectiveSettings, stores } from "./src/server/stores.ts";
			import { PUT } from "./app/api/settings/[section]/route.ts";
			const dir = process.env.LH_DATA_DIR;
			const boot = bootstrapProfileStorage(dir);
			if (!boot.ok) throw new Error(boot.error);
			stores.chatStore.createChat("Backup chat", "teach");
			if (${preV2}) getAppDb(dir).prepare("DELETE FROM schema_meta WHERE key = 'settings_v2_initialized'").run();
			const snap = createBackupSnapshotV2({ reason: "manual", dataDir: dir });
			// Live profile now has an explicit v2 settings file with the opposite value before replace-restore
			fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ version: 2, graph: { enabled: ${!preV2} } }));
			await restoreBackupSnapshotV2Async({ id: snap.id, mode: "replace", dataDir: dir });
			const afterRestore = effectiveSettings().graph.enabled;
			const res = await PUT(new Request("http://test/api/settings/general", {
				method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ startPage: "dashboard" }),
			}), { params: Promise.resolve({ section: "general" }) });
			if (res.status !== 200) throw new Error("PUT failed: " + res.status);
			const eff = effectiveSettings();
			closeAllAppDbs(); releaseAllProfileLocks();
			console.log(JSON.stringify({ afterRestore, afterPut: eff.graph.enabled, startPage: eff.general.startPage }));
		`;
		const rebootRead = `
			import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";
			import { closeAllAppDbs } from "./src/store/sqlite/db.ts";
			import { releaseAllProfileLocks } from "./src/store/sqlite/profile-lock.ts";
			import { effectiveSettings } from "./src/server/stores.ts";
			const boot = bootstrapProfileStorage(process.env.LH_DATA_DIR);
			if (!boot.ok) throw new Error(boot.error);
			const eff = effectiveSettings();
			closeAllAppDbs(); releaseAllProfileLocks();
			console.log(JSON.stringify({ afterRestore: eff.graph.enabled, afterPut: eff.graph.enabled, startPage: eff.general.startPage }));
		`;

		const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-a02-restore-legacy-"));
		const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-a02-restore-v2-"));
		try {
			fs.writeFileSync(path.join(legacyDir, "auth.json"), "{}\n");
			fs.writeFileSync(path.join(freshDir, "auth.json"), "{}\n");
			assert.deepEqual(runStep(legacyDir, restoreAndPut(true)), { afterRestore: true, afterPut: true, startPage: "dashboard" });
			assert.deepEqual(runStep(legacyDir, rebootRead), { afterRestore: true, afterPut: true, startPage: "dashboard" });
			assert.deepEqual(runStep(freshDir, restoreAndPut(false)), { afterRestore: false, afterPut: false, startPage: "dashboard" });
			assert.deepEqual(runStep(freshDir, rebootRead), { afterRestore: false, afterPut: false, startPage: "dashboard" });
		} finally {
			fs.rmSync(legacyDir, { recursive: true, force: true });
			fs.rmSync(freshDir, { recursive: true, force: true });
		}
	});
});
