import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, type JsonObject, type JsonValue } from "@earendil-works/pi-ai";
import { clonePluginQuestionJson } from "../src/core/plugin-questions.ts";
import { newThinkingMessage, openProblemsOf, type LhMessage } from "../src/core/native-messages.ts";

const root = mkdtempSync(join(tmpdir(), "lh-follow-up-"));
process.env.LH_DATA_DIR = join(root, "data");
process.env.LH_AUTH_FILE = join(root, "auth.json");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs, getAppDb } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
assert.equal(bootstrapProfileStorage(process.env.LH_DATA_DIR).ok, true);
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	rmSync(root, { recursive: true, force: true });
});
const { stores: { chatStore, learnerStore } } = await import("../src/server/stores.ts");
const { POST } = await import("../app/api/chats/[id]/practice/follow-up/route.ts");
const { readPracticeReport } = await import("../src/server/practice-report.ts");

const native = { statement: "Which is even?", mode: "discrimination", format: "Single choice",
	choices: ["3", "4"], modelSolution: "SECRET: 4" };
function source(input: JsonObject = native, name = "problem", details: JsonValue = null) {
	const { id } = chatStore.createChat("Original", "practice", { subject: "Math", memoryDisabled: true, sessionIntent: "blind_retest" });
	const messages: LhMessage[] = [
		{ ...fauxAssistantMessage([fauxToolCall(name, input, { id: "old" })], { stopReason: "toolUse" }), id: "pose" },
		{ role: "toolResult", id: "ack", toolCallId: "old", toolName: name, timestamp: Date.now(), isError: false, content: [], details },
		newThinkingMessage("old", "old answer", [{ type: "image", mimeType: "image/png", data: "AAAA" }]),
	];
	chatStore.saveMessages(id, messages);
	return id;
}
async function post(id: string, changes = {}, status = 200) {
	const { report, revision } = readPracticeReport(id);
	const body = { revision, key: report.items[0]!.key, mode: "retry", ...changes };
	const response = await POST(new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) }),
		{ params: Promise.resolve({ id }) });
	const result = await response.json();
	assert.equal(response.status, status, JSON.stringify(result));
	assert.doesNotMatch(JSON.stringify(result), /SECRET|old answer/);
	return result;
}

test("retry starts one independent choice problem with a clean answer and preserves history", async () => {
	const id = source();
	const before = chatStore.getChat(id);
	const result = await post(id);
	assert.deepEqual(Object.keys(result), ["id"]);
	assert.notEqual(result.id, id);
	const chat = chatStore.getChat(result.id)!;
	assert.equal(chat.kind, "practice");
	assert.equal(chat.learningContext?.sessionIntent, "practice");
	assert.equal(chat.learningContext?.memoryDisabled, true);
	assert.equal(chat.settings?.practice?.viewMode, "single");
	assert.equal(chat.messages.length, 2);
	const open = openProblemsOf(chat.messages);
	assert.equal(open.length, 1);
	assert.notEqual(open[0]!.toolCallId, "old");
	assert.deepEqual(open[0]!.input, native);
	assert.deepEqual(readPracticeReport(chat.id).report.items[0]!.answers, []);
	assert.deepEqual(chatStore.getChat(id), before);
});

test("plugin retries use a fresh validated snapshot and refuse disabled registrations", async t => {
	const dist = join(process.env.LH_DATA_DIR!, "plugins", "example", "dist");
	mkdirSync(dist, { recursive: true });
	writeFileSync(join(dist, "manifest.json"), JSON.stringify({ apiVersion: 1, id: "example",
		name: "Example", version: "1.0.0", minAppVersion: "0.4.0", backend: "backend.cjs" }));
	writeFileSync(join(dist, "backend.cjs"), "exports.activate = ctx => ctx.handle('context', () => ctx);");
	const { getPluginHost } = await import("../src/server/plugins.ts");
	const { pluginProblemTools } = await import("../src/agent/plugin-problem-tools.ts");
	const { Type } = await import("typebox");
	const host = await getPluginHost();
	t.after(() => host.dispose());
	await host.setEnabled("example", true);
	const ctx = await host.call("example", "context") as import("../src/core/plugins.ts").PluginBackendContext;
	ctx.registerProblemType({ id: "code", label: "Code", contractVersion: 1,
		tool: { toolName: "code_problem", description: "Pose code" },
		problemSchema: Type.Object({ starter: Type.String() }), submissionSchema: Type.String() });
	const contributions = host.agentContributions({ chatId: "source", agent: "practice" }, []);
	const tool = pluginProblemTools(contributions.problemTypes!, "source", { problemActive: false })[0]!;
	const input = { statement: "Implement f", mode: "composition", modelSolution: "SECRET", payload: { starter: "f()" } };
	const ack = await tool.execute("old", input);
	const id = source(input, tool.name, clonePluginQuestionJson(ack.details));
	const before = chatStore.getChat(id)!;
	const old = openProblemsOf(before.messages)[0]!.pluginProblem!;
	const result = await post(id);
	const open = openProblemsOf(chatStore.getChat(result.id)!.messages);
	assert.equal(open.length, 1);
	assert.deepEqual(open[0]!.pluginProblem!.input, input);
	assert.notEqual(open[0]!.pluginProblem!.problemId, old.problemId);
	await host.setEnabled("example", false);
	const count = chatStore.listChats().length;
	await post(id, {}, 409);
	assert.equal(chatStore.listChats().length, count);
	assert.deepEqual(chatStore.getChat(id), before);
});

function graded(competencyIds: string[]) {
	const id = source();
	const { messages, createdAt } = chatStore.getChat(id)!;
	const args = { problemCallId: "old", outcome: "solved", verdict: "yes", rung: "R0" };
	chatStore.saveMessages(id, [...messages,
		{ ...fauxAssistantMessage([fauxToolCall("conclude", args, { id: "c" })], { stopReason: "toolUse" }), id: "end" },
		{ id: "result", role: "toolResult", toolCallId: "c", toolName: "conclude", timestamp: Date.now(),
			isError: false, content: [], details: null }]);
	const context = { subject: "Math", topic: "Arithmetic" };
	learnerStore.upsertCompetency({ ...context, id: "parity", title: "Even and odd",
		aliases: [], goalIds: [], roadmapNodeIds: [], createdAt, updatedAt: createdAt });
	learnerStore.appendEvidence({ ...context, id, dedupeKey: id, at: createdAt, sourceKind: "practice",
		chatId: id, toolCallId: "c", competencyIds, promptSummary: native.statement, adjustments: [],
		original: { outcome: "solved", rung: "R0", missClass: null, verdict: "yes", gradingMethod: "ai_assessment" } });
	return id;
}

test("fresh practice uses only the confirmed skill and preserves memory and library restrictions", async () => {
	const id = graded(["parity"]);
	chatStore.saveSettings(id, { libraryAccess: { mode: "off", allowedIds: [] } });
	const before = learnerStore.readEvidence();
	const result = await post(id, { mode: "practice" });
	assert.match(result.openingPrompt, /different/i);
	assert.match(result.openingPrompt, /Even and odd/);
	const chat = chatStore.getChat(result.id)!;
	assert.deepEqual(chat.messages, []);
	assert.deepEqual(chat.learningContext?.competencyIds, ["parity"]);
	assert.equal(chat.learningContext?.memoryDisabled, true);
	assert.equal(chat.settings?.libraryAccess?.mode, "off");
	assert.deepEqual(learnerStore.readEvidence(), before);
});

test("stale, invalid, ambiguous and inaccessible requests never create a chat", async () => {
	const id = source();
	const ambiguous = graded(["parity", "other"]);
	const materials = source({ ...native, source: "My materials" });
	const count = chatStore.listChats().length;
	await post(id, { revision: "stale" }, 409);
	await post(id, { key: "missing" }, 404);
	await post(id, { compareId: "missing" }, 404);
	await post(id, { statement: "replacement" }, 400);
	await post(id, { mode: "practice" }, 409);
	await post(ambiguous, { mode: "practice" }, 409);
	await post(materials, {}, 400);
	assert.equal(chatStore.listChats().length, count);
});

test("a failed pose write rolls back the entire session", async () => {
	const id = source();
	const count = chatStore.listChats().length;
	getAppDb().exec("CREATE TEMP TRIGGER fail_pose BEFORE UPDATE ON chat_messages BEGIN SELECT RAISE(ABORT, 'fail'); END");
	try {
		await post(id, {}, 500);
		assert.equal(chatStore.listChats().length, count);
	} finally {
		getAppDb().exec("DROP TRIGGER fail_pose");
	}
});

test("retry refuses unusable choice options before creating a session", async () => {
	const id = source({ ...native, choices: ["4", " 4 "] });
	const count = chatStore.listChats().length;
	await post(id, {}, 409);
	assert.equal(chatStore.listChats().length, count);
});

test("historical single skills keep their label but cannot be practised once archived or excluded", () => {
	const id = graded(["parity"]);
	const skill = learnerStore.getCompetency("parity")!;
	assert.equal(readPracticeReport(id).report.next?.action,"practice");
	learnerStore.upsertCompetency({...skill,archived:true});
	const history = readPracticeReport(id).report;
	assert.equal(history.next,null);
	assert.equal(history.items[0]?.canPractice,false);
	assert.deepEqual(history.items[0]?.competencyIds,["parity"]);
	learnerStore.upsertCompetency(skill);
	learnerStore.appendEvidenceAdjustment(id,{id:"exclude",at:new Date().toISOString(),action:"exclude",
		reasonCategory:"other",actor:"learner",isManualOverride:false});
	assert.equal(readPracticeReport(id).report.items[0]?.canPractice,false);
});
