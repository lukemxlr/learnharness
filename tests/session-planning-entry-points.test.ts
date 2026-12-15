import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createProvider, createFauxCore, fauxAssistantMessage, fauxText, type StreamFunction } from "@earendil-works/pi-ai";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

/**
 * End to end with a fictitious Spanish course: a brand-new goal on a course folder (lecture notes, problem
 * sheets with glued session numbers, an exam collection), then every way a topic session is opened.
 * Each one must come with a planned session that names the theory and the right pages. Nothing here is
 * specific to one subject: the same generic rules must plan any course.
 */
test("every entry point opens a topic session with a planned session (fictitious course)", async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-entry-plan-"));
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
	const provider = "entry-plan-fixture";
	t.after(() => {
		piModels().deleteProvider(provider);
		closeAllAppDbs();
		releaseAllProfileLocks();
		process.env = env;
		globalThis.fetch = fetch;
		fs.rmSync(dir, { recursive: true, force: true });
	});
	const { createGoal, updateGoal, stores, uploadToLibrary, readStudyCalendar, plannedSessionInputFor } = await import("../src/server/index.ts");
	const { scheduleCalendar } = await import("../src/core/goals/study-priorities.ts");
	const sessions = await import("../app/api/goals/[id]/sessions/route.ts");
	const studyCourse = await import("../app/api/goals/[id]/study-course/route.ts");
	const chats = await import("../app/api/chats/route.ts");
	const { handleChatInput } = await import("../src/server/chat-handler.ts");
	const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
	const { runningTurn } = await import("../src/server/turn-runs.ts");
	const { writeSettings } = await import("../src/store/settings.ts");
	const { reconcileLibraryCatalog } = await import("../src/server/library.ts");
	const faux = createFauxCore({});
	const model = { ...faux.getModel(), provider, id: "local" };
	const prompts: string[] = [];
	const stream: StreamFunction = (m, context, opts) => {
		prompts.push(JSON.stringify(context.messages.filter(x => x.role === "system")));
		return faux.streamSimple(m, context, opts);
	};
	piModels().setProvider(createProvider({ id: provider, models: [model],
		auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } }, api: { stream, streamSimple: stream } }));
	writeSettings({ version: 1, graph: { enabled: false }, models: { strong: { model: { provider, id: model.id } } } });

	// A fictitious course: no file is named after a topic id, and the problem sheet glues its session numbers.
	const page = (text: string) => ({ runs: [{ x: 40, y: 700, text }] });
	await uploadToLibrary({ folderPath: "Bases ficticias", dataDir: dir, files: [
		{ relativePath: "Teoría/Tema 1 - Modelo relacional.pdf", bytes: tinyPdf([page("Presentacion del curso"),
			page("Modelo relacional: claves primarias y claves ajenas")]) },
		{ relativePath: "Teoría/Tema 2 - Normalización.pdf", bytes: tinyPdf([page("Portada"), page("Indice"),
			page("Normalizacion: formas normales y dependencias funcionales")]) },
		{ relativePath: "03-Sesiones5-6.pdf", bytes: tinyPdf([page("Enunciados de clase"),
			page("Ejercicio 1. Descomposicion de esquemas sin perdida")]) },
		{ relativePath: "Evaluación/Colección de exámenes 2025.pdf", bytes: tinyPdf([page("Convocatoria de enero"),
			page("Ejercicio 2 (3 puntos) Normalizacion: formas normales de un esquema")]) },
	] });
	const entries = reconcileLibraryCatalog(dir).entries;
	const folder = entries.find(e => e.relPath === "Bases ficticias")!;
	const id = (name: string) => entries.find(e => e.name === name)!.id;
	const tema1 = id("Tema 1 - Modelo relacional.pdf"), tema2 = id("Tema 2 - Normalización.pdf");
	const sheet = id("03-Sesiones5-6.pdf"), exams = id("Colección de exámenes 2025.pdf");

	const examDate = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
	const created = createGoal({ kind: "exam", title: "Parcial", subject: "Bases ficticias", examDate,
		topics: ["Modelo relacional: claves", "Normalización y formas normales", "Ejercicios de las sesiones 5-6 (descomposición)", "Simulacro cronometrado 1"] });
	const [n1, n2, n3, n4] = created.nodes;
	updateGoal(created.id, {
		libraryRefs: [{ kind: "folder", id: folder.id, labelSnapshot: "Bases ficticias" }],
		nodes: created.nodes.map(n => n.id === n2!.id ? { ...n, prerequisites: [n1!.id] } : n.id === n3!.id ? { ...n, prerequisites: [n2!.id] } : n),
	});
	const goalId = created.id;
	const plan = (chatId: string) => stores.chatStore.getChat(chatId)!.learningContext!.plannedSession;
	const launch = async (body: unknown) => {
		const res = await sessions.POST(new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id: goalId }) });
		assert.ok(res.status === 200 || res.status === 201, await res.clone().text());
		return await res.json() as { chatId: string; openingPrompt: string };
	};
	const sources = (chatId: string) => plan(chatId)!.sources.map(s => [s.sourceId, s.role, s.pages ?? []]);

	// (a) Study Plan topic list: { nodeId, mode } (exam-workspace launchSession).
	const a = await launch({ nodeId: n1!.id, mode: "teach" });
	assert.match(plan(a.chatId)!.objective, /^Learn Modelo relacional: claves from Tema 1 - Modelo relacional, p\. 2/);
	assert.deepEqual(sources(a.chatId)[0], [tema1, "read", [2]], "the lecture, at the page about the topic");

	// (b) Map node → topic inspector: the same route, e.g. practice on a topic.
	const b = await launch({ nodeId: n2!.id, mode: "practice" });
	assert.deepEqual(sources(b.chatId), [[exams, "exercise", [2]], [tema2, "read", [3]]], "exercise plus its theory lesson");

	// An exercise-only topic: its sheet, and the theory of the lecture it builds on (prerequisite).
	const sheetTopic = await launch({ nodeId: n3!.id, mode: "practice" });
	assert.deepEqual(sources(sheetTopic.chatId), [[sheet, "exercise", [2]], [tema2, "read", [3]]]);

	// A mock exam is sat under exam conditions with a past-exam exercise.
	const mock = await launch({ nodeId: n4!.id, mode: "teach" });
	assert.match(plan(mock.chatId)!.objective, /^Sit Simulacro cronometrado 1 under exam conditions/);
	assert.equal(plan(mock.chatId)!.sources[0]?.sourceId, exams);

	// (c) Study calendar: the browser plans from the study course and sends the plan with its calendar task.
	const course = await (await studyCourse.GET(new Request("http://localhost/"), { params: Promise.resolve({ id: goalId }) })).json();
	const today = new Date().toLocaleDateString("sv-SE");
	const { days, pending } = scheduleCalendar({ topics: course.topics, start: today, settings: readStudyCalendar().settings, examPrep: true });
	const task = [...days.flatMap(d => d.tasks), ...pending].find(x => x.topic.node.id === n3!.id && x.mode === "teach")!;
	const c = await launch({ nodeId: n3!.id, mode: "teach", plannedSession: plannedSessionInputFor(task),
		calendarTask: { id: task.id, date: today, minutes: task.minutes, subject: task.topic.subject, title: task.topic.node.title, status: task.topic.status } });
	assert.equal(plan(c.chatId)!.calendarTaskId, task.id);
	assert.equal(plan(c.chatId)!.sources[0]?.sourceId, sheet);

	// (d) Today / recommendation (dashboard): nodeId, mode, title, opening prompt and competencies.
	const d = await launch({ nodeId: n2!.id, mode: "blind_retest", title: "Check: Normalización", openingPrompt: "Empecemos.", competencyIds: n2!.competencyIds });
	assert.deepEqual(plan(d.chatId)!.sources.map(s => s.role), ["exercise"], "a blind check lists the exercise only");
	assert.deepEqual(plan(d.chatId)!.priorReview, []);

	// (e) A topic session with no plan (created outside the goal launch, or before plans existed) is planned on its next turn.
	const res = await chats.POST(new Request("http://localhost/api/chats", { method: "POST", body: JSON.stringify({
		title: "Normalización", learningContext: { goalId, roadmapNodeId: n2!.id, sessionIntent: "practice", competencyIds: n2!.competencyIds } }) }));
	const legacy = await res.json() as { id: string };
	stores.chatStore.saveSettings(legacy.id, { libraryAccess: { mode: "selected", allowedIds: [folder.id] } });
	assert.equal(plan(legacy.id), undefined);
	faux.setResponses([fauxAssistantMessage([fauxText("Vamos con la normalización.")])]);
	const response = await handleChatInput(legacy.id, { type: "text", text: "Continuemos" }, opts => createTeacherAgent(undefined, opts));
	assert.equal(response.status, 200, await response.clone().text());
	const running = runningTurn(legacy.id);
	if (running) await new Response(running.subscribe()).text();
	assert.deepEqual(sources(legacy.id), [[exams, "exercise", [2]], [tema2, "read", [3]]]);
	assert.equal(plan(legacy.id)!.calendarTaskId, undefined, "a late plan is never linked to a calendar task");
	assert.match(prompts.at(-1)!, /Tema 2 - Normalizaci/, "the tutor is briefed with the plan on that same turn");
	assert.deepEqual(stores.chatStore.getChat(legacy.id)!.settings?.libraryAccess, { mode: "selected", allowedIds: [folder.id] }, "no grant was added");
});
