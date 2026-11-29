import assert from "node:assert/strict";
import { test } from "node:test";
import { automaticSessionFields, applySessionMetadata } from "../src/server/session-metadata.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";

const chat: ChatRecord = {
	id: "session", title: "Teach me oxidation numbers", createdAt: "", updatedAt: "", messages: [],
	autoTitlePending: true,
};

test("only a selected plan topic or a manual topic locks automatic focus", () => {
	assert.deepEqual(automaticSessionFields(chat), { title: true, topic: true });
	assert.equal(automaticSessionFields({ ...chat, learningContext: { goalId: "g", subject: "Chemie" } }).topic, true);
	assert.equal(automaticSessionFields({ ...chat, learningContext: { goalId: "g", topic: "Redox", topicSource: "inferred" } }).topic, false);
	assert.equal(automaticSessionFields({ ...chat, learningContext: { goalId: "g", roadmapNodeId: "n", topic: "Redox" } }).topic, false);
	assert.equal(automaticSessionFields({ ...chat, learningContext: { topic: "Redox", topicSource: "inferred" } }).topic, true);
	assert.equal(automaticSessionFields({ ...chat, learningContext: { topicSource: "manual" } }).topic, false);
});

test("a model result respects edits that landed while it was running", () => {
	const manuallyEdited = { ...chat, autoTitlePending: undefined, title: "My title", learningContext: { topic: "My topic", topicSource: "manual" as const } };
	assert.deepEqual(applySessionMetadata(manuallyEdited, { title: "AI title", topic: "AI topic" }), {});
	assert.deepEqual(applySessionMetadata({ ...chat, learningContext: { goalId: "g", subject: "Chemie" } }, { title: "Oxidationszahlen", topic: "Oxidationszahlen" }), {
		title: "Oxidationszahlen",
		learningContext: { goalId: "g", subject: "Chemie", topic: "Oxidationszahlen", topicSource: "inferred" },
	});
});
