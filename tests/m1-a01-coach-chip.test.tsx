import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { parseHTML } from "linkedom";
import type { LearningGoal } from "../src/core/contracts/goals.ts";

let cleanupDom: (() => Promise<void>) | undefined;
afterEach(async () => {
	await cleanupDom?.();
	cleanupDom = undefined;
});

// Same DOM setup as tests/v082-coach-material-overview.test.tsx (panel mount requirements).
async function setupDom() {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	let active: Element = doc.body;
	Object.defineProperty(doc, "activeElement", { get: () => active, configurable: true });
	const selection = {
		anchorNode: null as Node | null,
		anchorOffset: 0,
		focusNode: null as Node | null,
		focusOffset: 0,
		setBaseAndExtent(anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) {
			Object.assign(this, { anchorNode, anchorOffset, focusNode, focusOffset });
		},
	};
	Object.assign(doc, { getSelection: () => selection, oninput: null });
	win.HTMLElement.prototype.focus = function () { active = this; };
	win.HTMLElement.prototype.scrollIntoView = () => {};
	win.HTMLElement.prototype.getBoundingClientRect = () => ({
		x: 200, y: 600, left: 200, right: 240, top: 600, bottom: 640, width: 40, height: 40, toJSON() {},
	});
	const storage = new Map<string, string>();
	const storageImpl = {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => storage.set(k, v),
		removeItem: (k: string) => storage.delete(k),
		clear: () => storage.clear(),
	};
	Object.defineProperty(win, "sessionStorage", { configurable: true, value: storageImpl });
	Object.defineProperty(win, "localStorage", { configurable: true, value: storageImpl });
	Object.defineProperty(win, "location", {
		configurable: true,
		value: { search: "", pathname: "/exams/goal_a01_chip", href: "http://localhost/exams/goal_a01_chip" },
	});
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, next] of Object.entries({
		React, window: win, document: doc, Node: win.Node, HTMLElement: win.HTMLElement, Element: win.Element,
		Event: win.Event, CustomEvent: win.CustomEvent, sessionStorage: storageImpl, localStorage: storageImpl,
		requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 0; },
		cancelAnimationFrame: () => {}, IS_REACT_ACT_ENVIRONMENT: true, innerWidth: 1200, innerHeight: 800,
	})) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: next });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(doc.getElementById("root")!);
	cleanupDom = async () => {
		await act(async () => { root.unmount(); });
		for (const [name, desc] of previous) {
			if (desc) Object.defineProperty(globalThis, name, desc);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
	return { win, doc, root };
}

const goal: LearningGoal = {
	id: "goal_a01_chip",
	kind: "learning_goal",
	title: "Chemistry Plan",
	subject: "Chemistry",
	status: "active",
	materials: [],
	libraryRefs: [
		{ id: "lib_f_present1", kind: "file", labelSnapshot: "here.md" },
		{ id: "lib_f_gone00001", kind: "file", labelSnapshot: "Course/gone.md" },
	],
	scopeContract: { summary: "Chemistry scope", includedTopics: [], excludedTopics: [], permittedAids: [], sourceAnchors: [] },
	modules: [], nodes: [], architectRounds: [], advisoryPivots: [], linkedSessionIds: [], linkedExamSimIds: [],
	createdAt: "2026-12-12T08:00:00.000Z", updatedAt: "2026-12-12T08:00:00.000Z",
};

it("A01 W2: coach chips mark refs whose library entry was deleted, and keep present ones plain", async () => {
	const { doc, root } = await setupDom();
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url === "/api/library") {
			return new Response(JSON.stringify({
				entries: [{
					id: "lib_f_present1", kind: "file", parentId: null, name: "here.md", relPath: "here.md",
					createdAt: "2026-12-12T08:00:00.000Z", updatedAt: "2026-12-12T08:00:00.000Z",
				}],
				totalFiles: 1, totalFolders: 0, totalBytes: 3, quotaBytes: 1000,
			}), { status: 200 });
		}
		if (url === "/api/models") return new Response(JSON.stringify({ models: [] }), { status: 200 });
		return new Response(JSON.stringify({}), { status: 200 });
	}) as typeof fetch;
	try {
		const { ScopeArchitectPanel } = await import("../components/exams/scope-architect-panel.tsx");
		const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
		await act(async () => {
			root.render(
				<InteractionLayersProvider>
					<ScopeArchitectPanel goal={goal} onUpdated={() => {}} />
				</InteractionLayersProvider>,
			);
		});
		await act(async () => {});
		const chips = [...doc.querySelectorAll('[data-testid="coach-library-ref-chip"]')].map((el) => el.textContent ?? "");
		assert.equal(chips.length, 2, `expected 2 library chips, got: ${chips.join(" | ")}`);
		assert.ok(chips.some((c) => c.includes("here.md") && c.includes("(Library)") && !c.includes("removed")), `present ref stays plain: ${chips.join(" | ")}`);
		assert.ok(chips.some((c) => c.includes("gone.md") && c.includes("(removed from Library)")), `deleted ref is marked: ${chips.join(" | ")}`);

		globalThis.fetch = async () => new Response(null, { status: 503 });
		const changed = { ...goal, libraryRefs: [{ id: "lib_f_new00001", kind: "file" as const, labelSnapshot: "new.md" }] };
		await act(async () => {
			root.render(<InteractionLayersProvider><ScopeArchitectPanel goal={changed} onUpdated={() => {}} /></InteractionLayersProvider>);
		});
		const chip = doc.querySelector('[data-testid="coach-library-ref-chip"]')?.textContent ?? "";
		assert.match(chip, /new.md/);
		assert.doesNotMatch(chip, /removed/);
	} finally {
		globalThis.fetch = originalFetch;
	}
});
