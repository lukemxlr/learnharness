import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import assert from "node:assert/strict";
import { it } from "node:test";
import type { RoadmapNode } from "../src/core/index.ts";
import type { RoadmapNodeDisplayMeta } from "../components/exams/roadmap-graph.tsx";

(globalThis as Record<string, unknown>).React = React;

it("keeps the recommended topic in its chapter, previews urgent work, and separates confident topics", async () => {
	const { RoadmapStructure } = await import("../components/exams/roadmap-structure.tsx");
	const nodes: RoadmapNode[] = Array.from({ length: 10 }, (_, i) => ({
		id: String(i), title: "Topic " + i, moduleId: "a", prerequisites: [], competencyIds: [],
		description: "", estimatedMinutes: 10, operators: [],
	}));
	const meta = new Map<string, RoadmapNodeDisplayMeta>([
		["7", { status: "consolidated", dueState: "refresh_due" }],
		["8", { status: "watchpoint", dueState: "none" }],
	]);
	const html = renderToStaticMarkup(<RoadmapStructure goalId="demo" nodes={nodes} modules={[]}
		metaByNodeId={meta} selectedNodeId={null} recommendedNodeId="9" launchingNodeId={null}
		onSelectNode={() => {}} onLaunchNode={() => {}} />);
	const { document } = parseHTML(html);
	const rows = Array.from(document.querySelectorAll("[data-topic-id]"), el => el.getAttribute("data-topic-id"));
	assert.deepEqual(rows.slice(0, 2), ["9", "8"]);
	assert.equal(rows.length, 3);
	assert.match(html, /Confident \(1\)/);
	assert.match(html, /Show all 9/);
});
