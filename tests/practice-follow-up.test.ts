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
const { GET: getChatRoute } = await import("../app/api/chats/[id]/route.ts");
const { createConfiguredChat, SessionOptionsError } = await import("../src/server/create-configured-chat.ts");
const { createGoal, syncChatLibraryAccessWithGoal, updateGoal } = await import("../src/server/goals.ts");
const { uploadToLibrary } = await import("../src/server/library.ts");
const { readPracticeReport } = await import("../src/server/practice-report.ts");
const { defaultPractice } = await import("../src/core/practice-config.ts");

const native = { statement: "Which is even?", mode: "discrimination", format: "Single choice",
	choices: ["3", "4"], modelSolution: "SECRET: 4" };
function source(
	input: JsonObject = native,
	name = "problem",
	details: JsonValue = null,
	contextOverrides: Record<string, unknown> = {},
) {
	const { id } = chatStore.createChat("Original", "practice", {
		subject: "Math",
		memoryDisabled: true,
		sessionIntent: "blind_retest",
		...contextOverrides,
	});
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

function graded(competencyIds: string[], input: JsonObject = native, contextOverrides: Record<string, unknown> = {}) {
	const id = source(input, "problem", null, contextOverrides);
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

test("follow-up preserves goal library restrictions, revocations and user pins on both retry and practice", async () => {
	const enc = new TextEncoder();
	const uploaded = await uploadToLibrary({
		files: [
			{ relativePath: "doc-a.txt", bytes: enc.encode("Document A content"), declaredMimeType: "text/plain" },
			{ relativePath: "doc-b.txt", bytes: enc.encode("Document B content"), declaredMimeType: "text/plain" },
			{ relativePath: "pin-p.txt", bytes: enc.encode("Pinned P content"), declaredMimeType: "text/plain" },
		],
	});
	const byName = new Map(uploaded.added.map(entry => [entry.name, entry.id]));
	const docA = byName.get("doc-a.txt")!;
	const docB = byName.get("doc-b.txt")!;
	const pinP = byName.get("pin-p.txt")!;

	const goal = createGoal({ kind: "learning_goal", title: "Algebra Goal", subject: "Math" });
	updateGoal(goal.id, { libraryRefs: [{ id: docA, kind: "file" }, { id: docB, kind: "file" }] });

	const restrictedId = graded(["parity"], native, { goalId: goal.id, sessionIntent: "practice" });
	chatStore.saveSettings(restrictedId, {
		libraryAccess: { mode: "selected", allowedIds: [docA] },
		goalLibrarySync: { syncedIds: [docA, docB], userRestricted: true },
	});
	const restrictedBefore = chatStore.getChat(restrictedId);

	for (const mode of ["retry", "practice"] as const) {
		const res = await post(restrictedId, { mode });
		const followUp = chatStore.getChat(res.id)!;
		assert.deepEqual(followUp.settings?.libraryAccess, { mode: "selected", allowedIds: [docA] });
		assert.deepEqual(followUp.settings?.goalLibrarySync, { syncedIds: [docA, docB], userRestricted: true });
		assert.deepEqual(syncChatLibraryAccessWithGoal(followUp), { mode: "selected", allowedIds: [docA] });
		const fetched = await (await getChatRoute(new Request("http://localhost/"), { params: Promise.resolve({ id: res.id }) })).json();
		assert.deepEqual(fetched.settings?.libraryAccess, { mode: "selected", allowedIds: [docA] });
	}
	assert.deepEqual(chatStore.getChat(restrictedId), restrictedBefore);

	// Now test revocations + user pins on both restricted and unrestricted sources (before source is re-synced)
	const restrictedPinnedId = graded(["parity"], native, { goalId: goal.id, sessionIntent: "practice" });
	chatStore.saveSettings(restrictedPinnedId, {
		libraryAccess: { mode: "selected", allowedIds: [docA, pinP] },
		goalLibrarySync: { syncedIds: [docA, docB], userRestricted: true },
	});
	const unrestrictedPinnedId = graded(["parity"], native, { goalId: goal.id, sessionIntent: "practice" });
	chatStore.saveSettings(unrestrictedPinnedId, {
		libraryAccess: { mode: "selected", allowedIds: [docA, docB, pinP] },
		goalLibrarySync: { syncedIds: [docA, docB] },
	});
	const revokedMaterialId = graded(["parity"], { ...native, source: "My materials" }, { goalId: goal.id, sessionIntent: "practice" });
	chatStore.saveSettings(revokedMaterialId, {
		libraryAccess: { mode: "selected", allowedIds: [docA] },
		goalLibrarySync: { syncedIds: [docA, docB], userRestricted: true },
	});
	const beforeRevokeReport = readPracticeReport(revokedMaterialId).report;
	assert.equal(beforeRevokeReport.items[0]?.canRetry, true);
	assert.equal(beforeRevokeReport.items[0]?.canPractice, true);
	assert.equal(beforeRevokeReport.next?.action, "practice");

	// Revoke docA from the goal; goal now only grants docB.
	updateGoal(goal.id, { libraryRefs: [{ id: docB, kind: "file" }] });
	const restrictedPinnedBefore = chatStore.getChat(restrictedPinnedId);
	const unrestrictedPinnedBefore = chatStore.getChat(unrestrictedPinnedId);
	const revokedMaterialBefore = chatStore.getChat(revokedMaterialId);

	const revokedReport = readPracticeReport(revokedMaterialId).report;
	assert.equal(revokedReport.items[0]?.canRetry, false);
	assert.equal(revokedReport.items[0]?.canPractice, false);
	assert.equal(revokedReport.next, null);
	assert.deepEqual(chatStore.getChat(revokedMaterialId), revokedMaterialBefore);

	for (const mode of ["retry", "practice"] as const) {
		const resRestricted = await post(restrictedPinnedId, { mode });
		const chatRestricted = chatStore.getChat(resRestricted.id)!;
		assert.deepEqual(chatRestricted.settings?.libraryAccess, { mode: "selected", allowedIds: [pinP] });
		assert.deepEqual(chatRestricted.settings?.goalLibrarySync, { syncedIds: [docB], userRestricted: true });
		assert.deepEqual(syncChatLibraryAccessWithGoal(chatRestricted), { mode: "selected", allowedIds: [pinP] });

		const resUnrestricted = await post(unrestrictedPinnedId, { mode });
		const chatUnrestricted = chatStore.getChat(resUnrestricted.id)!;
		assert.deepEqual(chatUnrestricted.settings?.libraryAccess, { mode: "selected", allowedIds: [docB, pinP] });
		assert.deepEqual(chatUnrestricted.settings?.goalLibrarySync, { syncedIds: [docB] });
		assert.deepEqual(syncChatLibraryAccessWithGoal(chatUnrestricted), { mode: "selected", allowedIds: [docB, pinP] });

		// Material-based follow-up must fail with 400 when directly posted once sole allowed goal doc A is revoked
		await post(revokedMaterialId, { mode }, 400);
	}
	assert.deepEqual(chatStore.getChat(restrictedPinnedId), restrictedPinnedBefore);
	assert.deepEqual(chatStore.getChat(unrestrictedPinnedId), unrestrictedPinnedBefore);
	assert.deepEqual(chatStore.getChat(revokedMaterialId), revokedMaterialBefore);
});

test("retrying a historical Repeat mistakes problem works without active watchpoints while new sessions still require them", async () => {
	const inputMistakes = { ...native, source: "Repeat mistakes" as const };
	const idFromInput = source(inputMistakes);
	const idFromSettings = source(native);
	chatStore.saveSettings(idFromSettings, { practice: { ...defaultPractice, source: "Repeat mistakes" } });
	const beforeInput = chatStore.getChat(idFromInput);
	const beforeSettings = chatStore.getChat(idFromSettings);

	const res1 = await post(idFromInput, { mode: "retry" });
	const chat1 = chatStore.getChat(res1.id)!;
	assert.equal(chat1.settings?.practice?.source, "Mixed");
	assert.deepEqual(openProblemsOf(chat1.messages)[0]?.input, inputMistakes);
	assert.deepEqual(readPracticeReport(chat1.id).report.items[0]?.answers, []);
	assert.deepEqual(chatStore.getChat(idFromInput), beforeInput);

	const res2 = await post(idFromSettings, { mode: "retry" });
	const chat2 = chatStore.getChat(res2.id)!;
	assert.equal(chat2.settings?.practice?.source, "Mixed");
	assert.deepEqual(openProblemsOf(chat2.messages)[0]?.input, native);
	assert.deepEqual(chatStore.getChat(idFromSettings), beforeSettings);

	assert.throws(
		() => createConfiguredChat("Fresh mistakes", "practice", undefined, { ...defaultPractice, source: "Repeat mistakes" }, undefined),
		SessionOptionsError,
	);
});

test("historical problem without modelSolution allows Practice this skill but disables and rejects Retry", async () => {
	const historical = { statement: "Which is even?", mode: "recall" };
	const id = graded(["parity"], historical);
	const report = readPracticeReport(id).report;
	assert.equal(report.items[0]?.canPractice, true);
	assert.equal(report.items[0]?.canRetry, false);
	assert.deepEqual(report.next, { action: "practice", key: report.items[0]!.key, minutes: 10 });

	const practiceRes = await post(id, { mode: "practice" });
	const practiceChat = chatStore.getChat(practiceRes.id)!;
	assert.deepEqual(practiceChat.learningContext?.competencyIds, ["parity"]);
	assert.match(practiceRes.openingPrompt, /Even and odd/);

	const count = chatStore.listChats().length;
	await post(id, { mode: "retry" }, 409);
	assert.equal(chatStore.listChats().length, count);
});
