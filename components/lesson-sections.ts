import { teachingNodeId, type PlanTree } from "@/src/core";
import type { PopupMessage } from "./plan-block";
import { topoFor } from "./plan-layout";

export function lessonSections(tree: PlanTree, messages: readonly PopupMessage[]) {
	const ids = new Set(tree.nodes.map(node => node.id));
	const anchors = new Map<string, string>();
	let current: string | null = null;
	for (const message of messages) {
		let step: string | undefined;
		for (const part of message.parts) {
			if (part.type === "step-start") step = part.sourceMessageId;
			const node = teachingNodeId(part);
			if (!node || !ids.has(node)) continue;
			current = node;
			const source = part.sourceMessageId ?? step;
			if (source && !anchors.has(node)) anchors.set(node, source);
		}
	}
	const byId = new Map(tree.nodes.map(node => [node.id, node]));
	const nodes = topoFor(tree.nodes, tree.edges).order.map(node => byId.get(node.id)!);
	return { current, anchors, nodes };
}

// Use a visible block and its offset so reflow above it does not change the return point.
export function readingPoint(view: HTMLElement) {
	const top = view.getBoundingClientRect().top;
	const visible = (el: HTMLElement) => {
		const rect = el.getBoundingClientRect();
		return rect.bottom > top && rect.top < top + view.clientHeight;
	};
	// Avoid forcing layout of content-visibility:auto rows outside the viewport.
	let block: HTMLElement | undefined;
	for (const row of view.querySelectorAll<HTMLElement>("[data-lesson-row]")) {
		if (!visible(row)) continue;
		const blocks = row.querySelectorAll<HTMLElement>(".lh-source-passage :is(p, pre, li, h1, h2, h3, img, table, .katex-display)");
		block = Array.from(blocks).find(visible) ?? row;
		break;
	}
	const offset = block ? block.getBoundingClientRect().top - top : 0;
	const scrollTop = view.scrollTop;
	return () => {
		view.scrollTop = block && view.contains(block)
			? view.scrollTop + block.getBoundingClientRect().top - view.getBoundingClientRect().top - offset
			: scrollTop;
	};
}
