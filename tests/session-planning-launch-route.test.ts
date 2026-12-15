import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// Server modules are imported after LH_DATA_DIR points at a fresh profile, so this lives in its own file.
test("a topic-list launch ({ nodeId, mode }) gets the calendar planner's session plan server-side", async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-launch-plan-"));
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
	t.after(() => {
		closeAllAppDbs();
		releaseAllProfileLocks();
		process.env = env;
		globalThis.fetch = fetch;
		fs.rmSync(dir, { recursive: true, force: true });
	});
	const { createGoal, updateGoal, stores, uploadToLibrary, readStudyCalendar, planGoalSessionLaunchSafely, launchGoalSession } =
		await import("../src/server/index.ts");
	const sessions = await import("../app/api/goals/[id]/sessions/route.ts");
	const { reconcileLibraryCatalog } = await import("../src/server/library.ts");
	await uploadToLibrary({ folderPath: "Course", dataDir: dir, files: [
		{ relativePath: "Lección 7 - Algoritmos de consenso.md", bytes: Buffer.from("Algoritmos de consenso: Paxos y Raft.") },
		{ relativePath: "Problemas consenso.md", bytes: Buffer.from("Ejercicio 1. Algoritmos de consenso con fallos.") },
	] });
	await uploadToLibrary({ folderPath: "Private", dataDir: dir, files: [{ relativePath: "Diary.md", bytes: Buffer.from("consenso private") }] });
	const entries = reconcileLibraryCatalog(dir).entries;
	const folder = entries.find(e => e.relPath === "Course")!;
	const lesson = entries.find(e => e.name === "Lección 7 - Algoritmos de consenso.md")!;
	const diary = entries.find(e => e.name === "Diary.md")!;
	const examDate = new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 10);
	const goal = createGoal({ kind: "exam", title: "Final", subject: "Concurrencia", topics: ["Algoritmos de consenso", "Semáforos"], examDate });
	const nodeId = goal.nodes[0]!.id;
	updateGoal(goal.id, { libraryRefs: [{ kind: "folder", id: folder.id, labelSnapshot: "Course" }] });

	const launch = async (body: unknown) => {
		const res = await sessions.POST(new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) }),
			{ params: Promise.resolve({ id: goal.id }) });
		assert.ok(res.status === 200 || res.status === 201, await res.clone().text());
		return await res.json() as { chatId: string; resumed?: true; planId?: string; autoPlanned?: true };
	};
	const plan = (chatId: string) => stores.chatStore.getChat(chatId)!.learningContext!.plannedSession;

	// Exactly what the Study Plan topic list sends (exam-workspace launchSession).
	const first = await launch({ nodeId, mode: "teach" });
	assert.equal(first.autoPlanned, true);
	const stored = plan(first.chatId)!;
	assert.ok(stored, "plannedSession is set for a topic-list launch");
	assert.match(stored.objective, /^Aprender Algoritmos de consenso con Lección 7 - Algoritmos de consenso/);
	assert.match(stored.passCriterion, /al menos 2 de 3 preguntas de comprobación/);
	assert.equal(stored.sources[0]?.sourceId, lesson.id);
	assert.equal(stored.sources[0]?.path, "library://Course/Lección 7 - Algoritmos de consenso.md", "path resolved by the server");
	assert.ok(!stored.sources.some(s => s.sourceId === diary.id), "never a file outside the goal's material");
	assert.deepEqual(stored.readStatus?.map(r => r.state), stored.sources.map(() => "pending"));
	assert.deepEqual(stores.chatStore.getChat(first.chatId)!.settings?.libraryAccess, { mode: "selected", allowedIds: [folder.id] }, "no grant was added");
	assert.equal(stored.id, first.planId);
	// It is the calendar's own teach task for this topic: the launch is linked, so its evidence completes the task.
	assert.ok(stored.calendarTaskId, "linked to the calendar task");
	const link = readStudyCalendar().settings.links?.[stored.calendarTaskId!];
	assert.equal(link?.id, first.chatId);
	assert.equal(link?.planId, stored.id);
	assert.equal(link?.mode, "teach");
	assert.equal(link?.nodeId, nodeId);

	// Resuming keeps the stored plan and its read status.
	const resumed = await launch({ nodeId, mode: "teach" });
	assert.equal(resumed.chatId, first.chatId);
	assert.equal(resumed.autoPlanned, undefined);
	assert.equal(plan(first.chatId)!.id, stored.id, "a stored plan is never replaced by the server's");

	// A session opened before this change (no plan) gets one when the learner continues it from the topic list.
	const other = goal.nodes[1]!.id;
	const legacy = launchGoalSession(goal.id, { nodeId: other, mode: "teach" });
	assert.equal(plan(legacy.chatId), undefined);
	const continued = await launch({ nodeId: other, mode: "teach" });
	assert.equal(continued.chatId, legacy.chatId);
	assert.ok(continued.resumed);
	assert.ok(plan(legacy.chatId)?.objective, "the plan-less session now has a plan");

	// Practice and contrast drills from the topic list.
	const practice = await launch({ nodeId, mode: "practice" });
	assert.ok(plan(practice.chatId)?.objective.startsWith("Aplicar") || plan(practice.chatId)?.objective.startsWith("Resolver"));
	const drill = await launch({ nodeId, mode: "contrast_drill" });
	assert.equal(plan(drill.chatId), undefined, "contrast drills are not a planner mode");

	// A plan the client sends still wins over the server's.
	const client = await launch({ nodeId, mode: "teach", fresh: true, plannedSession: {
		objective: "Client objective", passCriterion: "Client criterion", priorReview: [], sources: [{ sourceId: lesson.id, role: "read" }] } });
	assert.equal(plan(client.chatId)!.objective, "Client objective");

	// Planning never blocks the launch: a failure or a timeout starts the session without a plan.
	assert.equal(await planGoalSessionLaunchSafely("missing-goal", nodeId, "teach"), undefined);
	const unknownNode = await launch({ nodeId: "no-such-node", mode: "teach" });
	assert.equal(plan(unknownNode.chatId), undefined);
});
