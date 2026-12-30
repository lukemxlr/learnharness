import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { CURRENT_SETTINGS_VERSION, type UserSettings } from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

let root: Root | undefined;
let restore: (() => void) | undefined;
const originalFetch = globalThis.fetch;

const byTest = (id: string) => {
	const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	assert(element, `missing [data-testid="${id}"]`);
	return element;
};

async function setup(initialRecord: UserSettings = { version: CURRENT_SETTINGS_VERSION }) {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	(dom.document as unknown as Record<string, unknown>).oninput = null;
	const getSelection = () => ({ anchorNode: null, focusNode: null, anchorOffset: 0, focusOffset: 0 });
	Object.assign(dom.window, { getSelection });
	const globals = {
		React,
		window: dom.window,
		self: dom.window,
		document: dom.document,
		Node: dom.window.Node,
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		CustomEvent: dom.window.CustomEvent,
		getSelection,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restoreModal = installModalDom(dom);
	restore = () => {
		restoreModal();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};

	const { createRoot } = await import("react-dom/client");
	const { InteractionLayersProvider, useInteractionLayers } = await import("../components/interaction-layers.tsx");
	const { SettingsDialogProvider, useSettingsDialog } = await import("../components/settings/settings-dialog.tsx");

	let record: UserSettings = structuredClone(initialRecord);
	const writes: Array<{ section: string; body: Record<string, unknown>; trackRecent: string | null }> = [];

	globalThis.fetch = async (input, init) => {
		const url = String(input);
		if (url === "/api/settings" && (!init?.method || init.method === "GET")) {
			return Response.json({ settings: record });
		}
		if (url.startsWith("/api/settings/") && init?.method === "PUT") {
			const section = url.slice("/api/settings/".length);
			const body = JSON.parse(String(init.body)) as Record<string, unknown>;
			const headers = new Headers(init.headers);
			writes.push({ section, body, trackRecent: headers.get("x-lh-track-recent") });
			record = { ...record, [section]: body } as UserSettings;
			return Response.json({ settings: record });
		}
		if (url === "/api/keys") return Response.json({ keys: [], providers: [] });
		if (url === "/api/settings/prompts") return Response.json({ prober: [], teacher: [], practice: [] });
		if (url === "/api/models") return Response.json({ models: [], slots: {}, providers: [] });
		if (url === "/api/search") return Response.json({ available: false });
		return Response.json({});
	};

	let controller!: import("../components/interaction-layers.tsx").InteractionLayersController;
	let settings!: ReturnType<typeof useSettingsDialog>;

	function Harness() {
		controller = useInteractionLayers();
		settings = useSettingsDialog();
		return <div data-testid="app-shell">app</div>;
	}

	root = createRoot(document.querySelector("#root")!);
	return {
		writes,
		record: () => record,
		async mount() {
			await act(async () => {
				root!.render(
					<InteractionLayersProvider>
						<SettingsDialogProvider>
							<Harness />
						</SettingsDialogProvider>
					</InteractionLayersProvider>,
				);
			});
		},
		async open(section?: string, row?: string, targetId?: string) {
			await act(async () => settings.open(section, row, targetId));
		},
		async typeSearch(value: string) {
			const input = byTest("settings-search-input") as HTMLInputElement;
			await act(async () => {
				input.focus();
				const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set
					?? Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
				if (setter) setter.call(input, value);
				else input.value = value;
				input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
				input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
			});
		},
		async keyOnSearch(key: string) {
			const input = byTest("settings-search-input");
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key });
			await act(async () => {
				input.dispatchEvent(event);
			});
			return event;
		},
		async escapeGlobal() {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key: "Escape" });
			await act(async () => {
				controller.captureKeyDown(event as unknown as KeyboardEvent);
				document.dispatchEvent(event);
			});
			return event;
		},
		async click(el: HTMLElement) {
			await act(async () => {
				el.click();
			});
		},
	};
}

afterEach(async () => {
	await act(async () => root?.unmount());
	root = undefined;
	await new Promise((resolve) => setTimeout(resolve, 10));
	restore?.();
	restore = undefined;
	globalThis.fetch = originalFetch;
});

describe("C01 Settings discovery UI", () => {
	it("searches natural-language questions, jumps and expands nested sections without mutating any setting", async () => {
		const f = await setup();
		await f.mount();
		await f.open("general");

		await f.typeSearch("Wiederholungsintervall vor der Klausur");
		const results = byTest("settings-search-results");
		assert.ok(results.textContent?.includes("Pre-exam review cap (days)"));

		// Press Enter to jump directly to the nested interval option
		await f.keyOnSearch("Enter");
		assert.equal(document.querySelector('[data-testid="settings-search-results"]'), null);
		assert.equal(byTest("settings-nav-study").getAttribute("aria-current"), "true");
		// Nested "Customize exact review intervals" was automatically unfolded
		const row = byTest("learner-row-refresh-sprint");
		assert.equal(row.getAttribute("data-setting-highlighted"), "true");
		assert.equal(f.writes.length, 0, "searching and jumping must never mutate settings");
	});

	it("pins favorites, tracks recent changes, and resets a single modified setting to its default", async () => {
		const f = await setup({
			version: CURRENT_SETTINGS_VERSION,
			learner: { defaultPaperStyle: "lined", defaultExamTimerVisibility: "untimed" },
		});
		await f.mount();
		await f.open("study");

		// Pin exam timer as favorite
		await f.click(byTest("setting-fav-study.exam-timer"));
		assert.equal(byTest("setting-fav-study.exam-timer").getAttribute("aria-pressed"), "true");
		assert.deepEqual(f.record().general?.favoriteSettings, ["study.exam-timer"]);

		// Open Favorites quick-access panel and verify entry appears
		await f.click(byTest("settings-favorites-toggle"));
		const favList = byTest("settings-favorites-list");
		assert.ok(favList.textContent?.includes("Practice exam timer"));

		// Jump from Favorites back to Study -> Exam timer
		const favOpenBtn = favList.querySelector<HTMLButtonElement>('[data-testid="settings-result-study.exam-timer"] button')!;
		await f.click(favOpenBtn);
		assert.equal(byTest("row-default-exam-timer").getAttribute("data-setting-highlighted"), "true");

		// Reset ONLY exam timer to default; sibling paper style ("lined") stays untouched
		await f.click(byTest("setting-reset-study.exam-timer"));
		assert.equal(f.record().learner?.defaultPaperStyle, "lined");
		assert.equal(f.record().learner?.defaultExamTimerVisibility, undefined);
		assert.equal(f.writes.at(-1)?.trackRecent, "1");

		// Open Recent panel and verify exam timer change appears
		await f.click(byTest("settings-recent-toggle"));
		const recentList = byTest("settings-recent-list");
		assert.ok(recentList.textContent?.includes("Practice exam timer"));
	});

	it("clears non-empty search or quickView on first Escape from any focus, and closes Settings when empty", async () => {
		const f = await setup();
		await f.mount();
		await f.open("study");

		await f.typeSearch("Backup");
		assert.ok(byTest("settings-search-results"));

		// First Escape clears search without closing Settings
		await f.escapeGlobal();
		assert.equal((byTest("settings-search-input") as HTMLInputElement).value, "");
		assert.ok(byTest("settings-dialog"), "first Escape clears search without closing dialog");

		// Opening Favorites moves focus to the toggle button; Escape must still dismiss quickView first
		await f.click(byTest("settings-favorites-toggle"));
		assert.ok(byTest("settings-quick-access"));
		await f.escapeGlobal();
		assert.equal(document.querySelector('[data-testid="settings-quick-access"]'), null);
		assert.ok(byTest("settings-dialog"), "Escape from Favorites closes quickView before Settings");

		// Now with search and quickView both empty, Escape closes Settings cleanly
		await f.escapeGlobal();
		assert.equal(document.querySelector('[data-testid="settings-dialog"]'), null, "Escape with empty search/quickView closes dialog");
	});

	it("opens a deep-linked initialTarget once without looping or mutating settings", async () => {
		const f = await setup();
		await f.mount();
		await f.open("study", undefined, "appearance.prose-size");

		assert.equal(byTest("settings-nav-appearance").getAttribute("aria-current"), "true");
		assert.equal(byTest("row-prose-size").getAttribute("data-setting-highlighted"), "true");
		assert.equal(f.writes.length, 0);
	});
});
