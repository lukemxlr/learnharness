import assert from "node:assert/strict";
import { test } from "node:test";
import { lessonSections } from "../components/lesson-sections.ts";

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
