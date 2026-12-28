/**
 * Session-row render tests — the picker's status language (owner,
 * minimal-color round): ONE indicator, the braille spinner, present ONLY
 * while a teach turn is in flight; every other state (idle, question
 * pending) renders nothing — phases only advance, so phase-as-signal was
 * decoration, and question-pending is the dominant RESTING state (the
 * meta line's text carries it). Pure function of the list item, so SSR of
 * <SessionRow> pins every visible state. Same tsx classic-JSX shim as
 * render-cards.test.tsx.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { AppShell, SessionRow, SidebarProvider, SidebarToggle, sessionFocusPathFor, timeAgo, useSidebar } from "../components/sidebar.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { PluginsProvider } from "../components/plugins.tsx";
import { installModalDom } from "./modal-dom.ts";
import type { ChatListItem } from "../src/core/index.ts";

function item(overrides: Partial<ChatListItem>): ChatListItem {
	return {
		id: "c1",
		title: "Test session",
		kind: "teach",
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-02T00:00:00.000Z",
		messageCount: 4,
		phase: "probe",
		pendingQuestion: false,
		pendingProblem: false,
		busy: false,
		compacting: false,
		...overrides,
	};
}

function render(chat: ChatListItem, active = false) {
	return renderToStaticMarkup(<SessionRow chat={chat} active={active} onOpen={() => {}} />);
}

describe("SessionRow", () => {
	it("no phase strips, no phase colors — the retired decoration", () => {
		const html = render(item({ phase: "teach" }));
		assert.ok(!html.includes("phase-strip"), "strip removed by design (too busy)");
		assert.ok(!html.includes("bg-phase-"), "phase fills are retired app-wide");
		assert.ok(!html.includes("border-phase-"), "phase rings are retired app-wide");
	});

	it("compact rows use monospace, hide metadata and preserve the practice icon and spinner", () => {
		const chat = item({ kind: "practice", pendingQuestion: true, busy: true });
		const html = renderToStaticMarkup(<SessionRow chat={chat} active={false} compact onOpen={() => {}} />);
		assert.match(html, /\bh-8\b/);
		assert.match(html, /\bfont-ui\b[^>]*>Test session/);
		assert.match(html, /hover:bg-accent/);
		assert.doesNotMatch(html, /transition-colors|duration-\d/);
		assert.doesNotMatch(html, /Waiting for input|2026-01-02|session-dot/);
		assert.match(html, /braille-spinner/);
		assert.match(html, /aria-label="Practice session"/);
	});

	it("idle session: NO indicator — absence is the state", () => {
		for (const phase of ["probe", "plan", "teach"] as const) {
			const html = render(item({ phase }));
			assert.ok(!html.includes("session-dot"), "no dots — the status language is spinner-only");
			assert.ok(!html.includes("braille-spinner"), "idle never shows the spinner");
		}
	});

	it("a pending question renders NO indicator — resting state, carried by the meta text", () => {
		const html = render(item({ phase: "teach", pendingQuestion: true }));
		assert.ok(!html.includes("session-dot"), "no dots");
		assert.ok(!html.includes("braille-spinner"), "motion is reserved for working");
		assert.ok(html.includes("Waiting for input"), "the meta line's text");
		assert.ok(!html.includes("Waiting for your answer"), "old wording is gone");
	});

	it("a working session (turn in flight) renders the braille spinner — the ONLY indicator", () => {
		const html = render(item({ phase: "plan", busy: true }));
		assert.ok(html.includes('data-testid="braille-spinner"'), "the spinner");
		assert.ok(html.includes("braille-frame"), "CSS-animated frames");
		assert.ok((html.match(/class="braille-frame"/g) ?? []).length === 10, "all ten frames");
		assert.ok(html.includes('data-frame="0"'), "frame 0 leads (static fallback)");
		assert.ok(html.includes("Working"), "accessible label");
		assert.ok(!html.includes("bg-attention"), "no colored state fill — monochrome by design");
	});

	it("busy does not double-signal background agents (that is the sidebar section's channel)", () => {
		// The narrowing lives in the API route (busy = isTurnRunning only);
		// the row itself just renders busy faithfully. Pinned here so the
		// contract can't silently re-widen: an extraction-only "working"
		// row would be a double signal.
		const html = render(item({ busy: true, pendingQuestion: false }));
		assert.ok(html.includes("Working"), "the spinner's label names the turn, not agents");
	});

	it("the meta line: state replaces the count when the state is the useful fact", () => {
		// Local noon: timeAgo renders the local date, so a fixed UTC instant
		// lands on 2026-01-01 west of UTC.
		const awaiting = render(item({ pendingQuestion: true, updatedAt: new Date(2026, 0, 2, 12).toISOString() }));
		assert.ok(awaiting.includes("Waiting for input · 2026-01-02"), "awaiting meta keeps the existing date");
		assert.ok(!awaiting.includes("messages"), "count yields to the state");
		assert.ok(!awaiting.includes("braille-spinner"), "…and the spinner stays off");

		const working = render(item({ busy: true }));
		assert.ok(working.includes("Working…"), "working meta");

		// Owner, typography round 5: the message count is dropped — it
		// informed no decision. Idle meta is just how long ago.
		const idle = render(item({ title: "Partial derivatives", messageCount: 7 }));
		assert.ok(idle.includes("Partial derivatives"));
		assert.ok(!idle.includes("messages"), "the count is gone (flip-flop: one line in sessionMeta)");
		assert.match(idle, /\d{4}-\d{2}-\d{2}/, "idle shows the ISO date");
	});

	it("pending questions use the same wording for teach and practice with recent and old dates", () => {
		for (const kind of ["teach", "practice"] as const) {
			for (const updatedAt of [new Date().toISOString(), "2025-06-02T12:00:00.000Z"]) {
				const html = render(item({ kind, pendingQuestion: true, updatedAt }));
				assert.ok(html.includes(`Waiting for input · ${timeAgo(updatedAt)}`));
				assert.ok(!html.includes("Waiting for your answer"));
			}
		}
	});

	it("compacting retains priority over pending input", () => {
		const html = render(item({ compacting: true, pendingQuestion: true }));
		assert.match(html, /Compacting context ·/);
		assert.doesNotMatch(html, /Waiting for input/);
	});

	it("active row is visually marked by the background alone (owner, round 5: no weight change)", () => {
		const html = render(item({}), true);
		assert.ok(html.includes("bg-accent"), "active background");
		assert.ok(!html.includes("font-medium"), "weight is not a second channel doing the same job");
	});
});

describe("timeAgo", () => {
	const now = new Date("2026-01-02T12:00:00.000Z");

	it("just now / minutes / hours / days, then the ISO date (owner, round 5)", () => {
		assert.equal(timeAgo("2026-01-02T11:59:30.000Z", now), "just now");
		assert.equal(timeAgo("2026-01-02T11:55:00.000Z", now), "5m ago");
		assert.equal(timeAgo("2026-01-02T09:00:00.000Z", now), "3h ago");
		assert.equal(timeAgo("2025-12-31T12:00:00.000Z", now), "2d ago");
		// Local noon, so the local date is 2025-06-02 in every time zone.
		const old = new Date(2025, 5, 2, 12).toISOString();
		assert.equal(timeAgo(old, now), "2025-06-02", "beyond a week: ISO — unambiguous, sortable");
	});

	it("negative drift (clock skew) reads as just now, never a future date", () => {
		assert.equal(timeAgo("2026-01-02T12:01:00.000Z", now), "just now");
	});
});

describe("SessionRow practice badge (practice sessions, 2026-10-04)", () => {
	it("a practice row carries the dumbbell badge and the unified Working meta while busy (owner, 2026-10-10)", () => {
		const html = render(item({ kind: "practice", busy: true }));
		assert.match(html, /Working…/);
		assert.doesNotMatch(html, /Practicing…/);
		assert.match(html, /aria-label="Practice session"/);
	});

	it("a teaching row carries neither", () => {
		const html = render(item({}));
		assert.doesNotMatch(html, /Practice session/);
		assert.doesNotMatch(html, /Practicing…/);
	});

	it("busy teaching rows say the same unified Working", () => {
		const html = render(item({ busy: true }));
		assert.match(html, /Working…/);
	});

	it("a practice row with a posed problem says the problem is waiting", () => {
		const html = render(item({ kind: "practice", pendingProblem: true }));
		assert.match(html, /Problem waiting ·/);
	});
});

describe("A01.2 voluntary session focus mode", () => {
	let root: Root | undefined;
	let restoreGlobals: (() => void) | undefined;
	const originalFetch = globalThis.fetch;

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root?.unmount();
			});
			root = undefined;
		}
		restoreGlobals?.();
		restoreGlobals = undefined;
		globalThis.fetch = originalFetch;
	});

	function setupDom(width = 1280) {
		const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
		const uninstallModal = installModalDom(dom);
		const store = new Map<string, string>();
		const memStorage = {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => { store.set(k, String(v)); },
			removeItem: (k: string) => { store.delete(k); },
			clear: () => { store.clear(); },
		};
		Object.defineProperty(dom.window, "localStorage", { configurable: true, value: memStorage });
		dom.window.HTMLElement.prototype.scrollIntoView = () => {};
		Object.defineProperty(dom.window, "innerWidth", { configurable: true, writable: true, value: width });
		Object.defineProperty(dom.window, "innerHeight", { configurable: true, writable: true, value: 900 });
		Object.defineProperty(dom.document.documentElement, "clientWidth", { configurable: true, value: width });
		Object.defineProperty(dom.window, "matchMedia", {
			configurable: true,
			value: (query: string) => ({
				matches: query.includes("1023.98") ? width < 1024 : false,
				media: query,
				addEventListener() {},
				removeEventListener() {},
			}),
		});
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
			CSS: { escape: (id: string) => id },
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
		return { dom, store };
	}

	it("sessionFocusPathFor matches active chat routes and rejects non-session routes", () => {
		assert.equal(sessionFocusPathFor("/chat/c1"), "/chat/c1");
		assert.equal(sessionFocusPathFor("/chat/new"), null);
		assert.equal(sessionFocusPathFor("/chat/"), null);
		assert.equal(sessionFocusPathFor("/chat/c1/sub"), null);
		assert.equal(sessionFocusPathFor("/dashboard"), null);
		assert.equal(sessionFocusPathFor("/exams/g1"), null);
		assert.equal(sessionFocusPathFor(null), null);
	});

	it("only shows Enter focus mode for the active session, hides sidebar without touching storage, ignores Mod+B, and resets permanently on route leave", async () => {
		const { dom, store } = setupDom(1280);
		const chats = [
			item({ id: "c-active", title: "Active Lesson" }),
			item({ id: "c-other", title: "Other Lesson" }),
		];
		globalThis.fetch = async (input) => {
			const url = String(input);
			if (url.startsWith("/api/chats")) return Response.json({ chats });
			if (url.startsWith("/api/plugins")) return Response.json({ plugins: [], directory: "/tmp" });
			if (url.startsWith("/api/settings")) return Response.json({ settings: { version: 1 } });
			return Response.json({});
		};
		const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent() {} });
		const router = { bfcacheId: "test", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };

		let setExamFocus!: (active: boolean) => void;
		function SessionProbe() {
			const { setFocusMode } = useSidebar();
			setExamFocus = setFocusMode;
			return <header><SidebarToggle /></header>;
		}
		function Tree({ pathname }: { pathname: string }) {
			return (
				<InteractionLayersProvider>
					<AppRouterContext.Provider value={router}>
						<PathnameContext.Provider value={pathname}>
							<ServerEventsProvider connect={connect}>
								<PluginsProvider>
									<SidebarProvider>
										<AppShell>
											<SessionProbe />
										</AppShell>
									</SidebarProvider>
								</PluginsProvider>
							</ServerEventsProvider>
						</PathnameContext.Provider>
					</AppRouterContext.Provider>
				</InteractionLayersProvider>
			);
		}

		root = createRoot(dom.document.getElementById("root")!);
		await act(async () => { root!.render(<Tree pathname="/chat/c-active" />); });
		await act(async () => { await Promise.resolve(); });

		const aside = dom.document.querySelector<HTMLElement>("aside.study-sidebar")!;
		assert.ok(aside);
		assert.equal(aside.getAttribute("aria-hidden"), "false");

		// Open menu on foreign session -> NO Enter focus mode
		const otherRow = dom.document.querySelector<HTMLElement>('button[data-session-id="c-other"]')!;
		const otherMore = otherRow.parentElement!.querySelector<HTMLButtonElement>('[data-testid="session-row-more"]')!;
		await act(async () => { otherMore.click(); });
		assert.ok(dom.document.querySelector('[data-testid="session-context-menu"]'));
		assert.equal(dom.document.querySelector('[data-testid="ctx-focus-mode"]'), null);

		// Open menu on active session -> Enter focus mode IS present
		const activeRow = dom.document.querySelector<HTMLElement>('button[data-session-id="c-active"]')!;
		const activeMore = activeRow.parentElement!.querySelector<HTMLButtonElement>('[data-testid="session-row-more"]')!;
		await act(async () => { activeMore.click(); });
		const enterBtn = dom.document.querySelector<HTMLButtonElement>('[data-testid="ctx-focus-mode"]');
		assert.ok(enterBtn, "active session context menu renders Enter focus mode");
		assert.equal(enterBtn.textContent?.trim(), "Enter focus mode");

		// Enter focus mode
		await act(async () => { enterBtn.click(); });
		assert.equal(dom.document.querySelector('[data-testid="session-context-menu"]'), null);
		assert.ok(aside.classList.contains("hidden"));
		assert.equal(aside.getAttribute("inert"), "");
		const exitBtn = dom.document.querySelector<HTMLButtonElement>('[data-testid="exit-focus-mode"]');
		assert.ok(exitBtn, "SidebarToggle renders Exit focus mode in session focus");
		assert.equal(store.has("lh:sidebar-open"), false, "entering focus mode must not persist sidebar state");

		// Sidebar toggle shortcut (Mod+B) must not bypass session focus
		await act(async () => {
			dom.window.dispatchEvent(new dom.window.CustomEvent("lh:kbd-toggle-sidebar"));
		});
		assert.ok(aside.classList.contains("hidden"), "toggle-sidebar shortcut does not bypass session focus");
		assert.ok(dom.document.querySelector('[data-testid="exit-focus-mode"]'));
		assert.equal(store.has("lh:sidebar-open"), false);

		// Navigate away and return to the same session -> session focus resets and stays OFF on return
		await act(async () => { root!.render(<Tree pathname="/chat/c-other" />); });
		assert.equal(dom.document.querySelector('[data-testid="exit-focus-mode"]'), null);
		assert.equal(aside.getAttribute("aria-hidden"), "false");

		await act(async () => { root!.render(<Tree pathname="/chat/c-active" />); });
		assert.equal(dom.document.querySelector('[data-testid="exit-focus-mode"]'), null);
		assert.equal(aside.getAttribute("aria-hidden"), "false");

		// Existing setFocusMode (exam / expanded visual map) hides SidebarToggle completely without Exit focus mode
		await act(async () => { setExamFocus(true); });
		assert.ok(aside.classList.contains("hidden"));
		assert.equal(dom.document.querySelector('[data-testid="exit-focus-mode"]'), null);
		assert.equal(dom.document.querySelector('[data-testid="sidebar-menu-trigger"]'), null);

		await act(async () => { setExamFocus(false); });
		assert.equal(aside.getAttribute("aria-hidden"), "false");
		assert.ok(dom.document.querySelector('[data-testid="sidebar-menu-trigger"]'));
	});

	it("mounts a distinct button across focus transitions, survives a cancelled rAF, blocks Mod+Shift+F, and falls back to Close sidebar when the active row is filtered out", async () => {
		const { dom } = setupDom(1280);

		const chats = [
			item({ id: "c-active", title: "Active Lesson", kind: "teach" }),
			item({ id: "c-prac", title: "Practice Session", kind: "practice" }),
		];
		globalThis.fetch = async (input) => {
			const url = String(input);
			if (url.startsWith("/api/chats")) return Response.json({ chats });
			if (url.startsWith("/api/plugins")) return Response.json({ plugins: [], directory: "/tmp" });
			if (url.startsWith("/api/settings")) return Response.json({ settings: { version: 1 } });
			return Response.json({});
		};
		const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent() {} });
		const router = { bfcacheId: "test", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };

		let reportDrawer!: (owner: HTMLElement, needed: boolean) => void;
		function SessionProbe() {
			const { reportSessionDrawer } = useSidebar();
			reportDrawer = reportSessionDrawer;
			return <header><SidebarToggle /></header>;
		}
		function Tree({ pathname }: { pathname: string }) {
			return (
				<InteractionLayersProvider>
					<AppRouterContext.Provider value={router}>
						<PathnameContext.Provider value={pathname}>
							<ServerEventsProvider connect={connect}>
								<PluginsProvider>
									<SidebarProvider>
										<AppShell>
											<SessionProbe />
										</AppShell>
									</SidebarProvider>
								</PluginsProvider>
							</ServerEventsProvider>
						</PathnameContext.Provider>
					</AppRouterContext.Provider>
				</InteractionLayersProvider>
			);
		}

		root = createRoot(dom.document.getElementById("root")!);
		await act(async () => { root!.render(<Tree pathname="/chat/c-active" />); });
		await act(async () => { await Promise.resolve(); });

		// Intercept rAF only around the focus-handoff steps so mount/effects run normally.
		let nextFrameId = 1;
		const frames = new Map<number, FrameRequestCallback>();
		const deferRaf = () => {
			Object.defineProperty(globalThis, "requestAnimationFrame", {
				configurable: true,
				writable: true,
				value: (cb: FrameRequestCallback) => {
					const id = nextFrameId++;
					frames.set(id, cb);
					return id;
				},
			});
			Object.defineProperty(globalThis, "cancelAnimationFrame", {
				configurable: true,
				writable: true,
				value: (id: number) => {
					frames.delete(id);
				},
			});
		};
		const restoreSyncRaf = () => {
			Object.defineProperty(globalThis, "requestAnimationFrame", {
				configurable: true,
				writable: true,
				value: (cb: FrameRequestCallback) => { cb(0); return 1; },
			});
		};
		const flushFrames = async () => {
			const batch = [...frames.entries()];
			frames.clear();
			restoreSyncRaf();
			await act(async () => {
				for (const [, cb] of batch) cb(0);
			});
		};

		const activeRow = dom.document.querySelector<HTMLElement>('button[data-session-id="c-active"]')!;
		const activeMore = activeRow.parentElement!.querySelector<HTMLButtonElement>('[data-testid="session-row-more"]')!;
		await act(async () => { activeMore.click(); });

		// Enter focus mode
		await act(async () => {
			dom.document.querySelector<HTMLButtonElement>('[data-testid="ctx-focus-mode"]')!.click();
		});

		const exitBtn = dom.document.querySelector<HTMLButtonElement>('[data-testid="exit-focus-mode"]')!;
		assert.ok(exitBtn);
		assert.ok(dom.document.activeElement === exitBtn, "entering focus moves focus to Exit focus mode");

		// Mod+Shift+F (lh:kbd-sessions-search) must be blocked during session focus
		const searchInput = dom.document.querySelector<HTMLInputElement>('[data-testid="session-search"]')!;
		await act(async () => {
			dom.window.dispatchEvent(new dom.window.CustomEvent("lh:kbd-sessions-search"));
		});
		assert.ok(dom.document.activeElement !== searchInput, "sessions search shortcut does not bypass session focus");
		assert.ok(dom.document.querySelector('[data-testid="exit-focus-mode"]'));

		// Exit focus mode, then simulate a concurrent drawer-space ResizeObserver update BEFORE rAF fires:
		// effectiveOpen flips true -> false, cancelling the first rAF; focus must still land on the menu trigger!
		const ownerEl = dom.document.createElement("div");
		deferRaf();
		await act(async () => { exitBtn.click(); });
		await act(async () => { reportDrawer(ownerEl, true); });
		await flushFrames();
		const menuTrigger = dom.document.querySelector<HTMLButtonElement>('[data-testid="sidebar-menu-trigger"]')!;
		assert.ok(menuTrigger);
		assert.ok(menuTrigger !== exitBtn, "SidebarToggle must not reuse the Exit focus mode button DOM node");
		assert.ok(
			dom.document.activeElement === menuTrigger,
			"exiting focus survives concurrent effectiveOpen change before rAF and focuses menu trigger",
		);
		await act(async () => { reportDrawer(ownerEl, false); });

		// Enter focus again and exit in docked desktop mode -> focuses visible active session row
		await act(async () => {
			dom.document.querySelector<HTMLButtonElement>('button[data-session-id="c-active"]')!
				.parentElement!.querySelector<HTMLButtonElement>('[data-testid="session-row-more"]')!.click();
		});
		await act(async () => {
			dom.document.querySelector<HTMLButtonElement>('[data-testid="ctx-focus-mode"]')!.click();
		});
		await act(async () => {
			dom.document.querySelector<HTMLButtonElement>('[data-testid="exit-focus-mode"]')!.click();
		});
		assert.ok(
			dom.document.activeElement === dom.document.querySelector('aside.study-sidebar button[data-session-id="c-active"]'),
			"exiting focus restores focus to the visible active session row",
		);

		// When the active row is hidden before exit (e.g. filtered/collapsed), focus falls back to Close sidebar
		await act(async () => {
			dom.document.querySelector<HTMLButtonElement>('button[data-session-id="c-active"]')!
				.parentElement!.querySelector<HTMLButtonElement>('[data-testid="session-row-more"]')!.click();
		});
		await act(async () => {
			dom.document.querySelector<HTMLButtonElement>('[data-testid="ctx-focus-mode"]')!.click();
		});
		const hiddenRow = dom.document.querySelector<HTMLElement>('aside.study-sidebar button[data-session-id="c-active"]')!;
		hiddenRow.setAttribute("hidden", "");
		await act(async () => {
			dom.document.querySelector<HTMLButtonElement>('[data-testid="exit-focus-mode"]')!.click();
		});
		assert.ok(
			dom.document.activeElement === dom.document.querySelector('aside.study-sidebar button[aria-label="Close sidebar"]'),
			"exiting focus falls back to Close sidebar when the active session row is not visible",
		);
	});

	it("A01.4: overlay drawer steps Tab and Shift+Tab across items even when InteractionLayersProvider suppresses native Tab", async () => {
		const { dom } = setupDom(560);
		// linkedom has no layout engine, so offsetParent defaults to null; stub non-null on visible buttons/links inside the drawer
		Object.defineProperty(dom.window.HTMLElement.prototype, "offsetParent", {
			configurable: true,
			get() { return this.hasAttribute("hidden") ? null : dom.document.body; },
		});

		const chats = [item({ id: "c-active", title: "Active Lesson", kind: "teach" })];
		globalThis.fetch = async (input) => {
			const url = String(input);
			if (url.startsWith("/api/chats")) return Response.json({ chats });
			if (url.startsWith("/api/plugins")) return Response.json({ plugins: [], directory: "/tmp" });
			if (url.startsWith("/api/settings")) return Response.json({ settings: { version: 1 } });
			return Response.json({});
		};
		const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent() {} });
		const router = { bfcacheId: "test", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };

		function Tree() {
			return (
				<InteractionLayersProvider>
					<AppRouterContext.Provider value={router}>
						<PathnameContext.Provider value="/chat/c-active">
							<ServerEventsProvider connect={connect}>
								<PluginsProvider>
									<SidebarProvider>
										<AppShell>
											<header><SidebarToggle /></header>
										</AppShell>
									</SidebarProvider>
								</PluginsProvider>
							</ServerEventsProvider>
						</PathnameContext.Provider>
					</AppRouterContext.Provider>
				</InteractionLayersProvider>
			);
		}

		root = createRoot(dom.document.getElementById("root")!);
		await act(async () => { root!.render(<Tree />); });
		await act(async () => { await Promise.resolve(); });

		const menuTrigger = dom.document.querySelector<HTMLButtonElement>('[data-testid="sidebar-menu-trigger"]')!;
		await act(async () => { menuTrigger.click(); });
		const closeMenu = dom.document.querySelector<HTMLButtonElement>('aside.study-sidebar button[aria-label="Close menu"]')!;
		assert.ok(dom.document.activeElement === closeMenu, "opening overlay drawer focuses Close menu");

		let bubbleTabSeen = 0;
		const onBubble = (e: KeyboardEvent) => { if (e.key === "Tab") bubbleTabSeen++; };
		dom.window.addEventListener("keydown", onBubble);
		const keyEvent = (key: string, shiftKey = false) =>
			Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), {
				key,
				shiftKey,
				ctrlKey: false,
				metaKey: false,
				altKey: false,
				isComposing: false,
			});
		try {
			await act(async () => {
				closeMenu.dispatchEvent(keyEvent("Tab"));
			});
			assert.ok(dom.document.activeElement !== closeMenu, "Tab inside overlay drawer must move focus off Close menu");
			assert.ok(
				dom.document.querySelector("aside.study-sidebar")?.contains(dom.document.activeElement),
				"Tab inside overlay drawer must keep focus inside the drawer",
			);
			assert.equal(bubbleTabSeen, 0, "modal drawer Tab must stopPropagation so global Tab shortcuts do not fire");

			await act(async () => {
				(dom.document.activeElement as HTMLElement).dispatchEvent(keyEvent("Tab", true));
			});
			assert.ok(dom.document.activeElement === closeMenu, "Shift+Tab returns focus to Close menu");
		} finally {
			dom.window.removeEventListener("keydown", onBubble);
		}
	});
});
