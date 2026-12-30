import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { LhMessage } from "../src/core/native-messages.ts";

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-b07-worksheet-core-"));
process.env.LH_DATA_DIR = TEST_ROOT;
process.env.LH_AUTH_FILE = path.join(TEST_ROOT, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const {
	ChatInputError,
	activeProblemOf,
	dismissAppends,
	inputAppends,
	modelSolutionForConclude,
	newThinkingMessage,
	openProblemsOf,
	parseChatInput,
	parsePracticeConfig,
	practiceProgress,
	problemInputForConclude,
} = await import("../src/core/index.ts");
const { concludeTool, createPracticeGate, problemTool } = await import("../src/agent/tools/practice.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
assert.equal(bootstrapProfileStorage(TEST_ROOT).ok, true);

const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { recordTurnEvidence } = await import("../src/server/learner-memory.ts");
const { stores } = await import("../src/server/stores.ts");
const { POST: practiceRoutePost } = await import("../app/api/chats/[id]/practice/route.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

const TINY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
const PNG_IMG: ImageContent = { type: "image", mimeType: "image/png", data: TINY_PNG_B64 };

const USAGE = {
	input: 10,
	output: 10,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 20,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function poseBatch(problems: Array<{ id: string; statement: string; solution: string; target?: string[]; difficulty?: string; replacesProblemCallId?: string }>, msgId = "msg-pose-batch"): LhMessage[] {
	const assistant: LhMessage = {
		id: msgId,
		role: "assistant",
		api: "openai-responses",
		provider: "openai",
		model: "gpt-4o",
		content: problems.map(p => ({
			type: "toolCall" as const,
			id: p.id,
			name: "problem",
			arguments: {
				statement: p.statement,
				modelSolution: p.solution,
				mode: "composition",
				difficulty: p.difficulty ?? "Medium",
				source: "New",
				format: "Calculation",
				...(p.target ? { target: p.target } : {}),
				...(p.replacesProblemCallId ? { replacesProblemCallId: p.replacesProblemCallId } : {}),
			},
		})),
		usage: USAGE,
		stopReason: "toolUse",
		timestamp: 1000,
	};
	const acks: LhMessage[] = problems.map((p, idx) => ({
		id: `${msgId}-ack-${idx}`,
		role: "toolResult",
		toolCallId: p.id,
		toolName: "problem",
		content: [{ type: "text", text: "Problem posed." }],
		details: p.replacesProblemCallId ? { replacesProblemCallId: p.replacesProblemCallId } : null,
		isError: false,
		timestamp: 1001 + idx,
	}));
	return [assistant, ...acks];
}

function concludeMessage(concludeId: string, problemCallId: string, outcome: "solved" | "solvedWithHints" | "movedOn" | "surrendered", msgId: string): LhMessage[] {
	return [
		{
			id: msgId,
			role: "assistant",
			api: "openai-responses",
			provider: "openai",
			model: "gpt-4o",
			content: [
				{
					type: "toolCall",
					id: concludeId,
					name: "conclude",
					arguments: {
						problemCallId,
						outcome,
						verdict: `Verdict for ${problemCallId}`,
						rung: outcome === "solved" ? "R0" : "R1",
						missClass: null,
						retest: false,
					},
				},
			],
			usage: USAGE,
			stopReason: "toolUse",
			timestamp: 3000,
		},
		{
			id: `${msgId}-ack`,
			role: "toolResult",
			toolCallId: concludeId,
			toolName: "conclude",
			content: [{ type: "text", text: "Concluded." }],
			details: { problemCallId },
			isError: false,
			timestamp: 3001,
		},
	];
}

describe("B07 multi-problem worksheet core model, gate, batch idempotency, and evidence", () => {
	it("parses optional viewMode in PracticeConfig while preserving legacy defaults", () => {
		const legacy = parsePracticeConfig({ count: 5, difficulty: "Adaptive", source: "Mixed", formats: [] });
		assert.equal(legacy.viewMode, undefined);

		const ws = parsePracticeConfig({ count: 4, difficulty: "Medium", source: "New", formats: ["Calculation"], viewMode: "worksheet" });
		assert.equal(ws.viewMode, "worksheet");

		const single = parsePracticeConfig({ count: 3, difficulty: "Adaptive", source: "Mixed", formats: [], viewMode: "single" });
		assert.equal(single.viewMode, "single");

		assert.throws(() => parsePracticeConfig({ count: 3, difficulty: "Adaptive", source: "Mixed", formats: [], viewMode: "grid" }));
	});

	it("tracks multiple open worksheet problems in pose order, allows free-order focus and targeted conclude, and rejects ambiguous or double conclude", async () => {
		const msgs = poseBatch([
			{ id: "p1", statement: "Solve x + 1 = 3", solution: "x = 2" },
			{ id: "p2", statement: "Solve 2x = 10", solution: "x = 5" },
			{ id: "p3", statement: "Solve x^2 = 16 (x > 0)", solution: "x = 4" },
		]);

		const open = openProblemsOf(msgs);
		assert.equal(open.length, 3);
		assert.deepEqual(open.map(o => o.toolCallId), ["p1", "p2", "p3"]);

		// Free order: focus p3 directly
		assert.equal(activeProblemOf(msgs, false, "p3")?.toolCallId, "p3");
		assert.equal(activeProblemOf(msgs, false, "p1")?.toolCallId, "p1");

		// Gate requires explicit problemCallId when >1 problem is open
		msgs.push(newThinkingMessage("p3", "x = 4"));
		const gate = createPracticeGate({
			chatId: "c-ws",
			chatStore: { getChat: () => ({ messages: msgs, kind: "practice", settings: { practice: { count: 3, difficulty: "Adaptive", source: "New", formats: ["Calculation"], viewMode: "worksheet" } } }) },
		});
		const ambiguous = await concludeTool(gate).execute("c-ambig", {
			outcome: "solved",
			verdict: "Done",
			rung: "R0",
			missClass: null,
			retest: false,
		});
		assert.equal(ambiguous.isError, true, "omitting problemCallId with >1 open problem must fail");

		// Conclude p3 out of order
		const ok3 = await concludeTool(gate).execute("c-p3", {
			problemCallId: "p3",
			outcome: "solved",
			verdict: "Correct x = 4",
			rung: "R0",
			missClass: null,
			retest: false,
		});
		assert.notEqual(ok3.isError, true);
		assert.deepEqual((ok3.details as { problemCallId?: string })?.problemCallId, "p3");
		const unsubmitted = { problemCallId: "p1", outcome: "solved", verdict: "Done", rung: "R0", missClass: null, retest: false } as const;
		assert.equal((await concludeTool(gate).execute("c-p1", unsubmitted)).isError, true, "p3's submission cannot grade p1");

		// Double conclude on p3 must be rejected
		const dup3 = await concludeTool(gate).execute("c-p3-dup", {
			problemCallId: "p3",
			outcome: "solved",
			verdict: "Again",
			rung: "R0",
			missClass: null,
			retest: false,
		});
		assert.equal(dup3.isError, true, "double-concluding p3 must be rejected");

		// Transcript folds resolve p3's exact modelSolution and keep p1, p2 open
		const afterConclude3 = [...msgs, ...concludeMessage("c-p3", "p3", "solved", "msg-c3")];
		const next = createPracticeGate({ chatId: "c-ws", chatStore: { getChat: () => ({ messages: afterConclude3 }) } });
		assert.equal((await concludeTool(next).execute("c-p1-next", unsubmitted)).isError, true, "p1 still has no answer next turn");
		assert.equal(modelSolutionForConclude(afterConclude3, "c-p3"), "x = 4");
		assert.equal(problemInputForConclude(afterConclude3, "c-p3")?.statement, "Solve x^2 = 16 (x > 0)");
		assert.deepEqual(openProblemsOf(afterConclude3).map(o => o.toolCallId), ["p1", "p2"]);

		const prog = practiceProgress(afterConclude3, { count: 3, difficulty: "Adaptive", source: "New", formats: ["Calculation"], viewMode: "worksheet" });
		assert.equal(prog.completed, 1);
		assert.equal(prog.openCount, 2);
		assert.equal(prog.items.find(i => i.problemCallId === "p3")?.status, "concluded");
		assert.equal(prog.items.find(i => i.problemCallId === "p1")?.status, "open");
	});

	it("keeps retests and stuck dismissals on the selected older task", async () => {
		const { pendingRetest } = await import("../src/core/native-messages.ts");
		const base = poseBatch([{ id: "a", statement: "Older", solution: "1", target: ["A"] }, { id: "b", statement: "Newest", solution: "2", target: ["B"] }]);
		const end = concludeMessage("end", "a", "solved", "msg-end");
		for (const m of end) if (m.role === "assistant") for (const b of m.content) if (b.type === "toolCall") b.arguments.retest = true;
		assert.equal(pendingRetest([...base, ...end])?.statement, "Older");
		assert.equal(pendingRetest([...base, { role: "custom", id: "stuck", timestamp: 4000, customType: "problem-dismissed", content: "", display: true, details: { reason: "stuck", problemCallId: "a" } }])?.statement, "Older");
	});

	it("protects started/drafted problems from adaptive replacement while allowing adaptive replacement of untouched open problems", async () => {
		const base = poseBatch([
			{ id: "p1", statement: "Problem 1", solution: "1", difficulty: "Easy" },
			{ id: "p2", statement: "Problem 2 (started)", solution: "2", difficulty: "Easy" },
			{ id: "p3", statement: "Problem 3 (untouched)", solution: "3", difficulty: "Easy" },
		]);
		const occ1 = openProblemsOf(base)[0]!.occurrence;
		const submitP1 = inputAppends(
			{ kind: "practice", messages: base },
			parseChatInput({
				type: "thinking",
				problemCallId: "p1",
				occurrence: occ1,
				text: "1",
				protectedProblemIds: ["p2"],
			}),
		);
		assert.match(JSON.stringify(submitP1.map(m => "content" in m && m.content)), /p1/);
		const populate = inputAppends({ kind: "practice", messages: base }, { type: "worksheet-populate", count: 1 });
		const loading = createPracticeGate({ chatId: "load", chatStore: { getChat: () => ({
			messages: [...base, ...populate], kind: "practice", settings: { practice: { count: 5, difficulty: "Adaptive", source: "New", formats: ["Calculation"] } },
		}) } });
		assert.equal(loading.allowAdaptiveReplace, false);
		const afterSub = [...base, ...submitP1, ...concludeMessage("c-p1", "p1", "solved", "msg-c1")];

		// Adaptive mode gate
		const adaptiveGate = createPracticeGate({
			chatId: "c-adapt",
			chatStore: { getChat: () => ({ messages: afterSub, kind: "practice", settings: { practice: { count: 3, difficulty: "Adaptive", source: "New", formats: ["Calculation"], viewMode: "worksheet" } } }) },
		});
		// Attempting to replace protected p2 must fail
		const rejectP2 = await problemTool(adaptiveGate).execute("p2-new", {
			statement: "Replacement for started P2",
			modelSolution: "2b",
			mode: "composition",
			difficulty: "Easy",
			source: "New",
			format: "Calculation",
			replacesProblemCallId: "p2",
		});
		assert.equal(rejectP2.isError, true, "protected/started problem must never be adaptively replaced");

		const replacement = {
			statement: "Alternative Problem 3",
			modelSolution: "3b",
			mode: "composition",
			source: "New",
			format: "Calculation",
			replacesProblemCallId: "p3",
		} as const;
		const harder = await problemTool(adaptiveGate).execute("p3-hard", { ...replacement, difficulty: "Hard" });
		assert.equal(harder.isError, true, "adaptive replacement cannot change level without consent");
		const okP3 = await problemTool(adaptiveGate).execute("p3-new", { ...replacement, difficulty: "Easy" });
		assert.notEqual(okP3.isError, true);
		assert.equal((okP3.details as { replacesProblemCallId?: string })?.replacesProblemCallId, "p3");

		const accepted: LhMessage = {
			role: "custom", id: "accept", timestamp: 4000, customType: "practice-action", display: false,
			content: "", details: { type: "accept", problemCallId: "p1" },
		};
		const approved = createPracticeGate({
			chatId: "c-adapt",
			chatStore: { getChat: () => ({ messages: [...afterSub, accepted], settings: { practice: adaptiveGate.config } }) },
		});
		assert.equal(approved.progress?.level, "Medium");
		assert.equal((await problemTool(approved).execute("p3-approved", { ...replacement, difficulty: "Medium" })).isError, undefined);

		// Fixed difficulty must reject adaptive replacement
		const fixedGate = createPracticeGate({
			chatId: "c-fixed",
			chatStore: { getChat: () => ({ messages: afterSub, kind: "practice", settings: { practice: { count: 3, difficulty: "Medium", source: "New", formats: ["Calculation"], viewMode: "worksheet" } } }) },
		});
		const rejectFixed = await problemTool(fixedGate).execute("p3-fixed", {
			statement: "Swap under fixed difficulty",
			modelSolution: "3c",
			mode: "composition",
			difficulty: "Medium",
			source: "New",
			format: "Calculation",
			replacesProblemCallId: "p3",
		});
		assert.equal(rejectFixed.isError, true, "fixed difficulty must block adaptive replacement of open problems");

		// Record fold marks adapted item cleanly and keeps p2 intact
		const afterAdapt = [
			...afterSub,
			...poseBatch([{ id: "p3-new", statement: replacement.statement, solution: "3b", difficulty: "Easy", replacesProblemCallId: "p3" }], "msg-pose-adapt"),
		];
		assert.deepEqual(openProblemsOf(afterAdapt).map(o => o.toolCallId), ["p2", "p3-new"]);
		const prog = practiceProgress(afterAdapt, { count: 3, difficulty: "Adaptive", source: "New", formats: ["Calculation"], viewMode: "worksheet" });
		assert.equal(prog.completed, 1, "adaptive replacement must not count as completed");
		assert.equal(prog.items.some(i => i.problemCallId === "p3"), false, "replaced untouched problem hidden from active list");
		assert.equal(prog.items.find(i => i.problemCallId === "p3-new")?.adapted, true);
	});

	it("handles thinking-batch idempotently across partial conclude, disconnect, and duplicate batchId, recording exact-once learner evidence", async () => {
		const nowIso = new Date().toISOString();
		const comp = stores.learnerStore.upsertCompetency({
			id: "comp_b07_batch",
			subject: "Math",
			topic: "Algebra",
			title: "Linear equations worksheet",
			aliases: [],
			goalIds: [],
			roadmapNodeIds: [],
			createdAt: nowIso,
			updatedAt: nowIso,
		});
		const base = poseBatch([
			{ id: "bp1", statement: "Solve a + 2 = 5", solution: "a = 3", target: [comp.id] },
			{ id: "bp2", statement: "Solve b + 4 = 9", solution: "b = 5", target: [comp.id] },
			{ id: "bp3", statement: "Solve c + 1 = 2", solution: "c = 1", target: [comp.id] },
		], "msg-pose-b");
		const [occ1, occ2] = openProblemsOf(base).map(o => o.occurrence);
		const batchInput = parseChatInput({
			type: "thinking-batch",
			batchId: "batch-abc-1",
			protectedProblemIds: ["bp3"],
			items: [
				{ problemCallId: "bp1", occurrence: occ1!, text: "a = 3", images: [PNG_IMG] },
				{ problemCallId: "bp2", occurrence: occ2!, text: "b = 5" },
			],
		});

		const firstAppends = inputAppends({ kind: "practice", messages: base }, batchInput);
		assert.equal(firstAppends.length, 2);

		// Duplicate POST with the SAME batchId after write-ahead appends 0 duplicate markers
		const afterWriteAhead = [...base, ...firstAppends];
		const retryAppends = inputAppends({ kind: "practice", messages: afterWriteAhead }, batchInput);
		assert.equal(retryAppends.length, 0, "duplicate batchId must not duplicate practice-thinking markers");

		// Simulate partial conclude: bp1 concluded, then stream errored before bp2
		const afterPartialFailure: LhMessage[] = [
			...afterWriteAhead,
			...concludeMessage("c-bp1", "bp1", "solved", "msg-c-bp1"),
			{
				id: "msg-err-mid",
				role: "assistant",
				api: "openai-responses",
				provider: "openai",
				model: "gpt-4o",
				content: [],
				usage: USAGE,
				stopReason: "error",
				timestamp: 3050,
			},
		];

		// Retry gate keeps bp1 blocked from re-conclude, preserves bp3 protection, and allows concluding bp2
		const retryGate = createPracticeGate({
			chatId: "c-batch",
			chatStore: { getChat: () => ({ messages: afterPartialFailure, kind: "practice", settings: { practice: { count: 3, difficulty: "Adaptive", source: "New", formats: ["Calculation"], viewMode: "worksheet" } } }) },
		});
		const dupBp1 = await concludeTool(retryGate).execute("c-bp1-again", {
			problemCallId: "bp1",
			outcome: "solved",
			verdict: "Duplicate",
			rung: "R0",
			missClass: null,
			retest: false,
		});
		assert.equal(dupBp1.isError, true, "already-concluded bp1 must be blocked on retry");
		const okBp2 = await concludeTool(retryGate).execute("c-bp2", {
			problemCallId: "bp2",
			outcome: "solved",
			verdict: "Correct b = 5",
			rung: "R0",
			missClass: null,
			retest: false,
		});
		assert.notEqual(okBp2.isError, true);

		// Evidence attribution records exactly ONE entry per concluded problem even if recordTurnEvidence runs repeatedly
		const chat = stores.chatStore.createChat("B07 Batch Evidence", "practice");
		const finalMsgs = [...afterPartialFailure, ...concludeMessage("c-bp2", "bp2", "solved", "msg-c-bp2")];
		stores.chatStore.saveMessages(chat.id, finalMsgs);
		recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
		recordTurnEvidence(stores.chatStore.getChat(chat.id)!);

		const ev = stores.learnerStore.readEvidence().filter(e => e.chatId === chat.id);
		assert.equal(ev.length, 2, "expected exactly 1 evidence row per concluded problem (bp1 and bp2)");
		assert.equal(ev.every(e => e.original.outcome === "solved" && e.original.rung === "R0"), true);

		// Re-sending the exact same already-concluded batchId to /api/chat settles cleanly with 0 new messages
		const settledRes = await handleChatRequest(
			new Request("http://test/api/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					chatId: chat.id,
					input: {
						type: "thinking-batch",
						batchId: "batch-abc-1",
						items: [
							{ problemCallId: "bp1", occurrence: occ1!, text: "a = 3" },
							{ problemCallId: "bp2", occurrence: occ2!, text: "b = 5" },
						],
					},
				}),
			}),
		);
		assert.equal(settledRes.status, 200);
		assert.equal(stores.chatStore.getChat(chat.id)!.messages.length, finalMsgs.length, "already-concluded batchId must append nothing");
	});

	it("persists silent view-mode toggles via /api/chats/[id]/practice and rejects invalid worksheet-populate/thinking-batch in preflight with 400", async () => {
		const chat = stores.chatStore.createChat("B07 View Toggle", "practice");
		const base = poseBatch([{ id: "vp1", statement: "Solve x = 1", solution: "1" }], "msg-pose-v");
		stores.chatStore.saveMessages(chat.id, base);
		stores.chatStore.saveSettings(chat.id, { practice: { count: 3, difficulty: "Adaptive", source: "New", formats: ["Calculation"] } });

		const toggleRes = await practiceRoutePost(
			new Request(`http://test/api/chats/${chat.id}/practice`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ type: "view-mode", value: "worksheet", after: base.at(-1)!.id }),
			}),
			{ params: Promise.resolve({ id: chat.id }) },
		);
		assert.equal(toggleRes.status, 200);
		const updated = stores.chatStore.getChat(chat.id)!;
		assert.equal(practiceProgress(updated.messages, updated.settings?.practice).viewMode, "worksheet");
		assert.equal(openProblemsOf(updated.messages).length, 1, "toggling view mode never spawns an extra problem");

		// Teaching chat rejects worksheet-populate and thinking-batch with 400 in preflight
		const teachChat = stores.chatStore.createChat("B07 Teach Reject");
		const popTeach = await handleChatRequest(
			new Request("http://test/api/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ chatId: teachChat.id, input: { type: "worksheet-populate" } }),
			}),
		);
		assert.equal(popTeach.status, 400);
		assert.equal(stores.chatStore.getChat(teachChat.id)!.messages.length, 0);

		// Active B04 help mode rejects thinking-batch and worksheet-populate with 400
		const helpChat = stores.chatStore.createChat("B07 Help Reject", "practice");
		const helpBase = [
			...base,
			...inputAppends({ kind: "practice", messages: base }, { type: "practice-help", activity: "Warm-up", problemCallId: "vp1" }),
		];
		stores.chatStore.saveMessages(helpChat.id, helpBase);
		const occV = openProblemsOf(base)[0]!.occurrence;
		const batchHelp = await handleChatRequest(
			new Request("http://test/api/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					chatId: helpChat.id,
					input: { type: "thinking-batch", batchId: "b-help", items: [{ problemCallId: "vp1", occurrence: occV, text: "1" }] },
				}),
			}),
		);
		assert.equal(batchHelp.status, 400);
		assert.equal(stores.chatStore.getChat(helpChat.id)!.messages.length, helpBase.length);

		// Malformed thinking-batch (duplicate problemCallIds or empty items) throws ChatInputError
		assert.throws(() => parseChatInput({ type: "thinking-batch", batchId: "b1", items: [] }), ChatInputError);
		assert.throws(() => parseChatInput({
			type: "thinking-batch",
			batchId: "b2",
			items: [
				{ problemCallId: "vp1", occurrence: occV, text: "a" },
				{ problemCallId: "vp1", occurrence: occV, text: "b" },
			],
		}), ChatInputError);
	});

	it("preserves sibling worksheet problems across parking/dismissal synthesis, enforces non-newest supportOnly/interim gates, honors formats allowlist, and rejects full worksheet-populate", async () => {
		const nowIso = new Date().toISOString();
		const comp = stores.learnerStore.upsertCompetency({
			id: "comp_b07_review_hardening",
			subject: "Math",
			topic: "Algebra",
			title: "Worksheet hardening",
			aliases: [],
			goalIds: [],
			roadmapNodeIds: [],
			createdAt: nowIso,
			updatedAt: nowIso,
		});
		const base = poseBatch([
			{ id: "hp1", statement: "Task 1", solution: "1", target: [comp.id] },
			{ id: "hp2", statement: "Task 2", solution: "2", target: [comp.id] },
			{ id: "hp3", statement: "Task 3", solution: "3", target: [comp.id] },
		], "msg-pose-h");
		const [occ1, occ2] = openProblemsOf(base).map(o => o.occurrence);

		// I1: dismissAppends can park non-newest problem hp1 directly
		const parkP1 = dismissAppends({ messages: base }, { type: "dismiss-problem", problemCallId: "hp1", reason: "later" });
		assert.equal(parkP1.length, 1);

		// C1: Park hp3, then submit hp1 (which prepends dismissalConclusion("hp3")).
		// Neither practiceProgress nor learner-memory may fall back to newestOpen() and destroy sibling hp2!
		const parkedP3 = [...base, ...dismissAppends({ messages: base }, { type: "dismiss-problem", problemCallId: "hp3", reason: "later" })];
		const parkedChat = stores.chatStore.createChat("B07 parked action", "practice");
		stores.chatStore.saveMessages(parkedChat.id, parkedP3);
		for (const type of ["rating", "return", "solution", "stuck"]) {
			const res = await practiceRoutePost(new Request("http://test/practice", {
				method: "POST", body: JSON.stringify({ type, value: "Too easy", problemCallId: "hp3", after: parkedP3.at(-1)!.id }),
			}), { params: Promise.resolve({ id: parkedChat.id }) });
			assert.equal(res.status, 400);
		}
		assert.equal(stores.chatStore.getChat(parkedChat.id)!.messages.length, parkedP3.length);
		const afterSubmitP1 = [
			...parkedP3,
			...inputAppends({ kind: "practice", messages: parkedP3 }, {
				type: "thinking",
				problemCallId: "hp1",
				occurrence: occ1!,
				text: "1",
			}),
		];
		const progAfterParkAndSubmit = practiceProgress(afterSubmitP1, { count: 3, difficulty: "Adaptive", source: "New", formats: ["Calculation"], viewMode: "worksheet" });
		assert.deepEqual(progAfterParkAndSubmit.openIds, ["hp1", "hp2"], "hp2 must remain open when hp3 dismissal synthesis replays");
		assert.equal(progAfterParkAndSubmit.parked.has("hp3"), true);

		// Submit and conclude hp2 -> hp2 evidence MUST be recorded cleanly (attempt was not wiped by hp3 dismissal!)
		const afterConcludeP2 = [
			...afterSubmitP1,
			...inputAppends({ kind: "practice", messages: afterSubmitP1 }, {
				type: "thinking",
				problemCallId: "hp2",
				occurrence: occ2!,
				text: "2",
			}),
			...concludeMessage("c-hp2", "hp2", "solved", "msg-c-hp2"),
		];
		const chatC1 = stores.chatStore.createChat("B07 C1 Sibling Preservation", "practice");
		stores.chatStore.saveMessages(chatC1.id, afterConcludeP2);
		recordTurnEvidence(stores.chatStore.getChat(chatC1.id)!);
		const evC1 = stores.learnerStore.readEvidence().filter(e => e.chatId === chatC1.id);
		assert.equal(evC1.length, 1);
		assert.equal(evC1[0]!.toolCallId, "c-hp2");
		assert.equal(evC1[0]!.original.outcome, "solved");

		// C2: B04 help or B06 interim-check on non-newest hp1 sets supportOnly=true, blocks conclude/adaptive replace, and rejects batch/populate with 400
		const helpOnP1 = [
			...base,
			...inputAppends({ kind: "practice", messages: base }, { type: "practice-help", activity: "Warm-up", problemCallId: "hp1" }),
		];
		const helpGate = createPracticeGate({
			chatId: "c-help-p1",
			chatStore: { getChat: () => ({ messages: helpOnP1, kind: "practice", settings: { practice: { count: 3, difficulty: "Adaptive", source: "New", formats: ["Calculation"], viewMode: "worksheet" } } }) },
		});
		assert.equal(helpGate.supportOnly, true);
		assert.equal(helpGate.allowAdaptiveReplace, false);
		const blockedConclude = await concludeTool(helpGate).execute("c-blk", {
			problemCallId: "hp3",
			outcome: "solved",
			verdict: "Should fail",
			rung: "R0",
			missClass: null,
			retest: false,
		});
		assert.equal(blockedConclude.isError, true);

		const interimOnP1 = [
			...base,
			...inputAppends({ kind: "practice", messages: base }, {
				type: "interim-check",
				problemCallId: "hp1",
				occurrence: occ1!,
				intent: "hint",
				images: [PNG_IMG],
			}),
		];
		const interimProg = practiceProgress(interimOnP1, { count: 3, difficulty: "Adaptive", source: "New", formats: ["Calculation"], viewMode: "worksheet" });
		assert.equal(interimProg.interimPending, true, "interimPending must be true even when non-newest problem hp1 has an active interim check");
		const interimGate = createPracticeGate({
			chatId: "c-interim-p1",
			chatStore: { getChat: () => ({ messages: interimOnP1, kind: "practice", settings: { practice: { count: 3, difficulty: "Adaptive", source: "New", formats: ["Calculation"], viewMode: "worksheet" } } }) },
		});
		assert.equal(interimGate.supportOnly, true);
		assert.equal(interimGate.allowAdaptiveReplace, false);

		const chatC2 = stores.chatStore.createChat("B07 C2 Non-Newest Help", "practice");
		stores.chatStore.saveMessages(chatC2.id, helpOnP1);
		stores.chatStore.saveSettings(chatC2.id, { practice: { count: 5, difficulty: "Adaptive", source: "New", formats: ["Calculation"], viewMode: "worksheet" } });
		const batchDuringP1Help = await handleChatRequest(
			new Request("http://test/api/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					chatId: chatC2.id,
					input: { type: "thinking-batch", batchId: "b-c2", items: [{ problemCallId: "hp2", occurrence: occ2!, text: "2" }] },
				}),
			}),
		);
		assert.equal(batchDuringP1Help.status, 400);

		// I3: formats allowlist enforced during both worksheet population AND adaptive replacement
		const formatGate = createPracticeGate({
			chatId: "c-fmt",
			chatStore: { getChat: () => ({ messages: base, kind: "practice", settings: { practice: { count: 5, difficulty: "Adaptive", source: "New", formats: ["Calculation", "Transfer"], viewMode: "worksheet" } } }) },
		});
		const badFormatAdapt = await problemTool(formatGate).execute("hp3-bad-fmt", {
			statement: "Wrong format",
			modelSolution: "A",
			mode: "recall",
			difficulty: "Medium",
			source: "New",
			format: "Single choice",
			choices: ["A", "B"],
			replacesProblemCallId: "hp3",
		});
		assert.equal(badFormatAdapt.isError, true, "adaptive replacement must honor configured formats allowlist");

		// I4: worksheet-populate rejected with 400 when no remaining slots exist (completed + openCount >= goal)
		const fullChat = stores.chatStore.createChat("B07 Full Worksheet", "practice");
		stores.chatStore.saveMessages(fullChat.id, base);
		stores.chatStore.saveSettings(fullChat.id, { practice: { count: 3, difficulty: "Adaptive", source: "New", formats: ["Calculation"], viewMode: "worksheet" } });
		const fullPopRes = await handleChatRequest(
			new Request("http://test/api/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ chatId: fullChat.id, input: { type: "worksheet-populate", count: 1 } }),
			}),
		);
		assert.equal(fullPopRes.status, 400);
		assert.equal(stores.chatStore.getChat(fullChat.id)!.messages.length, base.length);
	});
});
