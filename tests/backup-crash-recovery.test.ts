import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

test("recovers the live profile on startup after a process exits during replace", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-crash-recovery-"));
	const dir = path.join(root, "data");
	const env = { ...process.env, LH_DATA_DIR: dir, LH_AUTH_FILE: path.join(root, "auth.json") };
	const run = (code: string) => spawnSync(process.execPath, [
		"--import", "tsx", "--input-type=module", "-e", code,
	], { env, encoding: "utf8", timeout: 180_000 });
	try {
		const crashed = run(`
			import fs from "node:fs";
			import path from "node:path";
			import { createBackupSnapshot, restoreBackupSnapshotAsync } from "./src/server/backups.ts";
			const dir = process.env.LH_DATA_DIR;
			fs.mkdirSync(dir, { recursive: true });
			const settings = path.join(dir, "settings.json");
			fs.writeFileSync(settings, JSON.stringify({ version: 1, general: { startPage: "dashboard" } }));
			const chats = path.join(dir, "chats");
			fs.mkdirSync(chats);
			fs.writeFileSync(path.join(chats, "incoming.json"), '{"id":"incoming"}');
			const backup = createBackupSnapshot({ reason: "manual", dataDir: dir });
			fs.writeFileSync(settings, '{"live":"keep"}');
			fs.unlinkSync(path.join(chats, "incoming.json"));
			fs.rmdirSync(chats);
			await restoreBackupSnapshotAsync({
				id: backup.id, dataDir: dir, onBeforeCommitForTest: () => process.exit(42),
			});
		`);
		assert.ifError(crashed.error);
		assert.equal(crashed.status, 42, crashed.stderr);
		assert.ok(fs.existsSync(path.join(dir, "chats", "incoming.json")));
		const recovered = run(`
			process.env.NEXT_RUNTIME = "nodejs";
			const { register } = await import("./instrumentation.ts");
			await register();
			process.exit(0);
		`);
		assert.ifError(recovered.error);
		assert.equal(recovered.status, 0, recovered.stderr);
		assert.deepEqual(
			JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")),
			{ version: 2, live: "keep", graph: { enabled: true } },
		);
		assert.equal(fs.existsSync(path.join(dir, "chats")), false);
		assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith(".restore-")), []);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
