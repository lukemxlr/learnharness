import assert from "node:assert/strict";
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
	getAppDb,
	snapshotAppDb,
	withAppTransaction,
} = await import("../src/store/sqlite/db.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { createSqliteJobStore } = await import("../src/store/sqlite/jobs.ts");

type ObservableChatRecord = ChatRecord & { modifiedAt?: string };

const tempDirs: string[] = [BOOT_DATA_DIR];

function makeTempDir(prefix = "lh-m0-audit-3-12-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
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
	for (const dir of tempDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("T9/3.12 chat modifiedAt parity", () => {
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
		const dir = makeTempDir();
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

		assert.throws(() => getAppDb(dir), /newer schema version/i);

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
