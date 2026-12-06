import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { storeAttachment, resolveAttachmentFile } from "../src/server/attachments.ts";
import { writeTarGzFile } from "../src/server/backup-archive.ts";
import {
	createBackupSnapshotV2,
	importArchiveTransferV2Async,
	importChunkedProfileV2Async,
	recoverInterruptedBackupRestoreV2,
} from "../src/server/backups-v2.ts";
import {
	assembleBackupTransferToFile,
	clearLibraryTransfer,
	readLibraryTransfer,
	reconcileLibraryCatalog,
	stageLibraryTransferFile,
} from "../src/server/library.ts";
import { createSqliteChatStore } from "../src/store/sqlite/chats.ts";
import { closeAllAppDbs, closeAppDb } from "../src/store/sqlite/db.ts";

const createdDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	createdDirs.push(dir);
	return dir;
}

function sha256Hex(data: Buffer | string): string {
	return createHash("sha256").update(data).digest("hex");
}

function sha256File(filePath: string): string {
	return sha256Hex(fs.readFileSync(filePath));
}

function snapshotProfileFiles(dir: string): Map<string, string> {
	const result = new Map<string, string>();
	const walk = (absDir: string, prefix: string) => {
		if (!fs.existsSync(absDir)) return;
		for (const entry of fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			if (entry.name.startsWith(".") || entry.name.endsWith("-wal") || entry.name.endsWith("-shm")) continue;
			const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
			const abs = path.join(absDir, entry.name);
			if (entry.isDirectory()) walk(abs, rel);
			else if (entry.isFile()) result.set(rel, sha256File(abs));
		}
	};
	walk(dir, "");
	return result;
}

function insertChatWithAttachmentRef(dataDir: string, title: string, attId: string, filename: string): string {
	const store = createSqliteChatStore(dataDir);
	const created = store.createChat(title);
	store.saveMessages(created.id, [
		{
			id: `msg_${created.id}`,
			role: "user",
			timestamp: Date.parse("2026-06-01T10:00:00.000Z"),
			content: [{ type: "text", text: `See attachment /api/attachments/${attId} (${filename})` }],
		},
	]);
	return created.id;
}

after(() => {
	closeAllAppDbs();
	for (const dir of createdDirs.reverse()) {
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			/* ignore */
		}
	}
});

describe("T11 Server Atomicity & Transport Contracts (3.5 + 3.10)", () => {
	it("rejects incoming archives with missing referenced attachments even when the target already has them (no _allowPreUploadedTargetAttachments)", async () => {
		const sourceDir = makeTempDir("lh-t11-src-no-preupload-");
		const targetDir = makeTempDir("lh-t11-tgt-no-preupload-");

		const pdfBytes = Buffer.from("%PDF-1.4 preuploaded-secret-test", "utf8");
		const storedOnTarget = storeAttachment({
			bytes: pdfBytes,
			filename: "lecture.pdf",
			mimeType: "application/pdf",
			dataDir: targetDir,
		});
		insertChatWithAttachmentRef(targetDir, "Target Existing", storedOnTarget.meta.id, "lecture.pdf");
		closeAppDb(targetDir);

		// Create an incoming SQLite DB referencing that exact attachment ID, WITHOUT bundling the attachment files.
		const incomingChatId = insertChatWithAttachmentRef(sourceDir, "Incoming Missing Att", storedOnTarget.meta.id, "lecture.pdf");
		closeAppDb(sourceDir);
		const incomingDbBytes = fs.readFileSync(path.join(sourceDir, "learnharness.db"));

		const beforeFiles = snapshotProfileFiles(targetDir);

		// Both dryRun and live merge via importChunkedProfileV2Async MUST reject!
		await assert.rejects(
			() =>
				importChunkedProfileV2Async({
					files: [{ path: "learnharness.db", contentBase64: incomingDbBytes.toString("base64") }],
					mode: "merge",
					dryRun: true,
					dataDir: targetDir,
				}),
			/attachment integrity check failed/i,
		);
		await assert.rejects(
			() =>
				importChunkedProfileV2Async({
					files: [{ path: "learnharness.db", contentBase64: incomingDbBytes.toString("base64") }],
					mode: "merge",
					dryRun: false,
					dataDir: targetDir,
				}),
			/attachment integrity check failed/i,
		);

		closeAppDb(targetDir);
		assert.deepEqual(snapshotProfileFiles(targetDir), beforeFiles, "target profile must remain byte-for-byte unchanged");
		assert.equal(createSqliteChatStore(targetDir).getChat(incomingChatId), null);
		closeAppDb(targetDir);
	});

	it("returns verified disk paths (Map<string, string>) from readLibraryTransfer without buffering files into RAM", async () => {
		const dataDir = makeTempDir("lh-t11-lib-transfer-paths-");
		const transferId = randomUUID();
		const fileId = "lib_f_t11pathstest01";
		const content = Buffer.from("Study library streaming contract content", "utf8");

		stageLibraryTransferFile(transferId, fileId, content, dataDir);
		const staged = readLibraryTransfer(transferId, dataDir);
		const mapped = staged.get(`library/files/${fileId}`);

		assert.equal(typeof mapped, "string", "readLibraryTransfer must return a disk file path, not a Buffer");
		assert.equal(Buffer.isBuffer(mapped), false);
		assert.ok(fs.existsSync(mapped as string));
		assert.deepEqual(fs.readFileSync(mapped as string), content);

		// Also verify writeTarGzFile streams diskPath entries cleanly
		const outArchive = path.join(dataDir, "streamed-disk.tar.gz");
		const archiveSize = writeTarGzFile(outArchive, [
			{ path: `library/files/${fileId}`, diskPath: mapped as string },
		]);
		assert.ok(archiveSize > 0);
		clearLibraryTransfer(transferId, dataDir);
	});

	it("rejects incomplete, corrupted, or SHA-256-mismatched archive transfers and rolls back post-DB-swap crashes cleanly", async () => {
		const sourceDir = makeTempDir("lh-t11-transfer-src-");
		const targetDir = makeTempDir("lh-t11-transfer-tgt-");

		// Seed source with DB + attachment + Study Library
		const srcAtt = storeAttachment({
			bytes: Buffer.from("%PDF-1.4 incoming atomic attachment", "utf8"),
			filename: "incoming.pdf",
			mimeType: "application/pdf",
			dataDir: sourceDir,
		});
		const srcChatId = insertChatWithAttachmentRef(sourceDir, "Incoming Atomic Chat", srcAtt.meta.id, "incoming.pdf");
		fs.mkdirSync(path.join(sourceDir, "library", "files"), { recursive: true });
		fs.writeFileSync(path.join(sourceDir, "library", "files", "notes.txt"), "atomic library notes");
		reconcileLibraryCatalog(sourceDir);
		closeAppDb(sourceDir);

		const snap = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const archivePath = path.join(sourceDir, ".backups", `${snap.id}.tar.gz`);
		const archiveBytes = fs.readFileSync(archivePath);
		const archiveSha = sha256Hex(archiveBytes);
		assert.ok(archiveBytes.length >= 4);

		// Seed target with existing chat + existing attachment
		const tgtAtt = storeAttachment({
			bytes: Buffer.from("%PDF-1.4 target existing attachment", "utf8"),
			filename: "target.pdf",
			mimeType: "application/pdf",
			dataDir: targetDir,
		});
		const tgtChatId = insertChatWithAttachmentRef(targetDir, "Target Existing Chat", tgtAtt.meta.id, "target.pdf");
		closeAppDb(targetDir);
		const baseline = snapshotProfileFiles(targetDir);

		// 1. Missing transfer -> clean LibraryValidationError
		await assert.rejects(
			() =>
				importArchiveTransferV2Async({
					archiveTransferId: randomUUID(),
					partCount: 1,
					mode: "merge",
					dryRun: false,
					dataDir: targetDir,
				}),
			/expired or is missing/i,
		);

		// 2. Incomplete multi-part transfer (only part 0 of 2 uploaded)
		const split = Math.floor(archiveBytes.length / 2);
		const partialId = randomUUID();
		stageLibraryTransferFile(partialId, "part_000000", archiveBytes.subarray(0, split), targetDir);
		await assert.rejects(
			() =>
				importArchiveTransferV2Async({
					archiveTransferId: partialId,
					partCount: 2,
					expectedArchiveSha256: archiveSha,
					mode: "merge",
					dryRun: false,
					dataDir: targetDir,
				}),
			/incomplete/i,
		);
		clearLibraryTransfer(partialId, targetDir);

		// 3. Corrupted part bytes / SHA-256 mismatch
		const corruptId = randomUUID();
		const corruptedPart1 = Buffer.from(archiveBytes.subarray(split));
		corruptedPart1[0] = (corruptedPart1[0]! ^ 0xff) & 0xff;
		stageLibraryTransferFile(corruptId, "part_000000", archiveBytes.subarray(0, split), targetDir);
		stageLibraryTransferFile(corruptId, "part_000001", corruptedPart1, targetDir);
		const destCheck = path.join(os.tmpdir(), `lh-t11-corrupt-check-${randomUUID()}.tar.gz`);
		await assert.rejects(
			() =>
				assembleBackupTransferToFile(corruptId, 2, destCheck, targetDir, {
					expectedSha256: archiveSha,
				}),
			/integrity check failed/i,
		);
		assert.equal(fs.existsSync(destCheck), false, "failed assembly must delete temp output file");
		await assert.rejects(
			() =>
				importArchiveTransferV2Async({
					archiveTransferId: corruptId,
					partCount: 2,
					expectedArchiveSha256: archiveSha,
					mode: "merge",
					dryRun: false,
					dataDir: targetDir,
				}),
			/integrity check failed/i,
		);
		clearLibraryTransfer(corruptId, targetDir);
		assert.deepEqual(
			snapshotProfileFiles(targetDir),
			baseline,
			"pre-swap transfer errors must leave target DB and attachments byte-for-byte unchanged",
		);

		// 4. Post-DB-swap crash -> rollback restores exact target DB state and leaves all attachments byte-for-byte unchanged
		const validId = randomUUID();
		stageLibraryTransferFile(validId, "part_000000", archiveBytes.subarray(0, split), targetDir);
		stageLibraryTransferFile(validId, "part_000001", archiveBytes.subarray(split), targetDir);

		await assert.rejects(
			() =>
				importArchiveTransferV2Async({
					archiveTransferId: validId,
					partCount: 2,
					expectedArchiveSha256: archiveSha,
					mode: "merge",
					dryRun: false,
					dataDir: targetDir,
					onAfterDbSwapForTest: () => {
						throw new Error("Simulated crash after DB swap");
					},
				}),
			/Simulated crash after DB swap/,
		);
		recoverInterruptedBackupRestoreV2(targetDir);
		closeAppDb(targetDir);

		const afterRollback = snapshotProfileFiles(targetDir);
		const stripDb = (m: Map<string, string>) => new Map([...m.entries()].filter(([k]) => k !== "learnharness.db"));
		assert.deepEqual(stripDb(afterRollback), stripDb(baseline), "rollback must leave all visible files/attachments byte-for-byte unchanged");
		assert.equal(createSqliteChatStore(targetDir).getChat(srcChatId), null, "incoming chat must not exist after rollback");
		assert.equal(createSqliteChatStore(targetDir).getChat(tgtChatId)?.title, "Target Existing Chat");
		assert.equal(resolveAttachmentFile(srcAtt.meta.id, targetDir), null, "incoming attachment must not leak into live profile after failed merge");
		assert.ok(resolveAttachmentFile(tgtAtt.meta.id, targetDir), "existing target attachment must remain resolvable");
		closeAppDb(targetDir);

		// 5. Retry succeeds cleanly and atomically activates DB + attachment + library
		const result = await importArchiveTransferV2Async({
			archiveTransferId: validId,
			partCount: 2,
			expectedArchiveSha256: archiveSha,
			mode: "merge",
			dryRun: false,
			dataDir: targetDir,
		});
		clearLibraryTransfer(validId, targetDir);
		assert.equal(result.chatsCreated, 1);
		assert.equal(createSqliteChatStore(targetDir).getChat(srcChatId)?.title, "Incoming Atomic Chat");
		assert.equal(createSqliteChatStore(targetDir).getChat(tgtChatId)?.title, "Target Existing Chat");
		const resolvedInc = resolveAttachmentFile(srcAtt.meta.id, targetDir);
		assert.ok(resolvedInc);
		assert.equal(sha256File(resolvedInc.filePath), srcAtt.meta.id);
		assert.equal(fs.readFileSync(path.join(targetDir, "library", "files", "notes.txt"), "utf8"), "atomic library notes");
		closeAppDb(targetDir);
	});
});
