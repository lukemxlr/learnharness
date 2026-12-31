import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";

const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-01-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;

const { APP_DB_FILE, PATHS } = await import("../config.ts");
const {
	CURRENT_DB_SCHEMA_VERSION,
	closeAllAppDbs,
	closeAppDb,
	getAppDb,
	openAppDbWithToken,
	snapshotAppDb,
	verifyDbIntegrity,
	withAppTransaction,
} = await import("../src/store/sqlite/db.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks, withExclusiveProfileLockSync } = await import("../src/store/sqlite/profile-lock.ts");

const tempDirs: string[] = [BOOT_DATA_DIR];
const bootstrappedDirs = new Set<string>();

function ensureProfileBootstrapped(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) result.lease.release();
	bootstrappedDirs.add(dir);
}

function makeTempDataDir(prefix = "lh-m0-01-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	ensureProfileBootstrapped(dir);
	return dir;
}

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of tempDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("M0-01: SQLite connection manager, schema v1, transactions, and snapshots", () => {
	it("anchors APP_DB_FILE inside PATHS.data and defaults getAppDb() to it without touching real profiles", () => {
		assert.equal(APP_DB_FILE, path.join(PATHS.data, "learnharness.db"));
		assert.equal(path.dirname(APP_DB_FILE), BOOT_DATA_DIR);
		ensureProfileBootstrapped(BOOT_DATA_DIR);

		const defaultDb = getAppDb();
		assert.strictEqual(defaultDb, getAppDb(BOOT_DATA_DIR));
		assert.equal(fs.existsSync(APP_DB_FILE), true);
	});

	it("initializes learnharness.db with WAL, foreign_keys=ON, synchronous=FULL, busy_timeout, schema v1, and globalThis reuse", () => {
		const dirA = makeTempDataDir();
		const dirB = makeTempDataDir();

		const db1 = getAppDb(dirA);
		const db2 = getAppDb(dirA);
		const dbB = getAppDb(dirB);

		assert.strictEqual(db1, db2, "repeated getAppDb for same dataDir must reuse singleton connection");
		assert.notStrictEqual(db1, dbB, "distinct dataDirs must receive isolated connections");
		assert.equal(fs.existsSync(path.join(dirA, "learnharness.db")), true);

		const journalMode = (db1.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode;
		const foreignKeys = (db1.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys;
		const synchronous = (db1.prepare("PRAGMA synchronous").get() as { synchronous: number }).synchronous;
		const busyTimeout = (db1.prepare("PRAGMA busy_timeout").get() as { timeout: number }).timeout;
		const userVersion = (db1.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

		assert.equal(journalMode.toLowerCase(), "wal");
		assert.equal(foreignKeys, 1);
		assert.equal(synchronous, 2, "PRAGMA synchronous must be FULL (2)");
		assert.equal(busyTimeout, 5000);
		assert.equal(userVersion, CURRENT_DB_SCHEMA_VERSION);
		assert.equal(CURRENT_DB_SCHEMA_VERSION, 2);

		const tables = (
			db1.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{
				name: string;
			}>
		)
			.map((r) => r.name)
			.sort();

		assert.deepEqual(tables, [
			"background_usage_events",
			"chat_image_snapshots",
			"chat_messages",
			"chats",
			"competencies",
			"evidence",
			"evidence_competencies",
			"exam_simulations",
			"goals",
			"jobs",
			"kv_state",
			"observations",
			"schema_meta",
			"watchpoints",
		]);
	});

	it("migrates an existing schema v1 database cleanly to v2 while preserving existing rows", () => {
		const dir = makeTempDataDir("lh-m0-01-v1-to-v2-");
		withAppTransaction((db) => {
			db.prepare("INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)").run(
				"test_v1_marker",
				"2026-12-30T10:00:00.000Z",
				JSON.stringify({ preserved: true }),
			);
		}, dir);
		closeAppDb(dir);

		const raw = new DatabaseSync(path.join(dir, "learnharness.db"));
		try {
			raw.exec("DROP TABLE background_usage_events;");
			raw.exec("PRAGMA user_version = 1;");
		} finally {
			raw.close();
		}

		// Re-open through normal singleton path: must migrate v1 -> v2 atomically and keep v1 data intact.
		const migrated = getAppDb(dir);
		const version = (migrated.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
		assert.equal(version, CURRENT_DB_SCHEMA_VERSION);
		const hasTable = migrated
			.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'background_usage_events'")
			.get() as { ok?: number } | undefined;
		assert.equal(hasTable?.ok, 1);
		const marker = migrated
			.prepare("SELECT payload_json FROM kv_state WHERE key = 'test_v1_marker'")
			.get() as { payload_json: string } | undefined;
		assert.deepEqual(JSON.parse(marker!.payload_json), { preserved: true });
	});

	it("refuses to open a database stamped with a newer schema version without mutating it", () => {
		// Deliberately do NOT bootstrap here: exercise the controlled opener with an
		// explicit exclusive token so the original future-schema assertion stays exact.
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-01-"));
		tempDirs.push(dir);
		const dbPath = path.join(dir, "learnharness.db");
		const seed = new DatabaseSync(dbPath);
		seed.exec("PRAGMA user_version = 999;");
		seed.close();

		assert.throws(
			() => withExclusiveProfileLockSync(dir, "test-future-schema", (token) => openAppDbWithToken(dir, token)),
			/newer schema version.*999/i,
		);

		// Confirm untouched and not stuck in registry
		const inspect = new DatabaseSync(dbPath, { readOnly: true });
		try {
			const v = (inspect.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
			assert.equal(v, 999);
		} finally {
			inspect.close();
		}
	});

	it("commits outer transactions on success and rolls back completely on thrown error", () => {
		const dir = makeTempDataDir();
		const db = getAppDb(dir);

		const returned = withAppTransaction((tx) => {
			tx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("k1", "v1");
			return 42;
		}, dir);
		assert.equal(returned, 42);
		assert.equal((db.prepare("SELECT value FROM schema_meta WHERE key = 'k1'").get() as { value: string } | undefined)?.value, "v1");

		assert.throws(() => {
			withAppTransaction((tx) => {
				tx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("k2", "v2");
				throw new Error("boom-outer");
			}, dir);
		}, /boom-outer/);

		assert.equal(db.prepare("SELECT value FROM schema_meta WHERE key = 'k2'").get(), undefined);

		// Connection must remain healthy for subsequent transactions
		withAppTransaction((tx) => {
			tx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("k3", "v3");
		}, dir);
		assert.equal((db.prepare("SELECT value FROM schema_meta WHERE key = 'k3'").get() as { value: string } | undefined)?.value, "v3");
	});

	it("rolls back ONLY the inner savepoint when a nested transaction error is caught by the outer block", () => {
		const dir = makeTempDataDir();
		const db = getAppDb(dir);

		withAppTransaction((outerTx) => {
			outerTx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("outer_before", "1");

			let caught: Error | null = null;
			try {
				withAppTransaction((innerTx) => {
					innerTx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("inner_failed", "bad");
					throw new Error("inner-recoverable");
				}, dir);
			} catch (err) {
				caught = err as Error;
			}
			assert.match(caught?.message ?? "", /inner-recoverable/);

			outerTx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("outer_after", "2");
		}, dir);

		const rows = (
			db
				.prepare("SELECT key, value FROM schema_meta WHERE key LIKE 'outer_%' OR key LIKE 'inner_%' ORDER BY key")
				.all() as Array<{ key: string; value: string }>
		).map((r) => ({ key: r.key, value: r.value }));
		assert.deepEqual(rows, [
			{ key: "outer_after", value: "2" },
			{ key: "outer_before", value: "1" },
		]);
	});

	it("rolls back the ENTIRE transaction when a nested savepoint error propagates uncaught", () => {
		const dir = makeTempDataDir();
		const db = getAppDb(dir);

		assert.throws(() => {
			withAppTransaction((outerTx) => {
				outerTx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("outer_prop", "1");

				withAppTransaction((innerTx) => {
					innerTx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("inner_prop", "2");
					throw new Error("fatal-nested");
				}, dir);
			}, dir);
		}, /fatal-nested/);

		const rows = db
			.prepare("SELECT key FROM schema_meta WHERE key IN ('outer_prop', 'inner_prop')")
			.all();
		assert.deepEqual(rows, []);

		// Subsequent transaction must still work cleanly (no leaked open transaction)
		withAppTransaction((tx) => {
			tx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("after_prop", "ok");
		}, dir);
		assert.equal((db.prepare("SELECT value FROM schema_meta WHERE key = 'after_prop'").get() as { value: string } | undefined)?.value, "ok");
	});

	it("explicitly rejects async / Promise-returning transaction callbacks and rolls back partial writes", () => {
		const dir = makeTempDataDir();
		const db = getAppDb(dir);

		assert.throws(
			() =>
				withAppTransaction(
					(async (tx: DatabaseSync) => {
						tx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("async_outer", "nope");
						await Promise.resolve();
					}) as unknown as (tx: DatabaseSync) => void,
					dir,
				),
			/async|promise|synchronous/i,
		);
		assert.equal(db.prepare("SELECT value FROM schema_meta WHERE key = 'async_outer'").get(), undefined);

		// Also reject a plain function returning a thenable inside a nested savepoint
		withAppTransaction((outerTx) => {
			outerTx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("sync_outer_kept", "yes");
			assert.throws(
				() =>
					withAppTransaction(
						((innerTx: DatabaseSync) => {
							innerTx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("async_inner", "nope");
							return Promise.resolve("bad");
						}) as unknown as (tx: DatabaseSync) => void,
						dir,
					),
				/async|promise|synchronous/i,
			);
		}, dir);

		assert.equal(
			(db.prepare("SELECT value FROM schema_meta WHERE key = 'sync_outer_kept'").get() as { value: string } | undefined)?.value,
			"yes",
		);
		assert.equal(db.prepare("SELECT value FROM schema_meta WHERE key = 'async_inner'").get(), undefined);
	});

	it("enforces ON DELETE CASCADE on chats and evidence and UNIQUE on evidence.dedupe_key", () => {
		const dir = makeTempDataDir();
		const db = getAppDb(dir);
		const now = "2026-12-03T10:00:00.000Z";

		withAppTransaction((tx) => {
			tx.prepare(
				"INSERT INTO chats (id, version, title, kind, created_at, updated_at, modified_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
			).run("chat_1", 1, "Linear Algebra", "teach", now, now, now);
			tx.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run("chat_1", "[]");
			tx.prepare(
				"INSERT INTO chat_image_snapshots (chat_id, snapshot_id, mime_type, data, width, height) VALUES (?, ?, ?, ?, ?, ?)",
			).run("chat_1", "a".repeat(64), "image/png", "Zm9v", 10, 10);

			tx.prepare(
				"INSERT INTO evidence (id, dedupe_key, at, source_kind, subject, payload_json) VALUES (?, ?, ?, ?, ?, ?)",
			).run("ev_1", "dedupe_1", now, "practice", "Math", "{}");
			tx.prepare("INSERT INTO evidence_competencies (evidence_id, competency_id) VALUES (?, ?)").run(
				"ev_1",
				"comp_1",
			);
		}, dir);

		// Duplicate dedupe_key must fail
		assert.throws(() => {
			db.prepare(
				"INSERT INTO evidence (id, dedupe_key, at, source_kind, subject, payload_json) VALUES (?, ?, ?, ?, ?, ?)",
			).run("ev_2", "dedupe_1", now, "practice", "Math", "{}");
		}, /UNIQUE constraint failed/i);

		// Delete chat -> cascades chat_messages & chat_image_snapshots
		db.prepare("DELETE FROM chats WHERE id = ?").run("chat_1");
		assert.equal(db.prepare("SELECT COUNT(*) AS c FROM chat_messages").get()?.c, 0);
		assert.equal(db.prepare("SELECT COUNT(*) AS c FROM chat_image_snapshots").get()?.c, 0);

		// Delete evidence -> cascades evidence_competencies
		db.prepare("DELETE FROM evidence WHERE id = ?").run("ev_1");
		assert.equal(db.prepare("SELECT COUNT(*) AS c FROM evidence_competencies").get()?.c, 0);
	});

	it("creates consistent standalone snapshots via VACUUM INTO (including spaces/quotes in path) and verifies integrity", () => {
		const dir = makeTempDataDir();
		const snapDir = path.join(makeTempDataDir("lh-m0-01-snap-"), "backup folder (1)");
		const snapPath = path.join(snapDir, "snap's copy.db");

		withAppTransaction((tx) => {
			tx.prepare("INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)").run(
				"curator_state",
				"2026-12-03T10:00:00.000Z",
				JSON.stringify({ lastStatus: "ok" }),
			);
		}, dir);

		// Refuses snapshot inside active transaction
		withAppTransaction(() => {
			assert.throws(() => snapshotAppDb(path.join(snapDir, "inside-tx.db"), dir), /transaction is active/i);
		}, dir);

		snapshotAppDb(snapPath, dir);

		// Refuses overwriting existing destination
		assert.throws(() => snapshotAppDb(snapPath, dir), /already exists/i);

		assert.equal(fs.existsSync(snapPath), true);
		const check = verifyDbIntegrity(snapPath);
		assert.equal(check.ok, true);

		const snapDb = new DatabaseSync(snapPath, { readOnly: true });
		try {
			const row = snapDb.prepare("SELECT payload_json FROM kv_state WHERE key = 'curator_state'").get() as {
				payload_json: string;
			};
			assert.deepEqual(JSON.parse(row.payload_json), { lastStatus: "ok" });
		} finally {
			snapDb.close();
		}

		// Corrupt file fails verifyDbIntegrity cleanly
		const corruptPath = path.join(snapDir, "corrupt.db");
		fs.writeFileSync(corruptPath, "not a sqlite database at all", "utf8");
		const corruptCheck = verifyDbIntegrity(corruptPath);
		assert.equal(corruptCheck.ok, false);
	});

	it("releases all file handles on closeAppDb/closeAllAppDbs so Windows rename/delete succeeds and reopen works", () => {
		const dir = makeTempDataDir();
		const dbPath = path.join(dir, "learnharness.db");
		const movedPath = path.join(dir, "learnharness.moved.db");

		withAppTransaction((tx) => {
			tx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("before_close", "1");
		}, dir);

		closeAppDb(dir);

		// Rename & delete under Windows must succeed without EBUSY / EPERM
		fs.renameSync(dbPath, movedPath);
		for (const suffix of ["-wal", "-shm"]) {
			const sidecar = `${dbPath}${suffix}`;
			if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
		}
		fs.unlinkSync(movedPath);
		assert.equal(fs.existsSync(dbPath), false);

		// Reopening creates a clean fresh DB
		const reopened = getAppDb(dir);
		assert.equal(reopened.prepare("SELECT value FROM schema_meta WHERE key = 'before_close'").get(), undefined);
		assert.equal(
			(reopened.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
			CURRENT_DB_SCHEMA_VERSION,
		);
	});
});
