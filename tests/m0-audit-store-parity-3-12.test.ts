import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";

const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-audit-3-12-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;

import type { ChatRecord } from "../src/core/contracts.ts";
import { subscribe, type ServerEvent } from "../src/core/events.ts";

const { PATHS } = await import("../config.ts");
const { chatStore: jsonChatStore } = await import("../src/store/chats.ts");
const { jobStore: jsonJobStore } = await import("../src/store/jobs.ts");
const {
	CURRENT_DB_SCHEMA_VERSION,
	closeAllAppDbs,
	closeAppDb,
	getAppDb,
	openAppDbWithToken,
	snapshotAppDb,
	withAppTransaction,
	withAppReadTransaction,
} = await import("../src/store/sqlite/db.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { createSqliteJobStore } = await import("../src/store/sqlite/jobs.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks, withExclusiveProfileLockSync } = await import("../src/store/sqlite/profile-lock.ts");

type ObservableChatRecord = ChatRecord & { modifiedAt?: string };

const tempDirs: string[] = [BOOT_DATA_DIR];
const bootstrappedDirs = new Set<string>();

function ensureProfileBootstrapped(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) result.lease.release();
	bootstrappedDirs.add(dir);
}

function makeTempDir(prefix = "lh-m0-audit-3-12-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	ensureProfileBootstrapped(dir);
	return dir;
}

function resetJsonStores(): void {
	fs.rmSync(PATHS.chats, { recursive: true, force: true });
	fs.rmSync(path.join(PATHS.data, "jobs"), { recursive: true, force: true });
}

function captureEvents(fn: () => void): ServerEvent[] {
	const events: ServerEvent[] = [];
	const off = subscribe((ev) => events.push(ev));
	try {
		fn();
	} finally {
		off();
	}
	return events;
}

function sleepSync(ms: number): void {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		/* deterministic timestamp separation */
	}
}

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of tempDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("T9/3.12 chat modifiedAt parity", () => {
	it("preserves absence of modifiedAt when migrating an old JSON chat", async () => {
		resetJsonStores();
		const original = jsonChatStore.createChat("Legacy without modifiedAt") as ObservableChatRecord;
		delete original.modifiedAt;
		fs.writeFileSync(path.join(PATHS.chats, `${original.id}.json`), JSON.stringify(original));
		const before = jsonChatStore.getChat(original.id)!;
		assert.equal(Object.hasOwn(before, "modifiedAt"), false);
		const { importLegacyJsonToSqlite } = await import("../src/store/sqlite/migrate-legacy.ts");
		const dir = makeTempDir();
		importLegacyJsonToSqlite(PATHS.data, getAppDb(dir));
		const chats = createSqliteChatStore(dir);
		const migrated = chats.getChat(original.id)!;
		assert.equal(Object.hasOwn(migrated, "modifiedAt"), false);
		assert.deepEqual(migrated, before);
		assert.equal(typeof (chats.renameChat(original.id, "Renamed") as ObservableChatRecord).modifiedAt, "string");
	});

	it("createChat, getChat, and renameChat expose the same observable modifiedAt as the JSON adapter", () => {
		resetJsonStores();
		const sqliteChats = createSqliteChatStore(makeTempDir());

		const jsonCreated = jsonChatStore.createChat("Parity", "practice", { subject: "Math", topic: "Sets" });
		const sqliteCreated = sqliteChats.createChat("Parity", "practice", { subject: "Math", topic: "Sets" });

		for (const record of [jsonCreated, sqliteCreated] as ObservableChatRecord[]) {
			assert.equal(typeof record.modifiedAt, "string");
			assert.equal(record.modifiedAt, record.createdAt);
			assert.equal(record.modifiedAt, record.updatedAt);
		}
		assert.equal(sqliteCreated.createdAt, sqliteCreated.updatedAt);

		const jsonRead = jsonChatStore.getChat(jsonCreated.id) as ObservableChatRecord;
		const sqliteRead = sqliteChats.getChat(sqliteCreated.id) as ObservableChatRecord;
		assert.equal(typeof sqliteRead.modifiedAt, "string");
		assert.equal(sqliteRead.modifiedAt, sqliteRead.updatedAt);
		assert.equal(typeof jsonRead.modifiedAt, "string");

		sleepSync(15);
		const jsonRenamed = jsonChatStore.renameChat(jsonCreated.id, "Renamed") as ObservableChatRecord;
		const sqliteRenamed = sqliteChats.renameChat(sqliteCreated.id, "Renamed") as ObservableChatRecord;

		for (const [before, renamed] of [
			[jsonRead, jsonRenamed],
			[sqliteRead, sqliteRenamed],
		] as const) {
			assert.equal(typeof renamed.modifiedAt, "string");
			assert.ok((renamed.modifiedAt ?? "") > (before.modifiedAt ?? ""), "rename must advance modifiedAt");
			assert.equal(renamed.updatedAt, before.updatedAt, "rename must not advance updatedAt");
		}

		const sqliteAfterRename = sqliteChats.getChat(sqliteCreated.id) as ObservableChatRecord;
		assert.equal(sqliteAfterRename.modifiedAt, sqliteRenamed.modifiedAt);
		assert.equal(sqliteAfterRename.updatedAt, sqliteRead.updatedAt);
	});
});

describe("T9/3.12 transaction-scoped chat/job events", () => {
	it("emits chat/job events only after the outermost commit and discards them on outer rollback", () => {
		const dir = makeTempDir();
		const chats = createSqliteChatStore(dir);
		const jobs = createSqliteJobStore(dir);

		let rolledBackChatId = "";
		const rollbackEvents = captureEvents(() => {
			assert.throws(() => {
				withAppTransaction(() => {
					rolledBackChatId = chats.createChat("Rolled back").id;
					jobs.createJob({ kind: "pdf", chatId: rolledBackChatId, toolCallId: "tc_rollback" });
					throw new Error("outer rollback");
				}, dir);
			}, /outer rollback/);
		});
		assert.deepEqual(rollbackEvents, [], "inner successes must not leak events when the outer transaction rolls back");
		assert.equal(chats.getChat(rolledBackChatId), null);
		assert.equal(jobs.listJobs(rolledBackChatId).length, 0);

		let committedChatId = "";
		const commitEvents = captureEvents(() => {
			withAppTransaction(() => {
				committedChatId = chats.createChat("Committed").id;
				jobs.createJob({ kind: "pdf", chatId: committedChatId, toolCallId: "tc_commit" });
			}, dir);
		});
		assert.equal(commitEvents.filter((e) => e.type === "chats-changed").length, 1);
		assert.equal(commitEvents.filter((e) => e.type === "jobs-changed").length, 1);
		assert.ok(chats.getChat(committedChatId));
		assert.equal(jobs.listJobs(committedChatId).length, 1);
	});

	it("discards events from a rolled-back inner savepoint while keeping successfully committed sibling writes", () => {
		const dir = makeTempDir();
		const chats = createSqliteChatStore(dir);
		const jobs = createSqliteJobStore(dir);

		let chatId = "";
		const events = captureEvents(() => {
			withAppTransaction(() => {
				chatId = chats.createChat("Survives savepoint rollback").id;
				try {
					withAppTransaction(() => {
						jobs.createJob({ kind: "pdf", chatId, toolCallId: "tc_inner" });
						throw new Error("inner savepoint rollback");
					}, dir);
				} catch (err) {
					assert.match((err as Error).message, /inner savepoint rollback/);
				}
			}, dir);
		});

		assert.equal(events.filter((e) => e.type === "chats-changed").length, 1);
		assert.equal(events.filter((e) => e.type === "jobs-changed").length, 0);
		assert.ok(chats.getChat(chatId));
		assert.equal(jobs.listJobs(chatId).length, 0);
	});
});

describe("T9/3.12 rejected Promise transaction handle protection", () => {
	for (const mode of ["read-handle", "read-statement", "tag-run", "tag-iterate", "tag-db", "outer-read"] as const) {
		it(`blocks Promise continuation writes via ${mode}`, async () => {
			const dir = makeTempDir(`lh-p2-${mode}-`);
			let continuation: Promise<unknown> | undefined;
			const callback = (tx: DatabaseSync) => {
				let write: () => unknown;
				if (mode === "read-handle" || mode === "read-statement") {
					write = withAppReadTransaction((read) => {
						const stmt = read.prepare("INSERT INTO schema_meta VALUES ('late_read', 'leak')");
						return mode === "read-handle" ? () => read.exec("INSERT INTO schema_meta VALUES ('late_read', 'leak')") : () => stmt.run();
					}, dir);
				} else if (mode === "outer-read") {
					write = () => tx.exec("INSERT INTO schema_meta VALUES ('late_outer_read', 'leak')");
				} else {
					const tags = tx.createTagStore();
					const tagDb = tags.db;
					assert.equal(tags.get`SELECT 1 AS value`?.value, 1);
					const iterator = mode === "tag-iterate" ? tags.iterate`INSERT INTO schema_meta VALUES ('late_tag_iterator', 'leak') RETURNING key` : undefined;
					write = mode === "tag-run" ? () => tags.run`INSERT INTO schema_meta VALUES ('late_tag', 'leak')`
						: mode === "tag-db" ? () => tagDb.exec("INSERT INTO schema_meta VALUES ('late_tag_db', 'leak')")
						: () => iterator!.next();
				}
				continuation = Promise.resolve().then(write);
				return continuation;
			};
			// Node 24 SQLTagStore retains a Windows file handle even after clear/close.
			// Run native tag probes in a child so parent cleanup follows process exit.
			if (mode.startsWith("tag-")) {
				closeAppDb(dir);
				const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
					import assert from "node:assert/strict";
					import { withAppReadTransaction, withAppTransaction, getAppDb, closeAllAppDbs } from "./src/store/sqlite/db.ts";
					import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";
					const mode = ${JSON.stringify(mode)}, dir = ${JSON.stringify(dir)};
					const boot = bootstrapProfileStorage(dir);
					if (!boot.ok) throw new Error("bootstrap failed: " + boot.code + " " + boot.error);
					let continuation;
					const callback = ${callback.toString()};
					assert.throws(() => withAppTransaction(callback, dir), /promise|synchronous/i);
					await assert.rejects(continuation, /transaction scope|scope has ended/i);
					assert.equal(getAppDb(dir).prepare("SELECT key FROM schema_meta WHERE key LIKE 'late_%'").get(), undefined);
					withAppTransaction(tx => tx.exec("INSERT INTO schema_meta VALUES ('usable', 'yes')"), dir);
					closeAllAppDbs();
				`], { encoding: "utf8", timeout: 20_000 });
				assert.equal(result.status, 0, result.stderr || String(result.error));
			} else {
				assert.throws(() => (mode === "outer-read" ? withAppReadTransaction : withAppTransaction)(callback, dir), /promise|synchronous/i);
				await assert.rejects(continuation!, /transaction scope|scope has ended/i);
				assert.equal(getAppDb(dir).prepare("SELECT key FROM schema_meta WHERE key LIKE 'late_%'").get(), undefined);
				withAppTransaction((tx) => tx.exec("INSERT INTO schema_meta VALUES ('usable', 'yes')"), dir);
			}
		});
	}

	for (const mode of ["statement", "tag"] as const) {
		it(`releases a started ${mode} iterator after Promise rejection so the next transaction commits`, () => {
			const dir = makeTempDir(`lh-p2-started-${mode}-`);
			closeAppDb(dir);
			const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
				import assert from "node:assert/strict";
				import { withAppTransaction, getAppDb, closeAllAppDbs } from "./src/store/sqlite/db.ts";
				import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";
				const dir = ${JSON.stringify(dir)};
				const boot = bootstrapProfileStorage(dir);
				if (!boot.ok) throw new Error("bootstrap failed: " + boot.code + " " + boot.error);
				const db = getAppDb(dir);
				let continuation;
				assert.throws(() => withAppTransaction(tx => {
					const iterator = ${mode === "tag"
						? "tx.createTagStore().iterate`INSERT INTO schema_meta VALUES ('started', 'rollback') RETURNING key`"
						: 'tx.prepare("INSERT INTO schema_meta VALUES (\'started\', \'rollback\') RETURNING key").iterate()'};
					assert.equal(iterator.next().done, false);
					continuation = Promise.resolve().then(() => iterator.next());
					return continuation;
				}, dir), /promise|synchronous/i);
				await assert.rejects(continuation, /transaction scope|scope has ended/i);
				assert.equal(db.prepare("SELECT key FROM schema_meta WHERE key = 'started'").get(), undefined);
				withAppTransaction(tx => tx.exec("INSERT INTO schema_meta VALUES ('control', 'persisted')"), dir);
				assert.equal(getAppDb(dir), db);
				assert.equal(db.prepare("SELECT value FROM schema_meta WHERE key = 'control'").get().value, "persisted");
				closeAllAppDbs();
			`], { encoding: "utf8", timeout: 20_000 });
			assert.equal(result.status, 0, result.stderr || String(result.error));
		});
	}

	it("blocks deferred statement iteration after a rejected transaction", () => {
		const dir = makeTempDir();
		let iterator: Iterator<unknown> | undefined;
		assert.throws(() => withAppTransaction((tx) => {
			assert.equal(Array.from(tx.prepare("SELECT 1 AS value").iterate())[0]?.value, 1);
			iterator = tx.prepare("INSERT INTO schema_meta (key, value) VALUES ('late_iterator', 'leaked') RETURNING key").iterate();
			return Promise.resolve();
		}, dir), /promise|synchronous/i);
		assert.throws(() => iterator!.next(), /transaction scope|scope has ended/i);
		assert.equal(getAppDb(dir).prepare("SELECT value FROM schema_meta WHERE key = 'late_iterator'").get(), undefined);
	});

	it("blocks delayed writes through a captured handle or prepared statement after a thenable was rejected", () => {
		const dir = makeTempDir();
		const db = getAppDb(dir);

		let writeViaHandle: (() => unknown) | undefined;
		let writeViaStatement: (() => unknown) | undefined;

		assert.throws(
			() =>
				withAppTransaction(
					((tx: import("node:sqlite").DatabaseSync) => {
						const stmt = tx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)");
						writeViaStatement = () => stmt.run("late_statement", "leaked");
						writeViaHandle = () => tx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("late_handle", "leaked");
						return Promise.resolve("not-synchronous");
					}) as unknown as () => void,
					dir,
				),
			/promise|synchronous/i,
		);

		assert.throws(() => writeViaStatement?.(), /transaction scope|scope has ended/i);
		assert.throws(() => writeViaHandle?.(), /transaction scope|scope has ended/i);
		assert.equal(db.prepare("SELECT value FROM schema_meta WHERE key LIKE 'late_%'").get(), undefined);

		// The protection is scoped to the rejected call: the shared connection must remain usable.
		withAppTransaction((tx) => {
			tx.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run("after_rejection", "ok");
		}, dir);
		assert.equal(
			(db.prepare("SELECT value FROM schema_meta WHERE key = 'after_rejection'").get() as { value: string } | undefined)?.value,
			"ok",
		);
	});
});

describe("T9/3.12 future-schema open parity", () => {
	it("rejects a future-schema database in DELETE journal mode without changing a single byte", () => {
		// Deliberately not bootstrapped: use the controlled token opener so the exact
		// future-schema refusal happens before WAL mode is first enabled.
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-audit-3-12-"));
		tempDirs.push(dir);
		const dbPath = path.join(dir, "learnharness.db");
		const seed = new DatabaseSync(dbPath);
		try {
			seed.exec("PRAGMA journal_mode = DELETE;");
			seed.exec("CREATE TABLE future_payload (id INTEGER PRIMARY KEY, value TEXT NOT NULL);");
			seed.prepare("INSERT INTO future_payload (value) VALUES (?)").run("do-not-touch");
			seed.exec(`PRAGMA user_version = ${CURRENT_DB_SCHEMA_VERSION + 7};`);
		} finally {
			seed.close();
		}
		const bytesBefore = fs.readFileSync(dbPath);
		const hashBefore = createHash("sha256").update(bytesBefore).digest("hex");

		assert.throws(
			() => withExclusiveProfileLockSync(dir, "test-future-schema", (token) => openAppDbWithToken(dir, token)),
			/newer schema version/i,
		);

		const bytesAfter = fs.readFileSync(dbPath);
		assert.equal(createHash("sha256").update(bytesAfter).digest("hex"), hashBefore);
		assert.deepEqual(bytesAfter, bytesBefore, "future-schema DB must remain byte-identical");
		assert.equal(fs.existsSync(`${dbPath}-wal`), false, "rejection must happen before switching the journal mode to WAL");
		assert.equal(fs.existsSync(`${dbPath}-shm`), false);

		const inspect = new DatabaseSync(dbPath, { readOnly: true });
		try {
			assert.equal(
				(inspect.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode.toLowerCase(),
				"delete",
			);
			assert.equal(
				(inspect.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
				CURRENT_DB_SCHEMA_VERSION + 7,
			);
		} finally {
			inspect.close();
		}
	});
});

describe("T9/3.12 snapshot checkpoint contract", () => {
	it("reports a blocked TRUNCATE checkpoint and succeeds after the reader releases WAL frames", () => {
		const dir = makeTempDir();
		const db = getAppDb(dir);
		db.exec("PRAGMA busy_timeout = 1; INSERT INTO schema_meta VALUES ('snapshot_seed', 'old')");
		const reader = new DatabaseSync(path.join(dir, "learnharness.db"));
		const dest = path.join(makeTempDir(), "snapshot.db");
		try {
			reader.exec("BEGIN");
			reader.prepare("SELECT * FROM schema_meta").all();
			db.exec("INSERT INTO schema_meta VALUES ('snapshot_latest', 'new')");
			assert.throws(() => snapshotAppDb(dest, dir), /checkpoint.*busy|checkpoint.*blocked/i);
			assert.equal(fs.existsSync(dest), false);
			reader.exec("ROLLBACK");
			snapshotAppDb(dest, dir);
			const snap = new DatabaseSync(dest, { readOnly: true });
			try { assert.equal(snap.prepare("SELECT value FROM schema_meta WHERE key = 'snapshot_latest'").get()?.value, "new"); }
			finally { snap.close(); }
		} finally { reader.close(); }
	});

	it("checkpoints open WAL frames with TRUNCATE before VACUUM INTO and includes the latest commit", () => {
		const dir = makeTempDir();
		const db = getAppDb(dir);
		withAppTransaction((tx) => {
			tx.prepare("INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)").run(
				"before_snapshot",
				"2026-12-05T10:00:00.000Z",
				JSON.stringify({ value: "committed" }),
			);
		}, dir);

		const walPath = `${path.join(dir, "learnharness.db")}-wal`;
		assert.equal(fs.existsSync(walPath), true, "WAL sidecar should exist before snapshot");
		assert.ok(fs.statSync(walPath).size > 0, "test must start with open WAL frames");

		const snapshotPath = path.join(makeTempDir("lh-m0-audit-3-12-snap-"), "snapshot.db");
		snapshotAppDb(snapshotPath, dir);

		assert.equal(fs.statSync(walPath).size, 0, "snapshot contract requires wal_checkpoint(TRUNCATE)");
		assert.equal(db.prepare("SELECT COUNT(*) AS c FROM kv_state").get()?.c, 1);

		const snapDb = new DatabaseSync(snapshotPath, { readOnly: true });
		try {
			const row = snapDb.prepare("SELECT payload_json FROM kv_state WHERE key = 'before_snapshot'").get() as
				| { payload_json: string }
				| undefined;
			assert.deepEqual(row ? JSON.parse(row.payload_json) : null, { value: "committed" });
		} finally {
			snapDb.close();
		}
	});
});
