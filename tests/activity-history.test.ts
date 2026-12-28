import assert from "node:assert/strict";
import { test } from "node:test";
import { applyChatToActivityIndex, createEmptyActivityIndex, projectActivityInsights, rebuildActivityIndex } from "../src/core/activity/index-model.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import { activeProblemOf, concludedByDismissalPair } from "../src/core/native-messages.ts";

const now = new Date(2027, 0, 1, 12);
const timestamp = now.getTime();
function session(messages: unknown[]): ChatRecord {
	return {
		id: "practice", title: "Test", kind: "practice", learningContext: { subject: "Math" },
		createdAt: now.toISOString(), updatedAt: now.toISOString(), messages: messages as ChatRecord["messages"],
	};
}

function pair(id: string, name = "conclude", isError = false) {
	return [
		{ id: "m" + id, role: "assistant", timestamp, stopReason: "toolUse", content: [{
			type: "toolCall", id, name, arguments: name === "problem" ? { statement: "1+1?" } : { outcome: "solved" },
		}] },
		{ id: "r" + id, role: "toolResult", timestamp, toolName: name, toolCallId: id, isError, content: [] },
	] as const;
}

function solved(messages: unknown[]) {
	const chat = session(messages);
	const index = applyChatToActivityIndex(createEmptyActivityIndex(), chat);
	assert.deepEqual(index.days, rebuildActivityIndex({ chats: [chat] }).days);
	return projectActivityInsights({ index, now, rangeDays: 7, competencies: [], evidence: [], subjectFilter: "Math" }).summary.practiceSolved;
}

test("only the confirmed retry solves the open problem", () => {
	const failed = [...pair("p", "problem"), ...pair("x", "conclude", true)];
	const retried = [...failed, ...pair("y")];
	assert.equal(activeProblemOf(session(failed).messages)?.toolCallId, "p");
	assert.equal(activeProblemOf(session(retried).messages), null);
	assert.deepEqual([solved(failed), solved(retried)], [0, 1]);
});

test("dangling, mispaired, dismissed, failed and replayed conclusions", () => {
	const [call, receipt] = pair("x");
	const pose = pair("p", "problem");
	for (const tail of [
		[call], [receipt, call], [call, { ...receipt, toolName: "read" }],
		[call, { ...receipt, toolCallId: "other" }], [call, ...pair("another", "read"), receipt],
		[{ ...call, stopReason: "aborted" }, receipt], [{ ...call, stopReason: "error" }, receipt],
		concludedByDismissalPair("p"),
	]) assert.equal(solved([...pose, ...tail]), 0);
	assert.equal(solved([...pose, call, receipt, call, receipt]), 1);
	assert.equal(solved([...pose, call, receipt, ...pair("q", "problem"), ...pair("y")]), 2);
});

test("old transcripts without call IDs retain their practice totals", () => {
	const legacy = { role: "assistant", timestamp, content: [{ type: "toolCall", name: "conclude", arguments: { outcome: "solved" } }] };
	assert.equal(solved([legacy, legacy]), 2);
});
