import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// Server modules capture the data dir at import, so this lives in its own file with a fresh profile.
test("GET/PUT /api/study-calendar persists, validates, guards concurrent edits and migrates browser data once", async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-calendar-route-"));
	const env = process.env;
	process.env = { PATH: env.PATH, HOME: dir, NODE_ENV: "test", NODE_TEST_CONTEXT: env.NODE_TEST_CONTEXT,
		LH_DATA_DIR: dir, LH_AUTH_FILE: path.join(dir, "auth.json") };
	fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}");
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
		fs.rmSync(dir, { recursive: true, force: true });
	});
	const route = await import("../app/api/study-calendar/route.ts");
	const { stores } = await import("../src/server/index.ts");
	const put = (body: unknown) => route.PUT(new Request("http://localhost/api/study-calendar", { method: "PUT",
		body: typeof body === "string" ? body : JSON.stringify(body) }));

	const empty = await (await route.GET()).json();
	assert.equal(empty.stored, false);
	assert.deepEqual(empty.settings.weekly, [90, 90, 90, 90, 90, 60, 0]);

	// First load of a browser that kept data locally: migrated whole.
	const legacy = { weekly: [30, 30, 30, 30, 30, 0, 0], daysOff: ["2026-12-25"],
		done: { "task-1": { date: "2026-12-10", minutes: 20, subject: "Redes", title: "TCP" } } };
	const migrated = await put({ settings: legacy, source: "browser" });
	assert.equal(migrated.status, 200);
	const first = (await migrated.json()).settings;
	assert.deepEqual(first.weekly, legacy.weekly);
	assert.ok(first.migratedFromBrowserAt);
	assert.deepEqual(stores.studyCalendarStore.readCalendar()?.done, legacy.done);

	// A second browser with older data: the server keeps its availability and gains the new checkmark.
	const second = await (await put({ settings: { weekly: [5, 5, 5, 5, 5, 5, 5], daysOff: [],
		done: { "task-2": { date: "2026-12-11", minutes: 15, subject: "SO", title: "Monitores" } } }, source: "browser" })).json();
	assert.deepEqual(second.settings.weekly, legacy.weekly);
	assert.deepEqual(Object.keys(second.settings.done).sort(), ["task-1", "task-2"]);

	// A normal edit with the expected version, including per-date minutes.
	const edited = await put({ settings: { ...second.settings, dateMinutes: { "2026-12-20": 240 } }, expectedUpdatedAt: second.settings.updatedAt });
	assert.equal(edited.status, 200);
	const saved = (await edited.json()).settings;
	assert.deepEqual(saved.dateMinutes, { "2026-12-20": 240 });
	assert.ok(saved.updatedAt > second.settings.updatedAt);
	assert.equal(saved.migratedFromBrowserAt, first.migratedFromBrowserAt, "the migration stamp is kept");

	// A stale tab is refused with the current record.
	const stale = await put({ settings: { ...second.settings, weekly: [0, 0, 0, 0, 0, 0, 0] }, expectedUpdatedAt: second.settings.updatedAt });
	assert.equal(stale.status, 409);
	const conflict = await stale.json();
	assert.deepEqual(conflict.settings.dateMinutes, { "2026-12-20": 240 });

	// Validation.
	for (const body of ["{not json", [], { settings: { weekly: [1, 2] } }, { settings: saved, source: "phone" },
		{ settings: saved, expectedUpdatedAt: 5 }, { settings: { ...saved, dateMinutes: { "2026-13-01": 10 } } }]) {
		const res = await put(body);
		assert.equal(res.status, 400, JSON.stringify(body));
		assert.ok((await res.json()).error);
	}
	const final = await (await route.GET()).json();
	assert.equal(final.stored, true);
	assert.deepEqual(final.settings, saved);
});
