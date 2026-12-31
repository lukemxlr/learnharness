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
	useFreshSourceAccess,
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
import type { SessionLibraryAccess } from "../src/core/contracts/library.ts";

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

type MetaFixture = SourceDocumentMetaOk & { unitKind: NonNullable<SourceDocumentMetaOk["unitKind"]>; unitsTotal: number };
const meta = (overrides: Partial<MetaFixture> = {}): MetaFixture => ({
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
		assert.match(html, /<button[^>]+data-streamdown="link"[^>]*>docs<\/button>/, "ordinary links keep Streamdown's link-safety component");
		assert.doesNotMatch(html, /<a[^>]+href="https:\/\/example\.com/);
		assert.match(html, /data-source-reference="src_0123456789abcdef"/);
	});

	it("keeps javascript, data and lh-citation links out while malformed source links stay plain text", () => {
		const html = renderToStaticMarkup(
			<SourceReferencesContext.Provider value={context()}>
				<MessageResponse mode="static">{`[js](javascript:alert(1)) [data](data:text/html,x) [cite](lh-citation://v1/src_0123456789abcdef) [bad](lh-source://v1/not-an-id) ${serializeSourceReference(excerpt().id)}`}</MessageResponse>
			</SourceReferencesContext.Provider>,
		);
		assert.doesNotMatch(html, /href="(?:javascript|data|lh-citation|lh-source):/i);
		assert.doesNotMatch(html, /lh-citation:/);
		assert.match(html, /bad/, "malformed source links keep their label as plain text");
		assert.match(html, /data-source-reference="src_0123456789abcdef"/);
		const incompleteHtml = renderToStaticMarkup(
			<SourceReferencesContext.Provider value={context()}>
				<MessageResponse>{"[partial TAIL"}</MessageResponse>
			</SourceReferencesContext.Provider>,
		);
		assert.doesNotMatch(incompleteHtml, /href="streamdown:incomplete-link"/);
		assert.doesNotMatch(incompleteHtml, /data-source-reference/);
		assert.match(incompleteHtml, /\[blocked\]/, "Streamdown's incomplete-link hardening still runs");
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
async function remount(node: React.ReactNode) {
	if (root) await act(async () => { root!.unmount(); });
	host?.remove();
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => { root!.render(node); });
	await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}
async function waitFor(predicate: () => boolean, label = "condition", timeoutMs = 2_000) {
	const deadline = performance.now() + timeoutMs;
	while (!predicate()) {
		if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
	}
}
function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
	return { promise, resolve, reject };
}
function selectArticleText(text: string) {
	const article = document.querySelector('[data-testid="source-document-body"]') as HTMLElement;
	assert.ok(article, "document body is rendered");
	const descriptor = Object.getOwnPropertyDescriptor(dom.window, "getSelection");
	Object.defineProperty(dom.window, "getSelection", {
		configurable: true,
		value: () => ({ isCollapsed: false, rangeCount: 1, toString: () => text, anchorNode: article, focusNode: article }),
	});
	try {
		article.dispatchEvent(new Event("mouseup", { bubbles: true }));
	} finally {
		if (descriptor) Object.defineProperty(dom.window, "getSelection", descriptor);
		else Reflect.deleteProperty(dom.window, "getSelection");
	}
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
		mockFetch({ meta: meta(), document: snapshot() });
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
		mockFetch({ meta: meta(), document: snapshot() });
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
		mockFetch({ meta: meta(), document: snapshot() });
		const revoked = context({ access: { mode: "off", allowedIds: [] } });
		await mount(
			<SourceReferencesContext.Provider value={revoked}>
				<SourcePreviewCard excerpt={excerpt()} anchor={null} messageId="m1" onClose={() => {}} />
			</SourceReferencesContext.Provider>,
		);
		assert.equal(document.querySelector('[data-testid="source-preview"]')!.getAttribute("data-source-status"), "revoked");
		assert.equal(document.querySelector('[data-testid="source-preview-side-question"]'), null);
		assert.equal((document.querySelector('[data-testid="source-preview-open"]') as HTMLButtonElement).disabled, false, "local reading still opens");

		mockFetch({ meta: meta({ versionHash: "b".repeat(64) }), document: snapshot({ versionHash: "b".repeat(64) }) });
		await remount(
			<SourceReferencesContext.Provider value={context()}>
				<SourcePreviewCard excerpt={excerpt()} anchor={null} messageId="m1" onClose={() => {}} />
			</SourceReferencesContext.Provider>,
		);
		assert.equal(document.querySelector('[data-testid="source-preview"]')!.getAttribute("data-source-status"), "version_changed");
		assert.equal((document.querySelector('[data-testid="source-preview-open"]') as HTMLButtonElement).disabled, false, "current version opens without a highlight");
		assert.equal(document.querySelector('[data-testid="source-preview-side-question"]'), null);
		assert.match(document.querySelector('[data-testid="source-preview-status"]')!.textContent!, /current version/i);
		assert.match(document.querySelector('[data-testid="source-preview-status"]')!.textContent!, /no highlight/i);

		mockFetch({ meta: { version: 1, status: "missing", sourceKind: "library_file", sourceId: "lib_f_abcdefgh", reason: "File not found" } });
		await remount(
			<SourceReferencesContext.Provider value={context()}>
				<SourcePreviewCard excerpt={excerpt()} anchor={null} messageId="m1" onClose={() => {}} />
			</SourceReferencesContext.Provider>,
		);
		assert.equal(document.querySelector('[data-testid="source-preview"]')!.getAttribute("data-source-status"), "unreadable");
		assert.equal((document.querySelector('[data-testid="source-preview-open"]') as HTMLButtonElement).disabled, true);
		assert.match(sourcePreviewStatusDetail("revoked", false), /Local reading still works/);
	});

	it("fails closed on non-OK or rejected access refreshes and while the refresh is pending", async () => {
		mockFetch({ meta: meta(), document: snapshot() });
		for (const refreshAccess of [
			async (): Promise<SessionLibraryAccess | null> => null,
			async (): Promise<SessionLibraryAccess> => { throw new Error("offline"); },
		]) {
			await remount(
				<SourceReferencesContext.Provider value={context({ refreshAccess })}>
					<SourcePreviewCard excerpt={excerpt()} anchor={null} messageId="m1" onClose={() => {}} />
				</SourceReferencesContext.Provider>,
			);
			await waitFor(() => document.querySelector('[data-testid="source-preview"]')!.getAttribute("data-source-status") !== "loading", "access failure state");
			const preview = document.querySelector('[data-testid="source-preview"]')!;
			assert.equal(preview.getAttribute("data-source-status"), "revoked");
			assert.equal(document.querySelector('[data-testid="source-preview-side-question"]'), null, "tutor action is hidden");
			assert.equal((document.querySelector('[data-testid="source-preview-open"]') as HTMLButtonElement).disabled, false, "local reading stays available");
			assert.doesNotMatch(preview.textContent!, /Source passage verified/);
		}

		const pending = deferred<SessionLibraryAccess | undefined>();
		await remount(
			<SourceReferencesContext.Provider value={context({ refreshAccess: () => pending.promise })}>
				<SourcePreviewCard excerpt={excerpt()} anchor={null} messageId="m1" onClose={() => {}} />
			</SourceReferencesContext.Provider>,
		);
		assert.equal(document.querySelector('[data-testid="source-preview-side-question"]'), null, "no tutor action before fresh check completes");
		await act(async () => { pending.resolve({ mode: "all", allowedIds: [] }); });
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-preview-side-question"]')), "side question after fresh grant");
	});

	it("hides the side question again when click-time authorization is denied between open and click", async () => {
		mockFetch({ meta: meta(), document: snapshot() });
		let allow = true;
		let checks = 0;
		const refreshAccess = async () => {
			checks++;
			return allow ? { mode: "all" as const, allowedIds: [] } : { mode: "off" as const, allowedIds: [] };
		};
		const sideCalls: unknown[] = [];
		await mount(
			<SourceReferencesContext.Provider value={context({
				refreshAccess,
				openSideQuestion: (args) => {
					sideCalls.push(args);
					allow = false;
					return false;
				},
			})}>
				<SourcePreviewCard excerpt={excerpt()} anchor={null} messageId="m1" onClose={() => {}} />
			</SourceReferencesContext.Provider>,
		);
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-preview-side-question"]')), "side question after fresh check");
		await act(async () => {
			(document.querySelector('[data-testid="source-preview-side-question"]') as HTMLButtonElement).click();
		});
		await waitFor(() => document.querySelector('[data-testid="source-preview-side-question"]') === null, "side question hidden after denied click");
		assert.equal(sideCalls.length, 1);
		assert.equal((sideCalls[0] as { sourceKind?: string }).sourceKind, "library_file");
		assert.equal((sideCalls[0] as { sourceId?: string }).sourceId, "lib_f_abcdefgh");
		assert.ok(checks >= 2, "the reader rechecks access after denial");
		assert.equal((document.querySelector('[data-testid="source-preview-open"]') as HTMLButtonElement).disabled, false, "local reading stays available");
	});

	it("verifies the passage against the snapshot and never calls ambiguous or missing passages verified", async () => {
		const ambiguousDoc = snapshot({ pages: [{ page: 2, text: "X X" }] });
		mockFetch({ meta: meta(), document: ambiguousDoc });
		await mount(
			<SourceReferencesContext.Provider value={context()}>
				<SourcePreviewCard excerpt={excerpt({ text: "X", charStart: 50, charEnd: 51 })} anchor={null} messageId="m1" onClose={() => {}} />
			</SourceReferencesContext.Provider>,
		);
		await waitFor(() => document.querySelector('[data-testid="source-preview"]')!.getAttribute("data-source-status") === "ambiguous", "ambiguous preview");
		assert.match(document.querySelector('[data-testid="source-preview-status"]')!.textContent!, /more than once/i);
		assert.doesNotMatch(document.querySelector('[data-testid="source-preview"]')!.textContent!, /verified/i);
		assert.equal((document.querySelector('[data-testid="source-preview-open"]') as HTMLButtonElement).disabled, false, "local reading still opens");

		mockFetch({ meta: meta(), document: snapshot() });
		await remount(
			<SourceReferencesContext.Provider value={context()}>
				<SourcePreviewCard excerpt={excerpt({ text: "Missing sentence" })} anchor={null} messageId="m1" onClose={() => {}} />
			</SourceReferencesContext.Provider>,
		);
		await waitFor(() => document.querySelector('[data-testid="source-preview"]')!.getAttribute("data-source-status") === "not_found", "missing passage preview");
		assert.match(document.querySelector('[data-testid="source-preview-status"]')!.textContent!, /not found/i);
		assert.doesNotMatch(document.querySelector('[data-testid="source-preview"]')!.textContent!, /verified/i);
	});

	it("shows a visual image excerpt without inventing a page and a scanned PDF page image", async () => {
		const imageMeta = meta({
			name: "scan.png",
			displayName: "library://notes/scan.png",
			mimeType: "image/png",
			unitKind: "images",
			unitsTotal: 1,
			visual: true,
			contentUrl: "/api/library/lib_f_abcdefgh/content",
		});
		const imageSnapshot = snapshot({
			...imageMeta,
			text: "",
			pages: [{ page: 1, text: "", classification: "image", visual: true }],
		});
		mockFetch({ meta: imageMeta, document: imageSnapshot });
		await mount(
			<SourceReferencesContext.Provider value={context()}>
				<SourcePreviewCard
					excerpt={excerpt({ unit: "image", page: undefined, charStart: 0, charEnd: 0, text: "", visual: true, mimeType: "image/png", displayName: "library://notes/scan.png" })}
					anchor={null}
					messageId="m1"
					onClose={() => {}}
				/>
			</SourceReferencesContext.Provider>,
		);
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-preview-image"]')), "visual mounted");
		assert.doesNotMatch(document.body.textContent!, /Source verified|Source passage verified/);
		await act(async () => { document.querySelector('[data-testid="source-preview-image"]')!.dispatchEvent(new Event("load")); });
		await waitFor(() => document.querySelector('[data-testid="source-preview"]')!.getAttribute("data-source-status") === "ready", "visual image preview");
		const image = document.querySelector('[data-testid="source-preview-image"]') as HTMLImageElement;
		assert.ok(image, "visual preview renders the image");
		assert.equal(image.getAttribute("src"), "/api/library/lib_f_abcdefgh/content");
		assert.match(document.querySelector('[data-testid="source-preview"]')!.textContent!, /No page number/);
		assert.doesNotMatch(document.querySelector('[data-testid="source-preview"]')!.textContent!, /Page 1/);

		const scannedSnapshot = snapshot({
			pages: [
				{ page: 1, text: "Typed page." },
				{ page: 2, text: "", classification: "scanned_image", visual: true },
			],
		});
		mockFetch({ meta: meta(), document: scannedSnapshot });
		await remount(
			<SourceReferencesContext.Provider value={context()}>
				<SourcePreviewCard excerpt={excerpt({ page: 2, charStart: 0, charEnd: 0, text: "", visual: true })} anchor={null} messageId="m1" onClose={() => {}} />
			</SourceReferencesContext.Provider>,
		);
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-preview-image"]')), "visual mounted");
		assert.doesNotMatch(document.body.textContent!, /Source verified|Source passage verified/);
		await act(async () => { document.querySelector('[data-testid="source-preview-image"]')!.dispatchEvent(new Event("load")); });
		await waitFor(() => document.querySelector('[data-testid="source-preview"]')!.getAttribute("data-source-status") === "ready", "scanned page preview");
		const pageImage = document.querySelector('[data-testid="source-preview-image"]') as HTMLImageElement;
		assert.ok(pageImage, "visual PDF page preview renders its page image");
		assert.equal(pageImage.getAttribute("src"), `/api/sources/page?kind=library_file&id=lib_f_abcdefgh&page=2&version=${VERSION}`);
		assert.match(document.querySelector('[data-testid="source-preview"]')!.textContent!, /Page 2/);

		await act(async () => { pageImage.dispatchEvent(new Event("error")); });
		assert.equal(document.querySelector('[data-testid="source-preview"]')!.getAttribute("data-source-status"), "unreadable");

		const attachmentId = "d".repeat(64);
		const attachmentMeta = meta({
			sourceKind: "attachment",
			sourceId: attachmentId,
			displayName: "scan.png",
			name: "scan.png",
			mimeType: "image/png",
			unitKind: "images",
			unitsTotal: 1,
			visual: true,
			libraryAncestorIds: undefined,
			contentUrl: `/api/attachments/${attachmentId}`,
		});
		mockFetch({
			meta: attachmentMeta,
			document: snapshot({ ...attachmentMeta, text: "", pages: [{ page: 1, text: "", classification: "image", visual: true }] }),
		});
		await remount(
			<SourceReferencesContext.Provider value={context()}>
				<SourcePreviewCard
					excerpt={excerpt({
						sourceKind: "attachment",
						sourceId: attachmentId,
						unit: "image",
						page: undefined,
						charStart: 0,
						charEnd: 0,
						text: "",
						visual: true,
						mimeType: "image/png",
						displayName: "scan.png",
					})}
					anchor={null}
					messageId="m1"
					onClose={() => {}}
				/>
			</SourceReferencesContext.Provider>,
		);
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-preview-image"]')), "attachment image preview");
		assert.equal(document.querySelector('[data-testid="source-preview-image"]')!.getAttribute("src"), `/api/attachments/${attachmentId}`);
		assert.doesNotMatch(document.querySelector('[data-testid="source-preview"]')!.textContent!, /Page 1/);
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

	it("shows a visible session-check failure when source metadata fails instead of staying on Checking", async () => {
		globalThis.fetch = async (input) => {
			const url = String(input);
			if (url === "/api/chats") return Response.json({ chats: [{ id: "chat_1", title: "Lesson 1" }] });
			if (url === "/api/chats/chat_1") {
				return Response.json({
					id: "chat_1",
					title: "Lesson 1",
					messages: [],
					settings: { libraryAccess: { mode: "all", allowedIds: [] } },
				});
			}
			if (url.startsWith("/api/sources/document?")) {
				if (url.includes("meta=1")) return new Response(null, { status: 503 });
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
		const select = document.querySelector('[data-testid="library-reader-session-select"]') as HTMLSelectElement;
		await act(async () => {
			for (const option of Array.from(select.querySelectorAll("option"))) {
				(option as HTMLOptionElement).selected = option.getAttribute("value") === "chat_1";
			}
			const event = dom.document.createEvent("Event");
			event.initEvent("change", true, true);
			select.dispatchEvent(event);
		});
		await waitFor(() => document.querySelector('[data-testid="library-session-source-status"]') !== null, "library session status");
		const status = document.querySelector('[data-testid="library-session-source-status"]')!;
		await waitFor(() => status.getAttribute("data-source-status") === "error", "meta error visible in library status");
		assert.match(status.textContent!, /could not be checked/i);
		assert.doesNotMatch(status.textContent!, /Checking this session/);
		assert.ok(document.querySelector('[data-testid="source-document-body"]'), "local reader remains usable");
	});
});

function AccessHookProbe({ refresh }: { refresh: () => Promise<SessionLibraryAccess | null | undefined> }) {
	const state = useFreshSourceAccess({ mode: "all", allowedIds: [] }, refresh, "probe");
	return (
		<button
			type="button"
			data-testid="access-hook-probe"
			data-status={state.loading ? "loading" : state.failed ? "failed" : "ready"}
			data-access={state.effectiveAccess?.mode ?? "none"}
			onClick={() => void state.recheck()}
		>
			{state.loading ? "loading" : state.effectiveAccess?.mode ?? "none"}
		</button>
	);
}

describe("D02 source access hook sequencing", () => {
	it("drops a prior successful refresh when the session revokes access in another control", async () => {
		mockFetch({ meta: meta(), document: snapshot() });
		const refreshAccess = async () => ({ mode: "all" as const, allowedIds: [] });
		const preview = (access: SessionLibraryAccess) => (
			<SourceReferencesContext.Provider value={context({ access, refreshAccess })}>
				<SourcePreviewCard excerpt={excerpt()} anchor={null} messageId="m1" onClose={() => {}} />
			</SourceReferencesContext.Provider>
		);
		await mount(preview({ mode: "all", allowedIds: [] }));
		assert.ok(document.querySelector('[data-testid="source-preview-side-question"]'));
		await act(async () => root!.render(preview({ mode: "off", allowedIds: [] })));
		assert.equal(document.querySelector('[data-testid="source-preview"]')!.getAttribute("data-source-status"), "revoked");
	});

	it("ignores older late refresh responses and keeps the latest failure or revocation", async () => {
		const first = deferred<SessionLibraryAccess | undefined>();
		const second = deferred<SessionLibraryAccess | undefined>();
		const third = deferred<SessionLibraryAccess | undefined>();
		const responses = [first.promise, second.promise, third.promise];
		await mount(<AccessHookProbe refresh={() => responses.shift()!} />);
		const probe = document.querySelector('[data-testid="access-hook-probe"]') as HTMLButtonElement;
		assert.equal(probe.getAttribute("data-status"), "loading");
		await act(async () => { probe.click(); });
		await act(async () => { probe.click(); });
		await act(async () => { third.resolve({ mode: "off", allowedIds: [] }); });
		await waitFor(() => probe.getAttribute("data-access") === "off", "latest access applied");
		await act(async () => { second.resolve({ mode: "all", allowedIds: [] }); });
		await act(async () => { first.resolve({ mode: "all", allowedIds: [] }); });
		assert.equal(probe.getAttribute("data-access"), "off", "late older grants never overwrite the newer revocation");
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
				onAskTutor={(prompt) => { tutorCalls.push(prompt); return true; }}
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

	it("opens the current version without a guessed highlight after a version change, keeps local notes, and marks revoked access distinctly", async () => {
		storage.set("lh:source-note:v1:library_file:lib_f_abcdefgh", "Keep this note");
		mockFetch({
			document: snapshot({ versionHash: "b".repeat(64), pages: [{ page: 2, text: "Changed current text." }] }),
			meta: snapshot({ versionHash: "b".repeat(64) }),
		});
		await mount(
			<DocumentReaderPanel sourceKind="library_file" sourceId="lib_f_abcdefgh" excerpt={excerpt()} access={{ mode: "all", allowedIds: [] }} sessionContext />,
		);
		assert.equal(document.querySelector('[data-testid="source-highlight"]'), null, "no highlight is guessed in the newer version");
		assert.ok(document.querySelector('[data-testid="source-document-body"]'), "the current version is still readable");
		assert.match(document.querySelector('[data-testid="source-document-body"]')!.textContent!, /Changed current text/);
		assert.equal(document.querySelector('[data-testid="document-reader-panel"]')!.getAttribute("data-source-status"), "version_changed");
		assert.match(document.querySelector('[data-testid="source-reader-notice"]')!.textContent!, /changed/i);
		assert.match(document.querySelector('[data-testid="source-reader-notice"]')!.textContent!, /current version/i);
		assert.match(document.querySelector('[data-testid="source-reader-notice"]')!.textContent!, /no highlight/i);
		assert.ok(document.querySelector('[data-testid="source-copy-excerpt"]'), "local copy stays available");
		const notes = document.querySelector('[data-testid="source-notes"]') as HTMLTextAreaElement;
		assert.equal(notes.value, "Keep this note", "own note survives a version change");

		mockFetch({ document: snapshot(), meta: snapshot() });
		await remount(
			<DocumentReaderPanel sourceKind="library_file" sourceId="lib_f_abcdefgh" excerpt={excerpt()} access={{ mode: "off", allowedIds: [] }} sessionContext />,
		);
		assert.equal(document.querySelector('[data-testid="document-reader-panel"]')!.getAttribute("data-source-status"), "revoked");
		assert.ok(document.querySelector('[data-testid="source-highlight"]'), "local reading/highlight still possible after tutor access is revoked");
		assert.match(document.querySelector('[data-testid="source-reader-notice"]')!.textContent!, /revoked/i);
	});

	it("renders a standalone image without a page number and a scanned PDF page with one clear highlight", async () => {
		const imageMeta = meta({
			name: "scan.png",
			displayName: "library://notes/scan.png",
			mimeType: "image/png",
			unitKind: "images",
			unitsTotal: 1,
			visual: true,
			contentUrl: "/api/library/lib_f_abcdefgh/content",
		});
		const imageSnapshot = snapshot({
			...imageMeta,
			text: "",
			pages: [{ page: 1, text: "", classification: "image", visual: true }],
		});
		mockFetch({ document: imageSnapshot, meta: imageMeta });
		await mount(
			<DocumentReaderPanel
				sourceKind="library_file"
				sourceId="lib_f_abcdefgh"
				excerpt={excerpt({ unit: "image", page: undefined, charStart: 0, charEnd: 0, text: "", visual: true, mimeType: "image/png", displayName: "library://notes/scan.png" })}
				access={{ mode: "all", allowedIds: [] }}
				sessionContext
			/>,
		);
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-document-image"]')), "visual mounted");
		assert.doesNotMatch(document.body.textContent!, /Source verified|Source passage verified/);
		await act(async () => { document.querySelector('[data-testid="source-document-image"]')!.dispatchEvent(new Event("load")); });
		await waitFor(() => document.querySelector('[data-testid="document-reader-panel"]')!.getAttribute("data-source-status") === "ready", "image reader ready");
		const image = document.querySelector('img[data-testid="source-document-image"]') as HTMLImageElement;
		assert.ok(image, "image reader shows the image");
		assert.equal(image.getAttribute("src"), "/api/library/lib_f_abcdefgh/content");
		assert.match(document.querySelector('[data-testid="source-excerpt-card"]')!.textContent!, /no page number/i);
		assert.doesNotMatch(document.querySelector('[data-testid="document-reader-panel"]')!.textContent!, /Page 1/);
		assert.equal(document.querySelectorAll('[data-testid="source-highlight"]').length, 1);
		assert.match(document.querySelector('[data-testid="source-highlight"]')!.textContent!, /no page number/i);

		const scannedSnapshot = snapshot({
			pages: [
				{ page: 1, text: "Typed page." },
				{ page: 2, text: "", classification: "scanned_image", visual: true },
				{ page: 3, text: "Another typed page." },
			],
		});
		mockFetch({ document: scannedSnapshot, meta: meta() });
		await remount(
			<DocumentReaderPanel
				sourceKind="library_file"
				sourceId="lib_f_abcdefgh"
				excerpt={excerpt({ page: 2, charStart: 0, charEnd: 0, text: "", visual: true })}
				access={{ mode: "all", allowedIds: [] }}
				sessionContext
			/>,
		);
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-page-image"][data-page="2"]')), "scanned page image");
		const scannedImage = document.querySelector('[data-testid="source-page-image"][data-page="2"] img') as HTMLImageElement;
		await act(async () => { scannedImage.dispatchEvent(new Event("load")); });
		assert.ok(scannedImage, "scanned PDF page renders its page image");
		assert.equal(scannedImage.getAttribute("src"), `/api/sources/page?kind=library_file&id=lib_f_abcdefgh&page=2&version=${VERSION}`);
		const highlights = document.querySelectorAll('[data-testid="source-highlight"]');
		assert.equal(highlights.length, 1, "the visual receipt has one unique highlight");
		assert.equal(highlights[0]!.getAttribute("data-visual"), "true");
		assert.equal(highlights[0]!.getAttribute("data-page"), "2");
		await act(async () => { scannedImage.dispatchEvent(new Event("error")); });
		assert.equal(document.querySelector('[data-testid="document-reader-panel"]')!.getAttribute("data-source-status"), "unreadable");
		assert.equal(document.querySelector('[data-testid="source-highlight"]'), null);
		assert.equal(document.querySelector('[data-testid="source-page"][data-page="1"] [data-testid="source-highlight"]'), null);
		assert.equal(document.querySelector('[data-testid="source-page-image"][data-page="1"]'), null);
	});

	it("keeps a reader revocation when access returns to its original off value", async () => {
		mockFetch({ document: snapshot(), meta: snapshot() });
		const off: SessionLibraryAccess = { mode: "off", allowedIds: [] };
		const all: SessionLibraryAccess = { mode: "all", allowedIds: [] };
		const refreshAccess = async () => all;
		const panel = (access: SessionLibraryAccess) => (
			<DocumentReaderPanel sourceKind="library_file" sourceId="lib_f_abcdefgh" excerpt={excerpt()}
				access={access} sessionContext refreshAccess={refreshAccess} onAskTutor={() => false} />
		);
		const status = () => document.querySelector('[data-testid="document-reader-panel"]')?.getAttribute("data-source-status");
		await mount(panel(off));
		await waitFor(() => status() === "ready", "fresh grant");
		await act(async () => { root!.render(panel(all)); });
		await act(async () => { root!.render(panel(off)); });
		assert.equal(status(), "revoked");
		await act(async () => { selectArticleText("Energy is conserved"); });
		assert.ok(document.querySelector('[data-testid="source-selection-copy"]'));
		assert.equal(document.querySelector('[data-testid="source-selection-ask-tutor"]'), null);
	});

	it("gates selection tutor actions on reader access refresh and handles denial between open and click", async () => {
		mockFetch({ document: snapshot(), meta: snapshot() });
		const initialAccess = deferred<SessionLibraryAccess | undefined>();
		let currentAccess: SessionLibraryAccess = { mode: "all", allowedIds: [] };
		let refreshCalls = 0;
		const refreshAccess = async () => {
			refreshCalls++;
			if (refreshCalls === 1) return initialAccess.promise;
			return currentAccess;
		};
		const tutorCalls: unknown[] = [];
		const sideCalls: unknown[] = [];
		await mount(
			<DocumentReaderPanel
				sourceKind="library_file"
				sourceId="lib_f_abcdefgh"
				excerpt={excerpt()}
				access={{ mode: "off", allowedIds: [] }}
				sessionContext
				statementMessageId="m1"
				onAskTutor={(prompt, source) => { tutorCalls.push({ prompt, source }); return false; }}
				onAskSideQuestion={(args) => { sideCalls.push(args); return true; }}
				refreshAccess={refreshAccess}
			/>,
		);
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-document-body"]')), "local document ready");
		selectArticleText("Energy is conserved");
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
		assert.ok(document.querySelector('[data-testid="source-selection-copy"]'), "local copy stays available while access is pending");
		assert.equal(document.querySelector('[data-testid="source-selection-ask-tutor"]'), null, "Ask tutor waits for fresh access");
		assert.equal(document.querySelector('[data-testid="source-selection-side-question"]'), null, "Side question waits for fresh access");

		await act(async () => { initialAccess.resolve({ mode: "all", allowedIds: [] }); });
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-selection-ask-tutor"]')), "tutor actions after fresh access");
		assert.ok(document.querySelector('[data-testid="source-selection-side-question"]'));

		currentAccess = { mode: "off", allowedIds: [] };
		await act(async () => {
			(document.querySelector('[data-testid="source-selection-ask-tutor"]') as HTMLButtonElement).click();
		});
		await waitFor(() => document.querySelector('[data-testid="source-selection-ask-tutor"]') === null, "revocation hides tutor actions");
		assert.equal(tutorCalls.length, 1);
		assert.match(JSON.stringify(tutorCalls[0]), /Energy is conserved/);
		assert.match(JSON.stringify(tutorCalls[0]), /lib_f_abcdefgh/);
		assert.equal(sideCalls.length, 0);
		assert.equal(document.querySelector('[data-testid="source-notes"]')!.hasAttribute("disabled"), false, "notes remain local");
	});

	it("fails closed in the reader when the access refresh rejects, and still renders page 501 highlights", async () => {
		mockFetch({ document: snapshot(), meta: snapshot() });
		await mount(
			<DocumentReaderPanel
				sourceKind="library_file"
				sourceId="lib_f_abcdefgh"
				excerpt={excerpt()}
				access={{ mode: "all", allowedIds: [] }}
				sessionContext
				onAskTutor={() => true}
				onAskSideQuestion={() => true}
				refreshAccess={async () => { throw new Error("offline"); }}
			/>,
		);
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-document-body"]')), "local reader body despite failed access");
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-reader-notice"]')), "reader access failure notice");
		assert.match(document.querySelector('[data-testid="source-reader-notice"]')!.textContent!, /could not be checked/i);
		selectArticleText("Energy is conserved");
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
		assert.ok(document.querySelector('[data-testid="source-selection-copy"]'), "local copy remains available");
		assert.equal(document.querySelector('[data-testid="source-selection-ask-tutor"]'), null);
		assert.equal(document.querySelector('[data-testid="source-selection-side-question"]'), null);

		const longExcerpt = excerpt({ page: 501, text: "Page five hundred one unique passage.", charEnd: "Page five hundred one unique passage.".length });
		mockFetch({
			meta: meta({ unitsTotal: 501 }),
			document: snapshot({ unitsTotal: 501, pages: [{ page: 501, text: "Page five hundred one unique passage." }] }),
		});
		await remount(
			<DocumentReaderPanel sourceKind="library_file" sourceId="lib_f_abcdefgh" excerpt={longExcerpt} access={{ mode: "all", allowedIds: [] }} sessionContext />,
		);
		await waitFor(() => Boolean(document.querySelector('[data-testid="source-page"][data-page="501"]')), "page 501 rendered");
		assert.equal(document.querySelector('[data-testid="source-page"][data-page="501"] [data-testid="source-highlight"]')!.textContent, "Page five hundred one unique passage.");
		assert.equal(document.querySelector('[data-testid="document-reader-panel"]')!.getAttribute("data-source-status"), "ready");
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
