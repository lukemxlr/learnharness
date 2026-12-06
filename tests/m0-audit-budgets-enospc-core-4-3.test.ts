import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { packTarGz, writeTarGzFile } from "../src/server/backup-archive.ts";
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
import { closeAppDb, resolveAppDbPath, verifyDbIntegrity } from "../src/store/sqlite/db.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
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
	const chatStore = createSqliteChatStore(dataDir);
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
		const chatTarget = createSqliteChatStore(targetDir).createChat("Target Core Chat");
		closeAppDb(targetDir);
		const chatSource = createSqliteChatStore(sourceDir).createChat("Source Core Chat");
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
			createSqliteChatStore(targetDir).listChats().map((c) => c.id),
			[chatTarget.id],
			"target DB must remain unchanged after rejected >256 MiB merge",
		);
		closeAppDb(targetDir);

		// 3. Untouched target core dir trap: incoming has NO attachments/, only 120 MiB in prompts/
		const promptOnlyDir = makeTempDir("lh-t12-cap-prompts-");
		createSqliteChatStore(promptOnlyDir).createChat("Prompts Only Chat");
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
			const chatStore = createSqliteChatStore(targetDir);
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
