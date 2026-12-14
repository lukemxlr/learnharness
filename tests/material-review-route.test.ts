import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

test("PATCH material-review validates, persists overrides on the goal and changes the study course", async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-material-review-"));
	process.env.LH_DATA_DIR = dir;
	process.env.LH_AUTH_FILE = path.join(dir, "auth.json");
	const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
	const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
	const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
	t.after(() => {
		closeAllAppDbs();
		releaseAllProfileLocks();
		fs.rmSync(dir, { recursive: true, force: true });
	});
	const boot = bootstrapProfileStorage(dir);
	assert.ok(boot.ok);
	boot.lease.release();
	const { createGoal, updateGoal, stores, uploadToLibrary } = await import("../src/server/index.ts");
	const { reconcileLibraryCatalog } = await import("../src/server/library.ts");
	const { PATCH } = await import("../app/api/goals/[id]/material-review/route.ts");
	const { GET } = await import("../app/api/goals/[id]/study-course/route.ts");
	const { PATHS } = await import("../config.ts");
	assert.equal(PATHS.data, path.resolve(dir));

	await uploadToLibrary({
		folderPath: "Redes",
		files: [
			{ relativePath: "Tema 1 - Sockets.md", bytes: Buffer.from("Sockets TCP: conexión, bind y listen") },
			{ relativePath: "Apuntes de red.md", bytes: Buffer.from("Sockets: resumen de la API") },
			{ relativePath: "Horario de tutorías.md", bytes: Buffer.from("Martes 12:00") },
		],
		dataDir: dir,
	});
	const folder = reconcileLibraryCatalog(dir).entries.find(e => e.relPath === "Redes" && e.kind === "folder")!;
	const goal = createGoal({ kind: "exam", title: "Final", subject: "Redes", topics: ["Sockets"] });
	updateGoal(goal.id, { libraryRefs: [{ kind: "folder", id: folder.id, labelSnapshot: "Redes" }] });

	const params = (id = goal.id) => ({ params: Promise.resolve({ id }) });
	const patch = (body: unknown, id = goal.id) => PATCH(new Request("http://localhost/api/goals/x/material-review", {
		method: "PATCH", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body),
	}), params(id));
	const course = async () => {
		const res = await GET(new Request("http://localhost/api/goals/x/study-course"), params());
		assert.equal(res.status, 200);
		return await res.json() as import("../src/core/index.ts").StudyCourse;
	};

	const before = await course();
	const doc = (name: string, c = before) => c.documents.find(d => d.path.endsWith("/" + name))!;
	const main = doc("Tema 1 - Sockets.md");
	assert.equal(main.kind, "theory");
	assert.equal(main.worth, "essential");
	assert.match(main.worthReason!, /Main source/);
	assert.equal(doc("Horario de tutorías.md").worth, "discarded");
	assert.equal(before.topics[0]?.sources[0]?.id, main.id);
	assert.ok(fs.readdirSync(path.join(dir, "library", "cache", "study-index")).length >= 2, "the page index is persisted in the profile");

	// Validation.
	assert.equal((await patch("{oops")).status, 400);
	assert.equal((await patch([])).status, 400);
	assert.equal((await patch({ worth: "essential" })).status, 400);
	assert.equal((await patch({ sourceId: main.id, worth: "great" })).status, 400);
	assert.equal((await patch({ sourceId: main.id })).status, 400, "worth is required (null clears)");
	assert.equal((await patch({ sourceId: main.id, worth: "essential", note: 7 })).status, 400);
	assert.equal((await patch({ sourceId: main.id, worth: "essential", note: "x".repeat(501) })).status, 400);
	const unknown = await patch({ sourceId: "not-in-plan", worth: "essential" });
	assert.equal(unknown.status, 400);
	assert.match((await unknown.json()).error, /not part of the goal/);
	assert.equal((await patch({ sourceId: main.id, worth: "essential" }, "missing-goal")).status, 404);
	assert.equal(stores.goalsStore.getGoal(goal.id)!.materialOverrides, undefined, "rejected requests change nothing");

	// Discard the main source with a note: persisted, visible, and the topic falls back to the other notes.
	const saved = await patch({ sourceId: main.id, worth: "discarded", note: "  Versión del año pasado  " });
	assert.equal(saved.status, 200);
	const stored = stores.goalsStore.getGoal(goal.id)!.materialOverrides!;
	assert.equal(stored[main.id]?.worth, "discarded");
	assert.equal(stored[main.id]?.note, "Versión del año pasado");
	assert.ok(stored[main.id]?.updatedAt);
	const after = await course();
	const rated = doc("Tema 1 - Sockets.md", after);
	assert.equal(rated.worth, "discarded");
	assert.equal(rated.suggestedWorth, "essential");
	assert.equal(rated.override?.note, "Versión del año pasado");
	assert.ok(!after.topics[0]!.sources.some(s => s.id === main.id));
	assert.equal(after.topics[0]!.sources[0]?.id, doc("Apuntes de red.md").id);
	assert.equal(after.documents.length, before.documents.length, "files are never removed");

	// Clearing returns to the computed rating and removes the empty map.
	assert.equal((await patch({ sourceId: main.id, worth: null })).status, 200);
	assert.equal(stores.goalsStore.getGoal(goal.id)!.materialOverrides, undefined);
	assert.equal(doc("Tema 1 - Sockets.md", await course()).worth, "essential");
});
