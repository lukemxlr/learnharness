import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { SidebarProvider, useSidebar } from "../components/sidebar.tsx";
import { WritingLayout, type WritingTask } from "../components/writing-layout.tsx";
import { installModalDom } from "./modal-dom.ts";

function setSize(el: HTMLElement, width: number, height: number) {
	Object.defineProperty(el, "clientWidth", { configurable: true, value: width });
	Object.defineProperty(el, "clientHeight", { configurable: true, value: height });
}

function createResizeHarness() {
	const listeners = new Set<() => void>();
	class FakeResizeObserver {
		private readonly cb: () => void;
		constructor(cb: ResizeObserverCallback) {
			this.cb = () => cb([], this as unknown as ResizeObserver);
		}
		observe() { listeners.add(this.cb); }
		unobserve() {}
		disconnect() { listeners.delete(this.cb); }
	}
	return {
		FakeResizeObserver,
		notify() {
			for (const cb of [...listeners]) cb();
		},
	};
}

describe("B01 WritingLayout and multi-owner session drawer", () => {
	let root: Root | null = null;
	let restoreGlobals: (() => void) | null = null;
	const origFetch = globalThis.fetch;

	afterEach(async () => {
		if (root) {
			await act(async () => { root!.unmount(); });
			root = null;
		}
		globalThis.fetch = origFetch;
		restoreGlobals?.();
		restoreGlobals = null;
	});

	function setupDom(landscape: boolean) {
		const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
		const uninstallModal = installModalDom(dom);
		const store = new Map<string, string>();
		const memStorage = {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => { store.set(key, String(value)); },
			removeItem: (key: string) => { store.delete(key); },
			clear: () => { store.clear(); },
			key: (i: number) => [...store.keys()][i] ?? null,
			get length() { return store.size; },
		};
		Object.defineProperty(dom.window, "innerWidth", { configurable: true, writable: true, value: 1440 });
		Object.defineProperty(dom.document.documentElement, "clientWidth", { configurable: true, value: 1440 });
		Object.defineProperty(dom.window, "matchMedia", {
			configurable: true,
			writable: true,
			value: (query: string) => ({
				matches: query.includes("landscape") ? landscape : false,
				media: query,
				addEventListener() {},
				removeEventListener() {},
			}),
		});
		const resize = createResizeHarness();
		const globals: Record<string, unknown> = {
			React,
			self: dom.window,
			window: dom.window,
			document: dom.document,
			localStorage: memStorage,
			Element: dom.window.Element,
			HTMLElement: dom.window.HTMLElement,
			HTMLInputElement: dom.window.HTMLInputElement,
			HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
			HTMLButtonElement: dom.window.HTMLButtonElement,
			Node: dom.window.Node,
			Event: dom.window.Event,
			MouseEvent: dom.window.MouseEvent,
			PointerEvent: dom.window.Event,
			KeyboardEvent: dom.window.KeyboardEvent,
			CustomEvent: dom.window.CustomEvent,
			ResizeObserver: resize.FakeResizeObserver,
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
		globalThis.fetch = async (input) => {
			const url = String(input);
			if (url.startsWith("/api/chats")) return Response.json({ chats: [] });
			if (url.startsWith("/api/plugins")) return Response.json({ plugins: [], directory: "/tmp" });
			if (url.startsWith("/api/settings")) return Response.json({ settings: { version: 1 } });
			return Response.json({});
		};

		const frame = dom.document.createElement("div") as unknown as HTMLElement;
		frame.setAttribute("data-sidebar-frame", "");
		const session = dom.document.createElement("div") as unknown as HTMLElement;
		session.setAttribute("data-session-surface", "");
		const workspace = dom.document.createElement("div") as unknown as HTMLElement;
		workspace.setAttribute("data-session-workspace", "");
		const mount = dom.document.getElementById("root") as unknown as HTMLElement;
		session.appendChild(workspace);
		frame.appendChild(session);
		dom.document.body.appendChild(frame);
		return { dom, frame, session, workspace, mount, resize };
	}

	function createWrapper(onSidebar?: (s: ReturnType<typeof useSidebar>) => void) {
		const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent() {} });
		const router = {
			bfcacheId: "test", back() {}, forward() {}, refresh() {}, hmrRefresh() {},
			push() {}, replace() {}, async prefetch() {},
		};
		function Probe() {
			const sidebar = useSidebar();
			onSidebar?.(sidebar);
			return null;
		}
		return function Wrapper({ children }: { children?: React.ReactNode }) {
			return (
				<InteractionLayersProvider>
					<AppRouterContext.Provider value={router}>
						<PathnameContext.Provider value="/chat/c1">
							<ServerEventsProvider connect={connect}>
								<PluginsProvider>
									<SidebarProvider>
										<Probe />
										{children}
									</SidebarProvider>
								</PluginsProvider>
							</ServerEventsProvider>
						</PathnameContext.Provider>
					</AppRouterContext.Provider>
				</InteractionLayersProvider>
			);
		};
	}

	it("starts beside at 30/70 in landscape, requests drawer when docked space plus right panel would squeeze beside, and restores on unmount", async () => {
		const { frame, session, workspace, mount, resize } = setupDom(true);
		// 1400px frame with 288px docked sidebar + 400px right panel leaves 712px (< 760px),
		// while collapsing the sidebar reclaims 288px -> 1000px (>= 760px).
		setSize(frame, 1400, 820);
		setSize(session, 1112, 820);
		setSize(workspace, 712, 820);

		let sidebarState!: ReturnType<typeof useSidebar>;
		const Wrapper = createWrapper(s => { sidebarState = s; });
		root = createRoot(mount);

		await act(async () => {
			root!.render(
				<Wrapper>
					<WritingLayout workspace={workspace} task={{ id: "q1", input: { statement: "Berechne 17 + 8." } }} />
				</Wrapper>,
			);
		});

		assert.equal(sidebarState.isDrawer, true, "requests session drawer when docked sidebar + right panel leaves < 760px");

		// Simulate sidebar becoming a drawer so session expands to full 1400px and workspace to 1000px.
		setSize(session, 1400, 820);
		setSize(workspace, 1000, 820);
		await act(async () => { resize.notify(); });

		assert.equal(workspace.dataset.writingLayout, "beside");
		assert.equal(workspace.style.getPropertyValue("--question-share"), "34%");
		assert.equal(sidebarState.isDrawer, true, "keeps drawer stable after sidebar hides (no oscillation)");

		// Without right panel at 1180px, starts at 30/70 and keeps drawer; at 1440px releases drawer.
		setSize(frame, 1180, 820);
		setSize(session, 1180, 820);
		setSize(workspace, 1180, 820);
		await act(async () => { resize.notify(); });
		assert.equal(workspace.style.getPropertyValue("--question-share"), "30%");
		assert.equal(workspace.style.getPropertyValue("--sheet-fraction"), "0.7");
		assert.equal(sidebarState.isDrawer, true);

		setSize(frame, 1440, 820);
		setSize(session, 1152, 820);
		setSize(workspace, 1152, 820);
		await act(async () => { resize.notify(); });
		assert.equal(sidebarState.isDrawer, false);
		assert.equal(workspace.style.getPropertyValue("--question-share"), "30%");

		// Return to 1180px so isDrawer is actively true, then verify unmount releases it cleanly.
		setSize(frame, 1180, 820);
		setSize(session, 1180, 820);
		setSize(workspace, 1180, 820);
		await act(async () => { resize.notify(); });
		assert.equal(sidebarState.isDrawer, true);

		await act(async () => { root!.render(<Wrapper />); });
		assert.equal(sidebarState.isDrawer, false, "unmounting WritingLayout releases active drawer claim");
		assert.equal(workspace.dataset.writingLayout, undefined);
		assert.equal(workspace.style.getPropertyValue("--question-share"), "");
		assert.equal(workspace.style.getPropertyValue("--sheet-fraction"), "");
	});

	it("preserves user beside choice and share across narrow fallback, aside toggle, and task-scoped collapse", async () => {
		const { dom, frame, session, workspace, mount, resize } = setupDom(false);
		setSize(frame, 820, 1180);
		setSize(session, 820, 1180);
		setSize(workspace, 820, 1180);

		const Wrapper = createWrapper();
		root = createRoot(mount);
		const renderTask = (task: WritingTask) =>
			root!.render(<Wrapper><WritingLayout workspace={workspace} task={task} /></Wrapper>);

		await act(async () => { renderTask({ id: "t1", input: { question: "Derive projectile independence" } }); });
		assert.equal(workspace.dataset.writingLayout, "below");

		// Exercise below-mode Home/End keys and vertical pointer drag (including chromeStyle stacking).
		const belowDivider = mount.querySelector<HTMLDivElement>('[role="separator"]')!;
		await act(async () => {
			belowDivider.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Home" }));
		});
		assert.equal(belowDivider.getAttribute("aria-valuenow"), "30");
		await act(async () => {
			belowDivider.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "End" }));
		});
		assert.equal(belowDivider.getAttribute("aria-valuenow"), "70");
		await act(async () => {
			belowDivider.dispatchEvent(Object.assign(new dom.window.Event("pointerdown", { bubbles: true, cancelable: true }), { isPrimary: true, button: 0, pointerId: 7, clientY: 500 }));
			belowDivider.dispatchEvent(Object.assign(new dom.window.Event("pointermove", { bubbles: true, cancelable: true }), { pointerId: 7, clientY: 264 }));
			belowDivider.dispatchEvent(Object.assign(new dom.window.Event("pointerup", { bubbles: true, cancelable: true }), { pointerId: 7 }));
		});
		assert.equal(belowDivider.getAttribute("aria-valuenow"), "50");

		const besideBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Sheet beside"]')!;
		await act(async () => { besideBtn.click(); });
		assert.equal(workspace.dataset.writingLayout, "beside");

		const divider = mount.querySelector<HTMLDivElement>('[role="separator"]')!;
		const rightKey = Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "ArrowRight" });
		await act(async () => { divider.dispatchEvent(rightKey); });
		const customShare = divider.getAttribute("aria-valuenow");
		assert.ok(customShare && Number(customShare) > 40);

		// Narrow Split View (< 760px) temporarily drops to below, then restores beside + share.
		setSize(frame, 507, 820);
		setSize(session, 507, 820);
		setSize(workspace, 507, 820);
		await act(async () => { resize.notify(); });
		assert.equal(workspace.dataset.writingLayout, "below");
		assert.equal(besideBtn.disabled, true);

		setSize(frame, 1180, 820);
		setSize(session, 1180, 820);
		setSize(workspace, 1180, 820);
		await act(async () => { resize.notify(); });
		assert.equal(workspace.dataset.writingLayout, "beside");
		assert.equal(mount.querySelector('[role="separator"]')!.getAttribute("aria-valuenow"), customShare);

		// Collapsing shows single-line summary, yields while an inline <aside> panel opens, and uncollapses on a new task id.
		await act(async () => { mount.querySelector<HTMLButtonElement>('button[aria-label="Collapse question"]')!.click(); });
		assert.equal(workspace.dataset.writingLayout, "compact");
		assert.match(mount.querySelector('button[aria-label="Expand question"]')!.textContent ?? "", /Derive projectile independence/);

		// Inserting a direct <aside> (e.g. SessionMemoryPanel) yields compact and beside until removed.
		const aside = dom.document.createElement("aside") as unknown as HTMLElement;
		await act(async () => {
			workspace.appendChild(aside);
			await Promise.resolve();
		});
		assert.equal(workspace.dataset.writingLayout, "below", "opening <aside> yields compact/beside so the panel stays visible");
		assert.equal(mount.querySelector<HTMLButtonElement>('button[aria-label="Sheet beside"]')!.disabled, true);
		await act(async () => {
			aside.remove();
			await Promise.resolve();
		});
		assert.equal(workspace.dataset.writingLayout, "compact", "closing <aside> restores compact mode");

		await act(async () => { renderTask({ id: "t2", input: undefined }); });
		assert.equal(workspace.dataset.writingLayout, "beside");
		assert.equal(mount.querySelector('button[aria-label="Collapse question"]')!.textContent, "Session");
	});

	it("applies chromeStyle z-index to bar and divider so the 44px divider hit target clears the surface frame", async () => {
		const { frame, session, workspace, mount } = setupDom(true);
		setSize(frame, 1180, 820);
		setSize(session, 1180, 820);
		setSize(workspace, 1180, 820);
		const Wrapper = createWrapper();
		root = createRoot(mount);

		await act(async () => {
			root!.render(
				<Wrapper>
					<WritingLayout workspace={workspace} task={{ id: "z1", input: { statement: "Check z-index" } }} chromeStyle={{ zIndex: 101 }} />
				</Wrapper>,
			);
		});
		assert.equal(mount.querySelector<HTMLElement>(".writing-bar")!.style.zIndex, "101");
		assert.equal(mount.querySelector<HTMLElement>('[role="separator"]')!.style.zIndex, "101");
	});

	it("keeps session drawer active while either independent owner still requires it", async () => {
		const { dom, mount } = setupDom(true);
		let sidebarState!: ReturnType<typeof useSidebar>;
		const Wrapper = createWrapper(s => { sidebarState = s; });
		root = createRoot(mount);

		await act(async () => { root!.render(<Wrapper />); });
		assert.equal(sidebarState.isDrawer, false);

		const ownerA = dom.document.createElement("div") as unknown as HTMLElement;
		const ownerB = dom.document.createElement("div") as unknown as HTMLElement;

		await act(async () => {
			sidebarState.reportSessionDrawer(ownerA, true);
			sidebarState.reportSessionDrawer(ownerB, true);
		});
		assert.equal(sidebarState.isDrawer, true);

		await act(async () => { sidebarState.reportSessionDrawer(ownerA, false); });
		assert.equal(sidebarState.isDrawer, true, "second owner keeps drawer active");

		await act(async () => { sidebarState.reportSessionDrawer(ownerB, false); });
		assert.equal(sidebarState.isDrawer, false, "drawer clears once all owners release");
	});
});
