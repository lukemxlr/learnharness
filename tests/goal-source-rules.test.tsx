import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-source-rules-"));
process.env.LH_DATA_DIR = dir;
globalThis.fetch = async () => { throw Error("Unexpected network request"); };
process.env.LH_AUTH_FILE = path.join(dir, "auth.json");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
bootstrapProfileStorage(dir);
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(dir, { recursive: true, force: true });
});

const { createGoal, uploadToLibrary, getGoalWithReadiness } = await import("../src/server/index.ts");
const { PUT } = await import("../app/api/goals/[id]/route.ts");
const quotes = ["Nur Verfahren Alpha", "Nur Verfahren Beta"] as const;
const upload = await uploadToLibrary({
	files: quotes.map((text, i) => ({ relativePath: i ? "Skript.md" : "Muster.md", bytes: Buffer.from(text) })),
	conflictPolicy: "preserve", dataDir: dir,
});
const libraryRefs = ["Muster.md", "Skript.md"].map(name => ({ id: upload.added.find(e => e.name === name)!.id, kind: "file" as const, labelSnapshot: name }));
const makeGoal = () => createGoal({ kind: "exam", title: "Test", subject: "Mathe", topics: ["Integration"], libraryRefs });
const rules = libraryRefs.map(({ id }, i) => ({
	id, role: "method", priority: i + 1, binding: true,
	evidence: [{ topic: "Integration", kind: "method", quote: quotes[i], chosen: !i }],
}));
function put(id: string, body: unknown) {
	return PUT(new Request("http://localhost/api/goals/" + id, { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
}

it("returns only literal passages from the selected goal files, with explicit gaps and no provider", async () => {
	const { POST } = await import("../app/api/goals/[id]/sources/route.ts");
	const goal = makeGoal();
	const query = (ids: string[], terms: string[]) => POST(new Request("http://localhost/api/goals/" + goal.id + "/sources", {
		method: "POST", body: JSON.stringify({ ids, terms }),
	}), { params: Promise.resolve({ id: goal.id }) });
	const [a, b] = libraryRefs.map(r => r.id) as [string, string];
	assert.equal((await query([], ["Alpha"])).status, 400);
	assert.equal((await query([a, "foreign"], ["Alpha"])).status, 403);
	const response = await query([a], ["Alpha", "Beta", "Hauptstadt von Frankreich"]);
	assert.equal(response.status, 200);
	const result = await response.json();
	assert.deepEqual(result.gaps, ["Beta", "Hauptstadt von Frankreich"]);
	assert.equal(result.hits.length, 1);
	assert.equal(result.hits[0].quote, quotes[0]);
	assert.equal(result.hits[0].sourceId, a);
	assert.ok(result.hits[0].versionHash);
	assert.doesNotMatch(JSON.stringify(result), /Paris|Nur Verfahren Beta|Skript.md/);
	const { updateGoal, searchSelectedPassages } = await import("../src/server/index.ts");
	// Enter the service synchronously, then revoke while it awaits the first document.
	const pending = searchSelectedPassages(goal.id, [a, b], ["Beta"]);
	updateGoal(goal.id, { libraryRefs: [libraryRefs[0]!] });
	assert.equal(await pending, null);
	assert.equal((await query([a, b], ["Beta"])).status, 403);
	assert.equal((await query([b], ["Beta"])).status, 403);
});

it("never cites generated notebook headings as original passages", async () => {
	const { POST } = await import("../app/api/goals/[id]/sources/route.ts");
	const { added } = await uploadToLibrary({dataDir: dir, conflictPolicy: "preserve", files: [{
		relativePath: "Notes.ipynb", bytes: Buffer.from(JSON.stringify({nbformat: 4, nbformat_minor: 5, metadata: {},
			cells: [{cell_type: "markdown", source: ["Alpha"]}, {cell_type: "code", source: ["print(42)"]}]})),
	}]});
	const id = added[0]!.id;
	const goal = createGoal({kind: "learning_goal", title: "Notes", subject: "Notebook", libraryRefs: [{id, kind: "file", labelSnapshot: "Notes.ipynb"}]});
	const res = await POST(new Request("http://localhost/api/goals/" + goal.id + "/sources", {
		method: "POST", body: JSON.stringify({ids: [id], terms: ["Alpha", "Cell 1 (markdown)", "Cell 2 (python)", "print(42)"]}),
	}), { params: Promise.resolve({id: goal.id}) });
	const result = await res.json();
	assert.deepEqual(result.gaps, ["Cell 1 (markdown)", "Cell 2 (python)"]);
	assert.deepEqual(result.hits.map((h: {quote: string}) => h.quote), ["Alpha", "print(42)"]);
});

it("requires a choice and real passages before saving a goal-specific method", async () => {
	const goal = makeGoal();
	const other = makeGoal();
	for (const sourceRules of [
		rules.map(r => ({ ...r, evidence: r.evidence.map(e => ({ ...e, chosen: false })) })),
		[{ ...rules[0], id: "foreign" }],
		[{ ...rules[0], evidence: [{ ...rules[0]!.evidence[0], quote: "invented" }] }],
		[{ ...rules[0], priority: 0 }],
	]) assert.equal((await put(goal.id, { sourceRules })).status, 400);
	assert.deepEqual(getGoalWithReadiness(goal.id)?.goal, goal);
	const saved = await put(goal.id, { sourceRules: rules });
	assert.equal(saved.status, 200);
	assert.equal(getGoalWithReadiness(goal.id)?.goal.sourceRules?.[0]?.evidence[0]?.quote, quotes[0]);
	assert.equal(getGoalWithReadiness(other.id)?.goal.sourceRules, undefined);
});

it("requires a fresh decision for changed or additional conflicting evidence", async () => {
	const goal = makeGoal();
	await put(goal.id, { sourceRules: rules });
	for (const add of [true, false]) {
		const next = getGoalWithReadiness(goal.id)!.goal.sourceRules!;
		const beta = next[1]!.evidence;
		if (add) beta.push({ ...beta[0]!, quote: "Beta" });
		else beta[0]!.quote = "Verfahren Beta";
		assert.equal((await put(goal.id, { sourceRules: next })).status, 400);
		next[0]!.evidence[0]!.confirmed = true;
		assert.equal((await put(goal.id, { sourceRules: next })).status, 200);
		assert.equal(getGoalWithReadiness(goal.id)!.goal.sourceRules![0]!.evidence[0]!.confirmed, undefined);
	}
});

it("passes the selected rule to coach and exam and drops revoked excerpts on the next request", async () => {
	const { runGoalArchitect, createMockExamSimulation, stores } = await import("../src/server/index.ts");
	const goal = makeGoal();
	await put(goal.id, { sourceRules: rules });
	let prompt = "";
	const engine: import("../src/agent/models.ts").PiEngine = {
		model: { id: "fake", name: "test", api: "openai-responses", provider: "mock", baseUrl: "http://mock.invalid",
			reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 },
		level: "off", streamFn: (_, request) => { prompt = JSON.stringify(request); throw Error("offline capture"); },
	};
	const requests = [
		() => runGoalArchitect(goal.id, { type: "generate_plan", engine }),
		() => runGoalArchitect(goal.id, { type: "coach_chat", message: "Plan", engine }),
		() => createMockExamSimulation({ goalId: goal.id, taskCount: 1 }, { engine }),
	];
	for (const send of requests) {
		prompt = "";
		await assert.rejects(send());
		assert.ok(prompt.includes("Selected: " + rules[0]!.id));
		assert.ok(prompt.includes("binding"));
	}
	stores.goalsStore.saveGoal({ ...stores.goalsStore.getGoal(goal.id)!,
		architectRounds: [{ round: 1, createdAt: new Date(0).toISOString(), questions: [{ id: "q", prompt: quotes[0] }] }],
		coachMessages: [
		{ id: "old", role: "assistant", content: quotes[0], at: new Date(0).toISOString() },
	] });
	await put(goal.id, { libraryRefs: libraryRefs.slice(1) });
	for (const send of requests) {
		prompt = "";
		await assert.rejects(send());
		assert.ok(prompt.includes(quotes[1]));
		assert.ok(!prompt.includes("Evidence: " + rules[1]!.id), "rejected method became active");
		assert.ok(!prompt.includes(quotes[0]), "revoked passage in request");
	}
	const remaining = getGoalWithReadiness(goal.id)!.goal.sourceRules!;
	assert.equal((await put(goal.id, { sourceRules: remaining })).status, 400);
	remaining[0]!.evidence[0]!.chosen = true;
	assert.equal((await put(goal.id, { sourceRules: remaining })).status, 200);
	await assert.rejects(requests[0]!());
	assert.ok(prompt.includes("Evidence: " + rules[1]!.id));
});

it("continues lessons and practice without replaying old tool excerpts or quoted answers", async () => {
	const { createFauxCore, createProvider, fauxAssistantMessage, fauxText } = await import("@earendil-works/pi-ai");
	const { piModels } = await import("../src/agent/models.ts");
	const { writeSettings } = await import("../src/store/settings.ts");
	const { handleChatInput } = await import("../src/server/chat-handler.ts");
	const { launchGoalSession, stores } = await import("../src/server/index.ts");
	const { newUserMessage } = await import("../src/core/native-messages.ts");
	const faux = createFauxCore({});
	const id = "rules-fixture";
	const model = { ...faux.getModel(), provider: id, id: "rules-test" };
	let payload = "";
	const stream: import("@earendil-works/pi-ai").StreamFunction = (m, context, opts) => {
		payload += JSON.stringify(context);
		return faux.streamSimple(m, context, opts);
	};
	piModels().setProvider(createProvider({ id, models: [model], auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } }, api: { stream, streamSimple: stream } }));
	writeSettings({ version: 1, graph: { enabled: false }, models: { strong: { model: { provider: id, id: model.id } } } });
	for (const mode of ["teach", "practice"] as const) {
		const goal = makeGoal();
		await put(goal.id, { sourceRules: rules });
		const { chatId } = launchGoalSession(goal.id, { mode, nodeId: goal.nodes[0]!.id });
		stores.chatStore.renameChat(chatId, "Integration");
		if (mode === "practice") stores.chatStore.saveSettings(chatId, {
			...stores.chatStore.getChat(chatId)!.settings, libraryAccess: { mode: "all", allowedIds: [] },
		});
		const send = async (reply: string = "OK") => {
			payload = "";
			faux.setResponses([fauxAssistantMessage([fauxText(reply)])]);
			const res = await handleChatInput(chatId, { type: "text", text: reply === "OK" ? "Weiter bitte" : "Weiter" });
			const response = await res.text();
			assert.equal(res.status, 200, response);
			const { runningTurn } = await import("../src/server/turn-runs.ts");
			const turn = runningTurn(chatId);
			const result = turn ? await new Response(turn.subscribe()).text() : "";
			assert.ok(payload.includes("Weiter"), mode + response.slice(-750) + result.slice(-600));
		};
		await send(quotes[0]);
		assert.ok(payload.includes("Selected: " + rules[0]!.id));
		stores.chatStore.saveMessages(chatId, [...stores.chatStore.getChat(chatId)!.messages, newUserMessage("Frage"),
			{ id: "old", role: "toolResult", toolCallId: "read", toolName: "read_material_pages", content: [{ type: "text", text: "OLD_EXCERPT" }], details: {}, timestamp: Date.now(), isError: false }]);
		await put(goal.id, { libraryRefs: libraryRefs.slice(1) });
		await send();
		assert.ok(!payload.includes(quotes[0]), mode + payload.match(/.{0,150}Nur Verfahren Alpha.{0,100}/g)?.join(" "));
		assert.ok(!payload.includes("OLD_EXCERPT"));
		assert.ok(!payload.includes("Muster.md"), mode + " still offers revoked file");
		assert.ok(JSON.stringify(stores.chatStore.getChat(chatId)?.messages).includes("OLD_EXCERPT"));
	}
	piModels().deleteProvider(id);
});

it("shows both original passages, discards locally and changes the decision only on apply", async () => {
	const React = await import("react");
	const { parseHTML } = await import("linkedom");
	const { window, document } = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(document, { oninput: null });
	Object.assign(globalThis, { React, window, document, IS_REACT_ACT_ENVIRONMENT: true });
	const { createRoot } = await import("react-dom/client");
	const { GoalSourceRules } = await import("../components/exams/goal-source-rules.tsx");
	const { GET } = await import("../app/api/goals/[id]/sources/route.ts");
	const goal = makeGoal();
	await put(goal.id, { sourceRules: rules });
	const original = getGoalWithReadiness(goal.id)!.goal;
	const root = createRoot(document.getElementById("root")!);
	let writes = 0;
	globalThis.fetch = async (url, init) => {
		const req = new Request("http://localhost" + url, init);
		const ctx = { params: Promise.resolve({ id: goal.id }) };
		if (init?.method === "PUT") { writes++; return PUT(req, ctx); }
		return GET(req, ctx);
	};
	const click = async (label: string) => React.act(async () => {
		const button = [...document.querySelectorAll("button")].find(b => b.textContent === label);
		assert.ok(button, label);
		button.click();
	});
	await React.act(async () => root.render(<GoalSourceRules goal={original} onUpdated={() => {}} />));
	await click("Quellen gewichten");
	for (const quote of quotes) assert.ok(document.body.textContent?.includes(quote));
	assert.equal(new Set([...document.querySelectorAll("a")].map(a => a.href.split("?")[0])).size, 2);
	await click("Skript.md wählen");
	await click("Verwerfen");
	assert.equal(writes, 0);
	assert.deepEqual(getGoalWithReadiness(goal.id)?.goal, original);
	await click("Quellen gewichten");
	const field = document.querySelectorAll("textarea")[1]!;
	await React.act(async () => {
		Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Beta");
		field.dispatchEvent(new window.Event("input", { bubbles: true }));
	});
	assert.equal([...document.querySelectorAll("button")].find(b => b.textContent === "Übernehmen")!.disabled, true);
	await click("Skript.md wählen");
	await click("Übernehmen");
	assert.equal(writes, 1);
	assert.equal(getGoalWithReadiness(goal.id)?.goal.sourceRules?.[1]?.evidence[0]?.chosen, true);
	await click("Quellen gewichten");
	await click("Beleg hinzufügen");
	const topic = document.querySelectorAll("input[aria-label=Thema]")[1]!;
	const kind = document.querySelectorAll("select[aria-label=Einstufung]")[1]!;
	await React.act(async () => {
		topic.setAttribute("type", "text");
		Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(topic, "Integration");
		topic.dispatchEvent(new window.Event("input", { bubbles: true }));
	});
	await React.act(async () => {
		Object.defineProperty(kind, "value", { value: "method", configurable: true });
		kind.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
	assert.equal([...document.querySelectorAll("button")].find(b => b.textContent === "Übernehmen")!.disabled, true);
	await click("Verwerfen");
	await React.act(async () => root.unmount());
});

it("stops exam dispatch when access changes during material assembly", async () => {
	const { createMockExamSimulation, updateGoal } = await import("../src/server/index.ts");
	const goal = makeGoal();
	let dispatched = false;
	const pending = createMockExamSimulation({ goalId: goal.id }, { engine: {
		model: { id: "fake", name: "test", api: "openai-responses", provider: "mock", baseUrl: "http://mock.invalid",
			reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 },
		level: "off", streamFn: () => { dispatched = true; throw Error("offline capture"); },
	} });
	updateGoal(goal.id, { libraryRefs: [] });
	await assert.rejects(pending);
	assert.equal(dispatched, false);
});
