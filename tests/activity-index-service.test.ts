import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createEmptyActivityIndex } from "../src/core/activity/index-model.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "activity-service-"));
process.env.LH_DATA_DIR = root;
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
assert.ok(bootstrapProfileStorage(root).ok);
const { stores } = await import("../src/server/stores.ts");
const { getOrBuildActivityIndex } = await import("../src/server/activity-index.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(root, { recursive: true, force: true });
});

test("a stale profile rebuilds once, retries a failed write and preserves the source", t => {
	const { id } = stores.chatStore.createChat("Test");
	stores.chatStore.saveMessages(id, [{ id: "u", role: "user", timestamp: Date.now(), content: "Test" }]);
	const source = stores.chatStore.getChat(id);
	const legacy = createEmptyActivityIndex("2025-01-01T00:00:00Z");
	Reflect.deleteProperty(legacy, "calculationVersion");
	stores.activityIndexStore.writeIndex(legacy);
	const write = t.mock.method(stores.activityIndexStore, "writeIndex", () => { throw new Error("write failed"); });
	assert.throws(() => getOrBuildActivityIndex(), /write failed/);
	assert.deepEqual(stores.activityIndexStore.readIndex(), legacy);
	write.mock.restore();
	const scan = t.mock.method(stores.chatStore, "listChats");
	const updated = getOrBuildActivityIndex();
	assert.equal(updated.sessionWatermarks[id]?.messageCount, 1);
	assert.deepEqual(getOrBuildActivityIndex(), updated);
	assert.equal(scan.mock.callCount(), 1);
	assert.deepEqual(stores.chatStore.getChat(id), source);
});
