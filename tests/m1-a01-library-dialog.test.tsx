import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";

// Isolate the profile BEFORE importing server modules (route handlers use the default data dir).
const PROFILE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m1-a01-dialog-"));
process.env.LH_DATA_DIR = PROFILE_DIR;

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
// next/link's idle prefetch needs these browser globals linkedom lacks.
(globalThis as Record<string, unknown>).self = globalThis;
if (!("requestIdleCallback" in globalThis)) {
	(globalThis as Record<string, unknown>).requestIdleCallback = (cb: (arg: { didTimeout: boolean; timeRemaining: () => number }) => void) =>
		setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 }), 0);
	(globalThis as Record<string, unknown>).cancelIdleCallback = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
}
const restoreDom = installModalDom(dom);
after(restoreDom);

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const boot = bootstrapProfileStorage(PROFILE_DIR);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed (${boot.code}): ${boot.error}`);
if (boot.ok) boot.lease.release();

const { createLibraryFolder, computeLibraryUsageMap, listLibrary, resolveLibraryEntryById, uploadToLibrary } = await import("../src/server/library.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { createSqliteGoalsStore } = await import("../src/store/sqlite/goals.ts");
const { closeAppDb, closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { DELETE } = await import("../app/api/library/[id]/route.ts");
const { StudyLibrary } = await import("../components/library/study-library.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
import type { LibraryEntry } from "../src/core/contracts/library.ts";
import type { LearningGoal } from "../src/core/contracts/goals.ts";

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(PROFILE_DIR, { recursive: true, force: true });
});

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const originalFetch = globalThis.fetch;
afterEach(async () => {
	await act(async () => { root?.unmount(); });
	root = undefined;
	host?.remove();
	globalThis.fetch = originalFetch;
});

function buttonByLabel(label: string): HTMLButtonElement {
	const el = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
	assert.ok(el, `button aria-label=${label}`);
	return el;
}
function buttonByText(text: string): HTMLButtonElement {
	const el = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);
	assert.ok(el, `button text=${text}`);
	return el;
}
async function click(el: HTMLElement) {
	await act(async () => { el.click(); });
	await act(async () => {});
}
/** linkedom does not submit forms from button clicks — dispatch the submit event like v082 tests do. */
async function submitDeleteDialog() {
	const form = document.querySelector('[role="dialog"] form');
	assert.ok(form, "delete form present");
	await act(async () => { form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
	await act(async () => {});
}
const dialogText = () => document.querySelector('[role="dialog"]')?.textContent ?? "";

function makeGoal(refs: LearningGoal["libraryRefs"]): LearningGoal {
	return {
		id: "goal_dialog",
		kind: "learning_goal",
		title: "Dialog Goal",
		subject: "Chemistry",
		status: "active",
		materials: [],
		libraryRefs: refs,
		scopeContract: { summary: "Chemistry scope", includedTopics: [], excludedTopics: [], permittedAids: [], sourceAnchors: [] },
		modules: [], nodes: [], architectRounds: [], advisoryPivots: [], linkedSessionIds: [], linkedExamSimIds: [],
		createdAt: "2026-12-12T08:00:00.000Z", updatedAt: "2026-12-12T08:00:00.000Z",
	};
}

it("A01 W3 real dialog flow: abort keeps the folder, a same-place new link triggers 409 + re-confirmation, restart keeps historical references", async () => {
	const folder = await createLibraryFolder({ name: "DialogCourse", dataDir: PROFILE_DIR });
	const { added } = await uploadToLibrary({
		dataDir: PROFILE_DIR, parentId: folder.id,
		files: [
			{ relativePath: "a.md", bytes: Buffer.from("A notes") },
			{ relativePath: "z.md", bytes: Buffer.from("Z notes") },
		],
	});
	const [aFile, zFile] = added as [LibraryEntry, LibraryEntry];
	const chats = createSqliteChatStore(PROFILE_DIR);
	const chat = chats.createChat("Dialog Chemistry Chat");
	chats.saveSettings(chat.id, { libraryAccess: { mode: "selected", allowedIds: [aFile.id] } });
	createSqliteGoalsStore(PROFILE_DIR).saveGoal(makeGoal([{ id: folder.id, kind: "folder", labelSnapshot: "DialogCourse" }]));

	// Real backend behind fetch: list + the actual DELETE route handler.
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url.startsWith("/api/library?")) return Response.json(listLibrary({ includeUsage: true }));
		if (url === "/api/library") return Response.json(listLibrary({}));
		const del = url.match(/^\/api\/library\/([^/]+)$/);
		if (del && init?.method === "DELETE") {
			return DELETE(new Request(`http://localhost${url}`, { method: "DELETE", body: init.body as string }), { params: Promise.resolve({ id: del[1]! }) });
		}
		return Response.json({ error: "not found" }, { status: 404 });
	}) as typeof fetch;

	async function mount() {
		host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		const initial = listLibrary({ includeUsage: true });
		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
						<StudyLibrary initial={initial} />
					</ServerEventsProvider>
				</InteractionLayersProvider>,
			);
		});
		await act(async () => {});
	}

	await mount();
	assert.ok(document.body.textContent?.includes("DialogCourse"), "folder listed");

	// Open delete: every affected place shown once with kind + title.
	await click(buttonByLabel("Actions for DialogCourse"));
	await click(buttonByText("Delete"));
	assert.match(dialogText(), /Chat: Dialog Chemistry Chat/);
	assert.match(dialogText(), /Study plan: Dialog Goal/);

	// Abort: nothing is deleted.
	await click(buttonByText("Cancel"));
	assert.equal(document.querySelector('[role="dialog"]'), null);
	assert.ok(resolveLibraryEntryById(zFile.id, PROFILE_DIR), "abort keeps files");

	// An unreadable conflict or a display list contradicting the protected IDs cannot be confirmed.
	const backend = globalThis.fetch;
	for (const payload of [null, JSON.stringify({
		usage: { chatIds: [], goalIds: [], examSimIds: [], totalRefs: 0 },
		usageByEntry: { [folder.id]: { chatIds: [], goalIds: ["goal_dialog"], examSimIds: [] } },
	})]) {
		await click(buttonByLabel("Actions for DialogCourse"));
		await click(buttonByText("Delete"));
		globalThis.fetch = async () => new Response(payload, { status: 409 });
		await submitDeleteDialog();
		assert.equal(buttonByText("Delete").disabled, true);
		await click(buttonByText("Cancel"));
		globalThis.fetch = backend;
	}

	// Reopen, then the same chat gains the sibling file z.md behind the dialog's back.
	await click(buttonByLabel("Actions for DialogCourse"));
	await click(buttonByText("Delete"));
	assert.match(dialogText(), /Chat: Dialog Chemistry Chat/);
	chats.saveSettings(chat.id, { libraryAccess: { mode: "selected", allowedIds: [aFile.id, zFile.id] } });
	await submitDeleteDialog();
	assert.match(dialogText(), /Usage changed since this dialog opened/);
	assert.ok(document.querySelector('[role="dialog"]'), "dialog stays open after 409");
	assert.ok(resolveLibraryEntryById(zFile.id, PROFILE_DIR), "409 keeps files");

	// Re-confirm against the updated usage: now it deletes.
	await submitDeleteDialog();
	assert.equal(document.querySelector('[role="dialog"]'), null);
	assert.equal(resolveLibraryEntryById(folder.id, PROFILE_DIR), null, "folder deleted after re-confirmation");

	// Restart: close the DB handle, reopen the profile, remount from persisted state.
	await act(async () => { root?.unmount(); });
	root = undefined;
	host?.remove();
	closeAppDb(PROFILE_DIR);
	await mount();
	assert.ok(!document.body.textContent?.includes("DialogCourse"), "deleted folder stays gone after restart");
	const usageAfterRestart = computeLibraryUsageMap(PROFILE_DIR);
	assert.deepEqual(usageAfterRestart[zFile.id]?.chatIds, [chat.id], "historical chat reference survives restart");
	assert.deepEqual(chats.getChat(chat.id)?.settings?.libraryAccess?.allowedIds, [aFile.id, zFile.id]);
});
