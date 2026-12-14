import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { computeUserAdjustmentStats } from "../src/core/index.ts";
import type { GoalWithReadiness, LearningGoal, SessionMemoryPanelView } from "../src/core/index.ts";

it("shows a card review even when the daily minute is allocated to another subject", async () => {
	const { projectActivityInsights, rebuildActivityIndex } = await import("../src/core/activity/index-model.ts");
	const { ActivityInsightsPage } = await import("../components/activity/activity-insights-page.tsx");
	const { ServerEventsProvider } = await import("../components/server-events.tsx");
	const day = "2026-12-10";
	const index = rebuildActivityIndex({
		chats: [],
		flashcardsWatermark: {
			revision: 1, reviewCount: 2, byDay: { [day]: 2 },
			groups: { [day]: [{ subject: "Maths", hour: 10, count: 1 }, { subject: "French", hour: 12, count: 1 }] },
		},
	});
	const insights = projectActivityInsights({
		index, competencies: [], evidence: [], rangeDays: 84,
		subjectFilter: "French", now: new Date(day + "T13:00:00"),
	});
	assert.equal(insights.summary.totalMinutes, 0);
	const html = renderToStaticMarkup(<ServerEventsProvider><ActivityInsightsPage initialInsights={insights} /></ServerEventsProvider>);
	assert.doesNotMatch(html, /No study sessions in the past week/);
	const { document } = parseHTML(html);
	assert.equal(document.querySelector('[data-date="2026-12-10"]')?.getAttribute("data-level"), "1");
	assert.equal(document.querySelector('[data-date="2026-12-09"]')?.getAttribute("data-level"), "0");
	assert.match(document.querySelector('[data-date="2026-12-10"]')?.getAttribute("aria-label") ?? "", /1 card review/);
});

it("keeps both progress error actions touch-sized and usable", async () => {
	const { MemoryPage } = await import("../components/memory/memory-page.tsx");
	const { ServerEventsProvider } = await import("../components/server-events.tsx");
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	let attempts = 0;
	await withDom(async (url) => {
		if (String(url).includes("/curator/run")) attempts++;
		return Response.json({ error: "Try later" }, { status: 503 });
	}, async ({ render, document }) => {
		await render(<AppRouterContext.Provider value={router}><ServerEventsProvider><MemoryPage initialSnapshot={{
			competencies: [], evidence: [], watchpoints: [], observations: [], curatorState: {},
			adjustmentStats: computeUserAdjustmentStats([]), subjects: [], topicsBySubject: {},
		}} /></ServerEventsProvider></AppRouterContext.Provider>);
		const button = (label: string) => {
			const target = [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent) === label);
			assert.ok(target, label);
			return target;
		};
		await act(async () => button("More Learning Profile options").click());
		await act(async () => button("Update AI study notes").click());
		for (const label of ["Retry", "Dismiss"]) {
			assert.match(button(label).className, /min-h-11/);
			assert.match(button(label).className, /min-w-11/);
			await act(async () => button(label).click());
		}
		assert.equal(attempts, 2);
		assert.equal(document.querySelector('[role="alert"]'), null);
	});
});

it("lists due topics as full topic cards with their mastery stage", async () => {
	const { MemoryPage } = await import("../components/memory/memory-page.tsx");
	const { ServerEventsProvider } = await import("../components/server-events.tsx");
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	const at = "2026-11-28T00:00:00Z";
	const html = renderToStaticMarkup(
		<AppRouterContext.Provider value={router}>
			<ServerEventsProvider><MemoryPage initialSnapshot={{
				competencies: [{
					id: "networks", subject: "Informatik", topic: "TCP/UDP", title: "TCP/UDP",
					aliases: [], goalIds: [], roadmapNodeIds: [], createdAt: at, updatedAt: at,
					state: { competencyId: "networks", masteryStatus: "with_hints", dueState: "blind_retest_due",
						independentProofCount: 0, totalEvidenceCount: 1, excludedEvidenceCount: 0, activeWatchpointCount: 0, explanation: "" },
				}],
				evidence: [], watchpoints: [], observations: [], curatorState: {},
				adjustmentStats: computeUserAdjustmentStats([]), subjects: ["Informatik", "informatik"], topicsBySubject: { Informatik: ["TCP/UDP"], informatik: ["TCP/UDP"] },
			}} /></ServerEventsProvider>
		</AppRouterContext.Provider>,
	);
	assert.match(html, /href="\/activity"/);
	assert.match(html, /Due for Review \(1\)/);
	assert.match(html, /<h3[^>]*>TCP\/UDP<\/h3>/);
	assert.equal([...html.matchAll(/<option\b[^>]*>informatik<\/option>/gi)].length, 1);
	assert.doesNotMatch(html, /No topics match this filter yet/);
});

it("qualifies the same attempts in the session, learning history and topic inspector", async () => {
	const { NodeInspector } = await import("../components/exams/node-inspector.tsx");
	const { MemoryPage } = await import("../components/memory/memory-page.tsx");
	const { ServerEventsProvider } = await import("../components/server-events.tsx");
	const { buildSessionPanelView } = await import("../src/core/learner/brief.ts");
	const at = "2026-11-28T00:00:00Z";
	const original = { outcome:"solved", rung:null, missClass:null, verdict:"OK", gradingMethod:"ai_assessment" } as const;
	const evidence: import("../src/core/index.ts").EvidenceEntry[] = ["uncertain","automated","manual"].map((id) => ({
		id, dedupeKey:id, at, chatId:"chat", subject:"Math", topic:"Groups", competencyIds:["c"],
		sourceKind:"practice", promptSummary:"Order?", original,
		independence:id === "manual" ? undefined : id === "automated" ? "automated" : "uncertain",
		adjustments:id === "manual" ? [{id:"adj",at,actor:"learner",action:"override",reasonCategory:"other",isManualOverride:true,newAssessment:original}] : [],
	}));
	for (const rung of ["R0", null] as const) {
		const id = "help-" + rung;
		evidence.push({ ...evidence[0]!, id, dedupeKey:id, independence:rung ? "assisted" : undefined,
			original:{ ...original, outcome:"solved_with_hints", rung } });
	}
	const labels = ["Independence unverified","Automated check only","Unverified correction","With hints","With hints"];
	const panel = buildSessionPanelView({chatId:"chat",activeProblem:false,evidence,competencies:[],watchpoints:[]});
	assert.deepEqual(panel.recentSessionEvidence.map(e=>e.summaryLabel).sort(),[...labels].sort());
	const node = {id:"n",moduleId:"m",title:"Groups",description:"",estimatedMinutes:20,competencyIds:["c"],prerequisites:[],operators:[]};
	const inspector = renderToStaticMarkup(<NodeInspector node={node} allNodes={[node]} modules={[]} meta={undefined}
		competencies={[]} watchpoints={[]} evidence={evidence} launching={false} saving={false} onClose={()=>{}}
		onLaunch={()=>{}} onSaveNode={async()=>{}} onDeleteNode={async()=>{}} />);
	for (const label of labels) assert.ok(inspector.includes(label),label);
	assert.doesNotMatch(inspector,/Without help/);
	assert.equal(inspector.match(/Solved with Hints \(With hints\)/g)?.length, 2);
	await withDom(async()=>Response.json({}),async ({render,document,domWindow})=>{
		domWindow.location.search = "?subject=Math&topic=Groups&due=1&returnTo=/chat/chat";
		let url = domWindow.location.pathname + domWindow.location.search;
		Object.defineProperty(domWindow, "history", { configurable: true, value: {
			replaceState(_state: unknown, _title: string, next: string) { url = String(next); },
		}});
		const router = { bfcacheId:"fixture",back(){},forward(){},refresh(){},hmrRefresh(){},push(){},replace(){},async prefetch(){} };
		await render(<AppRouterContext.Provider value={router}><ServerEventsProvider><MemoryPage initialSnapshot={{
			evidence, competencies:[], watchpoints:[], observations:[], curatorState:{}, adjustmentStats:computeUserAdjustmentStats(evidence),
			subjects:["Math"], topicsBySubject:{Math:["Groups"]},
		}} /></ServerEventsProvider></AppRouterContext.Provider>);
		const clear = [...document.querySelectorAll("button")].find(b => b.textContent?.includes("Show all topics"));
		assert.ok(clear);
		await act(async () => clear.click());
		assert.deepEqual([...new URL(url, "http://localhost").searchParams], [["returnTo", "/chat/chat"]]);
		const history = [...document.querySelectorAll("button")].find(b=>b.textContent?.includes("History"));
		assert.ok(history);
		await act(async()=>history.click());
		for (const label of labels) assert.ok(document.body.textContent?.includes(label),label);
	});
});

it("keeps a due review primary when the topic has a lesson to resume", async () => {
	const { recommendedActionForTopic } = await import("../components/exams/roadmap-structure.tsx");
	assert.deepEqual(recommendedActionForTopic("provisional_independent", "blind_retest_due", true), {
		mode: "blind_retest", label: "Check Without Hints",
	});
	assert.deepEqual(recommendedActionForTopic("untested", "none", true), {
		mode: "teach", label: "Continue Learning",
	});
});

it("renders the visual roadmap at readable scale with keyboard-selectable topics", async () => {
	const { RoadmapGraph } = await import("../components/exams/roadmap-graph.tsx");
	const nodes = [
		{ id: "hardware", title: "Computer Hardware and System Components", prerequisites: [] },
		{ id: "network", title: "Networking", prerequisites: ["hardware"] },
	] as LearningGoal["nodes"];
	const { document } = parseHTML(renderToStaticMarkup(
		<RoadmapGraph nodes={nodes} metaByNodeId={new Map([
				["hardware", { status: "consolidated", dueState: "refresh_due" }],
				["network", { status: "untested", dueState: "none" }],
			])} selectedNodeId="network" recommendedNodeId="hardware"
			onSelectNode={() => {}} expanded={false} onToggleExpand={() => {}} />,
	));
	const hardware = document.querySelector('[data-testid="plan-node-hardware"]');
	assert.match(hardware?.textContent ?? "", /Confident.*Due for Review/);
	assert.match(document.querySelector('[data-testid="plan-node-network"]')?.textContent ?? "", /Not Started/);
	assert.equal(hardware?.getAttribute("role"), "button");
	assert.equal(hardware?.getAttribute("tabindex"), "0");
	assert.match(hardware?.getAttribute("aria-label") ?? "", /Computer Hardware and System Components.*Up next/);
	assert.equal(document.querySelector('[data-testid="plan-node-network"]')?.getAttribute("aria-pressed"), "true");
	assert.match(document.querySelector('svg[aria-label="Visual Map"]')?.getAttribute("style") ?? "", /width:\s*\d+px/);
	assert.ok(document.querySelector('svg[aria-label="Visual Map"] path[marker-end]'));
});

function createMemoryStorage(): Storage {
	const map = new Map<string, string>();
	return {
		get length() {
			return map.size;
		},
		clear() {
			map.clear();
		},
		getItem(key: string) {
			return map.has(key) ? map.get(key)! : null;
		},
		key(index: number) {
			return Array.from(map.keys())[index] ?? null;
		},
		removeItem(key: string) {
			map.delete(key);
		},
		setItem(key: string, value: string) {
			map.set(key, String(value));
		},
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

/**
 * The study calendar settings endpoint for calendar renders: GET serves the
 * stored record (defaults before the first save), PUT stores what it gets.
 * Every other request goes to `fetcher`.
 */
function withCalendarApi(fetcher: typeof fetch, state: { stored: Record<string, unknown> | null; puts: Record<string, unknown>[]; fail?: boolean } = { stored: null, puts: [] }): typeof fetch {
	return (async (url, opts) => {
		if (String(url) !== "/api/study-calendar") return fetcher(url, opts);
		if (state.fail) return Response.json({ error: "Storage unavailable" }, { status: 503 });
		if (opts?.method === "PUT") {
			const body = JSON.parse(String(opts.body)) as Record<string, unknown>;
			state.puts.push(body);
			state.stored = { ...(body.settings as Record<string, unknown>), updatedAt: new Date(Date.UTC(2026, 11, 14, 12, 0, state.puts.length)).toISOString() };
			return Response.json({ settings: state.stored });
		}
		return Response.json(state.stored ? { settings: state.stored, stored: true }
			: { settings: { version: 1, weekly: [90, 90, 90, 90, 90, 60, 0], daysOff: [], dateMinutes: {}, subjects: {}, done: {}, updatedAt: new Date(0).toISOString() }, stored: false });
	}) as typeof fetch;
}

async function withDom(
	fetcher: typeof fetch,
	run: (env: {
		render: (node: React.ReactNode) => Promise<void>;
		document: Document;
		domWindow: ReturnType<typeof parseHTML>["window"];
		sessionStorage: Storage;
	}) => Promise<void>,
) {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const storage = createMemoryStorage();
	Object.defineProperty(dom.window, "sessionStorage", { configurable: true, value: storage });
	Object.defineProperty(dom.window, "location", {
		configurable: true,
		value: { search: "", pathname: "/exams/goal-tab-switch", href: "http://localhost/exams/goal-tab-switch" },
	});
	Object.defineProperty(dom.window, "matchMedia", {
		configurable: true,
		value: () => ({
			matches: false,
			media: "",
			onchange: null,
			addEventListener() {},
			removeEventListener() {},
			addListener() {},
			removeListener() {},
			dispatchEvent: () => false,
		}),
	});
	Object.defineProperty(dom.window, "requestAnimationFrame", {
		configurable: true,
		value: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
	});
	Object.defineProperty(dom.window, "cancelAnimationFrame", {
		configurable: true,
		value: (id: number) => clearTimeout(id),
	});
	let active: Element = dom.document.body;
	Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => active });
	const proto = dom.window.HTMLElement.prototype;
	const oldFocus = Object.getOwnPropertyDescriptor(proto, "focus");
	const oldBlur = Object.getOwnPropertyDescriptor(proto, "blur");
	Object.defineProperty(proto, "focus", {
		configurable: true,
		writable: true,
		value(this: HTMLElement) {
			active = this;
		},
	});
	Object.defineProperty(proto, "blur", {
		configurable: true,
		writable: true,
		value(this: HTMLElement) {
			active = dom.document.body;
			this.dispatchEvent(new dom.window.Event("focusout", { bubbles: true }));
		},
	});
	class StubEventSource {
		addEventListener() {}
		removeEventListener() {}
		close() {}
	}
	const globals = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		CustomEvent: dom.window.CustomEvent,
		Event: dom.window.Event,
		EventSource: StubEventSource,
		sessionStorage: storage,
		requestAnimationFrame: dom.window.requestAnimationFrame,
		cancelAnimationFrame: dom.window.cancelAnimationFrame,
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: fetcher,
	};
	const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
	for (const [k, v] of Object.entries(globals)) {
		Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
	}

	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.querySelector("#root")!);
	try {
		await run({
			render: async (node) => {
				await act(async () => {
					root.render(node);
				});
			},
			document: dom.document,
			domWindow: dom.window,
			sessionStorage: storage,
		});
	} finally {
		await act(async () => {
			root.unmount();
		});
		if (oldFocus) Object.defineProperty(proto, "focus", oldFocus);
		else Reflect.deleteProperty(proto, "focus");
		if (oldBlur) Object.defineProperty(proto, "blur", oldBlur);
		else Reflect.deleteProperty(proto, "blur");
		for (const [k, desc] of saved) {
			if (desc) Object.defineProperty(globalThis, k, desc);
			else Reflect.deleteProperty(globalThis, k);
		}
	}
}

describe("Wave 12 UI & workflow regressions", () => {
	it("puts weak spots above a collapsed log with every recorded answer", async () => {
		const recentSessionEvidence = Array.from({ length: 51 }, (_, i) => ({
			id: `answer-${i + 1}`, at: "2026-11-28T00:00:00Z", topic: `Answer ${i + 1}`,
			outcome: "solved", helpLabel: "", summaryLabel: "Solved", verdict: "", excluded: false,
		}));
		const panelPayload: SessionMemoryPanelView = {
			spoilerProtected: false, memoryDisabled: false, subject: "Mathematics", topic: "Series",
			competencies: [], hiddenImproveCount: 0, activeTutorContextSummary: [], recentSessionEvidence,
			topicsToImprove: [{ id: "spot", title: "Check endpoints", pattern: "Convergence can differ at the boundary." }],
		};
		const actions: string[] = [];
		const fetcher: typeof fetch = async (url, init) => {
			if (String(url) === "/api/learner/evidence/answer-51/adjust") {
				const { action } = JSON.parse(String(init?.body));
				actions.push(action);
				recentSessionEvidence[50]!.excluded = action === "exclude";
				return Response.json({});
			}
			return Response.json(panelPayload);
		};

		await withDom(fetcher, async (env) => {
			const { ServerEventsProvider } = await import("../components/server-events.tsx");
			const { SessionMemoryPanel } = await import("../components/memory/session-memory-panel.tsx");
			await env.render(<ServerEventsProvider>
				<SessionMemoryPanel chatId="chat-log" open onClose={() => {}} activeProblem={false} />
			</ServerEventsProvider>);
			const panel = env.document.querySelector('[data-testid="session-memory-panel"]')!;
			const summary = Array.from(panel.querySelectorAll("summary")).find((node) => node.textContent?.includes("Recorded answers (51)"));
			assert.ok(summary);
			const log = summary.parentElement!;
			assert.equal(log.tagName, "DETAILS");
			assert.equal(log.hasAttribute("open"), false);
			assert.ok(panel.textContent!.indexOf("Check endpoints") < panel.textContent!.indexOf("Recorded answers (51)"));
			log.setAttribute("open", "");
			assert.equal(log.querySelectorAll("li").length, 51);
			const lastEntry = log.querySelectorAll("li")[50]!;
			assert.match(lastEntry.textContent ?? "", /Answer 51/);
			await act(async () => lastEntry.querySelector("button")!.dispatchEvent(new env.domWindow.Event("click", { bubbles: true })));
			const showExcluded = Array.from(log.querySelectorAll("button")).find((button) => button.textContent?.includes("Show excluded (1)"));
			assert.ok(showExcluded);
			await act(async () => showExcluded.dispatchEvent(new env.domWindow.Event("click", { bubbles: true })));
			const restore = Array.from(log.querySelectorAll("button")).find((button) => button.textContent?.includes("Include in progress again"));
			assert.ok(restore);
			await act(async () => restore.dispatchEvent(new env.domWindow.Event("click", { bubbles: true })));
			assert.deepEqual(actions, ["exclude", "restore"]);
			assert.equal(log.querySelectorAll("li").length, 51);
		});
	});

	it("SessionMemoryPanel toggles open false->true->false cleanly without React hook order errors and keeps Cancel clickable to abort in-flight save", async () => {
		const patchDeferred = deferred<Response>();
		let abortSignal: AbortSignal | null | undefined = null;
		let savedFocus: Record<string, unknown> | undefined;
		const panelPayload: SessionMemoryPanelView = {
			spoilerProtected: false,
			memoryDisabled: false,
			subject: "Mathematics",
			topic: "",
			competencies: [
				{ id: "c1", subject: "Mathematics", title: "Series Convergence", statusLabel: "Getting There", independentProofCount: 1 },
				{ id: "c2", subject: "Mathematics", title: "Improper Integrals", statusLabel: "Needs Practice", independentProofCount: 0 },
			],
			topicsToImprove: [],
			hiddenImproveCount: 0,
			recentSessionEvidence: [],
			activeTutorContextSummary: ["Sharing progress for 2 related topics."],
		};
		const fetcher: typeof fetch = async (url, init) => {
			const s = String(url);
			if (s.startsWith("/api/learner/memory") && (!init?.method || init.method === "GET")) {
				return Response.json(panelPayload);
			}
			if (s.startsWith("/api/learner/memory") && init?.method === "PATCH") {
				abortSignal = init.signal;
				savedFocus = JSON.parse(String(init.body)) as Record<string, unknown>;
				return patchDeferred.promise;
			}
			return Response.json({});
		};

		await withDom(fetcher, async (env) => {
			const { ServerEventsProvider } = await import("../components/server-events.tsx");
			const { SessionMemoryPanel } = await import("../components/memory/session-memory-panel.tsx");
			const wrap = (open: boolean) => (
				<ServerEventsProvider>
					<SessionMemoryPanel chatId="chat-1" open={open} onClose={() => {}} activeProblem={false} />
				</ServerEventsProvider>
			);
			// 1. Mount closed (open=false), then open (open=true), then close, then open again
			await env.render(wrap(false));
			assert.equal(env.document.querySelector('[data-testid="session-memory-panel"]'), null);
			await env.render(wrap(true));
			assert.match(env.document.body.textContent ?? "", /Not set yet · Mathematics/);
			assert.ok(env.document.querySelector('[data-testid="session-memory-panel"]'));
			await env.render(wrap(false));
			assert.equal(env.document.querySelector('[data-testid="session-memory-panel"]'), null);
			await env.render(wrap(true));

			// 2. Open focus editor, verify permanent labels for Subject and Topic
			const changeBtn = Array.from(env.document.querySelectorAll("button")).find((b) =>
				b.textContent?.includes("Change"),
			);
			assert.ok(changeBtn, "Change button must render");
			await act(async () => {
				changeBtn!.dispatchEvent(new env.domWindow.Event("click", { bubbles: true }));
			});
			const labels = Array.from(env.document.querySelectorAll("label")).map((l) => l.textContent?.trim());
			assert.ok(labels.includes("Subject"), "Permanent Subject label must render");
			assert.ok(labels.includes("Topic"), "Permanent Topic label must render");

			// 3. Start Save focus, confirm Cancel stays enabled and aborts the in-flight PATCH!
			const saveBtn = Array.from(env.document.querySelectorAll("button")).find((b) =>
				b.textContent?.includes("Save focus"),
			);
			assert.ok(saveBtn, "Save focus button must render");
			await act(async () => {
				saveBtn!.dispatchEvent(new env.domWindow.Event("click", { bubbles: true }));
			});
			assert.ok(savedFocus);
			assert.ok(!("topic" in savedFocus), "Saving the subject alone must keep automatic focus available");
			const cancelBtn = Array.from(env.document.querySelectorAll("button")).find((b) =>
				b.textContent?.includes("Cancel"),
			);
			assert.ok(cancelBtn, "Cancel button must render while saving");
			assert.equal(cancelBtn!.hasAttribute("disabled"), false, "Cancel must stay clickable while saving");
			await act(async () => {
				cancelBtn!.dispatchEvent(new env.domWindow.Event("click", { bubbles: true }));
			});
			assert.equal(abortSignal?.aborted, true, "Clicking Cancel during save must abort the in-flight request");
			// Verify primary Learning Profile link navigates in the same tab (no forced _blank tab on iPad!)
			const profileLink = Array.from(env.document.querySelectorAll("a")).find((a) =>
				a.textContent?.includes("Learning Profile"),
			);
			assert.ok(profileLink, "Primary Learning Profile link must render");
			assert.notEqual(
				profileLink!.getAttribute("target"),
				"_blank",
				"Primary Learning Profile link must open in the same tab with Back to session return support",
			);
			patchDeferred.resolve(Response.json({ panel: panelPayload }));
		});
	});

	it("ScopeArchitectPanel preserves an outgoing coach message when unmounted (tab switch) before the request fails", async () => {
		const coachReq = deferred<Response>();
		const fetcher: typeof fetch = async (url, init) => {
			if (String(url) === "/api/models") return Response.json({ models: [], providers: [] });
			if (String(url) === "/api/settings") return Response.json({ settings: null });
			if (String(url).includes("/architect") && init?.method === "POST") {
				return coachReq.promise;
			}
			return Response.json({});
		};
		const goal: LearningGoal = {
			id: "goal-tab-switch",
			kind: "exam",
			title: "Physics Midterm",
			subject: "Physics",
			status: "active",
			createdAt: "2026-11-20T00:00:00Z",
			updatedAt: "2026-11-20T00:00:00Z",
			scopeContract: { summary: "", includedTopics: [], excludedTopics: [], permittedAids: [], sourceAnchors: [] },
			modules: [],
			nodes: [],
			materials: [],
			architectRounds: [],
			advisoryPivots: [],
			linkedSessionIds: [],
			linkedExamSimIds: [],
		};

		await withDom(fetcher, async (env) => {
			env.domWindow.HTMLElement.prototype.scrollIntoView = () => {};
			const { ScopeArchitectPanel } = await import("../components/exams/scope-architect-panel.tsx");
			const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
			const panel = <InteractionLayersProvider><ScopeArchitectPanel goal={goal} onUpdated={() => {}} onPlanSaved={() => {}} /></InteractionLayersProvider>;
			await env.render(panel);

			const composer = env.document.querySelector('[data-testid="composer"]');
			assert.ok(composer);
			const statsBar = env.document.querySelector('[data-testid="stats-bar"]');
			assert.ok(statsBar, "Below-composer stats bar should match normal sessions");
			assert.ok(statsBar.querySelector('[data-testid="model-control"]'), "Model control belongs in the below-composer stats bar");
			assert.ok(Array.from(statsBar.querySelectorAll("button")).some((button) => button.textContent?.includes("From Library")));
			const input = composer.querySelector<HTMLElement>('[contenteditable="true"]');
			assert.ok(input, "Composer input should exist");
			await act(async () => {
				input.textContent = "Focus on problem-solving and exam-style questions";
				input.dispatchEvent(new env.domWindow.Event("input", { bubbles: true }));
			});
			await act(async () => {
				composer.dispatchEvent(new env.domWindow.Event("submit", { bubbles: true, cancelable: true }));
			});
			assert.ok(
				env.document.querySelector('[data-testid="pending-coach-message"]')?.textContent?.includes("Focus on problem-solving and exam-style questions"),
			);

			// Simulate switching to another Exam tab (unmounting ScopeArchitectPanel) BEFORE the request fails
			await env.render(<div>Other tab</div>);

			// Now fail the in-flight fetch while unmounted
			await act(async () => {
				coachReq.resolve(new Response(JSON.stringify({ error: "Upstream timeout" }), { status: 500 }));
				await new Promise((r) => setTimeout(r, 10));
			});

			// Switch back to Coach tab (remount ScopeArchitectPanel) -> message MUST be recovered!
			await env.render(panel);
			const bodyText = env.document.body.textContent ?? "";
			assert.ok(
				bodyText.includes("Focus on problem-solving and exam-style questions"),
				"Failed outgoing coach message must survive a tab switch unmount and reappear on return",
			);
		});
	});

	it("StudySection reverts custom interval edits on Escape without saving and displays effective pre-exam cap", async () => {
		const patches: Array<Record<string, unknown>> = [];
		await withDom(async () => Response.json({}), async (env) => {
			const { StudySection } = await import("../components/settings/study-section.tsx");
			await env.render(
				<StudySection
					learner={{ consolidatedRefreshDays: 12, examSprintRefreshDays: 20 }}
					onLearnerChange={() => true}
					onLearnerPatch={(p) => {
						patches.push(p as Record<string, unknown>);
						return true;
					}}
				/>,
			);

			// Custom intervals is automatically open when custom values are set
			const text = env.document.body.textContent ?? "";
			assert.ok(text.includes("Pre-exam review cap (days)"), "Pre-exam label must identify it as a cap");
			assert.ok(text.includes("effective right now: 12 days"), "Hint must show effective min(normal, cap) days");

			const input = env.document.querySelector<HTMLInputElement>('[data-testid="input-learner-refresh-sprint"]');
			assert.ok(input);
			await act(async () => {
				input.focus();
				input.value = "3";
				input.dispatchEvent(new env.domWindow.Event("input", { bubbles: true }));
			});
			const esc = new env.domWindow.Event("keydown", { bubbles: true, cancelable: true });
			Object.defineProperty(esc, "key", { value: "Escape" });
			await act(async () => {
				input.dispatchEvent(esc);
			});
			assert.equal(patches.length, 0, "Pressing Escape in StudySection interval input must NOT commit changes");
			assert.equal(input.value, "20", "Pressing Escape must restore the previously confirmed value");
		});
	});
});

it("lets learners choose, replace and clear the lesson source without changing the topic", async () => {
	const { NodeInspector } = await import("../components/exams/node-inspector.tsx");
	const node = {
		id: "monitor", moduleId: "m", title: "Monitor design", description: "", estimatedMinutes: 20,
		competencyIds: [], prerequisites: [], operators: [], sourceRef: "library://Course/Theory.md",
	};
	const next = "library://Course/Problems.md";
	const saved: (string | undefined)[] = [];
	await withDom(async () => Response.json({}), async ({ render, document, domWindow }) => {
		await render(<NodeInspector node={node} allNodes={[node]} modules={[]} meta={undefined}
			sourcePaths={[node.sourceRef, next]} competencies={[]} watchpoints={[]} launching={false}
			saving={false} onClose={() => {}} onLaunch={() => {}} onDeleteNode={async () => {}}
			onSaveNode={async updated => {
				assert.equal(updated.id, node.id);
				assert.equal(updated.title, node.title);
				saved.push(updated.sourceRef);
			}} />);
		const edit = Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Edit")!;
		await act(async () => { edit.click(); });
		const input = document.querySelector<HTMLInputElement>("input[list]")!;
		assert.equal(input.value, node.sourceRef);
		assert.deepEqual(Array.from(document.querySelectorAll("datalist option"), o => o.getAttribute("value")), [node.sourceRef, next]);
		for (const value of [next, ""]) {
			await act(async () => {
				Object.getOwnPropertyDescriptor(domWindow.HTMLInputElement.prototype, "value")!.set!.call(input, value);
				input.dispatchEvent(new domWindow.Event("input", { bubbles: true }));
			});
			await act(async () => {
				document.querySelector("form")!.dispatchEvent(new domWindow.Event("submit", { bubbles: true, cancelable: true }));
			});
		}
		assert.deepEqual(saved, [next, undefined]);
	});
});

it("shows a real daily agenda, switches views, moves work off a day and launches the matching topic", async () => {
	const { StudyCalendar } = await import("../components/exams/study-calendar.tsx");
	const { todayDateKey } = await import("../components/ui/study-format.ts");
	const { shiftDay } = await import("../src/core/goals/study-planner.ts");
	const today = todayDateKey();
	const topic = { goalId: "g1", subject: "Concurrency", status: "untested", exams: 0, sources: [],
		node: { id: "n1", title: "Monitor design", estimatedMinutes: 25, prerequisites: [], operators: [] } };
	const goals = [{ goal: { id: "g1", subject: "Concurrency", examDate: shiftDay(today, 30) } }] as GoalWithReadiness[];
	const requests: string[] = [];
	const routes: string[] = [];
	const router = { bfcacheId: "test", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push(path: string) { routes.push(path); }, replace() {}, async prefetch() {} };
	await withDom(withCalendarApi(async (url, opts) => {
		if (String(url).endsWith("/sessions")) {
			requests.push(String(opts?.body));
			return Response.json({ chatId: "lesson-1" });
		}
		assert.equal(url, "/api/goals/g1/study-course");
		return Response.json({ topics: [topic], documents: [] });
	}), async ({ render, document }) => {
		await render(<AppRouterContext.Provider value={router}><StudyCalendar goals={goals} /></AppRouterContext.Provider>);
		const click = async (label: string) => {
			const button = Array.from(document.querySelectorAll("button")).find(b => b.textContent?.includes(label) || b.getAttribute("aria-label") === label);
			assert.ok(button, label);
			await act(async () => { button.click(); });
		};
		await click("Study calendar");
		await click("Month");
		assert.equal(document.querySelectorAll("button[aria-label^='20']").length, 42);
		await click("Week");
		assert.equal(document.querySelectorAll("button[aria-label^='20']").length, 7);
		if (new Date(today + "T12:00:00").getDay() === 0) await click(shiftDay(today, 1));
		assert.match(document.body.textContent!, /Monitor design/);
		await click("Take day off");
		assert.match(document.body.textContent!, /No study sessions pending/);
		await click("Restore day");
		await click("Day");
		// The session spec is visible before launching.
		const agenda = document.body.textContent!;
		assert.match(agenda, /ObjectiveLearn Monitor design and explain it in your own words\./);
		assert.match(agenda, /Review firstNothing to review first\./);
		assert.match(agenda, /Pass whenExplain Monitor design in your own words and answer at least 2 of 3 check questions correctly\./);
		assert.match(agenda, /No source planned/);
		await click("Start");
		const sent = JSON.parse(requests[0]!);
		assert.equal(sent.nodeId, "n1");
		assert.deepEqual(sent.plannedSession, { objective: "Learn Monitor design and explain it in your own words.",
			passCriterion: "Explain Monitor design in your own words and answer at least 2 of 3 check questions correctly.", priorReview: [], sources: [] });
		assert.deepEqual(routes, ["/chat/lesson-1"]);
	});
});

it("calendar tasks list planned sources with pages and exercises and send only ids to the server", async () => {
	const { StudyCalendar } = await import("../components/exams/study-calendar.tsx");
	const { todayDateKey } = await import("../components/ui/study-format.ts");
	const { shiftDay } = await import("../src/core/goals/study-planner.ts");
	const today = todayDateKey();
	const topic = { goalId: "g1", subject: "Concurrency", status: "untested", exams: 0, due: null,
		sources: [{ id: "f-lesson", path: "library://Course/Tema 4.pdf", kind: "theory", page: 12, score: 1, reason: "Topic in file path" },
			{ id: "f-sheet", path: "library://Course/Hoja de problemas 3.pdf", kind: "exercise", page: 2, exercise: "Ejercicio 5", score: 1, reason: "Topic in document text" }],
		review: { prerequisites: [{ nodeId: "sem", title: "Semáforos", status: "with_hints" }], weakSkills: [] },
		node: { id: "n1", title: "Monitores", estimatedMinutes: 25, prerequisites: [], operators: [] } };
	const goals = [{ goal: { id: "g1", subject: "Concurrency", examDate: shiftDay(today, 30) } }] as GoalWithReadiness[];
	const requests: string[] = [];
	const router = { bfcacheId: "test", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	await withDom(withCalendarApi(async (url, opts) => {
		if (String(url).endsWith("/sessions")) { requests.push(String(opts?.body)); return Response.json({ chatId: "c1" }); }
		return Response.json({ topics: [topic], documents: [] });
	}), async ({ render, document }) => {
		await render(<AppRouterContext.Provider value={router}><StudyCalendar goals={goals} /></AppRouterContext.Provider>);
		const click = async (label: string) => {
			const button = Array.from(document.querySelectorAll("button")).find(b => b.textContent?.includes(label) || b.getAttribute("aria-label") === label);
			assert.ok(button, label);
			await act(async () => { button.click(); });
		};
		await click("Study calendar");
		await act(async () => { await new Promise(r => setTimeout(r, 0)); });
		if (new Date(today + "T12:00:00").getDay() === 0) await click(shiftDay(today, 1));
		await click("Day");
		const text = document.body.textContent!;
		assert.match(text, /Prerequisite: Semáforos \(With Hints\)/);
		assert.match(text, /Read · Tema 4\.pdf · p\. 12/);
		assert.match(text, /Exercise · Hoja de problemas 3\.pdf · p\. 2 · Ejercicio 5/);
		await click("Start");
		const sent = JSON.parse(requests[0]!);
		assert.deepEqual(sent.plannedSession.sources, [
			{ sourceId: "f-lesson", role: "read", pages: [12] },
			{ sourceId: "f-sheet", role: "exercise", pages: [2], exercises: ["Ejercicio 5"] }]);
		assert.ok(!requests[0]!.includes("library://"), "paths are resolved by the server");
	});
});

it("the session view shows planned-source read status and flags unavailable sources", async () => {
	const { SessionPlanStatus } = await import("../components/session-plan-status.tsx");
	const plan = { id: "p", objective: "Learn Monitores", passCriterion: "Answer 2 of 3", priorReview: [],
		sources: [{ sourceId: "a", path: "library://C/Tema 4.pdf", role: "read", pages: [3, 4] }, { sourceId: "b", path: "library://C/Examen.pdf", role: "exercise" }],
		dropped: [{ sourceId: "x", reason: "not_permitted" }],
		readStatus: [{ sourceId: "a", state: "partial", pagesRead: [3], updatedAt: "" }, { sourceId: "b", state: "pending", updatedAt: "" }] } as const;
	const later = { ...plan, readStatus: [{ sourceId: "a", state: "read", pagesRead: [3, 4], updatedAt: "" },
		{ sourceId: "b", state: "unavailable", reason: "It is no longer permitted in this session.", updatedAt: "" }] };
	const urls: string[] = [];
	await withDom(async url => { urls.push(String(url)); return Response.json({ plannedSession: later }); }, async ({ render, document }) => {
		await render(<SessionPlanStatus chatId="c1" initial={plan as never} refreshKey="ready" />);
		await act(async () => { await new Promise(r => setTimeout(r, 0)); });
		const text = document.body.textContent!;
		assert.deepEqual(urls, ["/api/chats/c1?view=plan"]);
		assert.match(text, /Session plan · 1 of 2 planned sources read · 2 unavailable/);
		assert.match(text, /Tema 4\.pdf · p\. 3, 4 · Read/);
		assert.match(text, /Examen\.pdf · Unavailable · It is no longer permitted in this session\./);
		assert.match(text, /1 planned source was left out: not permitted in this session\./);
	});
});

it("material review rows show the justification and save a learner rating with a note", async () => {
	const { StudyCalendar } = await import("../components/exams/study-calendar.tsx");
	const { todayDateKey } = await import("../components/ui/study-format.ts");
	const { shiftDay } = await import("../src/core/goals/study-planner.ts");
	const goals = [{ goal: { id: "g1", subject: "Redes", examDate: shiftDay(todayDateKey(), 30) } }] as GoalWithReadiness[];
	const doc = { id: "f1", path: "library://Redes/Tema 1 2019.pdf", kind: "theory", reason: "Theory notes or slides",
		obsolete: { reason: "Older year (2019 vs 2023)", by: "library://Redes/Tema 1 2023.pdf" },
		worth: "redundant", suggestedWorth: "redundant", worthReason: "Older year (2019 vs 2023): library://Redes/Tema 1 2023.pdf is the current version." };
	let current: Record<string, unknown> = doc;
	const patches: unknown[] = [];
	await withDom(withCalendarApi(async (url, opts) => {
		if (opts?.method === "PATCH") {
			assert.equal(url, "/api/goals/g1/material-review");
			const body = JSON.parse(String(opts.body));
			patches.push(body);
			current = { ...doc, worth: body.worth, override: { worth: body.worth, note: body.note, updatedAt: "2026-12-14T10:00:00Z" } };
			return Response.json({ materialOverrides: {} });
		}
		return Response.json({ topics: [], documents: [current] });
	}), async ({ render, document, domWindow }) => {
		const router = { bfcacheId: "test", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
		await render(<AppRouterContext.Provider value={router}><StudyCalendar goals={goals} /></AppRouterContext.Provider>);
		const open = Array.from(document.querySelectorAll("button")).find(b => b.textContent?.includes("Study calendar"))!;
		await act(async () => { open.click(); });
		await act(async () => { await new Promise(r => setTimeout(r, 0)); });
		const text = document.body.textContent!;
		assert.match(text, /Material review · 1 files/);
		assert.match(text, /Redundant · suggested/);
		assert.match(text, /Older version · Older year \(2019 vs 2023\) · current: library:\/\/Redes\/Tema 1 2023\.pdf/);
		const select = document.querySelector<HTMLSelectElement>("select[aria-label='Rating for Tema 1 2019.pdf']")!;
		assert.deepEqual(Array.from(select.querySelectorAll("option"), o => o.getAttribute("value")),
			["", "essential", "complementary", "on_demand", "redundant", "discarded"]);
		const save = () => Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Save")!;
		assert.equal(save().disabled, true);
		assert.equal(document.querySelector<HTMLInputElement>("input[aria-label='Note for Tema 1 2019.pdf']")!.disabled, true,
			"a note needs a rating");
		await act(async () => {
			for (const option of select.querySelectorAll("option")) option.toggleAttribute("selected", option.getAttribute("value") === "complementary");
			if (select.value !== "complementary") Object.defineProperty(select, "value", { configurable: true, value: "complementary" });
			select.dispatchEvent(new domWindow.Event("change", { bubbles: true }));
		});
		const note = document.querySelector<HTMLInputElement>("input[aria-label='Note for Tema 1 2019.pdf']")!;
		await act(async () => {
			Object.getOwnPropertyDescriptor(domWindow.HTMLInputElement.prototype, "value")!.set!.call(note, "Tiene ejercicios resueltos");
			note.dispatchEvent(new domWindow.Event("input", { bubbles: true }));
		});
		await act(async () => {
			document.querySelector("details form")!.dispatchEvent(new domWindow.Event("submit", { bubbles: true, cancelable: true }));
		});
		await act(async () => { await new Promise(r => setTimeout(r, 0)); });
		assert.deepEqual(patches, [{ sourceId: "f1", worth: "complementary", note: "Tiene ejercicios resueltos" }]);
		assert.match(document.body.textContent!, /Complementary · your rating · Suggested redundant: Older year/);
		assert.match(document.body.textContent!, /Your note: Tiene ejercicios resueltos/);
	});
});

it("exam analysis shows per-topic frequency, weight, types, difficulty and prerequisites, and says when no past exams exist", async () => {
	const { StudyCalendar } = await import("../components/exams/study-calendar.tsx");
	const { todayDateKey } = await import("../components/ui/study-format.ts");
	const { shiftDay } = await import("../src/core/goals/study-planner.ts");
	const { analyzeExams, summarizeExamAnalysis } = await import("../src/core/goals/exam-analysis.ts");
	const node = (id: string, title: string) => ({ id, moduleId: "m", title, description: "", operators: [], competencyIds: [], prerequisites: [], estimatedMinutes: 20 });
	const nodes = [node("sem", "Semáforos"), node("mon", "Monitores"), node("mem", "Memoria virtual")];
	const page = (text: string) => [{ number: 1, text }];
	const analysis = analyzeExams([
		{ id: "a", path: "library://SO/Examen enero 2023.pdf", pages: page("Ejercicio 1 (3 puntos)\nImplementa un monitor con semáforos para el buffer.\nEjercicio 2 (1 punto)\nDefine semáforo.") },
		{ id: "b", path: "library://SO/Examen junio 2024.pdf", pages: page("Ejercicio 1 (4 puntos)\nDiseña un monitor para el puente usando semáforos.") },
	], nodes);
	const topic = (n: typeof nodes[number]) => ({ goalId: "g1", subject: "Sistemas", status: "consolidated", exams: 0, sources: [], due: null,
		node: n, ...(analysis.topics[n.id] ? { examStats: analysis.topics[n.id] } : {}) });
	const goals = [
		{ goal: { id: "g1", subject: "Sistemas", examDate: shiftDay(todayDateKey(), 30) } },
		{ goal: { id: "g2", subject: "Redes", examDate: shiftDay(todayDateKey(), 30) } },
	] as GoalWithReadiness[];
	await withDom(withCalendarApi(async url => String(url).includes("/g1/")
		? Response.json({ topics: nodes.map(topic), documents: [], examAnalysis: summarizeExamAnalysis(analysis) })
		: Response.json({ topics: [{ ...topic(nodes[0]!), goalId: "g2", subject: "Redes", examStats: undefined }], documents: [],
			examAnalysis: summarizeExamAnalysis(analyzeExams([], nodes)) })),
	async ({ render, document }) => {
		const router = { bfcacheId: "test", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
		await render(<AppRouterContext.Provider value={router}><StudyCalendar goals={goals} /></AppRouterContext.Provider>);
		const open = Array.from(document.querySelectorAll("button")).find(b => b.textContent?.includes("Study calendar"))!;
		await act(async () => { open.click(); });
		await act(async () => { await new Promise(r => setTimeout(r, 0)); });
		const text = document.body.textContent!;
		assert.match(text, /Exam analysis · 2 past exams/);
		assert.match(text, /Sistemas · 2 sittings \(January 2023, June 2024\) · 3 exercises/);
		assert.match(text, /Monitores88% of points/);
		assert.match(text, /In 2\/2 sittings · 2 exercises · last June 2024/);
		// Types are weighted by points (4 vs 3).
		assert.match(text, /Design 57% · Code writing 43%/);
		assert.match(text, /Medium · Average of 2 exercises\. Hardest: Ejercicio 1 \(January 2023\)/);
		assert.match(text, /Easy · .*1 pt, 0\.5× the paper's average/);
		assert.match(text, /Needs: Semáforos \(suggested · 2 of 2 past-exam exercises on this topic also use "Semáforos"\)/);
		assert.match(text, /1 topic not seen in these exams\./);
		assert.match(text, /Redes · No past exams found/);
	});
});

it("study calendar: moves browser data to the server once, edits one date's minutes from day and month view, and applies a priority option", async () => {
	const { StudyCalendar } = await import("../components/exams/study-calendar.tsx");
	const { todayDateKey } = await import("../components/ui/study-format.ts");
	const { shiftDay } = await import("../src/core/goals/study-planner.ts");
	const today = todayDateKey();
	const tomorrow = shiftDay(today, 1);
	const node = (id: string, title: string) => ({ id, moduleId: "m", title, description: "", estimatedMinutes: 30, prerequisites: [], operators: [], competencyIds: [] });
	const topics = [node("t1", "Semáforos"), node("t2", "Monitores"), node("t3", "Paso de mensajes"), node("t4", "Interbloqueo"), node("t5", "Planificación")]
		.map(n => ({ goalId: "g1", subject: "Concurrency", status: "untested", exams: 0, due: null, sources: [], deadline: shiftDay(today, 3), node: n }));
	const goals = [{ goal: { id: "g1", subject: "Concurrency", title: "Final", examDate: shiftDay(today, 3) } }] as GoalWithReadiness[];
	const storage = createMemoryStorage();
	const legacy = { weekly: [60, 60, 60, 60, 60, 60, 60], daysOff: [], done: { old: { date: "2026-12-01", minutes: 20, subject: "Concurrency", title: "Intro" } } };
	storage.setItem("learnharness.study-calendar.v1", JSON.stringify(legacy));
	const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
	Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: storage });
	const server = { stored: null as Record<string, unknown> | null, puts: [] as Record<string, unknown>[] };
	const router = { bfcacheId: "test", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	try {
		await withDom(withCalendarApi(async () => Response.json({ topics, documents: [] }), server), async ({ render, document, domWindow }) => {
			const tick = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); });
			const button = (label: string) => Array.from(document.querySelectorAll("button"))
				.find(b => b.textContent === label || b.getAttribute("aria-label")?.startsWith(label) || b.textContent?.startsWith(label));
			const click = async (label: string) => {
				const target = button(label);
				assert.ok(target, label);
				await act(async () => { target.click(); });
				await tick();
			};
			const type = async (selector: string, value: string) => {
				const input = document.querySelector<HTMLInputElement>(selector);
				assert.ok(input, selector);
				await act(async () => {
					Object.getOwnPropertyDescriptor(domWindow.HTMLInputElement.prototype, "value")!.set!.call(input, value);
					input.dispatchEvent(new domWindow.Event("input", { bubbles: true }));
				});
				await tick();
			};
			await render(<AppRouterContext.Provider value={router}><StudyCalendar goals={goals} /></AppRouterContext.Provider>);
			await click("Study calendar");

			// The browser-only record is sent once as browser data and the cache now mirrors the server.
			assert.equal(server.puts.length, 1);
			assert.equal(server.puts[0]!.source, "browser");
			assert.deepEqual((server.puts[0]!.settings as { weekly: number[] }).weekly, legacy.weekly);
			const cache = JSON.parse(storage.getItem("learnharness.study-calendar.v1")!);
			assert.equal(cache.synced, true);
			assert.deepEqual(Object.keys(cache.settings.done), ["old"]);

			// Not enough time before the exam: coverage and concrete options.
			const panel = () => document.querySelector("section[aria-label='Time does not fit']")?.textContent ?? "";
			assert.match(panel(), /\d+ sessions do not fit/);
			assert.match(panel(), new RegExp(`Concurrency · exam ${shiftDay(today, 3)}\\d+% fits · `));
			assert.match(panel(), /Leave out \d low-weight topics? of Concurrency/);
			assert.match(panel(), /Turn \d lessons? of Concurrency into 15-minute reviews/);
			assert.match(panel(), /Add \d+ min on 3 days before the Concurrency exam/);
			assert.match(panel(), /Frees \d/);
			assert.match(panel(), /Concurrency would reach \d+% coverage/);
			const before = Number(/(\d+)% fits/.exec(panel())![1]);
			await click("Apply: Leave out");
			const applied = server.puts.at(-1)!;
			assert.equal(applied.source, undefined);
			assert.equal(applied.expectedUpdatedAt, new Date(Date.UTC(2026, 11, 14, 12, 0, 1)).toISOString(), "edits carry the version they replace");
			const dropped = (applied.settings as { subjects: Record<string, { droppedNodeIds: string[] }> }).subjects.g1!.droppedNodeIds;
			assert.ok(dropped.length > 0 && dropped.every(id => topics.some(t => t.node.id === id)));
			assert.match(document.body.textContent!, /Applied: Leave out/);
			assert.match(document.body.textContent!, new RegExp("Left out: " + topics.find(t => t.node.id === dropped[0])!.node.title));
			const after = /(\d+)% fits/.exec(panel());
			assert.ok(!after || Number(after[1]) > before, "coverage rises after leaving topics out");

			// Day view: one date gets its own minutes, and can go back to the usual time.
			await click("Day");
			await type(`input[aria-label='Minutes on ${today}']`, "200");
			assert.deepEqual((server.puts.at(-1)!.settings as { dateMinutes: Record<string, number> }).dateMinutes, { [today]: 200 });
			assert.match(document.body.textContent!, /Set for this date · usual \w{3}: 60 min/);
			// Month view: the date is marked, and another date can be edited from there.
			await click("Month");
			assert.match(document.querySelector(`button[aria-label='${today}']`)!.textContent!, /· 200m set/);
			await click(tomorrow);
			await type(`input[aria-label='Minutes on ${tomorrow}']`, "15");
			assert.deepEqual((server.puts.at(-1)!.settings as { dateMinutes: Record<string, number> }).dateMinutes, { [today]: 200, [tomorrow]: 15 });
			assert.match(document.querySelector(`button[aria-label='${tomorrow}']`)!.textContent!, /· 15m set/);
			await click("Use usual time");
			assert.deepEqual((server.puts.at(-1)!.settings as { dateMinutes: Record<string, number> }).dateMinutes, { [today]: 200 });
			// Restoring the full plan undoes the applied option.
			await click("Restore full plan");
			assert.deepEqual((server.puts.at(-1)!.settings as { subjects: Record<string, { droppedNodeIds: string[] }> }).subjects.g1!.droppedNodeIds, []);
		});

		// The server is unreachable: the browser copy stays, unconfirmed, and is shown.
		storage.setItem("learnharness.study-calendar.v1", JSON.stringify(legacy));
		const down = { stored: null, puts: [] as Record<string, unknown>[], fail: true };
		await withDom(withCalendarApi(async () => Response.json({ topics, documents: [] }), down), async ({ render, document }) => {
			await render(<AppRouterContext.Provider value={router}><StudyCalendar goals={goals} /></AppRouterContext.Provider>);
			const open = Array.from(document.querySelectorAll("button")).find(b => b.textContent?.includes("Study calendar"))!;
			await act(async () => { open.click(); });
			await act(async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); });
			assert.match(document.body.textContent!, /Could not reach LearnHarness\. Showing the copy in this browser/);
			assert.match(document.body.textContent!, /Availability · 420 min\/week/);
			assert.deepEqual(JSON.parse(storage.getItem("learnharness.study-calendar.v1")!), legacy, "nothing is lost or rewritten");
		});
	} finally {
		if (saved) Object.defineProperty(globalThis, "localStorage", saved);
		else Reflect.deleteProperty(globalThis, "localStorage");
	}
});
