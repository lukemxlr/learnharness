import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { CURRENT_CHAT_VERSION } from "../src/core/contracts/chat.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

// Isolate LH_DATA_DIR and LH_AUTH_FILE BEFORE dynamic imports so real profiles are never touched.
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-b08-backup-merge-review-"));
const ACTIVE_DIR = path.join(ROOT, "active");
process.env.LH_DATA_DIR = ACTIVE_DIR;
process.env.LH_AUTH_FILE = path.join(ROOT, "auth.json");

const { newThinkingMessage } = await import("../src/core/native-messages.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs, closeAppDb, getAppDb, resolveAppDbPath } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { readPracticeReview, writePracticeReview } = await import("../src/store/sqlite/practice-review.ts");
const { patchPracticeReport, readPracticeReport } = await import("../src/server/practice-report.ts");
const {
	createBackupSnapshotV2Async,
	restoreBackupSnapshotV2Async,
	restoreFromArchiveSourceV2Async,
} = await import("../src/server/backups-v2.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(ROOT, { recursive: true, force: true });
});

function makeProfileDir(name: string): string {
	const dir = path.join(ROOT, name);
	fs.mkdirSync(dir, { recursive: true });
	const boot = bootstrapProfileStorage(dir);
	assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed (${boot.code}): ${boot.error}`);
	if (boot.ok) boot.lease.release();
	return dir;
}

function makePracticeMessages(problemId = "p1", statement = "Solve 2 + 2"): LhMessage[] {
	return [
		{
			role: "assistant",
			api: "faux", provider: "synthetic", model: "synthetic-problem",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			id: `m_${problemId}`,
			timestamp: 100,
			stopReason: "toolUse",
			content: [
				{
					type: "toolCall",
					id: problemId,
					name: "problem",
					arguments: { statement, mode: "recall", modelSolution: "4" },
				},
			],
		},
		{
			role: "toolResult",
			id: `r_${problemId}`,
			toolCallId: problemId,
			toolName: "problem",
			timestamp: 101,
			isError: false,
			content: [],
			details: null,
		},
		newThinkingMessage(problemId, "4"),
	];
}

function seedPracticeChatWithReview(
	dataDir: string,
	opts: {
		id: string;
		title: string;
		modifiedAt: string;
		version?: number;
		review?: { note: string; markedKeys: string[]; updatedAt: string };
	},
): void {
	const db = getAppDb(dataDir);
	db.prepare(
		`INSERT OR REPLACE INTO chats (
			id, version, title, kind, auto_title_pending,
			created_at, updated_at, modified_at,
			message_count, phase, pending_question, pending_problem
		) VALUES (?, ?, ?, 'practice', 0, '2026-05-01T00:00:00.000Z', ?, ?, 3, 'probe', 0, 0)`,
	).run(opts.id, opts.version ?? CURRENT_CHAT_VERSION, opts.title, opts.modifiedAt, opts.modifiedAt);
	db.prepare("INSERT OR REPLACE INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run(
		opts.id,
		JSON.stringify(makePracticeMessages()),
	);
	if (opts.review) {
		db.prepare(
			`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
			ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
		).run(
			`practice_review:${opts.id}`,
			opts.review.updatedAt,
			JSON.stringify({ note: opts.review.note, markedKeys: opts.review.markedKeys }),
		);
	}
}

describe("B08 #10: V2 backup merge preserves private practice review notes and marks", () => {
	it("restores private note and marks when a backed-up practice chat is deleted and restored via merge (and leaves dry-run read-only)", async () => {
		const activeDir = makeProfileDir("active");
		const chatStore = createSqliteChatStore(activeDir);
		const chat = chatStore.createChat("Synthetic Practice", "practice", { subject: "Math", topic: "Addition" });
		chatStore.saveMessages(chat.id, makePracticeMessages("p_synth", "1 + 1?"));

		const initial = readPracticeReport(chat.id);
		const itemKey = initial.report.items[0]!.key;
		const saved = patchPracticeReport(chat.id, {
			revision: initial.revision,
			note: "synth-note",
			markedKeys: [itemKey],
		});
		assert.deepEqual(saved.review, { note: "synth-note", markedKeys: [itemKey] });

		const snap = await createBackupSnapshotV2Async({
			dataDir: activeDir,
			reason: "manual",
			includeLibrary: false,
		});

		// Delete only this synthetic chat (also removes practice_review:<id>).
		assert.equal(chatStore.deleteChat(chat.id), true);
		assert.equal(chatStore.getChat(chat.id), null);
		assert.deepEqual(readPracticeReview(getAppDb(activeDir), chat.id), { note: "", markedKeys: [] });

		// Dry-run merge must preview restoration without mutating the live profile.
		const dry = await restoreBackupSnapshotV2Async({
			id: snap.id,
			mode: "merge",
			dryRun: true,
			dataDir: activeDir,
		});
		assert.equal(dry.dryRun, true);
		assert.equal(dry.mode, "merge");
		assert.equal(dry.chatsCreated, 1);
		assert.equal(dry.bytesWritten, 0);
		assert.equal(chatStore.getChat(chat.id), null);
		assert.deepEqual(readPracticeReview(getAppDb(activeDir), chat.id), { note: "", markedKeys: [] });

		// Live merge must restore both the chat and its private review note + marks.
		const merged = await restoreBackupSnapshotV2Async({
			id: snap.id,
			mode: "merge",
			dryRun: false,
			dataDir: activeDir,
		});
		assert.equal(merged.dryRun, false);
		assert.equal(merged.mode, "merge");
		assert.equal(merged.chatsCreated, 1);
		assert.ok(chatStore.getChat(chat.id), "deleted practice chat must be restored");
		assert.deepEqual(readPracticeReview(getAppDb(activeDir), chat.id), {
			note: "synth-note",
			markedKeys: [itemKey],
		});
		assert.deepEqual(readPracticeReport(chat.id).review, {
			note: "synth-note",
			markedKeys: [itemKey],
		});

		closeAppDb(activeDir);
	});

	it("imports private reviews for newly imported chats while preserving existing target chats and reviews", async () => {
		const targetDir = makeProfileDir("new-chat-target");
		const incomingDir = makeProfileDir("new-chat-incoming");

		seedPracticeChatWithReview(targetDir, {
			id: "chat_target_only",
			title: "Target Only",
			modifiedAt: "2026-05-01T10:00:00.000Z",
			review: {
				note: "keep target review",
				markedKeys: ["k_target"],
				updatedAt: "2026-05-01T10:05:00.000Z",
			},
		});

		seedPracticeChatWithReview(incomingDir, {
			id: "chat_new_import",
			title: "Incoming New Chat",
			modifiedAt: "2026-05-02T10:00:00.000Z",
			review: {
				note: "imported private note",
				markedKeys: ["k_inc_1", "k_inc_2"],
				updatedAt: "2026-05-02T10:05:00.000Z",
			},
		});

		const snap = await createBackupSnapshotV2Async({
			dataDir: incomingDir,
			reason: "manual",
			includeLibrary: false,
		});
		const archivePath = path.join(incomingDir, ".backups", `${snap.id}.tar.gz`);

		// Dry-run must not write the new chat or its review into target.
		const dry = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir,
			mode: "merge",
			dryRun: true,
			safetyReason: "pre-restore",
		});
		assert.equal(dry.chatsCreated, 1);
		assert.equal(dry.bytesWritten, 0);
		assert.equal(createSqliteChatStore(targetDir).getChat("chat_new_import"), null);
		assert.deepEqual(readPracticeReview(getAppDb(targetDir), "chat_new_import"), { note: "", markedKeys: [] });
		assert.deepEqual(readPracticeReview(getAppDb(targetDir), "chat_target_only"), {
			note: "keep target review",
			markedKeys: ["k_target"],
		});

		// Live merge imports the new chat + review and leaves target's unrelated review intact.
		const res = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		assert.equal(res.chatsCreated, 1);
		assert.ok(createSqliteChatStore(targetDir).getChat("chat_new_import"));
		assert.deepEqual(readPracticeReview(getAppDb(targetDir), "chat_new_import"), {
			note: "imported private note",
			markedKeys: ["k_inc_1", "k_inc_2"],
		});
		assert.deepEqual(readPracticeReview(getAppDb(targetDir), "chat_target_only"), {
			note: "keep target review",
			markedKeys: ["k_target"],
		});

		// Repeated merge is idempotent.
		const res2 = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		assert.equal(res2.chatsCreated, 0);
		assert.equal(res2.chatsSkipped, 1);
		assert.deepEqual(readPracticeReview(getAppDb(targetDir), "chat_new_import"), {
			note: "imported private note",
			markedKeys: ["k_inc_1", "k_inc_2"],
		});

		closeAppDb(targetDir);
		closeAppDb(incomingDir);
	});

	it("handles review collisions: preserves newer, equal-timestamp, cleared, and future-version target reviews, updates from newer incoming, and ignores orphans", async () => {
		const targetDir = makeProfileDir("collision-target");
		const incomingDir = makeProfileDir("collision-incoming");

		// 1. Target review is newer than incoming review -> preserve target.
		seedPracticeChatWithReview(targetDir, {
			id: "chat_target_newer",
			title: "Target Newer Review",
			modifiedAt: "2026-05-01T10:00:00.000Z",
			review: { note: "target newer", markedKeys: ["k_t"], updatedAt: "2026-05-05T10:00:00.000Z" },
		});
		seedPracticeChatWithReview(incomingDir, {
			id: "chat_target_newer",
			title: "Target Newer Review",
			modifiedAt: "2026-05-01T10:00:00.000Z",
			review: { note: "incoming older", markedKeys: ["k_i"], updatedAt: "2026-05-02T10:00:00.000Z" },
		});

		// 2. Target explicitly cleared its review after backup -> preserve empty cleared target review.
		seedPracticeChatWithReview(targetDir, {
			id: "chat_target_cleared",
			title: "Target Cleared",
			modifiedAt: "2026-05-01T10:00:00.000Z",
			review: { note: "", markedKeys: [], updatedAt: "2026-05-05T10:00:00.000Z" },
		});
		seedPracticeChatWithReview(incomingDir, {
			id: "chat_target_cleared",
			title: "Target Cleared",
			modifiedAt: "2026-05-01T10:00:00.000Z",
			review: { note: "old backup note", markedKeys: ["k_old"], updatedAt: "2026-05-02T10:00:00.000Z" },
		});

		// 3. Equal timestamps (tie) -> preserve target.
		seedPracticeChatWithReview(targetDir, {
			id: "chat_tie",
			title: "Tie",
			modifiedAt: "2026-05-01T10:00:00.000Z",
			review: { note: "target tie wins", markedKeys: ["k_tie_t"], updatedAt: "2026-05-03T10:00:00.000Z" },
		});
		seedPracticeChatWithReview(incomingDir, {
			id: "chat_tie",
			title: "Tie",
			modifiedAt: "2026-05-01T10:00:00.000Z",
			review: { note: "incoming tie loses", markedKeys: ["k_tie_i"], updatedAt: "2026-05-03T10:00:00.000Z" },
		});

		// 4. Incoming review is strictly newer than target review -> incoming wins.
		seedPracticeChatWithReview(targetDir, {
			id: "chat_inc_newer",
			title: "Incoming Newer Review",
			modifiedAt: "2026-05-01T10:00:00.000Z",
			review: { note: "target older", markedKeys: ["k_old"], updatedAt: "2026-05-02T10:00:00.000Z" },
		});
		seedPracticeChatWithReview(incomingDir, {
			id: "chat_inc_newer",
			title: "Incoming Newer Review",
			modifiedAt: "2026-05-01T10:00:00.000Z",
			review: { note: "incoming newer", markedKeys: ["k_new"], updatedAt: "2026-05-06T10:00:00.000Z" },
		});

		// 5. Target chat has no review row, incoming has review -> incoming review added.
		seedPracticeChatWithReview(targetDir, {
			id: "chat_target_no_review",
			title: "No Review Yet",
			modifiedAt: "2026-05-01T10:00:00.000Z",
		});
		seedPracticeChatWithReview(incomingDir, {
			id: "chat_target_no_review",
			title: "No Review Yet",
			modifiedAt: "2026-05-01T10:00:00.000Z",
			review: { note: "added from backup", markedKeys: ["k_added"], updatedAt: "2026-05-02T10:00:00.000Z" },
		});

		// 6. Future-schema chat on target -> never overwrite its review.
		seedPracticeChatWithReview(targetDir, {
			id: "chat_future",
			title: "Future Chat",
			modifiedAt: "2026-05-01T10:00:00.000Z",
			version: CURRENT_CHAT_VERSION + 1,
			review: { note: "future target note", markedKeys: ["k_fut"], updatedAt: "2026-05-01T10:00:00.000Z" },
		});
		seedPracticeChatWithReview(incomingDir, {
			id: "chat_future",
			title: "Future Chat",
			modifiedAt: "2026-05-09T10:00:00.000Z",
			review: { note: "incoming cannot touch future", markedKeys: ["k_bad"], updatedAt: "2026-05-09T10:00:00.000Z" },
		});

		// 7. Orphan review in incoming (no matching chat in incoming) must never be imported or overwrite target.
		seedPracticeChatWithReview(targetDir, {
			id: "chat_orphan_collision",
			title: "Target Real Chat",
			modifiedAt: "2026-05-01T10:00:00.000Z",
			review: { note: "target real note", markedKeys: ["k_real"], updatedAt: "2026-05-01T10:00:00.000Z" },
		});
		writePracticeReview(getAppDb(incomingDir), "chat_orphan_only", { note: "ghost", markedKeys: ["k_ghost"] });
		getAppDb(incomingDir)
			.prepare("INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)")
			.run(
				"practice_review:chat_orphan_collision",
				"2026-05-09T10:00:00.000Z",
				JSON.stringify({ note: "orphan hijack", markedKeys: ["k_bad"] }),
			);

		const snap = await createBackupSnapshotV2Async({
			dataDir: incomingDir,
			reason: "manual",
			includeLibrary: false,
		});
		const archivePath = path.join(incomingDir, ".backups", `${snap.id}.tar.gz`);

		await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});

		const db = getAppDb(targetDir);
		assert.deepEqual(readPracticeReview(db, "chat_target_newer"), { note: "target newer", markedKeys: ["k_t"] });
		assert.deepEqual(readPracticeReview(db, "chat_target_cleared"), { note: "", markedKeys: [] });
		assert.deepEqual(readPracticeReview(db, "chat_tie"), { note: "target tie wins", markedKeys: ["k_tie_t"] });
		assert.deepEqual(readPracticeReview(db, "chat_inc_newer"), { note: "incoming newer", markedKeys: ["k_new"] });
		assert.deepEqual(readPracticeReview(db, "chat_target_no_review"), {
			note: "added from backup",
			markedKeys: ["k_added"],
		});
		assert.deepEqual(readPracticeReview(db, "chat_future"), { note: "future target note", markedKeys: ["k_fut"] });
		assert.deepEqual(readPracticeReview(db, "chat_orphan_collision"), {
			note: "target real note",
			markedKeys: ["k_real"],
		});
		assert.equal(
			db.prepare("SELECT 1 FROM kv_state WHERE key = 'practice_review:chat_orphan_only'").get(),
			undefined,
			"orphan practice_review row must not be imported",
		);

		closeAppDb(targetDir);
		closeAppDb(incomingDir);
	});

	it("rejects semantically invalid practice_review payloads on merge and dry-run without mutating target", async () => {
		const targetDir = makeProfileDir("invalid-review-target");
		const incomingDir = makeProfileDir("invalid-review-incoming");

		seedPracticeChatWithReview(targetDir, {
			id: "chat_safe",
			title: "Safe Target",
			modifiedAt: "2026-05-01T10:00:00.000Z",
			review: { note: "untouched", markedKeys: ["k1"], updatedAt: "2026-05-01T10:00:00.000Z" },
		});
		seedPracticeChatWithReview(incomingDir, {
			id: "chat_corrupt",
			title: "Corrupt Incoming",
			modifiedAt: "2026-05-02T10:00:00.000Z",
			review: { note: "ok", markedKeys: ["k1"], updatedAt: "2026-05-02T10:00:00.000Z" },
		});

		closeAppDb(incomingDir);
		const rawDb = new DatabaseSync(resolveAppDbPath(incomingDir));
		try {
			rawDb
				.prepare("UPDATE kv_state SET payload_json = ? WHERE key = 'practice_review:chat_corrupt'")
				.run(JSON.stringify({ note: 123, markedKeys: "not-an-array" }));
		} finally {
			rawDb.close();
		}

		const snap = await createBackupSnapshotV2Async({
			dataDir: incomingDir,
			reason: "manual",
			includeLibrary: false,
		});
		const archivePath = path.join(incomingDir, ".backups", `${snap.id}.tar.gz`);

		for (const dryRun of [true, false] as const) {
			await assert.rejects(
				restoreFromArchiveSourceV2Async({
					source: archivePath,
					targetDir,
					mode: "merge",
					dryRun,
					safetyReason: "pre-restore",
				}),
				/semantic validation/,
			);
			assert.deepEqual(readPracticeReview(getAppDb(targetDir), "chat_safe"), {
				note: "untouched",
				markedKeys: ["k1"],
			});
			assert.equal(createSqliteChatStore(targetDir).getChat("chat_corrupt"), null);
		}

		closeAppDb(targetDir);
		closeAppDb(incomingDir);
	});
});
