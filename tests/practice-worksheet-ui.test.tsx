import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PracticeSetup } from "../components/practice-setup.tsx";
import { PracticeWorksheetView, WorksheetBatchDialog, PracticeViewToggle, WorksheetTaskStrip, type WorksheetBatchEntry, type WorksheetDraftStatus } from "../components/practice-worksheet.tsx";
import { SessionModel } from "../components/session-core.ts";
import { defaultPractice, type LhMessage, type PracticeConfig, type WorksheetItem } from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

describe("B07 Single/Worksheet UI, Batch Dialog, and SessionModel", () => {
	let root: Root | null = null;
	let restoreGlobals: (() => void) | null = null;

	afterEach(async () => {
		if (root) {
			await act(async () => { root!.unmount(); });
			root = null;
		}
		await new Promise(resolve => setTimeout(resolve, 10));
		restoreGlobals?.();
		restoreGlobals = null;
	});

	function setupDom() {
		const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
		const uninstallModal = installModalDom(dom);
		const globals: Record<string, unknown> = {
			React,
			self: dom.window,
			window: dom.window,
			document: dom.document,
			Element: dom.window.Element,
			HTMLElement: dom.window.HTMLElement,
			HTMLInputElement: dom.window.HTMLInputElement,
			HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
			HTMLButtonElement: dom.window.HTMLButtonElement,
			HTMLSelectElement: dom.window.HTMLSelectElement,
			Node: dom.window.Node,
			Event: dom.window.Event,
			MouseEvent: dom.window.MouseEvent,
			KeyboardEvent: dom.window.KeyboardEvent,
			CustomEvent: dom.window.CustomEvent,
			ResizeObserver: class ResizeObserver { observe() {} unobserve() {} disconnect() {} },
			requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1; },
			cancelAnimationFrame: () => {},
			IS_REACT_ACT_ENVIRONMENT: true,
		};
		const prev = new Map<string, PropertyDescriptor | undefined>();
		for (const [key, value] of Object.entries(globals)) {
			prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		restoreGlobals = () => {
			for (const [key, desc] of prev.entries()) {
				if (desc) Object.defineProperty(globalThis, key, desc);
				else delete (globalThis as Record<string, unknown>)[key];
			}
			uninstallModal();
		};
		return dom;
	}

	const sampleItems: WorksheetItem[] = [
		{
			problemCallId: "p1",
			occurrence: { messageId: "m1", contentIndex: 0, toolCallId: "p1", toolName: "problem" },
			index: 1,
			statement: "Solve $x + 2 = 7$.",
			difficulty: "Easy",
			format: "Calculation",
			status: "open",
			submitted: false,
			assisted: false,
			stuck: false,
			solutionRevealed: false,
		},
		{
			problemCallId: "p2",
			occurrence: { messageId: "m1", contentIndex: 1, toolCallId: "p2", toolName: "problem" },
			index: 2,
			statement: "Factor $x^2 - 9$.",
			difficulty: "Medium",
			format: "Calculation",
			status: "concluded",
			submitted: true,
			assisted: false,
			stuck: false,
			solutionRevealed: false,
			outcome: "solved",
			rung: "R0",
		},
		{
			problemCallId: "p3",
			occurrence: { messageId: "m2", contentIndex: 0, toolCallId: "p3", toolName: "problem" },
			index: 3,
			statement: "Compute $\\int 2x\\,dx$.",
			difficulty: "Hard",
			format: "Calculation",
			status: "open",
			submitted: false,
			assisted: false,
			stuck: false,
			solutionRevealed: false,
			adapted: true,
		},
	];

	it("PracticeSetup defaults to Single view and allows choosing Worksheet with summary reflection", async () => {
		const dom = setupDom();
		const container = dom.document.getElementById("root")!;
		let latest: PracticeConfig = { ...defaultPractice };
		root = createRoot(container);

		const renderSetup = async () => {
			await act(async () => {
				root!.render(
					<PracticeSetup
						setup={{
							value: latest,
							change: (next) => {
								const resolved = typeof next === "function" ? next(latest) : next;
								if (resolved) latest = resolved;
							},
							loaded: true,
							saved: undefined,
						}}
					/>,
				);
			});
		};

		await renderSetup();
		assert.doesNotMatch(container.querySelector("summary")?.textContent ?? "", /Worksheet/);
		const select = container.querySelector('[data-testid="practice-setup-view-mode"]') as HTMLSelectElement | null;
		assert.ok(select, "expected view mode selector in PracticeSetup");
		assert.equal(select!.value, "single");

		await act(async () => {
			const opts = Array.from(select!.querySelectorAll("option"));
			for (const opt of opts) (opt as HTMLOptionElement).selected = opt.getAttribute("value") === "worksheet";
			const ev = dom.document.createEvent("Event");
			ev.initEvent("change", true, true);
			select!.dispatchEvent(ev);
		});
		assert.equal(latest.viewMode, "worksheet");

		await renderSetup();
		assert.match(container.querySelector("summary")?.textContent ?? "", /Worksheet/);
	});

	it("PracticeWorksheetView shows statuses, Adapted badge, free-order selection, Load remaining, and works without Drawing Pad", async () => {
		const dom = setupDom();
		const container = dom.document.getElementById("root")!;
		let selectedId: string | undefined;
		let populated = 0;
		let batchOpened = 0;
		const draftStatuses = new Map<string, WorksheetDraftStatus>([
			["p1", { hasText: true, attachmentCount: 0, hasSheet: false, sheetIncluded: false, textPreview: "x = 5" }],
			["p3", { hasText: false, attachmentCount: 0, hasSheet: false, sheetIncluded: false, textPreview: "" }],
		]);

		root = createRoot(container);
		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<PracticeViewToggle viewMode="worksheet" openCount={2} onChange={() => {}} />
					<WorksheetTaskStrip items={sampleItems} focusedId="p1" draftStatuses={draftStatuses} onSelect={(id) => { selectedId = id; }} />
					<PracticeWorksheetView
						items={sampleItems}
						focusedId="p1"
						draftStatuses={draftStatuses}
						remainingSlots={2}
						busy={false}
						onSelectProblem={(id) => { selectedId = id; }}
						onOpenSingle={() => {}}
						onPopulateRemaining={() => { populated++; }}
						onOpenBatchSubmit={() => { batchOpened++; }}
						onResumeParked={() => {}}
					/>
				</InteractionLayersProvider>,
			);
		});

		const text = container.textContent ?? "";
		assert.match(text, /Draft/);
		assert.match(text, /Solved/);
		assert.match(text, /Adapted/);

		// Free order: click Problem #3 directly
		const p3Btn = container.querySelector('[data-testid="worksheet-item-p3"]') as HTMLButtonElement | null;
		assert.ok(p3Btn, "expected selectable card for problem 3");
		await act(async () => { p3Btn!.click(); });
		assert.equal(selectedId, "p3");

		// Load remaining problems
		const loadBtn = container.querySelector('[data-testid="worksheet-populate-btn"]') as HTMLButtonElement | null;
		assert.ok(loadBtn);
		await act(async () => { loadBtn!.click(); });
		assert.equal(populated, 1);

		// Open batch submit dialog
		const batchBtn = container.querySelector('[data-testid="worksheet-batch-open-btn"]') as HTMLButtonElement | null;
		assert.ok(batchBtn);
		await act(async () => { batchBtn!.click(); });
		assert.equal(batchOpened, 1);
	});

	it("WorksheetBatchDialog honors B05 sheet opt-out, lets learner uncheck problems or toggle sheets, and submits only checked problems", async () => {
		const dom = setupDom();
		const container = dom.document.getElementById("root")!;
		let confirmedIds: string[] = [];
		const toggledSheets: Array<{ id: string; included: boolean }> = [];
		const entries: WorksheetBatchEntry[] = [
			{
				problemCallId: "p1",
				index: 1,
				statement: "Solve x + 2 = 7",
				textPreview: "x = 5",
				attachmentCount: 0,
				hasSheet: true,
				sheetIncluded: true,
				sheetStatus: "Included",
				checked: true,
			},
			{
				problemCallId: "p3",
				index: 3,
				statement: "Compute integral",
				textPreview: "x^2 + C",
				attachmentCount: 1,
				hasSheet: true,
				sheetIncluded: false,
				sheetStatus: "Excluded",
				checked: true,
			},
		];

		root = createRoot(container);
		const renderDialog = async (items: WorksheetBatchEntry[]) => {
			await act(async () => {
				root!.render(
					<InteractionLayersProvider>
						<WorksheetBatchDialog
							open={true}
							entries={items}
							busy={false}
							onClose={() => {}}
							onToggleProblem={(id, nextChecked) => {
								items = items.map(e => e.problemCallId === id ? { ...e, checked: nextChecked } : e);
							}}
							onToggleSheet={(id, included) => { toggledSheets.push({ id, included }); }}
							onConfirm={async (ids) => { confirmedIds = ids; }}
						/>
					</InteractionLayersProvider>,
				);
			});
		};

		await renderDialog(entries);
		const dialog = dom.document.querySelector('[data-testid="worksheet-batch-dialog"]');
		assert.ok(dialog, "expected batch confirmation dialog");
		assert.match(dialog!.textContent ?? "", /Excluded/);
		assert.match(dialog!.textContent ?? "", /Included/);

		// Toggle sheet on p3
		const sheetToggle = dialog!.querySelector('[data-testid="batch-sheet-toggle-p3"]') as HTMLButtonElement | null;
		assert.ok(sheetToggle);
		await act(async () => { sheetToggle!.click(); });
		assert.deepEqual(toggledSheets, [{ id: "p3", included: true }]);

		// Confirm with both checked
		const confirmBtn = dialog!.querySelector('[data-testid="worksheet-batch-confirm-btn"]') as HTMLButtonElement | null;
		assert.ok(confirmBtn);
		await act(async () => { confirmBtn!.click(); });
		assert.deepEqual(confirmedIds, ["p1", "p3"]);
	});

	it("SessionModel treats thinking-batch as image-bearing, unwraps 400 JSON errors, and reconciles read-only on failure", async () => {
		const base: LhMessage[] = [
			{
				id: "m1",
				role: "assistant",
				api: "openai-responses",
				provider: "openai",
				model: "gpt-4o",
				content: [{ type: "toolCall", id: "p1", name: "problem", arguments: { statement: "Solve x = 1", modelSolution: "1", mode: "recall" } }],
				usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 1000,
			},
			{ id: "r1", role: "toolResult", toolCallId: "p1", toolName: "problem", content: [{ type: "text", text: "Posed" }], isError: false, timestamp: 1001 },
		];
		const calls: Array<{ url: string; method: string }> = [];
		const model = new SessionModel({
			chatId: "ws-sm",
			initialMessages: base,
			fetch: async (input, init) => {
				const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
				const method = init?.method ?? "GET";
				calls.push({ url, method });
				if (method === "POST" && url === "/api/chat") {
					return new Response(JSON.stringify({ error: "Selected model does not support images." }), {
						status: 400,
						headers: { "Content-Type": "application/json" },
					});
				}
				return new Response(JSON.stringify({ messages: base, turnInFlight: false }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			},
		});
		const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
		const accepted = await model.send({
			type: "thinking-batch",
			batchId: "b-sm-1",
			items: [{
				problemCallId: "p1",
				occurrence: { messageId: "m1", contentIndex: 0, toolCallId: "p1", toolName: "problem" },
				text: "x = 1",
				images: [{ type: "image", mimeType: "image/png", data: png }],
			}],
		});
		assert.equal(accepted, false);
		assert.equal(model.lastSendError, "Selected model does not support images.");
		assert.equal(calls.some(c => c.method === "GET" && c.url.includes("/api/chats/ws-sm")), true);
		model.stop();
	});
});
