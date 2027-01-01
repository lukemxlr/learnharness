import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";
import type { PiEngine } from "../src/agent/models.ts";
import type { SideChatThread } from "../src/core/contracts/chat.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PluginAgentSnapshot } from "../src/core/plugin-agents.ts";
import type { SideStreamEvent } from "../src/server/side-chat.ts";

const scratch = mkdtempSync(join(tmpdir(), "lh-agy-conversation-continuation-"));
const dataDir = join(scratch, "data");
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = join(scratch, "auth.json");
writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAppDb } = await import("../src/store/sqlite/db.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const boot = bootstrapProfileStorage(dataDir);
assert.equal(boot.ok, true, boot.ok ? "" : boot.error);
const chatStore = createSqliteChatStore(dataDir);

after(() => {
	closeAppDb(dataDir);
	rmSync(scratch, { recursive: true, force: true });
});

const {
	closeLiveAcpSession,
	commitLiveAcpSession,
	createAcpFrontendAgent,
	createAssistantSnapshot,
} = await import("../src/agent/antigravity/acp-agent.ts");
const { modelFromAntigravityOffer, setAntigravityModels } = await import("../src/agent/antigravity/catalog.ts");
const { createPluginAgentService } = await import("../src/agent/plugin-agents.ts");
const { newCompactionMarker } = await import("../src/core/compaction.ts");
const { asAgentMessages, newUserMessage } = await import("../src/core/native-messages.ts");
const { createSideChatService } = await import("../src/server/side-chat.ts");
const { createPluginAgentRecordStore } = await import("../src/store/plugin-agent-records.ts");

const nativeEngine = (id: string): PiEngine => ({
	model: modelFromAntigravityOffer({ id, name: id }), level: "off",
	streamFn: () => { throw new Error("Native conversation must not dispatch via Pi"); },
});
const original = nativeEngine("fixture-original");
const selected = nativeEngine("fixture-selected");
setAntigravityModels([original.model, selected.model]);

function earlierEngine(reply: string): PiEngine {
	const core = createFauxCore({});
	core.appendResponses([fauxAssistantMessage(reply)]);
	return { model: core.getModel(), level: "off", streamFn: core.streamSimple };
}

const INPUT_TOOL = "fixture_ask_learner";
type TraceEntry = { method: string; sessionId?: string; prompt?: unknown };
function fixture(engine: PiEngine, reply: string, pose = false) {
	const sessionId = `fixture-private-${randomUUID()}`;
	const trace = join(scratch, `${sessionId}.ndjson`);
	writeFileSync(trace, "");
	// Requests go through the real stdio client. The pending-input fixture
	// uses only the host's authenticated loopback MCP endpoint.
	const run: RunAcpBinary = (_args, options) => spawn(process.execPath, ["-e", `
const rl = require('node:readline').createInterface({ input: process.stdin });
const { appendFileSync } = require('node:fs');
const model = ${JSON.stringify(engine.model.id)};
let sessionId = ${JSON.stringify(sessionId)};
let server;
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
async function mcp(method, params) {
  const url = new URL(server.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw Error('Fixture accepts only loopback MCP');
  const response = await fetch(url, {
    redirect: 'error', method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: server.headers[0].value },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!response.ok) throw Error('Fixture MCP HTTP ' + response.status);
  return (await response.json()).result;
}
rl.on('line', async line => {
  const { id, method, params } = JSON.parse(line);
  appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ method, sessionId: params?.sessionId, prompt: params?.prompt }) + '\\n');
  if (method === 'initialize') {
    reply(id, { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.28' },
      agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } } });
  } else if (method === 'session/new' || method === 'session/resume') {
    if (method === 'session/resume') sessionId = params.sessionId;
    server = params.mcpServers[0];
    if (server) await mcp('tools/list', {});
    reply(id, { sessionId, configOptions: [{ id: 'model', type: 'select', currentValue: model, options: [{ value: model, name: model }] }] });
  } else if (method === 'session/prompt') {
    if (${pose}) {
      const result = await mcp('tools/call', { name: ${JSON.stringify(INPUT_TOOL)}, arguments: { label: 'Choose a value' } });
      reply(id, { stopReason: result && !result.isError ? 'cancelled' : 'refusal' });
    } else {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ${JSON.stringify(reply)} },
      } } });
      reply(id, { stopReason: 'end_turn' });
    }
  } else if (method === 'session/close') {
    reply(id, {});
  }
});`], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });
	const requests = (): TraceEntry[] => readFileSync(trace, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
	return { run, requests };
}

function assertCurrentInput(requests: TraceEntry[], input: string) {
	const prompts = requests.filter(request => request.method === "session/prompt");
	assert.equal(prompts.length, 1, "one current input must dispatch once");
	const serialized = JSON.stringify(prompts[0]!.prompt);
	assert.ok(serialized.includes(input), "the real current input reaches ACP");
	assert.equal(serialized.split(input).length - 1, 1, "the current input must not be duplicated");
}

function newSideChat() {
	const chat = chatStore.createChat("Side conversation fixture");
	const lesson = { ...createAssistantSnapshot(earlierEngine("Unused").model), id: "lesson", stopReason: "stop" as const,
		content: [{ type: "text" as const, text: "A public lesson." }] };
	chatStore.saveMessages(chat.id, [newUserMessage("Teach me"), lesson]);
	return { id: chat.id, anchor: { messageId: lesson.id, partId: "lesson-t0", blockIndex: 0, blockText: "A public lesson." } };
}

function sideService(engine: PiEngine, runAcp?: RunAcpBinary) {
	return createSideChatService({ chatStore, engineFor: async () => engine, cachedEngineFor: () => engine, instructions: () => "Help with this side question.", runAcp });
}

async function sideDone(response: Response): Promise<SideChatThread> {
	const wire = await response.text();
	assert.equal(response.status, 200, wire);
	const events: SideStreamEvent[] = wire.split("\n").filter(Boolean).map(line => JSON.parse(line));
	const terminal = events.at(-1);
	assert.ok(terminal?.type === "done", wire);
	return terminal.thread;
}

test("SQLite main lesson separates native continuation (session/resume) from rebuild (session/new) without losing or duplicating the latest input", { timeout: 15_000 }, async () => {
	const chat = chatStore.createChat("Main SQLite continuation");
	try {
		// Turn 1: initial native session establishes durable resume reference in SQLite kv_state
		const first = fixture(original, "First native answer");
		const firstInput = newUserMessage("Initial topic question");
		chatStore.saveMessages(chat.id, [firstInput]);
		const firstAgent = createAcpFrontendAgent(new Agent({
			initialState: { model: original.model, systemPrompt: "Tutor", messages: asAgentMessages([firstInput]), thinkingLevel: "off" },
			streamFn: original.streamFn,
		}), { chatId: chat.id, runAcp: first.run, invalidateResume: () => chatStore.saveAntigravityResume(chat.id) });
		await firstAgent.continue();
		const turn1Messages = firstAgent.state.messages.filter(m => m.role !== "system").map((m, idx) => ({ ...(m as LhMessage), id: (m as LhMessage).id ?? `m1_${idx}` }));
		chatStore.saveMessages(chat.id, turn1Messages);
		const ref1 = commitLiveAcpSession(chat.id, turn1Messages);
		assert.ok(ref1, "first native turn publishes resume reference");
		chatStore.saveAntigravityResume(chat.id, ref1);
		assert.deepEqual(chatStore.getChat(chat.id)?.antigravityResume, ref1);
		assert.deepEqual(first.requests().map(r => r.method), ["initialize", "session/new", "session/prompt", "session/close"]);

		// Turn 2: native continuation via session/resume on the same model sends only the new input
		const resumeRun = fixture(original, "Resumed native answer");
		const dispatches: string[] = [];
		const secondInput = newUserMessage("Follow-up on same model");
		const beforeTurn2 = [...turn1Messages, secondInput];
		chatStore.saveMessages(chat.id, beforeTurn2);
		const resumedAgent = createAcpFrontendAgent(new Agent({
			initialState: { model: original.model, systemPrompt: "Tutor", messages: asAgentMessages(beforeTurn2), thinkingLevel: "off" },
			streamFn: original.streamFn,
		}), {
			chatId: chat.id,
			runAcp: resumeRun.run,
			onContextSent: () => dispatches.push("context"),
			onPromptDispatched: () => dispatches.push("prompt"),
			resume: chatStore.getChat(chat.id)?.antigravityResume,
			invalidateResume: () => chatStore.saveAntigravityResume(chat.id),
			historyHandoff: { inputStart: turn1Messages.length, tutoringReplay: true },
		});
		await resumedAgent.continue();
		assert.deepEqual(dispatches, ["context", "prompt"]);
		assert.deepEqual(resumeRun.requests().map(r => r.method), ["initialize", "session/resume", "session/prompt", "session/close"]);
		assertCurrentInput(resumeRun.requests(), "Follow-up on same model");
		assert.doesNotMatch(JSON.stringify(resumeRun.requests().find(r => r.method === "session/prompt")?.prompt), /Initial topic question/);
		const turn2Messages = resumedAgent.state.messages.filter(m => m.role !== "system").map((m, idx) => ({ ...(m as LhMessage), id: (m as LhMessage).id ?? `m2_${idx}` }));
		chatStore.saveMessages(chat.id, turn2Messages);
		const ref2 = commitLiveAcpSession(chat.id, turn2Messages);
		assert.ok(ref2);
		chatStore.saveAntigravityResume(chat.id, ref2);

		// Turn 3: switching to another Antigravity model triggers session rebuild (session/new + handoff), never mismatched session/resume
		const rebuildRun = fixture(selected, "Rebuilt model answer");
		const thirdInput = newUserMessage("Question after model switch");
		const beforeTurn3 = [...turn2Messages, thirdInput];
		chatStore.saveMessages(chat.id, beforeTurn3);
		const rebuiltAgent = createAcpFrontendAgent(new Agent({
			initialState: { model: selected.model, systemPrompt: "Tutor", messages: asAgentMessages(beforeTurn3), thinkingLevel: "off" },
			streamFn: original.streamFn,
		}), {
			chatId: chat.id,
			runAcp: rebuildRun.run,
			resume: chatStore.getChat(chat.id)?.antigravityResume,
			invalidateResume: () => chatStore.saveAntigravityResume(chat.id),
			historyHandoff: { inputStart: turn2Messages.length, tutoringReplay: true },
		});
		await rebuiltAgent.continue();
		assert.deepEqual(rebuildRun.requests().map(r => r.method), ["initialize", "session/new", "session/prompt", "session/close"]);
		assertCurrentInput(rebuildRun.requests(), "Question after model switch");
		const rebuildPrompt = JSON.stringify(rebuildRun.requests().find(r => r.method === "session/prompt")?.prompt);
		assert.match(rebuildPrompt, /Initial topic question/);
		assert.match(rebuildPrompt, /Resumed native answer/);
		const turn3Messages = rebuiltAgent.state.messages.filter(m => m.role !== "system").map((m, idx) => ({ ...(m as LhMessage), id: (m as LhMessage).id ?? `m3_${idx}` }));
		chatStore.saveMessages(chat.id, turn3Messages);
		const ref3 = commitLiveAcpSession(chat.id, turn3Messages);
		assert.ok(ref3);
		chatStore.saveAntigravityResume(chat.id, ref3);
		assert.equal(chatStore.getChat(chat.id)?.messages.length, turn2Messages.length + 2);
	} finally {
		await closeLiveAcpSession(chat.id);
	}
});

test("SQLite main lesson switching from an existing non-AGY chat rebuilds cleanly without losing or duplicating latest input", { timeout: 10_000 }, async () => {
	const chat = chatStore.createChat("Non-AGY to AGY switch");
	try {
		const nonAgyAssistant = {
			...createAssistantSnapshot(earlierEngine("Non-AGY reply").model),
			id: "non-agy-1",
			stopReason: "stop" as const,
			content: [{ type: "text" as const, text: "Prior non-AGY explanation" }],
		};
		const prior: LhMessage[] = [newUserMessage("Earlier non-AGY prompt"), nonAgyAssistant];
		chatStore.saveMessages(chat.id, prior);
		assert.equal(chatStore.getChat(chat.id)?.antigravityResume, undefined);

		const latestInput = "Latest learner question after provider switch";
		const merged = [...prior, newUserMessage(latestInput)];
		chatStore.saveMessages(chat.id, merged);
		const agy = fixture(selected, "AGY continuation answer");
		const wrapped = createAcpFrontendAgent(new Agent({
			initialState: { model: selected.model, systemPrompt: "Tutor", messages: asAgentMessages(merged), thinkingLevel: "off" },
			streamFn: original.streamFn,
		}), {
			chatId: chat.id,
			runAcp: agy.run,
			invalidateResume: () => chatStore.saveAntigravityResume(chat.id),
			historyHandoff: { inputStart: prior.length, tutoringReplay: true },
		});
		await wrapped.continue();
		assert.deepEqual(agy.requests().map(r => r.method), ["initialize", "session/new", "session/prompt", "session/close"]);
		assertCurrentInput(agy.requests(), latestInput);
		const wire = JSON.stringify(agy.requests().find(r => r.method === "session/prompt")?.prompt);
		assert.match(wire, /Prior non-AGY explanation/);
		const persisted = wrapped.state.messages.filter(m => m.role !== "system").map((m, idx) => ({ ...(m as LhMessage), id: (m as LhMessage).id ?? `sw_${idx}` }));
		chatStore.saveMessages(chat.id, persisted);
		assert.deepEqual(chatStore.getChat(chat.id)?.messages.slice(0, prior.length), prior);
		assert.equal((chatStore.getChat(chat.id)?.messages.at(-2) as { content?: unknown })?.content, latestInput);
	} finally {
		await closeLiveAcpSession(chat.id);
	}
});

for (const existingNative of [false, true]) {
	test(`side follow-up completes on selected AGY after ${existingNative ? "changing AGY models" : "a non-AGY answer"}`, { timeout: 10_000 }, async () => {
		const { id, anchor } = newSideChat();
		const old = existingNative ? sideService(original, fixture(original, "Earlier answer").run) : sideService(earlierEngine("Earlier answer"));
		const first = await sideDone(await old.ask(id, { anchor, text: "Earlier question", quotes: [] }));
		assert.equal(first.messages.at(-1)?.text, "Earlier answer");
		assert.equal(first.messages.at(-1)?.error, undefined);
		assert.equal(!!chatStore.getSideAntigravityResume(id, first.id), existingNative);
		const before = chatStore.getChat(id)!.sideChats![0]!;

		const next = fixture(selected, "Current side answer");
		const input = "Current side follow-up";
		const done = await sideDone(await sideService(selected, next.run).ask(id, { threadId: first.id, text: input, quotes: [], requestId: "side-follow-up" }));
		assertCurrentInput(next.requests(), input);
		const saved = chatStore.getChat(id)!.sideChats![0]!;
		assert.equal(saved.id, first.id);
		assert.deepEqual(saved.messages.slice(0, -2), before.messages);
		assert.equal(saved.messages.at(-2)?.text, input);
		assert.equal(saved.messages.at(-1)?.text, "Current side answer");
		assert.equal(saved.messages.at(-1)?.model, `${selected.model.provider}:${selected.model.id}`);
		assert.equal(saved.messages.at(-1)?.error, undefined);
		assert.deepEqual(done.messages, saved.messages);
	});
}

test("native side rejects a fresh citation of a revoked lesson before dispatch", async () => {
	const { serializeCitation } = await import("../src/core/citations.ts");
	const { id, anchor } = newSideChat();
	chatStore.saveSettings(id, { sourceRevokedAt: Date.now() });
	const next = fixture(selected, "Should not run");
	const quote = anchor.blockText;
	const link = serializeCitation({ version: 1, chatId: id, messageId: anchor.messageId, text: quote, start: 0, end: quote.length, prefix: "", suffix: "" });
	const response = await sideService(selected, next.run).ask(id, { anchor, text: "Why?", quotes: [quote], quoteCitations: [link] });
	assert.equal(response.status, 403);
	assert.equal(next.requests().length, 0);
	assert.equal(chatStore.getChat(id)!.sideChats?.length ?? 0, 0);
});

for (const existingThread of [false, true]) {
	test("native side excludes revoked lesson, follow-up=" + existingThread, async () => {
		const { id, anchor } = newSideChat();
		const prior = existingThread ? await sideDone(await sideService(selected, fixture(selected, "Private answer").run).ask(id, { anchor, text: "Earlier", quotes: ["Private quote"] })) : undefined;
		chatStore.saveSettings(id, { sourceRevokedAt: Date.now() });
		const next = fixture(selected, "Current side answer");
		if (prior) assert.ok(chatStore.getSideAntigravityResume(id, prior.id));
		const input = "Continue please";
		const done = await sideDone(await sideService(selected, next.run).ask(id, { ...(prior ? { threadId: prior.id } : { anchor }), text: input, quotes: [] }));
		assert.equal(done.messages.at(-1)?.error, undefined);
		assertCurrentInput(next.requests(), input);
		assert.ok(!next.requests().some(r => r.method === "session/resume"));
		assert.doesNotMatch(JSON.stringify(next.requests()), /A public lesson|Private answer|Private quote/);
		const later = fixture(selected, "Further answer");
		await sideDone(await sideService(selected, later.run).ask(id, { threadId: done.id, text: "Next", quotes: [] }));
		assert.ok(later.requests().some(r => r.method === "session/resume"));
		assertCurrentInput(later.requests(), "Next");
	});

	test(`native ${existingThread ? "side handoff" : "first side answer"} uses only the post-compaction lesson archive`, { timeout: 10_000 }, async () => {
		const { id, anchor } = newSideChat();
		const earlier = existingThread ? await sideDone(await sideService(earlierEngine("Previous side answer")).ask(id, { anchor, text: "Previous side question", quotes: [] })) : undefined;
		const preCut = chatStore.getChat(id)!.messages;
		const kept = { ...createAssistantSnapshot(earlierEngine("Unused").model), id: "kept", stopReason: "stop" as const,
			content: [{ type: "text" as const, text: "Retained lesson chapter" }] };
		chatStore.saveMessages(id, [...preCut, kept, newCompactionMarker("Private compaction summary", { firstKeptMessageId: kept.id, tokensBefore: 1, at: new Date().toISOString() })]);

		const next = fixture(selected, "Current side answer");
		const input = "Question after compaction";
		const done = await sideDone(await sideService(selected, next.run).ask(id, { ...(earlier ? { threadId: earlier.id } : { anchor }), text: input, quotes: [] }));
		assert.equal(done.messages.at(-1)?.error, undefined);
		assertCurrentInput(next.requests(), input);
		const wire = JSON.stringify(next.requests().filter(request => request.method === "session/prompt"));
		assert.match(wire, /Retained lesson chapter/);
		assert.doesNotMatch(wire, /Teach me|Private compaction summary/);
		if (earlier) assert.doesNotMatch(wire, /A public lesson/, "a seeded follow-up doesn't supply the old anchor as archive");
	});
}

test("a switched side thread gets the safe open problem across compaction, not its key or pre-cut prose", { timeout: 10_000 }, async () => {
	const { id, anchor } = newSideChat();
	const prior = await sideDone(await sideService(earlierEngine("Earlier side answer")).ask(id, { anchor, text: "Earlier side question", quotes: [] }));
	const before = chatStore.getChat(id)!.messages;
	const problem = { ...createAssistantSnapshot(earlierEngine("Unused").model), id: "open-problem", stopReason: "toolUse" as const,
		content: [{ type: "toolCall" as const, id: "p1", name: "problem", arguments: { statement: "Open problem witness", modelSolution: "Private solution witness" } }] };
	const kept = newUserMessage("Retained note for the open problem");
	const history = [...before, problem, { id: "problem-ack", role: "toolResult" as const, content: [], toolCallId: "p1", toolName: "problem", isError: false, details: null, timestamp: Date.now() }, kept,
		newCompactionMarker("Private handoff summary", { firstKeptMessageId: kept.id, tokensBefore: 1, at: new Date().toISOString() })];
	chatStore.saveMessages(id, history);
	const { sideChatLessonDocument } = await import("../src/core/side-chat.ts");
	const visible = "### OPEN problem — the learner is working on it now (its solution is hidden from you)\n\nOpen problem witness";
	assert.ok(sideChatLessonDocument(history).includes(visible));

	const next = fixture(selected, "Current side answer");
	const input = "What about the open problem?";
	const done = await sideDone(await sideService(selected, next.run).ask(id, { threadId: prior.id, text: input, quotes: [] }));
	assert.equal(done.messages.at(-1)?.error, undefined);
	assertCurrentInput(next.requests(), input);
	const prompt = next.requests().find(request => request.method === "session/prompt")?.prompt as { text: string }[];
	const historyLines = prompt[0]!.text.split("\n").slice(1).map(line => JSON.parse(line));
	assert.equal(historyLines.find(line => line.kind === "lesson")?.content, visible);
	const wire = JSON.stringify(prompt);
	assert.match(wire, /Retained note for the open problem/);
	assert.equal(wire.match(/Open problem witness/g)?.length, 1);
	assert.doesNotMatch(wire, /Private solution witness|Private handoff summary|Teach me|A public lesson/);
});

test("a late private compaction marker cannot evict newer side history from the handoff", { timeout: 10_000 }, async () => {
	async function prompt(lateMarker: boolean) {
		const { id, anchor } = newSideChat();
		const [preCut, lesson] = chatStore.getChat(id)!.messages;
		const kept = { ...newUserMessage("A large prior chapter"), timestamp: 1 };
		const old = { ...createAssistantSnapshot(earlierEngine("Unused").model), id: "old-answer", timestamp: 3, stopReason: "stop" as const,
			content: [{ type: "text" as const, text: "Old chapter 👋 ".repeat(24_000) }] };
		const history = [{ ...preCut!, timestamp: 0 }, kept, { ...lesson!, timestamp: 2 }, old];
		chatStore.saveMessages(id, history);
		const prior = await sideDone(await sideService(earlierEngine("Earlier side answer")).ask(id, { anchor, text: "Earlier side question", quotes: [] }));
		const marker = newCompactionMarker("Private handoff summary", { firstKeptMessageId: kept.id, tokensBefore: 1, at: new Date().toISOString() });
		chatStore.saveMessages(id, [...history, { ...marker, timestamp: lateMarker ? Date.parse(prior.messages.at(-1)!.at) + 1 : 4 }]);

		const next = fixture(selected, "Current side answer");
		const input = "Current side follow-up";
		const done = await sideDone(await sideService(selected, next.run).ask(id, { threadId: prior.id, text: input, quotes: [], requestId: "side-follow-up" }));
		assert.equal(done.messages.at(-1)?.error, undefined);
		assertCurrentInput(next.requests(), input);
		return next.requests().find(request => request.method === "session/prompt")!.prompt;
	}

	const early = await prompt(false);
	const late = await prompt(true);
	assert.match(JSON.stringify(early), /Earlier side answer/);
	assert.doesNotMatch(JSON.stringify(early), /Old chapter|Private handoff summary/);
	assert.deepEqual(late, early);
});

test("a large main lesson evicts whole old turns without blocking a native side handoff", { timeout: 10_000 }, async () => {
	const { id, anchor } = newSideChat();
	const prior = await sideDone(await sideService(earlierEngine("Earlier side answer")).ask(id, { anchor, text: "Earlier side question", quotes: [] }));
	const record = chatStore.getChat(id)!;
	const old = { ...createAssistantSnapshot(earlierEngine("Unused").model), id: "large-old-answer", stopReason: "stop" as const,
		content: [{ type: "text" as const, text: 'Old chapter 👋 "\\'.repeat(24_000) }] };
	const recent = { ...old, id: "recent-answer", content: [{ type: "text" as const, text: "Most recent lesson topic" }] };
	chatStore.saveMessages(id, [newUserMessage("Unique start of the old turn"), old, ...record.messages, newUserMessage("What now?"), recent]);

	const next = fixture(selected, "Current side answer");
	const input = "Current side follow-up";
	const done = await sideDone(await sideService(selected, next.run).ask(id, { threadId: prior.id, text: input, quotes: [] }));
	assert.equal(done.messages.at(-1)?.error, undefined);
	assertCurrentInput(next.requests(), input);
	const prompt = next.requests().find(request => request.method === "session/prompt")?.prompt as { type: "text"; text: string }[];
	assert.deepEqual(prompt.at(-1), { type: "text", text: `Side question: ${input}` });
	const archive = JSON.stringify(prompt.slice(0, -1));
	assert.ok(Buffer.byteLength(archive) <= 256 * 1024);
	assert.match(archive, /Most recent lesson topic/);
	assert.match(archive, /Earlier side answer/);
	assert.doesNotMatch(archive, /Old chapter|Unique start of the old turn/);
});

test("side question admission does not load a native reference copied from another chat", { timeout: 10_000 }, async () => {
	const source = newSideChat();
	const first = fixture(original, "Source answer");
	const thread = await sideDone(await sideService(original, first.run).ask(source.id, { anchor: source.anchor, text: "Source question", quotes: [] }));
	assertCurrentInput(first.requests(), "Source question");
	const foreign = chatStore.getSideAntigravityResume(source.id, thread.id);
	assert.ok(foreign);
	const target = newSideChat();
	const copied = chatStore.getChat(source.id)!.sideChats![0]!;
	chatStore.updateSideChats(target.id, () => [copied]);
	chatStore.saveSideAntigravityResume(target.id, copied, undefined, foreign);

	const next = fixture(original, "Target answer");
	const response = await sideService(original, next.run).ask(target.id, { threadId: thread.id, text: "Target question", quotes: [] });
	await response.text(); // The safety assertion applies whether admission refuses or continues.
	assert.ok(!next.requests().some(request => request.method === "session/resume" && request.sessionId === foreign.sessionId), "never load the source chat's native session into a copied thread");
	assert.deepEqual(chatStore.getSideAntigravityResume(source.id, thread.id), foreign);
});

type PluginService = ReturnType<typeof createPluginAgentService>;
const definitionId = "fixture-managed";
function pluginService(store: ReturnType<typeof createPluginAgentRecordStore>, engine: PiEngine, runAcp?: RunAcpBinary, inputTool = false, engineFor: () => PiEngine | Promise<PiEngine> = () => engine, prepareArguments?: () => { label: string }) {
	const service = createPluginAgentService({ store, engineFor, runAcp });
	service.register({
		id: definitionId, instructions: "Help with this managed conversation.", model: { provider: engine.model.provider, id: engine.model.id },
		...(inputTool ? { tools: [{ name: INPUT_TOOL, kind: "input", description: "Ask the learner to choose a value",
			parameters: Type.Object({ label: Type.String() }), resultSchema: Type.String(), prepareArguments }] } : {}),
	});
	return service;
}

function settled(service: PluginService, id: string): Promise<PluginAgentSnapshot> {
	return new Promise(resolve => {
		const unsubscribe = service.subscribe(id, snapshot => {
			if (snapshot.status !== "running") queueMicrotask(() => { unsubscribe(); resolve(snapshot); });
		});
	});
}

function assertPluginReply(snapshot: PluginAgentSnapshot, engine: PiEngine, reply: string) {
	assert.equal(snapshot.status, "idle", snapshot.error);
	const last = snapshot.messages.at(-1);
	assert.ok(last?.role === "assistant" && last.content.some(block => block.type === "text" && block.text === reply));
	assert.equal(last.model, engine.model.id);
}

for (const existingNative of [false, true]) {
	test(`managed send completes on selected AGY after ${existingNative ? "changing AGY models" : "a non-AGY answer"}`, { timeout: 10_000 }, async (t) => {
		const store = createPluginAgentRecordStore(join(scratch, randomUUID()));
		const priorEngine = existingNative ? original : earlierEngine("Earlier managed answer");
		const prior = pluginService(store, priorEngine, existingNative ? fixture(original, "Earlier managed answer").run : undefined);
		t.after(() => prior.dispose());
		const { id } = prior.create(definitionId);
		await prior.send(id, "Earlier managed task", { requestId: "first" });
		assertPluginReply(await settled(prior, id), priorEngine, "Earlier managed answer");
		const before = store.get(id)!;
		assert.equal(!!before.antigravityResume, existingNative);
		await prior.dispose();

		const followup = fixture(selected, "Current managed answer");
		const service = pluginService(store, selected, followup.run);
		t.after(() => service.dispose());
		const text = "Current managed follow-up";
		await service.send(id, text, { requestId: "follow-up" });
		const done = await settled(service, id);
		assertPluginReply(done, selected, "Current managed answer");
		assertCurrentInput(followup.requests(), text);
		const saved = store.get(id)!;
		assert.deepEqual(saved.messages.slice(0, -2), before.messages);
		const input = saved.messages.at(-2);
		assert.ok(input?.role === "user" && input.content === text);
		assert.deepEqual(saved.messages, JSON.parse(JSON.stringify(done.messages)));
		assert.deepEqual(saved.acceptedInputs, [...before.acceptedInputs, "follow-up"]);
	});
}

test("an explicit managed send leaves an old incomplete tool batch on disk but out of the ACP handoff", { timeout: 10_000 }, async (t) => {
	const store = createPluginAgentRecordStore(join(scratch, randomUUID()));
	const initial = pluginService(store, selected);
	const { id } = initial.create(definitionId);
	await initial.dispose();
	const interrupted = [{ role: "user" as const, content: "An earlier task", timestamp: 1 },
		fauxAssistantMessage(fauxToolCall("saved_unfinished_effect", { marker: "Unfinished effect witness" }), { stopReason: "toolUse" })];
	store.save({ ...store.get(id)!, status: "interrupted", error: "Run interrupted by restart", messages: interrupted });
	const before = store.get(id)!;
	const next = fixture(selected, "New managed task completed");
	const service = pluginService(store, selected, next.run);
	t.after(() => service.dispose());
	await assert.rejects(service.run(id, { requestId: "cannot-run" }), /Unresolved tool calls/);
	assert.deepEqual(next.requests(), []);

	const input = "A different explicit managed task";
	await service.send(id, input, { requestId: "new-task" });
	assertPluginReply(await settled(service, id), selected, "New managed task completed");
	assertCurrentInput(next.requests(), input);
	const wire = JSON.stringify(next.requests().filter(request => request.method === "session/prompt"));
	assert.doesNotMatch(wire, /saved_unfinished_effect|Unfinished effect witness/);
	assert.deepEqual(store.get(id)!.messages.slice(0, -2), before.messages);
});

async function waitForInput(store: ReturnType<typeof createPluginAgentRecordStore>, existingNative: boolean, prepareArguments?: () => { label: string }) {
	const faux = createFauxCore({});
	faux.appendResponses([fauxAssistantMessage(fauxToolCall(INPUT_TOOL, { label: "Choose a value" }), { stopReason: "toolUse" })]);
	const nonNative = { model: faux.getModel(), level: "off" as const, streamFn: faux.streamSimple };
	const pose = existingNative ? fixture(original, "unused", true) : undefined;
	const prior = pluginService(store, existingNative ? original : nonNative, pose?.run, true, undefined, prepareArguments);
	try {
		const { id } = prior.create(definitionId);
		await prior.send(id, "Ask the learner to choose", { requestId: "pose" });
		const waiting = await settled(prior, id);
		assert.equal(waiting.status, "waiting", waiting.error);
		assert.equal(waiting.pending.length, 1);
		const before = store.get(id)!;
		assert.equal(!!before.antigravityResume, existingNative);
		assert.equal(before.messages.filter(message => message.role === "toolResult").length, 0, "no placeholder is durable");
		return before;
	} finally { await prior.dispose(); }
}

for (const existingNative of [false, true]) test(`a settled pending managed input is answered once after ${existingNative ? "changing AGY models" : "switching from a non-AGY model"}`, { timeout: 10_000 }, async (t) => {
	const store = createPluginAgentRecordStore(join(scratch, randomUUID()));
	const before = await waitForInput(store, existingNative);
	const { id } = before;
	const pending = before.pending[0]!;

	const continuation = fixture(selected, "Current learner answer received");
	const service = pluginService(store, selected, continuation.run, true);
	t.after(() => service.dispose());
	const value = "Learner selected blue";
	const options = { requestId: "answer" };
	await service.answer(id, pending.toolCallId, value, options);
	const done = await settled(service, id);
	assertPluginReply(done, selected, "Current learner answer received");
	await service.answer(id, pending.toolCallId, value, options); // replay only the accepted action ID
	assertCurrentInput(continuation.requests(), value);
	const saved = store.get(id)!;
	assert.deepEqual(saved.pending, []);
	assert.deepEqual(saved.acceptedInputs, [...before.acceptedInputs, options.requestId]);
	assert.deepEqual(saved.messages.slice(0, -2), before.messages);
	const results = saved.messages.filter(message => message.role === "toolResult");
	assert.equal(results.length, 1);
	assert.equal(results[0]!.toolCallId, pending.toolCallId);
	assert.equal(results[0]!.toolName, pending.toolName);
	assert.equal(results[0]!.isError, false);
	assert.equal(results[0]!.details, value);
	assert.deepEqual(saved.messages, JSON.parse(JSON.stringify(done.messages)));
});

test("a fresh native handoff pairs the learner's answer with the saved prepared question, not the raw call", { timeout: 10_000 }, async (t) => {
	const store = createPluginAgentRecordStore(join(scratch, randomUUID()));
	const prepared = { label: "Choose a color for the background" };
	let preparedCalls = 0;
	const before = await waitForInput(store, false, () => { preparedCalls++; return prepared; });
	assert.equal(preparedCalls, 1);
	const pending = before.pending[0]!;
	assert.deepEqual(pending.input, prepared);
	const pose = before.messages.at(-1);
	const rawCall = pose?.role === "assistant" ? pose.content.find(block => block.type === "toolCall") : undefined;
	assert.deepEqual(rawCall?.arguments, { label: "Choose a value" });

	const continuation = fixture(selected, "Current learner answer received");
	const service = pluginService(store, selected, continuation.run, true, undefined, () => {
		assert.fail("the settled question must not rerun argument preparation");
	});
	t.after(() => service.dispose());
	const answer = "Learner selected blue";
	await service.answer(before.id, pending.toolCallId, answer, { requestId: "answer" });
	assertPluginReply(await settled(service, before.id), selected, "Current learner answer received");
	assertCurrentInput(continuation.requests(), answer);
	const wire = JSON.stringify(continuation.requests().filter(request => request.method === "session/prompt"));
	assert.match(wire, /Choose a color for the background/);
	assert.doesNotMatch(wire, /Choose a value/);
	assert.deepEqual(store.get(before.id)!.messages.slice(0, -2), before.messages);
});

test("a saved prepared input outside the active schema is refused even for the exact pending occurrence", { timeout: 10_000 }, async (t) => {
	const store = createPluginAgentRecordStore(join(scratch, randomUUID()));
	const waiting = await waitForInput(store, false, () => ({ label: "Choose a color for the background" }));
	const pending = waiting.pending[0]!;
	store.save({ ...waiting, pending: [{ ...pending, input: { label: 17 } }] });
	const before = store.get(waiting.id)!;
	assert.deepEqual(before.messages, waiting.messages, "the canonical call is unchanged");
	assert.equal(before.pending[0]!.toolCallId, pending.toolCallId);
	assert.equal(before.pending[0]!.toolName, pending.toolName);

	const continuation = fixture(selected, "Must not dispatch");
	let spawns = 0;
	const run: RunAcpBinary = (...args) => { spawns++; return continuation.run(...args); };
	const service = pluginService(store, selected, run, true);
	t.after(() => service.dispose());
	await assert.rejects(service.answer(waiting.id, pending.toolCallId, "Learner selected blue", { requestId: "refused-answer" }), /not a settled, verifiable occurrence/);
	assert.equal(spawns, 0);
	assert.deepEqual(continuation.requests(), []);
	const saved = store.get(waiting.id)!;
	assert.deepEqual(saved.acceptedInputs, waiting.acceptedInputs);
	assert.deepEqual(saved, before);
});

test("stopping or failing the atomic save before a switched pending answer can dispatch leaves it answerable", { timeout: 10_000 }, async (t) => {
	const store = createPluginAgentRecordStore(join(scratch, randomUUID()));
	const before = await waitForInput(store, true);
	const { id } = before;
	const pending = before.pending[0]!;
	const next = fixture(selected, "Learner answer after local refusal");
	let spawns = 0;
	const run: RunAcpBinary = (...args) => { spawns++; return next.run(...args); };
	const engine = Promise.withResolvers<PiEngine>();
	const preparing = pluginService(store, selected, run, true, () => engine.promise);
	t.after(() => { engine.resolve(selected); return preparing.dispose(); });
	const options = { requestId: "answer" };
	const value = "Learner selected blue";
	const cancelled = assert.rejects(preparing.answer(id, pending.toolCallId, value, options), /Run cancelled/);
	preparing.abort(id);
	await cancelled;
	assert.deepEqual(store.get(id), before);
	assert.equal(preparing.get(id).status, "waiting");
	engine.resolve(selected);
	await preparing.dispose();

	let failedSave = false;
	const refusingStore = { ...store, save(record: typeof before) {
		assert.deepEqual(store.get(id), before);
		assert.ok(record.acceptedInputs.includes(options.requestId));
		assert.equal(record.antigravityResume, undefined);
		assert.deepEqual(record.pending, []);
		assert.ok(record.messages.at(-1)?.role === "toolResult");
		failedSave = true;
		throw new Error("Fixture atomic write refusal");
	} };
	const refusing = pluginService(refusingStore, selected, run, true);
	t.after(() => refusing.dispose());
	await assert.rejects(refusing.answer(id, pending.toolCallId, value, options), /Fixture atomic write refusal/);
	assert.equal(failedSave, true);
	assert.deepEqual(store.get(id), before, "no partial consumption of the pending occurrence, ID or reference");
	assert.equal(spawns, 0);
	assert.deepEqual(next.requests(), []);
	await refusing.dispose();

	const retrying = pluginService(store, selected, run, true);
	t.after(() => retrying.dispose());
	await retrying.answer(id, pending.toolCallId, value, options);
	assertPluginReply(await settled(retrying, id), selected, "Learner answer after local refusal");
	assert.equal(spawns, 1);
	assertCurrentInput(next.requests(), value);
});

test("managed send does not load a native reference copied from another plugin store", { timeout: 10_000 }, async (t) => {
	const sourceStore = createPluginAgentRecordStore(join(scratch, randomUUID()));
	const targetStore = createPluginAgentRecordStore(join(scratch, randomUUID()));
	const first = fixture(original, "Source managed answer");
	const source = pluginService(sourceStore, original, first.run);
	t.after(() => source.dispose());
	const { id } = source.create(definitionId);
	await source.send(id, "Source managed task", { requestId: "source" });
	assertPluginReply(await settled(source, id), original, "Source managed answer");
	assertCurrentInput(first.requests(), "Source managed task");
	const record = sourceStore.get(id)!;
	const foreign = record.antigravityResume;
	assert.ok(foreign);
	targetStore.save(record);

	const next = fixture(original, "Target managed answer");
	const target = pluginService(targetStore, original, next.run);
	t.after(() => target.dispose());
	const accepted = await target.send(id, "Target managed task", { requestId: "target" }).then(() => true, () => false);
	if (accepted) await settled(target, id);
	assert.ok(!next.requests().some(request => request.method === "session/resume" && request.sessionId === foreign.sessionId), "never load a different plugin store's native session");
	assert.deepEqual(sourceStore.get(id), record);
});
