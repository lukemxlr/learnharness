import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ServerController } from "./harness/server-controller.mjs";

const ctrl = new ServerController({ node26Bin: process.execPath });
const chat = "chat_synth_teach_01";
const fixture = JSON.parse(readFileSync(join(ctrl.repoDir, "tests/fixtures/e2e-synthetic/chats", chat + ".json"), "utf8"));
const [id] = Object.keys(fixture.imageSnapshots);
const lock = join(ctrl.dataDir, ".profile.lock");
async function checkHistory() {
	const url = ctrl.baseUrl + "/api/chats/" + chat;
	const response = await fetch(url);
	assert.equal(response.status, 200);
	assert.match(await response.text(), /trajectory forms a parabola/);
	const image = await fetch(url + "/images/" + id);
	assert.equal(image.status, 200);
	assert.equal((await image.json()).data, fixture.imageSnapshots[id].data);
}
try {
	ctrl.seedSyntheticProfile();
	await ctrl.start({ requireAuth: false });
	await checkHistory();
	await ctrl.restart();
	await checkHistory();
	console.log("PASS graceful restart, chat and PNG");
	await ctrl.crash();
	const stale = readFileSync(lock, "utf8");
	await assert.rejects(ctrl.start({ requireAuth: false, bootTimeoutMs: 15000 }), /PROFILE_LOCKED/);
	assert.equal(readFileSync(lock, "utf8"), stale);
	console.log("PASS PROFILE_LOCKED, unchanged lock in", ctrl.rootDir);
} finally {
	await ctrl.stop();
}
