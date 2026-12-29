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
	inputAppends,
	interimCheckIntents,
	parseChatInput,
	practiceProgress,
	projectView,
	toLlmMessages,
} = await import("../src/core/index.ts");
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
			id: "msg-ack-1",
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
	});
});
