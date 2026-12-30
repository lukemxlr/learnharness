import assert from "node:assert/strict";
import { test } from "node:test";
import * as events from "../src/core/input-events.ts";
import { inputAppends, openProblemsOf, parseChatInput, type LhMessage } from "../src/core/index.ts";

test("retrying a subset after lost acknowledgement keeps one attempt per unchanged answer", () => {
	const ids = ["a", "b", "c"];
	const messages: LhMessage[] = [{
		role: "assistant", id: "pose", timestamp: 1, api: "openai-responses", provider: "openai", model: "test",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "toolUse",
		content: ids.map(id => ({ type: "toolCall", id, name: "problem", arguments: { statement: id, modelSolution: id } })),
	}, ...ids.map(id => ({
		role: "toolResult" as const, id: "ack-" + id, toolCallId: id, toolName: "problem",
		content: [], details: null, isError: false, timestamp: 2,
	}))];
	const items = openProblemsOf(messages).map(p => ({
		problemCallId: p.toolCallId, occurrence: p.occurrence, text: "answer", attemptId: "draft-" + p.toolCallId,
	}));
	assert.equal(items.length, 3);
	const submit = (batchId: string, selected: unknown[]) => {
		const input = parseChatInput({ type: "thinking-batch", batchId, items: selected });
		const added = inputAppends({ kind: "practice", messages }, input);
		messages.push(...added);
		return added.length;
	};
	assert.equal(submit("first", items.slice(0, 2)), 2);
	const single = parseChatInput({ type: "thinking", ...items[1] });
	assert.deepEqual(inputAppends({ kind: "practice", messages }, single), []);
	assert.equal(events.isDuplicateThinking(messages, single), true);
	assert.equal(events.isDuplicateThinking(messages, parseChatInput({ type: "thinking-batch", batchId: "again", items: [items[1]] })), true);
	const revised = parseChatInput({ type: "thinking", ...items[0], text: "changed" });
	assert.equal(events.isDuplicateThinking(messages, revised), false);
	messages.push(...inputAppends({ kind: "practice", messages }, revised));
	assert.equal(submit("single-to-batch", [{ ...items[0], text: "changed" }]), 0);
	assert.equal(submit("subset", [items[1]]), 0);
	assert.equal(submit("mixed", items.slice(1)), 1);
	assert.equal(submit("edited", [{ ...items[1], text: "second try" }]), 1);
	assert.equal(submit("edited-retry", [{ ...items[1], text: "second try" }]), 0);
	assert.equal(submit("intentional", [{ ...items[1], text: "second try", attemptId: "fresh" }]), 1);
	assert.throws(() => submit("invalid", [{ ...items[1], attemptId: "bad key" }]), /attemptId/);
});
