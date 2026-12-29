/**
 * Practice-flow integration test (practice sessions, owner design
 * 2026-10-04) — the full practice loop with zero tokens, mirroring
 * chat-flow.test.ts's harness (handleChatRequest + the faux engine):
 *
 *   learner opens → practice agent poses (problem, terminate) → thinking
 *   arrives as a labeled message → agent concludes + reveals + wraps
 *   → Esc dismissal synthesizes the conclude pair on the next input.
 *
 * The record law under pin: the pose ack PERSISTS (unlike a question's
 * placeholder) and a record ending on it owes no continuation.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type AssistantMessage,
	type FauxResponseFactory,
	type FauxResponseStep,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { ToolResultMessage } from "@earendil-works/pi-ai";

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-practice-flow-"));
process.env.LH_DATA_DIR = TEST_ROOT;
process.env.LH_AUTH_FILE = path.join(TEST_ROOT, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(TEST_ROOT);
assert.equal(boot.ok, true, "test profile bootstrap must succeed");

const { createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { stores } = await import("../src/server/stores.ts");
const { chatStore } = stores;
const { activeProblemOf, needsContinuation } = await import("../src/core/index.ts");
const { CONCLUDE_ACK_TEXT } = await import("../src/core/contracts/chat.ts");

// The BYOK key-presence gate reads env-first (chat-flow.test.ts's idiom).
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

/** A valid problem pose — the slim schema: statement, mode, target,
 *  modelSolution (the commitment, which is also the reveal). */
const POSE = {
	statement: "Prove that every finite group of prime order is cyclic.",
	mode: "recall",
	target: ["group-order"],
	modelSolution: "Let |G| = p. Any x ≠ e generates a subgroup whose order divides p…",
} as const;

/** A valid conclude — no reveal field; the pose's modelSolution is the reveal. */
const CONCLUDE = {
	outcome: "solved",
	verdict: "The subgroup-order argument is credited in full.",
	rung: null,
	missClass: null,
	retest: false,
} as const;

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

function createPracticeChat(title: string) {
	const chat = chatStore.createChat(title, "practice");
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	return chat;
}

function post(chatId: string, input: unknown): Request {
	return new Request("http://test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input }),
	});
}

async function drain(res: Response): Promise<string> {
	if (res.status !== 200) {
		assert.fail(`expected 200, got ${res.status}: ${await res.text()}`);
	}
	return res.text();
}

/** CONNECTION DIET B (owner, 2026-10-10): POST acks and closes; the turn's
 *  wire is the reattach stream. Mirrors drain(): 200-ack assert + the fully
 *  drained SSE body via runningTurn + subscribe (subscribe immediately —
 *  faux turns settle in microtask rounds). */
async function drainTurn(req: Request, factory: Parameters<typeof handleChatRequest>[1]): Promise<string> {
	const cloned = req.clone();
	const ack = await handleChatRequest(req, factory);
	if (ack.status !== 200) {
		assert.fail(`expected 200 ack, got ${ack.status}: ${await ack.text()}`);
	}
	const { chatId } = (await cloned.json()) as { chatId: string };
	const handle = runningTurn(chatId);
	if (!handle) return ""; // the turn settled inside the handler — completion already happened
	return new Response(handle.subscribe()).text();
}

/** The practice agent factory (the handler's kind branch, test-shaped). */
function practiceFactory(chatId: string, engine: PiEngine): Parameters<typeof handleChatRequest>[1] {
	return (opts) => createPracticeAgent({ chatId, chatStore }, { engine, messages: opts.messages });
}

/** Each step records the prompt it received — the transcript the model
 *  saw (the chat-flow capture idiom). */
function scripted(steps: FauxResponseStep[]): { engine: PiEngine; calls: string[] } {
	const calls: string[] = [];
	const faux = createFauxCore({});
	const wrap = (step: FauxResponseStep) =>
		async (context: TranscriptContext): Promise<AssistantMessage> => {
			calls.push(
				context.messages.map((m) => JSON.stringify((m as { content?: unknown }).content)).join("\n"),
			);
			return typeof step === "function"
				? await (step as FauxResponseFactory)(context, undefined, undefined as never, undefined as never)
				: step;
		};
	faux.setResponses(steps.map(wrap));
	return { engine: { model: faux.getModel(), streamFn: faux.streamSimple }, calls };
}

const lastSaw = (calls: string[], needle: string) => calls[calls.length - 1]!.includes(needle);

describe("practice flow (scripted model)", () => {
	it("pose → thinking commit → conclude + reveal; the pose ack persists and owes nothing", async () => {
		const chat = createPracticeChat("Test: practice groups");
		const { engine, calls } = scripted([
			// Turn 1: the agent poses immediately (terminate:true ends the run).
			() => fauxAssistantMessage([fauxToolCall("problem", POSE, { id: "call-p1" })], { stopReason: "toolUse" }),
			// Turn 2 (after the commit): conclude (non-terminating) …
			() => fauxAssistantMessage([fauxToolCall("conclude", CONCLUDE, { id: "call-c1" })], { stopReason: "toolUse" }),
			// … the loop continues: reveal text ends the turn.
			() => fauxAssistantMessage([fauxText("Clean proof. Ready for the next one?")]),
		]);
		const factory = practiceFactory(chat.id, engine);

		// ── Turn 1: the opening text; the agent poses ──
		await drainTurn(post(chat.id, { type: "text", text: "practice group theory" }), factory);
		const afterPose = chatStore.getChat(chat.id)!.messages;
		const ack = afterPose[afterPose.length - 1] as LhMessage & ToolResultMessage;
		assert.equal(ack.role, "toolResult");
		assert.equal(ack.toolName, "problem");
		assert.equal(ack.isError, false);
		assert.equal(needsContinuation(afterPose), false);
		assert.equal(activeProblemOf(afterPose)?.toolCallId, "call-p1");

		// ── Turn 2: the submission arrives as a single-lane thinking message ──
		await drainTurn(post(chat.id, { type: "thinking", problemCallId: "call-p1", text: "|G|=p; ⟨x⟩ has order dividing p" }), factory);
		// The model saw the one label (owner round 2, 2026-10-05): the
		// register is read from the text, not declared by a button.
		assert.ok(lastSaw(calls, "Your thinking:"), "the conclude turn's prompt carries the thinking");
		const afterConclude = chatStore.getChat(chat.id)!.messages;
		const concludeAck = afterConclude.find(
			(m) => (m as ToolResultMessage).role === "toolResult" && (m as ToolResultMessage).toolName === "conclude",
		) as LhMessage & ToolResultMessage;
		assert.ok(concludeAck, "the conclude ack persisted");
		// Owner round 16: the ack carries the turn-ends law (no more tools,
		// the learner's go-ahead paces the next problem).
		assert.ok((concludeAck.content[0] as { text: string }).text.includes("END YOUR TURN"));
		// The turn continued past conclude to the reveal text.
		assert.ok(afterConclude.some((m) => (m as { role?: string }).role === "assistant" && JSON.stringify((m as { content?: unknown }).content).includes("Clean proof.")));
		assert.equal(activeProblemOf(afterConclude), null);
	});

	it("resumes a requested retest, rejects the repeated surface and accepts a fresh task on the same competency", async () => {
		const { ensureCompetency } = await import("../src/server/learner-memory.ts");
		const { pendingRetest, isIndependentUnassistedProof } = await import("../src/core/index.ts");
		const comp = ensureCompetency({ subject: "Mathematics", topic: "Groups" });
		const chat = createPracticeChat("Groups");
		const task = { ...POSE, target: [comp.title] };
		const fresh = { ...task, target: [comp.id], statement: "How many generators does a group of order 7 have? Justify.",
			modelSolution: "All six non-identity elements generate it by Lagrange's theorem." };
		const { engine, calls } = scripted([
			() => fauxAssistantMessage([fauxToolCall("problem", task, { id: "original" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxText("Think about the order of the subgroup.")]),
			() => fauxAssistantMessage([fauxToolCall("conclude", { ...CONCLUDE, rung: "R0", retest: true }, { id: "first" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxText("Try another one when ready.")]),
			() => fauxAssistantMessage([fauxToolCall("problem", task, { id: "repeat" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxToolCall("problem", fresh, { id: "fresh" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxToolCall("conclude", CONCLUDE, { id: "second" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxText("Correct.")]),
		]);
		const send = (input: unknown) => drainTurn(post(chat.id, input), opts =>
			createPracticeAgent({chatId:chat.id,chatStore,competencies:()=>[comp]}, {engine,messages:opts.messages}));
		await send({ type: "text", text: "Group theory" });
		await send({ type: "thinking", problemCallId: "original", text: "Where do I start?" });
		await send({ type: "thinking", problemCallId: "original", text: "The subgroup order divides p and exceeds one." });
		const messages = () => chatStore.getChat(chat.id)!.messages;
		assert.deepEqual(pendingRetest(messages())?.target, [comp.title]);
		await send({ type: "next" });
		assert.ok(calls.some(text => text.includes("fresh retest")));
		assert.equal(activeProblemOf(messages())?.toolCallId, "fresh");
		await send({ type: "thinking", problemCallId: "fresh", text: "Six, since every nonidentity element has order seven." });
		closeAllAppDbs();
		assert.equal(pendingRetest(messages()), undefined);
		const { inputAppends } = await import("../src/core/input-events.ts");
		assert.doesNotMatch(JSON.stringify(inputAppends({kind:"practice",messages:messages()},{type:"next"})),/fresh retest/);
		const entries = stores.learnerStore.readEvidence().filter(e => e.chatId === chat.id);
		assert.deepEqual(entries.map(e => e.competencyIds), [[comp.id], [comp.id]]);
		assert.deepEqual(entries.map(isIndependentUnassistedProof), [false, true]);
	});

	it("a working-trace submission keeps the problem active", async () => {
		const chat = createPracticeChat("Test: practice nudge");
		const { engine, calls } = scripted([
			() => fauxAssistantMessage([fauxToolCall("problem", POSE, { id: "call-p2" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxText("R0: reread the subgroup constraint.")]),
		]);
		const factory = practiceFactory(chat.id, engine);
		await drainTurn(post(chat.id, { type: "text", text: "go" }), factory);
		await drainTurn(post(chat.id, { type: "thinking", problemCallId: "call-p2", text: "stuck at the second step" }), factory);
		assert.ok(lastSaw(calls, "Your thinking:"), "the turn's prompt carries the thinking");
		// The problem is still active — a trace never concludes.
		assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages)?.toolCallId, "call-p2");
	});

	it("Esc dismissal marks silently; the next input rides the synthesized conclude pair", async () => {
		const chat = createPracticeChat("Test: practice dismiss");
		const { engine, calls } = scripted([
			() => fauxAssistantMessage([fauxToolCall("problem", POSE, { id: "call-p3" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxText("Dropped. Something else, then.")]),
		]);
		const factory = practiceFactory(chat.id, engine);
		await drainTurn(post(chat.id, { type: "text", text: "go" }), factory);

		// The silent dismissal route (the same POST the client's Esc takes).
		const dismissRoute = await import("../app/api/chats/[id]/dismiss/route.ts");
		const dismissRes = await dismissRoute.POST(
			new Request(`http://test/api/chats/${chat.id}/dismiss`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ input: { type: "dismiss-problem", problemCallId: "call-p3" } }),
			}),
			{ params: Promise.resolve({ id: chat.id }) },
		);
		assert.equal(dismissRes.status, 200);
		const marked = chatStore.getChat(chat.id)!.messages;
		assert.equal(activeProblemOf(marked), null, "the marker deactivates at Esc time");

		// The next plain input synthesizes the conclude pair ahead of itself.
		await drainTurn(post(chat.id, { type: "text", text: "something easier" }), factory);
		const msgs = chatStore.getChat(chat.id)!.messages;
		const synth = msgs.find(
			(m) => (m as ToolResultMessage).role === "toolResult" && (m as ToolResultMessage).toolName === "conclude",
		) as (LhMessage & ToolResultMessage) | undefined;
		assert.ok(synth, "the synthesized conclude result persisted");
		assert.ok(
			(synth.content[0] as { text: string }).text.includes(CONCLUDE_ACK_TEXT),
			"the pair carries the shared conclude ack text",
		);
		assert.ok(lastSaw(calls, "dismissed"), "the model saw the dismissed outcome");
	});
});

it("real practice route rejects stale approvals and persists a manual level beyond a hint", async () => {
	const { POST } = await import("../app/api/chats/[id]/practice/route.ts");
	const chat = createPracticeChat("Levels");
	chatStore.saveSettings(chat.id,{...chatStore.getChat(chat.id)?.settings,practice:{ count:5, difficulty:"Adaptive",source:"Mixed",formats:[] }});
	const {engine,calls} = scripted([
		() => fauxAssistantMessage([fauxToolCall("problem", {...POSE,difficulty:"Medium"}, {id:"level-pose"})],{stopReason:"toolUse"}),
		() => fauxAssistantMessage([fauxText("Think of a generating element.")]),
	]);
	const factory = practiceFactory(chat.id,engine);
	await drainTurn(post(chat.id,{type:"text",text:"groups"}),factory);
	const saved = () => chatStore.getChat(chat.id)!.messages;
	const action = (type:string,value?:string,after = saved().at(-1)?.id) => POST(new Request("http://localhost/practice",{
		method:"POST",body:JSON.stringify({type,value,after})}),{params:Promise.resolve({id:chat.id})});
	assert.equal((await action("rating","Too hard")).status,200);
	const proposal = saved().at(-1)!.id;
	assert.equal((await action("level","Hard")).status,200);
	assert.equal((await action("accept","Easy",proposal)).status,409);
	assert.equal((await action("accept","Easy")).status,400);
	await drainTurn(post(chat.id,{type:"practice-help",activity:"Hint",problemCallId:"level-pose"}),factory);
	assert.ok(lastSaw(calls,"[Practice help]"));
	assert.equal(activeProblemOf(saved())?.toolCallId,"level-pose");
	assert.equal((await action("return")).status,200);
	const {practiceProgress} = await import("../src/core/practice-progress.ts");
	assert.equal(practiceProgress(saved()).level,"Hard");
	assert.equal(practiceProgress(saved()).assisted,true);
});

it("invalid starts and missing sources create no orphan session",async()=>{
	const { POST } = await import("../app/api/chats/route.ts");
	const before = chatStore.listChats().length;
	for (const change of [{ count:0 },{ source:"Similar" },{source:"My materials"},{source:"Repeat mistakes"}]) {
		const response = await POST(new Request("http://localhost/api/chats",{method:"POST",
			body:JSON.stringify({kind:"practice",title:"test",practice:{count:5,difficulty:"Medium",formats:[],source:"New",...change},
				learningContext:{memoryDisabled:true}})}));
		assert.equal(response.status,400);
	}
	assert.equal(chatStore.listChats().length,before);
});

it("in-session source switch unblocks revoked materials/mistakes while active submissions still work", async () => {
	const { POST } = await import("../app/api/chats/[id]/practice/route.ts");
	const { handleChatInput } = await import("../src/server/chat-handler.ts");
	const chat = createPracticeChat("Revoked source");
	chatStore.saveSettings(chat.id, {
		...chatStore.getChat(chat.id)?.settings,
		practice: { count: 3, difficulty: "Medium", source: "My materials", formats: ["Material-based"] },
	});
	// New turn blocked with 409 when no library access exists.
	const blocked = await handleChatInput(chat.id, { type: "text", text: "Start" });
	assert.equal(blocked.status, 409);

	// Switching source to "New" via Practice options clears Material-based and unblocks the session.
	const switched = await POST(new Request("http://localhost/practice", {
		method: "POST",
		body: JSON.stringify({ type: "source", value: "New", after: undefined }),
	}), { params: Promise.resolve({ id: chat.id }) });
	assert.equal(switched.status, 200);
	const { engine } = scripted([
		() => fauxAssistantMessage([fauxToolCall("problem", { ...POSE, difficulty: "Medium", source: "New", format: "Calculation" }, { id: "p-unblocked" })], { stopReason: "toolUse" }),
		() => fauxAssistantMessage([fauxText("Good step.")]),
	]);
	const factory = practiceFactory(chat.id, engine);
	await drainTurn(post(chat.id, { type: "text", text: "Start" }), factory);
	assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages)?.toolCallId, "p-unblocked");

	// Even if source is switched back to My materials while p-unblocked is active, thinking submission still succeeds.
	const back = await POST(new Request("http://localhost/practice", {
		method: "POST",
		body: JSON.stringify({ type: "source", value: "My materials", after: chatStore.getChat(chat.id)!.messages.at(-1)?.id }),
	}), { params: Promise.resolve({ id: chat.id }) });
	assert.equal(back.status, 200);
	await drainTurn(post(chat.id, { type: "thinking", problemCallId: "p-unblocked", text: "My step" }), factory);
	assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages)?.toolCallId, "p-unblocked");
});

it("resuming parked Problem A synthesizes dismissal for Problem B and preserves A's statement; mid-problem nudges block solo step-up", async () => {
	const { POST } = await import("../app/api/chats/[id]/practice/route.ts");
	const dismissRoute = await import("../app/api/chats/[id]/dismiss/route.ts");
	const { practiceProgress } = await import("../src/core/practice-progress.ts");
	const chat = createPracticeChat("Park and nudge");
	const cfg = { count: 3, difficulty: "Adaptive" as const, source: "Mixed" as const, formats: [] };
	chatStore.saveSettings(chat.id, { ...chatStore.getChat(chat.id)?.settings, practice: cfg });
	const poseA = { ...POSE, statement: "Problem A statement", difficulty: "Medium", source: "Mixed" };
	const poseB = { ...POSE, statement: "Problem B statement", difficulty: "Medium", source: "Mixed" };
	const { engine } = scripted([
		() => fauxAssistantMessage([fauxToolCall("problem", poseA, { id: "call-A" })], { stopReason: "toolUse" }),
		() => fauxAssistantMessage([fauxToolCall("problem", poseB, { id: "call-B" })], { stopReason: "toolUse" }),
		() => fauxAssistantMessage([fauxText("Try factoring the first term.")]),
		() => fauxAssistantMessage([fauxToolCall("conclude", { outcome: "solved", rung: "R0", summary: "Done." }, { id: "c-A" })], { stopReason: "toolUse" }),
	]);
	const factory = practiceFactory(chat.id, engine);

	await drainTurn(post(chat.id, { type: "text", text: "go" }), factory);
	// Park A ("later")
	await dismissRoute.POST(new Request(`http://test/api/chats/${chat.id}/dismiss`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ input: { type: "dismiss-problem", problemCallId: "call-A", reason: "later" } }),
	}), { params: Promise.resolve({ id: chat.id }) });
	// Pose B, then dismiss B ("unclear")
	await drainTurn(post(chat.id, { type: "text", text: "next" }), factory);
	await dismissRoute.POST(new Request(`http://test/api/chats/${chat.id}/dismiss`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ input: { type: "dismiss-problem", problemCallId: "call-B", reason: "unclear" } }),
	}), { params: Promise.resolve({ id: chat.id }) });

	// Resume A: must synthesize conclude(dismissed) for B before A's resume marker, and restore A's statement.
	const saved = () => chatStore.getChat(chat.id)!.messages;
	const resumed = await POST(new Request("http://localhost/practice", {
		method: "POST",
		body: JSON.stringify({ type: "resume", value: "call-A", after: saved().at(-1)?.id }),
	}), { params: Promise.resolve({ id: chat.id }) });
	assert.equal(resumed.status, 200);
	const synthB = saved().find(m =>
		m.role === "assistant" && m.content.some(b => b.type === "toolCall" && b.name === "conclude" && b.arguments.outcome === "dismissed" && b.id.includes("call-B")),
	);
	assert.ok(synthB, "Problem B dismissal must be synthesized before resuming parked Problem A");
	assert.equal(activeProblemOf(saved())?.toolCallId, "call-A");

	// Mid-problem plain-text tutor nudge marks attempt non-solo so concluding with R0 does NOT propose stepping up.
	await drainTurn(post(chat.id, { type: "thinking", problemCallId: "call-A", text: "first try" }), factory);
	await drainTurn(post(chat.id, { type: "thinking", problemCallId: "call-A", text: "fixed" }), factory);
	const afterConclude = practiceProgress(saved(), cfg);
	assert.equal(afterConclude.proposal, undefined, "mid-problem tutor nudge must prevent false 'solved without hints' step-up proposal");
});
