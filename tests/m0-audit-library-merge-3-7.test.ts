import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import type { LibraryEntry } from "../src/core/contracts/library.ts";

// Isolate LH_DATA_DIR BEFORE dynamic config/store imports so real profiles are never touched.
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-t5-library-merge-"));
process.env.LH_DATA_DIR = path.join(ROOT, "boot");

const { createBackupSnapshotV2Async, restoreFromArchiveSourceV2Async } = await import(
	"../src/server/backups-v2.ts"
);
const { readLibraryCatalogRaw } = await import("../src/server/library.ts");

const CREATED_DIRS: string[] = [ROOT];

after(() => {
	delete process.env.LH_LIBRARY_QUOTA_BYTES;
	for (const dir of CREATED_DIRS.reverse()) {
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			/* best-effort cleanup */
		}
	}
});

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(ROOT, prefix));
	CREATED_DIRS.push(dir);
	return dir;
}

function sha256(bytes: Buffer | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

const TARGET_UPDATED_AT = "2026-02-01T00:00:00.000Z";
const INCOMING_UPDATED_AT = "2026-03-01T00:00:00.000Z";
const FILE_MTIME = new Date("2026-01-15T00:00:00.000Z");

function folderEntry(id: string, name: string, updatedAt: string, parentId: string | null = null) {
	return {
		id,
		kind: "folder" as const,
		parentId,
		name,
		relPath: parentId ? "" : name,
		createdAt: updatedAt,
		updatedAt,
	};
}

function fileEntry(
	id: string,
	parentId: string | null,
	relPath: string,
	content: string,
	updatedAt: string,
) {
	const bytes = Buffer.from(content, "utf8");
	return {
		id,
		kind: "file" as const,
		parentId,
		name: relPath.split("/").at(-1)!,
		relPath,
		createdAt: updatedAt,
		updatedAt,
		sha256: sha256(bytes),
		sizeBytes: bytes.length,
		mimeType: "text/plain" as const,
		attachmentKind: "text" as const,
	};
}

function writeLibraryProfile(
	dataDir: string,
	entries: Array<ReturnType<typeof folderEntry> | ReturnType<typeof fileEntry>>,
	files: Record<string, string>,
	updatedAt: string,
): void {
	const filesRoot = path.join(dataDir, "library", "files");
	fs.mkdirSync(filesRoot, { recursive: true });
	for (const entry of entries) {
		if (entry.kind === "folder") {
			fs.mkdirSync(path.join(filesRoot, ...entry.relPath.split("/")), { recursive: true });
		}
	}
	for (const [relPath, content] of Object.entries(files)) {
		const abs = path.join(filesRoot, ...relPath.split("/"));
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		fs.writeFileSync(abs, content, "utf8");
		fs.utimesSync(abs, FILE_MTIME, FILE_MTIME);
	}
	fs.writeFileSync(
		path.join(dataDir, "library", "catalog.json"),
		`${JSON.stringify({ version: 1, updatedAt, entries }, null, "\t")}\n`,
		"utf8",
	);
}

function treeDigest(rootDir: string): string {
	const lines: string[] = [];
	const walk = (absDir: string, relPrefix: string): void => {
		for (const dirent of fs.readdirSync(absDir, { withFileTypes: true })) {
			const rel = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
			const abs = path.join(absDir, dirent.name);
			if (dirent.isDirectory()) {
				lines.push(`d:${rel}`);
				walk(abs, rel);
			} else if (dirent.isFile()) {
				lines.push(`f:${rel}:${sha256(fs.readFileSync(abs))}`);
			}
		}
	};
	if (fs.existsSync(rootDir)) walk(rootDir, "");
	return lines.sort().join("\n");
}

async function snapshotLibraryProfile(incomingDir: string): Promise<string> {
	const snap = await createBackupSnapshotV2Async({ dataDir: incomingDir, reason: "manual", includeLibrary: true });
	return path.join(incomingDir, ".backups", `${snap.id}.tar.gz`);
}

function catalogById(dataDir: string): Map<string, LibraryEntry> {
	const catalog = readLibraryCatalogRaw(dataDir);
	return new Map(catalog.entries.map((entry) => [entry.id, entry]));
}

describe("T5 — Study-Library-Merge applies the full planLibraryRestore() plan", () => {
	it("applies newer name, folder move, newer bytes and target-only descendants, idempotently", async () => {
		const root = makeTempDir("case-a-");
		const targetDir = path.join(root, "target");
		const incomingDir = path.join(root, "incoming");

		const folderId = "lib_d_movedfolder000000000000";
		const updatedFileId = "lib_f_updatedfile0000000000000";
		const keptFileId = "lib_f_keptfile0000000000000000";

		writeLibraryProfile(
			targetDir,
			[
				folderEntry(folderId, "oldfolder", TARGET_UPDATED_AT),
				fileEntry(updatedFileId, folderId, "oldfolder/note.txt", "OLD TARGET BYTES", TARGET_UPDATED_AT),
				fileEntry(keptFileId, folderId, "oldfolder/keep.txt", "KEEP TARGET BYTES", TARGET_UPDATED_AT),
			],
			{ "oldfolder/note.txt": "OLD TARGET BYTES", "oldfolder/keep.txt": "KEEP TARGET BYTES" },
			TARGET_UPDATED_AT,
		);

		writeLibraryProfile(
			incomingDir,
			[
				folderEntry(folderId, "newfolder", INCOMING_UPDATED_AT),
				fileEntry(updatedFileId, folderId, "newfolder/renamed.txt", "NEW INCOMING BYTES", INCOMING_UPDATED_AT),
			],
			{ "newfolder/renamed.txt": "NEW INCOMING BYTES" },
			INCOMING_UPDATED_AT,
		);

		const archivePath = await snapshotLibraryProfile(incomingDir);

		const beforeDryRun = treeDigest(targetDir);
		const dry = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir,
			mode: "merge",
			dryRun: true,
			safetyReason: "pre-restore",
		});
		assert.equal(dry.mode, "merge");
		assert.equal(dry.dryRun, true);
		assert.equal(dry.bytesWritten, 0);
		assert.equal(treeDigest(targetDir), beforeDryRun, "dry-run must not modify or create anything in the live target");

		await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});

		const catalog = catalogById(targetDir);
		const movedFolder = catalog.get(folderId);
		const updatedFile = catalog.get(updatedFileId);
		const keptFile = catalog.get(keptFileId);
		assert.ok(movedFolder, "existing folder id must survive");
		assert.equal(movedFolder.relPath, "newfolder");
		assert.equal(movedFolder.name, "newfolder");
		assert.ok(updatedFile, "existing file id must survive");
		assert.equal(updatedFile.relPath, "newfolder/renamed.txt");
		assert.equal(updatedFile.name, "renamed.txt");
		assert.ok(keptFile, "target-only descendant must move with its folder");
		assert.equal(keptFile.relPath, "newfolder/keep.txt");

		const filesRoot = path.join(targetDir, "library", "files");
		const newBytes = fs.readFileSync(path.join(filesRoot, "newfolder", "renamed.txt"));
		assert.equal(newBytes.toString("utf8"), "NEW INCOMING BYTES");
		assert.equal(sha256(newBytes), updatedFile.sha256);
		assert.equal(newBytes.length, updatedFile.sizeBytes);
		assert.equal(fs.readFileSync(path.join(filesRoot, "newfolder", "keep.txt"), "utf8"), "KEEP TARGET BYTES");
		assert.equal(fs.existsSync(path.join(filesRoot, "oldfolder")), false, "unselected old paths must not remain");

		// Same archive again: identical logical library state, no duplicates and no "(restored)" suffixes.
		await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		const catalogAgain = catalogById(targetDir);
		assert.equal(catalogAgain.size, catalog.size);
		const logical = (map: Map<string, LibraryEntry>) =>
			[...map.values()]
				.map((entry) =>
					entry.kind === "folder"
						? `${entry.id}|${entry.relPath}`
						: `${entry.id}|${entry.relPath}|${entry.sha256}|${entry.sizeBytes}`,
				)
				.sort()
				.join("\n");
		assert.equal(logical(catalogAgain), logical(catalog));
		assert.equal(fs.readFileSync(path.join(filesRoot, "newfolder", "renamed.txt"), "utf8"), "NEW INCOMING BYTES");
		assert.equal(fs.existsSync(path.join(filesRoot, "oldfolder")), false);
		for (const entry of catalogAgain.values()) {
			assert.equal(entry.relPath.includes("(restored"), false, `unexpected rename: ${entry.relPath}`);
		}
	});

	it("resolves two different ids with the same target path deterministically and losslessly", async () => {
		const root = makeTempDir("case-b-");
		const targetDir = path.join(root, "target");
		const incomingDir = path.join(root, "incoming");

		const targetId = "lib_f_targetshared00000000000";
		const incomingId = "lib_f_incomingshared00000000";

		writeLibraryProfile(
			targetDir,
			[fileEntry(targetId, null, "shared.txt", "TARGET SHARED", TARGET_UPDATED_AT)],
			{ "shared.txt": "TARGET SHARED" },
			TARGET_UPDATED_AT,
		);
		writeLibraryProfile(
			incomingDir,
			[fileEntry(incomingId, null, "shared.txt", "INCOMING SHARED", INCOMING_UPDATED_AT)],
			{ "shared.txt": "INCOMING SHARED" },
			INCOMING_UPDATED_AT,
		);

		const archivePath = await snapshotLibraryProfile(incomingDir);
		await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});

		const catalog = catalogById(targetDir);
		const targetEntry = catalog.get(targetId);
		const incomingEntry = catalog.get(incomingId);
		assert.ok(targetEntry, "existing target id must survive");
		assert.ok(incomingEntry, "colliding incoming id must not be dropped");
		assert.equal(targetEntry.relPath, "shared.txt");
		assert.equal(incomingEntry.relPath, "shared (restored).txt");
		assert.notEqual(targetEntry.id, incomingEntry.id);

		const filesRoot = path.join(targetDir, "library", "files");
		assert.equal(fs.readFileSync(path.join(filesRoot, "shared.txt"), "utf8"), "TARGET SHARED");
		assert.equal(fs.readFileSync(path.join(filesRoot, "shared (restored).txt"), "utf8"), "INCOMING SHARED");
		assert.equal(sha256(fs.readFileSync(path.join(filesRoot, "shared.txt"))), targetEntry.sha256);
		assert.equal(sha256(fs.readFileSync(path.join(filesRoot, "shared (restored).txt"))), incomingEntry.sha256);

		await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		const catalogAgain = catalogById(targetDir);
		assert.equal(catalogAgain.size, 2);
		assert.equal(catalogAgain.get(targetId)?.relPath, "shared.txt");
		assert.equal(catalogAgain.get(incomingId)?.relPath, "shared (restored).txt");
		assert.equal(fs.readFileSync(path.join(filesRoot, "shared (restored).txt"), "utf8"), "INCOMING SHARED");
		assert.equal(fs.existsSync(path.join(filesRoot, "shared (restored) (restored).txt")), false);
	});

	it("leaves the live library untouched when the plan is rejected", async () => {
		const root = makeTempDir("case-c-");
		const targetDir = path.join(root, "target");
		const incomingDir = path.join(root, "incoming");

		const largeTarget = "T".repeat(600 * 1024);
		const largeIncoming = "I".repeat(600 * 1024);
		writeLibraryProfile(
			targetDir,
			[fileEntry("lib_f_rejectedtarget000000000", null, "keep.txt", largeTarget, TARGET_UPDATED_AT)],
			{ "keep.txt": largeTarget },
			TARGET_UPDATED_AT,
		);
		writeLibraryProfile(
			incomingDir,
			[fileEntry("lib_f_rejectedincoming000000", null, "extra.txt", largeIncoming, INCOMING_UPDATED_AT)],
			{ "extra.txt": largeIncoming },
			INCOMING_UPDATED_AT,
		);

		const archivePath = await snapshotLibraryProfile(incomingDir);
		const libraryRoot = path.join(targetDir, "library");
		const before = treeDigest(libraryRoot);
		process.env.LH_LIBRARY_QUOTA_BYTES = String(1024 * 1024);
		try {
			await assert.rejects(
				restoreFromArchiveSourceV2Async({
					source: archivePath,
					targetDir,
					mode: "merge",
					dryRun: false,
					safetyReason: "pre-restore",
				}),
				/exceed the Study Library storage quota/,
			);
		} finally {
			delete process.env.LH_LIBRARY_QUOTA_BYTES;
		}
		assert.equal(treeDigest(libraryRoot), before, "rejected plan must leave the live library byte-identical");
		assert.deepEqual(
			fs.readdirSync(targetDir).filter((name) => name.startsWith(".restore-")),
			[],
			"rejected plan must not leave staging/rollback directories behind",
		);
	});
});
