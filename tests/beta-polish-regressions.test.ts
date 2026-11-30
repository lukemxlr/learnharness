import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPastExamDate, reconcileNodesPreservingProgress } from "../src/server/goals.ts";
import type { RoadmapNode } from "../src/core/contracts/goals.ts";

function makeNode(overrides: Partial<RoadmapNode> & { id: string; title: string }): RoadmapNode {
	return {
		moduleId: "mod_1",
		description: `Study ${overrides.title}`,
		operators: ["explain"],
		prerequisites: [],
		competencyIds: [],
		estimatedMinutes: 25,
		...overrides,
	};
}

describe("exam date validation and study plan progress preservation", () => {
	it("rejects past dates while allowing today and future dates", () => {
		const refNow = new Date(2026, 10, 29, 12, 0, 0); // 2026-11-29 local
		assert.equal(isPastExamDate("2026-04-01", refNow), true);
		assert.equal(isPastExamDate("2026-11-28", refNow), true);
		assert.equal(isPastExamDate("2026-11-29", refNow), false);
		assert.equal(isPastExamDate("2026-12-01", refNow), false);
		assert.equal(isPastExamDate(undefined, refNow), false);
	});

	it("preserves existing node IDs, competencies, and remaps prerequisites on plan revision", () => {
		const existing: RoadmapNode[] = [
			makeNode({ id: "node_old_1", title: "Linux Basics", competencyIds: ["comp_linux"] }),
			makeNode({ id: "node_old_2", title: "Networking Fundamentals", competencyIds: ["comp_net"] }),
		];
		const incoming: RoadmapNode[] = [
			// Matched by title with new AI-generated ID
			makeNode({ id: "draft_1", title: "  linux basics  ", competencyIds: [] }),
			// Matched by exact ID even if renamed
			makeNode({ id: "node_old_2", title: "TCP/IP & Networking", competencyIds: ["comp_extra"], prerequisites: ["draft_1"] }),
			// Brand new topic depending on draft_1
			makeNode({ id: "draft_3", title: "Shell Scripting", prerequisites: ["draft_1", "node_old_2"] }),
		];

		const merged = reconcileNodesPreservingProgress(existing, incoming);
		assert.equal(merged[0]?.id, "node_old_1");
		assert.deepEqual(merged[0]?.competencyIds, ["comp_linux"]);

		assert.equal(merged[1]?.id, "node_old_2");
		assert.deepEqual(merged[1]?.competencyIds, ["comp_net", "comp_extra"]);
		assert.deepEqual(merged[1]?.prerequisites, ["node_old_1"]);

		assert.equal(merged[2]?.id, "draft_3");
		assert.deepEqual(merged[2]?.prerequisites, ["node_old_1", "node_old_2"]);
	});
});
