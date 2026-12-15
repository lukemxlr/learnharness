import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

/**
 * A planned session never depends on the study calendar: no exam date, calendar settings never saved,
 * the subject left out of the calendar, and a plan deleted and recreated on the same folder.
 * Fictitious course; generic rules only.
 */
test("planned sessions without an exam date, without calendar settings, and after recreating the plan", async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plan-scenarios-"));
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
	const { createGoal, updateGoal, deleteGoal, stores, uploadToLibrary, readStudyCalendar, writeStudyCalendar, setMaterialOverride,
		analyzeStudyCourse } = await import("../src/server/index.ts");
	const { studyIndexCacheDir } = await import("../src/server/study-index-cache.ts");
	const sessions = await import("../app/api/goals/[id]/sessions/route.ts");
	const { reconcileLibraryCatalog } = await import("../src/server/library.ts");
	const page = (text: string) => ({ runs: [{ x: 40, y: 700, text }] });
	await uploadToLibrary({ folderPath: "Redes ficticias", dataDir: dir, files: [
		{ relativePath: "Tema 3 - Enrutamiento.pdf", bytes: tinyPdf([page("Portada"), page("Enrutamiento: tablas de rutas y algoritmos de enrutamiento")]) },
		{ relativePath: "Hoja de problemas 3.pdf", bytes: tinyPdf([page("Ejercicio 1. Calcula las tablas de rutas con el algoritmo de enrutamiento")]) },
	] });
	const entries = reconcileLibraryCatalog(dir).entries;
	const folder = entries.find(e => e.relPath === "Redes ficticias")!;
	const theory = entries.find(e => e.name === "Tema 3 - Enrutamiento.pdf")!.id;
	const sheet = entries.find(e => e.name === "Hoja de problemas 3.pdf")!.id;

	const makeGoal = () => {
		const goal = createGoal({ kind: "exam", title: "Redes", subject: "Redes ficticias", topics: ["Enrutamiento: tablas de rutas"] });
		updateGoal(goal.id, { libraryRefs: [{ kind: "folder", id: folder.id, labelSnapshot: "Redes ficticias" }] });
		return goal;
	};
	const launch = async (goalId: string, body: unknown) => {
		const res = await sessions.POST(new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id: goalId }) });
		assert.ok(res.status === 200 || res.status === 201, await res.clone().text());
		const { chatId } = await res.json() as { chatId: string };
		return stores.chatStore.getChat(chatId)!.learningContext!.plannedSession;
	};

	// 1. No exam date and calendar settings never saved.
	assert.equal(readStudyCalendar().stored, false);
	const first = makeGoal();
	assert.equal(stores.goalsStore.getGoal(first.id)!.examDate, undefined);
	const node = first.nodes[0]!.id;
	const teach = await launch(first.id, { nodeId: node, mode: "teach" });
	assert.ok(teach, "planned without an exam date or saved calendar settings");
	assert.deepEqual(teach.sources.map(s => [s.sourceId, s.role, s.pages ?? []]), [[theory, "read", [1]], [sheet, "exercise", [1]]]);
	assert.match(teach.objective, /^Aprender Enrutamiento: tablas de rutas con Tema 3 - Enrutamiento, p\. 1/);
	assert.ok(teach.passCriterion && teach.readStatus?.length === 2);
	const practice = await launch(first.id, { nodeId: node, mode: "practice" });
	assert.deepEqual(practice!.sources.map(s => [s.sourceId, s.role]), [[sheet, "exercise"], [theory, "read"]], "practice reads its theory");

	// 2. The subject left out of the calendar: still planned, just not linked to a calendar task.
	const saved = await writeStudyCalendar({ ...readStudyCalendar().settings,
		subjects: { [first.id]: { included: false, priority: "normal", droppedNodeIds: [], shortenedNodeIds: [] } } });
	assert.ok(saved.ok);
	const excluded = await launch(first.id, { nodeId: node, mode: "practice", fresh: true });
	assert.ok(excluded?.objective, "planned while the subject is excluded from the calendar");
	assert.equal(excluded!.calendarTaskId, undefined);

	// 3. A rated file, then the plan is deleted and recreated on the same folder.
	setMaterialOverride(first.id, sheet, { worth: "essential" });
	const cache = studyIndexCacheDir(dir);
	const cached = () => fs.readdirSync(cache, { recursive: true }).map(String).sort();
	const before = cached();
	assert.ok(before.length >= 2, "page index persisted by content hash");
	const stamps = before.map(f => fs.statSync(path.join(cache, f)).mtimeMs);
	assert.ok(deleteGoal(first.id));
	const second = makeGoal();
	assert.notEqual(second.id, first.id);
	const course = await analyzeStudyCourse(second.id);
	assert.deepEqual(cached(), before, "the recreated plan reuses the page index: nothing is extracted again");
	assert.deepEqual(before.map(f => fs.statSync(path.join(cache, f)).mtimeMs), stamps);
	assert.ok(!course!.documents.some(d => d.override), "ratings belong to the deleted plan and do not carry over");
	const again = await launch(second.id, { nodeId: second.nodes[0]!.id, mode: "teach" });
	assert.deepEqual(again!.sources.map(s => [s.sourceId, s.pages ?? []]), [[theory, [1]], [sheet, [1]]], "same plan as before");
});
