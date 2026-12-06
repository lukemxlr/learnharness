import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { extractTarGzToDir, packTarGz, writeTarGzFile } from "../src/server/backup-archive.ts";
import {
	createBackupSnapshotV2,
	createBackupSnapshotV2Async,
	importBackupArchiveV2Async,
	recoverInterruptedBackupRestoreV2,
	restoreBackupSnapshotV2Async,
	restoreFromArchiveSourceV2Async,
} from "../src/server/backups-v2.ts";
import { reconcileLibraryCatalog } from "../src/server/library.ts";
import { createSqliteChatStore } from "../src/store/sqlite/chats.ts";
import { bootstrapProfileStorage } from "../src/server/profile-bootstrap.ts";
import { closeAppDb, resolveAppDbPath, verifyDbIntegrity } from "../src/store/sqlite/db.ts";
import { releaseAllProfileLocks } from "../src/store/sqlite/profile-lock.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

const bootstrappedDirs = new Set<string>();

function ensureProfileBootstrapped(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) result.lease.release();
	bootstrappedDirs.add(dir);
}

function openChatStore(dir: string) {
	ensureProfileBootstrapped(dir);
	return createSqliteChatStore(dir);
}

function makeEnospcError(syscall = "write", filePath?: string): NodeJS.ErrnoException {
	const err = new Error(`ENOSPC: no space left on device, ${syscall}${filePath ? ` '${filePath}'` : ""}`) as NodeJS.ErrnoException;
	err.code = "ENOSPC";
	err.errno = -28;
	err.syscall = syscall;
	if (filePath) err.path = filePath;
	return err;
}

function sha256File(filePath: string): string {
	const hash = createHash("sha256");
	const buf = Buffer.allocUnsafe(64 * 1024);
	const fd = fs.openSync(filePath, "r");
	try {
		for (;;) {
			const n = fs.readSync(fd, buf, 0, buf.length, null);
			if (n <= 0) break;
			hash.update(n === buf.length ? buf : buf.subarray(0, n));
		}
	} finally {
		fs.closeSync(fd);
	}
	return hash.digest("hex");
}

function writePatternPdf(filePath: string, sizeBytes: number, seedByte: number): string {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const header = Buffer.from(`%PDF-1.4\n%seed-${seedByte}\n`, "ascii");
	const block = Buffer.alloc(1024 * 1024, seedByte & 0xff);
	const hash = createHash("sha256");
	const fd = fs.openSync(filePath, "w");
	try {
		fs.writeSync(fd, header);
		hash.update(header);
		let remaining = sizeBytes - header.length;
		let seq = 0;
		while (remaining > 0) {
			const take = Math.min(block.length, remaining);
			block[0] = (seedByte + seq) & 0xff;
			const slice = take === block.length ? block : block.subarray(0, take);
			fs.writeSync(fd, slice);
			hash.update(slice);
			remaining -= take;
			seq++;
		}
	} finally {
		fs.closeSync(fd);
	}
	return hash.digest("hex");
}

function seedAttachmentPdf(dataDir: string, filename: string, sizeBytes: number, seedByte: number): string {
	const tmpFile = path.join(dataDir, `.seed-${seedByte}-${filename}`);
	const id = writePatternPdf(tmpFile, sizeBytes, seedByte);
	const attDir = path.join(dataDir, "attachments", id);
	fs.mkdirSync(attDir, { recursive: true });
	const finalBin = path.join(attDir, filename);
	fs.renameSync(tmpFile, finalBin);
	fs.writeFileSync(
		path.join(dataDir, "attachments", `${id}.meta.json`),
		JSON.stringify(
			{
				id,
				filename,
				mimeType: "application/pdf",
				sizeBytes,
				createdAt: "2026-12-06T12:00:00.000Z",
			},
			null,
			"\t",
		),
		"utf8",
	);
	return id;
}

function seedProfileWithData(dataDir: string, label: string): { chatId: string; attId: string; libHash: string } {
	const chatStore = openChatStore(dataDir);
	const chat = chatStore.createChat(`Chat ${label}`);
	const attId = seedAttachmentPdf(dataDir, `${label}.pdf`, 2 * 1024 * 1024, label.charCodeAt(0));
	chatStore.saveMessages(chat.id, [
		{
			id: `msg_${label}`,
			role: "user",
			content: `See /api/attachments/${attId}`,
			timestamp: Date.parse("2026-12-06T12:00:00.000Z"),
		},
	]);
	closeAppDb(dataDir);

	fs.mkdirSync(path.join(dataDir, "graph"), { recursive: true });
	fs.writeFileSync(
		path.join(dataDir, "graph", "nodes.jsonl"),
		`${JSON.stringify({ id: `n_${label}`, statement: `Statement ${label}`, provenance: [{ source: label }] })}\n`,
		"utf8",
	);
	fs.writeFileSync(
		path.join(dataDir, "graph", "chains.jsonl"),
		`${JSON.stringify({ id: `c_${label}`, premises: [`n_${label}`], conclusion: `k_${label}`, provenance: [{ source: label }] })}\n`,
		"utf8",
	);
	fs.writeFileSync(
		path.join(dataDir, "graph", "sessions.jsonl"),
		`${JSON.stringify({ chatId: chat.id, foldedAt: "2026-12-06T12:00:00.000Z" })}\n`,
		"utf8",
	);
	fs.writeFileSync(
		path.join(dataDir, "graph", "coverage.jsonl"),
		`${JSON.stringify({ chatId: chat.id, fp: `fp_${label}`, foldedAt: "2026-12-06T12:00:00.000Z" })}\n`,
		"utf8",
	);
	fs.writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ marker: label }, null, "\t"), "utf8");

	const libFile = path.join(dataDir, "library", "files", `${label}-doc.pdf`);
	const libHash = writePatternPdf(libFile, 2 * 1024 * 1024, (label.charCodeAt(0) + 17) & 0xff);
	reconcileLibraryCatalog(dataDir);
	return { chatId: chat.id, attId, libHash };
}

after(() => {
	releaseAllProfileLocks();
	for (const dir of tempDirs) {
		try {
			closeAppDb(dir);
		} catch {
			/* ignore */
		}
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			/* ignore */
		}
	}
});

describe("T12 core: streaming export, 256 MiB merge/replace cap, JSONL streaming, manifest cap & ENOSPC", () => {
	it("streams learnharness.db, attachments, graph JSONL, and Study Library files without fs.readFileSync on export", () => {
		const dir = makeTempDir("lh-t12-stream-export-");
		const seeded = seedProfileWithData(dir, "export");

		const readPaths: string[] = [];
		const origReadFileSync = fs.readFileSync;
		(fs as { readFileSync: typeof fs.readFileSync }).readFileSync = ((
			filePath: fs.PathOrFileDescriptor,
			options?: unknown,
		) => {
			if (typeof filePath === "string") readPaths.push(filePath);
			return (origReadFileSync as (...args: unknown[]) => unknown).call(fs, filePath, options);
		}) as typeof fs.readFileSync;

		try {
			const snap = createBackupSnapshotV2({ dataDir: dir, reason: "manual", includeLibrary: true });
			assert.equal(snap.includesLibrary, true);
			assert.equal(snap.counts.chats, 1);
			assert.equal(snap.counts.attachments, 1);
			assert.equal(snap.counts.graphNodes, 1);
			assert.equal(snap.counts.graphChains, 1);
			assert.equal(snap.counts.libraryFiles, 1);
		} finally {
			(fs as { readFileSync: typeof fs.readFileSync }).readFileSync = origReadFileSync;
			closeAppDb(dir);
		}

		const normalized = readPaths.map((p) => p.replace(/\\/g, "/"));
		assert.equal(
			normalized.some((p) => p.includes(".snapshot-") && p.endsWith(".db")),
			false,
			`must not readFileSync SQLite snapshot during export: ${normalized.join(", ")}`,
		);
		assert.equal(
			normalized.some((p) => p.endsWith(`/${seeded.attId}/export.pdf`)),
			false,
			"must not readFileSync attachment binary during export",
		);
		assert.equal(
			normalized.some((p) => p.endsWith("/library/files/export-doc.pdf")),
			false,
			"must not readFileSync Study Library file during export",
		);
		assert.equal(
			normalized.some((p) => p.endsWith("/graph/nodes.jsonl") || p.endsWith("/graph/chains.jsonl")),
			false,
			"must not readFileSync graph JSONL during export counting",
		);
	});

	it("streams graph JSONL merges without fs.readFileSync and preserves exact merge semantics", async () => {
		const targetDir = makeTempDir("lh-t12-jsonl-target-");
		const sourceDir = makeTempDir("lh-t12-jsonl-source-");
		seedProfileWithData(targetDir, "A");
		seedProfileWithData(sourceDir, "B");

		// Add shared coverage key with newer foldedAt in source and shared node with new provenance
		fs.appendFileSync(
			path.join(targetDir, "graph", "coverage.jsonl"),
			`${JSON.stringify({ chatId: "shared_chat", fp: "fp_shared", foldedAt: "2026-12-01T00:00:00.000Z", v: "old" })}\n`,
			"utf8",
		);
		fs.appendFileSync(
			path.join(sourceDir, "graph", "coverage.jsonl"),
			`${JSON.stringify({ chatId: "shared_chat", fp: "fp_shared", foldedAt: "2026-12-05T00:00:00.000Z", v: "new" })}\n`,
			"utf8",
		);
		fs.appendFileSync(
			path.join(sourceDir, "graph", "nodes.jsonl"),
			`${JSON.stringify({ id: "n_A", statement: "Statement A", provenance: [{ source: "B-extra" }] })}\n`,
			"utf8",
		);

		const snapB = await createBackupSnapshotV2Async({ dataDir: sourceDir, reason: "manual", includeLibrary: false });
		const archiveB = path.join(sourceDir, ".backups", `${snapB.id}.tar.gz`);

		const readPaths: string[] = [];
		const origReadFileSync = fs.readFileSync;
		(fs as { readFileSync: typeof fs.readFileSync }).readFileSync = ((
			filePath: fs.PathOrFileDescriptor,
			options?: unknown,
		) => {
			if (typeof filePath === "string") readPaths.push(filePath);
			return (origReadFileSync as (...args: unknown[]) => unknown).call(fs, filePath, options);
		}) as typeof fs.readFileSync;

		try {
			const merged = await importBackupArchiveV2Async({
				source: archiveB,
				dataDir: targetDir,
				mode: "merge",
				dryRun: false,
			});
			assert.equal(merged.graphNodesAdded, 2);
			assert.equal(merged.graphChainsAdded, 1);
		} finally {
			(fs as { readFileSync: typeof fs.readFileSync }).readFileSync = origReadFileSync;
			closeAppDb(targetDir);
			closeAppDb(sourceDir);
		}

		const jsonlReads = readPaths
			.map((p) => p.replace(/\\/g, "/"))
			.filter((p) => /\/graph\/(nodes|chains|sessions|coverage)\.jsonl$/.test(p));
		assert.deepEqual(jsonlReads, [], `must not readFileSync graph JSONL files during merge: ${jsonlReads.join(", ")}`);

		const covLines = fs
			.readFileSync(path.join(targetDir, "graph", "coverage.jsonl"), "utf8")
			.trim()
			.split(/\r?\n/)
			.map((l) => JSON.parse(l) as Record<string, unknown>);
		const sharedCov = covLines.find((c) => c.chatId === "shared_chat" && c.fp === "fp_shared");
		assert.equal(sharedCov?.v, "new");
		const nodeLines = fs
			.readFileSync(path.join(targetDir, "graph", "nodes.jsonl"), "utf8")
			.trim()
			.split(/\r?\n/);
		assert.equal(nodeLines.length, 3);
	});

	it("rejects merges whose resulting core exceeds 256 MiB (dry-run & live, including untouched target core dirs) and accepts overlapping <= 256 MiB merges", async () => {
		const targetDir = makeTempDir("lh-t12-cap-target-");
		const sourceDir = makeTempDir("lh-t12-cap-source-");
		const chatTarget = openChatStore(targetDir).createChat("Target Core Chat");
		closeAppDb(targetDir);
		const chatSource = openChatStore(sourceDir).createChat("Source Core Chat");
		closeAppDb(sourceDir);

		// Target: 7 x 22 MiB = 154 MiB PDF attachments (valid <= 25 MiB each, total <= 256 MiB)
		const chunkSize = 22 * 1024 * 1024;
		for (let i = 0; i < 7; i++) {
			seedAttachmentPdf(targetDir, `target-${i}.pdf`, chunkSize, 10 + i);
		}
		// Source: 6 x 22 MiB = 132 MiB disjoint PDF attachments (total combined = 286 MiB > 256 MiB)
		for (let i = 0; i < 6; i++) {
			seedAttachmentPdf(sourceDir, `source-${i}.pdf`, chunkSize, 80 + i);
		}

		// Both individual profiles are exportable (<= 256 MiB each)
		const targetSnap = await createBackupSnapshotV2Async({ dataDir: targetDir, reason: "manual", includeLibrary: false });
		assert.ok((targetSnap.counts.coreBytes ?? 0) > 150 * 1024 * 1024);
		const sourceSnap = await createBackupSnapshotV2Async({ dataDir: sourceDir, reason: "manual", includeLibrary: false });
		assert.ok((sourceSnap.counts.coreBytes ?? 0) > 130 * 1024 * 1024);
		const sourceArchive = path.join(sourceDir, ".backups", `${sourceSnap.id}.tar.gz`);

		// 1. Dry-run merge must reject > 256 MiB combined core
		await assert.rejects(
			() => importBackupArchiveV2Async({ source: sourceArchive, dataDir: targetDir, mode: "merge", dryRun: true }),
			/256 MiB/i,
		);
		// 2. Live merge must reject > 256 MiB combined core BEFORE activation, leaving target intact
		await assert.rejects(
			() => importBackupArchiveV2Async({ source: sourceArchive, dataDir: targetDir, mode: "merge", dryRun: false }),
			/256 MiB/i,
		);
		assert.deepEqual(
			openChatStore(targetDir).listChats().map((c) => c.id),
			[chatTarget.id],
			"target DB must remain unchanged after rejected >256 MiB merge",
		);
		closeAppDb(targetDir);

		// 3. Untouched target core dir trap: incoming has NO attachments/, only 120 MiB in prompts/
		const promptOnlyDir = makeTempDir("lh-t12-cap-prompts-");
		openChatStore(promptOnlyDir).createChat("Prompts Only Chat");
		closeAppDb(promptOnlyDir);
		fs.mkdirSync(path.join(promptOnlyDir, "prompts"), { recursive: true });
		for (let i = 0; i < 6; i++) {
			fs.writeFileSync(path.join(promptOnlyDir, "prompts", `big-${i}.md`), Buffer.alloc(20 * 1024 * 1024, 0x41 + i));
		}
		const promptSnap = await createBackupSnapshotV2Async({ dataDir: promptOnlyDir, reason: "manual", includeLibrary: false });
		const promptArchive = path.join(promptOnlyDir, ".backups", `${promptSnap.id}.tar.gz`);

		await assert.rejects(
			() => importBackupArchiveV2Async({ source: promptArchive, dataDir: targetDir, mode: "merge", dryRun: true }),
			/256 MiB/i,
		);
		await assert.rejects(
			() => importBackupArchiveV2Async({ source: promptArchive, dataDir: targetDir, mode: "merge", dryRun: false }),
			/256 MiB/i,
		);

		// 4. Overlapping merge (merging targetSnap back into targetDir -> ~154 MiB <= 256 MiB) must succeed and remain backupable
		const targetArchive = path.join(targetDir, ".backups", `${targetSnap.id}.tar.gz`);
		const okMerge = await importBackupArchiveV2Async({
			source: targetArchive,
			dataDir: targetDir,
			mode: "merge",
			dryRun: false,
		});
		assert.equal(okMerge.mode, "merge");
		assert.equal(okMerge.dryRun, false);
		const postBackup = await createBackupSnapshotV2Async({ dataDir: targetDir, reason: "manual", includeLibrary: false });
		assert.ok((postBackup.counts.coreBytes ?? 0) <= 256 * 1024 * 1024);
		assert.equal(chatSource.id.length > 0, true);
		closeAppDb(targetDir);
		closeAppDb(sourceDir);
		closeAppDb(promptOnlyDir);
	});

	it("rejects replace-restore when archive core bytes exceed 256 MiB and rejects oversized backup-manifest.json", async () => {
		const targetDir = makeTempDir("lh-t12-replace-cap-target-");
		seedProfileWithData(targetDir, "R");

		// Oversized manifest (> 32 MiB)
		const oversizedManifestArchive = makeTempDir("lh-t12-big-manifest-");
		const manifestPath = path.join(oversizedManifestArchive, "manifest-archive.tar.gz");
		const bigPad = " ".repeat(33 * 1024 * 1024);
		const manifestBytes = Buffer.from(
			`{"formatVersion":2,"createdAt":"2026-12-06T00:00:00.000Z","sourceOs":"win32","reason":"manual","counts":{},"fileChecksums":{}${bigPad}}`,
			"utf8",
		);
		const dummyDb = path.join(oversizedManifestArchive, "learnharness.db");
		fs.copyFileSync(resolveAppDbPath(targetDir), dummyDb);
		writeTarGzFile(manifestPath, [
			{ path: "learnharness.db", diskPath: dummyDb },
			{ path: "backup-manifest.json", bytes: manifestBytes },
		]);
		await assert.rejects(
			() => importBackupArchiveV2Async({ source: manifestPath, dataDir: targetDir, mode: "replace", dryRun: true }),
			/manifest|size|limit/i,
		);

		// Oversized core (> 256 MiB in prompts/, 0 library) must be rejected on replace
		const bigPromptFile = path.join(oversizedManifestArchive, "huge.md");
		fs.writeFileSync(bigPromptFile, Buffer.alloc(65 * 1024 * 1024, 0x61));
		const oversizedCoreArchive = path.join(oversizedManifestArchive, "oversized-core.tar.gz");
		writeTarGzFile(oversizedCoreArchive, [
			{ path: "learnharness.db", diskPath: dummyDb },
			{ path: "prompts/p0.md", diskPath: bigPromptFile },
			{ path: "prompts/p1.md", diskPath: bigPromptFile },
			{ path: "prompts/p2.md", diskPath: bigPromptFile },
			{ path: "prompts/p3.md", diskPath: bigPromptFile },
		]);
		await assert.rejects(
			() => importBackupArchiveV2Async({ source: oversizedCoreArchive, dataDir: targetDir, mode: "replace", dryRun: true }),
			/256 MiB/i,
		);
		await assert.rejects(
			() => importBackupArchiveV2Async({ source: oversizedCoreArchive, dataDir: targetDir, mode: "replace", dryRun: false }),
			/256 MiB/i,
		);
		closeAppDb(targetDir);
	});

	it("fails cleanly with ENOSPC on pre-flight statfsSync budget check and leaves profile/backups untouched", async () => {
		const dir = makeTempDir("lh-t12-statfs-");
		seedProfileWithData(dir, "S");
		const snap = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual", includeLibrary: true });
		const archivePath = path.join(dir, ".backups", `${snap.id}.tar.gz`);

		const origStatfsSync = fs.statfsSync;
		(fs as { statfsSync: typeof fs.statfsSync }).statfsSync = (() => ({
			type: 0,
			bsize: 4096,
			frsize: 4096,
			blocks: 1000,
			bfree: 0,
			bavail: 0,
			files: 0,
			ffree: 0,
		})) as unknown as typeof fs.statfsSync;

		try {
			await assert.rejects(
				() => createBackupSnapshotV2Async({ dataDir: dir, reason: "manual", includeLibrary: false }),
				(err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOSPC",
			);
			await assert.rejects(
				() => importBackupArchiveV2Async({ source: archivePath, dataDir: dir, mode: "replace", dryRun: false }),
				(err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOSPC",
			);
			await assert.rejects(
				() => importBackupArchiveV2Async({ source: archivePath, dataDir: dir, mode: "merge", dryRun: false }),
				(err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOSPC",
			);
		} finally {
			(fs as { statfsSync: typeof fs.statfsSync }).statfsSync = origStatfsSync;
			closeAppDb(dir);
		}

		assert.deepEqual(
			fs.readdirSync(dir).filter((n) => n.startsWith(".restore-")),
			[],
			"no leftover restore dirs after ENOSPC pre-flight rejection",
		);
		assert.deepEqual(
			fs.readdirSync(path.join(dir, ".backups")).filter((n) => n.includes(".tmp-") || n.startsWith(".snapshot-")),
			[],
			"no leftover temp files in .backups after ENOSPC pre-flight rejection",
		);
	});

	it("recovers cleanly from ENOSPC before swap, during pre_db_swap/db_swapped journal transition, and after DB swap (merge & replace)", async () => {
		const targetDir = makeTempDir("lh-t12-enospc-target-");
		const sourceDir = makeTempDir("lh-t12-enospc-source-");
		const targetSeed = seedProfileWithData(targetDir, "T");
		seedProfileWithData(sourceDir, "U");
		const snapSource = await createBackupSnapshotV2Async({ dataDir: sourceDir, reason: "manual", includeLibrary: true });
		const archiveSource = path.join(sourceDir, ".backups", `${snapSource.id}.tar.gz`);

		const expectedSettings = fs.readFileSync(path.join(targetDir, "settings.json"), "utf8");
		const expectedLibPath = path.join(targetDir, "library", "files", "T-doc.pdf");
		const expectedLibSha = sha256File(expectedLibPath);

		const assertTargetUnchanged = (context: string) => {
			assert.equal(verifyDbIntegrity(resolveAppDbPath(targetDir)).ok, true, `${context}: DB integrity`);
			const chatStore = openChatStore(targetDir);
			assert.deepEqual(
				chatStore.listChats().map((c) => ({ id: c.id, title: c.title })),
				[{ id: targetSeed.chatId, title: "Chat T" }],
				`${context}: chat list unchanged`,
			);
			assert.equal(
				chatStore.getChat(targetSeed.chatId)?.messages[0]?.content,
				`See /api/attachments/${targetSeed.attId}`,
				`${context}: chat message unchanged`,
			);
			closeAppDb(targetDir);
			assert.equal(fs.readFileSync(path.join(targetDir, "settings.json"), "utf8"), expectedSettings, `${context}: settings unchanged`);
			assert.equal(sha256File(expectedLibPath), expectedLibSha, `${context}: library unchanged`);
			assert.deepEqual(
				fs.readdirSync(targetDir).filter((n) => n.startsWith(".restore-")),
				[],
				`${context}: zero .restore-* leftovers`,
			);
		};

		// 1. ENOSPC during archive extraction (before swap)
		const origWriteSync = fs.writeSync;
		let writeHits = 0;
		(fs as { writeSync: typeof fs.writeSync }).writeSync = ((...args: unknown[]) => {
			writeHits++;
			if (writeHits === 3) throw makeEnospcError("write");
			return (origWriteSync as (...a: unknown[]) => unknown).apply(fs, args);
		}) as typeof fs.writeSync;
		try {
			await assert.rejects(
				() => importBackupArchiveV2Async({ source: archiveSource, dataDir: targetDir, mode: "replace", dryRun: false }),
				(err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOSPC",
			);
		} finally {
			(fs as { writeSync: typeof fs.writeSync }).writeSync = origWriteSync;
		}
		assertTargetUnchanged("ENOSPC during extraction");

		// 2. ENOSPC on db_swapped journal transition write (AFTER originals were detached into rollbackDir!) for BOTH merge and replace
		for (const mode of ["merge", "replace"] as const) {
			const origWriteFileSync = fs.writeFileSync;
			let sawPreDbSwap = false;
			(fs as { writeFileSync: typeof fs.writeFileSync }).writeFileSync = ((
				file: fs.PathOrFileDescriptor,
				data: unknown,
				options?: unknown,
			) => {
				if (typeof data === "string" && data.includes('"phase":"pre_db_swap"')) {
					sawPreDbSwap = true;
				} else if (sawPreDbSwap && typeof data === "string" && data.includes('"phase":"db_swapped"')) {
					throw makeEnospcError("write", ".replace-journal.json");
				}
				return (origWriteFileSync as (...a: unknown[]) => unknown).call(fs, file, data, options);
			}) as typeof fs.writeFileSync;

			try {
				await assert.rejects(
					() => importBackupArchiveV2Async({ source: archiveSource, dataDir: targetDir, mode, dryRun: false }),
					(err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOSPC",
				);
				assert.equal(sawPreDbSwap, true, `${mode}: must have reached pre_db_swap before ENOSPC`);
			} finally {
				(fs as { writeFileSync: typeof fs.writeFileSync }).writeFileSync = origWriteFileSync;
			}
			assertTargetUnchanged(`ENOSPC on db_swapped journal (${mode})`);
		}

		// 3. ENOSPC after DB swap (inside Phase 2b) for BOTH merge and replace
		for (const mode of ["merge", "replace"] as const) {
			await assert.rejects(
				() =>
					importBackupArchiveV2Async({
						source: archiveSource,
						dataDir: targetDir,
						mode,
						dryRun: false,
						onAfterDbSwapForTest: () => {
							throw makeEnospcError("rename", "after-db-swap");
						},
					}),
				(err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOSPC",
			);
			assertTargetUnchanged(`ENOSPC after DB swap (${mode})`);
		}

		// 4. Orphan cleanup in recoverInterruptedBackupRestoreV2 after abrupt ENOSPC crash
		const orphanStage = path.join(targetDir, ".restore-stage-11111111-1111-4111-8111-111111111111");
		const orphanEmptyRollback = path.join(targetDir, ".restore-rollback-22222222-2222-4222-8222-222222222222");
		const orphanSnap = path.join(targetDir, ".backups", ".snapshot-33333333-3333-4333-8333-333333333333.db");
		const orphanTmpTar = path.join(targetDir, ".backups", "manual_20261206T000000Z_abc123.tar.gz.tmp-44444444-4444-4444-8444-444444444444");
		fs.mkdirSync(orphanStage, { recursive: true });
		fs.writeFileSync(path.join(orphanStage, "partial.bin"), "partial");
		fs.mkdirSync(orphanEmptyRollback, { recursive: true });
		fs.mkdirSync(path.join(targetDir, ".backups"), { recursive: true });
		fs.writeFileSync(orphanSnap, "partial-db");
		fs.writeFileSync(orphanTmpTar, "partial-tar");

		recoverInterruptedBackupRestoreV2(targetDir);
		assert.equal(fs.existsSync(orphanStage), false, "recovery must clean orphaned .restore-stage-*");
		assert.equal(fs.existsSync(orphanEmptyRollback), false, "recovery must clean orphaned empty .restore-rollback-*");
		assert.equal(fs.existsSync(orphanSnap), false, "recovery must clean orphaned .backups/.snapshot-*");
		assert.equal(fs.existsSync(orphanTmpTar), false, "recovery must clean orphaned .backups/*.tmp-*");
		assertTargetUnchanged("orphan cleanup recovery");

		// 5. Defensive guard: NEVER delete an unjournaled .restore-rollback-* containing learnharness.db when live DB is missing
		const dangerDir = makeTempDir("lh-t12-orphan-guard-");
		const dangerRollback = path.join(dangerDir, ".restore-rollback-55555555-5555-4555-8555-555555555555");
		fs.mkdirSync(dangerRollback, { recursive: true });
		fs.copyFileSync(resolveAppDbPath(targetDir), path.join(dangerRollback, "learnharness.db"));
		assert.throws(() => recoverInterruptedBackupRestoreV2(dangerDir), /rollback|learnharness\.db|journal/i);
		assert.equal(
			fs.existsSync(path.join(dangerRollback, "learnharness.db")),
			true,
			"must never delete sole learnharness.db in unjournaled rollback dir on suspicion",
		);

		// Keep restoreBackupSnapshotV2Async & packTarGz referenced as clean smoke
		const validSnap = await createBackupSnapshotV2Async({ dataDir: targetDir, reason: "manual", includeLibrary: false });
		const preview = await restoreBackupSnapshotV2Async({ id: validSnap.id, dataDir: targetDir, mode: "replace", dryRun: true });
		assert.equal(preview.dryRun, true);
		assert.ok(packTarGz([{ path: "settings.json", bytes: Buffer.from("{}") }]).length > 0);
		closeAppDb(targetDir);
		closeAppDb(sourceDir);
	});
});

describe("T12 external review blockers (1-6)", () => {
	it("Blocker 1: propagates ENOSPC from graph JSONL write/open callbacks instead of silently dropping nodes", async () => {
		const targetDir = makeTempDir("lh-t12-b1-target-");
		const sourceDir = makeTempDir("lh-t12-b1-source-");
		seedProfileWithData(targetDir, "B1T");
		seedProfileWithData(sourceDir, "B1S");
		const snapS = await createBackupSnapshotV2Async({ dataDir: sourceDir, reason: "manual", includeLibrary: false });
		const archiveS = path.join(sourceDir, ".backups", `${snapS.id}.tar.gz`);
		const originalNodes = fs.readFileSync(path.join(targetDir, "graph", "nodes.jsonl"), "utf8");

		// Case 1a: ENOSPC while copying existing node line into temp JSONL file
		const origWriteSync = fs.writeSync;
		let injectedWrite = false;
		(fs as { writeSync: typeof fs.writeSync }).writeSync = ((...args: unknown[]) => {
			const payloadText = typeof args[1] === "string"
				? args[1]
				: Buffer.isBuffer(args[1])
					? args[1].toString("utf8")
					: "";
			if (!injectedWrite && payloadText.includes('"id":"n_B1T"')) {
				injectedWrite = true;
				throw makeEnospcError("write", "nodes.jsonl.tmp");
			}
			return (origWriteSync as (...a: unknown[]) => unknown).apply(fs, args);
		}) as typeof fs.writeSync;
		try {
			await assert.rejects(
				() => importBackupArchiveV2Async({ source: archiveS, dataDir: targetDir, mode: "merge", dryRun: false }),
				(err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOSPC",
			);
			assert.equal(injectedWrite, true, "must have hit injected write ENOSPC");
		} finally {
			(fs as { writeSync: typeof fs.writeSync }).writeSync = origWriteSync;
		}
		assert.equal(fs.readFileSync(path.join(targetDir, "graph", "nodes.jsonl"), "utf8"), originalNodes);

		// Case 1b: ENOSPC when opening the temp JSONL file during merge
		const origOpenSync = fs.openSync;
		let injectedOpen = false;
		(fs as { openSync: typeof fs.openSync }).openSync = ((...args: unknown[]) => {
			if (!injectedOpen && typeof args[0] === "string" && args[0].includes("nodes.jsonl.tmp-")) {
				injectedOpen = true;
				throw makeEnospcError("open", args[0]);
			}
			return (origOpenSync as (...a: unknown[]) => unknown).apply(fs, args);
		}) as typeof fs.openSync;
		try {
			await assert.rejects(
				() => importBackupArchiveV2Async({ source: archiveS, dataDir: targetDir, mode: "merge", dryRun: false }),
				(err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOSPC",
			);
			assert.equal(injectedOpen, true, "must have hit injected open ENOSPC");
		} finally {
			(fs as { openSync: typeof fs.openSync }).openSync = origOpenSync;
		}
		assert.equal(fs.readFileSync(path.join(targetDir, "graph", "nodes.jsonl"), "utf8"), originalNodes);
		closeAppDb(targetDir);
		closeAppDb(sourceDir);
	});

	it("Blocker 2: refuses to delete non-empty unjournaled rollback dir when live DB exists but graph/ original is only in rollback, and cleans committed marker", () => {
		const dir = makeTempDir("lh-t12-b2-");
		seedProfileWithData(dir, "B2");
		// Simulate contradictory unjournaled rollback dir holding sole graph/ while live DB exists
		const rollbackDir = path.join(dir, ".restore-rollback-66666666-6666-4666-8666-666666666666");
		const stageDir = path.join(dir, ".restore-stage-66666666-6666-4666-8666-666666666666");
		fs.mkdirSync(rollbackDir, { recursive: true });
		fs.mkdirSync(stageDir, { recursive: true });
		fs.renameSync(path.join(dir, "graph"), path.join(rollbackDir, "graph"));

		assert.throws(
			() => recoverInterruptedBackupRestoreV2(dir),
			/contradictory|rollback|journal/i,
			"must refuse to delete non-empty unjournaled rollback dir without commit marker",
		);
		assert.equal(fs.existsSync(path.join(rollbackDir, "graph", "nodes.jsonl")), true, "sole graph original must survive");
		assert.equal(fs.existsSync(stageDir), true, "staging dir must not be deleted before rollback guard passes");

		// When an explicit post-commit marker `.restore-committed` is present, recovery cleans both dirs cleanly
		fs.writeFileSync(path.join(rollbackDir, ".restore-committed"), '{"committed":true}', "utf8");
		recoverInterruptedBackupRestoreV2(dir);
		assert.equal(fs.existsSync(rollbackDir), false, "committed rollback dir must be cleaned");
		assert.equal(fs.existsSync(stageDir), false, "committed staging dir must be cleaned");
		closeAppDb(dir);
	});

	it("Blocker 3: handles partial fs.writeSync during TAR extraction without activating truncated files", async () => {
		const dir = makeTempDir("lh-t12-b3-");
		const payload = Buffer.from("0123456789abcdefghijklmnop", "utf8"); // 26 bytes
		const archive = packTarGz([{ path: "prompts/partial.md", bytes: payload }]);
		const destRetry = path.join(dir, "dest-retry");

		// Case 3a: short write of 7 bytes followed by normal remainder must write all 26 bytes
		const origWriteSync = fs.writeSync;
		let shortenedOnce = false;
		(fs as { writeSync: typeof fs.writeSync }).writeSync = ((...args: unknown[]) => {
			const [fd, buffer, offset, length, position] = args;
			if (!shortenedOnce && Buffer.isBuffer(buffer) && ((typeof length === "number" ? length : buffer.length) === 26)) {
				shortenedOnce = true;
				return origWriteSync(
					fd as number,
					buffer,
					typeof offset === "number" ? offset : 0,
					7,
					typeof position === "number" ? position : null,
				);
			}
			return (origWriteSync as (...a: unknown[]) => number).apply(fs, args);
		}) as typeof fs.writeSync;
		try {
			const staged = await extractTarGzToDir(archive, destRetry);
			assert.equal(shortenedOnce, true);
			assert.equal(staged.length, 1);
			assert.deepEqual(fs.readFileSync(path.join(destRetry, "prompts", "partial.md")), payload);
		} finally {
			(fs as { writeSync: typeof fs.writeSync }).writeSync = origWriteSync;
		}

		// Case 3b: 0-byte write must fail cleanly instead of activating a truncated file
		const destZero = path.join(dir, "dest-zero");
		(fs as { writeSync: typeof fs.writeSync }).writeSync = (() => 0) as unknown as typeof fs.writeSync;
		try {
			await assert.rejects(() => extractTarGzToDir(archive, destZero), /short write|truncated|write/i);
		} finally {
			(fs as { writeSync: typeof fs.writeSync }).writeSync = origWriteSync;
		}
	});

	it("Blocker 4: dry-run and live merge agree on core cap when target keeps plain.json metadata for a SHA-256 shared with incoming notes.extracted.json", async () => {
		const targetDir = makeTempDir("lh-t12-b4-target-");
		const sourceDir = makeTempDir("lh-t12-b4-source-");
		openChatStore(targetDir).createChat("B4 Target");
		closeAppDb(targetDir);
		openChatStore(sourceDir).createChat("B4 Source");
		closeAppDb(sourceDir);

		// Shared 8 MiB JSON payload (<= 10 MiB text attachment cap): target stores as plain.json, source as notes.extracted.json
		const payload = Buffer.alloc(8 * 1024 * 1024, 0x20);
		payload.write('{"k":"', 0, "utf8");
		payload.write('"}', payload.length - 2, "utf8");
		const sharedId = createHash("sha256").update(payload).digest("hex");

		// Target has shared plain.json (8 MiB) + 244 MiB of prompts = ~252 MiB <= 256 MiB
		fs.mkdirSync(path.join(targetDir, "attachments", sharedId), { recursive: true });
		fs.writeFileSync(path.join(targetDir, "attachments", sharedId, "plain.json"), payload);
		fs.writeFileSync(
			path.join(targetDir, "attachments", `${sharedId}.meta.json`),
			JSON.stringify({
				id: sharedId,
				filename: "plain.json",
				mimeType: "application/json",
				sizeBytes: payload.length,
				createdAt: "2026-12-06T12:00:00.000Z",
			}),
			"utf8",
		);
		fs.mkdirSync(path.join(targetDir, "prompts"), { recursive: true });
		for (let i = 0; i < 10; i++) {
			fs.writeFileSync(path.join(targetDir, "prompts", `pad-${i}.md`), Buffer.alloc(24 * 1024 * 1024, 0x61 + i));
		}
		fs.writeFileSync(path.join(targetDir, "prompts", "pad-extra.md"), Buffer.alloc(4 * 1024 * 1024, 0x70));

		// Source has same SHA-256 stored as canonical notes.extracted.json (8 MiB); if mistakenly counted in dry-run, 252 + 8 = 260 MiB > 256 MiB!
		fs.mkdirSync(path.join(sourceDir, "attachments", sharedId), { recursive: true });
		fs.writeFileSync(path.join(sourceDir, "attachments", sharedId, "notes.extracted.json"), payload);
		fs.writeFileSync(
			path.join(sourceDir, "attachments", `${sharedId}.meta.json`),
			JSON.stringify({
				id: sharedId,
				filename: "notes.extracted.json",
				mimeType: "application/json",
				sizeBytes: payload.length,
				createdAt: "2026-12-06T12:00:00.000Z",
			}),
			"utf8",
		);

		const snapS = await createBackupSnapshotV2Async({ dataDir: sourceDir, reason: "manual", includeLibrary: false });
		const archiveS = path.join(sourceDir, ".backups", `${snapS.id}.tar.gz`);

		// Both dry-run AND live merge must agree and ACCEPT, and post-merge backup must succeed!
		const dryPreview = await importBackupArchiveV2Async({ source: archiveS, dataDir: targetDir, mode: "merge", dryRun: true });
		assert.equal(dryPreview.dryRun, true);
		const liveRes = await importBackupArchiveV2Async({ source: archiveS, dataDir: targetDir, mode: "merge", dryRun: false });
		assert.equal(liveRes.dryRun, false);
		const postSnap = await createBackupSnapshotV2Async({ dataDir: targetDir, reason: "manual", includeLibrary: false });
		assert.ok((postSnap.counts.coreBytes ?? 0) <= 256 * 1024 * 1024);
		closeAppDb(targetDir);
		closeAppDb(sourceDir);
	});

	it("Blocker 5: replace enforces the 256 MiB core cap AFTER settings.json sanitization/formatting (dry-run & live)", async () => {
		const targetDir = makeTempDir("lh-t12-b5-target-");
		const workDir = makeTempDir("lh-t12-b5-work-");
		openChatStore(targetDir).createChat("B5 Target");
		closeAppDb(targetDir);

		const dbPath = path.join(workDir, "learnharness.db");
		fs.copyFileSync(resolveAppDbPath(targetDir), dbPath);
		const dbSize = fs.statSync(dbPath).size;

		// Compact valid settings.json whose sanitized pretty-printed version is larger (+>5 bytes)
		const compactSettings = Buffer.from('{"version":1,"theme":"dark"}', "utf8");
		const maxCore = 256 * 1024 * 1024;
		const remainingForPrompts = maxCore - dbSize - compactSettings.length;
		assert.ok(remainingForPrompts > 0);
		const p0Size = Math.floor(remainingForPrompts / 2);
		const p1Size = remainingForPrompts - p0Size;
		const p0Path = path.join(workDir, "p0.md");
		const p1Path = path.join(workDir, "p1.md");
		fs.writeFileSync(p0Path, Buffer.alloc(p0Size, 0x61));
		fs.writeFileSync(p1Path, Buffer.alloc(p1Size, 0x62));
		// Total raw core bytes in archive === EXACTLY 268,435,456 (256 MiB)
		assert.equal(dbSize + compactSettings.length + p0Size + p1Size, maxCore);

		const archivePath = path.join(workDir, "exact-256mib.tar.gz");
		writeTarGzFile(archivePath, [
			{ path: "learnharness.db", diskPath: dbPath },
			{ path: "settings.json", bytes: compactSettings },
			{ path: "prompts/p0.md", diskPath: p0Path },
			{ path: "prompts/p1.md", diskPath: p1Path },
		]);

		// Because sanitizing/formatting settings.json grows core > 256 MiB, BOTH dry-run and live replace must reject!
		await assert.rejects(
			() => importBackupArchiveV2Async({ source: archivePath, dataDir: targetDir, mode: "replace", dryRun: true }),
			/256 MiB/i,
		);
		await assert.rejects(
			() => importBackupArchiveV2Async({ source: archivePath, dataDir: targetDir, mode: "replace", dryRun: false }),
			/256 MiB/i,
		);
		closeAppDb(targetDir);
	});

	it("Blocker 6: merges a ~250 MiB (~1.5M-row) coverage.jsonl in a separate process well under 640 MiB peak RSS and preserves key order", async () => {
		const targetDir = makeTempDir("lh-t12-b6-target-");
		const workDir = makeTempDir("lh-t12-b6-work-");
		openChatStore(targetDir).createChat("B6 Target");
		closeAppDb(targetDir);

		// Target has 2 existing keys so we also verify updated key stays BEFORE unchanged key (exact JS Map order parity!)
		fs.mkdirSync(path.join(targetDir, "graph"), { recursive: true });
		fs.writeFileSync(
			path.join(targetDir, "graph", "coverage.jsonl"),
			[
				JSON.stringify({ chatId: "ord_first", fp: "fp_1", foldedAt: "2026-12-01T00:00:00.000Z", tag: "old" }),
				JSON.stringify({ chatId: "ord_second", fp: "fp_2", foldedAt: "2026-12-01T00:00:00.000Z", tag: "keep" }),
			].join("\n") + "\n",
			"utf8",
		);

		// Build a real ~248 MiB incoming graph/coverage.jsonl (~1,500,000 rows, each ~172 bytes) + update ord_first
		const incCovPath = path.join(workDir, "coverage.jsonl");
		const fd = fs.openSync(incCovPath, "w");
		const rowCount = 1_500_000;
		try {
			fs.writeSync(
				fd,
				`${JSON.stringify({ chatId: "ord_first", fp: "fp_1", foldedAt: "2026-12-05T00:00:00.000Z", tag: "updated" })}\n`,
				undefined,
				"utf8",
			);
			const batch: string[] = [];
			const pad = "x".repeat(88);
			for (let i = 0; i < rowCount; i++) {
				batch.push(`{"chatId":"c_${i}","fp":"f_${i}","foldedAt":"2026-12-06T00:00:00.000Z","p":"${pad}"}\n`);
				if (batch.length === 5000) {
					fs.writeSync(fd, batch.join(""), undefined, "utf8");
					batch.length = 0;
				}
			}
			if (batch.length > 0) fs.writeSync(fd, batch.join(""), undefined, "utf8");
		} finally {
			fs.closeSync(fd);
		}
		const covSizeMiB = fs.statSync(incCovPath).size / (1024 * 1024);
		assert.ok(covSizeMiB >= 230 && covSizeMiB <= 255, `expected ~240 MiB coverage.jsonl, got ${covSizeMiB.toFixed(1)} MiB`);

		const dbPath = path.join(workDir, "learnharness.db");
		fs.copyFileSync(resolveAppDbPath(targetDir), dbPath);
		const archivePath = path.join(workDir, "big-coverage.tar.gz");
		writeTarGzFile(archivePath, [
			{ path: "learnharness.db", diskPath: dbPath },
			{ path: "graph/coverage.jsonl", diskPath: incCovPath },
		]);

		// Run merge in an isolated child process and measure OS maxRSS!
		const scriptPath = path.join(workDir, "run-b6.mts");
		fs.writeFileSync(
			scriptPath,
			`
import { importBackupArchiveV2Async } from ${JSON.stringify(pathToFileURL(path.resolve("src/server/backups-v2.ts")).href)};
import { closeAppDb } from ${JSON.stringify(pathToFileURL(path.resolve("src/store/sqlite/db.ts")).href)};
const t0 = Date.now();
await importBackupArchiveV2Async({
	source: ${JSON.stringify(archivePath)},
	dataDir: ${JSON.stringify(targetDir)},
	mode: "merge",
	dryRun: false,
});
closeAppDb(${JSON.stringify(targetDir)});
const ru = process.resourceUsage();
const maxRssMiB = (process.platform === "darwin" ? ru.maxRSS : ru.maxRSS * 1024) / (1024 * 1024);
console.log("B6_METRICS " + JSON.stringify({ maxRssMiB: Number(maxRssMiB.toFixed(1)), durationMs: Date.now() - t0 }));
`,
			"utf8",
		);
		const child = spawnSync(process.execPath, ["--import", "tsx", scriptPath], {
			env: { ...process.env, LH_DATA_DIR: targetDir, NODE_OPTIONS: "--max-old-space-size=4096" },
			encoding: "utf8",
			timeout: 300_000,
		});
		assert.equal(child.status, 0, `Blocker 6 child failed (status=${child.status}):\n${child.stderr}\n${child.stdout}`);
		const metricLine = child.stdout.split(/\r?\n/).find((l) => l.startsWith("B6_METRICS "));
		assert.ok(metricLine, `missing B6_METRICS in stdout: ${child.stdout}`);
		const metrics = JSON.parse(metricLine.slice("B6_METRICS ".length)) as { maxRssMiB: number; durationMs: number };
		console.log(`[T12 Blocker 6] coverageMiB=${covSizeMiB.toFixed(1)} rows=${rowCount} maxRssMiB=${metrics.maxRssMiB} durationMs=${metrics.durationMs}`);
		assert.ok(metrics.maxRssMiB < 640, `Expected maxRSS < 640 MiB on ${covSizeMiB.toFixed(1)} MiB coverage merge, got ${metrics.maxRssMiB} MiB`);

		// Verify exact order parity on first two lines: updated ord_first stays BEFORE unchanged ord_second!
		const headBuf = Buffer.alloc(1024);
		const outFd = fs.openSync(path.join(targetDir, "graph", "coverage.jsonl"), "r");
		let headText = "";
		try {
			const n = fs.readSync(outFd, headBuf, 0, headBuf.length, 0);
			headText = headBuf.subarray(0, n).toString("utf8");
		} finally {
			fs.closeSync(outFd);
		}
		const firstTwo = headText.split(/\r?\n/).slice(0, 2).map((l) => JSON.parse(l) as Record<string, unknown>);
		assert.equal(firstTwo[0]?.chatId, "ord_first");
		assert.equal(firstTwo[0]?.tag, "updated");
		assert.equal(firstTwo[1]?.chatId, "ord_second");
		assert.equal(firstTwo[1]?.tag, "keep");
		closeAppDb(targetDir);
	});

	it("Blocker 2b: preserves .restore-committed until all rollback contents are deleted so interrupted post-commit cleanup recovers cleanly", () => {
		const dir = makeTempDir("lh-t12-b2b-");
		seedProfileWithData(dir, "B2B");
		const rollbackDir = path.join(dir, ".restore-rollback-77777777-7777-4777-8777-777777777777");
		fs.mkdirSync(path.join(rollbackDir, "graph"), { recursive: true });
		fs.writeFileSync(path.join(rollbackDir, "graph", "nodes.jsonl"), '{"id":"old"}\n', "utf8");
		fs.writeFileSync(path.join(rollbackDir, ".restore-committed"), '{"version":2}', "utf8");

		// Simulate an abrupt error during post-commit cleanup right after deleting the first item:
		// `.restore-committed` MUST NOT have been deleted before `graph`!
		const origRmSync = fs.rmSync;
		const origUnlinkSync = fs.unlinkSync;
		let abortedCleanup = false;
		const deletedPaths: string[] = [];
		(fs as { rmSync: typeof fs.rmSync }).rmSync = ((targetPath: fs.PathLike, options?: fs.RmOptions) => {
			const s = String(targetPath);
			deletedPaths.push(s);
			if (!abortedCleanup && s === rollbackDir) {
				// Current buggy code passes rollbackDir directly to recursive rmSync (which deletes .restore-committed first!).
				// Simulate deleting .restore-committed first and failing before deleting graph/.
				abortedCleanup = true;
				origUnlinkSync(path.join(rollbackDir, ".restore-committed"));
				throw new Error("Simulated crash mid-rmSync");
			}
			if (!abortedCleanup && s.startsWith(rollbackDir) && !s.endsWith(".restore-committed")) {
				abortedCleanup = true;
				throw new Error("Simulated crash while deleting rollback contents");
			}
			return origRmSync(targetPath, options);
		}) as typeof fs.rmSync;

		try {
			assert.throws(() => recoverInterruptedBackupRestoreV2(dir), /Simulated crash/);
		} finally {
			(fs as { rmSync: typeof fs.rmSync }).rmSync = origRmSync;
		}
		assert.equal(abortedCleanup, true);
		// `.restore-committed` MUST still exist while `graph/` remains in rollbackDir, so retry recovery succeeds!
		assert.equal(fs.existsSync(path.join(rollbackDir, ".restore-committed")), true, ".restore-committed must remain until rollback contents are gone");
		recoverInterruptedBackupRestoreV2(dir);
		assert.equal(fs.existsSync(rollbackDir), false, "retry recovery must finish removing committed rollback dir");
		closeAppDb(dir);
	});

	it("Blocker 4b: dry-run and live merge agree on 256 MiB core cap when target attachments/<sha>.meta.json is a symlink/junction", async () => {
		const targetDir = makeTempDir("lh-t12-b4b-target-");
		const sourceDir = makeTempDir("lh-t12-b4b-source-");
		const junctionTarget = makeTempDir("lh-t12-b4b-junc-");
		openChatStore(targetDir).createChat("B4B Target");
		closeAppDb(targetDir);
		openChatStore(sourceDir).createChat("B4B Source");
		closeAppDb(sourceDir);

		// 8 MiB canonical notes.extracted.json attachment in incoming archive
		const payload = Buffer.alloc(8 * 1024 * 1024, 0x20);
		payload.write('{"k":"', 0, "utf8");
		payload.write('"}', payload.length - 2, "utf8");
		const attId = createHash("sha256").update(payload).digest("hex");

		// Target has 252 MiB prompts + a junction at attachments/<attId>.meta.json (which live cloneTreeLinkOrCopy skips!)
		fs.mkdirSync(path.join(targetDir, "prompts"), { recursive: true });
		for (let i = 0; i < 10; i++) {
			fs.writeFileSync(path.join(targetDir, "prompts", `pad-${i}.md`), Buffer.alloc(24 * 1024 * 1024, 0x61 + i));
		}
		fs.writeFileSync(path.join(targetDir, "prompts", "pad-extra.md"), Buffer.alloc(12 * 1024 * 1024, 0x70));
		fs.mkdirSync(path.join(targetDir, "attachments"), { recursive: true });
		fs.symlinkSync(
			junctionTarget,
			path.join(targetDir, "attachments", `${attId}.meta.json`),
			process.platform === "win32" ? "junction" : "dir",
		);

		// Incoming archive has canonical attachments/<attId>.meta.json + attachments/<attId>/notes.extracted.json (8 MiB -> total 260 MiB > 256 MiB!)
		fs.mkdirSync(path.join(sourceDir, "attachments", attId), { recursive: true });
		fs.writeFileSync(path.join(sourceDir, "attachments", attId, "notes.extracted.json"), payload);
		fs.writeFileSync(
			path.join(sourceDir, "attachments", `${attId}.meta.json`),
			JSON.stringify({
				id: attId,
				filename: "notes.extracted.json",
				mimeType: "application/json",
				sizeBytes: payload.length,
				createdAt: "2026-12-06T12:00:00.000Z",
			}),
			"utf8",
		);
		const snapS = await createBackupSnapshotV2Async({ dataDir: sourceDir, reason: "manual", includeLibrary: false });
		const archiveS = path.join(sourceDir, ".backups", `${snapS.id}.tar.gz`);

		// Both dry-run AND live merge must agree and REJECT because live skips the junction and adopts the 8 MiB canonical attachment (> 256 MiB)!
		await assert.rejects(
			() => importBackupArchiveV2Async({ source: archiveS, dataDir: targetDir, mode: "merge", dryRun: true }),
			/256 MiB/i,
		);
		await assert.rejects(
			() => importBackupArchiveV2Async({ source: archiveS, dataDir: targetDir, mode: "merge", dryRun: false }),
			/256 MiB/i,
		);
		closeAppDb(targetDir);
		closeAppDb(sourceDir);
	});

	it("Blocker 4b root junction: dry-run and live merge both skip a symlink/junction at attachments/ root without cloning external files", async () => {
		const targetDir = makeTempDir("lh-t12-b4b-root-target-");
		const sourceDir = makeTempDir("lh-t12-b4b-root-source-");
		const externalAttDir = makeTempDir("lh-t12-b4b-root-ext-");
		openChatStore(targetDir).createChat("B4B Root Target");
		closeAppDb(targetDir);
		openChatStore(sourceDir).createChat("B4B Root Source");
		closeAppDb(sourceDir);

		// Target has 252 MiB prompts + a junction at targetDir/attachments pointing to an external dir holding an 8 MiB canonical attachment
		fs.mkdirSync(path.join(targetDir, "prompts"), { recursive: true });
		for (let i = 0; i < 10; i++) {
			fs.writeFileSync(path.join(targetDir, "prompts", `pad-${i}.md`), Buffer.alloc(24 * 1024 * 1024, 0x61 + i));
		}
		fs.writeFileSync(path.join(targetDir, "prompts", "pad-extra.md"), Buffer.alloc(12 * 1024 * 1024, 0x70));

		const extPayload = Buffer.alloc(8 * 1024 * 1024, 0x20);
		extPayload.write('{"ext":"', 0, "utf8");
		extPayload.write('"}', extPayload.length - 2, "utf8");
		const extAttId = createHash("sha256").update(extPayload).digest("hex");
		fs.mkdirSync(path.join(externalAttDir, extAttId), { recursive: true });
		fs.writeFileSync(path.join(externalAttDir, extAttId, "notes.extracted.json"), extPayload);
		fs.writeFileSync(
			path.join(externalAttDir, `${extAttId}.meta.json`),
			JSON.stringify({
				id: extAttId,
				filename: "notes.extracted.json",
				mimeType: "application/json",
				sizeBytes: extPayload.length,
				createdAt: "2026-12-06T12:00:00.000Z",
			}),
			"utf8",
		);
		fs.symlinkSync(
			externalAttDir,
			path.join(targetDir, "attachments"),
			process.platform === "win32" ? "junction" : "dir",
		);

		// Incoming archive has one tiny canonical attachment (total with 252 MiB prompts is ~252 MiB <= 256 MiB if root junction is skipped!)
		const smallPayload = Buffer.from("tiny-attachment-body", "utf8");
		const smallAttId = createHash("sha256").update(smallPayload).digest("hex");
		fs.mkdirSync(path.join(sourceDir, "attachments", smallAttId), { recursive: true });
		fs.writeFileSync(path.join(sourceDir, "attachments", smallAttId, "tiny.txt"), smallPayload);
		fs.writeFileSync(
			path.join(sourceDir, "attachments", `${smallAttId}.meta.json`),
			JSON.stringify({
				id: smallAttId,
				filename: "tiny.txt",
				mimeType: "text/plain",
				sizeBytes: smallPayload.length,
				createdAt: "2026-12-06T12:00:00.000Z",
			}),
			"utf8",
		);
		const snapS = await createBackupSnapshotV2Async({ dataDir: sourceDir, reason: "manual", includeLibrary: false });
		const archiveS = path.join(sourceDir, ".backups", `${snapS.id}.tar.gz`);

		// Both dry-run AND live merge must agree and ACCEPT (~252 MiB <= 256 MiB), never cloning external files through the junction!
		const dry = await importBackupArchiveV2Async({ source: archiveS, dataDir: targetDir, mode: "merge", dryRun: true });
		assert.equal(dry.dryRun, true);
		const live = await importBackupArchiveV2Async({ source: archiveS, dataDir: targetDir, mode: "merge", dryRun: false });
		assert.equal(live.dryRun, false);
		assert.equal(fs.existsSync(path.join(targetDir, "attachments", smallAttId, "tiny.txt")), true);
		assert.equal(fs.existsSync(path.join(targetDir, "attachments", extAttId)), false, "external attachment behind junction must not be cloned");
		assert.equal(fs.existsSync(path.join(externalAttDir, extAttId, "notes.extracted.json")), true, "external junction target must remain untouched");
		closeAppDb(targetDir);
		closeAppDb(sourceDir);
	});

	it("Blocker 5b: propagates ENOSPC from settings.json sanitization write in replace (dry-run & live) instead of activating unsanitized settings", async () => {
		const targetDir = makeTempDir("lh-t12-b5b-target-");
		const workDir = makeTempDir("lh-t12-b5b-work-");
		openChatStore(targetDir).createChat("B5B Target");
		fs.writeFileSync(path.join(targetDir, "settings.json"), `${JSON.stringify({ version: 1, theme: "light" })}\n`, "utf8");
		closeAppDb(targetDir);
		const origSettings = fs.readFileSync(path.join(targetDir, "settings.json"), "utf8");

		openChatStore(workDir).createChat("B5B Incoming");
		closeAppDb(workDir);
		const dbPath = resolveAppDbPath(workDir);
		const archivePath = path.join(workDir, "legacy-settings.tar.gz");
		writeTarGzFile(archivePath, [
			{ path: "learnharness.db", diskPath: dbPath },
			{ path: "settings.json", bytes: Buffer.from(JSON.stringify({ version: 1, theme: "dark", chat: { legacy: true } }), "utf8") },
		]);

		for (const dryRun of [true, false]) {
			const origOpenSync = fs.openSync;
			let injected = false;
			(fs as { openSync: typeof fs.openSync }).openSync = ((...args: unknown[]) => {
				if (!injected && typeof args[0] === "string" && args[0].includes("settings.json.tmp-")) {
					injected = true;
					throw makeEnospcError("open", args[0]);
				}
				return (origOpenSync as (...a: unknown[]) => number).apply(fs, args);
			}) as typeof fs.openSync;
			try {
				await assert.rejects(
					() => importBackupArchiveV2Async({ source: archivePath, dataDir: targetDir, mode: "replace", dryRun }),
					(err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOSPC",
				);
				assert.equal(injected, true, `dryRun=${dryRun}: must have hit ENOSPC on settings.json atomic write`);
			} finally {
				(fs as { openSync: typeof fs.openSync }).openSync = origOpenSync;
			}
		}
		assert.equal(fs.readFileSync(path.join(targetDir, "settings.json"), "utf8"), origSettings);
		closeAppDb(targetDir);
	});

	it("Blocker 6b: graph SQLite scratch index distinguishes lone UTF-16 surrogates (x\\uD800y) from U+FFFD (x\\uFFFDy)", async () => {
		const targetDir = makeTempDir("lh-t12-b6b-target-");
		const sourceDir = makeTempDir("lh-t12-b6b-source-");
		openChatStore(targetDir).createChat("B6B Target");
		closeAppDb(targetDir);
		openChatStore(sourceDir).createChat("B6B Source");
		closeAppDb(sourceDir);

		fs.mkdirSync(path.join(targetDir, "graph"), { recursive: true });
		fs.writeFileSync(
			path.join(targetDir, "graph", "nodes.jsonl"),
			`${JSON.stringify({ id: "n_surr", statement: "x\uFFFDy", provenance: [] })}\n`,
			"utf8",
		);
		fs.writeFileSync(
			path.join(targetDir, "graph", "chains.jsonl"),
			`${JSON.stringify({ id: "c\uD8001", premises: ["p\uFFFD"], conclusion: "c\uFFFD", provenance: [{ chatId: "t1" }] })}\n`,
			"utf8",
		);
		fs.writeFileSync(
			path.join(targetDir, "graph", "sessions.jsonl"),
			`${JSON.stringify({ chatId: "s\uFFFD", foldedAt: "2026-12-06T00:00:00.000Z" })}\n`,
			"utf8",
		);
		fs.writeFileSync(
			path.join(targetDir, "graph", "coverage.jsonl"),
			`${JSON.stringify({ chatId: "cv\uFFFD", fp: "fp1", foldedAt: "2026-12-06T00:00:00.000Z" })}\n`,
			"utf8",
		);
		fs.mkdirSync(path.join(sourceDir, "graph"), { recursive: true });
		fs.writeFileSync(
			path.join(sourceDir, "graph", "nodes.jsonl"),
			`${JSON.stringify({ id: "n_surr", statement: "x\uD800y", provenance: [] })}\n`,
			"utf8",
		);
		fs.writeFileSync(
			path.join(sourceDir, "graph", "chains.jsonl"),
			[
				JSON.stringify({ id: "c_new_prov", premises: ["p\uFFFD"], conclusion: "c\uFFFD", provenance: [{ chatId: "t2" }] }),
				JSON.stringify({ id: "c\uD8002", premises: ["p\uD800"], conclusion: "c\uD800", provenance: [{ chatId: "t2" }] }),
			].join("\n") + "\n",
			"utf8",
		);
		fs.writeFileSync(
			path.join(sourceDir, "graph", "sessions.jsonl"),
			`${JSON.stringify({ chatId: "s\uD800", foldedAt: "2026-12-06T00:00:00.000Z" })}\n`,
			"utf8",
		);
		fs.writeFileSync(
			path.join(sourceDir, "graph", "coverage.jsonl"),
			`${JSON.stringify({ chatId: "cv\uD800", fp: "fp1", foldedAt: "2026-12-06T00:00:00.000Z" })}\n`,
			"utf8",
		);

		const snapS = await createBackupSnapshotV2Async({ dataDir: sourceDir, reason: "manual", includeLibrary: false });
		const archiveS = path.join(sourceDir, ".backups", `${snapS.id}.tar.gz`);
		const merged = await importBackupArchiveV2Async({ source: archiveS, dataDir: targetDir, mode: "merge", dryRun: false });
		assert.equal(merged.graphNodesAdded, 1, "lone surrogate phrasing x\\uD800y must not collide with x\\uFFFDy");
		assert.equal(merged.graphChainsAdded, 2, "chains must preserve lone surrogate keys and existing lone surrogate id");

		const nodeLines = fs
			.readFileSync(path.join(targetDir, "graph", "nodes.jsonl"), "utf8")
			.trim()
			.split(/\r?\n/)
			.map((l) => JSON.parse(l) as { statement: string });
		assert.deepEqual(
			nodeLines.map((l) => l.statement),
			["x\uFFFDy", "x\uD800y"],
		);
		const chainLines = fs
			.readFileSync(path.join(targetDir, "graph", "chains.jsonl"), "utf8")
			.trim()
			.split(/\r?\n/)
			.map((l) => JSON.parse(l) as { id: string });
		assert.deepEqual(
			chainLines.map((l) => l.id),
			["c\uD8001", "c\uD8001", "c\uD8002"],
		);
		const sessionLines = fs
			.readFileSync(path.join(targetDir, "graph", "sessions.jsonl"), "utf8")
			.trim()
			.split(/\r?\n/)
			.map((l) => JSON.parse(l) as { chatId: string });
		assert.deepEqual(
			sessionLines.map((l) => l.chatId),
			["s\uFFFD", "s\uD800"],
		);
		const covLines = fs
			.readFileSync(path.join(targetDir, "graph", "coverage.jsonl"), "utf8")
			.trim()
			.split(/\r?\n/)
			.map((l) => JSON.parse(l) as { chatId: string });
		assert.deepEqual(
			covLines.map((l) => l.chatId),
			["cv\uFFFD", "cv\uD800"],
		);
		closeAppDb(targetDir);
		closeAppDb(sourceDir);
	});
});
