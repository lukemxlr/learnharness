import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { computeUserAdjustmentStats } from "../src/core/index.ts";
import type { LearningGoal, SessionMemoryPanelView } from "../src/core/index.ts";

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
