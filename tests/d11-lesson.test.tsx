import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";

// Isolate LH_DATA_DIR BEFORE importing server/store modules. Synthetic profile only.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-d11-"));
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(dataDir, "auth.json");
globalThis.fetch = async () => { throw new Error("External network disabled"); };

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const boot = bootstrapProfileStorage(dataDir);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed: ${boot.error}`);

const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { stores } = await import("../src/server/stores.ts");
const { getPersonalProfile, savePersonalProfile } = await import("../src/server/personal-profile.ts");
const { GET, POST } = await import("../app/api/chats/[id]/lesson/route.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(dataDir, { recursive: true, force: true });
});

const create = (subject: string) => stores.chatStore.createChat("Test", undefined, { subject, topic: "Manual", topicSource: "manual" }).id;
async function request(id: string, action?: unknown) {
	const context = { params: Promise.resolve({ id }) };
	const url = "http://localhost/api/chats/" + id + "/lesson";
	return action ? POST(new Request(url, { method: "POST", body: JSON.stringify(action) }), context)
		: GET(new Request(url), context);
}
const read = async (id: string) => (await request(id)).json();

it("freezes the subject or general default at creation and promotes only explicitly", async () => {
	const old = create("Chemistry");
	assert.equal((await read(old)).style, "adaptive");
	await request(old, { style: "dialogue" });
	stores.chatStore.saveSettings(old, {});
	assert.equal((await read(old)).style, "dialogue");
	assert.deepEqual(getPersonalProfile().preferences, {});
	await request(old, { save: "subject" });
	await request(old, { style: "intensive" });
	await request(old, { save: "general" });
	const chemistry = create("CHEMISTRY");
	assert.equal((await read(create("Math"))).style, "intensive");
	await request(old, { save: "subject" });
	closeAllAppDbs();
	assert.equal((await read(chemistry)).style, "dialogue");
	assert.equal((await read(old)).style, "intensive");
	assert.equal((await request(old, { style: "__proto__" })).status, 400);
	assert.equal((await request("missing")).status, 404);
	assert.equal((await request(stores.chatStore.createChat("Practice", "practice").id)).status, 404);
});

it("suggests D10 remaining time without starting a timer or replacing a choice", async () => {
	const { addDailyGoalExternalEntry, setDailyGoalMinutes } = await import("../src/server/daily-goal.ts");
	setDailyGoalMinutes(45);
	addDailyGoalExternalEntry({ minutes: 25 });
	const id = create("Time");
	assert.equal((await read(id)).suggestion, 20);
	assert.equal((await read(id)).until, undefined);
	const start = Date.now();
	const until = (await (await request(id, { minutes: 12 })).json()).until;
	assert.ok(until >= start + 720000 && until <= Date.now() + 720000);
	assert.equal((await read(id)).suggestion, null);
	await request(id, { extend: 5 });
	assert.equal((await read(id)).until, until + 300000);
	await request(id, { minutes: 1 });
	assert.ok((await read(id)).until < until);
	for (const minutes of [-1, 0, 1.5, "12", 1e30]) assert.equal((await request(id, { minutes })).status, 400);
	await request(id, { minutes: null });
	assert.equal((await read(id)).until, undefined);
	assert.equal((await request(id, { extend: 5 })).status, 400);
});

it("delivers style and time to the teacher without profile fields or automatic conclusion", async () => {
	process.env.OPENROUTER_API_KEY = "test-key-presence-gate";
	const { createFauxCore, fauxAssistantMessage } = await import("@earendil-works/pi-ai");
	const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
	const { handleChatRequest } = await import("../src/server/chat-handler.ts");
	const { runningTurn } = await import("../src/server/turn-runs.ts");
	savePersonalProfile({ preferences: { freeformNotes: "PRIVATE_SENTINEL" } });
	const chatId = create("Time");
	await request(chatId, { style: "explanatory" });
	await request(chatId, { minutes: 1 });
	stores.chatStore.saveSettings(chatId, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	const faux = createFauxCore({});
	let prompt = "";
	faux.setResponses([context => {
		prompt = JSON.stringify(context.messages.filter(m => m.role === "system"));
		return fauxAssistantMessage("Example");
	}]);
	const res = await handleChatRequest(new Request("http://test/api/chat", {
		method: "POST", body: JSON.stringify({ chatId, input: { type: "text", text: "Teach" } }),
	}), opts => createTeacherAgent(undefined, { messages: opts.messages, memoryBrief: opts.memoryBrief, engine: { model: faux.getModel(), streamFn: faux.streamSimple } }));
	assert.equal(res.status, 200);
	const handle = runningTurn(chatId);
	const wire = handle ? await new Response(handle.subscribe()).text() : "no handle";
	assert.ok(prompt, wire.slice(-650));
	assert.ok(prompt.includes("Explanatory") && prompt.includes("1 min remaining"));
	assert.match(prompt, /recommend a next step.*minutes.*why/i);
	assert.ok(prompt.includes("Never end") && !prompt.includes("PRIVATE_SENTINEL"));
});

it("retains earlier proof and mistakes while an explain question is unanswered", async () => {
	const id = create("Physics");
	const { fauxAssistantMessage, fauxToolCall } = await import("@earendil-works/pi-ai");
	const question = fauxToolCall("explain", { question: "Why?", answer: "SECRET" }, { id: "current" });
	stores.chatStore.saveMessages(id, [{ ...fauxAssistantMessage([question], { stopReason: "toolUse" }), id: "pending" }]);
	for (const toolCallId of ["solved", "mistake", "current"]) {
		stores.learnerStore.appendEvidence({
			id: toolCallId, dedupeKey: toolCallId, chatId: id, toolCallId, at: new Date().toISOString(),
			subject: "Physics", topic: "Light", promptSummary: toolCallId === "current" ? "SECRET" : toolCallId,
			sourceKind: "practice", competencyIds: [], adjustments: [],
			original: { outcome: toolCallId === "mistake" ? "incorrect" : "solved", rung: "R0",
				missClass: null, verdict: "SECRET", gradingMethod: "deterministic" },
		});
	}
	const { review } = await read(id);
	assert.deepEqual(review.independent, ["solved"]);
	assert.deepEqual(review.open, ["mistake", "Current question"]);
	assert.doesNotMatch(JSON.stringify(review), /SECRET/);
});

it("keeps evidence local, separates independent work and preserves the chosen next step", async () => {
	const id = create("Physics");
	stores.chatStore.saveTree(id, { nodes: [{ id: "n", title: "Optics" }], edges: [], version: 1 });
	for (const prompt of ["Lenses", "Mirrors", "Other session", "Correct quiz"]) {
		stores.learnerStore.appendEvidence({
			id: prompt, dedupeKey: prompt, at: new Date().toISOString(), subject: "Physics", topic: "Light",
			chatId: prompt === "Other session" ? create("Physics") : id, promptSummary: prompt,
			sourceKind: prompt === "Correct quiz" ? "quiz" : "practice", competencyIds: [], adjustments: [],
			independence: prompt === "Mirrors" ? "assisted" : undefined,
			original: { outcome: "solved", rung: "R0", missClass: null, verdict: "ok", gradingMethod: "deterministic" },
		});
	}
	const { review } = await read(id);
	assert.deepEqual(review.covered, ["Light"]);
	assert.deepEqual(review.independent, ["Lenses"]);
	assert.deepEqual(review.open.sort(), ["Mirrors", "Optics"]);
	await request(id, { remember: true });
	await request(id, { confidence: 50 });
	const resumed = await read(id);
	assert.equal(resumed.saved, review.next);
	assert.equal(resumed.confidence, 50);
	assert.deepEqual(resumed.review.independent, ["Lenses"]);
	assert.equal((await request(id, { confidence: 101 })).status, 400);
});

it("operates the lesson controls against the real route, with optional review and explicit defaults", async () => {
	const React = await import("react");
	const { parseHTML } = await import("linkedom");
	const { window } = parseHTML("<html><body><main></main></body></html>");
	Object.assign(globalThis, { React, window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
		IS_REACT_ACT_ENVIRONMENT: true });
	const { createRoot } = await import("react-dom/client");
	const { LessonControls } = await import("../components/lesson-controls.tsx");
	savePersonalProfile({ preferences: {} });
	const { setDailyGoalMinutes, getDailyGoalSnapshot } = await import("../src/server/daily-goal.ts");
	setDailyGoalMinutes(45);
	const available = getDailyGoalSnapshot().remainingMinutes;
	const id = create("History");
	await request(id, { minutes: 1 });
	const root = createRoot(document.querySelector("main")!);
	let draft = "";
	const button = (label: string) => {
		const el = [...document.querySelectorAll("button")].find(b => b.textContent === label);
		assert.ok(el, label);
		return el;
	};
	globalThis.fetch = async (url, init) => {
		if (url === "/api/learner/profile") return Response.json({ profile: getPersonalProfile() });
		assert.equal(url, "/api/chats/" + id + "/lesson");
		return request(id, init?.body ? JSON.parse(String(init.body)) : undefined);
	};
	try {
		await React.act(async () => root.render(<LessonControls chatId={id} disabled={false}
			cardEditor={<a href="#card-editor">Create flashcard</a>} onPrompt={text => { draft = text; }} />));
		const select = document.querySelector("select")!;
		Object.defineProperty(select, "value", { value: "intensive", configurable: true });
		await React.act(async () => { select.dispatchEvent(new window.Event("change", { bubbles: true })); });
		assert.equal((await read(id)).style, "intensive");
		assert.equal(getPersonalProfile().preferences.lessonStyles, undefined);
		await React.act(async () => button("Set as default for History").click());
		assert.equal((await read(create("History"))).style, "intensive");
		assert.match(document.body.textContent!, /1 min left/);
		assert.match(document.body.textContent!, /Next step.*1 min left in this lesson/s);
		await React.act(async () => button("Hide time").click());
		assert.doesNotMatch(document.body.textContent!, /min left/);
		await React.act(async () => button("Show time").click());
		await React.act(async () => button("+5 min").click());
		assert.match(document.body.textContent!, /6 min left/);
		await React.act(async () => button("Remove limit").click());
		assert.equal((await read(id)).until, undefined);
		assert.equal(draft, "");
		assert.ok(document.querySelector("dl")?.textContent?.includes(available + " min left today"));
		await React.act(async () => button("Ask for a time estimate").click());
		assert.match(draft, /minutes.*why/);
		await React.act(async () => button("Quick check").click());
		assert.match(draft, /check/i);
		assert.equal(document.querySelector("details a")?.textContent, "Create flashcard");
		assert.match(document.body.textContent!, /Covered.*Solved independently.*Still open/s);
	} finally {
		await React.act(async () => root.unmount());
	}
});

it("exposes both defaults in Preferences and rejects malformed profile values", async () => {
	const React = await import("react");
	const { renderToStaticMarkup } = await import("react-dom/server");
	const { PreferencesStep } = await import("../components/profile/personal-profile-editor.tsx");
	const { preferences } = savePersonalProfile({ preferences: { lessonStyles: {
		general: "dialogue", subjects: [{ subject: "Physics", style: "intensive" }],
	} } });
	const html = renderToStaticMarkup(<PreferencesStep value={preferences} dailyGoalInput=""
		onDailyGoalInputChange={() => {}} onChange={() => {}} />);
	assert.match(html, /General lesson style.*dialogue" selected/s);
	assert.match(html, /Physics.*intensive" selected/s);
	assert.throws(() => savePersonalProfile({ preferences: { lessonStyles: { general: "unknown", subjects: [] } } }));
});
