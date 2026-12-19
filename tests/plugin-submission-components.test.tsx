import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { SubmittedImages } from "../components/submitted-images.tsx";
import { ThinkingBlock } from "../components/thinking-block.tsx";
import { ThinkingCard } from "../components/practice-cards.tsx";
import { AnsweredCard } from "../components/answered-card.tsx";
import { ChatSessionComposer, enterAction } from "../components/composer.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { Chat } from "../components/chat.tsx";
import { buildAnswer, validatePluginBuiltinSubmissionAnswer, type QuestionData, type QuestionAnswerData, type AnswerRequest } from "../src/core/index.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

Object.assign(globalThis, { React });
const image = { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" };
const qd: QuestionData = { id: "call", kind: "explain", question: "Question?", mode: "text", options: [], createdAt: "now" };
const answer = buildAnswer(qd, { text: "" });

test("submitted images use explicit bytes, prose-sized previews, and no extra toolbar", () => {
	const html = renderToStaticMarkup(<SubmittedImages images={[image]} />);
	assert.match(html, /<figure[^>]*mx-auto[^>]*w-fit/); assert.match(html, /alt="Submitted image"/); assert.match(html, /data:image\/png;base64,iVBORw0KGgo=/);
	assert.match(html, /opacity-100/); assert.match(html, /--lh-prose-size/); assert.match(html, /--lh-prose-leading/);
	assert.match(html, /max-height:calc\([^;]*\* 5\)/); assert.match(html, /max-width:min\(100%, calc\(/);
	assert.doesNotMatch(html, /60vh|download|invert/);
	assert.equal(renderToStaticMarkup(<SubmittedImages />), "");
});

test("image-only practice thinking, question thinking, reading and answer containers remain visible at full pixel opacity", () => {
	const thinking = renderToStaticMarkup(<ThinkingBlock text="" images={[image]} defaultOpen />);
	assert.match(thinking, /Submitted image/); assert.doesNotMatch(thinking, /text-foreground\/50[^>]*><[^>]*img/);
	assert.match(renderToStaticMarkup(<ThinkingCard data={{ text: "", problemCallId: "problem", images: [image] }} />), /Submitted image/);
	const html = renderToStaticMarkup(<AnsweredCard answer={{ ...answer, images: { answer: [image], thinking: [image], readingThinking: [image] } }} />);
	assert.match(html, /reading-thinking-block/); assert.match(html, /your-thinking/);
	// Answer and reading are open initially; question thinking retains its native collapse policy.
	assert.equal((html.match(/alt="Submitted image"/g) ?? []).length, 2);
	assert.match(renderToStaticMarkup(<ThinkingBlock text="drawing.png" defaultOpen />), /drawing.png/);
	assert.doesNotMatch(renderToStaticMarkup(<ThinkingBlock text="drawing.png" defaultOpen />), /<img/);
});

test("pending image input makes an empty between-problems composer send rather than Next", () => {
	assert.equal(enterAction({ busy: false, canSend: true, nextProblem: true }), "send");
	const html = renderToStaticMarkup(<ChatSessionComposer busy={false} value="" revision={0} pendingInput onChange={() => {}} onSend={() => {}} onStop={() => {}} sendAllowed dictationActive={false} nextProblem />);
	assert.match(html, /aria-label="Send"/); assert.doesNotMatch(html, /next-problem-button/);
});

let cleanup: (() => Promise<void>) | undefined;
let restore: (() => void) | undefined;
afterEach(async () => { await cleanup?.(); restore?.(); cleanup = undefined; restore = undefined; });

test("quiz dock keeps untouched 50 distinct from chosen 50 on direct submit", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, window: dom.window, document: dom.document, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, navigator: { userAgent: "", platform: "" }, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	restore = () => { for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; };
	const { createRoot } = await import("react-dom/client"); const root = createRoot(document.getElementById("root")!);
	cleanup = async () => { await act(async () => root.unmount()); };
	const input = { question: "Which?", options: [{ label: "Left", value: "left" }, { label: "Right", value: "right" }], correctAnswer: "right", explanation: "Because" };
	const draft = (touched?: boolean) => ({ selection: { selected: new Set([1]), otherSelected: false, dontKnow: false }, thinking: "", other: "", text: "", confidenceIndex: 2, ...(touched !== undefined ? { confidenceTouched: touched } : {}) });
	const submit = async () => act(async () => { document.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
	let direct: QuestionAnswerData | undefined;
	for (const touched of [false, true] as const) {
		await act(async () => root.render(<QuestionDock key={`direct-${touched}`} toolName="quiz" toolCallId={`direct-${touched}`} input={input} expanded onExpand={() => {}} initialDraft={draft(touched)} onSubmit={answer => { direct = answer; }} />));
		await submit();
		assert.equal(direct?.confidence, 50); assert.equal(direct?.confidenceTouched, touched);
	}
});

test("production Chat keeps untouched 50 distinct from chosen 50 through plugin preparation", async () => {
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	try {
		for (const touched of [false, true] as const) {
			const chatId = `confidence-${touched}`;
			const messages: LhMessage[] = [{
				id: "question", role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1,
				stopReason: "toolUse", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				content: [{ type: "text", text: "Synthetic lesson." }, { type: "toolCall", id: "pending", name: "quiz", arguments: { type: "predict", question: "Choose the result", options: [{ label: "One", value: "one" }, { label: "Two", value: "two" }], correctAnswer: "one", explanation: "Fixture" } }],
			}];
			let posted: { input?: { type?: string; answer?: Record<string, unknown> } } | undefined;
			let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
			try {
				fixture = await mountPluginChrome({ activate() {} }, <Chat chatId={chatId} title="Synthetic lesson" initialMessages={messages} />, {
					pathname: `/chat/${chatId}`,
					prepareDom(dom) {
						const prototype = dom.window.HTMLElement.prototype;
						const saved = [
							[dom.window, "location"], [dom.window, "localStorage"], [dom.window, "matchMedia"], [prototype, "getAnimations"], [prototype, "offsetWidth"], [prototype, "scrollIntoView"],
						].map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
						const values = new Map<string, string>();
						Object.defineProperty(dom.window, "location", { configurable: true, value: new URL(`http://fixture/chat/${chatId}`) });
						Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
						Object.defineProperty(dom.window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
						Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
						Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
						Object.defineProperty(prototype, "scrollIntoView", { configurable: true, value() {} });
						return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
					},
					fetch: async (input, init) => {
						const url = String(input);
						if (url === "/api/chat" && init?.method === "POST") {
							posted = JSON.parse(String(init.body));
							return Response.json({ ok: true });
						}
						if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
						if (url === "/api/settings") return Response.json({});
						if (url === `/api/chats/${chatId}/side-chats`) return Response.json({ threads: [] });
						if (url === `/api/jobs?chatId=${chatId}`) return Response.json({ jobs: [], turnInFlight: false });
						if (url === `/api/chats/${chatId}`) return Response.json({ id: chatId, messages, turnInFlight: false });
						if (url === `/api/chats/${chatId}/stream`) return new Response("data: [DONE]\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } });
						throw new Error(`Unexpected fixture request: ${url}`);
					},
				});
				const document = fixture.document;
				const option = document.querySelector<HTMLElement>('[data-testid="question-dock"] [data-question-options] [data-kbdrow="0"]');
				assert.ok(option, "pending quiz renders its production dock option");
				const slider = document.querySelector('[data-testid="confidence-slider"]')!;
				assert.match(slider.getAttribute("aria-label")!, /optional/i);
				assert.equal(slider.getAttribute("aria-valuetext"), "Not set");
				await act(async () => { option.dispatchEvent(new window.Event("click", { bubbles: true })); });
				if (touched) {
					const press = (key: string) => act(async () => {
						const event = new window.Event("keydown", { bubbles: true, cancelable: true });
						Object.assign(event, { key, altKey: false, metaKey: false, ctrlKey: false });
						document.dispatchEvent(event);
					});
					await press("ArrowRight");
					await press("ArrowLeft");
					assert.equal(slider.getAttribute("aria-valuetext"), "50 percent");
					assert.equal(document.querySelector('[data-testid="confidence-value"]')?.textContent, "50%");
				}
				const form = document.querySelector<HTMLFormElement>('[data-testid="question-dock"] form')!;
				await act(async () => { form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
				const deadline = performance.now() + 5_000;
				while (!posted && performance.now() < deadline) {
					await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
				}
				assert.ok(posted, "production Chat posted the answer");
				assert.equal(posted.input?.type, "answer");
				assert.equal(posted.input?.answer?.confidence, 50);
				assert.equal(posted.input?.answer?.confidenceTouched, touched);
			} finally {
				await fixture?.close();
			}
		}
	} finally {
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
		else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
});

test("builtin pending input enables an initially empty selection and crosses preparation as raw rendered/shuffled input", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, window: dom.window, document: dom.document, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, navigator: { userAgent: "", platform: "" }, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	restore = () => { for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; };
	const { createRoot } = await import("react-dom/client"); const root = createRoot(document.getElementById("root")!);
	cleanup = async () => { await act(async () => root.unmount()); };
	let rendered: QuestionData | undefined, raw: AnswerRequest | undefined, pending = false, preparing = false, preparations = 0;
	const render = async () => { await act(async () => root.render(<QuestionDock toolName="quiz" toolCallId="shuffle-call" input={{ question: "Which?", options: [{ label: "Left", value: "left" }, { label: "Right", value: "right" }], correctAnswer: "right", explanation: "Because" }} expanded onExpand={() => {}} onSubmit={() => assert.fail("must not pregrade before hooks")}
		preparing={preparing} initialDraft={{ selection: { selected: new Set(), otherSelected: false, dontKnow: false }, thinking: "retained native thinking", other: "", text: "", confidenceIndex: 0 }} hasPendingInput={question => { rendered = question; return pending; }} onPrepareSubmission={capture => { preparations++; rendered = capture.question; assert.equal(capture.isCurrent(), true); raw = capture.capture(); }} />)); };
	await render(); const button = () => document.querySelector('button[type="submit"]')!;
	assert.equal(button().hasAttribute("disabled"), true);
	pending = true; preparing = true; await render(); assert.equal(button().hasAttribute("disabled"), true);
	await act(async () => { document.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
	assert.equal(preparations, 0); assert.doesNotMatch(document.body.textContent ?? "", /Preparing submission|Cancel/);
	preparing = false; await render(); assert.equal(button().hasAttribute("disabled"), false);
	await act(async () => { document.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
	assert.equal(preparations, 1);
	assert.ok(rendered); assert.ok(raw); assert.deepEqual(raw.values, []); assert.equal("correct" in raw, false);
	assert.equal(raw.thinking, "retained native thinking");
	const transformed = validatePluginBuiltinSubmissionAnswer(rendered, { values: ["right"], confidence: 67.8, images: [] });
	const graded = buildAnswer(rendered, transformed, "quiz"); assert.equal(graded.correct, true); assert.equal(graded.confidence, 68);
	assert.equal(graded.answers[0]!.index, rendered.options.findIndex(option => option.value === "right") + 1);
	assert.throws(() => validatePluginBuiltinSubmissionAnswer(rendered!, { values: ["unknown"], images: [] }), /unknown/);
});
