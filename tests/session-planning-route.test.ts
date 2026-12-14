import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createProvider, createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type StreamFunction } from "@earendil-works/pi-ai";

// Server modules are imported after LH_DATA_DIR points at a fresh profile, so this lives in its own file.
test("planned sessions travel through the real route, drop what is not permitted, and are re-briefed on resume", async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plan-"));
	const env = process.env;
	const fetch = globalThis.fetch;
	process.env = { PATH: env.PATH, HOME: dir, NODE_ENV: "test", NODE_TEST_CONTEXT: env.NODE_TEST_CONTEXT,
		LH_DATA_DIR: dir, LH_AUTH_FILE: path.join(dir, "auth.json") };
	fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}");
	globalThis.fetch = async () => { throw new Error("Unexpected network request"); };
	const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
	const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
	const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
	const boot = bootstrapProfileStorage(dir);
	assert.ok(boot.ok);
	boot.lease.release();
	const { piModels } = await import("../src/agent/models.ts");
	const provider = "session-plan-fixture";
	t.after(() => {
		piModels().deleteProvider(provider);
		closeAllAppDbs();
		releaseAllProfileLocks();
		process.env = env;
		globalThis.fetch = fetch;
		fs.rmSync(dir, { recursive: true, force: true });
	});
	const { createGoal, updateGoal, stores, uploadToLibrary } = await import("../src/server/index.ts");
	const sessions = await import("../app/api/goals/[id]/sessions/route.ts");
	const chatRoute = await import("../app/api/chats/[id]/route.ts");
	const { handleChatInput } = await import("../src/server/chat-handler.ts");
	const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
	const { runningTurn } = await import("../src/server/turn-runs.ts");
	const { writeSettings } = await import("../src/store/settings.ts");
	const { reconcileLibraryCatalog } = await import("../src/server/library.ts");
	const faux = createFauxCore({});
	const model = { ...faux.getModel(), provider, id: "local" };
	const prompts: string[] = [];
	const toolOutputs: string[] = [];
	const stream: StreamFunction = (m, context, opts) => {
		prompts.push(JSON.stringify(context.messages.filter(x => x.role === "system")));
		toolOutputs.push(JSON.stringify(context.messages.filter(x => x.role === "toolResult")));
		return faux.streamSimple(m, context, opts);
	};
	piModels().setProvider(createProvider({ id: provider, models: [model],
		auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } }, api: { stream, streamSimple: stream } }));
	writeSettings({ version: 1, graph: { enabled: false }, models: { strong: { model: { provider, id: model.id } } } });
	await uploadToLibrary({ folderPath: "Course", dataDir: dir, files: [
		{ relativePath: "Lección 07 - Monitores.md", bytes: Buffer.from("Monitores y variables de condición. lesson_read_marker") },
		{ relativePath: "Examen enero 2023.md", bytes: Buffer.from("Ejercicio 3 (4 puntos)\nDiseña un monitor para el puente. exam_read_marker") },
	] });
	await uploadToLibrary({ folderPath: "Private", dataDir: dir, files: [{ relativePath: "Diary.md", bytes: Buffer.from("private_marker") }] });
	const entries = reconcileLibraryCatalog(dir).entries;
	const folder = entries.find(e => e.relPath === "Course")!;
	const lesson = entries.find(e => e.name === "Lección 07 - Monitores.md")!;
	const exam = entries.find(e => e.name === "Examen enero 2023.md")!;
	const diary = entries.find(e => e.name === "Diary.md")!;
	const goal = createGoal({ kind: "exam", title: "Final", subject: "Concurrency", topics: ["Monitores"] });
	const nodeId = goal.nodes[0]!.id;
	updateGoal(goal.id, { libraryRefs: [{ kind: "folder", id: folder.id, labelSnapshot: "Course" }] });

	const launch = async (body: unknown) => {
		const res = await sessions.POST(new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) }),
			{ params: Promise.resolve({ id: goal.id }) });
		assert.ok(res.status === 200 || res.status === 201, await res.clone().text());
		return await res.json() as { chatId: string; openingPrompt: string; resumed?: true; droppedSources?: { sourceId: string; reason: string }[] };
	};
	const plannedBody = (ids: string[]) => ({
		objective: "Learn Monitores from Lección 07 - Monitores", passCriterion: "Answer at least 2 of 3 check questions correctly",
		priorReview: ["Prerequisite: Semáforos (With Hints)"],
		sources: ids.map(id => ({ sourceId: id, role: id === exam.id ? "exercise" : "read", ...(id === exam.id ? { exercises: ["Ejercicio 3"] } : {}),
			path: "library://Private/Diary.md" })),
	});
	const first = await launch({ nodeId, mode: "teach", plannedSession: plannedBody([lesson.id, exam.id, diary.id, "not-a-file"]) });
	assert.deepEqual(first.droppedSources, [
		{ sourceId: diary.id, reason: "not_in_goal_material" }, { sourceId: "not-a-file", reason: "not_in_goal_material" }]);
	const stored = () => stores.chatStore.getChat(first.chatId)!.learningContext!.plannedSession!;
	assert.deepEqual(stored().sources.map(s => [s.sourceId, s.path]),
		[[lesson.id, "library://Course/Lección 07 - Monitores.md"], [exam.id, "library://Course/Examen enero 2023.md"]],
		"paths come from the server, never from the client");
	assert.equal(stored().objective, "Learn Monitores from Lección 07 - Monitores");
	assert.deepEqual(stores.chatStore.getChat(first.chatId)!.settings?.libraryAccess, { mode: "selected", allowedIds: [folder.id] }, "no grant was added");

	async function turn(text: string) {
		const response = await handleChatInput(first.chatId, { type: "text", text }, opts => createTeacherAgent(undefined, opts));
		assert.equal(response.status, 200, await response.clone().text());
		const running = runningTurn(first.chatId);
		if (running) await new Response(running.subscribe()).text();
	}
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("read_material_pages", { source: lesson.id }, { id: "read-lesson" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Let us start with monitors.")]),
	]);
	await turn(first.openingPrompt);
	const opened = prompts[0]!;
	assert.match(opened, /Session plan, chosen by the learner/);
	assert.match(opened, /Learn Monitores from Lección 07 - Monitores/);
	assert.match(opened, /Answer at least 2 of 3 check questions correctly/);
	assert.match(opened, /Examen enero 2023\.md.*Ejercicio 3/);
	assert.doesNotMatch(opened, /Diary|private_marker/);
	assert.ok(toolOutputs.some(o => o.includes("lesson_read_marker")));
	assert.deepEqual(stored().readStatus!.map(s => [s.sourceId, s.state]), [[lesson.id, "read"], [exam.id, "pending"]]);
	const view = await chatRoute.GET(new Request(`http://localhost/api/chats/${first.chatId}?view=plan`), { params: Promise.resolve({ id: first.chatId }) });
	assert.equal((await view.json()).plannedSession.readStatus[0].state, "read", "read status is exposed to the session view");

	// The learner narrows this session to the lesson only; the stored exam source is now refused.
	const patch = await chatRoute.PATCH(new Request("http://localhost/", { method: "PATCH",
		body: JSON.stringify({ libraryAccess: { mode: "selected", allowedIds: [lesson.id] } }) }), { params: Promise.resolve({ id: first.chatId }) });
	assert.equal(patch.status, 200);
	const resumed = await launch({ nodeId, mode: "teach" });
	assert.equal(resumed.chatId, first.chatId);
	assert.ok(resumed.resumed);
	assert.equal(stored().id, stores.chatStore.getChat(first.chatId)!.learningContext!.plannedSession!.id, "resuming without a plan keeps the stored one");
	faux.setResponses([fauxAssistantMessage([fauxText("Resumed.")])]);
	const before = prompts.length;
	await turn("Continue");
	const resumedPrompt = prompts.slice(before).join("\n");
	assert.match(resumedPrompt, /Learn Monitores from Lección 07 - Monitores/, "the brief is rebuilt from the stored plan");
	assert.match(resumedPrompt, /already read in this session/);
	assert.match(resumedPrompt, /could NOT be read[^]*Examen enero 2023\.md[^]*no longer permitted/);
	assert.match(resumedPrompt, /Tell the learner at the start of your reply which planned source could not be read/);
	assert.ok(!toolOutputs.slice(before).some(o => o.includes("exam_read_marker")));
	assert.equal(stored().readStatus![1]!.state, "unavailable");

	// A new plan on a restricted session is validated against that session's grants, never the goal's.
	const replanned = await launch({ nodeId, mode: "teach", plannedSession: plannedBody([lesson.id, exam.id]) });
	assert.ok(replanned.resumed);
	assert.deepEqual(replanned.droppedSources, [{ sourceId: exam.id, reason: "not_permitted" }]);
	assert.deepEqual(stored().sources.map(s => s.sourceId), [lesson.id]);
	assert.deepEqual(stores.chatStore.getChat(first.chatId)!.settings?.libraryAccess?.allowedIds, [lesson.id]);
	faux.setResponses([fauxAssistantMessage([fauxText("Again.")])]);
	const replannedAt = prompts.length;
	await turn("Next");
	assert.match(prompts.slice(replannedAt).join("\n"), /1 planned source was not permitted for this session and left out at launch/);

	// A blind retest gets its own brief: the exercise only, no review list, no answers up front.
	const retest = await launch({ nodeId, mode: "blind_retest", plannedSession: { ...plannedBody([exam.id]),
		objective: "Recall Monitores from memory", passCriterion: "Solve Ejercicio 3 of Examen enero 2023 without hints." } });
	assert.equal(retest.droppedSources, undefined);
	faux.setResponses([fauxAssistantMessage([fauxText("Here is your problem.")])]);
	const retestAt = prompts.length;
	const response = await handleChatInput(retest.chatId, { type: "text", text: retest.openingPrompt }, opts => createTeacherAgent(undefined, opts));
	assert.equal(response.status, 200);
	const running = runningTurn(retest.chatId);
	if (running) await new Response(running.subscribe()).text();
	const retestPrompt = prompts.slice(retestAt).join("\n");
	assert.match(retestPrompt, /Solve Ejercicio 3 of Examen enero 2023 without hints/);
	assert.match(retestPrompt, /Blind check:/);
	assert.doesNotMatch(retestPrompt, /Prerequisite: Semáforos/);
});
