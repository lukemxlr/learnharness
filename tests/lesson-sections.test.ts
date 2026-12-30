import assert from "node:assert/strict";
import { test } from "node:test";
import { lessonSections } from "../components/lesson-sections.ts";

import { editLesson, lessonBrief, proposeLesson, sideLessonProposal } from "../src/core/lesson-plan.ts";

const tree = { version: 1, nodes: ["a", "b", "c"].map(id => ({ id, title: id })), edges: [] };
const check = (nodeId: string, sourceMessageId?: string, type = "tool-quiz") => ({ type, input: { nodeId }, sourceMessageId });

test("the position and outline put both prerequisites before the shared goal", () => {
	const lesson = lessonSections({ ...tree, edges: [{ from: "a", to: "b" }, { from: "c", to: "b" }] }, []);
	assert.deepEqual(lesson.nodes.map(node => node.id), ["a", "c", "b"]);
});

test("lesson outline follows tagged steps, keeping the first anchor across revisits", () => {
	const lesson = lessonSections(tree, [{ parts: [
		check("a", "first"), check("b", "second", "tool-explain"), check("a", "third"),
		check("deleted", "old"), check("c", "probe", "tool-probe"),
	] }]);
	assert.equal(lesson.current, "a");
	assert.deepEqual([...lesson.anchors], [["a", "first"], ["b", "second"]]);
});

test("no invented anchor before the first check or for missing source IDs", () => {
	assert.equal(lessonSections(tree, []).current, null);
	assert.equal(lessonSections(tree, [{ parts: [check("b")] }]).anchors.size, 0);
});

test("both teaching agents allow direct answers, practice keeps its own rules", async () => {
	const { composeInstructions } = await import("../src/agent/teacher-agent.ts");
	for (const agent of ["prober", "teacher"] as const) {
		assert.match(composeInstructions(agent), /answer it directly in the same turn/i);
	}
	assert.doesNotMatch(composeInstructions("practice"), /answer it directly in the same turn/i);
});

test("learner order can differ from dependencies without rewriting checks or losing the return point", () => {
	const initial = { ...tree, edges: [{ from: "a", to: "b" }] };
	const moved = editLesson(initial, { type: "up", id: "b", version: 1 });
	const skipped = editLesson(moved, { type: "skip", id: "a", version: 2 });
	const lesson = lessonSections(skipped, [{ parts: [check("b", "first")] }]);
	assert.deepEqual(lesson.nodes.map(n => n.id), ["b", "a", "c"]);
	assert.equal(lesson.current, "b");
	assert.equal(lesson.anchors.get("b"), "first");
	assert.equal(lesson.anchors.has("a"), false);
	assert.deepEqual(skipped.skipped, ["a"]);
	assert.equal(lessonSections(skipped, [{ parts: [check("a", "first")] }]).current, null);
	assert.deepEqual(skipped.edges, initial.edges);
	const resumed = editLesson(skipped, { type: "resume", id: "a", version: 3 });
	assert.deepEqual(resumed.skipped, []);
	const pending = proposeLesson(resumed, initial, "Review", 2);
	const changed = editLesson(pending, { type: "add", title: "Another example", version: pending.version });
	assert.equal(changed.proposal, undefined);
	assert.equal(changed.nodes.at(-1)?.title, "Another example");
	assert.throws(() => editLesson(changed, { type: "accept", version: pending.version }), /changed/);
});

test("a retried side answer proposes the original question after multiple failed replies", () => {
	const existing = { ...tree, skipped: ["a"], order: ["b", "a"] };
	const messages = [
		{ id: "q", role: "user" as const, text: "Why divide?", at: "" },
		{ id: "failed-1", role: "assistant" as const, text: "Partial…", error: "Request failed", at: "" },
		{ id: "failed-2", role: "assistant" as const, text: "", error: "Request failed again", at: "" },
		{ id: "retry", role: "assistant" as const, text: "Resolve a unit rate.", at: "" },
	];
	assert.throws(() => sideLessonProposal(existing, messages, "failed-1"), /completed explanation/);
	assert.throws(() => sideLessonProposal(existing, messages, "failed-2"), /completed explanation/);
	const pending = sideLessonProposal(existing, messages, "retry");
	const next = editLesson(pending, { type: "accept", version: pending.version });
	assert.match(lessonBrief(next), /"title":"Why divide\?"/);
	assert.match(lessonBrief(next), /"summary":"Resolve a unit rate\."/);
	assert.deepEqual(next.order?.slice(0, 2), ["b", "a"]);
});

test("a retried side answer binds to the nearest preceding question", () => {
	const messages = [
		{ id: "q1", role: "user" as const, text: "First question?", at: "" },
		{ id: "a1", role: "assistant" as const, text: "First answer.", at: "" },
		{ id: "q2", role: "user" as const, text: "Second question?", at: "" },
		{ id: "failed", role: "assistant" as const, text: "", error: "Request failed", at: "" },
		{ id: "retry", role: "assistant" as const, text: "Second answer.", at: "" },
	];
	const pending = sideLessonProposal(tree, messages, "retry");
	const next = editLesson(pending, { type: "accept", version: pending.version });
	assert.match(lessonBrief(next), /"title":"Second question\?"/);
	assert.doesNotMatch(lessonBrief(next), /First question\?/);
	assert.doesNotMatch(lessonBrief(next), /First answer\./);
});
