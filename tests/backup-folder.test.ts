import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = fs.mkdtempSync(join(tmpdir(), "c08-"));
const dir = process.env.LH_DATA_DIR = join(root, "profile");
process.env.LH_AUTH_FILE = join(root, "auth.json");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
assert.ok(bootstrapProfileStorage(dir).ok);
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { importBackupArchiveV2Async } = await import("../src/server/backups-v2.ts");
const { runBackupPlan, setBackupFolder, folderStatus, retryFolderCopy } = await import("../src/server/backup-plan.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(root, { recursive: true, force: true });
});

test("C08: verified copies survive offline, replaced and full destinations, retry restores the original snapshot", async t => {
	const folder = join(root, "Cloud");
	fs.mkdirSync(folder);
	await assert.rejects(setBackupFolder(dir, dir));
	await setBackupFolder(folder, dir);
	const graph = join(dir, "graph", "nodes.jsonl");
	fs.mkdirSync(join(dir, "graph"), { recursive: true });
	const content = JSON.stringify({ id: "n1", label: "C08" }) + "\n";
	fs.writeFileSync(graph, content);
	const first = await runBackupPlan("retry", dir);
	assert.ok(first);
	const [name] = fs.readdirSync(folder);
	assert.ok(name);
	assert.match(name, /\.tar\.gz$/);
	const bytes = fs.readFileSync(join(folder, name));
	assert.deepEqual(bytes, fs.readFileSync(join(dir, ".backups", first.id + ".tar.gz")));
	const offline = join(root, "offline");
	fs.renameSync(folder, offline);
	const update = await runBackupPlan("pre-update", dir);
	assert.ok(update);
	assert.deepEqual(folderStatus(dir)?.failedIds, [update.id]);
	assert.equal(fs.existsSync(folder), false);
	fs.mkdirSync(folder);
	await assert.rejects(retryFolderCopy(update.id, dir));
	assert.deepEqual(fs.readdirSync(folder), []);
	fs.rmdirSync(folder);
	fs.renameSync(offline, folder);
	const full = t.mock.method(fs, "statfsSync", () => ({ bavail: 0, bsize: 4096 }));
	try {
		await assert.rejects(retryFolderCopy(update.id, dir));
	} finally { full.mock.restore(); }
	const corrupt = t.mock.method(fs.promises, "copyFile", async (_from: string, to: string) => {
		fs.writeFileSync(to, "interrupted");
	});
	try {
		await assert.rejects(retryFolderCopy(update.id, dir), /Incomplete copy/);
		assert.deepEqual(folderStatus(dir)?.failedIds, [update.id]);
	} finally { corrupt.mock.restore(); }
	assert.deepEqual(fs.readdirSync(folder), [name]);
	await runBackupPlan("retry", dir);
	assert.ok(folderStatus(dir)?.failedIds.includes(update.id));
	await retryFolderCopy(update.id, dir);
	assert.deepEqual(folderStatus(dir)?.failedIds, []);
	assert.equal(fs.readdirSync(folder).length, 3);
	assert.deepEqual(fs.readFileSync(join(folder, name)), bytes);
	fs.unlinkSync(graph);
	await importBackupArchiveV2Async({ source: join(folder, name), dataDir: dir, mode: "replace" });
	assert.equal(fs.readFileSync(graph, "utf8"), content);
	await setBackupFolder(null, dir);
	await runBackupPlan("retry", dir);
	assert.equal(fs.readdirSync(folder).length, 3);
});

test("C08: HTTP cannot configure a destination and manual backups copy only after opt-in", async () => {
	const { GET, POST, PUT } = await import("../app/api/backups/route.ts");
	const target = join(root, "manual");
	fs.mkdirSync(target);
	const request = (method: string, value: object) => new Request("http://localhost/api/backups", {
		method, body: JSON.stringify(value),
	});
	assert.equal((await PUT(request("PUT", { action: "set-folder", folder: target }))).status, 400);
	assert.equal((await POST(request("POST", { folder: target }))).status, 201);
	assert.deepEqual(fs.readdirSync(target), []);
	await setBackupFolder(target, dir);
	assert.equal((await POST(request("POST", { includeLibrary: false }))).status, 201);
	const result = await (await GET()).json();
	assert.equal(result.folder.name, "manual");
	assert.ok(result.folder.last);
	assert.equal(Object.hasOwn(result.folder, "folder"), false);
	assert.equal(fs.readdirSync(target).filter(file => file.endsWith(".tar.gz")).length, 1);
});

test("C08: both IDs survive on disk before update approval even if the first copy stalls", async t => {
	const target = join(root, "blocked");
	fs.mkdirSync(target);
	await setBackupFolder(target, dir);
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const ready = Promise.withResolvers<string[]>();
	const stall = t.mock.method(fs.promises, "copyFile", async () => {
		started.resolve();
		await release.promise;
		throw new Error("offline");
	});
	const first = runBackupPlan("retry", dir);
	await started.promise;
	const update = runBackupPlan("pre-update", dir, new Date(), () => {
		ready.resolve(JSON.parse(fs.readFileSync(join(dir, ".backups", "folder.json"), "utf8")).failedIds);
	});
	const persisted = await ready.promise;
	release.resolve();
	const [a, b] = await Promise.all([first, update]);
	stall.mock.restore();
	assert.ok(a && b);
	assert.deepEqual(persisted, [a.id, b.id]);
	await retryFolderCopy(a.id, dir);
	assert.deepEqual(folderStatus(dir)?.failedIds, [b.id]);
	await retryFolderCopy(b.id, dir);
	assert.deepEqual(folderStatus(dir)?.failedIds, []);
});
