import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { CURRENT_CHAT_VERSION } from "../src/core/contracts.ts";
import { resolveAttachmentFile, storeAttachment } from "../src/server/attachments.ts";

// Isolate LH_DATA_DIR BEFORE dynamic store imports so real profiles are never touched.
const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-audit-3-4-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;

const { closeAllAppDbs, closeAppDb, getAppDb } = await import("../src/store/sqlite/db.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { createSqliteJobStore } = await import("../src/store/sqlite/jobs.ts");
const { createBackupSnapshotV2, restoreFromArchiveSourceV2Async } = await import("../src/server/backups-v2.ts");
const { packTarGz, unpackTarGz } = await import("../src/server/backup-archive.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");

const createdDirs: string[] = [BOOT_DATA_DIR];
const bootstrappedDirs = new Set<string>();

function ensureProfileBootstrapped(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) result.lease.release();
	bootstrappedDirs.add(dir);
}

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	createdDirs.push(dir);
	return dir;
}

function sha256Hex(bytes: Buffer | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of createdDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("M0 Audit 3.4: Attachment integrity on V2 export & restore activation", () => {
	it("export fails when only <id>.meta.json is deleted after DB snapshot", () => {
		const dataDir = makeTempDir("lh-audit-3-4-export-meta-");
		const stored = storeAttachment({
			bytes: Buffer.from("hello attachment bytes for meta check", "utf8"),
			filename: "notes.txt",
			mimeType: "text/plain",
			dataDir,
		});
		ensureProfileBootstrapped(dataDir);
		const db = getAppDb(dataDir);
		const now = new Date().toISOString();
		db.prepare(
			`INSERT INTO chats (
				id, version, title, kind, auto_title_pending,
				created_at, updated_at, modified_at,
				message_count, phase, pending_question, pending_problem
			) VALUES (?, ?, ?, 'teach', 0, ?, ?, ?, 1, 'probe', 0, 0)`,
		).run("chat-meta-check", CURRENT_CHAT_VERSION, "Meta Check", now, now, now);
		db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run(
			"chat-meta-check",
			JSON.stringify([
				{
					id: "m1",
					role: "user",
					content: "See attachment",
					attachments: [stored.ref],
				},
			]),
		);

		assert.throws(
			() => {
				createBackupSnapshotV2({
					dataDir,
					reason: "manual",
					onAfterDbSnapshotForTest: () => {
						// Delete ONLY <id>.meta.json while leaving the binary intact.
						fs.unlinkSync(stored.metaPath);
					},
				});
			},
			/meta\.json|metadata|missing/i,
			"Export must fail when <id>.meta.json is missing for a DB-referenced attachment",
		);
	});

	it("export discovers attachments referenced only via text URL in chat and via job payload fields", () => {
		const dataDir = makeTempDir("lh-audit-3-4-export-discovery-");
		const urlOnlyAtt = storeAttachment({
			bytes: Buffer.from("url-only-referenced-attachment", "utf8"),
			filename: "url-only.txt",
			mimeType: "text/plain",
			dataDir,
		});
		const jobAtt = storeAttachment({
			bytes: Buffer.from("job-referenced-attachment", "utf8"),
			filename: "job-source.txt",
			mimeType: "text/plain",
			dataDir,
		});
		const sideChatAtt = storeAttachment({
			bytes: Buffer.from("side-chat-referenced-attachment", "utf8"),
			filename: "side-chat.txt",
			mimeType: "text/plain",
			dataDir,
		});

		ensureProfileBootstrapped(dataDir);
		const db = getAppDb(dataDir);
		const now = new Date().toISOString();
		const sideChats = [
			{
				id: "sc-1",
				anchorMessageId: "m1",
				selectedText: "Check",
				messages: [
					{
						id: "scm-1",
						role: "user",
						content: `Side chat ref /api/attachments/${sideChatAtt.meta.id}`,
					},
				],
				createdAt: now,
				updatedAt: now,
			},
		];
		db.prepare(
			`INSERT INTO chats (
				id, version, title, kind, auto_title_pending,
				created_at, updated_at, modified_at,
				message_count, phase, pending_question, pending_problem,
				side_chats_json
			) VALUES (?, ?, ?, 'teach', 0, ?, ?, ?, 1, 'probe', 0, 0, ?)`,
		).run("chat-discovery", CURRENT_CHAT_VERSION, "Discovery", now, now, now, JSON.stringify(sideChats));
		db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run(
			"chat-discovery",
			JSON.stringify([
				{
					id: "m1",
					role: "user",
					content: `Check this link: [notes](/api/attachments/${urlOnlyAtt.meta.id})`,
				},
			]),
		);

		db.prepare(
			`INSERT INTO jobs (id, chat_id, tool_call_id, kind, status, created_at, updated_at, payload_json)
			VALUES (?, ?, ?, 'research', 'done', ?, ?, ?)`,
		).run(
			"job-att-1",
			"chat-discovery",
			"tc-1",
			now,
			now,
			JSON.stringify({
				id: "job-att-1",
				chatId: "chat-discovery",
				toolCallId: "tc-1",
				kind: "research",
				status: "done",
				createdAt: now,
				updatedAt: now,
				input: { attachmentId: jobAtt.meta.id },
			}),
		);

		// 1. Intact profile exports cleanly and packs both binary + <id>.meta.json for all three.
		const snap = createBackupSnapshotV2({ dataDir, reason: "manual" });
		const archivePath = path.join(dataDir, ".backups", `${snap.id}.tar.gz`);
		const entries = new Set(unpackTarGz(fs.readFileSync(archivePath)).map((e) => e.path));
		for (const att of [urlOnlyAtt, jobAtt, sideChatAtt]) {
			assert.ok(entries.has(`attachments/${att.meta.id}.meta.json`), `archive must include ${att.meta.id}.meta.json`);
			assert.ok(
				entries.has(`attachments/${att.meta.id}/${att.meta.filename}`),
				`archive must include binary for ${att.meta.id}`,
			);
		}

		// 2. Deleting meta for URL-only attachment after DB snapshot must fail export.
		assert.throws(
			() => {
				createBackupSnapshotV2({
					dataDir,
					reason: "manual",
					onAfterDbSnapshotForTest: () => {
						fs.unlinkSync(urlOnlyAtt.metaPath);
					},
				});
			},
			/meta\.json|metadata|missing/i,
			"Export must detect URL-only attachment reference and fail when its .meta.json is missing",
		);

		// Restore URL-only meta and test job attachment missing meta.
		storeAttachment({
			bytes: Buffer.from("url-only-referenced-attachment", "utf8"),
			filename: "url-only.txt",
			mimeType: "text/plain",
			dataDir,
		});
		assert.throws(
			() => {
				createBackupSnapshotV2({
					dataDir,
					reason: "manual",
					onAfterDbSnapshotForTest: () => {
						fs.unlinkSync(jobAtt.metaPath);
					},
				});
			},
			/meta\.json|metadata|missing/i,
			"Export must detect job attachment reference and fail when its .meta.json is missing",
		);

		// Restore job meta and test side-chat attachment missing meta.
		storeAttachment({
			bytes: Buffer.from("job-referenced-attachment", "utf8"),
			filename: "job-source.txt",
			mimeType: "text/plain",
			dataDir,
		});
		assert.throws(
			() => {
				createBackupSnapshotV2({
					dataDir,
					reason: "manual",
					onAfterDbSnapshotForTest: () => {
						fs.unlinkSync(sideChatAtt.metaPath);
					},
				});
			},
			/meta\.json|metadata|missing/i,
			"Export must detect side-chat attachment reference and fail when its .meta.json is missing",
		);
	});

	it("replace and merge restore reject missing <id>.meta.json, tampered binary hash, and missing DB-referenced attachment", async () => {
		const srcDir = makeTempDir("lh-audit-3-4-restore-src-");
		const attBytes = Buffer.from("authentic-attachment-payload-bytes", "utf8");
		const stored = storeAttachment({
			bytes: attBytes,
			filename: "proof.txt",
			mimeType: "text/plain",
			dataDir: srcDir,
		});
		const attId = stored.meta.id;
		ensureProfileBootstrapped(srcDir);
		const db = getAppDb(srcDir);
		const now = new Date().toISOString();
		db.prepare(
			`INSERT INTO chats (
				id, version, title, kind, auto_title_pending,
				created_at, updated_at, modified_at,
				message_count, phase, pending_question, pending_problem
			) VALUES (?, ?, ?, 'teach', 0, ?, ?, ?, 1, 'probe', 0, 0)`,
		).run("chat-restore-check", CURRENT_CHAT_VERSION, "Restore Check", now, now, now);
		db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run(
			"chat-restore-check",
			JSON.stringify([
				{
					id: "m1",
					role: "user",
					content: `Linked only by URL: /api/attachments/${attId}`,
				},
			]),
		);

		const snap = createBackupSnapshotV2({ dataDir: srcDir, reason: "manual" });
		const archivePath = path.join(srcDir, ".backups", `${snap.id}.tar.gz`);
		const baseEntries = unpackTarGz(fs.readFileSync(archivePath));

		// Helper to rebuild a valid-manifest tar.gz after mutating entries so manifest checksums pass
		// and we specifically test attachment-level integrity enforcement.
		function rebuildArchiveWithUpdatedManifest(
			mutator: (entries: Array<{ path: string; bytes: Buffer }>) => Array<{ path: string; bytes: Buffer }>,
		): Buffer {
			const cloned = baseEntries.map((e) => ({ path: e.path, bytes: Buffer.from(e.bytes) }));
			const mutated = mutator(cloned);
			const manifestEntry = mutated.find((e) => e.path === "backup-manifest.json");
			if (manifestEntry) {
				const manifest = JSON.parse(manifestEntry.bytes.toString("utf8")) as {
					fileChecksums: Record<string, string>;
				};
				const nextChecksums: Record<string, string> = {};
				for (const e of mutated) {
					if (e.path === "backup-manifest.json") continue;
					nextChecksums[e.path] = sha256Hex(e.bytes);
				}
				manifest.fileChecksums = nextChecksums;
				manifestEntry.bytes = Buffer.from(JSON.stringify(manifest, null, "\t"), "utf8");
			}
			return packTarGz(mutated);
		}

		// Case A: Missing <id>.meta.json (binary still present)
		const missingMetaArchive = rebuildArchiveWithUpdatedManifest((entries) =>
			entries.filter((e) => e.path !== `attachments/${attId}.meta.json`),
		);

		// Case B: Tampered binary bytes (same size so naive size checks pass, but SHA-256 !== attId)
		const tamperedBytes = Buffer.from("TAMPERED-attachment-payload-bytes!", "utf8");
		assert.equal(tamperedBytes.length, attBytes.length);
		assert.notEqual(sha256Hex(tamperedBytes), attId);
		const tamperedBinaryArchive = rebuildArchiveWithUpdatedManifest((entries) =>
			entries.map((e) =>
				e.path === `attachments/${attId}/${stored.meta.filename}` ? { path: e.path, bytes: tamperedBytes } : e,
			),
		);

		// Case C: Missing attachment completely (neither binary nor meta) while DB references it
		const missingBothArchive = rebuildArchiveWithUpdatedManifest((entries) =>
			entries.filter((e) => !e.path.startsWith(`attachments/${attId}`)),
		);

		for (const mode of ["replace", "merge"] as const) {
			for (const dryRun of [true, false]) {
				const targetDir = makeTempDir(`lh-audit-3-4-bad-${mode}-${dryRun ? "dry" : "live"}-`);

				await assert.rejects(
					() =>
						restoreFromArchiveSourceV2Async({
							source: missingMetaArchive,
							targetDir,
							mode,
							dryRun,
							safetyReason: "pre-restore",
						}),
					/attachment|meta\.json|resolveAttachmentFile|integrity/i,
					`${mode} (dryRun=${dryRun}) must reject archive missing <id>.meta.json`,
				);

				await assert.rejects(
					() =>
						restoreFromArchiveSourceV2Async({
							source: tamperedBinaryArchive,
							targetDir,
							mode,
							dryRun,
							safetyReason: "pre-restore",
						}),
					/SHA-256|mismatch|attachment|integrity/i,
					`${mode} (dryRun=${dryRun}) must reject archive with tampered attachment binary`,
				);

				await assert.rejects(
					() =>
						restoreFromArchiveSourceV2Async({
							source: missingBothArchive,
							targetDir,
							mode,
							dryRun,
							safetyReason: "pre-restore",
						}),
					/attachment|resolveAttachmentFile|missing|integrity/i,
					`${mode} (dryRun=${dryRun}) must reject archive missing DB-referenced attachment`,
				);

				assert.equal(
					resolveAttachmentFile(attId, targetDir),
					null,
					`rejected ${mode} (dryRun=${dryRun}) must not activate unresolvable attachment`,
				);
			}
		}

		// Even when targetDir already contains a valid copy of attId, merge-restore must reject an incomplete archive.
		for (const dryRun of [true, false]) {
			const prePopulatedTarget = makeTempDir(`lh-audit-3-4-prepop-merge-${dryRun ? "dry" : "live"}-`);
			storeAttachment({
				bytes: attBytes,
				filename: "proof.txt",
				mimeType: "text/plain",
				dataDir: prePopulatedTarget,
			});
			await assert.rejects(
				() =>
					restoreFromArchiveSourceV2Async({
						source: missingMetaArchive,
						targetDir: prePopulatedTarget,
						mode: "merge",
						dryRun,
						safetyReason: "pre-restore",
					}),
				/attachment|meta\.json|resolveAttachmentFile|integrity/i,
				`merge (dryRun=${dryRun}) must reject incomplete archive missing <id>.meta.json even when targetDir has attId`,
			);
			await assert.rejects(
				() =>
					restoreFromArchiveSourceV2Async({
						source: missingBothArchive,
						targetDir: prePopulatedTarget,
						mode: "merge",
						dryRun,
						safetyReason: "pre-restore",
					}),
				/attachment|resolveAttachmentFile|missing|integrity/i,
				`merge (dryRun=${dryRun}) must reject incomplete archive missing attachment even when targetDir has attId`,
			);
		}

		// Happy path: valid archive restores cleanly in both replace and merge modes, and resolves via resolveAttachmentFile().
		for (const mode of ["replace", "merge"] as const) {
			const targetDir = makeTempDir(`lh-audit-3-4-ok-${mode}-`);
			const result = await restoreFromArchiveSourceV2Async({
				source: archivePath,
				targetDir,
				mode,
				dryRun: false,
				safetyReason: "pre-restore",
			});
			assert.equal(result.dryRun, false);
			const resolved = resolveAttachmentFile(attId, targetDir);
			assert.ok(resolved, `${mode} restore must leave attachment resolvable via resolveAttachmentFile()`);
			assert.equal(resolved.meta.id, attId);
			assert.equal(resolved.meta.filename, stored.meta.filename);
			assert.deepEqual(fs.readFileSync(resolved.filePath), attBytes);
			closeAppDb(targetDir);
		}
	});

	it("export and restore handle regular attachments named notes.extracted.json and meta.json while still excluding real extraction caches", async () => {
		const srcDir = makeTempDir("lh-audit-3-4-special-names-src-");
		const extractedBytes = Buffer.from('{"kind":"user-notes","ok":true}\n', "utf8");
		const metaNamedBytes = Buffer.from('{"kind":"user-meta-upload","value":42}\n', "utf8");
		const pdfBytes = Buffer.from("%PDF-1.4\n% regular pdf payload\n", "utf8");

		const extractedAtt = storeAttachment({
			bytes: extractedBytes,
			filename: "notes.extracted.json",
			mimeType: "application/json",
			dataDir: srcDir,
		});
		const metaNamedAtt = storeAttachment({
			bytes: metaNamedBytes,
			filename: "meta.json",
			mimeType: "application/json",
			dataDir: srcDir,
		});
		const pdfAtt = storeAttachment({
			bytes: pdfBytes,
			filename: "slides.pdf",
			mimeType: "application/pdf",
			dataDir: srcDir,
		});
		// Real derived PDF extraction cache (must still be excluded from backup archive).
		fs.writeFileSync(
			path.join(srcDir, "attachments", pdfAtt.meta.id, `${pdfAtt.meta.id}.extracted.json`),
			JSON.stringify({ version: 1, id: pdfAtt.meta.id, kind: "text", pageCount: 1 }),
			"utf8",
		);

		assert.ok(resolveAttachmentFile(extractedAtt.meta.id, srcDir));
		assert.ok(resolveAttachmentFile(metaNamedAtt.meta.id, srcDir));

		ensureProfileBootstrapped(srcDir);
		const db = getAppDb(srcDir);
		const now = new Date().toISOString();
		db.prepare(
			`INSERT INTO chats (
				id, version, title, kind, auto_title_pending,
				created_at, updated_at, modified_at,
				message_count, phase, pending_question, pending_problem
			) VALUES (?, ?, ?, 'teach', 0, ?, ?, ?, 1, 'probe', 0, 0)`,
		).run("chat-special-names", CURRENT_CHAT_VERSION, "Special Names", now, now, now);
		db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run(
			"chat-special-names",
			JSON.stringify([
				{
					id: "m1",
					role: "user",
					content: `Refs: /api/attachments/${extractedAtt.meta.id} and /api/attachments/${metaNamedAtt.meta.id} and /api/attachments/${pdfAtt.meta.id}`,
				},
			]),
		);

		const snap = createBackupSnapshotV2({ dataDir: srcDir, reason: "manual" });
		const archivePath = path.join(srcDir, ".backups", `${snap.id}.tar.gz`);
		const entryPaths = new Set(unpackTarGz(fs.readFileSync(archivePath)).map((e) => e.path));

		assert.ok(entryPaths.has(`attachments/${extractedAtt.meta.id}.meta.json`));
		assert.ok(entryPaths.has(`attachments/${extractedAtt.meta.id}/notes.extracted.json`));
		assert.ok(entryPaths.has(`attachments/${metaNamedAtt.meta.id}.meta.json`));
		assert.ok(entryPaths.has(`attachments/${metaNamedAtt.meta.id}/meta.json`));
		assert.ok(entryPaths.has(`attachments/${pdfAtt.meta.id}/slides.pdf`));
		assert.equal(
			entryPaths.has(`attachments/${pdfAtt.meta.id}/${pdfAtt.meta.id}.extracted.json`),
			false,
			"Real PDF extraction cache must remain excluded",
		);

		for (const mode of ["replace", "merge"] as const) {
			const targetDir = makeTempDir(`lh-audit-3-4-special-names-${mode}-`);
			const dry = await restoreFromArchiveSourceV2Async({
				source: archivePath,
				targetDir,
				mode,
				dryRun: true,
				safetyReason: "pre-restore",
			});
			assert.equal(dry.dryRun, true);

			const live = await restoreFromArchiveSourceV2Async({
				source: archivePath,
				targetDir,
				mode,
				dryRun: false,
				safetyReason: "pre-restore",
			});
			assert.equal(live.dryRun, false);

			const resolvedExtracted = resolveAttachmentFile(extractedAtt.meta.id, targetDir);
			assert.ok(resolvedExtracted);
			assert.equal(resolvedExtracted.meta.filename, "notes.extracted.json");
			assert.deepEqual(fs.readFileSync(resolvedExtracted.filePath), extractedBytes);

			const resolvedMetaNamed = resolveAttachmentFile(metaNamedAtt.meta.id, targetDir);
			assert.ok(resolvedMetaNamed);
			assert.equal(resolvedMetaNamed.meta.filename, "meta.json");
			assert.deepEqual(fs.readFileSync(resolvedMetaNamed.filePath), metaNamedBytes);

			closeAppDb(targetDir);
		}
	});

	it("dry-run merge and live merge both reject when target has a directory colliding at an incoming attachment path", async () => {
		const srcDir = makeTempDir("lh-audit-3-4-dir-collision-src-");
		const attBytes = Buffer.from("collision-test-attachment-bytes", "utf8");
		const stored = storeAttachment({
			bytes: attBytes,
			filename: "proof.txt",
			mimeType: "text/plain",
			dataDir: srcDir,
		});
		const attId = stored.meta.id;
		ensureProfileBootstrapped(srcDir);
		const db = getAppDb(srcDir);
		const now = new Date().toISOString();
		db.prepare(
			`INSERT INTO chats (
				id, version, title, kind, auto_title_pending,
				created_at, updated_at, modified_at,
				message_count, phase, pending_question, pending_problem
			) VALUES (?, ?, ?, 'teach', 0, ?, ?, ?, 1, 'probe', 0, 0)`,
		).run("chat-collision", CURRENT_CHAT_VERSION, "Collision", now, now, now);
		db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run(
			"chat-collision",
			JSON.stringify([
				{
					id: "m1",
					role: "user",
					content: `Collision ref /api/attachments/${attId}`,
				},
			]),
		);

		const snap = createBackupSnapshotV2({ dataDir: srcDir, reason: "manual" });
		const archivePath = path.join(srcDir, ".backups", `${snap.id}.tar.gz`);

		// Case 1: Empty directory in targetDir at exact binary path attachments/<attId>/proof.txt
		for (const dryRun of [true, false]) {
			const targetDir = makeTempDir(`lh-audit-3-4-dir-bin-${dryRun ? "dry" : "live"}-`);
			fs.mkdirSync(path.join(targetDir, "attachments", attId, "proof.txt"), { recursive: true });
			await assert.rejects(
				() =>
					restoreFromArchiveSourceV2Async({
						source: archivePath,
						targetDir,
						mode: "merge",
						dryRun,
						safetyReason: "pre-restore",
					}),
				/attachment|resolveAttachmentFile|integrity|collision/i,
				`merge (dryRun=${dryRun}) must reject directory collision at binary path`,
			);
		}

		// Case 2: Empty directory in targetDir at exact metadata path attachments/<attId>.meta.json
		for (const dryRun of [true, false]) {
			const targetDir = makeTempDir(`lh-audit-3-4-dir-meta-${dryRun ? "dry" : "live"}-`);
			fs.mkdirSync(path.join(targetDir, "attachments", `${attId}.meta.json`), { recursive: true });
			await assert.rejects(
				() =>
					restoreFromArchiveSourceV2Async({
						source: archivePath,
						targetDir,
						mode: "merge",
						dryRun,
						safetyReason: "pre-restore",
					}),
				/attachment|resolveAttachmentFile|integrity|collision/i,
				`merge (dryRun=${dryRun}) must reject directory collision at metadata path`,
			);
		}
	});
});
