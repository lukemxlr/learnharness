import { makeDailyGoalSnapshot } from "./helpers/daily-goal-snapshot.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { buildRecommendationsByBudget, type RecommendationInput } from "../src/core/learner/recommendations.ts";
import { parseTimeBudget, type DashboardSnapshot, type FlashcardsDueSummary, type RecommendedAction, type TimeBudget } from "../src/core/contracts/activity.ts";
import type { GoalWithReadiness, LearningGoal } from "../src/core/contracts/goals.ts";
import { computeExamReadiness } from "../src/core/goals/readiness.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

const router = {
	bfcacheId: "fixture",
	back() {},
	forward() {},
	refresh() {},
	hmrRefresh() {},
	push() {},
	replace() {},
	async prefetch() {},
};

const NO_FLASHCARDS: FlashcardsDueSummary = {
	available: false,
	enabled: false,
	dueNow: 0,
	overdueCount: 0,
	totalCards: 0,
	decks: [],
};

function goalWithReadiness(id: string, estimatedMinutes: number, examDate: string | null = null): GoalWithReadiness {
	const goal: LearningGoal = {
		id,
		kind: examDate ? "exam" : "learning_goal",
		title: `Goal ${id}`,
		subject: "Math",
		status: "active",
		...(examDate ? { examDate } : {}),
		materials: [],
		libraryRefs: [],
		scopeContract: { summary: "", includedTopics: [], excludedTopics: [], permittedAids: [], sourceAnchors: [] },
		modules: [{ id: `module_${id}`, title: "Module", order: 1 }],
		nodes: [{
			id: `node_${id}`,
			moduleId: `module_${id}`,
			title: `Topic ${id}`,
			description: "",
			operators: [],
			prerequisites: [],
			competencyIds: [`comp_${id}`],
			estimatedMinutes,
		}],
		architectRounds: [],
		advisoryPivots: [],
		linkedSessionIds: [],
		linkedExamSimIds: [],
		createdAt: "2026-11-20T10:00:00.000Z",
		updatedAt: "2026-11-25T10:00:00.000Z",
	};
	return {
		goal,
		readiness: computeExamReadiness({
			goal,
			stateByCompetencyId: new Map(),
			watchpoints: [],
			evidence: [],
			examSims: [],
			canonicalIdMap: new Map(),
			now: new Date("2026-12-01T12:00:00.000Z"),
		}),
	};
}

const goals = [
	goalWithReadiness("a120", 120, "2026-12-02"),
	goalWithReadiness("c80", 80, "2026-12-02"),
	goalWithReadiness("a50", 50),
	goalWithReadiness("b35", 35),
	goalWithReadiness("z40", 40),
];
const input: RecommendationInput = { competencies: [], watchpoints: [], goals, flashcards: NO_FLASHCARDS };

function snapshotFor(budget?: TimeBudget, skippedIds?: ReadonlySet<string>): DashboardSnapshot {
	const recommendationInput = skippedIds ? { ...input, skippedIds } : input;
	const recommendationsByBudget = budget === undefined
		? buildRecommendationsByBudget(recommendationInput)
		: buildRecommendationsByBudget(recommendationInput, budget);
	const active = goals.filter(item => item.goal.status === "active");
	return {
		isColdStart: false,
		exams: active,
		learningGoals: [],
		heatmap12Weeks: [],
		flashcards: NO_FLASHCARDS,
		recentSessions: [],
		achievements: [],
		recommendationsByBudget,
		memorySummary: {
			totalCompetencies: 0,
			consolidated: 0,
			provisional: 0,
			activeWatchpoints: 0,
			dueBlindRetests: 0,
			dueRefreshChecks: 0,
		},
	} as DashboardSnapshot;
}

let cleanupDom: (() => Promise<void>) | undefined;
afterEach(async () => {
	await cleanupDom?.();
	cleanupDom = undefined;
});

type PendingFetch = { url: URL; resolve: (response: Response) => void };

async function setup() {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(doc, { oninput: null });
	win.HTMLElement.prototype.focus = function () {};
	win.HTMLElement.prototype.scrollIntoView = () => {};
	const storage = new Map<string, string>();
	const storageApi = {
		getItem: (key: string) => storage.get(key) ?? null,
		setItem: (key: string, value: string) => storage.set(key, value),
		removeItem: (key: string) => storage.delete(key),
		clear: () => storage.clear(),
	};
	Object.defineProperty(win, "sessionStorage", { configurable: true, value: storageApi });
	Object.defineProperty(win, "localStorage", { configurable: true, value: storageApi });
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, next] of Object.entries({
		window: win,
		self: win,
		document: doc,
		Node: win.Node,
		HTMLElement: win.HTMLElement,
		HTMLInputElement: win.HTMLInputElement,
		Element: win.Element,
		Event: win.Event,
		CustomEvent: win.CustomEvent,
		requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 0; },
		cancelAnimationFrame: () => {},
		EventSource: class {
			addEventListener() {}
			removeEventListener() {}
			close() {}
		},
		IS_REACT_ACT_ENVIRONMENT: true,
		innerWidth: 1200,
		innerHeight: 800,
	})) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: next });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(doc.getElementById("root")!);
	const cleanup = async () => {
		await act(async () => root.unmount());
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
	cleanupDom = cleanup;
	return { win, doc, root, storage, cleanup };
}

async function renderDashboard({ win, doc, root }: Awaited<ReturnType<typeof setup>>, pending: PendingFetch[]) {
	const { DashboardPage } = await import("../components/dashboard/dashboard-page.tsx");
	const { ServerEventsProvider } = await import("../components/server-events.tsx");
	await act(async () => root.render(
		<AppRouterContext.Provider value={router}>
			<ServerEventsProvider connect={() => ({
				onEvent() {},
				onOpen() {},
				close() {},
			})}>
				<InteractionLayersProvider><DashboardPage initialSnapshot={snapshotFor()} /></InteractionLayersProvider>
			</ServerEventsProvider>
		</AppRouterContext.Provider>,
	));
	await settle(win, pending, 25);
	return doc;
}

async function settle(win: Window & typeof globalThis, pending: PendingFetch[], fallbackBudget: TimeBudget = 25) {
	await act(async () => {
		while (pending.length) {
			const next = pending.shift()!;
			if (next.url.pathname === "/api/daily-goal") {
				next.resolve(Response.json(makeDailyGoalSnapshot()));
				continue;
			}
			const requested = parseTimeBudget(next.url.searchParams.get("budget"));
			const skipped = new Set((next.url.searchParams.get("skip") ?? "").split(",").filter(Boolean));
			next.resolve(Response.json(snapshotFor(requested ?? fallbackBudget, skipped.size ? skipped : undefined)));
			await Promise.resolve();
			await Promise.resolve();
		}
	});
}

function click(win: Window & typeof globalThis, element: Element | null) {
	assert.ok(element, "expected element to click");
	element.dispatchEvent(new win.Event("click", { bubbles: true }));
}

function setInput(win: Window & typeof globalThis, inputElement: HTMLInputElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set;
	setter?.call(inputElement, value);
	inputElement.dispatchEvent(new win.Event("input", { bubbles: true }));
}

function heroTitle(doc: Document): string | null | undefined {
	return doc.querySelector('[data-testid="dashboard-next-actions"] h3')?.textContent;
}

it("switches between direct choices, More budgets, custom duration and unlimited without persisting the selection", async () => {
	const dom = await setup();
	const pending: PendingFetch[] = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = ((inputArg: RequestInfo | URL) => new Promise<Response>(resolve => {
		pending.push({ url: new URL(String(inputArg), "http://localhost"), resolve });
	})) as typeof fetch;
	try {
		const doc = await renderDashboard(dom, pending);
		const expected = snapshotFor().recommendationsByBudget;
		assert.equal(doc.querySelector('[data-testid="budget-25"]')?.getAttribute("aria-pressed"), "true");
		assert.equal(doc.querySelector('[data-testid="budget-10"]')?.getAttribute("aria-pressed"), "false");
		assert.equal(doc.querySelector('[data-testid="budget-45"]')?.getAttribute("aria-pressed"), "false");
		assert.equal(heroTitle(doc), expected["25"][0]?.title);
		assert.equal(doc.querySelector('[data-testid="budget-more"]')?.textContent?.trim(), "More");
		assert.equal(doc.querySelector('[data-testid="budget-more-panel"]'), null);

		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-more"]')));
		const panel = doc.querySelector('[data-testid="budget-more-panel"]');
		assert.ok(panel);
		for (const id of ["budget-60", "budget-90", "budget-unlimited", "budget-custom-input", "budget-custom-apply"]) {
			assert.ok(doc.querySelector(`[data-testid="${id}"]`), `More offers ${id}`);
		}

		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-60"]')));
		assert.equal(doc.querySelector('[data-testid="budget-more-panel"]'), null);
		assert.equal(heroTitle(doc), expected["60"][0]?.title);
		assert.equal(doc.querySelector('[data-testid="budget-more"]')?.textContent?.trim(), "60 min");
		assert.equal(pending.length, 0, "a preset budget already present in the snapshot needs no request");

		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-more"]')));
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-90"]')));
		assert.equal(heroTitle(doc), expected["90"][0]?.title);
		assert.equal(doc.querySelector('[data-testid="budget-more"]')?.textContent?.trim(), "90 min");

		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-more"]')));
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-unlimited"]')));
		assert.equal(heroTitle(doc), expected.unlimited[0]?.title);
		assert.equal(doc.querySelector('[data-testid="budget-more"]')?.textContent?.trim(), "No time limit");
		await act(async () => click(dom.win, doc.getElementById("today-Suggestions")));
		assert.ok(!(doc.getElementById("today-panel")?.textContent ?? "").includes("over "), "unlimited never warns about a limit");
		assert.ok(!doc.getElementById("today-panel")?.textContent?.includes("No other suggestions"));

		// Custom duration asks the server to calculate for the actual selection.
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-more"]')));
		const customInput = doc.querySelector<HTMLInputElement>('[data-testid="budget-custom-input"]')!;
		await act(async () => setInput(dom.win, customInput, "37"));
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-custom-apply"]')));
		assert.equal(pending.length, 1);
		assert.equal(pending[0]?.url.pathname, "/api/dashboard");
		assert.equal(pending[0]?.url.searchParams.get("budget"), "37");
		assert.match(doc.getElementById("today-panel")?.textContent ?? "", /Updating suggestions/);
		await act(async () => pending.shift()!.resolve(new Response(null, { status: 503 })));
		assert.match(doc.getElementById("today-panel")?.textContent ?? "", /Could not load suggestions for 37 minutes/);
		await act(async () => click(dom.win, doc.querySelector('[data-testid="dashboard-refresh-error"] button')));
		await settle(dom.win, pending, 37);
		assert.equal(heroTitle(doc), snapshotFor(37).recommendationsByBudget["37"]![0]?.title);
		assert.equal(doc.querySelector('[data-testid="budget-more"]')?.textContent?.trim(), "37 min");
		await act(async () => click(dom.win, doc.getElementById("today-Suggestions")));
		assert.match(doc.getElementById("today-panel")?.textContent ?? "", /No other suggestions for 37 minutes\./);

		// Returning to a cached duration must survive a late response for a different duration.
		for (const minutes of ["38", "37"]) {
			await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-more"]')));
			const input = doc.querySelector<HTMLInputElement>('[data-testid="budget-custom-input"]')!;
			await act(async () => setInput(dom.win, input, minutes));
			await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-custom-apply"]')));
		}
		await settle(dom.win, pending);
		assert.equal(heroTitle(doc), snapshotFor(37).recommendationsByBudget["37"]![0]?.title);
		// Invalid custom durations are rejected without changing the current budget.
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-more"]')));
		for (const invalid of ["0", "1441", "1.5", ""]) {
			const candidate = doc.querySelector<HTMLInputElement>('[data-testid="budget-custom-input"]')!;
			await act(async () => setInput(dom.win, candidate, invalid));
			await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-custom-apply"]')));
			assert.equal(pending.length, 0, `invalid custom duration ${JSON.stringify(invalid)} does not fetch`);
			assert.ok(doc.querySelector('[data-testid="budget-custom-error"]'), "shows honest validation for invalid custom duration");
			assert.equal(doc.querySelector('[data-testid="budget-more"]')?.textContent?.trim(), "37 min");
		}

		// Too-short custom time keeps the real estimate and marks it honestly.
		const shortInput = doc.querySelector<HTMLInputElement>('[data-testid="budget-custom-input"]')!;
		await act(async () => setInput(dom.win, shortInput, "5"));
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-custom-apply"]')));
		assert.equal(pending.length, 1);
		await settle(dom.win, pending, 5);
		assert.equal(heroTitle(doc), snapshotFor(5).recommendationsByBudget["5"]![0]?.title);
		const shortHero = doc.querySelector('[data-testid="dashboard-next-actions"]')?.textContent ?? "";
		assert.match(shortHero, /~35 min/);
		assert.match(shortHero, /This suggestion exceeds 5 min\. Start only if you have extra time\./);
		assert.equal(dom.storage.size, 0, "budget selection is never persisted");
	} finally {
		globalThis.fetch = originalFetch;
	}
});

it("selects only for the current unit and starts each fresh mount again at 25 minutes", async () => {
	const dom = await setup();
	const pending: PendingFetch[] = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = ((inputArg: RequestInfo | URL) => new Promise<Response>(resolve => {
		pending.push({ url: new URL(String(inputArg), "http://localhost"), resolve });
	})) as typeof fetch;
	try {
		const doc = await renderDashboard(dom, pending);
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-45"]')));
		assert.equal(heroTitle(doc), snapshotFor().recommendationsByBudget["45"][0]?.title);
		assert.equal(doc.querySelector('[data-testid="budget-45"]')?.getAttribute("aria-pressed"), "true");
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-more"]')));
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-unlimited"]')));
		assert.equal(doc.querySelector('[data-testid="budget-more"]')?.textContent?.trim(), "No time limit");
		await dom.cleanup();
		cleanupDom = undefined;
		const second = await setup();
		try {
			const nextPending: PendingFetch[] = [];
			globalThis.fetch = ((inputArg: RequestInfo | URL) => new Promise<Response>(resolve => {
				nextPending.push({ url: new URL(String(inputArg), "http://localhost"), resolve });
			})) as typeof fetch;
			const nextDoc = await renderDashboard(second, nextPending);
			assert.equal(nextDoc.querySelector('[data-testid="budget-25"]')?.getAttribute("aria-pressed"), "true");
			assert.equal(nextDoc.querySelector('[data-testid="budget-45"]')?.getAttribute("aria-pressed"), "false");
			assert.equal(heroTitle(nextDoc), snapshotFor().recommendationsByBudget["25"][0]?.title);
		} finally {
			await second.cleanup();
			cleanupDom = undefined;
		}
	} finally {
		globalThis.fetch = originalFetch;
	}
});

it("keeps a deferred suggestion out of later budgets and sends it along when refreshing a custom duration", async () => {
	const dom = await setup();
	const pending: PendingFetch[] = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = ((inputArg: RequestInfo | URL) => new Promise<Response>(resolve => {
		pending.push({ url: new URL(String(inputArg), "http://localhost"), resolve });
	})) as typeof fetch;
	try {
		const doc = await renderDashboard(dom, pending);
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-45"]')));
		const deferredId = "roadmap_node:b35:node_b35";
		const deferredTitle = snapshotFor(45).recommendationsByBudget["45"]![0]!.title;
		assert.equal(heroTitle(doc), deferredTitle);
		const showAnother = [...doc.querySelectorAll('[data-testid="dashboard-next-actions"] button')]
			.find(button => button.textContent?.trim() === "Show another");
		assert.ok(showAnother);
		await act(async () => click(dom.win, showAnother));
		assert.equal(pending.length, 1);
		assert.equal(pending[0]?.url.searchParams.get("skip"), deferredId);
		assert.equal(pending[0]?.url.searchParams.get("budget"), "45");
		await settle(dom.win, pending, 45);
		assert.equal(heroTitle(doc), snapshotFor(45, new Set([deferredId])).recommendationsByBudget["45"]![0]?.title);
		assert.ok(!(doc.body.textContent ?? "").includes(deferredTitle), "deferred suggestion is hidden at 45 minutes");

		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-more"]')));
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-60"]')));
		assert.equal(heroTitle(doc), snapshotFor(60, new Set([deferredId])).recommendationsByBudget["60"]![0]?.title);
		assert.ok(!(doc.body.textContent ?? "").includes(deferredTitle), "deferred suggestion does not return at 60 minutes");

		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-more"]')));
		const customInput = doc.querySelector<HTMLInputElement>('[data-testid="budget-custom-input"]')!;
		await act(async () => setInput(dom.win, customInput, "37"));
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-custom-apply"]')));
		assert.equal(pending.length, 1);
		assert.equal(pending[0]?.url.searchParams.get("skip"), deferredId);
		assert.equal(pending[0]?.url.searchParams.get("budget"), "37");
		await settle(dom.win, pending, 37);
		assert.equal(heroTitle(doc), snapshotFor(37, new Set([deferredId])).recommendationsByBudget["37"]![0]?.title);
		assert.ok(!(doc.body.textContent ?? "").includes(deferredTitle), "deferred suggestion stays hidden for a custom duration");
	} finally {
		globalThis.fetch = originalFetch;
	}
});

it("retries a failed skip with the currently selected custom budget", async () => {
	const dom = await setup();
	const pending: PendingFetch[] = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = input => new Promise<Response>(resolve => {
		pending.push({ url: new URL(String(input), "http://localhost"), resolve });
	});
	try {
		const doc = await renderDashboard(dom, pending);
		const choose = async (value: string) => {
			await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-more"]')));
			await act(async () => setInput(dom.win, doc.querySelector<HTMLInputElement>('[data-testid="budget-custom-input"]')!, value));
			await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-custom-apply"]')));
		};
		await choose("37");
		await settle(dom.win, pending);
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-25"]')));
		await act(async () => click(dom.win, [...doc.querySelectorAll("button")].find(b => b.textContent?.trim() === "Show another")!));
		await act(async () => pending.shift()!.resolve(new Response(null, { status: 503 })));
		await choose("37");
		await act(async () => click(dom.win, doc.querySelector('[data-testid="dashboard-skip-error"] button')));
		assert.equal(pending[0]?.url.searchParams.get("budget"), "37");
		await settle(dom.win, pending);
		assert.ok(heroTitle(doc));
		await choose("1");
		await act(async () => pending.shift()!.resolve(new Response(null, { status: 503 })));
		assert.match(doc.body.textContent ?? "", /Could not load suggestions for 1 minute\./);

		// Switching to an uncached custom duration while a skip is in flight keeps a retry path if it fails.
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-25"]')));
		await act(async () => click(dom.win, [...doc.querySelectorAll("button")].find(b => b.textContent?.trim() === "Show another")!));
		await choose("38");
		assert.equal(pending.length, 2);
		await act(async () => pending.shift()!.resolve(new Response(null, { status: 503 })));
		await act(async () => pending.shift()!.resolve(new Response(null, { status: 503 })));
		assert.ok(doc.querySelector('[data-testid="dashboard-refresh-error"]'), "shows refresh error when uncached custom budget fails");
		await act(async () => click(dom.win, doc.querySelector('[data-testid="dashboard-refresh-error"] button')));
		assert.equal(pending[0]?.url.searchParams.get("budget"), "38");
		await settle(dom.win, pending, 38);
		assert.equal(heroTitle(doc), snapshotFor(38).recommendationsByBudget["38"]![0]?.title);
		assert.ok(doc.querySelector('[data-testid="dashboard-skip-error"]'), "refreshing suggestions cannot acknowledge an unrelated failed skip");
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-25"]')));
		const kept = heroTitle(doc);
		await act(async () => click(dom.win, doc.querySelector('[data-testid="dashboard-skip-error"] button')));
		assert.equal(pending[0]?.url.searchParams.get("budget"), "25");
		await settle(dom.win, pending);
		assert.notEqual(heroTitle(doc), kept);
		assert.equal(doc.querySelector('[data-testid="dashboard-skip-error"]'), null);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

it("keeps a due independent check ahead of shorter revealing cards without claiming nothing fits", async () => {
	const dom = await setup();
	const pending: PendingFetch[] = [];
	const originalFetch = globalThis.fetch;
	const dueCheck: RecommendedAction = {
		id: "blind_retest:c1",
		kind: "blind_retest",
		title: "Independent check on Integration",
		reason: "Due independent verification before revealing cards.",
		estimatedMinutes: 10,
		priorityScore: 100,
		competencyIds: ["c1"],
		launch: { type: "navigate", href: "/chat/new?mode=practice" },
	};
	const cards: RecommendedAction = {
		id: "flashcards:due",
		kind: "flashcards",
		title: "Review due flashcards",
		reason: "5 cards due.",
		estimatedMinutes: 5,
		priorityScore: 60,
		launch: { type: "navigate", href: "/plugins/flashcards/due" },
	};
	const tightSnapshot: DashboardSnapshot = {
		...snapshotFor(),
		recommendationsByBudget: {
			...snapshotFor().recommendationsByBudget,
			"5": [dueCheck, cards],
		},
	};
	globalThis.fetch = input => new Promise<Response>(resolve => {
		pending.push({ url: new URL(String(input), "http://localhost"), resolve });
	});
	try {
		const doc = await renderDashboard(dom, pending);
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-more"]')));
		await act(async () => setInput(dom.win, doc.querySelector<HTMLInputElement>('[data-testid="budget-custom-input"]')!, "5"));
		await act(async () => click(dom.win, doc.querySelector('[data-testid="budget-custom-apply"]')));
		await act(async () => pending.shift()!.resolve(new Response(JSON.stringify(tightSnapshot), { status: 200, headers: { "content-type": "application/json" } })));
		assert.equal(heroTitle(doc), dueCheck.title);
		const heroText = doc.querySelector('[data-testid="dashboard-next-actions"]')?.textContent ?? "";
		assert.match(heroText, /This suggestion exceeds 5 min\. Start only if you have extra time\./);
		assert.ok(!heroText.includes("No remaining option fits 5 min"));
		await act(async () => click(dom.win, doc.getElementById("today-Suggestions")));
		const panelText = doc.getElementById("today-panel")?.textContent ?? "";
		assert.match(panelText, /Review due flashcards/);
		assert.ok(!panelText.includes("over 5 min"));
	} finally {
		globalThis.fetch = originalFetch;
	}
});
