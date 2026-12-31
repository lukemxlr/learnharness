import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = fs.mkdtempSync(join(tmpdir(), "c07-"));
const dir = (process.env.LH_DATA_DIR = join(root, "profile"));
process.env.LH_AUTH_FILE = join(root, "auth.json");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
assert.ok(bootstrapProfileStorage(dir).ok);
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { nextBackup, backupPlan, saveBackupPlan, runBackupPlan } = await import("../src/server/backup-plan.ts");
const { createBackupSnapshotV2Async, listBackupSnapshotsV2, restoreBackupSnapshotV2Async } =
	await import("../src/server/backups-v2.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(root, { recursive: true, force: true });
});

test("C07 local calendar: leap year, weekly crossing year end and disabled", () => {
	assert.equal(nextBackup("monthly", new Date(2028, 0, 31, 17)), new Date(2028, 1, 29).toISOString());
	assert.equal(nextBackup("weekly", new Date(2028, 11, 30)), new Date(2029, 0, 6).toISOString());
	assert.equal(nextBackup("off", new Date()), null);
});

test("C07 skips first day, catches up once, preserves manual/safety copies and last readable archive on failure", async (t) => {
	const now = new Date(2028, 0, 1, 14);
	assert.equal(await runBackupPlan("timer", dir, now), null);
	assert.equal(backupPlan(dir).next, new Date(2028, 0, 2).toISOString());
	assert.equal(backupPlan(dir).keep, 7);
	await assert.rejects(saveBackupPlan({ frequency: "weekly", keep: 0, includeLibrary: false }, dir, now));
	const manual = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual" });
	const safety = await createBackupSnapshotV2Async({ dataDir: dir, reason: "pre-restore" });
	const missed = new Date(2028, 0, 11, 14);
	const results = await Promise.all([runBackupPlan("timer", dir, missed), runBackupPlan("timer", dir, missed)]);
	assert.equal(results.filter(Boolean).length, 1);
	assert.equal(results[0]?.includesLibrary, false);
	assert.equal(backupPlan(dir).next, new Date(2028, 0, 12).toISOString());
	await saveBackupPlan({ frequency: "off", keep: 1, includeLibrary: true }, dir, missed);
	const folder = join(dir, "library", "files", "biology");
	const book = join(folder, "notes.txt");
	fs.mkdirSync(folder, { recursive: true });
	fs.writeFileSync(book, "Managed study notes");
	const update = await runBackupPlan("pre-update", dir, new Date(2028, 0, 12));
	assert.ok(update?.includesLibrary);
	assert.ok(gunzipSync(fs.readFileSync(join(dir, ".backups", update.id + ".tar.gz"))).includes("Managed study notes"));
	assert.equal(await runBackupPlan("timer", dir, new Date(2028, 4, 1)), null);
	const ids = () =>
		listBackupSnapshotsV2(dir)
			.map((m) => m.id)
			.sort();
	const expected = [manual.id, safety.id, update.id].sort();
	assert.deepEqual(ids(), expected);
	for (const method of ["readdirSync", "lstatSync", "openSync"] as const) {
		const blocked = method === "readdirSync" ? folder : book;
		const fault = t.mock.method(fs, method, new Proxy(fs[method], {
			apply(target, receiver, args) {
				if (args[0] === blocked) throw Object.assign(new Error("Library read denied"), { code: "EACCES" });
				return Reflect.apply(target, receiver, args);
			},
		}));
		try {
			await assert.rejects(runBackupPlan("pre-update", dir), /Library read denied/);
			await assert.rejects(runBackupPlan("retry", dir), /Library read denied/);
			assert.deepEqual(ids(), expected);
		} finally {
			fault.mock.restore();
		}
	}
	const { GET } = await import("../app/api/backups/route.ts");
	const { GET: getLibrary } = await import("../app/api/library/route.ts");
	const { createLibraryFolder } = await import("../src/server/library.ts");
	// No library UI or explicit reconciliation has ever indexed the directly copied book.
	const library = join(dir, "library");
	const offline = join(root, "offline");
	fs.renameSync(library, offline);
	try {
		assert.equal(getLibrary(new Request("http://localhost/api/library")).status, 409);
		await assert.rejects(createLibraryFolder({ name: "test", dataDir: dir }), /directory is missing/);
		assert.equal(fs.existsSync(library), false);
		await assert.rejects(runBackupPlan("pre-update", dir), /directory is missing/);
		assert.deepEqual(ids(), expected);
	} finally {
		fs.renameSync(offline, library);
	}
	const catalogFile = join(dir, "library", "catalog.json");
	const catalog = fs.readFileSync(catalogFile);
	assert.ok(catalog.includes("biology/notes.txt"));
	try {
		fs.writeFileSync(catalogFile, "{");
		await assert.rejects(runBackupPlan("retry", dir));
		const response = await GET();
		assert.equal(response.status, 200);
		const body = await response.json();
		assert.ok(body.plan.error);
		assert.equal(body.current.libraryBytes, undefined);
		assert.equal(body.backups.length, expected.length);
		assert.deepEqual(ids(), expected);
	} finally {
		fs.writeFileSync(catalogFile, catalog);
	}
	const files = join(dir, "library", "files");
	fs.renameSync(files, offline);
	try {
		await assert.rejects(runBackupPlan("retry", dir), /directory is missing/);
		const response = await GET();
		assert.equal(response.status, 200);
		assert.ok((await response.json()).plan.error);
		assert.equal(getLibrary(new Request("http://localhost/api/library")).status, 409);
		await assert.rejects(createLibraryFolder({ name: "test", dataDir: dir }), /directory is missing/);
		assert.deepEqual(fs.readFileSync(catalogFile), catalog);
		assert.equal(fs.existsSync(files), false);
		await assert.rejects(runBackupPlan("retry", dir), /directory is missing/);
		await assert.rejects(runBackupPlan("pre-update", dir), /directory is missing/);
		assert.deepEqual(ids(), expected);
	} finally {
		if (fs.existsSync(files)) fs.rmdirSync(files);
		fs.renameSync(offline, files);
	}
	const disk = t.mock.method(fs, "statfsSync", () => ({ bavail: 0, bsize: 4096 }));
	try {
		await assert.rejects(runBackupPlan("pre-update", dir), /ENOSPC/);
		assert.match(backupPlan(dir).updateError ?? "", /disk space/);
		assert.deepEqual(ids(), expected);
	} finally {
		disk.mock.restore();
	}
	await assert.rejects(
		createBackupSnapshotV2Async({
			dataDir: dir,
			reason: "scheduled",
			onAfterDbSnapshotForTest() {
				throw new Error("cancelled");
			},
		}),
		/cancelled/,
	);
	assert.deepEqual(ids(), expected);
	// Export accepts larger files than the restore settings parser. Never rotate on such an archive.
	const settings = join(dir, "settings.json");
	const original = fs.existsSync(settings) ? fs.readFileSync(settings) : null;
	try {
		fs.writeFileSync(settings, JSON.stringify({ version: 1, pad: "x".repeat(16 * 1024 * 1024) }));
		await assert.rejects(runBackupPlan("pre-update", dir), /settings.json/);
		assert.ok(backupPlan(dir).updateError);
		await assert.rejects(runBackupPlan("retry", dir), /settings.json/);
		const failure = backupPlan(dir).error;
		assert.ok(failure);
		await saveBackupPlan({ frequency: "off", keep: 2, includeLibrary: true }, dir);
		assert.equal(backupPlan(dir).error, failure);
		assert.deepEqual(ids(), expected);
	} finally {
		if (original) fs.writeFileSync(settings, original);
		else fs.unlinkSync(settings);
	}
	fs.renameSync(library, offline);
	const preview = await restoreBackupSnapshotV2Async({ id: update.id, dataDir: dir, mode: "replace", dryRun: true });
	assert.ok(preview.dryRun);
	assert.deepEqual(ids(), expected);
	assert.equal(fs.existsSync(library), false);
	const restored = await restoreBackupSnapshotV2Async({ id: update.id, dataDir: dir, mode: "replace" });
	assert.equal(fs.readFileSync(book, "utf8"), "Managed study notes");
	assert.equal(restored.safetyBackup?.includesLibrary, false);
	assert.ok(listBackupSnapshotsV2(dir).some(m => m.id === restored.safetyBackup?.id && m.reason === "pre-restore"));
	const remaining = fs.readFileSync(catalogFile);
	fs.renameSync(files, join(root, "offline-files"));
	const replace = { id: update.id, dataDir: dir, mode: "replace" } as const;
	assert.ok((await restoreBackupSnapshotV2Async({ ...replace, dryRun: true })).dryRun);
	assert.deepEqual(fs.readFileSync(catalogFile), remaining);
	const copy = t.mock.method(fs, "cpSync", () => { throw new Error("metadata copy failed"); });
	try {
		await assert.rejects(restoreBackupSnapshotV2Async(replace), /metadata copy failed/);
		assert.deepEqual(fs.readFileSync(catalogFile), remaining);
		assert.equal(fs.existsSync(files), false);
	} finally {
		copy.mock.restore();
	}
	const recovered = await restoreBackupSnapshotV2Async(replace);
	assert.equal(fs.readFileSync(book, "utf8"), "Managed study notes");
	assert.equal(recovered.safetyBackup?.includesLibrary, false);
	const saved = recovered.safetyBackup!.id + ".library";
	assert.deepEqual(fs.readFileSync(join(dir, ".backups", saved, "catalog.json")), remaining);
	assert.ok(recovered.warnings?.some(warning => warning.includes(saved)));
});

test("C07 scheduled V2 restore recovers graph, cards and attachments without credentials", async () => {
	const bytes = Buffer.from("C07-attachment");
	const id = createHash("sha256").update(bytes).digest("hex");
	const files = new Map([
		["graph/nodes.jsonl", JSON.stringify({ id: "n1", label: "C07" }) + "\n"],
		[
			"core-plugin-data/flashcards/flashcards.json",
			JSON.stringify({
				version: 1,
				decks: [{ id: "d1", propositionIds: ["p1"] }],
				propositions: { p1: { cues: [{ id: "q1" }] } },
			}),
		],
		["attachments/" + id + "/example.pdf", bytes.toString()],
		[
			"attachments/" + id + ".meta.json",
			JSON.stringify({
				id,
				filename: "example.pdf",
				mimeType: "application/pdf",
				sizeBytes: bytes.length,
				createdAt: new Date().toISOString(),
			}),
		],
	]);
	for (const [name, text] of files) {
		fs.mkdirSync(join(dir, name, ".."), { recursive: true });
		fs.writeFileSync(join(dir, name), text);
	}
	fs.writeFileSync(join(dir, "auth.json"), JSON.stringify({ key: "secret-C07-marker" }));
	const archive = await runBackupPlan("retry", dir);
	assert.ok(archive);
	const tar = gunzipSync(fs.readFileSync(join(dir, ".backups", archive.id + ".tar.gz")));
	assert.equal(tar.includes("secret-C07-marker"), false);
	for (const name of files.keys()) fs.unlinkSync(join(dir, name));
	await restoreBackupSnapshotV2Async({ id: archive.id, dataDir: dir, mode: "replace" });
	for (const [name, text] of files) assert.equal(fs.readFileSync(join(dir, name), "utf8"), text);
});
