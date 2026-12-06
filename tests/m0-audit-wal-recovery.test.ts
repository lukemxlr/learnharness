import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";

const ISOLATED_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-wal-recovery-"));
process.env.LH_DATA_DIR = path.join(ISOLATED_ROOT, "default-data");
process.env.LH_AUTH_FILE = path.join(ISOLATED_ROOT, "auth.json");

const { closeAllAppDbs, closeAppDb, resolveAppDbPath } = await import("../src/store/sqlite/db.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { PROFILE_LOCK_FILENAME, releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { createBackupSnapshotV2, recoverInterruptedBackupRestoreV2 } = await import("../src/server/backups-v2.ts");

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function makeTempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(ISOLATED_ROOT, prefix));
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

async function killAndWait(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return;
	const exited = new Promise<void>((resolve) => {
		child.once("exit", () => resolve());
	});
	child.kill("SIGKILL");
	await exited;
}

function runFreshRecoveryAndReadChats(targetDir: string): {
	chats: Array<{ id: string; title: string; messages: Array<{ content: unknown }> }>;
	secondRecoveryOk: boolean;
} {
	const script = `
		import { recoverInterruptedBackupRestoreV2 } from "./src/server/backups-v2.ts";
		import { createSqliteChatStore } from "./src/store/sqlite/chats.ts";
		import { closeAppDb } from "./src/store/sqlite/db.ts";
		import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";

		const dir = process.env.LH_TARGET_DIR;
		recoverInterruptedBackupRestoreV2(dir);
		// Second recovery run must be a clean, non-destructive no-op
		recoverInterruptedBackupRestoreV2(dir);
		const boot = bootstrapProfileStorage(dir);
		if (!boot.ok) throw new Error("bootstrap failed: " + boot.code + " " + boot.error);

		const store = createSqliteChatStore(dir);
		const summaries = store.listChats();
		const chats = summaries.map((s) => {
			const full = store.getChat(s.id);
			return { id: s.id, title: s.title, messages: full?.messages ?? [] };
		});
		closeAppDb(dir);
		process.stdout.write(JSON.stringify({ chats, secondRecoveryOk: true }));
	`;
	const res = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
		cwd: REPO_ROOT,
		env: { ...process.env, LH_DATA_DIR: targetDir, LH_TARGET_DIR: targetDir },
		encoding: "utf8",
		timeout: 20_000,
	});
	assert.equal(
		res.status,
		0,
		`fresh recovery child failed (status=${String(res.status)}, stderr=${res.stderr}, stdout=${res.stdout})`,
	);
	return JSON.parse(res.stdout.trim()) as {
		chats: Array<{ id: string; title: string; messages: Array<{ content: unknown }> }>;
		secondRecoveryOk: boolean;
	};
}

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	try {
		fs.rmSync(ISOLATED_ROOT, { recursive: true, force: true });
	} catch {
		/* best-effort cleanup */
	}
});

describe("Audit WAL-Recovery nach Prozessabbruch beim Backup-Merge", () => {
	it("preserves a committed WAL-only chat entry when merge child is abruptly SIGKILLed before DB swap and recovered in a fresh process (and 2nd recovery is a safe no-op)", async () => {
		const sourceDir = makeTempDir("wal-rec-source-");
		openChatStore(sourceDir).createChat("Incoming Backup Chat");
		const backup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const archivePath = path.join(sourceDir, ".backups", `${backup.id}.tar.gz`);
		closeAppDb(sourceDir);

		const targetDir = makeTempDir("wal-rec-target-");
		const targetStore = openChatStore(targetDir);
		targetStore.createChat("Base Target Chat");
		closeAppDb(targetDir);

		// Child runs a real merge, writes .replace-journal.json, commits a WAL-only row (wal_autocheckpoint=0)
		// BEFORE DB swap, signals READY_TO_KILL, and waits to be externally SIGKILLed (no close/checkpoint!).
		const childScript = `
			import { DatabaseSync } from "node:sqlite";
			import { restoreFromArchiveSourceV2Async } from "./src/server/backups-v2.ts";
			import { resolveAppDbPath } from "./src/store/sqlite/db.ts";

			const targetDir = process.env.LH_TARGET_DIR;
			const archivePath = process.env.LH_ARCHIVE_PATH;
			let heldDb = null;

			await restoreFromArchiveSourceV2Async({
				source: archivePath,
				targetDir,
				mode: "merge",
				dryRun: false,
				safetyReason: "pre-restore",
				onAfterJournalWriteForTest() {
					const liveDbPath = resolveAppDbPath(targetDir);
					heldDb = new DatabaseSync(liveDbPath);
					heldDb.exec("PRAGMA journal_mode = WAL;");
					heldDb.exec("PRAGMA wal_autocheckpoint = 0;");
					const now = "2026-07-02T10:00:00.000Z";
					heldDb.prepare(
						"INSERT INTO chats (id, version, title, kind, auto_title_pending, created_at, updated_at, modified_at, message_count, phase, pending_question, pending_problem) VALUES (?, 2, ?, 'teach', 0, ?, ?, ?, 1, 'probing', 0, 0)"
					).run("chat_wal_only_1", "WAL-Only Committed Chat", now, now, now);
					heldDb.prepare(
						"INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)"
					).run(
						"chat_wal_only_1",
						JSON.stringify([{ id: "msg_wal_1", role: "user", content: "Committed strictly in WAL before SIGKILL", timestamp: 1751450400000 }])
					);
					process.stdout.write("READY_TO_KILL\\n");
					// Keep process & DB handle alive until externally SIGKILLed (no exit hooks, no checkpoint)
					Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
				},
			});
		`;

		const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", childScript], {
			cwd: REPO_ROOT,
			env: { ...process.env, LH_DATA_DIR: targetDir, LH_TARGET_DIR: targetDir, LH_ARCHIVE_PATH: archivePath },
			stdio: ["ignore", "pipe", "pipe"],
		});

		try {
			await new Promise<void>((resolve, reject) => {
				let stdout = "";
				let stderr = "";
				const timer = setTimeout(
					() => reject(new Error(`merge crash child timed out (stderr=${stderr})`)),
					20_000,
				);
				child.stdout?.on("data", (chunk: Buffer) => {
					stdout += chunk.toString("utf8");
					if (stdout.includes("READY_TO_KILL")) {
						clearTimeout(timer);
						resolve();
					}
				});
				child.stderr?.on("data", (chunk: Buffer) => {
					stderr += chunk.toString("utf8");
				});
				child.once("exit", (code) => {
					clearTimeout(timer);
					reject(new Error(`merge crash child exited early (${String(code)}, stderr=${stderr})`));
				});
			});
		} finally {
			await killAndWait(child);
		}

		// Documented offline lock removal ONLY (never touch DB or -wal/-shm or restore journal!)
		const lockPath = path.join(targetDir, PROFILE_LOCK_FILENAME);
		if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);

		const liveDbPath = resolveAppDbPath(targetDir);
		const liveWalPath = `${liveDbPath}-wal`;
		assert.equal(fs.existsSync(liveWalPath), true, "precondition: learnharness.db-wal must exist after SIGKILL");
		assert.ok(fs.statSync(liveWalPath).size > 32, "precondition: learnharness.db-wal must contain committed frames");

		// Prove the committed entry exists ONLY in -wal, NOT yet in main learnharness.db!
		const mainOnlyCopy = path.join(makeTempDir("wal-only-proof-"), "main-only.db");
		fs.copyFileSync(liveDbPath, mainOnlyCopy);
		const proofDb = new DatabaseSync(mainOnlyCopy, { readOnly: true });
		try {
			const rowInMainOnly = proofDb.prepare("SELECT id FROM chats WHERE id = ?").get("chat_wal_only_1");
			assert.equal(rowInMainOnly, undefined, "precondition: committed entry must live ONLY in -wal, not in main DB");
		} finally {
			proofDb.close();
		}

		// Run startup recovery in a FRESH process (no in-memory state from crashed child!) + 2nd recovery pass
		const result = runFreshRecoveryAndReadChats(targetDir);
		assert.equal(result.secondRecoveryOk, true);

		const walChat = result.chats.find((c) => c.id === "chat_wal_only_1");
		assert.ok(
			walChat,
			`expected WAL-only committed chat to survive startup recovery, found chats: ${result.chats.map((c) => c.title).join(", ")}`,
		);
		assert.equal(walChat.title, "WAL-Only Committed Chat");
		assert.equal(walChat.messages.length, 1);
		assert.equal(walChat.messages[0]?.content, "Committed strictly in WAL before SIGKILL");

		// Verify base chat also survived and rollback/stage dirs were cleaned up
		assert.ok(result.chats.some((c) => c.title === "Base Target Chat"));
		const leftovers = fs
			.readdirSync(targetDir)
			.filter((name) => name.startsWith(".restore-rollback-") || name.startsWith(".restore-stage-"));
		assert.deepEqual(leftovers, [], "recovery must clean up rollback and staging directories");
	});

	it("aborts clearly without deleting files on suspicion when journal and disk state are contradictory", () => {
		// Case A: phase="pre_db_swap" but BOTH rollbackDir/learnharness.db AND targetDir/learnharness.db exist alongside a non-empty WAL
		const dirA = makeTempDir("wal-rec-contradict-both-");
		openChatStore(dirA).createChat("Original Chat A");
		closeAppDb(dirA);
		const dbA = resolveAppDbPath(dirA);
		const walA = `${dbA}-wal`;
		const rollbackA = path.join(dirA, ".restore-rollback-00000000-0000-4000-8000-000000000001");
		fs.mkdirSync(rollbackA, { recursive: true });
		fs.copyFileSync(dbA, path.join(rollbackA, "learnharness.db"));
		fs.writeFileSync(walA, Buffer.alloc(64, 0x11));
		const journalA = path.join(rollbackA, ".replace-journal.json");
		fs.writeFileSync(
			journalA,
			JSON.stringify({ version: 2, targets: ["learnharness.db"], originals: ["learnharness.db"], phase: "pre_db_swap" }),
		);

		assert.throws(
			() => recoverInterruptedBackupRestoreV2(dirA),
			/contradictory|inconsistent|ambiguous/i,
			"must abort when pre_db_swap has both live and detached DB on disk",
		);
		// Zero files deleted on suspicion!
		assert.equal(fs.existsSync(dbA), true);
		assert.equal(fs.existsSync(walA), true);
		assert.equal(fs.existsSync(path.join(rollbackA, "learnharness.db")), true);
		assert.equal(fs.existsSync(journalA), true);

		// Case B: phase="pre_db_swap" with detached original DB, no live DB, but corrupt/mismatched WAL header
		const dirB = makeTempDir("wal-rec-contradict-badwal-");
		openChatStore(dirB).createChat("Original Chat B");
		closeAppDb(dirB);
		const dbB = resolveAppDbPath(dirB);
		const walB = `${dbB}-wal`;
		const rollbackB = path.join(dirB, ".restore-rollback-00000000-0000-4000-8000-000000000002");
		fs.mkdirSync(rollbackB, { recursive: true });
		fs.renameSync(dbB, path.join(rollbackB, "learnharness.db"));
		fs.writeFileSync(walB, Buffer.from("NOT_A_VALID_SQLITE_WAL_HEADER_1234567890"));
		const journalB = path.join(rollbackB, ".replace-journal.json");
		fs.writeFileSync(
			journalB,
			JSON.stringify({ version: 2, targets: ["learnharness.db"], originals: ["learnharness.db"], phase: "pre_db_swap" }),
		);

		assert.throws(
			() => recoverInterruptedBackupRestoreV2(dirB),
			/wal|contradictory|inconsistent|mismatch/i,
			"must abort when pre_db_swap has a corrupt/mismatched WAL file",
		);
		assert.equal(fs.existsSync(walB), true);
		assert.equal(fs.existsSync(path.join(rollbackB, "learnharness.db")), true);
		assert.equal(fs.existsSync(journalB), true);

		// Case C: legacy v2 journal WITHOUT phase field + non-empty WAL on disk -> ambiguous ownership, must abort without deleting WAL!
		const dirC = makeTempDir("wal-rec-contradict-legacy-wal-");
		openChatStore(dirC).createChat("Original Chat C");
		closeAppDb(dirC);
		const dbC = resolveAppDbPath(dirC);
		const walC = `${dbC}-wal`;
		const rollbackC = path.join(dirC, ".restore-rollback-00000000-0000-4000-8000-000000000003");
		fs.mkdirSync(rollbackC, { recursive: true });
		fs.renameSync(dbC, path.join(rollbackC, "learnharness.db"));
		fs.writeFileSync(walC, Buffer.alloc(64, 0x22));
		const journalC = path.join(rollbackC, ".replace-journal.json");
		fs.writeFileSync(
			journalC,
			JSON.stringify({ version: 2, targets: ["learnharness.db"], originals: ["learnharness.db"] }),
		);

		assert.throws(
			() => recoverInterruptedBackupRestoreV2(dirC),
			/wal|phase|ambiguous|contradictory|inconsistent/i,
			"must abort when journal lacks phase and a non-empty WAL exists",
		);
		assert.equal(fs.existsSync(walC), true);
		assert.equal(fs.existsSync(path.join(rollbackC, "learnharness.db")), true);
		assert.equal(fs.existsSync(journalC), true);
	});

	it("reunites a detached original DB in rollbackDir with its matching WAL on pre_db_swap recovery and preserves WAL-only entry content", async () => {
		const targetDir = makeTempDir("wal-rec-detached-target-");
		openChatStore(targetDir).createChat("Base Detached Chat");
		closeAppDb(targetDir);

		// Create a real WAL-only commit on targetDir/learnharness.db in a child killed with SIGKILL so -wal is not checkpointed
		const writerScript = `
			import { DatabaseSync } from "node:sqlite";
			import { resolveAppDbPath } from "./src/store/sqlite/db.ts";
			const db = new DatabaseSync(resolveAppDbPath(process.env.LH_TARGET_DIR));
			db.exec("PRAGMA journal_mode = WAL;");
			db.exec("PRAGMA wal_autocheckpoint = 0;");
			const now = "2026-07-02T11:00:00.000Z";
			db.prepare(
				"INSERT INTO chats (id, version, title, kind, auto_title_pending, created_at, updated_at, modified_at, message_count, phase, pending_question, pending_problem) VALUES (?, 2, ?, 'teach', 0, ?, ?, ?, 1, 'probing', 0, 0)"
			).run("chat_detached_wal_1", "Detached WAL-Only Chat", now, now, now);
			db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run(
				"chat_detached_wal_1",
				JSON.stringify([{ id: "msg_det_1", role: "user", content: "Detached WAL payload survives", timestamp: 1751454000000 }])
			);
			process.stdout.write("READY\\n");
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
		`;
		const writer = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", writerScript], {
			cwd: REPO_ROOT,
			env: { ...process.env, LH_DATA_DIR: targetDir, LH_TARGET_DIR: targetDir },
			stdio: ["ignore", "pipe", "pipe"],
		});
		try {
			await new Promise<void>((resolve, reject) => {
				let out = "";
				const timer = setTimeout(() => reject(new Error("wal writer timed out")), 15_000);
				writer.stdout?.on("data", (c: Buffer) => {
					out += c.toString("utf8");
					if (out.includes("READY")) {
						clearTimeout(timer);
						resolve();
					}
				});
				writer.once("exit", (code) => {
					clearTimeout(timer);
					reject(new Error(`wal writer exited early (${String(code)})`));
				});
			});
		} finally {
			await killAndWait(writer);
		}

		// Simulate crash right AFTER detaching learnharness.db into rollbackDir (with pre_db_swap journal) while -wal stayed in targetDir
		const liveDbPath = resolveAppDbPath(targetDir);
		const rollbackDir = path.join(targetDir, ".restore-rollback-00000000-0000-4000-8000-000000000099");
		fs.mkdirSync(rollbackDir, { recursive: true });
		fs.renameSync(liveDbPath, path.join(rollbackDir, "learnharness.db"));
		fs.writeFileSync(
			path.join(rollbackDir, ".replace-journal.json"),
			JSON.stringify({ version: 2, targets: ["learnharness.db"], originals: ["learnharness.db"], phase: "pre_db_swap" }),
		);

		const result = runFreshRecoveryAndReadChats(targetDir);
		assert.equal(result.secondRecoveryOk, true);
		const recovered = result.chats.find((c) => c.id === "chat_detached_wal_1");
		assert.ok(recovered, "detached original DB must be reunited with its WAL");
		assert.equal(recovered.title, "Detached WAL-Only Chat");
		assert.equal(recovered.messages[0]?.content, "Detached WAL payload survives");
	});

	it("restores original DB and expected content when journal already says db_swapped but the new DB was not placed yet", () => {
		const targetDir = makeTempDir("wal-rec-dbswapped-before-place-");
		const store = openChatStore(targetDir);
		const chat = store.createChat("Original Pre-Swap Chat");
		store.saveMessages(chat.id, [
			{
				id: "msg_preswap_1",
				role: "user",
				content: "Must survive db_swapped before DB placement",
				timestamp: 1_751_457_600_000,
			},
		]);
		closeAppDb(targetDir);

		// Fixture: exact disk state after writing phase="db_swapped" and BEFORE rename(mergedDbPath -> liveDbPath)
		const liveDbPath = resolveAppDbPath(targetDir);
		const rollbackDir = path.join(targetDir, ".restore-rollback-00000000-0000-4000-8000-000000000101");
		fs.mkdirSync(rollbackDir, { recursive: true });
		fs.renameSync(liveDbPath, path.join(rollbackDir, "learnharness.db"));
		fs.writeFileSync(
			path.join(rollbackDir, ".replace-journal.json"),
			JSON.stringify({ version: 2, targets: ["learnharness.db"], originals: ["learnharness.db"], phase: "db_swapped" }),
		);
		assert.equal(fs.existsSync(liveDbPath), false, "precondition: new DB was not placed into targetDir yet");

		const result = runFreshRecoveryAndReadChats(targetDir);
		assert.equal(result.secondRecoveryOk, true);
		const recovered = result.chats.find((c) => c.id === chat.id);
		assert.ok(recovered, "original DB must be restored when crash happened after db_swapped journal write and before swap");
		assert.equal(recovered.title, "Original Pre-Swap Chat");
		assert.equal(recovered.messages.length, 1);
		assert.equal(recovered.messages[0]?.content, "Must survive db_swapped before DB placement");

		const leftovers = fs
			.readdirSync(targetDir)
			.filter((name) => name.startsWith(".restore-rollback-") || name.startsWith(".restore-stage-"));
		assert.deepEqual(leftovers, [], "recovery must clean up rollback and staging directories");
	});

	it("preserves WAL-only entry content and cleans up leftover journal when a second recovery runs after DB was already moved back", async () => {
		const targetDir = makeTempDir("wal-rec-interrupted-recovery-");
		openChatStore(targetDir).createChat("Base Interrupted Recovery Chat");
		closeAppDb(targetDir);

		// Create a real WAL-only commit on targetDir/learnharness.db via abrupt SIGKILL (no checkpoint)
		const writerScript = `
			import { DatabaseSync } from "node:sqlite";
			import { resolveAppDbPath } from "./src/store/sqlite/db.ts";
			const db = new DatabaseSync(resolveAppDbPath(process.env.LH_TARGET_DIR));
			db.exec("PRAGMA journal_mode = WAL;");
			db.exec("PRAGMA wal_autocheckpoint = 0;");
			const now = "2026-07-02T12:00:00.000Z";
			db.prepare(
				"INSERT INTO chats (id, version, title, kind, auto_title_pending, created_at, updated_at, modified_at, message_count, phase, pending_question, pending_problem) VALUES (?, 2, ?, 'teach', 0, ?, ?, ?, 1, 'probing', 0, 0)"
			).run("chat_double_crash_wal_1", "Double-Crash WAL Chat", now, now, now);
			db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run(
				"chat_double_crash_wal_1",
				JSON.stringify([{ id: "msg_dc_1", role: "user", content: "Survives interrupted recovery and 2nd pass", timestamp: 1751461200000 }])
			);
			process.stdout.write("READY\\n");
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
		`;
		const writer = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", writerScript], {
			cwd: REPO_ROOT,
			env: { ...process.env, LH_DATA_DIR: targetDir, LH_TARGET_DIR: targetDir },
			stdio: ["ignore", "pipe", "pipe"],
		});
		try {
			await new Promise<void>((resolve, reject) => {
				let out = "";
				const timer = setTimeout(() => reject(new Error("wal writer timed out")), 15_000);
				writer.stdout?.on("data", (c: Buffer) => {
					out += c.toString("utf8");
					if (out.includes("READY")) {
						clearTimeout(timer);
						resolve();
					}
				});
				writer.once("exit", (code) => {
					clearTimeout(timer);
					reject(new Error(`wal writer exited early (${String(code)})`));
				});
			});
		} finally {
			await killAndWait(writer);
		}

		// Fixture: exact disk state of a recovery interrupted AFTER rename(saved -> live) for learnharness.db
		// and BEFORE restoring remaining target ("prompts") and unlinking .replace-journal.json
		const liveDbPath = resolveAppDbPath(targetDir);
		const liveWalPath = `${liveDbPath}-wal`;
		assert.equal(fs.existsSync(liveDbPath), true);
		assert.ok(fs.statSync(liveWalPath).size > 32, "precondition: non-empty WAL exists");

		const rollbackDir = path.join(targetDir, ".restore-rollback-00000000-0000-4000-8000-000000000102");
		fs.mkdirSync(path.join(rollbackDir, "prompts"), { recursive: true });
		fs.writeFileSync(path.join(rollbackDir, "prompts", "saved.md"), "Original prompt override\n", "utf8");
		fs.writeFileSync(
			path.join(rollbackDir, ".replace-journal.json"),
			JSON.stringify({
				version: 2,
				targets: ["learnharness.db", "prompts"],
				originals: ["learnharness.db", "prompts"],
				phase: "pre_db_swap",
			}),
		);

		const result = runFreshRecoveryAndReadChats(targetDir);
		assert.equal(result.secondRecoveryOk, true);
		const recovered = result.chats.find((c) => c.id === "chat_double_crash_wal_1");
		assert.ok(recovered, "WAL-only committed chat must survive recovery retry after interrupted rollback");
		assert.equal(recovered.title, "Double-Crash WAL Chat");
		assert.equal(recovered.messages.length, 1);
		assert.equal(recovered.messages[0]?.content, "Survives interrupted recovery and 2nd pass");

		// Remaining target restored and journal/rollback dir cleaned up
		assert.equal(
			fs.readFileSync(path.join(targetDir, "prompts", "saved.md"), "utf8"),
			"Original prompt override\n",
		);
		const leftovers = fs
			.readdirSync(targetDir)
			.filter((name) => name.startsWith(".restore-rollback-") || name.startsWith(".restore-stage-"));
		assert.deepEqual(leftovers, [], "retry recovery must remove leftover journal and rollback directory");
	});
});
