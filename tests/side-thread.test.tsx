import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React, { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { createSideQuestionActions, SideThreadBody, sideThreadPlaceholder, type SideThreadHandlers } from "../components/side-thread.tsx";
import type { SideThreadState } from "../components/use-side-thread.ts";
import { serializeCitation } from "../src/core/citations.ts";

const state: SideThreadState = { threadId: "side_lesson", segmentId: "lesson", messages: [
	{ id: "question", role: "user", text: "Why?", quotes: ["Selected words"], at: "2026-11-05T00:00:01Z" },
	{ id: "answer", role: "assistant", text: "Because it is continuous.", at: "2026-11-05T00:00:02Z" },
], answering: false, streamText: "", mode: "popover", anchor: { kind: "composer" } };
const handlers = { onAsk: async () => true, onStop() {}, onExpand() {}, onFloat() {}, onClose() {} };
const render = (s = state, dictation?: SideThreadHandlers["dictation"], onCurrentStep?: () => void) => parseHTML(`<html><body>${renderToStaticMarkup(<SideThreadBody state={s} dictation={dictation} onCurrentStep={onCurrentStep} {...handlers} />)}</body></html>`).document;

describe("floating/docked raw side conversation", () => {
	it("shows the image and blocks sending when the selected tutor cannot see it", () => {
		const pendingPassage = { sourceMessageId: "lesson", text: "Diagram", image: "abc", imageSupported: false };
		const doc = parseHTML(renderToStaticMarkup(<SideThreadBody state={{ ...state, pendingPassage }} draft="Why?" {...handlers} />)).document;
		assert.equal(doc.querySelector("img")?.getAttribute("src"), "data:image/png;base64,abc");
		assert.ok(doc.querySelector('[aria-label="Send side question"]')?.hasAttribute("disabled"));
		assert.match(doc.toString(), /cannot receive images/);
	});
	it("only offers completed explanations and hides review without Notes", () => {
		const answer = state.messages[1]!;
		const html = (message: typeof answer) => renderToStaticMarkup(<SideThreadBody chatId="chat" state={{ ...state, messages: [state.messages[0]!, message] }} onLesson={() => {}} {...handlers} />);
		assert.match(html(answer), /Start linked lesson/);
		assert.doesNotMatch(html(answer), /Review in Notes/);
		for (const flag of [{ stopped: true }, { pending: true }, { error: "failed" }]) assert.doesNotMatch(html({ ...answer, ...flag }), /Start linked lesson/);
	});
	it("shows raw questions and replies, with no summary, tutor toggle, or delete action", () => {
		const doc = render();
		assert.equal(doc.querySelector('[data-testid="side-learner-message"]')!.textContent, "Selected wordsWhy?");
		assert.match(doc.querySelector('[data-testid="side-helper-message"]')!.textContent!, /Because it is continuous/);
		assert.equal(doc.querySelector('[data-testid="side-context-status"]'), null);
		assert.ok(doc.querySelector('[data-testid="side-learner-message"]')!.classList.contains("max-w-[70%]"));
		assert.ok(doc.querySelector('[data-testid="side-learner-message"]')!.classList.contains("ml-auto"));
		assert.equal(doc.querySelector('[data-testid="side-helper-message"]')!.classList.contains("bg-muted"), false);
		assert.ok(doc.querySelector('[aria-label="Send side question"]')!.classList.contains("bg-primary"));
		assert.ok(doc.querySelector('[title="Pin to side"] svg.lucide-pin'));
		assert.ok(doc.querySelector('[aria-label="Close side conversation"]'));
		assert.ok(doc.querySelector('[aria-label="Dock side conversation"]'));
		assert.equal(doc.querySelector('[data-testid="side-note"]'), null);
		assert.doesNotMatch(doc.body.textContent!, /Tell tutor|Send to tutor|Delete/);
	});
	it("keeps an old conversation editable without adding a context-status line", () => {
		const doc = render(state, undefined, () => {});
		assert.equal(doc.querySelector('[data-testid="side-context-status"]'), null);
		assert.equal(doc.querySelector('textarea')!.hasAttribute("disabled"), false);
		assert.equal(doc.querySelector('[data-testid="side-current-step"]')!.textContent?.trim(), "Go to current step");
		assert.equal(render().querySelector('[data-testid="side-current-step"]'), null, "current conversations need no navigation row");
	});
	it("offers Stop while streaming, never blocks the main answer, and preserves draft editing", () => {
		const doc = render({ ...state, answering: true, streamText: "Partial helper reply" });
		assert.match(doc.querySelector('[data-testid="side-streaming-answer"]')!.textContent!, /Partial helper reply/);
		assert.ok(doc.querySelector('[aria-label="Stop side answer"]'));
		assert.equal(doc.querySelector('textarea')!.hasAttribute("disabled"), false);
	});
	it("can return a docked conversation to its floating window", () => {
		const doc = render({ ...state, mode: "panel" });
		assert.ok(doc.querySelector('[aria-label="Float side conversation"]'));
		assert.ok(doc.querySelector('[title="Unpin to float"] svg.lucide-pin-off'));
	});
	it("places the side microphone inside the input and uses the error token while recording", () => {
		const dictation = { phase: "idle" as const, active: false, blocked: false, error: null, toggle() {}, finish: async () => {} };
		const idle = render(state, dictation);
		assert.ok(idle.querySelector("textarea")!.parentElement!.querySelector('[aria-label="Start side dictation"]'));
		const active = render(state, { ...dictation, phase: "recording", active: true });
		assert.equal(active.querySelector('[data-testid="side-dictation-toggle"]')!.getAttribute("aria-pressed"), "true");
		assert.ok(active.querySelector('[data-testid="side-dictation-toggle"]')!.classList.contains("text-error"));
	});
	it("keeps failed partial replies and offers an explicit retry", () => {
		const doc = render({ ...state, messages: [...state.messages, { id: "failed", role: "assistant", text: "Partial…", error: "Request failed", at: "" }] });
		assert.match(doc.body.textContent!, /Partial…/);
		assert.match(doc.querySelector('[role="alert"]')!.textContent!, /Request failed/);
		assert.ok(Array.from(doc.querySelectorAll("button")).some((button) => button.textContent === "Retry answer"));
	});
	it("uses short contextual placeholders without a create-new-thread limit", () => {
		assert.equal(sideThreadPlaceholder({ ...state, messages: [] }), "Ask a side question…");
		assert.equal(sideThreadPlaceholder(state), "Ask a follow-up…");
		assert.equal(sideThreadPlaceholder({ ...state, pendingPassage: { text: "Quote", sourceMessageId: "lesson" } }), "Ask about this passage…");
	});
	it("binds Notes and linked lesson context to the original question after failed retries", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
		const source = { version: 1 as const, chatId: "chat", messageId: "lesson", text: "Selected passage", start: 0, end: 16, prefix: "", suffix: "" };
		const quote = serializeCitation(source);
		const storage = new Map<string, string>();
		const reviews: { source: unknown; answer: string }[] = [];
		const plans: [string, string][] = [];
		const lessons: string[] = [];
		const created: Record<string, unknown>[] = [];
		const previous = new Map<string, PropertyDescriptor | undefined>();
		const definitions: Record<string, unknown> = {
			React, window: dom.window, document: dom.document, navigator: { userAgent: "", platform: "" },
			IS_REACT_ACT_ENVIRONMENT: true,
			sessionStorage: {
				getItem: (key: string) => storage.get(key) ?? null,
				setItem: (key: string, value: string) => { storage.set(key, value); },
				removeItem: (key: string) => { storage.delete(key); },
			},
			fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
				assert.equal(String(input), "/api/chats");
				created.push(JSON.parse(String(init?.body)));
				return new Response(JSON.stringify({ id: "chat_new" }), { status: 200, headers: { "Content-Type": "application/json" } });
			},
		};
		for (const [key, value] of Object.entries(definitions)) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		const { createRoot } = await import("react-dom/client");
		const root = createRoot(document.getElementById("root")!);
		const messages = [
			{ id: "question", role: "user" as const, text: "Why does speed need direction?", quotes: ["Selected passage"], quoteCitations: [quote], at: "" },
			{ id: "failed-1", role: "assistant" as const, text: "Partial…", error: "Request failed", at: "" },
			{ id: "failed-2", role: "assistant" as const, text: "", error: "Request failed again", at: "" },
			{ id: "answer", role: "assistant" as const, text: "Velocity has direction.", at: "" },
		];
		try {
			await act(async () => root.render(<SideThreadBody chatId="chat" state={{ ...state, messages }}
				onReview={(from, answer) => { reviews.push({ source: from, answer }); return true; }}
				onPlanSection={async (threadId, answerId) => { plans.push([threadId, answerId]); return true; }}
				onLesson={(href) => { lessons.push(href); }}
				{...handlers} />));
			const button = (label: string) => Array.from(document.querySelectorAll("button")).find((item) => item.textContent === label)!;
			await act(async () => { button("Review in Notes").click(); });
			await act(async () => { button("Suggest plan section").click(); });
			await act(async () => { button("Start linked lesson").click(); });
			assert.deepEqual(reviews, [{ source, answer: "Velocity has direction." }]);
			assert.deepEqual(plans, [["side_lesson", "answer"]]);
			assert.equal(created.length, 1);
			assert.equal(created[0]!.title, "Why does speed need direction?");
			const opening = JSON.parse(storage.get("lh.openingPrompt.chat_new") || "{}").text as string;
			assert.ok(opening.startsWith("Explore this side question in more depth:\n\nWhy does speed need direction?\n\nVelocity has direction.\n\n"));
			assert.ok(opening.includes(quote), "linked lesson keeps the original question's quote back-reference");
			assert.deepEqual(lessons, ["/chat/chat_new"]);
		} finally {
			await act(async () => root.unmount());
			for (const [key, descriptor] of previous) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		}
	});
});

describe("side entry points", () => {
	it("has one quiet selection Ask action, independent of whether a companion is already open", () => {
		const actions = createSideQuestionActions({ open() {} });
		assert.deepEqual(actions.map((action) => action.label), ["Ask"]);
		assert.equal(actions[0]!.visible({ messageId: "lesson", range: render().createRange(), selector: { text: "Words", start: 0, end: 5, prefix: "", suffix: "" } }), true);
	});
});
