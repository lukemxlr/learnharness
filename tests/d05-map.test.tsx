import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import type { RoadmapNode } from "../src/core/index.ts";

const modules = [{ id: "m", title: "First", order: 0 }, { id: "n", title: "Second", order: 1 }];
const nodes: RoadmapNode[] = Array.from({length: 100}, (_, i) => ({
	id: String(i), moduleId: i ? "n" : "m", title: "Topic " + i, description: "", operators: [],
	prerequisites: i ? [String(i - 1)] : [], competencyIds: ["skill" + i], estimatedMinutes: 10,
}));

async function mount(element: React.ReactElement) {
	const { window, document } = parseHTML("<!doctype html><html><body><main></main></body></html>");
	Object.assign(window, { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
	Object.assign(globalThis, { React, window, document, SVGElement: window.SVGElement, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.querySelector("main")!);
	await act(async () => root.render(element));
	return async (label: string) => {
		const button = [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") ?? b.textContent) === label);
		assert(button, label);
		await act(async () => button.click());
	};
}

it("keeps the comparison rationale with its own coach draft", async () => {
	const { PlanComparison } = await import("../components/exams/plan-coach.tsx");
	const { renderToStaticMarkup } = await import("react-dom/server");
	const scopeContract = {summary: "Original summary", includedTopics: [], excludedTopics: [], permittedAids: [], sourceAnchors: []};
	const a = {modules, nodes: nodes.slice(0, 1), scopeContract};
	const b = {...a, nodes: nodes.slice(0, 2)};
	const goal = {...a, coachMessages: [a,b].map((proposedPlan, i) => ({
		id: String(i), role: "assistant" as const, proposedPlan, content: "Reason " + i, at: "",
	}))};
	const show = (draft: typeof a) => renderToStaticMarkup(<PlanComparison goal={goal} draft={draft} />);
	assert.match(show(a), /Reason 0/);
	assert.doesNotMatch(show({...a, nodes: [{...nodes[0]!, title: "Edited"}]}), /Reason 1/);
	assert.match(show(b), /Reason 1/);
});

it("moves chapters and topics without changing prerequisites, source or competency links", async () => {
	const { ChapterOrder } = await import("../components/exams/chapter-order.tsx");
	const changes: unknown[] = [];
	const click = await mount(<ChapterOrder modules={modules} nodes={nodes} saving={false} onSave={patch => changes.push(patch)} />);
	await click("Move Second up");
	assert.deepEqual(changes.pop(), { modules: [{...modules[1], order: 0}, {...modules[0], order: 1}] });
	await click("Move Topic 1 down");
	assert.deepEqual(changes.pop(), { nodes: [nodes[0], nodes[2], nodes[1], ...nodes.slice(3)] });
	const move = document.querySelector<HTMLSelectElement>('[aria-label="Chapter for Topic 0"]');
	assert(move);
	await act(async () => {
		move.options[1]!.selected = true;
		move.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
	assert.deepEqual(changes.pop(), { nodes: [{...nodes[0], moduleId: "n"}, ...nodes.slice(1)] });
});

it("shows an optional prerequisite-first path, zooms and folds a large map", async () => {
	const { RoadmapGraph } = await import("../components/exams/roadmap-graph.tsx");
	const selected: string[] = [];
	const click = await mount(<RoadmapGraph nodes={[...nodes].reverse()} metaByNodeId={new Map([
		["0", {status: "consolidated", dueState: "none", moduleTitle: "First"}],
		["1", {status: "watchpoint", dueState: "none", moduleTitle: "Second"}],
	])} selectedNodeId={null} onSelectNode={id => selected.push(id)} expanded={false} onToggleExpand={() => {}} />);
	const topic = (id: string) => document.querySelector<HTMLElement>('[data-testid="plan-node-' + id + '"]');
	assert.doesNotMatch(topic("0")!.textContent!, /Step 1/);
	await click("Recommended path");
	assert.match(topic("0")!.textContent!, /Step 1/);
	assert.match(topic("99")!.textContent!, /Step 100/);
	await click("Zoom in");
	assert.match(document.body.textContent!, /125%/);
	await click("Hide Second");
	assert.equal(topic("99"), null);
	await click("Show Second");
	await click("Recommended path");
	assert.doesNotMatch(topic("99")!.textContent!, /Step 100/);
	await act(async () => { topic("99")!.dispatchEvent(new window.Event("click", {bubbles:true})); });
	assert.deepEqual(selected, ["99"]);
});

it("edits prerequisites without a graph and prevents cycles before saving", async () => {
	const { NodeInspector } = await import("../components/exams/node-inspector.tsx");
	const saved: RoadmapNode[] = [];
	const launches: unknown[] = [];
	const click = await mount(<NodeInspector node={nodes[1]!} allNodes={nodes} modules={modules} meta={undefined}
		competencies={[]} watchpoints={[]} launching={false} saving={false} onClose={() => {}}
		onLaunch={(mode, opts) => launches.push({mode, ...opts})} onSaveNode={async node => {saved.push(node);}} onDeleteNode={async () => {}} />);
	await click("Explain why Topic 1 needs Topic 0");
	assert.deepEqual(launches, [{
		mode: "teach", fresh: true,
		openingPrompt: 'How does "Topic 1" use "Topic 0"? Show a concrete example. If the prerequisite is unnecessary or uncertain, say so.',
	}]);
	await click("Edit prerequisites");
	await click("Add Topic 99");
	assert.match(document.querySelector('[role="alert"]')!.textContent!, /cycle/);
	assert.equal(saved.length, 0);
	await click("Remove Topic 0");
	await click("Save prerequisites");
	assert.deepEqual(saved, [{ ...nodes[1], prerequisites: [] }]);
});

it("keeps archived topic history readable without edit or launch actions", async () => {
	const { NodeInspector } = await import("../components/exams/node-inspector.tsx");
	await mount(<NodeInspector readOnly node={nodes[1]!} allNodes={nodes} modules={modules} meta={undefined}
		competencies={[]} watchpoints={[]} launching={false} saving={false} onClose={() => {}}
		onLaunch={() => {}} onSaveNode={async () => {}} onDeleteNode={async () => {}} />);
	assert.match(document.body.textContent!, /Topic 0/);
	assert.doesNotMatch(document.body.textContent!, /Edit|Learn Topic|Practice|Explain/);
});

it("keeps the archived list navigable without study actions", async () => {
	const { RoadmapStructure } = await import("../components/exams/roadmap-structure.tsx");
	const { renderToStaticMarkup } = await import("react-dom/server");
	const html = renderToStaticMarkup(<RoadmapStructure goalId="demo" nodes={nodes} modules={modules}
		metaByNodeId={new Map()} selectedNodeId={null} launchingNodeId={null} onSelectNode={() => {}} />);
	assert.match(html, /Builds on Topic 0/);
	assert.doesNotMatch(html, /Learn Topic/);
});

it("renders an empty map with no misleading recommended path", async () => {
	const { RoadmapGraph } = await import("../components/exams/roadmap-graph.tsx");
	await mount(<RoadmapGraph nodes={[]} metaByNodeId={new Map()} selectedNodeId={null}
		onSelectNode={() => {}} expanded={false} onToggleExpand={() => {}} />);
	assert.match(document.body.textContent!, /No visible topics/);
	assert.ok(document.querySelector("button[aria-pressed=false]:disabled"));
});
