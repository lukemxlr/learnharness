import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

/**
 * M0-07-T1 acceptance tests: decoupled boot recovery, profile lifecycle authority,
 * pre-ready gate, 13-table schema validation, v0.8.2 migration and health contract.
 *
 * Every profile lives below a fresh os.tmpdir() root. LH_DATA_DIR is redirected
 * BEFORE importing config/health route so PATHS.data never points at repo/data
 * or a real user profile.
 */

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-07-"));
const HEALTH_DATA_DIR = path.join(TEST_ROOT, "health-default");
fs.mkdirSync(HEALTH_DATA_DIR, { recursive: true });
process.env.LH_DATA_DIR = HEALTH_DATA_DIR;
process.env.LH_AUTH_FILE = path.join(TEST_ROOT, "auth.json");

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const { PATHS } = await import("../config.ts");
const { GET: healthGet } = await import("../app/api/health/route.ts");
const {
	bootstrapProfileStorage,
	performGracefulProfileShutdown,
} = await import("../src/server/profile-bootstrap.ts");
const {
	acquireProfileOwnerLock,
	assertProfilePathWritable,
	beginLongRunningProfileOperation,
	endLongRunningProfileOperation,
	getProfileBootState,
	getProfileHealth,
	hasActiveLongRunningOperations,
	markProfileServiceReady,
	ProfileExclusiveLockError,
	ProfileLockError,
	ProfileNotBootstrappedError,
	ProfileQuarantinedError,
	PROFILE_LOCK_FILENAME,
	quarantineProfile,
	releaseAllProfileLocks,
	resetProcessShutdownForTest,
	resetProfileLifecycleForTest,
	setProfileBootState,
	withExclusiveProfileLock,
	withExclusiveProfileLockSync,
} = await import("../src/store/sqlite/profile-lock.ts");
const {
	closeAllAppDbs,
	closeAppDb,
	getAppDb,
	hasOpenAppDb,
	openAppDbWithToken,
	resolveAppDbPath,
} = await import("../src/store/sqlite/db.ts");
const {
	PROFILE_WORK_QUEUE_ORDER,
	enqueueNamedSerialWork,
	withAllProfileWorkQueues,
} = await import("../src/store/sqlite/queues.ts");

let dirSeq = 0;

function makeProfileDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(TEST_ROOT, `${prefix}-${++dirSeq}-`));
	return dir;
}

function insertFixtureChat(db: DatabaseSync, chatId: string, title: string): void {
	const now = "2026-12-06T10:00:00.000Z";
	db.prepare(
		`INSERT INTO chats (
			id, version, title, kind, auto_title_pending,
			created_at, updated_at, modified_at,
			message_count, phase, pending_question, pending_problem
		) VALUES (?, 1, ?, 'teach', 0, ?, ?, ?, 1, 'probe', 0, 0)`,
	).run(chatId, title, now, now, now);
	db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run(
		chatId,
		JSON.stringify([{ id: `msg_${chatId}`, role: "user", content: `payload ${title}`, timestamp: 1_765_000_000_000 }]),
	);
}

/** Create a valid DB through the controlled exclusive token opener (no bootstrap state). */
function createDbWithoutBootstrap(dir: string, chatId = "chat_fixture", title = "Fixture Chat"): void {
	withExclusiveProfileLockSync(dir, "test-fixture", (token) => {
		const db = openAppDbWithToken(dir, token);
		insertFixtureChat(db, chatId, title);
	});
	closeAppDb(dir);
}

function bootstrapProfileOk(dir: string) {
	const result = bootstrapProfileStorage(dir);
	if (!result.ok) assert.fail(`bootstrap failed (${result.code}): ${result.error}`);
	return result;
}

function seedBootstrappedProfile(dir: string, chatId: string, title: string): void {
	const boot = bootstrapProfileOk(dir);
	insertFixtureChat(getAppDb(dir), chatId, title);
	closeAppDb(dir);
	boot.lease.release();
	releaseAllProfileLocks();
	resetProfileLifecycleForTest(dir);
}

function cleanProfileDir(dir: string): void {
	closeAllAppDbs();
	releaseAllProfileLocks();
	resetProfileLifecycleForTest(dir);
	fs.rmSync(dir, { recursive: true, force: true });
	fs.mkdirSync(dir, { recursive: true });
}

function hashFile(filePath: string): string {
	return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function readChatTitles(dir: string): string[] {
	const db = getAppDb(dir);
	try {
		return (db.prepare("SELECT title FROM chats ORDER BY title").all() as Array<{ title: string }>).map((row) => row.title);
	} finally {
		closeAppDb(dir);
	}
}

function runNode(script: string, extraEnv: Record<string, string> = {}) {
	return spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
		cwd: REPO_ROOT,
		env: { ...process.env, ...extraEnv },
		encoding: "utf8",
		timeout: 120_000,
	});
}

function waitForChildReady(child: ChildProcess, marker: string, timeoutMs = 20_000): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		let stdout = "";
		let stderr = "";
		const timer = setTimeout(() => reject(new Error(`child timed out waiting for ${marker} (stderr=${stderr})`)), timeoutMs);
		child.stdout?.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
			if (stdout.includes(marker)) {
				clearTimeout(timer);
				resolve();
			}
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.once("exit", (code) => {
			clearTimeout(timer);
			reject(new Error(`child exited early with ${String(code)} before ${marker} (stderr=${stderr})`));
		});
	});
}

async function killAndWait(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return;
	const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
	child.kill("SIGKILL");
	await exited;
}

async function spawnLongLivedLockHolder(dir: string): Promise<ChildProcess> {
	const script = `
		import { acquireProfileOwnerLock } from "./src/store/sqlite/profile-lock.ts";
		acquireProfileOwnerLock(process.env.LH_TARGET_DIR);
		process.stdout.write("READY\\n");
		setInterval(() => {}, 60_000);
	`;
	const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], {
		cwd: REPO_ROOT,
		env: { ...process.env, LH_DATA_DIR: dir, LH_TARGET_DIR: dir },
		stdio: ["ignore", "pipe", "pipe"],
	});
	await waitForChildReady(child, "READY");
	return child;
}

async function spawnWalOnlyWriter(dir: string, chatId: string, title: string): Promise<void> {
	const script = `
		import { DatabaseSync } from "node:sqlite";
		import { resolveAppDbPath } from "./src/store/sqlite/db.ts";
		const db = new DatabaseSync(resolveAppDbPath(process.env.LH_TARGET_DIR));
		db.exec("PRAGMA journal_mode = WAL;");
		db.exec("PRAGMA wal_autocheckpoint = 0;");
		const now = "2026-12-06T11:00:00.000Z";
		db.prepare(
			"INSERT INTO chats (id, version, title, kind, auto_title_pending, created_at, updated_at, modified_at, message_count, phase, pending_question, pending_problem) VALUES (?, 1, ?, 'teach', 0, ?, ?, ?, 1, 'probe', 0, 0)"
		).run(${JSON.stringify(chatId)}, ${JSON.stringify(title)}, now, now, now);
		db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run(
			${JSON.stringify(chatId)},
			JSON.stringify([{ id: "msg_${chatId}", role: "user", content: "committed only in WAL", timestamp: 1765000000000 }])
		);
		process.stdout.write("READY\\n");
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
	`;
	const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
		cwd: REPO_ROOT,
		env: { ...process.env, LH_DATA_DIR: dir, LH_TARGET_DIR: dir },
		stdio: ["ignore", "pipe", "pipe"],
	});
	try {
		await waitForChildReady(child, "READY");
	} finally {
		await killAndWait(child);
	}
}

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	resetProfileLifecycleForTest(HEALTH_DATA_DIR);
	try {
		fs.rmSync(TEST_ROOT, { recursive: true, force: true });
	} catch {
		/* best-effort cleanup */
	}
});

describe("M0-07-T1 AC1: pre-ready gate rejects every direct DB access", () => {
	function assertPreReadyGate(dir: string): void {
		const beforeLock = fs.existsSync(path.join(dir, PROFILE_LOCK_FILENAME));
		const beforeDb = fs.existsSync(resolveAppDbPath(dir));
		assert.throws(
			() => getAppDb(dir),
			(err: unknown) => {
				assert.ok(err instanceof ProfileNotBootstrappedError, `expected ProfileNotBootstrappedError, got ${String(err)}`);
				assert.equal(err.code, "BOOT_IN_PROGRESS");
				assert.equal(err.retryable, true);
				assert.equal(err.status, 503);
				return true;
			},
		);
		assert.equal(fs.existsSync(path.join(dir, PROFILE_LOCK_FILENAME)), beforeLock, "gate must not create/remove .profile.lock");
		assert.equal(fs.existsSync(resolveAppDbPath(dir)), beforeDb, "gate must not create a DB on an empty/legacy profile");
	}

	it("throws on an empty directory and creates no DB or lock file", () => {
		const dir = makeProfileDir("ac1-empty");
		assertPreReadyGate(dir);
		assert.equal(fs.existsSync(path.join(dir, "learnharness.db")), false);
		assert.equal(fs.existsSync(path.join(dir, PROFILE_LOCK_FILENAME)), false);
	});

	it("throws on an existing learnharness.db without mutating it or creating a lock", () => {
		const dir = makeProfileDir("ac1-existing-db");
		createDbWithoutBootstrap(dir);
		const dbPath = resolveAppDbPath(dir);
		const hashBefore = hashFile(dbPath);
		assertPreReadyGate(dir);
		assert.equal(hashFile(dbPath), hashBefore, "existing DB must stay byte-identical");
		assert.equal(fs.existsSync(path.join(dir, PROFILE_LOCK_FILENAME)), false);
	});

	it("throws with a pending restore journal and leaves journal/rollback bytes untouched", () => {
		const dir = makeProfileDir("ac1-journal");
		createDbWithoutBootstrap(dir);
		const rollbackId = "00000000-0000-4000-8000-0000000000a1";
		const rollbackDir = path.join(dir, `.restore-rollback-${rollbackId}`);
		fs.mkdirSync(rollbackDir, { recursive: true });
		const dbPath = resolveAppDbPath(dir);
		fs.renameSync(dbPath, path.join(rollbackDir, "learnharness.db"));
		const journalPath = path.join(rollbackDir, ".replace-journal.json");
		fs.writeFileSync(
			journalPath,
			JSON.stringify({ version: 2, targets: ["learnharness.db"], originals: ["learnharness.db"] }),
			"utf8",
		);
		const journalBefore = fs.readFileSync(journalPath);
		assertPreReadyGate(dir);
		assert.deepEqual(fs.readFileSync(journalPath), journalBefore, "pending journal must remain untouched");
		assert.equal(fs.existsSync(path.join(rollbackDir, "learnharness.db")), true);
	});

	it("throws with legacy JSONs present, creating neither learnharness.db nor a lock", () => {
		const dir = makeProfileDir("ac1-legacy");
		fs.mkdirSync(path.join(dir, "chats"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, "chats", "chat_legacy_1.json"),
			JSON.stringify({
				id: "chat_legacy_1",
				version: 1,
				title: "Legacy Chat",
				createdAt: "2026-05-01T10:00:00.000Z",
				updatedAt: "2026-05-01T10:00:00.000Z",
				messages: [],
			}),
			"utf8",
		);
		assertPreReadyGate(dir);
		assert.equal(fs.existsSync(path.join(dir, "learnharness.db")), false);
		assert.equal(fs.existsSync(path.join(dir, PROFILE_LOCK_FILENAME)), false);
	});
});

describe("M0-07-T1 AC2: 13-table schema validation fails closed and quarantines", () => {
	it("drops a mandatory table -> BOOT_FAILED, quarantine, no DB handle, health 503 non-retryable", () => {
		const dir = makeProfileDir("ac2-schema");
		bootstrapProfileOk(dir);
		closeAppDb(dir);

		const raw = new DatabaseSync(resolveAppDbPath(dir));
		try {
			raw.exec("DROP TABLE observations;");
			raw.exec("PRAGMA user_version = 1;");
		} finally {
			raw.close();
		}

		const result = bootstrapProfileStorage(dir);
		assert.equal(result.ok, false);
		if (result.ok) throw new Error("unreachable");
		assert.equal(result.code, "BOOT_FAILED");
		assert.match(result.error, /missing required table\(s\): observations/i);

		const health = getProfileHealth(dir);
		assert.equal(health.ok, false);
		if (!health.ok) {
			assert.equal(health.status, 503);
			assert.equal(health.retryable, false);
			assert.equal(health.code, "BOOT_FAILED");
			assert.match(health.error, /missing required table\(s\): observations/i);
		}

		assert.throws(
			() => getAppDb(dir),
			(err: unknown) => {
				assert.ok(err instanceof ProfileQuarantinedError);
				assert.equal(err.code, "BOOT_FAILED");
				assert.equal(err.status, 503);
				assert.equal(err.retryable, false);
				return true;
			},
		);
		assert.equal(hasOpenAppDb(dir), false, "schema failure must not leave an open/cached DB handle");
	});
});

describe("M0-07-T1 AC3: V1/V2 restore recovery runs before migration and before DB open", () => {
	function writeJournal(dir: string, phase?: "pre_db_swap" | "db_swapped", suffix = "a1"): { rollbackDir: string; journalPath: string } {
		const rollbackDir = path.join(dir, `.restore-rollback-00000000-0000-4000-8000-0000000000${suffix}`);
		fs.mkdirSync(rollbackDir, { recursive: true });
		const journalPath = path.join(rollbackDir, ".replace-journal.json");
		fs.writeFileSync(
			journalPath,
			JSON.stringify({
				version: 2,
				targets: ["learnharness.db"],
				originals: ["learnharness.db"],
				...(phase ? { phase } : {}),
			}),
			"utf8",
		);
		return { rollbackDir, journalPath };
	}

	function detachDb(dir: string, rollbackDir: string): string {
		const liveDbPath = resolveAppDbPath(dir);
		fs.renameSync(liveDbPath, path.join(rollbackDir, "learnharness.db"));
		return liveDbPath;
	}

	it("(a) V1 journal without phase rolls back before opening the restored DB", () => {
		const dir = makeProfileDir("ac3-v1");
		seedBootstrappedProfile(dir, "chat_v1_original", "V1 Original Chat");
		const { rollbackDir, journalPath } = writeJournal(dir);
		detachDb(dir, rollbackDir);
		assert.equal(fs.existsSync(resolveAppDbPath(dir)), false);

		bootstrapProfileOk(dir);
		assert.deepEqual(readChatTitles(dir), ["V1 Original Chat"]);
		assert.equal(fs.existsSync(journalPath), false);
		assert.equal(fs.existsSync(rollbackDir), false);
	});

	it("(a2) V1 legacy-JSON journal (no phase, no DB) rolls back before v0.8.2 migration runs", () => {
		const dir = makeProfileDir("ac3-v1-legacy-json");
		const rollbackDir = path.join(dir, ".restore-rollback-00000000-0000-4000-8000-0000000000a2");
		fs.mkdirSync(path.join(rollbackDir, "chats"), { recursive: true });
		fs.writeFileSync(
			path.join(rollbackDir, "chats", "chat_v1_json.json"),
			JSON.stringify({
				id: "chat_v1_json",
				version: 2,
				title: "Restored V1 Legacy JSON Chat",
				createdAt: "2026-05-01T10:00:00.000Z",
				updatedAt: "2026-05-01T10:00:00.000Z",
				messages: [],
			}),
			"utf8",
		);
		// Partial/interrupted replacement chat left in live dir
		fs.mkdirSync(path.join(dir, "chats"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, "chats", "chat_partial_new.json"),
			JSON.stringify({
				id: "chat_partial_new",
				version: 2,
				title: "Interrupted New Chat",
				createdAt: "2026-05-02T10:00:00.000Z",
				updatedAt: "2026-05-02T10:00:00.000Z",
				messages: [],
			}),
			"utf8",
		);
		const journalPath = path.join(rollbackDir, ".replace-journal.json");
		fs.writeFileSync(
			journalPath,
			JSON.stringify({ targets: ["chats"], originals: ["chats"] }),
			"utf8",
		);

		const boot = bootstrapProfileOk(dir);
		assert.equal(boot.migration.status, "migrated");
		assert.deepEqual(readChatTitles(dir), ["Restored V1 Legacy JSON Chat"]);
		assert.equal(fs.existsSync(rollbackDir), false);
	});

	it("(b) V2 pre_db_swap preserves a valid non-empty WAL and the original DB data", async () => {
		const dir = makeProfileDir("ac3-v2-wal");
		seedBootstrappedProfile(dir, "chat_wal_base", "WAL Base Chat");
		await spawnWalOnlyWriter(dir, "chat_wal_only", "WAL-Only Chat");

		const liveDbPath = resolveAppDbPath(dir);
		const liveWalPath = `${liveDbPath}-wal`;
		assert.equal(fs.existsSync(liveWalPath), true, "precondition: WAL file must exist");
		assert.ok(fs.statSync(liveWalPath).size > 32, "precondition: WAL must contain committed frames");

		const { rollbackDir, journalPath } = writeJournal(dir, "pre_db_swap", "b2");
		detachDb(dir, rollbackDir);
		assert.equal(fs.existsSync(liveDbPath), false);
		assert.equal(fs.existsSync(liveWalPath), true, "precondition: WAL stays beside the target while the original DB is detached");

		bootstrapProfileOk(dir);
		assert.deepEqual(readChatTitles(dir), ["WAL Base Chat", "WAL-Only Chat"]);
		assert.equal(fs.existsSync(journalPath), false);
		assert.equal(fs.existsSync(rollbackDir), false);
		assert.deepEqual(
			fs.readdirSync(dir).filter((name) => name.startsWith(".restore-rollback-")),
			[],
			"recovery must clean up rollback dirs",
		);
	});

	it("(c) V2 db_swapped restores the original DB before opening", () => {
		const dir = makeProfileDir("ac3-v2-swapped");
		seedBootstrappedProfile(dir, "chat_swapped_original", "Swapped Original Chat");
		const { rollbackDir, journalPath } = writeJournal(dir, "db_swapped", "c3");
		detachDb(dir, rollbackDir);

		bootstrapProfileOk(dir);
		assert.deepEqual(readChatTitles(dir), ["Swapped Original Chat"]);
		assert.equal(fs.existsSync(journalPath), false);
		assert.equal(fs.existsSync(rollbackDir), false);
	});

	it("(d) .restore-committed markers and orphaned stage/transfer artifacts are cleaned up", () => {
		const dir = makeProfileDir("ac3-committed");
		seedBootstrappedProfile(dir, "chat_committed_base", "Committed Base Chat");
		const rollbackDir = path.join(dir, ".restore-rollback-00000000-0000-4000-8000-0000000000d4");
		fs.mkdirSync(rollbackDir, { recursive: true });
		fs.writeFileSync(path.join(rollbackDir, ".restore-committed"), "", "utf8");
		fs.writeFileSync(path.join(rollbackDir, "stale-original.txt"), "already committed", "utf8");
		const stageDir = path.join(dir, ".restore-stage-00000000-0000-4000-8000-0000000000d5");
		fs.mkdirSync(stageDir, { recursive: true });
		fs.writeFileSync(path.join(stageDir, "staged.txt"), "stale stage", "utf8");
		const transferPath = path.join(dir, ".restore-transfer-00000000-0000-4000-8000-0000000000d6.tar.gz");
		fs.writeFileSync(transferPath, "stale transfer", "utf8");

		bootstrapProfileOk(dir);
		assert.deepEqual(readChatTitles(dir), ["Committed Base Chat"]);
		assert.equal(fs.existsSync(rollbackDir), false);
		assert.equal(fs.existsSync(stageDir), false);
		assert.equal(fs.existsSync(transferPath), false);
	});
});

describe("M0-07-T1 AC4: v0.8.2 migration happens once at boot and is idempotent", () => {
	it("migrates legacy JSON + cleans orphaned .migrating files once, second boot opens DB directly", () => {
		const dir = makeProfileDir("ac4-migration");
		fs.mkdirSync(path.join(dir, "chats"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, "chats", "chat_legacy_boot.json"),
			JSON.stringify({
				id: "chat_legacy_boot",
				version: 1,
				title: "Legacy Boot Chat",
				createdAt: "2026-05-01T10:00:00.000Z",
				updatedAt: "2026-05-01T10:00:00.000Z",
				messages: [],
			}),
			"utf8",
		);
		fs.mkdirSync(path.join(dir, "learner"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, "learner", "competencies.json"),
			JSON.stringify([
				{
					id: "comp_legacy_boot",
					subject: "Mathematics",
					topic: "Algebra",
					title: "Legacy Competency",
					aliases: [],
					goalIds: [],
					roadmapNodeIds: [],
					createdAt: "2026-05-01T10:00:00.000Z",
					updatedAt: "2026-05-01T10:00:00.000Z",
				},
			]),
			"utf8",
		);
		const orphanBase = path.join(dir, "learnharness.db.migrating-deadbeef");
		fs.writeFileSync(orphanBase, "orphaned staging bytes", "utf8");
		fs.writeFileSync(`${orphanBase}-wal`, "stale wal", "utf8");
		fs.writeFileSync(`${orphanBase}-shm`, "stale shm", "utf8");

		const first = bootstrapProfileStorage(dir);
		assert.equal(first.ok, true, first.ok ? "" : `bootstrap failed: ${first.code} ${first.error}`);
		if (!first.ok) throw new Error("unreachable");
		assert.equal(first.migration.status, "migrated");
		assert.ok(first.migration.report !== null);
		assert.equal(first.migration.report?.counts.chats, 1);
		assert.equal(first.migration.report?.counts.competencies, 1);
		assert.equal(fs.existsSync(orphanBase), false);
		assert.equal(fs.existsSync(`${orphanBase}-wal`), false);
		assert.equal(fs.existsSync(`${orphanBase}-shm`), false);

		const dbPath = resolveAppDbPath(dir);
		assert.equal(fs.existsSync(dbPath), true);
		{
			const db = getAppDb(dir);
			assert.equal(Number((db.prepare("SELECT COUNT(*) AS c FROM chats").get() as { c: number }).c), 1);
			assert.equal(Number((db.prepare("SELECT COUNT(*) AS c FROM competencies").get() as { c: number }).c), 1);
		}
		closeAppDb(dir);
		first.lease.release();
		releaseAllProfileLocks();
		resetProfileLifecycleForTest(dir);
		assert.equal(fs.existsSync(path.join(dir, PROFILE_LOCK_FILENAME)), false, "clean shutdown must release .profile.lock");

		const second = bootstrapProfileStorage(dir);
		assert.equal(second.ok, true, second.ok ? "" : `second bootstrap failed: ${second.code} ${second.error}`);
		if (!second.ok) throw new Error("unreachable");
		assert.equal(second.migration.status, "skipped_target_exists");
		{
			const db = getAppDb(dir);
			assert.equal(Number((db.prepare("SELECT COUNT(*) AS c FROM chats").get() as { c: number }).c), 1, "no duplicate rows");
			assert.equal(Number((db.prepare("SELECT COUNT(*) AS c FROM competencies").get() as { c: number }).c), 1);
		}
		closeAppDb(dir);
		second.lease.release();
		releaseAllProfileLocks();
		resetProfileLifecycleForTest(dir);
	});
});

describe("M0-07-T1 AC5: differentiated lock/boot/quarantine health contract", () => {
	async function healthJson(): Promise<{ status: number; body: Record<string, unknown> }> {
		const response = await healthGet();
		return { status: response.status, body: (await response.json()) as Record<string, unknown> };
	}

	it("reports BOOT_IN_PROGRESS before, during and after bootstrap until serviceReady", async () => {
		cleanProfileDir(HEALTH_DATA_DIR);
		assert.equal(PATHS.data, HEALTH_DATA_DIR);

		let res = await healthJson();
		assert.equal(res.status, 503);
		assert.equal(res.body.ok, false);
		assert.equal(res.body.retryable, true);
		assert.equal(res.body.code, "BOOT_IN_PROGRESS");
		assert.equal(typeof res.body.error, "string");

		setProfileBootState(HEALTH_DATA_DIR, "bootstrapping");
		res = await healthJson();
		assert.equal(res.status, 503);
		assert.equal(res.body.code, "BOOT_IN_PROGRESS");
		assert.equal(res.body.retryable, true);

		bootstrapProfileOk(HEALTH_DATA_DIR);
		res = await healthJson();
		assert.equal(res.status, 503, "bootState ready but serviceReady false must stay temporary 503");
		assert.equal(res.body.code, "BOOT_IN_PROGRESS");
		assert.equal(res.body.retryable, true);

		markProfileServiceReady(HEALTH_DATA_DIR);
		res = await healthJson();
		assert.equal(res.status, 200);
		assert.deepEqual(res.body, { ok: true });
		cleanProfileDir(HEALTH_DATA_DIR);
	});

	it("maps active/stale/empty .profile.lock to permanent PROFILE_LOCKED 503 with lockPath", async () => {
		// Active foreign process
		cleanProfileDir(HEALTH_DATA_DIR);
		const holder = await spawnLongLivedLockHolder(HEALTH_DATA_DIR);
		try {
			const result = bootstrapProfileStorage(HEALTH_DATA_DIR);
			assert.equal(result.ok, false);
			if (result.ok) throw new Error("unreachable");
			assert.equal(result.code, "PROFILE_LOCKED");
			assert.equal(result.lockPath, path.join(HEALTH_DATA_DIR, PROFILE_LOCK_FILENAME));
			assert.equal(hasOpenAppDb(HEALTH_DATA_DIR), false);

			const res = await healthJson();
			assert.equal(res.status, 503);
			assert.equal(res.body.ok, false);
			assert.equal(res.body.retryable, false);
			assert.equal(res.body.code, "PROFILE_LOCKED");
			assert.equal(typeof res.body.error, "string");
			assert.equal(res.body.lockPath, path.join(HEALTH_DATA_DIR, PROFILE_LOCK_FILENAME));
		} finally {
			await killAndWait(holder);
			cleanProfileDir(HEALTH_DATA_DIR);
		}

		// Stale lock from a terminated process
		const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"], { encoding: "utf8" });
		assert.equal(dead.status, 0);
		assert.ok(typeof dead.pid === "number" && dead.pid > 0);
		fs.writeFileSync(
			path.join(HEALTH_DATA_DIR, PROFILE_LOCK_FILENAME),
			`${JSON.stringify({ version: 1, pid: dead.pid, ownerToken: "stale-token", acquiredAt: "2026-05-01T00:00:00.000Z" })}\n`,
			"utf8",
		);
		let result = bootstrapProfileStorage(HEALTH_DATA_DIR);
		assert.equal(result.ok, false);
		if (!result.ok) assert.equal(result.code, "PROFILE_LOCKED");
		let res = await healthJson();
		assert.equal(res.status, 503);
		assert.equal(res.body.code, "PROFILE_LOCKED");
		assert.equal(res.body.retryable, false);
		cleanProfileDir(HEALTH_DATA_DIR);

		// Empty/unreadable lock
		fs.writeFileSync(path.join(HEALTH_DATA_DIR, PROFILE_LOCK_FILENAME), "", "utf8");
		result = bootstrapProfileStorage(HEALTH_DATA_DIR);
		assert.equal(result.ok, false);
		if (!result.ok) assert.equal(result.code, "PROFILE_LOCKED");
		res = await healthJson();
		assert.equal(res.status, 503);
		assert.equal(res.body.code, "PROFILE_LOCKED");
		assert.equal(res.body.retryable, false);
		cleanProfileDir(HEALTH_DATA_DIR);
	});

	it("maps contradictory journal/WAL state and missing-table schema errors to permanent BOOT_FAILED 503", async () => {
		// Contradictory pre_db_swap journal: both live and rollback DB exist.
		cleanProfileDir(HEALTH_DATA_DIR);
		createDbWithoutBootstrap(HEALTH_DATA_DIR);
		const rollbackDir = path.join(HEALTH_DATA_DIR, ".restore-rollback-00000000-0000-4000-8000-0000000000e1");
		fs.mkdirSync(rollbackDir, { recursive: true });
		fs.copyFileSync(resolveAppDbPath(HEALTH_DATA_DIR), path.join(rollbackDir, "learnharness.db"));
		fs.writeFileSync(`${resolveAppDbPath(HEALTH_DATA_DIR)}-wal`, Buffer.alloc(64, 0x11));
		fs.writeFileSync(
			path.join(rollbackDir, ".replace-journal.json"),
			JSON.stringify({ version: 2, targets: ["learnharness.db"], originals: ["learnharness.db"], phase: "pre_db_swap" }),
			"utf8",
		);
		let result = bootstrapProfileStorage(HEALTH_DATA_DIR);
		assert.equal(result.ok, false);
		if (!result.ok) {
			assert.equal(result.code, "BOOT_FAILED");
			assert.match(result.error, /contradictory|inconsistent|ambiguous/i);
		}
		let res = await healthJson();
		assert.equal(res.status, 503);
		assert.equal(res.body.retryable, false);
		assert.equal(res.body.code, "BOOT_FAILED");
		assert.equal(hasOpenAppDb(HEALTH_DATA_DIR), false);
		cleanProfileDir(HEALTH_DATA_DIR);

		// Missing mandatory table at user_version=1.
		bootstrapProfileOk(HEALTH_DATA_DIR);
		closeAppDb(HEALTH_DATA_DIR);
		const raw = new DatabaseSync(resolveAppDbPath(HEALTH_DATA_DIR));
		try {
			raw.exec("DROP TABLE observations;");
			raw.exec("PRAGMA user_version = 1;");
		} finally {
			raw.close();
		}
		result = bootstrapProfileStorage(HEALTH_DATA_DIR);
		assert.equal(result.ok, false);
		if (!result.ok) {
			assert.equal(result.code, "BOOT_FAILED");
			assert.match(result.error, /missing required table\(s\): observations/i);
		}
		res = await healthJson();
		assert.equal(res.status, 503);
		assert.equal(res.body.retryable, false);
		assert.equal(res.body.code, "BOOT_FAILED");
		assert.equal(hasOpenAppDb(HEALTH_DATA_DIR), false);
		cleanProfileDir(HEALTH_DATA_DIR);
	});

	it("instrumentation.register() skips plugins and model catalog when boot fails", () => {
		const dir = makeProfileDir("ac5-instrumentation");
		fs.writeFileSync(path.join(dir, PROFILE_LOCK_FILENAME), "", "utf8");
		const child = spawnSync(
			process.execPath,
			[
				"--import",
				"tsx",
				"--input-type=module",
				"-e",
				`
				import { register } from "./instrumentation.ts";
				import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
				setDefaultAutoSelectFamilyAttemptTimeout(250);
				await register();
				const attemptTimeout = getDefaultAutoSelectFamilyAttemptTimeout();
				const catalog = globalThis[Symbol.for("lh.remote-model-catalog")];
				const plugins = globalThis.__lhPlugins;
				process.stdout.write("CHILD " + JSON.stringify({ catalog: catalog !== undefined, plugins: plugins !== undefined, attemptTimeout }) + "\\n");
				process.exit(0);
				`,
			],
			{
				cwd: REPO_ROOT,
				env: { ...process.env, LH_DATA_DIR: dir, NEXT_RUNTIME: "nodejs", NEXT_PHASE: "" },
				encoding: "utf8",
				timeout: 120_000,
			},
		);
		assert.equal(child.status, 0, child.stderr);
		const line = child.stdout.split(/\r?\n/).find((l) => l.startsWith("CHILD "));
		assert.ok(line, `missing CHILD result: ${child.stdout}`);
		assert.deepEqual(JSON.parse(line.slice("CHILD ".length)), { catalog: false, plugins: false, attemptTimeout: 2000 });
		assert.match(child.stderr, /Profile storage bootstrap failed/i);
		assert.equal(fs.existsSync(resolveAppDbPath(dir)), false, "failed boot must not open/create a DB");
	});

	it("assertProfilePathWritable blocks quarantined/exclusive profiles (incl. case variants) and allows unrelated dirs", () => {
		const quarantinedDir = makeProfileDir("ac5-quarantine-paths");
		quarantineProfile(quarantinedDir, new Error("quarantined for path test"), "PROFILE_QUARANTINED");
		assert.throws(
			() => assertProfilePathWritable(path.join(quarantinedDir, "nested", "x.json")),
			ProfileQuarantinedError,
		);
		if (process.platform === "win32") {
			assert.throws(
				() => assertProfilePathWritable(path.join(quarantinedDir.toUpperCase(), "nested", "x.json")),
				ProfileQuarantinedError,
				"case-variant paths on Windows must resolve to the same profile key",
			);
		}
		const unrelatedDir = makeProfileDir("ac5-unrelated");
		assert.doesNotThrow(() => assertProfilePathWritable(path.join(unrelatedDir, "x.json")));

		const exclusiveDir = makeProfileDir("ac5-exclusive-paths");
		withExclusiveProfileLockSync(exclusiveDir, "path-test", (token) => {
			assert.throws(
				() => assertProfilePathWritable(path.join(exclusiveDir, "x.json")),
				ProfileExclusiveLockError,
			);
			assert.doesNotThrow(() => assertProfilePathWritable(path.join(exclusiveDir, "x.json"), token));
		});
		resetProfileLifecycleForTest(quarantinedDir);
	});

	it("withAllProfileWorkQueues joins all canonical queues and serializes concurrent full-profile work", async () => {
		assert.deepEqual([...PROFILE_WORK_QUEUE_ORDER], ["backup", "library", "goals", "learner", "exam-sim", "activity"]);
		const log: string[] = [];
		const blockers = PROFILE_WORK_QUEUE_ORDER.map((name) =>
			enqueueNamedSerialWork(name, async () => {
				await new Promise((resolve) => setTimeout(resolve, 2));
				log.push(`blocked:${name}`);
			}),
		);
		const full = withAllProfileWorkQueues(async () => {
			log.push("inside");
			return 42;
		});
		assert.equal(await full, 42);
		await Promise.all(blockers);
		assert.equal(log.at(-1), "inside", "full-profile work must run after all queue users");

		let active = 0;
		let maxActive = 0;
		await Promise.all([
			withAllProfileWorkQueues(async () => {
				active++;
				maxActive = Math.max(maxActive, active);
				await new Promise((resolve) => setTimeout(resolve, 5));
				active--;
			}),
			withAllProfileWorkQueues(async () => {
				active++;
				maxActive = Math.max(maxActive, active);
				await new Promise((resolve) => setTimeout(resolve, 5));
				active--;
			}),
		]);
		assert.equal(maxActive, 1, "two full-profile operations must not overlap");
	});

	it("tracks long-running profile operations separately from short queue work", () => {
		const dir = makeProfileDir("ac5-long-running");
		assert.equal(hasActiveLongRunningOperations(dir), false);
		assert.throws(
			() => beginLongRunningProfileOperation(dir, "pre-boot-test"),
			ProfileNotBootstrappedError,
			"Class-A operations must not be admitted before bootstrap completes",
		);
		const boot = bootstrapProfileOk(dir);
		try {
			const token = beginLongRunningProfileOperation(dir, "acceptance-test");
			assert.equal(hasActiveLongRunningOperations(dir), true);
			endLongRunningProfileOperation(token, dir);
			assert.equal(hasActiveLongRunningOperations(dir), false);
			assert.doesNotThrow(() => endLongRunningProfileOperation(token, dir));
		} finally {
			closeAppDb(dir);
			boot.lease.release();
			resetProfileLifecycleForTest(dir);
		}
	});

	it("core runtime init failure after storage boot sets bootState = failed", () => {
		const dir = makeProfileDir("ac5-core-init-fail");
		const boot = bootstrapProfileOk(dir);
		assert.equal(getProfileBootState(dir), "ready");

		quarantineProfile(dir, new Error("model catalog init failed"), "BOOT_FAILED");
		assert.equal(getProfileBootState(dir), "failed");
		const health = getProfileHealth(dir);
		assert.equal(health.ok, false);
		if (!health.ok) {
			assert.equal(health.retryable, false);
			assert.equal(health.code, "BOOT_FAILED");
		}
		boot.lease.release();
		resetProfileLifecycleForTest(dir);
	});

	it("performGracefulProfileShutdown closes admission, waits on active exclusive lock, closes DBs and releases .profile.lock", async () => {
		const dir = makeProfileDir("ac5-shutdown");
		const boot = bootstrapProfileOk(dir);
		getAppDb(dir);
		assert.equal(fs.existsSync(path.join(dir, PROFILE_LOCK_FILENAME)), true);
		assert.equal(hasOpenAppDb(dir), true);

		try {
			let releaseExclusive!: () => void;
			let insideExclusive!: () => void;
			const entered = new Promise<void>((resolve) => {
				insideExclusive = resolve;
			});
			const exclusiveOp = withExclusiveProfileLock(dir, "test-swap", async () => {
				insideExclusive();
				await new Promise<void>((resolve) => {
					releaseExclusive = resolve;
				});
			});
			await entered;

			let shutdownFinished = false;
			const shutdownPromise = performGracefulProfileShutdown({ maxWaitMs: 5_000 }).then(() => {
				shutdownFinished = true;
			});

			// Admission must close immediately even while the exclusive swap is still finishing.
			assert.throws(() => getAppDb(dir), ProfileQuarantinedError);
			const healthDuringShutdown = getProfileHealth(dir);
			assert.equal(healthDuringShutdown.ok, false);
			if (!healthDuringShutdown.ok) {
				assert.equal(healthDuringShutdown.retryable, false);
			}
			await new Promise((resolve) => setTimeout(resolve, 60));
			assert.equal(shutdownFinished, false, "shutdown must wait for active exclusive lock to finish");

			releaseExclusive();
			await exclusiveOp;
			await shutdownPromise;

			assert.equal(shutdownFinished, true);
			assert.equal(hasOpenAppDb(dir), false);
			assert.equal(fs.existsSync(path.join(dir, PROFILE_LOCK_FILENAME)), false);
			// Admission stays closed even after locks are released.
			assert.throws(() => getAppDb(dir), ProfileQuarantinedError);
		} finally {
			resetProcessShutdownForTest();
			boot.lease.release();
			resetProfileLifecycleForTest(dir);
		}
	});
});

describe("M0-07-T1 AC6: a second OS process is rejected with PROFILE_LOCKED (active)", () => {
	it("child bootstrap fails deterministically and leaves journal/DB untouched", () => {
		const dir = makeProfileDir("ac6-second-process");
		const boot = bootstrapProfileOk(dir);
		closeAppDb(dir);
		assert.equal(fs.existsSync(path.join(dir, PROFILE_LOCK_FILENAME)), true);

		const rollbackDir = path.join(dir, ".restore-rollback-00000000-0000-4000-8000-0000000000f1");
		fs.mkdirSync(rollbackDir, { recursive: true });
		const journalPath = path.join(rollbackDir, ".replace-journal.json");
		fs.writeFileSync(
			journalPath,
			JSON.stringify({ version: 2, targets: ["learnharness.db"], originals: ["learnharness.db"] }),
			"utf8",
		);
		const journalBefore = fs.readFileSync(journalPath);
		const dbBefore = hashFile(resolveAppDbPath(dir));

		const child = runNode(
			`
			import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";
			import { acquireProfileOwnerLock } from "./src/store/sqlite/profile-lock.ts";
			const dir = process.env.LH_TARGET_DIR;
			const boot = bootstrapProfileStorage(dir);
			let reason = null;
			try {
				acquireProfileOwnerLock(dir);
			} catch (err) {
				reason = err.reason ?? null;
			}
			process.stdout.write("CHILD " + JSON.stringify({
				ok: boot.ok,
				code: boot.ok ? null : boot.code,
				reason,
			}) + "\\n");
			process.exit(0);
			`,
			{ LH_DATA_DIR: dir, LH_TARGET_DIR: dir },
		);
		assert.equal(child.status, 0, child.stderr);
		const line = child.stdout.split(/\r?\n/).find((l) => l.startsWith("CHILD "));
		assert.ok(line, `missing CHILD result: ${child.stdout}`);
		assert.deepEqual(JSON.parse(line.slice("CHILD ".length)), {
			ok: false,
			code: "PROFILE_LOCKED",
			reason: "active",
		});
		assert.deepEqual(fs.readFileSync(journalPath), journalBefore);
		assert.equal(hashFile(resolveAppDbPath(dir)), dbBefore);

		boot.lease.release();
		releaseAllProfileLocks();
		resetProfileLifecycleForTest(dir);
	});
});

describe("M0-07-T1 AC7: profile-bootstrap / backup-recovery-v2 stay decoupled from stores", () => {
	function writeLoaderFixture(): { loaderPath: string; childPath: string; controlPath: string; logPath: string } {
		const dir = makeProfileDir("ac7-loader");
		const loaderPath = path.join(dir, "loader.mjs");
		fs.writeFileSync(
			loaderPath,
			`import { appendFileSync } from "node:fs";
export async function resolve(specifier, context, nextResolve) {
	const result = await nextResolve(specifier, context);
	const logPath = process.env.LH_LOAD_LOG;
	if (logPath) appendFileSync(logPath, result.url + "\\n", "utf8");
	return result;
}
`,
			"utf8",
		);
		const childPath = path.join(dir, "decoupled.mjs");
		fs.writeFileSync(
			childPath,
			`const repo = process.env.LH_REPO;
await import(new URL("file:///" + repo.replace(/\\\\/g, "/") + "/src/server/profile-bootstrap.ts").href);
await import(new URL("file:///" + repo.replace(/\\\\/g, "/") + "/src/server/backup-recovery-v2.ts").href);
process.exit(0);
`,
			"utf8",
		);
		const controlPath = path.join(dir, "control.mjs");
		fs.writeFileSync(
			controlPath,
			`const repo = process.env.LH_REPO;
await import(new URL("file:///" + repo.replace(/\\\\/g, "/") + "/src/server/stores.ts").href);
process.exit(0);
`,
			"utf8",
		);
		return { loaderPath, childPath, controlPath, logPath: path.join(dir, "load.log") };
	}

	it("importing boot modules never loads stores.ts, learner-memory.ts or backups.ts", () => {
		const { loaderPath, childPath, controlPath, logPath } = writeLoaderFixture();
		const loaderUrl = pathToFileURL(loaderPath).href;
		const env = {
			...process.env,
			LH_REPO: REPO_ROOT,
			LH_DATA_DIR: path.join(TEST_ROOT, "ac7-default"),
			LH_LOAD_LOG: logPath,
		};

		const child = spawnSync(process.execPath, ["--import", "tsx", "--experimental-loader", loaderUrl, childPath], {
			cwd: REPO_ROOT,
			env,
			encoding: "utf8",
			timeout: 120_000,
		});
		assert.equal(child.status, 0, child.stderr);
		const loaded = fs.readFileSync(logPath, "utf8").split(/\r?\n/).filter(Boolean);
		assert.ok(loaded.some((url) => url.includes("/src/server/profile-bootstrap.ts")), "boot module must be loaded");
		assert.ok(loaded.some((url) => url.includes("/src/server/backup-recovery-v2.ts")), "recovery module must be loaded");
		for (const forbidden of ["/src/server/stores.ts", "/src/server/learner-memory.ts", "/src/server/backups.ts"]) {
			assert.equal(loaded.some((url) => url.includes(forbidden)), false, `${forbidden} must never be loaded by boot modules`);
		}

		// Positive control: the detector really observes a decoupled-forbidden module when it is imported.
		fs.rmSync(logPath, { force: true });
		const control = spawnSync(process.execPath, ["--import", "tsx", "--experimental-loader", loaderUrl, controlPath], {
			cwd: REPO_ROOT,
			env,
			encoding: "utf8",
			timeout: 120_000,
		});
		assert.equal(control.status, 0, control.stderr);
		const controlLoaded = fs.readFileSync(logPath, "utf8");
		assert.ok(controlLoaded.includes("/src/server/stores.ts"), "positive control must observe stores.ts");
	});
});
