import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
	buildCompactionPrompt,
	compactionCutIndex,
	newUserMessage,
	serializeForSummary,
	type LhMessage,
} from "../src/core/index.ts";

const isolatedDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ws6-"));
process.env.LH_DATA_DIR = isolatedDataDir;
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(isolatedDataDir);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed (${boot.code}): ${boot.error}`);
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(isolatedDataDir, { recursive: true, force: true });
});

describe("WS-6 AI Loop Breaker, Language Consistency, Practice Compaction & Turn-1 Rebind", () => {
	it("aborts after 5 consecutive tool-error turns and resets streak on success", async () => {
		const { makeLoopSafetyBreaker } = await import("../src/agent/teacher-agent.ts");
		const breaker = makeLoopSafetyBreaker(5, 40);

		for (let i = 1; i <= 4; i++) {
			assert.equal(breaker({ toolResults: [{ isError: true }] }).stop, false, `error ${i} should still retry`);
		}
		// One clean tool result resets the consecutive error counter
		assert.equal(breaker({ toolResults: [{ isError: false }] }).stop, false);

		for (let i = 1; i <= 4; i++) {
			assert.equal(breaker({ toolResults: [{ isError: true }] }).stop, false);
		}
		const fifth = breaker({ toolResults: [{ isError: true }] });
		assert.equal(fifth.stop, true, "5th consecutive tool-error turn must trigger loop breaker");
		assert.match(fifth.reason ?? "", /5 consecutive tool-error/);
	});

	it("pins an active unconcluded practice problem inside the compaction retained tail, truncates huge toolCall args, and honors practice prompt kind", () => {
		const problemMsg = {
			id: "m_problem",
			role: "assistant",
			stopReason: "toolUse",
			timestamp: 2,
			content: [
				{
					type: "toolCall",
					id: "tc_prob_1",
					name: "problem",
					arguments: { statement: "Solve x^2 = 4", modelSolution: "S".repeat(5000) },
				},
			],
		} as unknown as LhMessage;

		const messages: LhMessage[] = [
			newUserMessage("Early turn"),
			problemMsg,
			{
				id: "r_problem",
				role: "toolResult",
				toolCallId: "tc_prob_1",
				toolName: "problem",
				content: [{ type: "text", text: "Acknowledged." }],
				isError: false,
				timestamp: 3,
			},
			newUserMessage("Attempt 1: " + "a".repeat(20_000)),
			newUserMessage("Attempt 2: " + "b".repeat(20_000)),
			newUserMessage("Attempt 3: " + "c".repeat(20_000)),
		];

		// Even with a tiny keepRecentTokens budget, the unconcluded `problem` message (index 1) MUST be kept!
		const cut = compactionCutIndex(messages, 1_000);
		assert.equal(cut, 1);

		// serializeForSummary must truncate huge toolCall arguments cleanly
		const serialized = serializeForSummary([problemMsg]);
		assert.ok(serialized.includes("…[truncated]"), "Oversized toolCall arguments must be truncated for summarizer");
		assert.ok(serialized.length < 2500);

		// buildCompactionPrompt must honor kind === "practice" and language preservation
		const practicePrompt = buildCompactionPrompt({
			spanText: serialized,
			planTreeText: null,
			kind: "practice",
		});
		assert.ok(practicePrompt.includes("## Problems & mastery outcomes"));
		assert.ok(practicePrompt.includes("Match the language used in the transcript"));
	});

	it("rebinds placeholder Turn-1 ad-hoc evidence to the inferred competency and archives the empty placeholder", async () => {
		const { stores } = await import("../src/server/stores.ts");
		const { getLearnerMemorySnapshot, rebindInferredChatEvidence, recordTurnEvidence } = await import(
			"../src/server/learner-memory.ts"
		);

		const chat = stores.chatStore.createChat("Untitled session", "practice");
		stores.chatStore.saveMessages(chat.id, [
			{
				id: "m1",
				role: "assistant",
				stopReason: "stop",
				timestamp: Date.parse("2026-11-20T10:00:00Z"),
				content: [
					{
						type: "toolCall",
						id: "conc_t1",
						name: "conclude",
						arguments: { outcome: "solved", rung: "R0", missClass: null, verdict: "Solved Klimadiagramm cleanly." },
					},
				],
			},
			{ id: "conc_t1-ack", role: "toolResult", toolCallId: "conc_t1", toolName: "conclude", isError: false, content: [], timestamp: Date.now() },
		] as any);

		recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
		const before = getLearnerMemorySnapshot();
		assert.equal(before.evidence.length, 1);
		const placeholderCompId = before.evidence[0]!.competencyIds[0]!;
		assert.equal(before.evidence[0]!.topic, "Untitled session");

		// Background metadata infers real topic
		const rebound = await rebindInferredChatEvidence(chat.id, "Erdkunde", "Klimadiagramme auswerten");
		assert.equal(rebound.reboundCount, 1);
		assert.notEqual(rebound.targetCompetencyId, placeholderCompId);

		const afterSnap = getLearnerMemorySnapshot();
		assert.equal(afterSnap.evidence[0]!.topic, "Klimadiagramme auswerten");
		assert.deepEqual(afterSnap.evidence[0]!.competencyIds, [rebound.targetCompetencyId]);
		assert.equal(
			afterSnap.competencies.some((c) => c.id === placeholderCompId),
			false,
			"Empty placeholder 'Untitled session' competency must be archived after rebind",
		);
	});

	it("removes hardcoded English-only prompt contradictions across core prompts and subagents", () => {
		const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
		const scopeArchitect = fs.readFileSync(path.join(root, "src/agent/subagents/scope-architect.ts"), "utf8");
		const curator = fs.readFileSync(path.join(root, "src/agent/subagents/memory-curator.ts"), "utf8");
		const voice = fs.readFileSync(path.join(root, "src/agent/prompts/shared/10-voice.md"), "utf8");
		assert.equal(scopeArchitect.includes("Use plain, friendly English."), false);
		assert.equal(scopeArchitect.includes("natural-English"), false);
		assert.equal(curator.includes("student-friendly English titles"), false);
		assert.ok(voice.includes("Match the learner's language"));
	});
});
