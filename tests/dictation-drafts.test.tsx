import React, { act, useState } from "react";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Chat } from "../components/chat.tsx";
import { DraftShell } from "../components/new-session.tsx";
import type { LhMessage } from "../src/core/native-messages.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

Object.assign(globalThis, { React });

class Socket extends EventTarget {
	static CONNECTING = 0;
	static OPEN = 1;
	static latest: Socket;
	readyState = Socket.CONNECTING;
	constructor() { super(); Socket.latest = this; }
	send() {}
	close() { this.readyState = 3; }
	open() { this.readyState = Socket.OPEN; this.dispatchEvent(new Event("open")); }
	end() { this.close(); this.dispatchEvent(Object.assign(new Event("close"), { code: 1000 })); }
	final(transcript: string) {
		this.dispatchEvent(Object.assign(new Event("message"), {
			data: JSON.stringify({ type: "Results", is_final: true, channel: { alternatives: [{ transcript }] } }),
		}));
	}
}

function Draft() {
	const [text, setText] = useState("");
	return <DraftShell busy={false} text={text} onChange={setText} onSend={() => {}} />;
}

async function fixture(t: TestContext, page: React.ReactNode, pathname = "/chat/one", field = '[data-testid="composer"] [data-file-path-input]') {
	const f = await mountPluginChrome({ activate() {} }, page, {
		pathname,
		prepareDom({ window }) {
			const undo: (() => void)[] = [];
			function define(object: object, key: string, value: unknown) {
				const previous = Object.getOwnPropertyDescriptor(object, key);
				Object.defineProperty(object, key, { configurable: true, writable: true, value });
				undo.push(() => {
					if (previous) Object.defineProperty(object, key, previous);
					else Reflect.deleteProperty(object, key);
				});
			}
			define(globalThis, "WebSocket", Socket);
			define(globalThis, "navigator", { userAgent: "", platform: "", mediaDevices: {
				getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
			} });
			define(globalThis, "AudioContext", class {
				state = "running"; destination = {};
				audioWorklet = { addModule: async () => {} };
				createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
			});
			define(globalThis, "AudioWorkletNode", class { port = {}; connect() {} disconnect() {} });
			define(globalThis, "ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
			define(window, "location", new URL(pathname, "https://fixture.invalid"));
			define(window, "matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
			define(window.HTMLElement.prototype, "getAnimations", () => []);
			define(window.HTMLElement.prototype, "scrollIntoView", () => {});
			for (const name of ["sessionStorage", "localStorage"]) {
				const values = new Map<string, string>();
				define(window, name, {
					get length() { return values.size; },
					key: (n: number) => [...values.keys()][n] ?? null,
					getItem: (key: string) => values.get(key) ?? null,
					setItem: (key: string, value: string) => values.set(key, value),
					removeItem: (key: string) => values.delete(key),
				});
			}
			return () => { for (const restore of undo.reverse()) restore(); };
		},
		fetch: async (input) => {
			const url = String(input);
			if (url === "/api/stt/token") return Response.json({ token: "fixture" });
			if (url === "/api/settings") return Response.json({ settings: { dictation: { language: "en" } } });
			if (url === "/api/models") return Response.json({ providers: [{ id: "fixture", keyPresent: true }], models: [], slots: {} });
			if (/^\/api\/chats\/\w+\/side-chats$/.test(url)) return Response.json({ threads: [] });
			if (url.startsWith("/api/jobs?chatId=")) return Response.json({ jobs: [], turnInFlight: false });
			throw new Error(`Unexpected fixture request: ${url}`);
		},
	});
	t.after(() => f.close());
	const editor = () => {
		const el = document.querySelector<HTMLElement>(field);
		assert.ok(el);
		return el;
	};
	return { ...f, editor,
		async type(text: string) {
			await act(async () => {
				editor().textContent = text;
				editor().dispatchEvent(new window.Event("input", { bubbles: true }));
			});
			assert.equal(editor().textContent, text);
		},
		async dictate() {
			const previous = Socket.latest;
			await f.click(document.querySelector<HTMLElement>('[data-testid="dictation-toggle"]')!);
			const socket = Socket.latest;
			assert.ok(socket && socket !== previous);
			await act(async () => { socket.open(); socket.final("spoken"); });
			return socket;
		},
	};
}

test("the new session composer keeps edits made while dictating", async t => {
	const f = await fixture(t, <Draft />, "/chat/new");
	await f.type("start");
	const socket = await f.dictate();
	await f.type("start typed");
	await act(async () => { socket.end(); });
	assert.equal(f.editor().textContent, "start typed spoken");
});

const SCOPE = "fixture-login";
const user = { role: "user", id: "u1", timestamp: 1, content: "hello" };
const reply = { role: "assistant", id: "a1", timestamp: 2, stopReason: "stop", content: [{ type: "text", text: "hi" }] };
const question = { role: "assistant", id: "a1", timestamp: 2, stopReason: "toolUse", content: [
	{ type: "toolCall", id: "q1", name: "explain", arguments: { question: "Why?", correctAnswer: "Because" } },
] };
const page = (id: string, last: object) =>
	<Chat key={id} chatId={id} draftScope={SCOPE} title="Fixture" initialMessages={[user, last] as unknown as LhMessage[]} initialConfigured />;

test("leaving a chat mid-dictation restores typed and spoken text there, and only there", async t => {
	const f = await fixture(t, page("one", reply));
	await f.type("typed");
	const socket = await f.dictate();
	await f.type("typed more");
	await f.render(page("two", reply));
	await act(async () => { socket.final("late"); socket.end(); });
	assert.equal(f.editor().textContent, "");
	await f.render(page("one", reply));
	assert.equal(f.editor().textContent, "typed more spoken");
});

test("leaving a pending question mid-dictation restores the answer in its own field", async t => {
	const answer = '[data-testid="question-dock"] [data-file-path-input]';
	const f = await fixture(t, page("one", question), "/chat/one", answer);
	await f.type("typed");
	await f.dictate();
	await f.render(page("two", reply));
	assert.equal(document.querySelector('[data-testid="composer"] [data-file-path-input]')?.textContent, "");
	await f.render(page("one", question));
	assert.equal(f.editor().textContent, "typed spoken");
});
