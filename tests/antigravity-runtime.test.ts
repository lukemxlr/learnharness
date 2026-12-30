import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { Type } from "typebox";
import type { RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const scratch = mkdtempSync(join(tmpdir(), "lh-u71-agy-runtime-"));
const dataDir = join(scratch, "data");
const authFile = join(scratch, "auth.json");
const initialAuthJson = JSON.stringify({ OPENROUTER_API_KEY: "sk-or-v1-test-untouched-fixture-key" }, null, "\t");
writeFileSync(authFile, initialAuthJson, "utf8");

process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = authFile;

const fixtureScript = join(scratch, "fake-agy.cjs");
writeFileSync(fixtureScript, `
const fs = require("node:fs");
const rl = require("node:readline").createInterface({ input: process.stdin, crlfDelay: Infinity });
const mode = process.env.TEST_AGY_MODE || "ok";
const runtimeVersion = process.env.TEST_AGY_VERSION || "1.5.28";
const logFile = process.env.TEST_AGY_LOG;
const record = (entry) => { if (logFile) fs.appendFileSync(logFile, JSON.stringify(entry) + "\\n"); };
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const replyError = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

let server = null;
let permSeq = 1;
const pendingPerms = new Map();
let activePromptId = null;

record({
  event: "boot",
  argv: process.argv.slice(2),
  autoUpdateDisabled: process.env.AGY_CLI_DISABLE_AUTO_UPDATE === "true",
  openrouterLeaked: process.env.OPENROUTER_API_KEY !== undefined,
});

function requestPermission(toolCall) {
  const id = "perm-" + (permSeq++);
  return new Promise((resolve) => {
    pendingPerms.set(id, resolve);
    send({
      jsonrpc: "2.0",
      id,
      method: "session/request_permission",
      params: {
        sessionId: "u71-session",
        toolCall,
        options: [
          { kind: "allow_once", optionId: "allow" },
          { kind: "reject_once", optionId: "deny" },
        ],
      },
    });
  });
}

async function mcpCall(method, params, extraHeaders = {}, overrideAuth) {
  const auth = overrideAuth !== undefined ? overrideAuth : server.headers.find(h => h.name.toLowerCase() === "authorization")?.value;
  const headers = { "Content-Type": "application/json", ...extraHeaders };
  if (auth !== null && auth !== undefined) headers.Authorization = auth;
  const res = await fetch(server.url, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: "mcp-" + Date.now() + "-" + Math.random(), method, params }),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (!msg.method && msg.id && pendingPerms.has(msg.id)) {
    const resolve = pendingPerms.get(msg.id);
    pendingPerms.delete(msg.id);
    resolve(msg.result);
    return;
  }
  record({ event: "rpc", method: msg.method });
  if (msg.method === "initialize") {
    reply(msg.id, {
      protocolVersion: 1,
      agentInfo: { name: "Antigravity ACP Server", version: runtimeVersion },
      agentCapabilities: { promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } },
    });
    return;
  }
  if (msg.method === "session/new" || msg.method === "session/resume") {
    if (mode === "signin-missing") {
      replyError(msg.id, -32001, "Not signed in: visit https://auth.example.invalid/login?token=SECRET123");
      return;
    }
    server = msg.params?.mcpServers?.[0] || null;
    if (server) {
      record({ event: "mcp-config", url: server.url, headerNames: (server.headers || []).map(h => h.name) });
      if (mode === "verify-mcp-guards") {
        const noAuth = await mcpCall("tools/list", {}, {}, null);
        const foreignOrigin = await mcpCall("tools/list", {}, { Origin: "https://safari-remote.example" });
        record({ event: "mcp-guards", noAuthStatus: noAuth.status, foreignOriginStatus: foreignOrigin.status });
      }
      await mcpCall("tools/list", {});
    }
    reply(msg.id, {
      sessionId: "u71-session",
      configOptions: [{
        id: "model",
        type: "select",
        currentValue: "gemini-4-neon",
        options: [{ value: "gemini-4-neon", name: "Gemini Neon" }],
      }],
    });
    return;
  }
  if (msg.method === "session/set_config_option") {
    reply(msg.id, {
      configOptions: [{
        id: "model",
        type: "select",
        currentValue: msg.params?.value || "gemini-4-neon",
        options: [{ value: "gemini-4-neon", name: "Gemini Neon" }],
      }],
    });
    return;
  }
  if (msg.method === "session/cancel") {
    record({ event: "cancelled" });
    if (activePromptId !== null) {
      const id = activePromptId;
      activePromptId = null;
      reply(id, { stopReason: "cancelled" });
    }
    return;
  }
  if (msg.method === "session/close") {
    reply(msg.id, {});
    return;
  }
  if (msg.method === "session/prompt") {
    const promptText = JSON.stringify(msg.params?.prompt || []);
    if (mode === "stall-until-cancel") {
      activePromptId = msg.id;
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "u71-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Starting..." } } } });
      return;
    }
    if (mode === "disallowed-tool") {
      const p1 = await requestPermission({ name: "shell_exec", title: "Run shell command" });
      const p2 = await requestPermission({ name: "shell_exec", title: "Run mcp_learnharness_ask_user_question" });
      record({ event: "disallowed-perms", p1, p2 });
      reply(msg.id, { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } });
      return;
    }
    if (promptText.includes("POSE_BUILTIN_QUESTION")) {
      const perm = await requestPermission({ name: "mcp_learnharness_ask_user_question", title: "Ask user question" });
      record({ event: "builtin-perm", perm });
      const res = await mcpCall("tools/call", { name: "ask_user_question", arguments: { question: "What is 2 + 2?" } });
      record({ event: "builtin-call", isError: Boolean(res.json?.result?.isError) });
      reply(msg.id, { stopReason: "cancelled", usage: { inputTokens: 14, outputTokens: 5, totalTokens: 19 } });
      return;
    }
    if (promptText.includes("POSE_PLUGIN_QUESTION")) {
      const perm = await requestPermission({ name: "mcp_learnharness_plugin_code", title: "Pose plugin code question" });
      record({ event: "plugin-perm", perm });
      const posed = await mcpCall("tools/call", { name: "plugin_code", arguments: { question: "Return 42.", payload: { hint: "integer" } } });
      const sibling = await mcpCall("tools/call", { name: "ordinary_tool", arguments: {} });
      record({ event: "plugin-calls", posedError: Boolean(posed.json?.result?.isError), siblingStatus: sibling.status, siblingError: Boolean(sibling.json?.error || sibling.json?.result?.isError) });
      reply(msg.id, { stopReason: "cancelled", usage: { inputTokens: 16, outputTokens: 6, totalTokens: 22 } });
      return;
    }
    if (promptText.includes("42")) {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "u71-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Plugin submission accepted: 42 is exact." } } } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "u71-session", update: { sessionUpdate: "usage_update", size: 64000, used: 900 } } });
      reply(msg.id, { stopReason: "end_turn", usage: { inputTokens: 20, outputTokens: 8, totalTokens: 28 } });
      return;
    }
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "u71-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Great answer! 2 + 2 equals 4." } } } });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "u71-session", update: { sessionUpdate: "usage_update", size: 64000, used: 500 } } });
    reply(msg.id, { stopReason: "end_turn", usage: { inputTokens: 18, outputTokens: 7, totalTokens: 25 } });
  }
});
`, "utf8");

after(() => {
	closeAppDb(dataDir);
	rmSync(scratch, { recursive: true, force: true });
});

const { inspectAntigravityInstallation } = await import("../src/agent/antigravity/installation.ts");
const { modelFromAntigravityOffer, probeAntigravityModels, setAntigravityModels, antigravityRuntimeAllowed } = await import("../src/agent/antigravity/catalog.ts");
const { closeLiveAcpSession } = await import("../src/agent/antigravity/acp-agent.ts");
const { ANTIGRAVITY_TOOL_REQUEST_UNANSWERED, ANTIGRAVITY_MINIMUM_VERSION } = await import("../src/core/contracts/antigravity.ts");
const { antigravityInstallationResponse } = await import("../src/server/antigravity.ts");
const { antigravityAvailable, antigravityEnabled, refreshAntigravityCatalog } = await import("../src/server/antigravity-config.ts");
const { initAuthEnv, providerKeyPresent } = await import("../src/server/keys.ts");
const { piModels } = await import("../src/agent/models.ts");
const { createPluginInference } = await import("../src/server/plugin-inference.ts");
const { createProberAgent } = await import("../src/agent/teacher-agent.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAppDb } = await import("../src/store/sqlite/db.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { runPiTurn } = await import("../src/server/pi/ui-stream.ts");
const { persistTurn } = await import("../src/server/turn-service.ts");
const { settleNativeResume } = await import("../src/server/antigravity-pose.ts");
const { preparePluginQuestionType } = await import("../src/core/plugin-questions.ts");
const { preparePluginQuestionAnswer } = await import("../src/server/plugin-questions.ts");
const { danglingQuestionOf, newAnswerResult, newUserMessage, pendingPluginQuestionOf } = await import("../src/core/native-messages.ts");

function makeLocalRunner(envOverrides: Record<string, string> = {}) {
	const spawned: ChildProcessWithoutNullStreams[] = [];
	const logPath = join(scratch, `log-${Date.now()}-${Math.random().toString(16).slice(2)}.jsonl`);
	const runAcp: RunAcpBinary = (args, options) => {
		const child = spawn(process.execPath, [fixtureScript, ...args], {
			cwd: options.cwd,
			env: { ...options.env, ...envOverrides, TEST_AGY_LOG: logPath },
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});
		spawned.push(child);
		return child;
	};
	const readLog = () => {
		try {
			return readFileSync(logPath, "utf8").trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
		} catch {
			return [];
		}
	};
	return { runAcp, spawned, readLog };
}

test("disabled provider rejects discovery, cross-origin Safari requests, and never spawns a CLI", async () => {
	settingsStore.writeSettings({ version: 2 });
	assert.equal(antigravityEnabled(), false);
	assert.equal(antigravityAvailable(), false);
	assert.equal(antigravityRuntimeAllowed(), false);
	assert.equal(providerKeyPresent("antigravity"), false);

	const disabledStatus = await refreshAntigravityCatalog({ force: true });
	assert.equal(disabledStatus.state, "version-unchecked");
	assert.equal(disabledStatus.minimumVersion, ANTIGRAVITY_MINIMUM_VERSION);

	const req = new Request("http://localhost:3000/api/antigravity", {
		headers: { host: "localhost:3000", "x-learnharness-antigravity": "1" },
	});
	const disabledResp = await antigravityInstallationResponse(req, async () => { throw new Error("unexpected probe"); }, () => false);
	assert.equal(disabledResp.status, 403);
	assert.match((await disabledResp.json()).error, /disabled/);

	// Even when enabled, cross-site or missing intent header (e.g. direct foreign browser/Safari fetch) is rejected.
	const crossSiteReq = new Request("http://localhost:3000/api/antigravity", {
		headers: { host: "localhost:3000", "x-learnharness-antigravity": "1", "sec-fetch-site": "cross-site" },
	});
	const noHeaderReq = new Request("http://localhost:3000/api/antigravity", {
		headers: { host: "localhost:3000" },
	});
	assert.equal((await antigravityInstallationResponse(crossSiteReq, async () => { throw new Error("unexpected"); }, () => true)).status, 403);
	assert.equal((await antigravityInstallationResponse(noHeaderReq, async () => { throw new Error("unexpected"); }, () => true)).status, 403);
});

test("installation gate rejects missing CLI, outdated version, prerelease minimum, and malformed version output", async () => {
	assert.equal((await inspectAntigravityInstallation(() => null)).state, "not-found");
	assert.equal((await inspectAntigravityInstallation(() => "fake-agy", async () => "1.5.27\n")).state, "update-required");
	assert.equal((await inspectAntigravityInstallation(() => "fake-agy", async () => "1.5.28-rc.1\n")).state, "update-required");
	assert.equal((await inspectAntigravityInstallation(() => "fake-agy", async () => "invalid output\n")).state, "version-unchecked");
	const ok = await inspectAntigravityInstallation(() => "fake-agy", async () => "1.5.28\n");
	assert.equal(ok.state, "meets-minimum");
	assert.equal(ok.version, "1.5.28");
});

test("local ACP process rejects outdated runtime version and missing sign-in without leaking raw errors", { timeout: 15_000 }, async () => {
	const outdated = makeLocalRunner({ TEST_AGY_VERSION: "1.5.27" });
	await assert.rejects(
		probeAntigravityModels("fake-agy", (_bin, args, opts) => outdated.runAcp(args, opts)!),
		/requires agy v1\.5\.28/,
	);
	assert.equal(outdated.spawned.length, 1);

	const notSignedIn = makeLocalRunner({ TEST_AGY_MODE: "signin-missing" });
	await assert.rejects(
		probeAntigravityModels("fake-agy", (_bin, args, opts) => notSignedIn.runAcp(args, opts)!),
		(error: unknown) => {
			assert.ok(error instanceof Error);
			assert.match(error.message, /ACP error -32001/);
			assert.doesNotMatch(error.message, /SECRET123/, "raw sign-in URL/secret must never leak");
			return true;
		},
	);
	assert.equal(notSignedIn.spawned.length, 1);
	// Discovery uses no session/prompt and never stores models on failure.
	assert.equal(notSignedIn.readLog().some(e => e.event === "rpc" && e.method === "session/prompt"), false);
});

test("C03: native setup sends context even if setup fails before session/prompt", { timeout: 15_000 }, async () => {
	const runner = makeLocalRunner({ TEST_AGY_MODE: "signin-missing" });
	const chatId = "c03-setup-failure";
	const events: string[] = [];
	const model = modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" });
	const agent = createProberAgent({ chatId } as never, {
		chatId, runAcp: runner.runAcp,
		engine: { model, level: "off", streamFn: () => { throw new Error("Unexpected raw stream"); } },
		memoryBrief: "C03 synthetic context",
		messages: [newUserMessage("Start")],
		beforeContextSetup: () => events.push("check"),
		onContextSent: () => events.push("sent"),
		onNativePromptDispatched: () => events.push("prompt"),
	});
	try {
		await agent.continue();
		assert.deepEqual(events, ["check", "sent"]);
	} finally {
		await closeLiveAcpSession(chatId);
	}
});

test("loopback MCP, stripped auth env, no raw inference route, and disallowed tools fail transparently", { timeout: 15_000 }, async () => {
	initAuthEnv();
	assert.equal(providerKeyPresent("openrouter"), true, "existing BYOK provider remains available");

	// Raw Pi / plugin inference must refuse Antigravity.
	assert.equal(piModels().getProvider("antigravity"), undefined);
	const pluginInf = createPluginInference({ signal: new AbortController().signal, dataDirectory: join(scratch, "plugin-inf") });
	await assert.rejects(
		pluginInf.inference.complete({
			model: { provider: "antigravity", id: "gemini-4-neon" },
			purpose: "user",
			context: { messages: [{ role: "user", content: "hello", timestamp: Date.now() }] },
		}),
		/not available as a raw plugin inference stream/,
	);

	// Discover models with real local process & verify env isolation + loopback MCP guards.
	const model = modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" });
	setAntigravityModels([model]);
	const engine = {
		model,
		level: "off" as const,
		streamFn: () => { throw new Error("ACP must not invoke raw Pi stream"); },
	};

	const disallowed = makeLocalRunner({ TEST_AGY_MODE: "disallowed-tool" });
	const chatId = "u71-disallowed-chat";
	const agent = createProberAgent({ chatId } as never, {
		chatId,
		engine,
		runAcp: disallowed.runAcp,
		messages: [newUserMessage("Try an unapproved native tool")],
	});
	try {
		await agent.continue();
		const last = agent.state.messages.at(-1);
		assert.ok(last?.role === "assistant" && last.stopReason === "error");
		assert.equal(last.errorMessage, ANTIGRAVITY_TOOL_REQUEST_UNANSWERED);

		const log = disallowed.readLog();
		const boot = log.find(e => e.event === "boot");
		assert.ok(boot, "local child process started over stdio");
		assert.equal(boot.autoUpdateDisabled, true);
		assert.equal(boot.openrouterLeaked, false, "LearnHarness auth.json keys must not leak to agy CLI");

		const mcpCfg = log.find(e => e.event === "mcp-config");
		assert.ok(mcpCfg && /^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(mcpCfg.url), `MCP must bind to loopback only, got ${mcpCfg?.url}`);

		const perms = log.find(e => e.event === "disallowed-perms");
		assert.ok(perms);
		assert.equal(perms.p1?.outcome?.outcome, "selected", "unregistered tool must select reject option");
		assert.equal(perms.p1?.outcome?.optionId, "deny", "unregistered tool must be denied");
		assert.equal(perms.p2?.outcome?.outcome, "selected", "display-title spoof must select reject option");
		assert.equal(perms.p2?.outcome?.optionId, "deny", "display-title spoof must be denied");
	} finally {
		await closeLiveAcpSession(chatId);
	}
});

test("aborting a running turn sends session/cancel, retires the local process, and rollback disables provider", { timeout: 15_000 }, async () => {
	const model = modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" });
	setAntigravityModels([model]);
	const engine = {
		model,
		level: "off" as const,
		streamFn: () => { throw new Error("ACP must not invoke raw Pi stream"); },
	};

	const stalled = makeLocalRunner({ TEST_AGY_MODE: "stall-until-cancel" });
	const chatId = "u71-abort-chat";
	const agent = createProberAgent({ chatId } as never, {
		chatId,
		engine,
		runAcp: stalled.runAcp,
		messages: [newUserMessage("Long running question")],
	});
	let started!: () => void;
	const ready = new Promise<void>(resolve => { started = resolve; });
	agent.subscribe(event => {
		if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") started();
	});
	try {
		const run = agent.continue();
		await ready;
		agent.abort();
		await run;
		await agent.waitForIdle();
		const last = agent.state.messages.at(-1);
		assert.ok(last?.role === "assistant" && last.stopReason === "aborted");
		assert.ok(stalled.readLog().some(e => e.event === "cancelled"), "session/cancel must reach local process");
	} finally {
		await closeLiveAcpSession(chatId);
	}

	// Verify rollback: disabling Antigravity clears availability without affecting other providers.
	settingsStore.writeSettings({ version: 2, antigravity: { enabled: false } });
	await refreshAntigravityCatalog({ force: true });
	assert.equal(antigravityEnabled(), false);
	assert.equal(antigravityAvailable(), false);
	assert.equal(providerKeyPresent("antigravity"), false);
	assert.equal(providerKeyPresent("openrouter"), true);
});

test("new SQLite session supports built-in question, learner answer, plugin question submission, and preserves auth.json", { timeout: 20_000 }, async () => {
	assert.ok(bootstrapProfileStorage(dataDir).ok);
	const store = createSqliteChatStore(dataDir);
	const chat = store.createChat("U7.1 Antigravity Lesson");
	const model = modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" });
	setAntigravityModels([model]);
	const engine = {
		model,
		level: "off" as const,
		streamFn: () => { throw new Error("ACP must not invoke raw Pi stream"); },
	};

	const runner = makeLocalRunner({ TEST_AGY_MODE: "verify-mcp-guards" });
	const pluginDef = preparePluginQuestionType({
		id: "code",
		label: "Code",
		contractVersion: 1,
		showThinking: true,
		questionSchema: Type.Object({ hint: Type.String() }),
		answerSchema: Type.String(),
		probe: { toolName: "plugin_code", description: "Pose a code question." },
	});
	let ordinaryCalls = 0;

	const runTurn = async (messages: LhMessage[]) => {
		const agent = createProberAgent({ chatId: chat.id } as never, {
			chatId: chat.id,
			engine,
			runAcp: runner.runAcp,
			messages,
			acpResume: {
				resume: store.getChat(chat.id)?.antigravityResume,
				invalidateResume: () => store.saveAntigravityResume(chat.id),
			},
			pluginContributions: () => ({
				instructions: [],
				tools: [{
					name: "ordinary_tool",
					label: "Ordinary Tool",
					description: "Test sibling tool",
					parameters: Type.Object({}),
					execute: async () => { ordinaryCalls++; return { content: [], details: null }; },
				}],
				questionTypes: [{
					pluginId: "u71-fixture-plugin",
					definition: pluginDef,
					variant: "probe",
					signal: new AbortController().signal,
					requireActive() {},
				}],
			}),
		});
		let settled: LhMessage[] = [];
		const handle = runPiTurn({
			agent,
			onFinish: (turnMessages, isAborted) => {
				settled = persistTurn(store, chat.id, messages.length, turnMessages, isAborted, { nativeSettlement: true });
				settleNativeResume(store, chat.id, { modelId: model.id, thinkingLevel: "off" }, isAborted, settled);
			},
		});
		await new Response(handle.subscribe()).text();
		await agent.waitForIdle();
		return settled;
	};

	try {
		// 1. Pose built-in question over loopback MCP and verify MCP auth/origin guards.
		const startMsg = newUserMessage("POSE_BUILTIN_QUESTION");
		store.saveMessages(chat.id, [startMsg], { nativeSettlement: true });
		await runTurn([startMsg]);

		const afterPose = store.getChat(chat.id)!;
		const pending = danglingQuestionOf(afterPose.messages);
		assert.ok(pending && pending.tool === "ask_user_question", "built-in question posed via MCP");
		assert.ok(afterPose.antigravityResume, "private resume reference persisted in SQLite kv_state");
		assert.equal("antigravityResume" in store.listChats()[0]!, false, "resume reference never leaks to ChatSummary");

		const guards = runner.readLog().find(e => e.event === "mcp-guards");
		assert.equal(guards?.noAuthStatus, 401, "MCP must reject unauthenticated requests");
		assert.equal(guards?.foreignOriginStatus, 403, "MCP must reject foreign browser/Safari origins");

		// 2. Submit learner answer to built-in question and receive tutor reply.
		const answerMsg = newAnswerResult(pending.toolCallId, pending.tool, {
			kind: "ask",
			questionText: "What is 2 + 2?",
			dontKnow: false,
			answers: [{ text: "4" }],
			answeredAt: new Date().toISOString(),
		});
		const withAnswer = [...afterPose.messages, answerMsg];
		store.saveMessages(chat.id, withAnswer, { nativeSettlement: true });
		await runTurn(withAnswer);

		const afterReply = store.getChat(chat.id)!;
		const replyMsg = afterReply.messages.at(-1);
		assert.ok(replyMsg?.role === "assistant" && replyMsg.stopReason === "stop");
		assert.match(JSON.stringify(replyMsg.content), /2 \+ 2 equals 4/);

		// 3. Pose plugin question, verify sibling call revoked immediately, then submit plugin answer.
		const posePluginMsg = newUserMessage("POSE_PLUGIN_QUESTION");
		const withPluginPrompt = [...afterReply.messages, posePluginMsg];
		store.saveMessages(chat.id, withPluginPrompt, { nativeSettlement: true });
		await runTurn(withPluginPrompt);

		const afterPluginPose = store.getChat(chat.id)!;
		const pendingPlugin = pendingPluginQuestionOf(afterPluginPose.messages);
		assert.ok(pendingPlugin && pendingPlugin.pluginId === "u71-fixture-plugin", "plugin question snapshot saved");
		assert.equal(ordinaryCalls, 0, "sibling MCP call after successful pose must be revoked");

		const pluginAnswer = preparePluginQuestionAnswer(
			afterPluginPose,
			{ type: "plugin-question-answer", questionId: pendingPlugin.questionId, occurrence: pendingPlugin.occurrence, answer: "42" },
			() => ({ status: "available", definition: pluginDef, signal: new AbortController().signal, requireActive() {} }),
		);
		const withPluginAnswer = [...afterPluginPose.messages, ...pluginAnswer];
		store.saveMessages(chat.id, withPluginAnswer, { nativeSettlement: true });
		await runTurn(withPluginAnswer);

		const afterPluginReply = store.getChat(chat.id)!;
		const finalReply = afterPluginReply.messages.at(-1);
		assert.ok(finalReply?.role === "assistant" && finalReply.stopReason === "stop");
		assert.match(JSON.stringify(finalReply.content), /Plugin submission accepted: 42/);

		// Existing auth.json must remain byte-identical.
		assert.equal(readFileSync(authFile, "utf8"), initialAuthJson);
	} finally {
		await closeLiveAcpSession(chat.id);
	}
});
