import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { LhMessage } from "../src/core/native-messages.ts";

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-interim-core-"));
process.env.LH_DATA_DIR = TEST_ROOT;
process.env.LH_AUTH_FILE = path.join(TEST_ROOT, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const {
	ChatInputError,
	INTERIM_CHECK_LABELS,
	newThinkingMessage,
	activeProblemOf,
	dismissAppends,
	inputAppends,
	interimCheckIntents,
	parseChatInput,
	practiceProgress,
	projectView,
	toLlmMessages,
} = await import("../src/core/index.ts");
const { SessionModel } = await import("../components/session-core.ts");
const { concludeTool, createPracticeGate } = await import("../src/agent/tools/practice.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
assert.equal(bootstrapProfileStorage(TEST_ROOT).ok, true);

const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { recordTurnEvidence } = await import("../src/server/learner-memory.ts");
const { stores } = await import("../src/server/stores.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

const TINY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
const PNG_IMG: ImageContent = { type: "image", mimeType: "image/png", data: TINY_PNG_B64 };

function posedPracticeMessages(problemCallId = "prob-1", messageId = "msg-pose-1"): LhMessage[] {
	return [
		{
			id: messageId,
			role: "assistant",
			api: "openai-responses",
			provider: "openai",
			model: "gpt-4o",
			content: [
				{
					type: "toolCall",
					id: problemCallId,
					name: "problem",
					arguments: {
						statement: "Factor x^2 - 9.",
						modelSolution: "(x - 3)(x + 3)",
						difficulty: "Medium",
						source: "New",
						format: "Calculation",
					},
				},
			],
			usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: 1000,
		},
		{
			id: "ack-" + messageId,
			role: "toolResult",
			toolCallId: problemCallId,
			toolName: "problem",
			content: [{ type: "text", text: "Problem posed." }],
			isError: false,
			timestamp: 1001,
		},
	];
}

function assistantText(id: string, text: string, stopReason: "stop" | "error" | "aborted" = "stop"): LhMessage {
	return {
		id,
		role: "assistant",
		api: "openai-responses",
		provider: "openai",
		model: "gpt-4o",
		content: text ? [{ type: "text", text }] : [],
		usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason,
		timestamp: 2000,
	};
}

describe("B06 interim-check core contract, gate, progress, and view", () => {
	const occurrence = { messageId: "msg-pose-1", contentIndex: 0, toolCallId: "prob-1", toolName: "problem" };

	it("validates interim-check inputs strictly and rejects malformed/unsafe payloads", () => {
		for (const intent of Object.keys(interimCheckIntents) as (keyof typeof interimCheckIntents)[]) {
			assert.ok(INTERIM_CHECK_LABELS[intent].length > 0);
			const parsed = parseChatInput({
				type: "interim-check",
				problemCallId: "prob-1",
				occurrence,
				intent,
				focusStep: "  Step 2: factor denominator  ",
				images: [PNG_IMG],
			});
			assert.equal(parsed.type, "interim-check");
			if (parsed.type === "interim-check") {
				assert.equal(parsed.intent, intent);
				assert.equal(parsed.focusStep, "Step 2: factor denominator");
				assert.equal(parsed.images.length, 1);
			}
		}

		// Missing images, invalid intent, unsafe MIME, missing occurrence, or overlong focusStep must throw ChatInputError.
		assert.throws(() => parseChatInput({ type: "interim-check", problemCallId: "prob-1", occurrence, intent: "check-work", images: [] }), ChatInputError);
		assert.throws(() => parseChatInput({ type: "interim-check", problemCallId: "prob-1", occurrence, intent: "auto-live", images: [PNG_IMG] }), ChatInputError);
		assert.throws(() => parseChatInput({ type: "interim-check", problemCallId: "prob-1", occurrence, intent: "hint", images: [{ type: "image", mimeType: "image/svg+xml", data: "PHN2Zz4=" }] }), ChatInputError);
		assert.throws(() => parseChatInput({ type: "interim-check", problemCallId: "prob-1", intent: "hint", images: [PNG_IMG] }), ChatInputError);
	});

	it("refuses non-practice sessions, inactive problems, and mismatched occurrences", () => {
		const messages = posedPracticeMessages();
		const validInput = parseChatInput({
			type: "interim-check",
			problemCallId: "prob-1",
			occurrence,
			intent: "explain-step",
			focusStep: "Line 3",
			images: [PNG_IMG],
		});

		assert.throws(() => inputAppends({ kind: "teach", messages }, validInput), ChatInputError);
		assert.throws(() => inputAppends({ kind: "practice", messages: [] }, validInput), ChatInputError);
		assert.throws(() => inputAppends({ kind: "practice", messages }, parseChatInput({
			type: "interim-check",
			problemCallId: "prob-1",
			occurrence: { ...occurrence, messageId: "wrong-msg" },
			intent: "hint",
			images: [PNG_IMG],
		})), ChatInputError);

		const appended = inputAppends({ kind: "practice", messages }, validInput);
		assert.equal(appended.length, 1);
		const marker = appended[0]!;
		assert.equal(marker.role, "custom");
		if (marker.role === "custom") {
			assert.equal(marker.customType, "practice-action");
			assert.match(marker.content, /Line 3/);
			assert.match(marker.content, /Keep the problem open/i);
		}
	});

	it("forwards sheet image to LLM, projects immutable InterimCheckCard, locks conclude during interim turn, and keeps dock unlocked afterwards", async () => {
		const base = posedPracticeMessages();
		const checkInput = parseChatInput({
			type: "interim-check",
			problemCallId: "prob-1",
			occurrence,
			intent: "direction",
			focusStep: "Step 1",
			images: [PNG_IMG],
		});
		const afterRequest = [...base, ...inputAppends({ kind: "practice", messages: base }, checkInput)];

		// LLM messages carry both text and PNG image block.
		const llm = toLlmMessages(afterRequest);
		const lastUser = llm.at(-1)!;
		assert.equal(lastUser.role, "user");
		assert.ok(Array.isArray(lastUser.content));
		assert.equal(lastUser.content.some(b => b.type === "image" && b.data === TINY_PNG_B64), true);

		// Gate blocks conclude during the interim-check turn so tutor cannot grade/close the problem.
		const gateDuring = createPracticeGate({
			chatId: "c1",
			chatStore: { getChat: () => ({ messages: afterRequest, kind: "practice" }) },
		});
		assert.equal(gateDuring.supportOnly, true);
		assert.equal(gateDuring.problemActive, true);
		const concludeAttempt = await concludeTool(gateDuring).execute("tc-c", {
			outcome: "solved",
			verdict: "Done",
			rung: "R0",
			missClass: null,
			retest: false,
		});
		assert.equal(concludeAttempt.isError, true);
		assert.equal(gateDuring.problemActive, true);

		// Failed/errored assistant reply must NOT record assisted=true and must NOT poison a subsequent solo solve.
		const afterFailed = [...afterRequest, assistantText("msg-err", "", "error")];
		const progFailed = practiceProgress(afterFailed);
		assert.equal(progFailed.assisted, false);
		assert.equal(progFailed.help, undefined);

		const afterFailedThenThinking = [
			...afterFailed,
			...inputAppends({ kind: "practice", messages: afterFailed }, parseChatInput({
				type: "thinking",
				problemCallId: "prob-1",
				text: "(x - 3)(x + 3)",
			})),
			assistantText("msg-after-think", "Nice work!"),
		];
		assert.equal(practiceProgress(afterFailedThenThinking).assisted, false, "failed interim check must not contaminate later solo turn");

		// Successful assistant reply records assisted=true while keeping help=undefined (dock stays editable/submittable).
		const afterSuccess = [...afterRequest, assistantText("msg-ok", "Your factoring direction looks good — check the sign.")];
		const progSuccess = practiceProgress(afterSuccess);
		assert.equal(progSuccess.assisted, true);
		assert.equal(progSuccess.help, undefined, "dock is not locked behind Back to problem");

		// Subsequent normal thinking submission has supportOnly=false so it can conclude normally.
		const afterNextThinking = [
			...afterSuccess,
			...inputAppends({ kind: "practice", messages: afterSuccess }, parseChatInput({
				type: "thinking",
				problemCallId: "prob-1",
				text: "(x - 3)(x + 3)",
			})),
		];
		const gateNext = createPracticeGate({
			chatId: "c1",
			chatStore: { getChat: () => ({ messages: afterNextThinking, kind: "practice" }) },
		});
		assert.equal(gateNext.supportOnly, false);

		// View projection emits immutable data-practice-interim-check part.
		const view = projectView(afterSuccess);
		const interimPart = view.flatMap(m => m.parts).find(p => p.type === "data-practice-interim-check");
		assert.ok(interimPart, "expected data-practice-interim-check part in transcript");
		const data = interimPart!.data as { intent: string; focusStep?: string; images: ImageContent[] };
		assert.equal(data.intent, "direction");
		assert.equal(data.focusStep, "Step 1");
		assert.equal(data.images[0]?.data, TINY_PNG_B64);
	});

	it("refuses non-vision models before write-ahead persistence and records learner-memory support only on successful interim replies", async () => {
		// 1. Non-vision model refusal before mutating the record.
		const nonVisionChat = stores.chatStore.createChat("B06 NonVision", "practice");
		stores.chatStore.saveSettings(nonVisionChat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		stores.chatStore.saveMessages(nonVisionChat.id, posedPracticeMessages());
		const res = await handleChatRequest(
			new Request("http://test/api/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					chatId: nonVisionChat.id,
					input: { type: "interim-check", problemCallId: "prob-1", occurrence, intent: "check-work", images: [PNG_IMG] },
				}),
			}),
		);
		assert.equal(res.status, 400);
		assert.equal(stores.chatStore.getChat(nonVisionChat.id)!.messages.length, 2, "no message persisted on non-vision refusal");

		// 2. Learner memory: successful interim check downgrades independent mastery (supported=true -> assisted), whereas failed interim check does not.
		const nowIso = new Date().toISOString();
		const comp = stores.learnerStore.upsertCompetency({
			id: "comp_b06_factor",
			subject: "Math",
			topic: "Algebra",
			title: "Factoring quadratics",
			aliases: [],
			goalIds: [],
			roadmapNodeIds: [],
			createdAt: nowIso,
			updatedAt: nowIso,
		});
		const poseWithTarget = (id: string, msgId: string): LhMessage[] => {
			const msgs = posedPracticeMessages(id, msgId);
			const call = (msgs[0] as Extract<LhMessage, { role: "assistant" }>).content[0] as { arguments: Record<string, unknown> };
			call.arguments.target = [comp.id];
			return msgs;
		};
		const concludePair = (id: string, msgId: string): LhMessage[] => [
			{
				id: msgId,
				role: "assistant",
				api: "openai-responses",
				provider: "openai",
				model: "gpt-4o",
				content: [{ type: "toolCall", id: `c-${id}`, name: "conclude", arguments: { outcome: "solved", verdict: "Correct.", rung: "R0", missClass: null, retest: false } }],
				usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 3000,
			},
			{
				id: `${msgId}-ack`,
				role: "toolResult",
				toolCallId: `c-${id}`,
				toolName: "conclude",
				content: [{ type: "text", text: "Concluded." }],
				isError: false,
				timestamp: 3001,
			},
		];

		// Chat A: successful interim check -> evidence must NOT be independent (hintsUsed > 0 / assisted).
		const chatA = stores.chatStore.createChat("B06 Assisted", "practice");
		const baseA = poseWithTarget("prob-a", "msg-pose-a");
		const occA = { messageId: "msg-pose-a", contentIndex: 0, toolCallId: "prob-a", toolName: "problem" };
		const msgsA: LhMessage[] = [
			...baseA,
			...inputAppends({ kind: "practice", messages: baseA }, parseChatInput({ type: "interim-check", problemCallId: "prob-a", occurrence: occA, intent: "hint", images: [PNG_IMG] })),
			assistantText("msg-hint-a", "Notice 9 is 3^2."),
			...inputAppends({ kind: "practice", messages: baseA }, parseChatInput({ type: "thinking", problemCallId: "prob-a", text: "(x-3)(x+3)" })),
			...concludePair("prob-a", "msg-conclude-a"),
		];
		stores.chatStore.saveMessages(chatA.id, msgsA);
		recordTurnEvidence(stores.chatStore.getChat(chatA.id)!);
		const evA = stores.learnerStore.readEvidence().find(e => e.chatId === chatA.id);
		assert.ok(evA, "expected evidence for concluded problem A");
		assert.equal(evA!.independence, "assisted", "successful interim check records assisted independence");
		assert.equal(evA!.original.outcome, "solved_with_hints", "successful interim check downgrades solved to solved_with_hints");
		assert.equal(evA!.original.rung, "R1", "successful interim check upgrades rung from R0 to R1");

		for (const [text, exact] of [["(x - 3)(x + 3)", true], ["Check the sign again.", false]] as const) {
			const worksheet = stores.chatStore.createChat("Worksheet feedback", "practice");
			const second = poseWithTarget("b", "pose-b");
			const pose = second[0] as Extract<LhMessage, { role: "assistant" }>;
			const call = pose.content[0]!;
			assert.ok(call.type === "toolCall");
			call.arguments.modelSolution = "different solution";
			stores.chatStore.saveMessages(worksheet.id, [
				...poseWithTarget("a", "pose-a"), ...second,
				newThinkingMessage("a", "partial"), newThinkingMessage("b", "draft"),
				assistantText("feedback", text),
				newThinkingMessage("b", "different solution"), ...concludePair("b", "close-b"),
				newThinkingMessage("a", "(x - 3)(x + 3)"), ...concludePair("a", "close-a"),
			]);
			recordTurnEvidence(stores.chatStore.getChat(worksheet.id)!);
			const entries = stores.learnerStore.readEvidence().filter(e => e.chatId === worksheet.id);
			const a = entries.find(e => e.toolCallId === "c-a");
			const b = entries.find(e => e.toolCallId === "c-b");
			assert.ok(a && b);
			if (exact) {
				assert.equal(a.original.rung, "R5");
				assert.equal(a.independence, "assisted");
				assert.equal(b.original.rung, "R0");
				assert.equal(b.independence, undefined);
			} else {
				assert.equal(a.independence, "uncertain");
				assert.equal(b.independence, "uncertain");
			}
		}
	});

	it("unlocks submissions on error, preserves support-only retry and credits completed help", async () => {
		const base = posedPracticeMessages("prob-retry", "msg-pose-retry");
		const occRetry = { messageId: "msg-pose-retry", contentIndex: 0, toolCallId: "prob-retry", toolName: "problem" };
		const req = inputAppends(
			{ kind: "practice", messages: base },
			parseChatInput({ type: "interim-check", problemCallId: "prob-retry", occurrence: occRetry, intent: "check-work", images: [PNG_IMG] }),
		);

		// 1. Retryable assistant(error) keeps supportOnly=true so Retry cannot conclude the problem.
		const afterError: LhMessage[] = [...base, ...req, assistantText("msg-err-retry", "", "error")];
		assert.equal(practiceProgress(afterError).assisted, false);
		assert.equal(practiceProgress(afterError).interimPending, false);
		const sibling = posedPracticeMessages("other", "other-pose");
		const worksheet = [...base, ...sibling, ...req, afterError.at(-1)!];
		const batch = inputAppends({ kind: "practice", messages: worksheet }, parseChatInput({
			type: "thinking-batch", batchId: "after-error",
			items: [{ problemCallId: "other", text: "answer", occurrence: {
				messageId: "other-pose", contentIndex: 0, toolCallId: "other", toolName: "problem",
			} }],
		}));
		const submitted = practiceProgress([...worksheet, ...batch]);
		assert.deepEqual(submitted.submittedOpenIds, ["other"]);
		assert.equal(submitted.interimRetry, false);
		const gateOnRetry = createPracticeGate({
			chatId: "c-retry",
			chatStore: { getChat: () => ({ messages: afterError, kind: "practice" }) },
		});
		assert.equal(gateOnRetry.supportOnly, true, "retry after failed interim check must still block conclude");

		// 2. Successful retry reply credits assisted=true and unlocks next turn.
		const afterRetrySuccess: LhMessage[] = [...afterError, assistantText("msg-retry-ok", "Step 1 looks good; check step 2.")];
		assert.equal(practiceProgress(afterRetrySuccess).assisted, true, "successful retry of interim check must record assisted=true");
		assert.equal(practiceProgress(afterRetrySuccess).interimPending, false);
		const gateAfterRetry = createPracticeGate({
			chatId: "c-retry",
			chatStore: { getChat: () => ({ messages: afterRetrySuccess, kind: "practice" }) },
		});
		assert.equal(gateAfterRetry.supportOnly, false);

		// 3. Learner memory also credits assisted independence when retry succeeds.
		const nowIso = new Date().toISOString();
		const compRetry = stores.learnerStore.upsertCompetency({
			id: "comp_b06_retry",
			subject: "Math",
			topic: "Algebra",
			title: "Retry interim check factoring",
			aliases: [],
			goalIds: [],
			roadmapNodeIds: [],
			createdAt: nowIso,
			updatedAt: nowIso,
		});
		const baseRetryMem = posedPracticeMessages("prob-retry-mem", "msg-pose-retry-mem");
		((baseRetryMem[0] as Extract<LhMessage, { role: "assistant" }>).content[0] as { arguments: Record<string, unknown> }).arguments.target = [compRetry.id];
		const occRetryMem = { messageId: "msg-pose-retry-mem", contentIndex: 0, toolCallId: "prob-retry-mem", toolName: "problem" };
		const chatRetry = stores.chatStore.createChat("B06 Retry Assisted", "practice");
		stores.chatStore.saveMessages(chatRetry.id, [
			...baseRetryMem,
			...inputAppends({ kind: "practice", messages: baseRetryMem }, parseChatInput({ type: "interim-check", problemCallId: "prob-retry-mem", occurrence: occRetryMem, intent: "check-work", images: [PNG_IMG] })),
			assistantText("msg-retry-mem-err", "", "error"),
			assistantText("msg-retry-mem-ok", "Watch the sign in step 2."),
			...inputAppends({ kind: "practice", messages: baseRetryMem }, parseChatInput({ type: "thinking", problemCallId: "prob-retry-mem", text: "(x-3)(x+3)" })),
			{
				id: "msg-conclude-retry-mem",
				role: "assistant",
				api: "openai-responses",
				provider: "openai",
				model: "gpt-4o",
				content: [{ type: "toolCall", id: "c-prob-retry-mem", name: "conclude", arguments: { outcome: "solved", verdict: "Correct.", rung: "R0", missClass: null, retest: false } }],
				usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 3000,
			},
			{
				id: "msg-conclude-retry-mem-ack",
				role: "toolResult",
				toolCallId: "c-prob-retry-mem",
				toolName: "conclude",
				content: [{ type: "text", text: "Concluded." }],
				isError: false,
				timestamp: 3001,
			},
		]);
		recordTurnEvidence(stores.chatStore.getChat(chatRetry.id)!);
		const evRetry = stores.learnerStore.readEvidence().find(e => e.chatId === chatRetry.id);
		assert.ok(evRetry);
		assert.equal(evRetry!.independence, "assisted", "successful retry must downgrade independence to assisted");

		// 4. Mid-turn read-only toolUse + toolResult keeps supportOnly=true until terminal stop.
		const afterToolUse: LhMessage[] = [
			...base,
			...req,
			{
				id: "msg-tu",
				role: "assistant",
				api: "openai-responses",
				provider: "openai",
				model: "gpt-4o",
				content: [
					{ type: "text", text: "Checking reference..." },
					{ type: "toolCall", id: "tc-graph-1", name: "read_graph", arguments: {} },
				],
				usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 2001,
			},
			{
				id: "msg-tr",
				role: "toolResult",
				toolCallId: "tc-graph-1",
				toolName: "read_graph",
				content: [{ type: "text", text: "Graph info" }],
				isError: false,
				timestamp: 2002,
			},
		];
		assert.equal(practiceProgress(afterToolUse).interimPending, true);
		assert.equal(
			createPracticeGate({ chatId: "c-tu", chatStore: { getChat: () => ({ messages: afterToolUse, kind: "practice" }) } }).supportOnly,
			true,
			"mid-turn continuation after toolResult must keep supportOnly=true",
		);

		// 5. Aborted turn or empty stop clears interimPending without marking assisted.
		const afterAbort: LhMessage[] = [...base, ...req, assistantText("msg-ab", "", "aborted")];
		assert.equal(practiceProgress(afterAbort).interimPending, false);
		assert.equal(practiceProgress(afterAbort).assisted, false);

		const afterEmptyStop: LhMessage[] = [...base, ...req, assistantText("msg-empty", "", "stop")];
		assert.equal(practiceProgress(afterEmptyStop).interimPending, false);
		assert.equal(practiceProgress(afterEmptyStop).assisted, false);

		// 6. Compaction clears interimPending without marking assisted.
		const afterCompact: LhMessage[] = [
			...afterError,
			{ id: "msg-compact", role: "custom", customType: "compaction", content: "Summary", details: {}, display: false, timestamp: 2500 },
		];
		assert.equal(practiceProgress(afterCompact).interimPending, false);
		assert.equal(practiceProgress(afterCompact).assisted, false);
	});

	it("rejects interim-check in preflight with 400 on active plugin problems and during active B04 help mode", async () => {
		// 1. Active plugin problem -> 400 in preflight (before any 503/model check or mutation).
		const pluginChat = stores.chatStore.createChat("B06 Plugin Problem", "practice");
		const pluginSnapshot = {
			protocolVersion: 1,
			pluginId: "coding-questions",
			typeId: "code",
			contractVersion: 1,
			label: "Code editor",
			problemId: "p-code-1",
			input: { statement: "Write a function", mode: "composition", modelSolution: "return 1;", payload: { starter: "" } },
			problemSchema: { type: "object", properties: { starter: { type: "string" } }, required: ["starter"], additionalProperties: false },
			submissionSchema: { type: "object", properties: { code: { type: "string" } }, required: ["code"], additionalProperties: false },
			requiresSubmissionRefinement: false,
			requiresProcessing: false,
		};
		const pluginMsgs: LhMessage[] = [
			{
				id: "msg-pp-1",
				role: "assistant",
				api: "openai-responses",
				provider: "openai",
				model: "gpt-4o",
				content: [{ type: "toolCall", id: "tc-pp-1", name: "coding_problem", arguments: { statement: "Write a function", mode: "composition", modelSolution: "return 1;", payload: { starter: "" } } }],
				usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 1000,
			},
			{
				id: "msg-pp-ack",
				role: "toolResult",
				toolCallId: "tc-pp-1",
				toolName: "coding_problem",
				content: [{ type: "text", text: "Posed" }],
				details: { pluginProblem: pluginSnapshot },
				isError: false,
				timestamp: 1001,
			},
		];
		assert.ok(activeProblemOf(pluginMsgs)?.pluginProblem, "fixture must represent an active plugin problem");
		assert.throws(() => inputAppends({ kind: "practice", messages: pluginMsgs }, { type: "worksheet-populate" }), /plugin/i);
		const { POST } = await import("../app/api/chats/[id]/practice/route.ts");
		for (const pluginFirst of [true, false]) {
			const first = pluginFirst ? pluginMsgs : posedPracticeMessages();
			const second = pluginFirst ? posedPracticeMessages() : pluginMsgs;
			const value = activeProblemOf(first)!.toolCallId;
			const history = [...first, ...dismissAppends({ messages: first }, { type: "dismiss-problem", problemCallId: value, reason: "later" }), ...second];
			const { id } = stores.chatStore.createChat("Plugin resume", "practice");
			stores.chatStore.saveSettings(id, { practice: { count: 3, difficulty: "Adaptive", source: "New", formats: ["Calculation"], viewMode: "worksheet" } });
			stores.chatStore.saveMessages(id, history);
			assert.ok(practiceProgress(history).parked.has(value));
			const res = await POST(new Request("http://test/practice", {
				method: "POST", body: JSON.stringify({ type: "resume", value, after: history.at(-1)!.id }),
			}), { params: Promise.resolve({ id }) });
			assert.equal(res.status, 400);
			assert.equal(stores.chatStore.getChat(id)!.messages.length, history.length);
		}
		stores.chatStore.saveMessages(pluginChat.id, pluginMsgs);
		const resPlugin = await handleChatRequest(
			new Request("http://test/api/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					chatId: pluginChat.id,
					input: {
						type: "interim-check",
						problemCallId: "tc-pp-1",
						occurrence: { messageId: "msg-pp-1", contentIndex: 0, toolCallId: "tc-pp-1", toolName: "coding_problem" },
						intent: "check-work",
						images: [PNG_IMG],
					},
				}),
			}),
		);
		assert.equal(resPlugin.status, 400, "plugin problem must return 400 in preflight before model checks");
		assert.equal(stores.chatStore.getChat(pluginChat.id)!.messages.length, 2);

		// 2. Active B04 help mode -> 400 in preflight with zero mutation.
		const helpChat = stores.chatStore.createChat("B06 Help Active", "practice");
		const baseHelp = posedPracticeMessages("prob-help", "msg-pose-help");
		const helpMsgs: LhMessage[] = [
			...baseHelp,
			...inputAppends({ kind: "practice", messages: baseHelp }, { type: "practice-help", activity: "Warm-up", problemCallId: "prob-help" }),
		];
		stores.chatStore.saveMessages(helpChat.id, helpMsgs);
		const resHelp = await handleChatRequest(
			new Request("http://test/api/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					chatId: helpChat.id,
					input: {
						type: "interim-check",
						problemCallId: "prob-help",
						occurrence: { messageId: "msg-pose-help", contentIndex: 0, toolCallId: "prob-help", toolName: "problem" },
						intent: "hint",
						images: [PNG_IMG],
					},
				}),
			}),
		);
		assert.equal(resHelp.status, 400, "interim check during active B04 help mode must return 400");
		assert.equal(stores.chatStore.getChat(helpChat.id)!.messages.length, helpMsgs.length);
	});

	it("SessionModel unwraps 400 JSON error for interim-check, reconciles read-only as image-bearing, and blocks interim-check on plugin problems", async () => {
		const base = posedPracticeMessages("prob-sm", "msg-pose-sm");
		const occSm = { messageId: "msg-pose-sm", contentIndex: 0, toolCallId: "prob-sm", toolName: "problem" };
		const calls: { url: string; method: string }[] = [];
		const model = new SessionModel({
			chatId: "sm-1",
			initialMessages: base,
			fetch: async (input, init) => {
				const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
				const method = init?.method ?? "GET";
				calls.push({ url, method });
				if (method === "POST" && url === "/api/chat") {
					return new Response(JSON.stringify({ error: "Selected model does not support images." }), {
						status: 400,
						headers: { "Content-Type": "application/json" },
					});
				}
				return new Response(JSON.stringify({ messages: base, turnInFlight: false }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			},
		});
		const accepted = await model.send({
			type: "interim-check",
			problemCallId: "prob-sm",
			occurrence: occSm,
			intent: "check-work",
			images: [PNG_IMG],
		});
		assert.equal(accepted, false);
		assert.equal(model.lastSendError, "Selected model does not support images.");
		assert.equal(model.getState().error?.message, "Selected model does not support images.");
		assert.equal(calls.some(c => c.method === "GET" && c.url.includes("/api/chats/sm-1")), true, "image-bearing refusal must trigger read-only record reconciliation");
		model.stop();
	});
});
