import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { InterimCheckCard } from "../components/practice-cards.tsx";
import { PracticeDock } from "../components/practice-dock.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import type { SubmissionItemEntry } from "../components/submission-preview.tsx";
import { installModalDom } from "./modal-dom.ts";

describe("B05 conscious sheet submission bar and preview", () => {
	let root: Root | null = null;
	let restoreGlobals: (() => void) | null = null;

	afterEach(async () => {
		if (root) {
			await act(async () => { root!.unmount(); });
			root = null;
		}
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
		return { dom, mount: dom.document.getElementById("root") as unknown as HTMLElement };
	}

	it("enables submit for handwriting alone, toggles opt-out cleanly, shows byte-exact preview, and hides bar when plugin disabled", async () => {
		const { dom, mount } = setupDom();
		root = createRoot(mount);

		let included = true;
		let submitted = 0;
		const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
		const makeItems = (): SubmissionItemEntry[] => [{
			pluginId: "drawing-pad",
			interceptorId: "drawing-draft-cleanup",
			item: {
				label: "Drawing sheet",
				included,
				status: included ? undefined : "Excluded · newer ink",
				setIncluded: (next: boolean) => { included = next; },
				previewImage: async () => included ? { type: "image", mimeType: "image/png", data: pngBase64 } : null,
			},
		}];

		const renderDock = (items: SubmissionItemEntry[], hasPending: boolean) =>
			root!.render(
				<InteractionLayersProvider>
					<PracticeDock
						problemCallId="p1"
						input={{ statement: "Compute 7 * 8." }}
						expanded
						onExpand={() => {}}
						onSubmit={() => { submitted++; }}
						onPrepareSubmission={(capture) => { capture(); submitted++; }}
						hasPendingInput={hasPending}
						submissionItems={items}
						attachments={[{ id: "photo-1", filename: "photo.jpg", kind: "image", mimeType: "image/jpeg", sizeBytes: 123, url: "/api/attachments/photo-1" }]}
					/>
				</InteractionLayersProvider>,
			);

		// 1. Included sheet enables Submit even with empty text; Preview shows exact PNG + foreign attachment without submitting.
		await act(async () => { renderDock(makeItems(), true); });
		const bar = mount.querySelector('[data-testid="submission-sheet-bar"]')!;
		assert.ok(bar, "sheet bar renders when sheet has ink");
		assert.match(bar.textContent ?? "", /Drawing sheet.*Included/);
		assert.equal(mount.querySelector<HTMLButtonElement>('[data-testid="practice-send"]')!.disabled, false);

		await act(async () => { mount.querySelector<HTMLButtonElement>('[data-testid="submission-preview-button"]')!.click(); });
		await act(async () => { await Promise.resolve(); });
		const dialog = dom.document.querySelector('[data-testid="submission-preview-dialog"]')!;
		assert.ok(dialog, "preview dialog opens");
		const previewImg = dialog.querySelector<HTMLImageElement>('[data-testid="preview-sheet-image"]')!;
		assert.equal(previewImg.getAttribute("src"), `data:image/png;base64,${pngBase64}`);
		assert.match(dialog.textContent ?? "", /photo\.jpg/);
		assert.equal(submitted, 0, "opening preview never submits");

		// Closing preview sends nothing.
		await act(async () => {
			[...dialog.querySelectorAll("button")].find(b => b.textContent === "Back")!.click();
		});
		assert.equal(dom.document.querySelector('[data-testid="submission-preview-dialog"]'), null);
		assert.equal(submitted, 0);

		// 2. Clicking Exclude flips opt-out; re-render without foreign attachment disables Submit.
		await act(async () => { mount.querySelector<HTMLButtonElement>('[data-testid="submission-sheet-toggle"]')!.click(); });
		assert.equal(included, false);
		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<PracticeDock
						problemCallId="p1"
						input={{ statement: "Compute 7 * 8." }}
						expanded
						onExpand={() => {}}
						onSubmit={() => { submitted++; }}
						onPrepareSubmission={(capture) => { capture(); submitted++; }}
						hasPendingInput={false}
						submissionItems={makeItems()}
						attachments={[]}
					/>
				</InteractionLayersProvider>,
			);
		});
		assert.match(mount.querySelector('[data-testid="submission-sheet-status"]')!.textContent ?? "", /Excluded · newer ink/);
		assert.equal(mount.querySelector<HTMLButtonElement>('[data-testid="practice-send"]')!.disabled, true);

		// 3. Re-include and submit from Preview invokes submit exactly once.
		included = true;
		await act(async () => { renderDock(makeItems(), true); });
		await act(async () => { mount.querySelector<HTMLButtonElement>('[data-testid="submission-preview-button"]')!.click(); });
		await act(async () => { await Promise.resolve(); });
		await act(async () => { dom.document.querySelector<HTMLButtonElement>('[data-testid="preview-submit"]')!.click(); });
		assert.equal(submitted, 1);

		// 4. Disabled Drawing Pad (no items) renders no sheet bar.
		await act(async () => { renderDock([], false); });
		assert.equal(mount.querySelector('[data-testid="submission-sheet-bar"]'), null);
	});

	it("wires Use latest sheet action when staged snapshot is older than live ink", async () => {
		const { mount } = setupDom();
		root = createRoot(mount);
		let switched: readonly string[] = [];
		let reIncluded = false;
		const items: SubmissionItemEntry[] = [{
			pluginId: "drawing-pad",
			interceptorId: "drawing-draft-cleanup",
			item: {
				label: "Drawing sheet",
				included: false,
				status: "Staged snapshot · newer ink on sheet",
				staleStagedAttachmentIds: ["att-old"],
				setIncluded: (v: boolean) => { reIncluded = v; },
			},
		}];
		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<PracticeDock
						problemCallId="p1"
						input={{ statement: "Compute 7 * 8." }}
						expanded
						onExpand={() => {}}
						onSubmit={() => {}}
						submissionItems={items}
						onUseLatestSheet={(ids, inc) => { switched = ids; inc(true); }}
					/>
				</InteractionLayersProvider>,
			);
		});
		const btn = mount.querySelector<HTMLButtonElement>('[data-testid="submission-use-latest"]')!;
		assert.ok(btn);
		await act(async () => { btn.click(); });
		assert.deepEqual(switched, ["att-old"]);
		assert.equal(reIncluded, true);
	});

	it("defers QuestionDock preview submit until HostDialog closes so isCurrent() stays eligible and avoids re-capturing on unrelated renders", async () => {
		const { dom, mount } = setupDom();
		root = createRoot(mount);
		const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
		let previewCalls = 0;
		let preparedCurrent: boolean | null = null;
		const makeItems = (): SubmissionItemEntry[] => [{
			pluginId: "drawing-pad",
			interceptorId: "drawing-draft-cleanup",
			item: {
				label: "Drawing sheet",
				included: true,
				previewImage: async () => {
					previewCalls++;
					return { type: "image", mimeType: "image/png", data: pngBase64 };
				},
			},
		}];
		const renderQuestion = () =>
			root!.render(
				<InteractionLayersProvider>
					<QuestionDock
						toolName="ask_user_question"
						toolCallId="q-preview-1"
						input={{ question: "Explain Euler's identity." }}
						expanded
						onExpand={() => {}}
						onSubmit={() => {}}
						onPrepareSubmission={({ isCurrent }) => { preparedCurrent = isCurrent(); }}
						hasPendingInput={() => true}
						submissionItems={() => makeItems()}
					/>
				</InteractionLayersProvider>,
			);

		await act(async () => { renderQuestion(); });
		await act(async () => { mount.querySelector<HTMLButtonElement>('[data-testid="submission-preview-button"]')!.click(); });
		await act(async () => { await Promise.resolve(); });
		assert.equal(previewCalls, 1);

		// Unrelated parent re-render with fresh array identity must not re-capture preview.
		await act(async () => { renderQuestion(); });
		await act(async () => { await Promise.resolve(); });
		assert.equal(previewCalls, 1, "preview dialog does not abort/re-capture on unrelated parent renders");

		// Clicking Submit inside Preview must wait until HostDialog unmounts so QuestionDock's isCurrent() is true.
		await act(async () => { dom.document.querySelector<HTMLButtonElement>('[data-testid="preview-submit"]')!.click(); });
		await act(async () => { await Promise.resolve(); });
		assert.equal(dom.document.querySelector('[data-testid="submission-preview-dialog"]'), null);
		assert.equal(preparedCurrent, true, "QuestionDock isCurrent() must be true after Preview HostDialog closes");
	});

	it("B06: PracticeDock Check sheet opens InterimCheckDialog (even when excluded), cancels cleanly, submits intent+focusStep without calling onSubmit, and InterimCheckCard renders immutable snapshot", async () => {
		const { dom, mount } = setupDom();
		root = createRoot(mount);
		const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
		let submitted = 0;
		const checks: { intent: string; focusStep?: string }[] = [];
		const items: SubmissionItemEntry[] = [{
			pluginId: "drawing-pad",
			interceptorId: "drawing-draft-cleanup",
			item: {
				label: "Drawing sheet",
				included: false,
				status: "Excluded",
				setIncluded: () => {},
				captureFullSheet: async () => ({ type: "image", mimeType: "image/png", data: pngBase64 }),
			},
		}];

		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<PracticeDock
						problemCallId="p-b06"
						input={{ statement: "Solve 2x + 1 = 9." }}
						expanded
						onExpand={() => {}}
						onSubmit={() => { submitted++; }}
						onPrepareSubmission={() => { submitted++; }}
						submissionItems={items}
						onRequestInterimCheck={async (intent, focusStep) => { checks.push({ intent, ...(focusStep ? { focusStep } : {}) }); }}
					/>
				</InteractionLayersProvider>,
			);
		});

		const checkTrigger = mount.querySelector<HTMLButtonElement>('[data-testid="submission-interim-check"]')!;
		assert.ok(checkTrigger, "Check sheet button renders even when sheet is Excluded");

		// Open and cancel -> sends nothing.
		await act(async () => { checkTrigger.click(); });
		const dialog = dom.document.querySelector('[data-testid="interim-check-dialog"]')!;
		assert.ok(dialog);
		await act(async () => {
			[...dialog.querySelectorAll("button")].find(b => b.textContent === "Cancel")!.click();
		});
		assert.equal(dom.document.querySelector('[data-testid="interim-check-dialog"]'), null);
		assert.equal(checks.length, 0);
		assert.equal(submitted, 0);

		// Open, select "Right track?", fill focus step, click Send -> invokes onRequestInterimCheck only.
		await act(async () => { checkTrigger.click(); });
		const dialog2 = dom.document.querySelector('[data-testid="interim-check-dialog"]')!;
		await act(async () => {
			dialog2.querySelector<HTMLButtonElement>('[data-interim-intent="direction"]')!.click();
		});
		const input = dialog2.querySelector<HTMLInputElement>('[data-testid="interim-check-focus"]')!;
		await act(async () => {
			input.focus();
			const nativeSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
			if (nativeSetter) nativeSetter.call(input, "Step 2");
			else input.value = "Step 2";
			input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
			input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
		await act(async () => {
			dialog2.querySelector<HTMLButtonElement>('[data-testid="interim-check-send"]')!.click();
		});
		await act(async () => { await Promise.resolve(); });
		assert.deepEqual(checks, [{ intent: "direction", focusStep: "Step 2" }]);
		assert.equal(submitted, 0, "interim check never invokes final submit");

		// InterimCheckCard renders label, focus step, and immutable sheet thumbnail.
		await act(async () => {
			root!.render(
				<InterimCheckCard
					data={{
						problemCallId: "p-b06",
						intent: "explain-step",
						focusStep: "Line 3",
						images: [{ type: "image", mimeType: "image/png", data: pngBase64 }],
					}}
				/>,
			);
		});
		const card = mount.querySelector('[data-testid="interim-check-card"]')!;
		assert.ok(card);
		assert.match(card.textContent ?? "", /Explain a step/i);
		assert.match(card.textContent ?? "", /Line 3/);
		assert.equal(card.querySelector("img")?.getAttribute("src"), `data:image/png;base64,${pngBase64}`);
	});
});
