import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import {
	SourceReferencesContext,
	SourcePreviewCard,
	sourcePreviewStatusDetail,
	type SourceReferencesContextValue,
} from "../components/source-references.tsx";
import { DocumentReaderPanel } from "../components/document-reader-panel.tsx";
import { LibraryReaderPanel } from "../components/library/library-reader.tsx";
import {
	serializeSourceReference,
	type SourceDocumentMeta,
	type SourceDocumentMetaOk,
	type SourceDocumentSnapshot,
	type SourceExcerpt,
} from "../src/core/source-references.ts";

const VERSION = "a".repeat(64);
const excerpt = (overrides: Partial<SourceExcerpt> = {}): SourceExcerpt => ({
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
	...overrides,
});

const meta = (overrides: Partial<SourceDocumentMetaOk> = {}): SourceDocumentMetaOk => ({
	version: 1,
	status: "ok",
	sourceKind: "library_file",
	sourceId: "lib_f_abcdefgh",
	displayName: "library://notes/script.pdf",
	name: "script.pdf",
	mimeType: "application/pdf",
	versionHash: VERSION,
	unitKind: "pages",
	unitsTotal: 3,
	libraryAncestorIds: ["lib_f_abcdefgh", "lib_d_folder1234"],
	...overrides,
});

const snapshot = (overrides: Partial<SourceDocumentSnapshot> = {}): SourceDocumentSnapshot => ({
	...meta(),
	text: "",
	pages: [
		{ page: 1, text: "Introduction" },
		{ page: 2, text: "Energy is conserved in a closed system." },
	],
	warnings: [],
	...overrides,
});

function context(overrides: Partial<SourceReferencesContextValue> = {}): SourceReferencesContextValue {
	return {
		chatId: "chat_1",
		excerpts: new Map([[excerpt().id, excerpt()]]),
		access: { mode: "all", allowedIds: [] },
		sessionContext: true,
		openReader: () => {},
		openSideQuestion: () => true,
		askTutor: () => {},
		currentSegmentId: "m1",
		...overrides,
	};
}

describe("D02 source references in rendered tutor prose", () => {
	it("renders a subtle source chip only when a real receipt exists", () => {
		const html = renderToStaticMarkup(
			<SourceReferencesContext.Provider value={context()}>
				<MessageResponse mode="static">{`Energy is conserved ${serializeSourceReference(excerpt().id)}.`}</MessageResponse>
			</SourceReferencesContext.Provider>,
		);
		assert.match(html, /data-source-reference="src_0123456789abcdef"/);
		assert.match(html, /aria-label="Open source preview: script\.pdf, page 2"/);
		assert.match(html, /Source p\. 2/);
		assert.doesNotMatch(html, /lh-source:/);
		const withoutReceipt = renderToStaticMarkup(
			<SourceReferencesContext.Provider value={context({ excerpts: new Map() })}>
				<MessageResponse mode="static">{`Claim ${serializeSourceReference(excerpt().id)}.`}</MessageResponse>
			</SourceReferencesContext.Provider>,
		);
		assert.doesNotMatch(withoutReceipt, /data-source-reference/);
		assert.doesNotMatch(withoutReceipt, /lh-source:/);
	});

	it("keeps ordinary markdown links working alongside source links", () => {
		const html = renderToStaticMarkup(
			<SourceReferencesContext.Provider value={context()}>
				<MessageResponse mode="static">{`See ${serializeSourceReference(excerpt().id)} and [docs](https://example.com).`}</MessageResponse>
			</SourceReferencesContext.Provider>,
		);
		assert.match(html, /href="https:\/\/example\.com\/?"/);
		assert.match(html, /data-streamdown="link"/);
	});
});

// ─── DOM tests for preview + reader ──────────────────────────────────────────
const dom = parseHTML("<html><body></body></html>");
const restoreDom = installModalDom(dom);
const storage = new Map<string, string>();
Object.defineProperty(dom.window, "localStorage", {
	configurable: true,
	value: {
		getItem: (key: string) => storage.get(key) ?? null,
		setItem: (key: string, value: string) => { storage.set(key, value); },
		removeItem: (key: string) => { storage.delete(key); },
	},
});
Object.assign(globalThis, {
	self: dom.window,
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	HTMLButtonElement: dom.window.HTMLButtonElement,
	HTMLSelectElement: dom.window.HTMLSelectElement,
	Node: dom.window.Node,
	Event: dom.window.Event,
	MouseEvent: dom.window.MouseEvent,
	KeyboardEvent: dom.window.KeyboardEvent,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
	requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
});
const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
type FetchBody = { meta?: SourceDocumentMeta; document?: SourceDocumentMeta | SourceDocumentSnapshot };
function mockFetch(body: FetchBody) {
	globalThis.fetch = async (input) => {
		const url = String(input);
		assert.match(url, /^\/api\/sources\/document\?/);
		if (url.includes("meta=1")) return Response.json(body.meta ?? body.document ?? null);
		return Response.json(body.document ?? null);
	};
}
async function mount(node: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => { root!.render(node); });
	await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}
afterEach(async () => {
	await act(async () => { root?.unmount(); });
	host?.remove();
	root = undefined;
	host = undefined;
	globalThis.fetch = originalFetch;
	dom.document.body.innerHTML = "";
	storage.clear();
});
after(() => restoreDom());

describe("D02 source chip interaction", () => {
	it("opens the preview from a rendered tutor answer and opens the reading panel", async () => {
		mockFetch({ meta: meta() });
		const opened: Array<{ excerptId?: string; opener?: HTMLElement | null }> = [];
		await mount(
			<InteractionLayersProvider>
				<SourceReferencesContext.Provider value={context({ openReader: (request) => opened.push(request) })}>
					<MessageResponse mode="static">{`Energy is conserved ${serializeSourceReference(excerpt().id)}.`}</MessageResponse>
				</SourceReferencesContext.Provider>
			</InteractionLayersProvider>,
		);
		const chip = document.querySelector('[data-source-reference] button') as HTMLButtonElement;
		assert.ok(chip, "rendered answer carries the source chip");
		await act(async () => { chip.click(); });
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
		assert.ok(document.querySelector('[data-testid="source-preview"]'), "click opens the preview");
		assert.equal(document.querySelector('[data-testid="source-preview"]')!.getAttribute("data-source-status"), "ready");
		(document.querySelector('[data-testid="source-preview-open"]') as HTMLButtonElement).click();
		assert.equal(opened.length, 1);
		assert.equal(opened[0]!.excerptId, excerpt().id);
		assert.equal(opened[0]!.opener, chip);
	});
});

describe("D02 source preview card", () => {
	it("shows document, page, role and excerpt, then opens the reading panel", async () => {
		mockFetch({ meta: meta() });
		const opened: unknown[] = [];
		await mount(
			<SourceReferencesContext.Provider value={context({ openReader: (request) => opened.push(request) })}>
				<SourcePreviewCard excerpt={excerpt()} anchor={null} messageId="m1" onClose={() => {}} />
			</SourceReferencesContext.Provider>,
		);
		const preview = document.querySelector('[data-testid="source-preview"]')!;
		assert.equal(preview.getAttribute("data-source-status"), "ready");
		assert.match(preview.textContent!, /script\.pdf/);
		assert.match(preview.textContent!, /Library file/);
		assert.match(preview.textContent!, /Page 2/);
		assert.match(preview.textContent!, /Energy is conserved/);
		assert.ok(document.querySelector('[data-testid="source-preview-side-question"]'), "permitted session offers the side question");
		(document.querySelector('[data-testid="source-preview-open"]') as HTMLElement).click();
		assert.equal(opened.length, 1);
		assert.equal((opened[0] as { excerptId: string }).excerptId, excerpt().id);
	});

	it("distinguishes revoked, version-changed and unreadable states and hides tutor actions when revoked", async () => {
		mockFetch({ meta: meta() });
		const revoked = context({ access: { mode: "off", allowedIds: [] } });
		await mount(
			<SourceReferencesContext.Provider value={revoked}>
				<SourcePreviewCard excerpt={excerpt()} anchor={null} messageId="m1" onClose={() => {}} />
			</SourceReferencesContext.Provider>,
		);
		assert.equal(document.querySelector('[data-testid="source-preview"]')!.getAttribute("data-source-status"), "revoked");
		assert.equal(document.querySelector('[data-testid="source-preview-side-question"]'), null);
		assert.equal((document.querySelector('[data-testid="source-preview-open"]') as HTMLButtonElement).disabled, false, "local reading still opens");

		await act(async () => { root!.unmount(); });
		host?.remove();
		mockFetch({ meta: meta({ versionHash: "b".repeat(64) }) });
		await mount(
			<SourceReferencesContext.Provider value={context()}>
				<SourcePreviewCard excerpt={excerpt()} anchor={null} messageId="m1" onClose={() => {}} />
			</SourceReferencesContext.Provider>,
		);
		assert.equal(document.querySelector('[data-testid="source-preview"]')!.getAttribute("data-source-status"), "version_changed");
		assert.equal((document.querySelector('[data-testid="source-preview-open"]') as HTMLButtonElement).disabled, true);
		assert.equal(document.querySelector('[data-testid="source-preview-side-question"]'), null);

		await act(async () => { root!.unmount(); });
		host?.remove();
		mockFetch({ meta: { version: 1, status: "missing", sourceKind: "library_file", sourceId: "lib_f_abcdefgh", reason: "File not found" } });
		await mount(
			<SourceReferencesContext.Provider value={context()}>
				<SourcePreviewCard excerpt={excerpt()} anchor={null} messageId="m1" onClose={() => {}} />
			</SourceReferencesContext.Provider>,
		);
		assert.equal(document.querySelector('[data-testid="source-preview"]')!.getAttribute("data-source-status"), "unreadable");
		assert.equal((document.querySelector('[data-testid="source-preview-open"]') as HTMLButtonElement).disabled, true);
		assert.match(sourcePreviewStatusDetail("revoked", false), /Local reading still works/);
	});
});

describe("D02 library reader session handoff", () => {
	it("reads locally, lets the learner choose a session without widening access, or start a new session", async () => {
		globalThis.fetch = async (input) => {
			const url = String(input);
			if (url === "/api/chats") return Response.json({ chats: [{ id: "chat_1", title: "Lesson 1" }] });
			if (url === "/api/chats/chat_1") {
				return Response.json({
					id: "chat_1",
					title: "Lesson 1",
					messages: [],
					settings: { libraryAccess: { mode: "off", allowedIds: [] } },
				});
			}
			if (url.startsWith("/api/sources/document?")) {
				if (url.includes("meta=1")) return Response.json(meta());
				return Response.json(snapshot());
			}
			throw new Error(`unexpected fetch ${url}`);
		};
		const entry = {
			id: "lib_f_abcdefgh",
			kind: "file" as const,
			parentId: null,
			name: "script.pdf",
			relPath: "script.pdf",
			createdAt: "2026-12-31T00:00:00.000Z",
			updatedAt: "2026-12-31T00:00:00.000Z",
			mimeType: "application/pdf" as const,
			sha256: VERSION,
		};
		await mount(<LibraryReaderPanel entry={entry} entries={[entry]} onClose={() => {}} />);
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
		assert.ok(document.querySelector('[data-testid="library-reader-panel"]'));
		assert.ok(document.querySelector('[data-testid="source-document-body"]'), "the library reader opens the document locally without a tutor");
		assert.equal(document.querySelector('[data-testid="library-start-session"]')!.getAttribute("href"), "/chat/new?library=lib_f_abcdefgh");
		const select = document.querySelector('[data-testid="library-reader-session-select"]') as HTMLSelectElement;
		assert.match(select.textContent!, /Lesson 1/);
		await act(async () => {
			for (const option of Array.from(select.querySelectorAll("option"))) {
				(option as HTMLOptionElement).selected = option.getAttribute("value") === "chat_1";
			}
			const event = dom.document.createEvent("Event");
			event.initEvent("change", true, true);
			select.dispatchEvent(event);
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		const status = document.querySelector('[data-testid="library-session-source-status"]')!;
		assert.equal(status.getAttribute("data-source-status"), "revoked");
		assert.match(status.textContent!, /revoked/i);
		assert.equal(document.querySelector('[data-testid="library-open-in-session"]')!.getAttribute("href"), "/chat/chat_1?source=lib_f_abcdefgh");
	});
});

describe("D02 document reader panel", () => {
	it("highlights an exact page passage and exposes local copy + notes without tutor calls", async () => {
		mockFetch({ document: snapshot(), meta: snapshot() });
		storage.set("lh:source-note:v1:library_file:lib_f_abcdefgh", "My private note");
		const sideCalls: unknown[] = [];
		const tutorCalls: unknown[] = [];
		await mount(
			<DocumentReaderPanel
				sourceKind="library_file"
				sourceId="lib_f_abcdefgh"
				excerpt={excerpt()}
				access={{ mode: "all", allowedIds: [] }}
				sessionContext
				statementMessageId="m1"
				onAskTutor={(prompt) => tutorCalls.push(prompt)}
				onAskSideQuestion={(args) => { sideCalls.push(args); return true; }}
				onBackToStatement={() => {}}
			/>,
		);
		const panel = document.querySelector('[data-testid="document-reader-panel"]')!;
		assert.equal(panel.getAttribute("data-source-status"), "ready");
		const mark = document.querySelector('[data-testid="source-highlight"]')!;
		assert.equal(mark.textContent, "Energy is conserved");
		assert.match(panel.textContent!, /Page 2/);
		assert.ok(document.querySelector('[data-testid="source-page"][data-page="2"]'), "the known page is present");
		assert.ok(document.querySelector('[data-testid="source-back-to-statement"]'), "return to statement is offered");
		assert.ok(document.querySelector('[data-testid="source-copy-excerpt"]'), "copy works locally");
		const notes = document.querySelector('[data-testid="source-notes"]') as HTMLTextAreaElement;
		assert.ok(notes, "local notes exist");
		assert.equal(notes.disabled, false);
		assert.equal(notes.value, "My private note", "the local note is loaded without any tutor call");
		assert.equal(tutorCalls.length, 0);
		assert.equal(sideCalls.length, 0);
	});

	it("keeps page-less text traceable without a page number and never guesses on ambiguity", async () => {
		const textDoc = snapshot({
			displayName: "library://notes/plain.md",
			name: "plain.md",
			mimeType: "text/markdown",
			unitKind: "lines",
			pages: undefined,
			text: "Opening. Energy is conserved in a closed system. Closing.",
		});
		mockFetch({ document: textDoc, meta: textDoc });
		const textExcerpt = excerpt({
			displayName: "library://notes/plain.md",
			mimeType: "text/markdown",
			unit: "text",
			page: undefined,
			charStart: 9,
			charEnd: 28,
			text: "Energy is conserved",
		});
		await mount(
			<DocumentReaderPanel sourceKind="library_file" sourceId="lib_f_abcdefgh" excerpt={textExcerpt} access={{ mode: "all", allowedIds: [] }} sessionContext />,
		);
		assert.equal(document.querySelector('[data-testid="source-highlight"]')!.textContent, "Energy is conserved");
		assert.doesNotMatch(document.querySelector('[data-testid="source-excerpt-card"]')!.textContent!, /Page \d/);
		assert.match(document.querySelector('[data-testid="source-excerpt-card"]')!.textContent!, /no page number/i);

		await act(async () => { root!.unmount(); });
		host?.remove();
		const ambiguousDoc = snapshot({ pages: undefined, text: "Repeat me. Repeat me." });
		mockFetch({ document: ambiguousDoc, meta: ambiguousDoc });
		await mount(
			<DocumentReaderPanel
				sourceKind="library_file"
				sourceId="lib_f_abcdefgh"
				excerpt={excerpt({ unit: "text", page: undefined, charStart: 500, charEnd: 509, text: "Repeat me" })}
				access={{ mode: "all", allowedIds: [] }}
				sessionContext
			/>,
		);
		assert.equal(document.querySelector('[data-testid="source-highlight"]'), null, "ambiguous passage is not highlighted");
		assert.equal(document.querySelector('[data-testid="document-reader-panel"]')!.getAttribute("data-source-status"), "ambiguous");
		assert.match(document.querySelector('[data-testid="source-reader-notice"]')!.textContent!, /more than once/i);
	});

	it("does not open/highlight a replaced version, keeps local notes, and marks revoked access distinctly", async () => {
		storage.set("lh:source-note:v1:library_file:lib_f_abcdefgh", "Keep this note");
		mockFetch({
			document: snapshot({ versionHash: "b".repeat(64) }),
			meta: snapshot({ versionHash: "b".repeat(64) }),
		});
		await mount(
			<DocumentReaderPanel sourceKind="library_file" sourceId="lib_f_abcdefgh" excerpt={excerpt()} access={{ mode: "all", allowedIds: [] }} sessionContext />,
		);
		assert.equal(document.querySelector('[data-testid="source-highlight"]'), null);
		assert.equal(document.querySelector('[data-testid="source-document-body"]'), null, "foreign version is not opened as the cited passage");
		assert.equal(document.querySelector('[data-testid="document-reader-panel"]')!.getAttribute("data-source-status"), "version_changed");
		assert.match(document.querySelector('[data-testid="source-reader-notice"]')!.textContent!, /changed/i);
		const notes = document.querySelector('[data-testid="source-notes"]') as HTMLTextAreaElement;
		assert.equal(notes.value, "Keep this note", "own note survives a version change");

		await act(async () => { root!.unmount(); });
		host?.remove();
		mockFetch({ document: snapshot(), meta: snapshot() });
		await mount(
			<DocumentReaderPanel sourceKind="library_file" sourceId="lib_f_abcdefgh" excerpt={excerpt()} access={{ mode: "off", allowedIds: [] }} sessionContext />,
		);
		assert.equal(document.querySelector('[data-testid="document-reader-panel"]')!.getAttribute("data-source-status"), "revoked");
		assert.ok(document.querySelector('[data-testid="source-highlight"]'), "local reading/highlight still possible after tutor access is revoked");
		assert.match(document.querySelector('[data-testid="source-reader-notice"]')!.textContent!, /revoked/i);
	});

	it("distinguishes unread, unreadable and read when opening a source without a citation", async () => {
		mockFetch({ document: snapshot(), meta: snapshot() });
		await mount(
			<DocumentReaderPanel sourceKind="library_file" sourceId="lib_f_abcdefgh" access={{ mode: "all", allowedIds: [] }} sessionContext hasReadExcerpt={false} />,
		);
		assert.equal(document.querySelector('[data-testid="document-reader-panel"]')!.getAttribute("data-source-status"), "unread");
		assert.match(document.querySelector('[data-testid="source-reader-status"]')!.textContent!, /Not yet read/);

		await act(async () => { root!.unmount(); });
		host?.remove();
		mockFetch({ document: snapshot(), meta: snapshot() });
		await mount(
			<DocumentReaderPanel sourceKind="library_file" sourceId="lib_f_abcdefgh" access={{ mode: "all", allowedIds: [] }} sessionContext hasReadExcerpt />,
		);
		assert.equal(document.querySelector('[data-testid="document-reader-panel"]')!.getAttribute("data-source-status"), "read");

		await act(async () => { root!.unmount(); });
		host?.remove();
		mockFetch({
			document: { version: 1, status: "missing", sourceKind: "library_file", sourceId: "lib_f_abcdefgh", reason: "File not found" },
			meta: { version: 1, status: "missing", sourceKind: "library_file", sourceId: "lib_f_abcdefgh", reason: "File not found" },
		});
		await mount(
			<DocumentReaderPanel sourceKind="library_file" sourceId="lib_f_abcdefgh" access={{ mode: "all", allowedIds: [] }} sessionContext />,
		);
		assert.equal(document.querySelector('[data-testid="document-reader-panel"]')!.getAttribute("data-source-status"), "unreadable");
		assert.match(document.querySelector('[data-testid="source-reader-status"]')!.textContent!, /Unreadable/);
	});
});
