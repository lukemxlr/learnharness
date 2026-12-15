import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createProvider, createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type StreamFunction } from "@earendil-works/pi-ai";

test("calendar analysis → teaching turn → material read → resume after revocation, without a network provider", async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-calendar-"));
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
	const provider = "study-course-fixture";
	t.after(() => {
		piModels().deleteProvider(provider);
		closeAllAppDbs();
		releaseAllProfileLocks();
		process.env = env;
		globalThis.fetch = fetch;
		fs.rmSync(dir, { recursive: true, force: true });
	});
	const { createGoal, updateGoal, launchGoalSession, stores, uploadToLibrary } = await import("../src/server/index.ts");
	const { GET } = await import("../app/api/goals/[id]/study-course/route.ts");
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
	const pathName = "zz-lecture.md";
	const files = [...Array.from({ length: 44 }, (_, i) => ({ relativePath: i + ".md", bytes: Buffer.from("TCP " + i) })),
		{ relativePath: pathName, bytes: Buffer.from("Monitores y variables de condición. synthetic_read_marker") },
		{ relativePath: "Examen enero 2023.md", bytes: Buffer.from("Ejercicio 1 (2,5 puntos)\nDiseña un monitor para el puente.\nEjercicio 2 (1 punto)\nTCP handshake.") }];
	await uploadToLibrary({ files, folderPath: "Course", dataDir: dir });
	const entries = reconcileLibraryCatalog(dir).entries;
	const folder = entries.find(e => e.relPath === "Course")!;
	const target = entries.find(e => e.name === pathName)!;
	const goal = createGoal({ kind: "exam", title: "Test", subject: "Concurrency", topics: ["Monitores"] });
	const nodeId = goal.nodes[0]!.id;
	updateGoal(goal.id, { libraryRefs: [{ kind: "folder", id: folder.id, labelSnapshot: "Course" }] });
	const res = await GET(new Request("http://localhost/"), { params: Promise.resolve({ id: goal.id }) });
	assert.equal(res.status, 200);
	const course = await res.json();
	assert.equal(course.topics[0].sources[0].id, target.id);
	assert.ok(!JSON.stringify(course).includes("synthetic_read_marker"));
	// Past-exam analysis travels with the course: one sitting, the monitor exercise holds 2.5 of 3.5 points.
	assert.deepEqual(course.examAnalysis, { sittings: [{ label: "January 2023", year: 2023 }], exercises: 2, unmatched: 1, weightBasis: "points" });
	assert.equal(course.topics[0].examStats.sittings, 1);
	assert.equal(course.topics[0].examStats.weight, 2.5 / 3.5);
	assert.equal(course.topics[0].examStats.dominantType, "design");
	assert.ok(!JSON.stringify(course).includes("Diseña un monitor para el puente"), "exercise text is not sent to the client");
	const session = launchGoalSession(goal.id, { nodeId, mode: "teach" });
	async function turn(text: string) {
		const response = await handleChatInput(session.chatId, { type: "text", text }, opts => createTeacherAgent(undefined, opts));
		assert.equal(response.status, 200, await response.clone().text());
		const running = runningTurn(session.chatId);
		if (running) await new Response(running.subscribe()).text();
	}
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("read_material_pages", { source: target.id }, { id: "read-course" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Study the monitor example.")]),
	]);
	await turn(session.openingPrompt);
	// A session launched without a plan is planned on its first turn by the calendar's planner.
	assert.ok(stores.chatStore.getChat(session.chatId)!.learningContext!.plannedSession, "planned on the first turn");
	assert.match(prompts[0]!, /Session plan/);
	assert.match(prompts[0]!, /zz-lecture.md/);
	assert.ok(toolOutputs.some(text => text.includes("synthetic_read_marker")));
	const prior = stores.chatStore.getChat(session.chatId)!;
	stores.chatStore.saveSettings(session.chatId, { ...prior.settings, libraryAccess: { mode: "off", allowedIds: [] } });
	const resumed = launchGoalSession(goal.id, { nodeId, mode: "teach" });
	assert.equal(resumed.chatId, session.chatId);
	assert.ok(resumed.resumed);
	faux.setResponses([fauxAssistantMessage([fauxText("Resumed.")])]);
	const before = prompts.length;
	await turn("Continue");
	assert.ok(prompts.length > before);
	// Access revoked: nothing is offered to read, and the planned lecture is reported as no longer readable.
	assert.doesNotMatch(prompts.at(-1)!, /Current topic reading order/);
	assert.match(prompts.at(-1)!, /could NOT be read[^]*zz-lecture\.md/);
});
