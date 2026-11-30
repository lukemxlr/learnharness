import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { runWithSessionFilePolicy } from "../src/agent/tools/file-access.ts";
import { resolveSourcePath } from "../src/agent/tools/fs-shared.ts";
import { clearLibraryTransfer, createLibraryFolder, libraryFilesDir, listLibrary, moveOrRenameLibraryEntry, readBackupTransfer, resolveLibraryEntryById, resolveSessionLibraryPolicy, stageLibraryTransferFile, uploadToLibrary } from "../src/server/library.ts";
import { exportProfile, importProfile } from "../src/server/migration.ts";
import { createBackupSnapshot, readBackupArchive, restoreBackupSnapshot } from "../src/server/backups.ts";

test("a session follows the selected folder ID after a rename and rejects other material", async (t) => {
	const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-library-"));
	t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
	const folder = await createLibraryFolder({ name: "Course", dataDir });
	const { added: [selected, privateFile] } = await uploadToLibrary({
		dataDir,
		files: [
			{ relativePath: "Course/notes.md", bytes: Buffer.from("Study notes") },
			{ relativePath: "private.md", bytes: Buffer.from("Private notes") },
		],
	});
	assert.ok(selected && privateFile);
	const selectedScope = resolveSessionLibraryPolicy({ mode: "selected", allowedIds: [folder.id] }, dataDir);
	const offScope = resolveSessionLibraryPolicy({ mode: "off", allowedIds: [] }, dataDir);
	await moveOrRenameLibraryEntry(folder.id, { name: "Renamed", dataDir });
	const renamed = resolveLibraryEntryById(selected.id, dataDir);
	assert.ok(renamed);
	await Promise.all([
		runWithSessionFilePolicy({ library: selectedScope }, async () => {
			await Promise.resolve();
			assert.equal(resolveSourcePath("library://Renamed/notes.md"), renamed.absPath);
			assert.throws(() => resolveSourcePath(path.join(libraryFilesDir(dataDir), privateFile.name)), /Access denied/);
		}),
		runWithSessionFilePolicy({ library: offScope }, async () => {
			await Promise.resolve();
			assert.throws(() => resolveSourcePath(renamed.absPath), /Access denied/);
		}),
	]);
});

test("recovering a move interrupted between the disk rename and catalog replacement retains both IDs", async (t) => {
	const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-library-recovery-"));
	t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
	const folder = await createLibraryFolder({ name: "Course", dataDir });
	const { added: [file] } = await uploadToLibrary({
		dataDir, parentId: folder.id,
		files: [{ relativePath: "notes.md", bytes: Buffer.from("Recoverable notes") }],
	});
	assert.ok(file);
	const originalRename = fs.renameSync;
	const journal = path.join(dataDir, "library", "pending-move.json");
	const fault = t.mock.method(fs, "renameSync", (source: fs.PathLike, destination: fs.PathLike) => {
		if (String(destination).endsWith("catalog.json") && fs.existsSync(journal)) throw new Error("Interrupted catalog write");
		return originalRename(source, destination);
	});
	try {
		await assert.rejects(moveOrRenameLibraryEntry(folder.id, { name: "Revised", dataDir }), /Interrupted catalog write/);
	} finally {
		fault.mock.restore();
	}
	const entries = listLibrary({ dataDir }).entries;
	assert.equal(entries.find((entry) => entry.id === folder.id)?.relPath, "Revised");
	assert.equal(entries.find((entry) => entry.id === file.id)?.relPath, "Revised/notes.md");
	assert.equal(fs.existsSync(journal), false);
});

test("migration and backups preserve library IDs, empty folders, and the excluded-library restore behavior", async (t) => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-library-profile-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const source = path.join(root, "source");
	const target = path.join(root, "target");
	const bundle = path.join(root, "bundle");
	const folder = await createLibraryFolder({ name: "Empty", dataDir: source });
	const { added: [file] } = await uploadToLibrary({
		dataDir: source,
		files: [{ relativePath: "notes.md", bytes: Buffer.from("Course material") }],
	});
	assert.ok(file);
	await uploadToLibrary({ dataDir: target, files: [{ relativePath: "notes.md", bytes: Buffer.from("Other material") }] });
	exportProfile({ sourceDir: source, bundleDir: bundle });
	assert.ok(importProfile({ bundleDir: bundle, targetDir: target, dryRun: true }).integrity.valid);
	assert.equal(resolveLibraryEntryById(file.id, target), null);
	assert.ok(importProfile({ bundleDir: bundle, targetDir: target, dryRun: false }).integrity.valid);
	assert.ok(resolveLibraryEntryById(folder.id, target));
	const restored = resolveLibraryEntryById(file.id, target);
	assert.ok(restored);
	assert.match(restored.entry.name, /restored/);
	assert.equal(fs.readFileSync(restored.absPath, "utf8"), "Course material");

	const full = createBackupSnapshot({ reason: "manual", dataDir: target });
	const excluded = createBackupSnapshot({ reason: "manual", dataDir: target, includeLibrary: false });
	assert.equal(full.includesLibrary, true);
	assert.equal(excluded.includesLibrary, false);
	const archive = readBackupArchive(full.id, target)?.bytes;
	assert.ok(archive);
	const transfer = randomUUID();
	const split = Math.floor(archive.length / 2);
	stageLibraryTransferFile(transfer, "part_000000", archive.subarray(0, split), target);
	assert.throws(() => readBackupTransfer(transfer, 2, target), /incomplete/);
	stageLibraryTransferFile(transfer, "part_000001", archive.subarray(split), target);
	assert.deepEqual(readBackupTransfer(transfer, 2, target), archive);
	clearLibraryTransfer(transfer, target);
	await moveOrRenameLibraryEntry(folder.id, { name: "Renamed", dataDir: target });
	restoreBackupSnapshot({ id: excluded.id, dataDir: target, mode: "replace", dryRun: false });
	assert.equal(resolveLibraryEntryById(folder.id, target)?.entry.name, "Renamed");
	restoreBackupSnapshot({ id: full.id, dataDir: target, mode: "replace", dryRun: false });
	assert.equal(resolveLibraryEntryById(folder.id, target)?.entry.name, "Empty");
});

test("externally moving a folder retains its ID without sharing a replacement", async (t) => {
	const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-library-external-"));
	t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
	const folder = await createLibraryFolder({ name: "Course", dataDir });
	await createLibraryFolder({ name: "Empty", parentId: folder.id, dataDir });
	const before = listLibrary({ dataDir }).entries;
	const root = libraryFilesDir(dataDir);
	fs.renameSync(path.join(root, "Course"), path.join(root, "Renamed"));
	fs.mkdirSync(path.join(root, "Course"));
	fs.writeFileSync(path.join(root, "Course", "private.md"), "Private replacement");
	const after = listLibrary({ dataDir }).entries;
	assert.equal(after.find((e) => e.relPath === "Renamed")?.id, folder.id);
	assert.equal(after.find((e) => e.relPath === "Renamed/Empty")?.id, before.find((e) => e.relPath === "Course/Empty")?.id);
	const scope = resolveSessionLibraryPolicy({ mode: "selected", allowedIds: [folder.id] }, dataDir);
	runWithSessionFilePolicy({ library: scope }, () => {
		assert.throws(() => resolveSourcePath("library://Course/private.md"), /Access denied/);
	});
});
