import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { SessionLibraryAccess } from "../src/core/contracts/library.ts";
import {
	serializeSourceReference,
	type SourceDocumentMetaOk,
	type SourceDocumentSnapshot,
	type SourceExcerpt,
} from "../src/core/source-references.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const VERSION = "a".repeat(64);
const receipt: SourceExcerpt = {
	version: 1,
	id: "src_0123456789abcdef",
	sourceKind: "library_file",
	sourceId: "lib_f_abcdefgh",
	displayName: "library://notes/script.pdf",
	mimeType: "application/pdf",
	versionHash: VERSION,
	unit: "page",
	page: 2,
	charStart: 0,
	charEnd: 19,
	text: "Energy is conserved",
	readAt: "2026-12-31T00:00:00.000Z",
};
type MetaFixture = SourceDocumentMetaOk & { unitKind: NonNullable<SourceDocumentMetaOk["unitKind"]>; unitsTotal: number };
const meta: MetaFixture = {
	version: 1,
	status: "ok",
	sourceKind: "library_file",
	sourceId: receipt.sourceId,
	displayName: receipt.displayName,
	name: "script.pdf",
	mimeType: "application/pdf",
	versionHash: VERSION,
	unitKind: "pages",
	unitsTotal: 2,
	libraryAncestorIds: [receipt.sourceId, "lib_d_folder1234"],
	contentUrl: "/api/library/lib_f_abcdefgh/content",
};
const snapshot: SourceDocumentSnapshot = {
	...meta,
	text: "",
	pages: [
		{ page: 1, text: "Introduction" },
		{ page: 2, text: "Energy is conserved in a closed system." },
	],
	warnings: [],
};

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 4_000) {
	const deadline = performance.now() + timeoutMs;
	while (!predicate()) {
		if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
	}
}

function sourceMessages(): LhMessage[] {
	const assistant = {
		...fauxAssistantMessage(`Energy is conserved ${serializeSourceReference(receipt.id)}.`),
		id: "assistant_source",
	};
	const toolResult = {
		id: "tool_source",
		role: "toolResult",
		toolCallId: "call_source",
		toolName: "read_material_pages",
		isError: false,
		content: [],
		details: { ok: true, sourceExcerpts: [receipt] },
		timestamp: 1,
	} as unknown as LhMessage;
	return [toolResult, assistant];
}

async function mountSourceChat(options: {
	currentAccess: () => SessionLibraryAccess;
	initialMessages?: LhMessage[];
	initialSourceId?: string;
}) {
	const requests: Array<{ url: string; method: string }> = [];
	const messages = options.initialMessages ?? sourceMessages();
	const fixture = await mountPluginChrome({ activate() {} }, (
		<Chat
			chatId="one"
			title="Source action fixture"
			initialMessages={messages}
			initialConfigured={false}
			initialLibraryAccess={{ mode: "all", allowedIds: [] }}
			initialSourceId={options.initialSourceId}
		/>
	), {
		pathname: "/chat/one",
		prepareDom(dom) {
			const previous: Array<{ object: object; key: string; descriptor?: PropertyDescriptor }> = [];
			const define = (object: object, key: string, descriptor: PropertyDescriptor) => {
				previous.push({ object, key, descriptor: Object.getOwnPropertyDescriptor(object, key) });
				Object.defineProperty(object, key, { configurable: true, ...descriptor });
			};
			define(globalThis, "ResizeObserver", { value: class { observe() {} unobserve() {} disconnect() {} } });
			define(dom.window, "location", { value: new URL("http://fixture/chat/one") });
			define(dom.window, "localStorage", {
				value: {
					getItem: () => null,
					setItem: () => {},
					removeItem: () => {},
				},
			});
			define(dom.window, "matchMedia", { value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
			define(dom.window.HTMLElement.prototype, "getAnimations", { value: () => [] });
			define(dom.window.HTMLElement.prototype, "animate", { value: () => ({ cancel() {}, finished: Promise.resolve() }) });
			define(dom.window.HTMLElement.prototype, "offsetWidth", { get(this: HTMLElement) { return this.clientWidth; } });
			return () => {
				for (const { object, key, descriptor } of previous.reverse()) {
					if (descriptor) Object.defineProperty(object, key, descriptor);
					else Reflect.deleteProperty(object, key);
				}
			};
		},
		fetch: async (input, init) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			requests.push({ url, method });
			if (method !== "GET") {
				if (url === "/api/chats/one/side-chats") return Response.json({ thread: { id: "side_1", anchor: {}, open: true, createdAt: "2026-12-31T00:00:00.000Z", messages: [] } });
				throw new Error(`Unexpected fixture mutation: ${method} ${url}`);
			}
			if (url === "/api/chats/one/side-chats") return Response.json({ threads: [], answering: {} });
			if (url === "/api/chats/one") {
				return Response.json({ id: "one", messages, settings: { libraryAccess: options.currentAccess() } });
			}
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/settings") return Response.json({});
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
			if (url === "/api/chats") return Response.json({ chats: [] });
			if (url === "/api/graph") return Response.json({ propositions: [], chains: [], sessions: [] });
			if (url === "/api/graph/costs") return Response.json(null);
			if (url.startsWith("/api/sources/document?")) {
				return Response.json(url.includes("meta=1") ? meta : snapshot);
			}
			throw new Error(`Unexpected fixture request: ${url}`);
		},
	});
	return { fixture, requests };
}

function selectInArticle(text: string) {
	const document = globalThis.document;
	const article = document.querySelector<HTMLElement>('[data-testid="source-document-body"]');
	assert.ok(article, "reader body is rendered");
	const descriptor = Object.getOwnPropertyDescriptor(window, "getSelection");
	Object.defineProperty(window, "getSelection", {
		configurable: true,
		value: () => ({ isCollapsed: false, rangeCount: 1, toString: () => text, anchorNode: article, focusNode: article }),
	});
	try {
		const event = document.createEvent("Event");
		event.initEvent("mouseup", true, true);
		article.dispatchEvent(event);
	} finally {
		if (descriptor) Object.defineProperty(window, "getSelection", descriptor);
		else Reflect.deleteProperty(window, "getSelection");
	}
}

test("production Chat rechecks document access on the reader tutor action and does not insert a denied passage", async () => {
	let access: SessionLibraryAccess = { mode: "all", allowedIds: [] };
	const mounted = await mountSourceChat({ currentAccess: () => access, initialSourceId: receipt.sourceId });
	try {
		const { document } = mounted.fixture;
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-document-body"]')), "source reader opened in the right panel");
		selectInArticle("Energy is conserved in a closed system.");
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-selection-ask-tutor"]')), "reader tutor action after fresh access");
		const beforeClick = mounted.requests.filter((request) => request.url === "/api/chats/one").length;
		access = { mode: "off", allowedIds: [] };
		await mounted.fixture.click(document.querySelector<HTMLElement>('[data-testid="source-selection-ask-tutor"]')!);
		await waitFor(() => document.querySelector('[data-testid="source-selection-ask-tutor"]') === null, "denied reader action hidden after recheck");
		assert.ok(mounted.requests.filter((request) => request.url === "/api/chats/one").length > beforeClick, "the click refreshed the session access");
		const composer = document.querySelector<HTMLElement>("[data-file-path-input]");
		assert.ok(composer, "composer stays available for local work");
		assert.doesNotMatch(composer.textContent ?? "", /Explain this passage/);
		assert.doesNotMatch((composer as HTMLTextAreaElement).value ?? "", /Explain this passage/);
		assert.ok(document.querySelector('[data-testid="source-notes"]'), "local notes remain available");
	} finally {
		await mounted.fixture.close();
	}
});

test("production Chat rechecks document access on the preview side-question click and fails closed after revocation", async () => {
	let access: SessionLibraryAccess = { mode: "all", allowedIds: [] };
	const mounted = await mountSourceChat({ currentAccess: () => access });
	try {
		const { document } = mounted.fixture;
		await waitFor(() => Boolean(document.querySelector("[data-source-reference] button")), "rendered source chip");
		await mounted.fixture.click(document.querySelector<HTMLElement>("[data-source-reference] button")!);
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-preview-side-question"]')), "preview side question after fresh open check");

		const beforeClick = mounted.requests.filter((request) => request.url === "/api/chats/one").length;
		access = { mode: "off", allowedIds: [] };
		await mounted.fixture.click(document.querySelector<HTMLElement>('[data-testid="source-preview-side-question"]')!);
		await waitFor(() => document.querySelector('[data-testid="source-preview-side-question"]') === null, "denied side question hidden after recheck");
		assert.ok(mounted.requests.filter((request) => request.url === "/api/chats/one").length > beforeClick, "the click refreshed the session access");
		assert.equal(mounted.requests.some((request) => request.method === "POST" && request.url.includes("/side-chats")), false, "no side thread starts without fresh approval");
		assert.equal((document.querySelector('[data-testid="source-preview-open"]') as HTMLButtonElement).disabled, false, "local reading remains offered");
	} finally {
		await mounted.fixture.close();
	}
});
