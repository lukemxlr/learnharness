import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { PracticeReportItem } from "../src/core/practice-report.ts";
import { ReportHistory } from "../components/practice-report.tsx";

(globalThis as Record<string, unknown>).React = React;

const problem: PracticeReportItem = {
	key: "k", index: 1, problemCallId: "p", statement: "Problem", status: "concluded",
	group: "corrected", answers: ["First submission", "Second submission"].map(text => ({
		messageId: text, text, images: [], attachments: [],
	})),
	help: [{ label: "Interim check", text: "Check sign", images: [] }],
	assisted: true, adjusted: true, verdict: "Feedback here", solution: "Released solution",
	competencyIds: [], activeMs: null,
};

test("session history puts saved work before help, feedback and released solutions", () => {
	const html = renderToStaticMarkup(<ReportHistory item={problem} />);
	assert.match(html, /First submission.*Second submission.*Interim check.*Check sign.*Feedback here.*Released solution/s);
	assert.match(html, /Active time: Unknown/);
	assert.match(html, /Assessment changed/);
	for (const status of ["open", "submitted", "parked"] as const) {
		const open = renderToStaticMarkup(<ReportHistory item={{ ...problem, status, group: "open", activeMs: 0 }} />);
		assert.doesNotMatch(open, /Released solution/);
		assert.match(open, /Active time: 0 s/);
	}
});

import { practiceReportClient } from "../components/practice-report-client.ts";

test("comparison is opt-in and review writes carry the exact selected revision", async t => {
	const requests: { url: string; body?: string }[] = [];
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		requests.push({ url, body: init?.body as string });
		return Response.json({ choices: [] });
	});
	const client = practiceReportClient("here");
	await client.load();
	assert.deepEqual(requests.map(r => r.url), ["/api/chats/here/practice/report"]);
	await client.choices();
	await client.load("earlier");
	await client.save({ revision: "v", compareId: "earlier" }, { note: "" });
	assert.equal(requests[1]?.url, "/api/chats/here/practice/report?choices=1");
	assert.equal(requests[2]?.url, "/api/chats/here/practice/report?compareId=earlier");
	assert.deepEqual(JSON.parse(requests[3]!.body!), { revision: "v", compareId: "earlier", note: "" });
});

import { act } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PracticeReportDialog } from "../components/practice-report.tsx";

test("opening review only loads the report, priority focuses saved work, compare requests choices", async t => {
	const dom = parseHTML("<html><body><main></main></body></html>");
	const restore = installModalDom(dom);
	const globals = {
		window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true,
	};
	const previous = Object.getOwnPropertyDescriptors(globalThis);
	Object.assign(globalThis, globals);
	const root = createRoot(document.querySelector("main")!);
	t.after(async () => {
		await act(async () => root.unmount());
		await new Promise(resolve => setTimeout(resolve, 10));
		for (const key of Object.keys(globals)) {
			if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
			else Reflect.deleteProperty(globalThis, key);
		}
		restore();
	});
	const urls: string[] = [];
	t.mock.method(globalThis, "fetch", async (url: string) => {
		urls.push(url);
		return Response.json(url.includes("?") ? { choices: [] } : {
			report: { items: [problem], priorityKey: "k", strengths: [], difficulties: [], counts: {}, total: 1 },
			revision: "v", review: { note: "", markedKeys: [] },
		});
	});
	await act(async () => root.render(<InteractionLayersProvider>
		<PracticeReportDialog open chatId="here" navigate={() => {}} onOpenChange={() => {}} onResume={async () => {}} />
	</InteractionLayersProvider>));
	assert.deepEqual(urls, ["/api/chats/here/practice/report"]);
	const find = (id: string) => document.querySelector<HTMLElement>('[data-testid="' + id + '"]')!;
	await act(async () => find("report-priority").click());
	assert.equal(document.activeElement, find("report-answer"));
	await act(async () => find("report-compare").click());
	assert.equal(urls[1], "/api/chats/here/practice/report?choices=1");
	assert.match(document.body.textContent!, /No earlier/);
});

import { PracticeControls } from "../components/practice-controls.tsx";
import { practiceProgress, defaultPractice } from "../src/core/index.ts";

test("review is offered after a problem and beside Continue practice at the goal", () => {
	const progress = practiceProgress([]);
	const render = () => renderToStaticMarkup(<PracticeControls progress={progress} started={0}
		config={defaultPractice} busy={false} open={false} onOpen={() => {}} onReview={() => {}}
		decide={async () => {}} ask={() => {}} replace={() => {}} dismiss={() => {}} />);
	assert.doesNotMatch(render(), /Review session/);
	progress.items.push({ ...problem, occurrence: { messageId: "m", toolCallId: "p", contentIndex: 0, toolName: "problem" },
		submitted: true, stuck: false, solutionRevealed: false });
	assert.match(render(), /Review session/);
	progress.completed = progress.goal;
	assert.match(render(), /Continue practice.*Review session/s);
});

test("follow-up retries a failed handover with the same new session and suppresses duplicate requests", async t => {
	let requests = 0;
	t.mock.method(globalThis, "fetch", async () => {
		requests++;
		return Response.json({ id: "new", openingPrompt: "Try a different problem" });
	});
	const client = practiceReportClient("here");
	const start = (save: () => boolean) => client.followUp({revision:"v"}, "k", "practice", save);
	await assert.rejects(start(()=>false), /open the session/);
	assert.deepEqual(await Promise.all([start(()=>true),start(()=>true)]),["/chat/new","/chat/new"]);
	assert.equal(requests,1);
});

test("export sends the confirmed revision and consent, distinguishes print HTML from PDF", async t => {
	const client = practiceReportClient("here");
	const bodies: unknown[] = [];
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		assert.equal(url, "/api/chats/here/practice/report.pdf");
		assert.equal(init.method, "POST");
		bodies.push(JSON.parse(String(init.body)));
		return bodies.length === 1 ? new Response("print", { headers: { "X-LH-PDF-Fallback": "html" } })
			: new Response("pdf", { headers: { "Content-Type": "application/pdf" } });
	});
	const version = { revision: "v", compareId: "older" };
	assert.equal((await client.exportReport(version, false)).type, "text/html");
	assert.equal((await client.exportReport(version, true)).type, "application/pdf");
	assert.deepEqual(bodies, [false, true].map(includeNote => ({ ...version, includeNote, format: "pdf" })));
});

test("retry preserves plugin conflict detail and sends only identifiers", async t => {
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		assert.equal(url, "/api/chats/here/practice/follow-up");
		assert.deepEqual(JSON.parse(String(init.body)), { revision: "v", key: "k", mode: "retry" });
		return Response.json({ error: "This plugin is unavailable. Enable it to retry." }, { status: 409 });
	});
	await assert.rejects(practiceReportClient("here").followUp({ revision: "v" }, "k", "retry"), /plugin is unavailable/);
});

test("comparison must not adopt a newer saved note over the basis of an unsaved edit", async t => {
	const client = practiceReportClient("here");
	t.mock.method(globalThis, "fetch", async () => Response.json({ revision: "new", review: { note: "other tab" } }));
	await assert.rejects(client.load("older", "original"), /note changed/);
	assert.equal((await client.load("older", "other tab")).revision, "new");
});

test("dialog renders only available resume, retry and practice actions per item", async t => {
	const dom = parseHTML("<html><body><main></main></body></html>");
	const restore = installModalDom(dom);
	const globals = {
		window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true,
	};
	const previous = Object.getOwnPropertyDescriptors(globalThis);
	Object.assign(globalThis, globals);
	const root = createRoot(document.querySelector("main")!);
	t.after(async () => {
		await act(async () => root.unmount());
		await new Promise(resolve => setTimeout(resolve, 10));
		for (const key of Object.keys(globals)) {
			if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
			else Reflect.deleteProperty(globalThis, key);
		}
		restore();
	});
	const blockedParked: PracticeReportItem = {
		...problem, key: "k1", index: 1, problemCallId: "p1", status: "parked", group: "open",
		canResume: false, canRetry: true, canPractice: false,
	};
	const nonRetryableOpen: PracticeReportItem = {
		...problem, key: "k2", index: 2, problemCallId: "p2", status: "open", group: "open",
		canResume: true, canRetry: false, canPractice: true,
	};
	t.mock.method(globalThis, "fetch", async () => Response.json({
		report: {
			items: [blockedParked, nonRetryableOpen],
			priorityKey: null,
			next: { action: "resume", key: "k2", minutes: 5 },
			strengths: [],
			difficulties: [],
			counts: {},
			total: 2,
		},
		revision: "v",
		review: { note: "", markedKeys: [] },
	}));
	await act(async () => root.render(<InteractionLayersProvider>
		<PracticeReportDialog open chatId="here" navigate={() => {}} onOpenChange={() => {}} onResume={async () => {}} />
	</InteractionLayersProvider>));
	const item1 = document.querySelector('[data-testid="report-item-1"]')!;
	const item2 = document.querySelector('[data-testid="report-item-2"]')!;
	assert.equal(Boolean(item1.querySelector('[data-testid="report-resume"]')), false);
	assert.equal(Boolean(item1.querySelector('[data-testid="report-retry"]')), true);
	assert.equal(Boolean(item1.querySelector('[data-testid="report-practice"]')), false);
	assert.equal(Boolean(item2.querySelector('[data-testid="report-resume"]')), true);
	assert.equal(Boolean(item2.querySelector('[data-testid="report-retry"]')), false);
	assert.equal(Boolean(item2.querySelector('[data-testid="report-practice"]')), true);
});
