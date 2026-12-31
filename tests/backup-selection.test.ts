import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
const root = fs.mkdtempSync(join(tmpdir(), "c09-"));
const dir = process.env.LH_DATA_DIR = join(root, "profile");
process.env.LH_AUTH_FILE = join(root, "auth.json");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
assert.ok(bootstrapProfileStorage(dir).ok);
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { importBackupArchiveV2Async, createBackupSnapshotV2Async, restoreBackupSnapshotV2Async, listBackupSnapshotsV2 } =
	await import("../src/server/backups-v2.ts");
const { reconcileLibraryCatalog } = await import("../src/server/library.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(root, { recursive: true, force: true });
});

test("C09: selection is merge-only, verifies dependencies before writing and preserves unrelated domains", async () => {
	function put(name: string, value: string) {
		const file = join(dir, name);
		fs.mkdirSync(join(file, ".."), { recursive: true });
		fs.writeFileSync(file, value);
		return file;
	}
	const note = put("library/files/books/notes.txt", "lesson");
	const other = put("library/files/other.txt", "unrelated");
	const libraryId = reconcileLibraryCatalog(dir).entries.find(e => e.name === "notes.txt")!.id;
	const cards = put("core-plugin-data/flashcards/flashcards.json", JSON.stringify({
		version: 1, decks: [{ id: "d", propositionIds: ["p"] }],
		propositions: { p: { id: "p", name: "test", source: { libraryId }, cues: [{ id: "q" }] } },
	}));
	const prompt = put("prompts/example.md", "template");
	const graph = put("graph/nodes.jsonl", JSON.stringify({ id: "n1", label: "C09" }) + "\n");
	const { id } = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual" });
	const missing = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual", includeLibrary: false });
	for (const file of [note, other, cards, prompt, graph]) fs.unlinkSync(file);
	reconcileLibraryCatalog(dir);
	const apply = { id, dataDir: dir, mode: "merge" } as const;
	for (const dryRun of [true, false]) {
		await assert.rejects(restoreBackupSnapshotV2Async({ ...apply, id: missing.id, sections: ["learning"], dryRun }), /Library/);
		await assert.rejects(restoreBackupSnapshotV2Async({ ...apply, mode: "replace", sections: ["templates"], dryRun }), /merge/);
		await assert.rejects(restoreBackupSnapshotV2Async({ ...apply, sections: [], dryRun }), /selection/);
	}
	const preview = await restoreBackupSnapshotV2Async({ ...apply, sections: ["learning"], dryRun: true });
	assert.equal(preview.counts.libraryFiles, 1);
	assert.equal(preview.counts.prompts, 0);
	assert.ok(preview.warnings.some(w => w.includes("Library")));
	assert.equal(listBackupSnapshotsV2(dir).length, 2);
	assert.equal(fs.existsSync(graph), false);
	const source = join(dir, ".backups", id + ".tar.gz");
	const result = await importBackupArchiveV2Async({ source, dataDir: dir, sections: ["templates"] });
	assert.ok(result.safetyBackup);
	assert.equal(fs.readFileSync(prompt, "utf8"), "template");
	for (const file of [note, other, cards, graph]) assert.equal(fs.existsSync(file), false);
	await restoreBackupSnapshotV2Async({ ...apply, sections: ["learning"] });
	assert.equal(fs.readFileSync(note, "utf8"), "lesson");
	assert.equal(fs.existsSync(other), false);
	assert.ok(fs.existsSync(cards) && fs.existsSync(graph));
	await restoreBackupSnapshotV2Async({ ...apply, sections: ["library"] });
	assert.equal(fs.readFileSync(other, "utf8"), "unrelated");
});

test("C09: failed generation batches still need their Library source before any cards exist", async () => {
	const file = join(dir, "library", "files", "batch.txt");
	fs.mkdirSync(join(file, ".."), { recursive: true });
	fs.writeFileSync(file, "Retry this lesson");
	const libraryId = reconcileLibraryCatalog(dir).entries.find(e => e.name === "batch.txt")!.id;
	const cards = join(dir, "core-plugin-data", "flashcards", "flashcards.json");
	fs.mkdirSync(join(cards, ".."), { recursive: true });
	fs.writeFileSync(cards, JSON.stringify({
		version: 1, decks: [{ id: "batch-deck", propositionIds: [] }], propositions: {},
		fileSources: { s: { id: "s", deckId: "batch-deck", source: { kind: "library", id: libraryId, libraryId } } },
		batches: [{ id: "b", kind: "file", status: "failed", sourceId: "s", chunks: [{ status: "failed" }] }],
	}));
	const complete = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual" });
	const missing = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual", includeLibrary: false });
	fs.unlinkSync(file);
	fs.unlinkSync(cards);
	reconcileLibraryCatalog(dir);
	const before = listBackupSnapshotsV2(dir).length;
	for (const dryRun of [true, false]) {
		await assert.rejects(restoreBackupSnapshotV2Async({
			id: missing.id, dataDir: dir, mode: "merge", sections: ["learning"], dryRun,
		}), /Library/);
		assert.equal(listBackupSnapshotsV2(dir).length, before);
		assert.equal(fs.existsSync(cards), false);
	}
	for (const dryRun of [true, false]) {
		const result = await restoreBackupSnapshotV2Async({
			id: complete.id, dataDir: dir, mode: "merge", sections: ["learning"], dryRun,
		});
		assert.equal(result.counts.libraryFiles, 1);
		assert.equal(fs.existsSync(file), !dryRun);
	}
	assert.equal(fs.readFileSync(file, "utf8"), "Retry this lesson");
});

test("C09: malformed selections fail closed and chunked imports honor the preview selection", async () => {
	const { POST } = await import("../app/api/backups/import/route.ts");
	const { POST: restore } = await import("../app/api/backups/[id]/restore/route.ts");
	const { stageLibraryTransferFile } = await import("../src/server/library.ts");
	const request = (body: string) => new Request("http://localhost/api/backups/import", { method: "POST", body });
	fs.mkdirSync(join(dir, "prompts"), { recursive: true });
	fs.writeFileSync(join(dir, "prompts", "example.md"), "templates");
	fs.mkdirSync(join(dir, "graph"), { recursive: true });
	fs.writeFileSync(join(dir, "graph", "nodes.jsonl"), JSON.stringify({ id: "n2", label: "Second" }) + "\n");
	const { id } = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual" });
	const before = listBackupSnapshotsV2(dir).length;
	for (const body of ["{", '{"sections":["unknown"]}', '{"sections":["learning"],"mode":"merge"}']) {
		const response = await restore(request(body), { params: Promise.resolve({ id }) });
		assert.equal(response.status, 400);
	}
	const bytes = fs.readFileSync(join(dir, ".backups", id + ".tar.gz"));
	const archiveTransferId = randomUUID();
	const split = Math.floor(bytes.length / 2);
	stageLibraryTransferFile(archiveTransferId, "part_000000", bytes.subarray(0, split));
	stageLibraryTransferFile(archiveTransferId, "part_000001", bytes.subarray(split));
	const payload = { archiveTransferId, partCount: 2, mode: "merge", sections: ["templates"] };
	const preview = await POST(request(JSON.stringify({ ...payload, dryRun: true })));
	assert.equal(preview.status, 200);
	const result = await preview.json();
	assert.equal(result.counts.prompts, 1);
	assert.equal(result.counts.graphNodes, 0);
	assert.equal(listBackupSnapshotsV2(dir).length, before);
});
