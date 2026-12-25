import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";
import { ANTIGRAVITY_MAX_PROMPT_BYTES } from "../src/agent/antigravity/prompt-budget.ts";
import { createAcpScratchDirectory } from "../src/agent/antigravity/scratch-directory.ts";
import { ANTIGRAVITY_MINIMUM_VERSION, ANTIGRAVITY_PROVIDER } from "../src/core/contracts/antigravity.ts";
import { buildSubagentSteer } from "../src/core/contracts.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const scratch = mkdtempSync(join(tmpdir(), "lh-agy-win-continuation-"));
const dataDir = join(scratch, "data");
const fakeBinDir = join(scratch, "bin");
mkdirSync(fakeBinDir, { recursive: true });
const fakeBinaryPath = join(fakeBinDir, process.platform === "win32" ? "agy.exe" : "agy");
writeFileSync(fakeBinaryPath, "placeholder-not-executed", { mode: 0o700 });

const oldPath = process.env.PATH;
process.env.PATH = `${fakeBinDir}${delimiter}${oldPath ?? ""}`;
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = join(scratch, "auth.json");
writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAppDb, getAppDb } = await import("../src/store/sqlite/db.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const boot = bootstrapProfileStorage(dataDir);
assert.equal(boot.ok, true, boot.ok ? "" : boot.error);
const chatStore = createSqliteChatStore(dataDir);

const {
	closeLiveAcpSession,
	commitLiveAcpSession,
	createAcpFrontendAgent,
} = await import("../src/agent/antigravity/acp-agent.ts");
const { modelFromAntigravityOffer, setAntigravityModels } = await import("../src/agent/antigravity/catalog.ts");
const { piModels } = await import("../src/agent/models.ts");
const { newCompactionMarker } = await import("../src/core/compaction.ts");
const { asAgentMessages, newUserMessage } = await import("../src/core/native-messages.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { automaticFollowUpAllowed, discardChatDeliveries } = await import("../src/server/jobs.ts");
const { stores } = await import("../src/server/stores.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const {
	clearTurnFailure,
	rememberTurnFailure,
	requireForegroundTurn,
	runningTurn,
	turnFailure,
	turnRequiresForeground,
} = await import("../src/server/turn-runs.ts");

const modelA = modelFromAntigravityOffer({ id: "fixture-model-a", name: "Fixture Model A" });
const modelB = modelFromAntigravityOffer({ id: "fixture-model-b", name: "Fixture Model B" });
const fallbackFaux = createFauxCore({});
const fallbackModel = fallbackFaux.getModel();

// Seed the server-side Antigravity catalog cache against fakeBinaryPath so
// handleChatInput admits Antigravity turns locally without spawning any real CLI.
const CATALOG_STATE_KEY = Symbol.for("lh.antigravity.catalog-state");
function enableFakeAntigravityCatalog() {
	stores.settingsStore.writeSettings({
		version: 2,
		antigravity: { enabled: true },
		models: { strong: { model: { provider: ANTIGRAVITY_PROVIDER, id: modelA.id } } },
	});
	setAntigravityModels([modelA, modelB]);
	(globalThis as Record<symbol, unknown>)[CATALOG_STATE_KEY] = {
		binary: fakeBinaryPath,
		checkedAt: Date.now(),
		status: {
			state: "meets-minimum",
			version: ANTIGRAVITY_MINIMUM_VERSION,
			minimumVersion: ANTIGRAVITY_MINIMUM_VERSION,
			modelCount: 2,
		},
	};
}

function disableFakeAntigravityCatalog() {
	stores.settingsStore.writeSettings({
		version: 2,
		antigravity: { enabled: false },
		models: { strong: { model: { provider: fallbackModel.provider, id: fallbackModel.id } } },
	});
	delete (globalThis as Record<symbol, unknown>)[CATALOG_STATE_KEY];
	setAntigravityModels([]);
}

const noPiStream = () => {
	throw new Error("Native Antigravity run must not dispatch via Pi stream");
};

type TraceEntry = { method: string; sessionId?: string; cwd?: string; prompt?: unknown; optionId?: string; value?: string };

interface FixtureBehavior {
	modelId?: string;
	reply?: string;
	driftModelTo?: string;
	crashOnPrompt?: boolean;
	expireResumeOnce?: boolean;
	requestUnapprovedTool?: boolean;
	stallUntilCancel?: boolean;
}

function createLocalAcpFixture(behavior: FixtureBehavior = {}) {
	const modelId = behavior.modelId ?? modelA.id;
	const sessionId = `win-fixture-${randomUUID()}`;
	const traceFile = join(scratch, `${sessionId}.ndjson`);
	const expireFlag = join(scratch, `${sessionId}.expired-once`);
	writeFileSync(traceFile, "");
	const workdirs: string[] = [];

	const run: RunAcpBinary = (_args, options) => {
		workdirs.push(options.cwd);
		return spawn(process.execPath, ["-e", `
const fs = require('node:fs');
const rl = require('node:readline').createInterface({ input: process.stdin });
const cfg = ${JSON.stringify({
	modelId,
	sessionId,
	traceFile,
	expireFlag,
	reply: behavior.reply ?? "Fixture native reply",
	driftModelTo: behavior.driftModelTo ?? null,
	crashOnPrompt: Boolean(behavior.crashOnPrompt),
	expireResumeOnce: Boolean(behavior.expireResumeOnce),
	requestUnapprovedTool: Boolean(behavior.requestUnapprovedTool),
	stallUntilCancel: Boolean(behavior.stallUntilCancel),
})};
let activeSessionId = cfg.sessionId;
let activePromptId = null;
let server = null;
let waitingPermissionResolve = null;
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, message) => send({ jsonrpc: '2.0', id, error: { code: -32000, message } });

async function mcp(method, params) {
  const url = new URL(server.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('loopback only');
  const res = await fetch(url, {
    redirect: 'error', method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: server.headers[0].value },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return (await res.json()).result;
}

rl.on('line', async line => {
  const msg = JSON.parse(line);
  if (msg.id && !msg.method && waitingPermissionResolve) {
    const resolve = waitingPermissionResolve;
    waitingPermissionResolve = null;
    resolve(msg.result);
    return;
  }
  const { id, method, params } = msg;
  fs.appendFileSync(cfg.traceFile, JSON.stringify({
    method, sessionId: params?.sessionId, cwd: params?.cwd, prompt: params?.prompt,
    optionId: params?.optionId, value: params?.value,
  }) + '\\n');
  if (method === 'initialize') {
    reply(id, {
      protocolVersion: 1,
      agentInfo: { name: 'Antigravity ACP Server', version: '1.5.28' },
      agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } },
    });
  } else if (method === 'session/new' || method === 'session/resume') {
    if (method === 'session/resume') {
      if (cfg.expireResumeOnce && !fs.existsSync(cfg.expireFlag)) {
        fs.writeFileSync(cfg.expireFlag, '1');
        return fail(id, 'Session expired');
      }
      activeSessionId = params.sessionId;
    }
    server = params.mcpServers?.[0] ?? null;
    if (server) await mcp('tools/list', {});
    const offeredModel = cfg.driftModelTo ? 'other-initial-model' : cfg.modelId;
    const optionsList = [{ value: cfg.modelId, name: cfg.modelId }];
    if (cfg.driftModelTo) {
      optionsList.push({ value: 'other-initial-model', name: 'other-initial-model' });
      optionsList.push({ value: cfg.driftModelTo, name: cfg.driftModelTo });
    }
    reply(id, {
      sessionId: activeSessionId,
      configOptions: [{ id: 'model', type: 'select', currentValue: offeredModel, options: optionsList }],
    });
  } else if (method === 'session/set_config_option') {
    const value = cfg.driftModelTo ?? params.value;
    reply(id, {
      configOptions: [{ id: 'model', type: 'select', currentValue: value, options: [{ value, name: value }] }],
    });
  } else if (method === 'session/prompt') {
    activePromptId = id;
    if (cfg.crashOnPrompt) {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activeSessionId, update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Partial before crash' },
      } } });
      setTimeout(() => process.exit(1), 20);
      return;
    }
    if (cfg.requestUnapprovedTool) {
      const permissionPromise = new Promise(resolve => { waitingPermissionResolve = resolve; });
      send({
        jsonrpc: '2.0', id: 9001, method: 'session/request_permission',
        params: {
          sessionId: activeSessionId,
          toolCall: { toolCallId: 'native-cmd-1', title: 'Run secret-local-tool', rawInput: { path: 'C:\\\\secret-private-file.docx' } },
          options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }, { optionId: 'deny', kind: 'reject_once', name: 'Deny' }],
        },
      });
      await permissionPromise;
      return reply(id, { stopReason: 'end_turn' });
    }
    if (cfg.stallUntilCancel) {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activeSessionId, update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Streaming partial before abort' },
      } } });
      return;
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activeSessionId, update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: cfg.reply },
    } } });
    reply(id, { stopReason: 'end_turn', usage: { inputTokens: 12, outputTokens: 6 } });
  } else if (method === 'session/cancel') {
    if (activePromptId !== null) {
      const promptId = activePromptId;
      activePromptId = null;
      reply(promptId, { stopReason: 'cancelled' });
    }
  } else if (method === 'session/close') {
    reply(id, {});
  }
});`], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });
	};

	const requests = (): TraceEntry[] =>
		readFileSync(traceFile, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));

	return { run, requests, workdirs, sessionId };
}

function stripSystem(messages: readonly AgentMessage[], prefix: string): LhMessage[] {
	return messages
		.filter(m => m.role !== "system")
		.map((m, idx) => ({ ...(m as LhMessage), id: (m as LhMessage).id ?? `${prefix}_${idx}` }));
}

after(() => {
	process.env.PATH = oldPath;
	delete (globalThis as Record<symbol, unknown>)[CATALOG_STATE_KEY];
	setAntigravityModels([]);
	closeAppDb(dataDir);
	rmSync(scratch, { recursive: true, force: true });
});

test("SQLite resume store keeps references local-only, invalidates on edit/compaction/delete, ignores malformed metadata, and rolls back cleanly", async () => {
	const chat = chatStore.createChat("SQLite resume contract");
	const u1 = newUserMessage("First learner question");
	const a1: Extract<LhMessage, { role: "assistant" }> = { ...fauxAssistantMessage("First tutor answer"), id: "a1" };
	chatStore.saveMessages(chat.id, [u1, a1]);
	const ref = {
		sessionId: "private-native-session-1",
		fingerprint: "a".repeat(64),
		messageCount: 2,
	};
	chatStore.saveAntigravityResume(chat.id, ref);
	assert.deepEqual(chatStore.getChat(chat.id)?.antigravityResume, ref);

	// Changing settings preserves the resume reference; transcript stays intact
	chatStore.saveSettings(chat.id, { libraryAccess: { mode: "off", allowedIds: [] } });
	assert.deepEqual(chatStore.getChat(chat.id)?.antigravityResume, ref);

	// Editing a saved message invalidates the resume reference without losing history
	const edited = [u1, { ...a1, content: [{ type: "text" as const, text: "Edited answer" }] }];
	chatStore.saveMessages(chat.id, edited);
	assert.equal(chatStore.getChat(chat.id)?.antigravityResume, undefined);
	assert.equal(chatStore.getChat(chat.id)?.messages.length, 2);

	// Compaction invalidates an existing resume reference
	chatStore.saveAntigravityResume(chat.id, ref);
	assert.deepEqual(chatStore.getChat(chat.id)?.antigravityResume, ref);
	chatStore.saveMessages(chat.id, [...edited, newCompactionMarker("Summary", { firstKeptMessageId: u1.id, tokensBefore: 10, at: new Date().toISOString() })]);
	assert.equal(chatStore.getChat(chat.id)?.antigravityResume, undefined);

	// Malformed kv_state payload is ignored gracefully without hiding saved messages
	const db = getAppDb(dataDir);
	db.prepare("INSERT OR REPLACE INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)").run(
		`antigravity_resume:${chat.id}`,
		new Date().toISOString(),
		"{not-valid-json",
	);
	const recovered = chatStore.getChat(chat.id);
	assert.ok(recovered);
	assert.equal(recovered.antigravityResume, undefined);
	assert.equal(recovered.messages.length, 3);

	// Rollback: clearing resume reference + disabling Antigravity preserves full readable transcript
	chatStore.saveAntigravityResume(chat.id, { ...ref, messageCount: 3 });
	assert.ok(chatStore.getChat(chat.id)?.antigravityResume);
	chatStore.saveAntigravityResume(chat.id);
	disableFakeAntigravityCatalog();
	const afterRollback = chatStore.getChat(chat.id);
	assert.equal(afterRollback?.antigravityResume, undefined);
	assert.equal(afterRollback?.messages.length, 3);
	assert.equal((afterRollback?.messages[0] as { content?: unknown })?.content, "First learner question");
});

test("Windows working folder reuse across turns, occupied/junction refusal, and foreign session protection (#1466, #1489, #1496)", { timeout: 15_000 }, async () => {
	const chatA = chatStore.createChat("Session A");
	const chatB = chatStore.createChat("Session B foreign");
	const sentinelName = "foreign-sentinel.txt";
	try {
		// 1. Session A creates deterministic resumable cwd and reuses it across turns
		const fxA1 = createLocalAcpFixture({ reply: "Turn 1 reply" });
		const u1 = newUserMessage("Turn 1");
		const a1 = createAcpFrontendAgent(new Agent({
			initialState: { model: modelA, systemPrompt: "Tutor", messages: asAgentMessages([u1]), thinkingLevel: "off" },
			streamFn: noPiStream,
		}), { chatId: chatA.id, runAcp: fxA1.run, invalidateResume: () => chatStore.saveAntigravityResume(chatA.id) });
		await a1.continue();
		const m1 = stripSystem(a1.state.messages, "a1");
		chatStore.saveMessages(chatA.id, m1);
		const refA = commitLiveAcpSession(chatA.id, m1);
		assert.ok(refA);
		chatStore.saveAntigravityResume(chatA.id, refA);
		const cwdA = fxA1.workdirs[0]!;
		assert.equal(existsSync(cwdA), true, "resumable cwd is kept after turn 1");

		// Foreign session B establishes its own cwd + sentinel file
		const fxB = createLocalAcpFixture({ reply: "Foreign reply" });
		const b1 = createAcpFrontendAgent(new Agent({
			initialState: { model: modelA, systemPrompt: "Tutor", messages: asAgentMessages([newUserMessage("Foreign turn")]), thinkingLevel: "off" },
			streamFn: noPiStream,
		}), { chatId: chatB.id, runAcp: fxB.run, invalidateResume: () => chatStore.saveAntigravityResume(chatB.id) });
		await b1.continue();
		const refB = commitLiveAcpSession(chatB.id, stripSystem(b1.state.messages, "b1"));
		assert.ok(refB);
		const cwdB = fxB.workdirs[0]!;
		assert.notEqual(cwdA, cwdB);
		writeFileSync(join(cwdB, sentinelName), "must-never-be-deleted");

		// 2. Resuming Session A reuses the existing non-deleted folder (no EEXIST failure on Windows)
		const fxA2 = createLocalAcpFixture({ reply: "Turn 2 reply" });
		const m2In = [...m1, newUserMessage("Turn 2")];
		chatStore.saveMessages(chatA.id, m2In);
		const a2 = createAcpFrontendAgent(new Agent({
			initialState: { model: modelA, systemPrompt: "Tutor", messages: asAgentMessages(m2In), thinkingLevel: "off" },
			streamFn: noPiStream,
		}), {
			chatId: chatA.id,
			runAcp: fxA2.run,
			resume: refA,
			invalidateResume: () => chatStore.saveAntigravityResume(chatA.id),
			historyHandoff: { inputStart: m1.length, tutoringReplay: true },
		});
		await a2.continue();
		assert.equal(fxA2.workdirs[0], cwdA, "turn 2 reuses exact resumable cwd");
		assert.equal(fxA2.requests().some(r => r.method === "session/resume"), true);

		// 3. Disposable one-shot cleanup removes its own temp dir and NEVER touches foreign session B's cwd
		const oneShotDir = join(scratch, `one-shot-${randomUUID()}`);
		const cleanupOneShot = await createAcpScratchDirectory(oneShotDir, false);
		assert.equal(typeof cleanupOneShot, "function");
		assert.equal(existsSync(oneShotDir), true);
		await cleanupOneShot!();
		assert.equal(existsSync(oneShotDir), false, "disposable one-shot scratch directory cleaned up");
		assert.equal(readFileSync(join(cwdB, sentinelName), "utf8"), "must-never-be-deleted");

		// 4. Occupied working folder (regular file at cwd) refuses without invalidating reference or deleting occupant
		const occupiedPath = join(scratch, `occupied-file-${randomUUID()}`);
		writeFileSync(occupiedPath, "do-not-touch");
		await assert.rejects(createAcpScratchDirectory(occupiedPath, true), /could not use its working folder/);
		assert.equal(readFileSync(occupiedPath, "utf8"), "do-not-touch");

		// 5. Junction / symlink at cwd is rejected as non-private working directory on Windows without deleting target
		const realTarget = join(scratch, `junction-target-${randomUUID()}`);
		mkdirSync(realTarget);
		writeFileSync(join(realTarget, "keep.txt"), "safe");
		const junctionPath = join(scratch, `junction-link-${randomUUID()}`);
		symlinkSync(realTarget, junctionPath, process.platform === "win32" ? "junction" : "dir");
		await assert.rejects(createAcpScratchDirectory(junctionPath, true), /could not use its working folder/);
		assert.equal(readFileSync(join(realTarget, "keep.txt"), "utf8"), "safe");

		// Foreign session B's folder is still untouched even after closing Session A
		await closeLiveAcpSession(chatA.id);
		assert.equal(readFileSync(join(cwdB, sentinelName), "utf8"), "must-never-be-deleted");
	} finally {
		await closeLiveAcpSession(chatA.id);
		await closeLiveAcpSession(chatB.id);
	}
});

test("process crash mid-turn, simulated restart, expired-resume rebuild, model drift (#1389), disallowed tool (#1494), and abort preserve SQLite transcript", { timeout: 25_000 }, async () => {
	const chat = chatStore.createChat("Windows failure & recovery");
	try {
		// Establish clean baseline turn 1
		const fx1 = createLocalAcpFixture({ reply: "Stable completed reply 1" });
		const u1 = newUserMessage("Baseline question");
		const a1 = createAcpFrontendAgent(new Agent({
			initialState: { model: modelA, systemPrompt: "Tutor", messages: asAgentMessages([u1]), thinkingLevel: "off" },
			streamFn: noPiStream,
		}), { chatId: chat.id, runAcp: fx1.run, invalidateResume: () => chatStore.saveAntigravityResume(chat.id) });
		await a1.continue();
		const baseMessages = stripSystem(a1.state.messages, "base");
		chatStore.saveMessages(chat.id, baseMessages);
		const ref1 = commitLiveAcpSession(chat.id, baseMessages);
		assert.ok(ref1);
		chatStore.saveAntigravityResume(chat.id, ref1);

		// Case A: Child process crashes mid-turn during continuation
		const crashFx = createLocalAcpFixture({ crashOnPrompt: true });
		const crashInput = [...baseMessages, newUserMessage("Trigger crash")];
		const crashAgent = createAcpFrontendAgent(new Agent({
			initialState: { model: modelA, systemPrompt: "Tutor", messages: asAgentMessages(crashInput), thinkingLevel: "off" },
			streamFn: noPiStream,
		}), { chatId: chat.id, runAcp: crashFx.run, resume: ref1, invalidateResume: () => chatStore.saveAntigravityResume(chat.id) });
		await crashAgent.continue();
		const crashLast = crashAgent.state.messages.at(-1);
		assert.ok(crashLast?.role === "assistant" && crashLast.stopReason === "error");
		assert.equal(commitLiveAcpSession(chat.id, stripSystem(crashAgent.state.messages, "crash")), undefined);
		// Prior saved transcript + last completed reply remain intact in SQLite
		assert.deepEqual(chatStore.getChat(chat.id)?.messages, baseMessages);

		// Case B: Model drift after session/set_config_option (#1389) fails before any prompt dispatch
		const driftFx = createLocalAcpFixture({ modelId: modelA.id, driftModelTo: "drifted-other-model" });
		const driftAgent = createAcpFrontendAgent(new Agent({
			initialState: { model: modelA, systemPrompt: "Tutor", messages: asAgentMessages([...baseMessages, newUserMessage("Check drift")]), thinkingLevel: "off" },
			streamFn: noPiStream,
		}), { chatId: chat.id, runAcp: driftFx.run, historyHandoff: { inputStart: baseMessages.length }, invalidateResume: () => chatStore.saveAntigravityResume(chat.id) });
		await driftAgent.continue();
		const driftLast = driftAgent.state.messages.at(-1);
		assert.ok(driftLast?.role === "assistant" && driftLast.stopReason === "error");
		assert.equal(driftFx.requests().filter(r => r.method === "session/prompt").length, 0, "drifted model must never receive a prompt");
		assert.deepEqual(chatStore.getChat(chat.id)?.messages, baseMessages);

		// Case C: Unapproved native tool request (#1494) explains stop neutrally without leaking private path
		const toolFx = createLocalAcpFixture({ requestUnapprovedTool: true });
		const toolAgent = createAcpFrontendAgent(new Agent({
			initialState: { model: modelA, systemPrompt: "Tutor", messages: asAgentMessages([...baseMessages, newUserMessage("Read my file")]), thinkingLevel: "off" },
			streamFn: noPiStream,
		}), { chatId: chat.id, runAcp: toolFx.run, resume: ref1, requireVisibleReply: true, historyHandoff: { inputStart: baseMessages.length }, invalidateResume: () => chatStore.saveAntigravityResume(chat.id) });
		await toolAgent.continue();
		const toolLast = toolAgent.state.messages.at(-1);
		assert.ok(toolLast?.role === "assistant" && toolLast.stopReason === "error");
		assert.match(toolLast.errorMessage ?? "", /stopped without replying after requesting a tool LearnHarness couldn.t approve/);
		assert.doesNotMatch(toolLast.errorMessage ?? "", /secret-private-file|secret-local-tool/);
		assert.equal(commitLiveAcpSession(chat.id, stripSystem(toolAgent.state.messages, "tool")), undefined);
		assert.deepEqual(chatStore.getChat(chat.id)?.messages, baseMessages);

		// Case D: Abort mid-turn cancels cleanly and leaves saved transcript + last reply readable
		const abortFx = createLocalAcpFixture({ stallUntilCancel: true });
		const abortAgent = createAcpFrontendAgent(new Agent({
			initialState: { model: modelA, systemPrompt: "Tutor", messages: asAgentMessages([...baseMessages, newUserMessage("Long streaming turn")]), thinkingLevel: "off" },
			streamFn: noPiStream,
		}), { chatId: chat.id, runAcp: abortFx.run, resume: ref1, historyHandoff: { inputStart: baseMessages.length }, invalidateResume: () => chatStore.saveAntigravityResume(chat.id) });
		let sawChunk!: () => void;
		const chunkReady = new Promise<void>(resolve => { sawChunk = resolve; });
		abortAgent.subscribe(ev => {
			if (ev.type === "message_update" && ev.assistantMessageEvent.type === "text_delta") sawChunk();
		});
		const abortRun = abortAgent.continue();
		await chunkReady;
		abortAgent.abort();
		await abortRun;
		const abortLast = abortAgent.state.messages.at(-1);
		assert.ok(abortLast?.role === "assistant" && abortLast.stopReason === "aborted");
		assert.equal(abortFx.requests().some(r => r.method === "session/cancel"), true);
		assert.deepEqual(chatStore.getChat(chat.id)?.messages, baseMessages);

		// Case E: Simulated restart + expired durable resume -> automatic bounded rebuild without losing or duplicating latest input
		await closeLiveAcpSession(chat.id);
		const freshStore = createSqliteChatStore(dataDir);
		const reloaded = freshStore.getChat(chat.id)!;
		assert.deepEqual(reloaded.messages, baseMessages);
		const rebuildFx = createLocalAcpFixture({ expireResumeOnce: true, reply: "Recovered after restart" });
		const latestText = "Unique latest learner input after restart";
		const restartIn = [...reloaded.messages, newUserMessage(latestText)];
		freshStore.saveMessages(chat.id, restartIn);
		const restartAgent = createAcpFrontendAgent(new Agent({
			initialState: { model: modelA, systemPrompt: "Tutor", messages: asAgentMessages(restartIn), thinkingLevel: "off" },
			streamFn: noPiStream,
		}), {
			chatId: chat.id,
			runAcp: rebuildFx.run,
			resume: ref1,
			invalidateResume: () => freshStore.saveAntigravityResume(chat.id),
			historyHandoff: { inputStart: reloaded.messages.length, tutoringReplay: true },
		});
		await restartAgent.continue();
		const methods = rebuildFx.requests().map(r => r.method);
		assert.deepEqual(methods, [
			"initialize", "session/resume",
			"initialize", "session/new", "session/prompt", "session/close",
		]);
		const promptText = JSON.stringify(rebuildFx.requests().find(r => r.method === "session/prompt")?.prompt);
		assert.match(promptText, /Stable completed reply 1/);
		assert.equal(promptText.split(latestText).length - 1, 1, "latest input sent exactly once after restart rebuild");
		const finalMessages = stripSystem(restartAgent.state.messages, "restart");
		freshStore.saveMessages(chat.id, finalMessages);
		const ref2 = commitLiveAcpSession(chat.id, finalMessages);
		assert.ok(ref2);
		freshStore.saveAntigravityResume(chat.id, ref2);
		assert.equal(freshStore.getChat(chat.id)?.messages.length, baseMessages.length + 2);
	} finally {
		await closeLiveAcpSession(chat.id);
	}
});

test("#1522 turn-liveness & jobs guard: beginTurn preserves foreground requirement and automaticFollowUpAllowed parks idle wakes", () => {
	const chat = stores.chatStore.createChat("Foreground wake gate");
	enableFakeAntigravityCatalog();
	try {
		clearTurnFailure(chat.id);
		rememberTurnFailure(chat.id, "Previous notice");
		requireForegroundTurn(chat.id);
		assert.equal(turnRequiresForeground(chat.id), true);
		assert.equal(automaticFollowUpAllowed(chat.id), false, "idle automatic follow-up must stay parked while foreground turn is required");

		// Beginning a turn clears the transient error notice, but MUST NOT clear foregroundRequired
		assert.equal(beginTurn(chat.id), true);
		assert.equal(turnFailure(chat.id), undefined, "old transient error notice cleared on beginTurn");
		assert.equal(turnRequiresForeground(chat.id), true, "foreground requirement must survive beginTurn until explicit handoff");
	} finally {
		endTurn(chat.id);
		clearTurnFailure(chat.id);
		disableFakeAntigravityCatalog();
	}
});

test("#1522 long-session Windows 192 KB replay refusal via handleChatInput preserves latest input, blocks steers/continue with 403, and clears after explicit provider switch", { timeout: 20_000 }, async () => {
	enableFakeAntigravityCatalog();
	const chat = stores.chatStore.createChat("Oversized replay refusal");
	const toolId = "huge-question-call";
	const question = "Explain the full derivation in detail";
	const prior: LhMessage[] = [
		newUserMessage("Start long lesson"),
		{
			...fauxAssistantMessage([fauxToolCall("ask_user_question", { question }, { id: toolId })], { stopReason: "toolUse" }),
			id: "pose-1",
			provider: "faux",
			model: "faux-1",
		} as LhMessage,
	];
	stores.chatStore.saveMessages(chat.id, prior);

	const oversizedAnswer = "Antwort ".repeat(Math.ceil((ANTIGRAVITY_MAX_PROMPT_BYTES + 4096) / 8));
	try {
		// 1. Learner submits an oversized answer on Antigravity (exceeds 192 KiB replay prompt budget)
		// Run the real production teacher/prober + createAcpFrontendAgent path without buildAgent;
		// replay refusal must happen BEFORE spawning the CLI (fakeBinaryPath is never executed).
		const res = await handleChatInput(
			chat.id,
			{
				type: "answer",
				toolCallId: toolId,
				answer: {
					kind: "ask",
					questionText: question,
					dontKnow: false,
					answers: [],
					text: oversizedAnswer,
					answeredAt: new Date().toISOString(),
				},
			},
		);
		assert.equal(res.status, 200, await res.text());
		const live = runningTurn(chat.id);
		assert.ok(live, "turn handle registered");
		const sse = await new Response(live.subscribe()).text();
		assert.match(sse, /pending input is too large/i);

		// 2. Saved transcript preserves the learner's oversized answer intact in SQLite
		const afterRefusal = stores.chatStore.getChat(chat.id)!;
		const savedAnswer = afterRefusal.messages.find(m => m.role === "toolResult" && m.toolCallId === toolId);
		assert.ok(savedAnswer, "latest learner answer remains durably persisted in SQLite");
		assert.ok(JSON.stringify(savedAnswer.content).includes(oversizedAnswer.slice(0, 200)));
		assert.equal(turnRequiresForeground(chat.id), true, "replay refusal sets foregroundRequired");
		assert.equal(automaticFollowUpAllowed(chat.id), false, "idle wakes stay parked");

		// 3. Automatic steer wake and browser continue are BOTH gated with 403
		const steer = buildSubagentSteer(
			{ id: "job-1", kind: "research", toolCallId: "tc-job-1" },
			{ brief: "Background wake note", sources: [] },
		);
		const steerRes = await handleChatInput(chat.id, { type: "steers", steers: [steer] });
		assert.equal(steerRes.status, 403, `expected 403 for steers, got ${steerRes.status}`);
		assert.match(await steerRes.text(), /Automatic follow-up remains deferred/);

		const continueRes = await handleChatInput(chat.id, { type: "continue" });
		assert.equal(continueRes.status, 403, `expected 403 for continue, got ${continueRes.status}`);
		assert.match(await continueRes.text(), /pending input is too large|Switch this lesson/i);

		// 4. Learner switches provider to a non-AGY provider and sends explicit turn -> succeeds & clears foregroundRequired
		const switchFaux = createFauxCore({});
		switchFaux.appendResponses([fauxAssistantMessage("Continued on fallback provider")]);
		const fallbackBuiltin = piModels().getModels("openai")[0]!;
		const prevOpenAiKey = process.env.OPENAI_API_KEY;
		process.env.OPENAI_API_KEY = "fixture-not-used-over-network";
		try {
			stores.settingsStore.writeSettings({
				version: 2,
				antigravity: { enabled: false },
				models: { strong: { model: { provider: fallbackBuiltin.provider, id: fallbackBuiltin.id } } },
			});
			const recoveryRes = await handleChatInput(
				chat.id,
				{ type: "text", text: "Continue with fallback provider" },
				(opts) => new Agent({
					initialState: {
						model: switchFaux.getModel(),
						systemPrompt: "Tutor",
						messages: opts.messages,
						thinkingLevel: "off",
					},
					streamFn: switchFaux.streamSimple,
				}),
			);
			assert.equal(recoveryRes.status, 200, await recoveryRes.text());
			const recoveryHandle = runningTurn(chat.id);
			assert.ok(recoveryHandle);
			await new Response(recoveryHandle.subscribe()).text();
			assert.equal(turnRequiresForeground(chat.id), false, "explicit learner turn clears foreground requirement");
			const finalRecord = stores.chatStore.getChat(chat.id)!;
			assert.ok(finalRecord.messages.some(m => m.role === "toolResult" && m.toolCallId === toolId));
			assert.ok(finalRecord.messages.some(m => m.role === "assistant" && m.stopReason === "stop" && JSON.stringify(m.content).includes("Continued on fallback provider")));
		} finally {
			if (prevOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
			else process.env.OPENAI_API_KEY = prevOpenAiKey;
		}
	} finally {
		discardChatDeliveries(chat.id);
		await closeLiveAcpSession(chat.id);
		clearTurnFailure(chat.id);
		disableFakeAntigravityCatalog();
	}
});
