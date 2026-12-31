import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { unpackTarGz } from "../src/server/backup-archive.ts";

const require = createRequire(import.meta.url);
const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = fs.readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);
const fsMutable = require("node:fs") as typeof fs;
const repoRoot = path.dirname(path.dirname(mainFile));
const { writeRemoteConfig } = require("../electron/remote-config.cjs") as {
	writeRemoteConfig: (userDataDir: string, next: { mode: string; serverUrl?: string | null }) => unknown;
};

const localMigrateV2 = require("../electron/local-migrate-v2.cjs") as {
	inspectLocalDataDir: (dataDir: string) => {
		hasData: boolean;
		storageFormat: "sqlite" | "legacy_json" | "empty";
		counts: Record<string, number>;
	};
	createLocalSafetyCopy: (
		dataDir: string,
		userDataDir: string,
		options?: { onAfterDbSnapshotForTest?: () => void; onAfterVacuumIntoForTest?: () => void },
	) => string;
	snapshotSqliteDb: (sourceDbPath: string, destDbPath: string) => void;
	migrateLocalDataToServer: (opts: {
		dataDir: string;
		userDataDir: string;
		serverOrigin: string;
		dryRun?: boolean;
		partSizeBytes?: number;
		fetchImpl: typeof fetch;
		probeRedirectImpl?: () => Promise<{ needsCloudflareAuth?: boolean; ok?: boolean; error?: string }>;
		onAfterDbSnapshotForTest?: () => void;
		onAfterVacuumIntoForTest?: () => void;
	}) => Promise<{
		ok: boolean;
		cancelled?: boolean;
		dryRun?: boolean;
		storageFormat?: string;
		localBackupPath?: string;
		uploadedAttachments?: number;
		skippedAttachments?: number;
		preview?: Record<string, unknown>;
		error?: string;
	}>;
};

const tempDirs: string[] = [];
const liveChildren = new Set<ChildProcess>();

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function sha256File(filePath: string): string {
	return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function fileFingerprint(filePath: string): string {
	const stat = fs.statSync(filePath);
	return `${stat.size}:${sha256File(filePath)}`;
}

function writeLegacyProfile(dataDir: string): void {
	fs.mkdirSync(dataDir, { recursive: true });
	fs.writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ version: 1, general: { startPage: "dashboard" } }), "utf8");
}

function createOpenWalProfile(dataDir: string, chatIds: string[]): { db: DatabaseSync; dbPath: string } {
	fs.mkdirSync(dataDir, { recursive: true });
	const dbPath = path.join(dataDir, "learnharness.db");
	const db = new DatabaseSync(dbPath);
	db.exec("PRAGMA journal_mode = WAL;");
	db.exec("PRAGMA wal_autocheckpoint = 0;");
	db.exec("CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, title TEXT NOT NULL);");
	const insert = db.prepare("INSERT INTO chats (id, title) VALUES (?, ?)");
	for (const id of chatIds) insert.run(id, `WAL ${id}`);
	return { db, dbPath };
}

function createClosedSqliteProfile(dataDir: string, chatIds: string[] = ["chat_closed"]): string {
	fs.mkdirSync(dataDir, { recursive: true });
	const dbPath = path.join(dataDir, "learnharness.db");
	const db = new DatabaseSync(dbPath);
	try {
		db.exec("CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, title TEXT NOT NULL);");
		const insert = db.prepare("INSERT INTO chats (id, title) VALUES (?, ?)");
		for (const id of chatIds) insert.run(id, `Closed ${id}`);
	} finally {
		db.close();
	}
	return dbPath;
}

function fakeResponse(init: {
	status?: number;
	url?: string;
	headers?: Record<string, string>;
	body?: unknown;
	ok?: boolean;
	type?: string;
}): Response {
	const status = init.status ?? 200;
	return {
		ok: init.ok ?? (status >= 200 && status < 300),
		status,
		url: init.url ?? "",
		type: init.type ?? "basic",
		headers: new Headers(init.headers),
		json: async () => init.body,
		text: async () => JSON.stringify(init.body ?? null),
	} as unknown as Response;
}

interface TransferCall {
	method: string;
	url: string;
	origin: string;
	redirect: RequestRedirect | undefined;
}

interface TransferHooks {
	session?: (url: URL) => Response | Promise<Response>;
	put?: (url: URL) => Response | Promise<Response>;
	post?: (url: URL) => Response | Promise<Response>;
	del?: (url: URL) => Response | Promise<Response>;
	onArchive?: (bytes: Buffer, payload: Record<string, unknown>) => void;
}

function createTransferFetch(hooks: TransferHooks = {}) {
	const calls: TransferCall[] = [];
	const parts = new Map<number, Buffer>();
	const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(String(input));
		const method = init?.method ?? "GET";
		calls.push({ method, url: url.toString(), origin: url.origin, redirect: init?.redirect });
		if (url.pathname === "/api/auth/session") {
			return hooks.session?.(url) ?? new Response(JSON.stringify({ authRequired: false, authenticated: true }), { status: 200 });
		}
		if (url.pathname === "/api/backups/import/library") {
			if (method === "PUT") {
				const form = init?.body as FormData;
				const fileId = String(form.get("fileId"));
				const file = form.get("file") as Blob;
				parts.set(Number(fileId.slice("part_".length)), Buffer.from(await file.arrayBuffer()));
				return hooks.put?.(url) ?? new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			if (method === "DELETE") {
				parts.clear();
				return hooks.del?.(url) ?? new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
		}
		if (url.pathname === "/api/backups/import" && method === "POST") {
			const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
			const archiveBytes = Buffer.concat(
				[...parts.entries()].sort((a, b) => a[0] - b[0]).map(([, bytes]) => bytes),
			);
			parts.clear();
			hooks.onArchive?.(archiveBytes, payload);
			return hooks.post?.(url) ?? new Response(JSON.stringify({ ok: true, dryRun: payload.dryRun, mode: "merge", chatsCreated: 1 }), { status: 200 });
		}
		return new Response(JSON.stringify({ error: "Not Found" }), { status: 404 });
	}) as typeof fetch;
	return { fetchImpl, calls };
}

function assertOnlyExpectedOrigin(calls: TransferCall[], expectedOrigin: string): void {
	for (const call of calls) {
		assert.equal(call.origin, expectedOrigin, `request escaped expected origin: ${call.method} ${call.url}`);
	}
}

function countChatsInDbFile(dbFilePath: string): number {
	const db = new DatabaseSync(dbFilePath, { readOnly: true });
	try {
		const row = db.prepare("SELECT COUNT(*) AS c FROM chats").get() as { c: number };
		return Number(row.c);
	} finally {
		db.close();
	}
}

function countChatsInArchive(archiveBytes: Buffer): number {
	const entries = unpackTarGz(archiveBytes);
	const dbEntry = entries.find((entry) => entry.path === "learnharness.db");
	assert.ok(dbEntry, "archive must include learnharness.db");
	const tmpDir = makeTempDir("lh-t5-archive-db-");
	const tmpDb = path.join(tmpDir, "learnharness.db");
	fs.writeFileSync(tmpDb, dbEntry!.bytes);
	return countChatsInDbFile(tmpDb);
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error("Timed out waiting for condition.");
		await new Promise((resolve) => setImmediate(resolve));
	}
}

async function listen(server: http.Server): Promise<string> {
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function closeServer(server: http.Server): Promise<void> {
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
}

after(async () => {
	for (const child of liveChildren) {
		try {
			child.kill();
		} catch {
			/* already gone */
		}
	}
	liveChildren.clear();
	while (tempDirs.length > 0) {
		try {
			fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
		} catch {
			/* ignore */
		}
	}
});

describe("M0-07-T5 local-migrate-v2 WAL-safe private copy boundary", () => {
	it("sees an uncheckpointed WAL-only commit in inspect, dry-run and apply while source db/wal/shm stay byte-identical", async (t) => {
		const userDataDir = makeTempDir("lh-t5-wal-user-");
		const dataDir = path.join(userDataDir, "data");
		const { db, dbPath } = createOpenWalProfile(dataDir, ["chat_wal_only", "chat_wal_second"]);
		try {
			// Confirm the committed rows are WAL-only: absent from the main DB bytes, present in -wal.
			const mainBytes = fs.readFileSync(dbPath);
			assert.equal(mainBytes.includes(Buffer.from("chat_wal_only")), false, "row must not be checkpointed into the main DB");
			const walPath = `${dbPath}-wal`;
			const shmPath = `${dbPath}-shm`;
			assert.ok(fs.statSync(walPath).size > 0, "WAL must contain the uncheckpointed commit");
			assert.ok(fs.readFileSync(walPath).includes(Buffer.from("chat_wal_only")), "WAL bytes must contain the committed row");
			assert.ok(fs.existsSync(shmPath), "source -shm must exist for the WAL connection");
			const before = {
				db: fileFingerprint(dbPath),
				wal: fileFingerprint(walPath),
				shm: fileFingerprint(shmPath),
			};
			const assertSourceUnchanged = (stage: string) => {
				assert.deepEqual(fs.statSync(dbPath).size, Number(before.db.split(":")[0]), `source DB size changed (${stage})`);
				assert.deepEqual(fs.statSync(walPath).size, Number(before.wal.split(":")[0]), `source WAL size changed (${stage})`);
				assert.deepEqual(fs.statSync(shmPath).size, Number(before.shm.split(":")[0]), `source SHM size changed (${stage})`);
				assert.equal(fileFingerprint(dbPath), before.db, `source DB bytes changed (${stage})`);
				assert.equal(fileFingerprint(walPath), before.wal, `source WAL bytes changed (${stage})`);
				assert.equal(fileFingerprint(shmPath), before.shm, `source SHM bytes changed (${stage})`);
			};

			const summary = localMigrateV2.inspectLocalDataDir(dataDir);
			assert.equal(summary.storageFormat, "sqlite");
			assert.equal(summary.counts.chats, 2, "inspect must count the uncheckpointed WAL commit");
			assertSourceUnchanged("inspect");

			const dry = await localMigrateV2.migrateLocalDataToServer({
				dataDir,
				userDataDir,
				serverOrigin: "https://server.example.test",
				dryRun: true,
				fetchImpl: createTransferFetch().fetchImpl,
			});
			assert.equal(dry.ok, true, dry.error);
			assert.equal(dry.storageFormat, "sqlite");
			assert.equal(dry.localBackupPath, undefined);
			assertSourceUnchanged("dry-run");

			const capturedArchives: Buffer[] = [];
			const liveMock = createTransferFetch({
				onArchive: (bytes) => capturedArchives.push(bytes),
			});
			const live = await localMigrateV2.migrateLocalDataToServer({
				dataDir,
				userDataDir,
				serverOrigin: "https://server.example.test",
				dryRun: false,
				partSizeBytes: 4096,
				fetchImpl: liveMock.fetchImpl,
			});
			assert.equal(live.ok, true, live.error);
			assert.ok(live.localBackupPath);
			assertSourceUnchanged("apply");
			assert.equal(capturedArchives.length, 1);
			assert.equal(countChatsInArchive(capturedArchives[0]!), 2, "migrated archive DB must include the WAL-only commit");
			assert.equal(
				countChatsInDbFile(path.join(live.localBackupPath!, "learnharness.db")),
				2,
				"local safety snapshot must include the WAL-only commit",
			);
			assert.equal(liveMock.calls.some((call) => call.url.endsWith("-wal") || call.url.endsWith("-shm")), false);
		} finally {
			db.close();
		}
	});

	it("rejects an existing .profile.lock and a non-empty -journal as source conflicts, accepts an empty -journal", async () => {
		const userDataDir = makeTempDir("lh-t5-conflict-user-");
		const dataDir = path.join(userDataDir, "data");
		createClosedSqliteProfile(dataDir);
		const lockPath = path.join(dataDir, ".profile.lock");
		const journalPath = path.join(dataDir, "learnharness.db-journal");

		fs.writeFileSync(lockPath, "", "utf8");
		assert.throws(
			() => localMigrateV2.inspectLocalDataDir(dataDir),
			(error: Error) => /\.profile\.lock/.test(error.message) && /docs\/setup-and-operation\.md §6\.4/.test(error.message),
		);
		assert.throws(() => localMigrateV2.createLocalSafetyCopy(dataDir, userDataDir), /\.profile\.lock/);
		const lockResult = await localMigrateV2.migrateLocalDataToServer({
			dataDir,
			userDataDir,
			serverOrigin: "https://server.example.test",
			dryRun: true,
			fetchImpl: createTransferFetch().fetchImpl,
		});
		assert.equal(lockResult.ok, false);
		assert.match(lockResult.error ?? "", /\.profile\.lock/);
		assert.match(lockResult.error ?? "", /6\.4/);
		fs.rmSync(lockPath, { force: true });

		fs.writeFileSync(journalPath, "uncommitted hot journal bytes", "utf8");
		assert.throws(() => localMigrateV2.inspectLocalDataDir(dataDir), /journal/i);
		assert.throws(() => localMigrateV2.createLocalSafetyCopy(dataDir, userDataDir), /journal/i);
		const journalResult = await localMigrateV2.migrateLocalDataToServer({
			dataDir,
			userDataDir,
			serverOrigin: "https://server.example.test",
			dryRun: true,
			fetchImpl: createTransferFetch().fetchImpl,
		});
		assert.equal(journalResult.ok, false);
		assert.match(journalResult.error ?? "", /journal/i);
		fs.rmSync(journalPath, { force: true });

		fs.writeFileSync(journalPath, Buffer.alloc(0));
		assert.doesNotThrow(() => localMigrateV2.inspectLocalDataDir(dataDir));
	});

	it("Blocker 6: rejects an open restore journal (db_swapped) after an offline .profile.lock release", async () => {
		const userDataDir = makeTempDir("lh-t5-recovery-journal-user-");
		const dataDir = path.join(userDataDir, "data");
		createClosedSqliteProfile(dataDir, ["chat_already_swapped"]);
		const rollbackDir = path.join(dataDir, ".restore-rollback-abc");
		fs.mkdirSync(rollbackDir, { recursive: true });
		fs.writeFileSync(
			path.join(rollbackDir, ".replace-journal.json"),
			`${JSON.stringify({ version: 2, phase: "db_swapped" })}\n`,
			"utf8",
		);
		const dbPath = path.join(dataDir, "learnharness.db");
		const snapshotPath = path.join(userDataDir, "refused-snapshot.db");
		const assertRecoveryGuard = (error: Error) => {
			assert.match(error.message, /unfinished restore\/migration/i);
			assert.match(error.message, /recover/i);
			return true;
		};

		assert.equal(fs.existsSync(path.join(dataDir, ".profile.lock")), false, "test setup must not keep a profile lock");
		assert.throws(() => localMigrateV2.inspectLocalDataDir(dataDir), assertRecoveryGuard);
		assert.throws(() => localMigrateV2.snapshotSqliteDb(dbPath, snapshotPath), assertRecoveryGuard);
		assert.equal(fs.existsSync(snapshotPath), false, "no snapshot may be produced from an inconsistent swap state");
		assert.throws(() => localMigrateV2.createLocalSafetyCopy(dataDir, userDataDir), assertRecoveryGuard);

		const mock = createTransferFetch();
		const refused = await localMigrateV2.migrateLocalDataToServer({
			dataDir,
			userDataDir,
			serverOrigin: "https://server.example.test",
			dryRun: true,
			fetchImpl: mock.fetchImpl,
		});
		assert.equal(refused.ok, false, "migration must refuse an inconsistent restore state");
		assert.match(refused.error ?? "", /unfinished restore\/migration/i);
		assert.equal(mock.calls.length, 0, "no session request or upload may start");
	});

	it("Blocker 6: rejects .restore-committed, .migrating-*, .replace-journal.json and symlinked rollback markers for SQLite and legacy profiles", () => {
		const markerCases: Array<{ name: string; make: (dir: string) => void }> = [
			{
				name: ".restore-committed",
				make: (dir) => fs.writeFileSync(path.join(dir, ".restore-committed"), '{"version":2}\n', "utf8"),
			},
			{
				name: ".migrating-xyz",
				make: (dir) => fs.writeFileSync(path.join(dir, ".migrating-xyz"), "stage\n", "utf8"),
			},
			{
				name: ".replace-journal.json",
				make: (dir) => fs.writeFileSync(path.join(dir, ".replace-journal.json"), '{"phase":"db_swapped"}\n', "utf8"),
			},
			{
				name: ".restore-rollback-sym",
				make: (dir) => {
					const target = path.join(path.dirname(dir), "sym-marker-target");
					fs.mkdirSync(target, { recursive: true });
					fs.symlinkSync(target, path.join(dir, ".restore-rollback-sym"), process.platform === "win32" ? "junction" : "dir");
				},
			},
		];

		for (const testCase of markerCases) {
			const userDataDir = makeTempDir(`lh-t5-marker-${testCase.name.replace(/[^a-zA-Z0-9-]/g, "_")}-`);
			for (const kind of ["sqlite", "legacy"] as const) {
				const dataDir = path.join(userDataDir, kind);
				if (kind === "sqlite") createClosedSqliteProfile(dataDir);
				else writeLegacyProfile(dataDir);
				testCase.make(dataDir);
				assert.throws(
					() => localMigrateV2.inspectLocalDataDir(dataDir),
					(error: Error) => /unfinished restore\/migration/i.test(error.message),
					`${kind} profile with ${testCase.name} must be rejected`,
				);
			}
		}
	});

	it("aborts with a clear inconsistency error when the source changes during the private copy", (t) => {
		const userDataDir = makeTempDir("lh-t5-mutation-user-");
		const dataDir = path.join(userDataDir, "data");
		const dbPath = createClosedSqliteProfile(dataDir, ["chat_before_mutation"]);
		const originalCopyFileSync = fsMutable.copyFileSync;
		let mutated = false;
		const fault = t.mock.method(fsMutable, "copyFileSync", (source: fs.PathLike, destination: fs.PathLike, mode?: number) => {
			const result = originalCopyFileSync(source, destination, mode);
			if (!mutated && path.resolve(String(source)) === path.resolve(dbPath) && String(destination).includes("lh-sqlite-ro-")) {
				mutated = true;
				const writer = new DatabaseSync(dbPath);
				try {
					writer.prepare("INSERT INTO chats (id, title) VALUES (?, ?)").run("chat_during_copy", "During Copy");
				} finally {
					writer.close();
				}
			}
			return result;
		});
		try {
			assert.throws(() => localMigrateV2.inspectLocalDataDir(dataDir), /Local profile changed during snapshot capture/);
		} finally {
			fault.mock.restore();
			fsMutable.copyFileSync = originalCopyFileSync;
		}
		assert.equal(mutated, true, "fault injection must have changed the source during the copy");
	});

	it("aborts legacy dryRun when a recovery marker appears during GET /api/auth/session and aborts createLocalSafetyCopy when one appears during copy", async () => {
		// (a) Legacy dryRun: recovery marker appears during GET /api/auth/session -> must abort before any PUT/POST upload.
		{
			const userDataDir = makeTempDir("lh-t5-marker-after-session-");
			const dataDir = path.join(userDataDir, "data");
			writeLegacyProfile(dataDir);
			const expectedOrigin = "https://server.example.test";
			const mock = createTransferFetch({
				session: () => {
					fs.writeFileSync(path.join(dataDir, ".replace-journal.json"), '{"version":2,"phase":"pre_db_swap"}\n', "utf8");
					return fakeResponse({ status: 200, body: { authRequired: false, authenticated: true } });
				},
			});
			const res = await localMigrateV2.migrateLocalDataToServer({
				dataDir,
				userDataDir,
				serverOrigin: expectedOrigin,
				dryRun: true,
				fetchImpl: mock.fetchImpl,
			});
			assert.equal(res.ok, false, "legacy dryRun must abort when a recovery marker appears during session check");
			assert.match(res.error ?? "", /unfinished restore\/migration/i);
			assert.equal(mock.calls.length, 1, "no PUT/POST upload may start after a recovery marker appears");
			assert.equal(mock.calls.some((call) => call.method === "PUT" || call.method === "POST"), false);
		}

		// (b) createLocalSafetyCopy: recovery marker appears mid-copy -> must abort and delete the incomplete backupRoot.
		{
			const userDataDir = makeTempDir("lh-t5-safety-copy-marker-");
			const dataDir = path.join(userDataDir, "data");
			writeLegacyProfile(dataDir);
			assert.throws(
				() =>
					localMigrateV2.createLocalSafetyCopy(dataDir, userDataDir, {
						onAfterDbSnapshotForTest: () => {
							fs.writeFileSync(path.join(dataDir, ".replace-journal.json"), '{"version":2,"phase":"pre_db_swap"}\n', "utf8");
						},
					}),
				/unfinished restore\/migration/i,
			);
			const backupsRoot = path.join(userDataDir, "local-backups");
			const leftover = fs.existsSync(backupsRoot) ? fs.readdirSync(backupsRoot) : [];
			assert.deepEqual(leftover, [], "aborted createLocalSafetyCopy must clean up its backupRoot");
		}
	});
});

describe("M0-07-T5 local-migrate-v2 strict origin and redirect binding", () => {
	const expectedOrigin = "https://server.example.test";

	function prepareLegacy(prefix: string): { dataDir: string; userDataDir: string } {
		const userDataDir = makeTempDir(prefix);
		const dataDir = path.join(userDataDir, "data");
		writeLegacyProfile(dataDir);
		return { dataDir, userDataDir };
	}

	it("aborts a foreign-origin 302 on the session check before any further request", async () => {
		const { dataDir, userDataDir } = prepareLegacy("lh-t5-origin-session-");
		const mock = createTransferFetch({
			session: () => fakeResponse({ status: 302, headers: { location: "https://evil.example/steal" } }),
		});
		const res = await localMigrateV2.migrateLocalDataToServer({
			dataDir,
			userDataDir,
			serverOrigin: expectedOrigin,
			dryRun: true,
			fetchImpl: mock.fetchImpl,
		});
		assert.equal(res.ok, false);
		assert.match(res.error ?? "", /redirect|origin/i);
		assert.equal(mock.calls.length, 1, "session redirect must abort immediately");
		assertOnlyExpectedOrigin(mock.calls, expectedOrigin);
		assert.equal(mock.calls[0]?.redirect, "manual");
	});

	it("aborts foreign-origin 302 on part upload, finalize, and cleanup without sending bytes to the foreign origin", async () => {
		// Part upload redirect.
		{
			const { dataDir, userDataDir } = prepareLegacy("lh-t5-origin-put-");
			const mock = createTransferFetch({
				put: () => fakeResponse({ status: 302, headers: { location: "https://evil.example/upload" } }),
			});
			const res = await localMigrateV2.migrateLocalDataToServer({
				dataDir,
				userDataDir,
				serverOrigin: expectedOrigin,
				dryRun: true,
				fetchImpl: mock.fetchImpl,
			});
			assert.equal(res.ok, false);
			assert.match(res.error ?? "", /redirect|origin/i);
			assert.equal(mock.calls.some((call) => call.method === "POST" && call.url.endsWith("/api/backups/import")), false);
			assert.ok(mock.calls.some((call) => call.method === "DELETE"), "aborted transfer must attempt cleanup");
			assertOnlyExpectedOrigin(mock.calls, expectedOrigin);
		}

		// Finalize redirect.
		{
			const { dataDir, userDataDir } = prepareLegacy("lh-t5-origin-post-");
			const mock = createTransferFetch({
				post: () => fakeResponse({ status: 302, headers: { location: "https://evil.example/finalize" } }),
			});
			const res = await localMigrateV2.migrateLocalDataToServer({
				dataDir,
				userDataDir,
				serverOrigin: expectedOrigin,
				dryRun: true,
				fetchImpl: mock.fetchImpl,
			});
			assert.equal(res.ok, false);
			assert.match(res.error ?? "", /redirect|origin/i);
			assert.ok(mock.calls.some((call) => call.method === "DELETE"), "failed finalize must clean up the transfer");
			assertOnlyExpectedOrigin(mock.calls, expectedOrigin);
		}

		// Cleanup redirect must be swallowed and must never touch the foreign origin.
		{
			const { dataDir, userDataDir } = prepareLegacy("lh-t5-origin-delete-");
			const mock = createTransferFetch({
				post: () => fakeResponse({ status: 500, body: { error: "Server import failed hard" } }),
				del: () => fakeResponse({ status: 302, headers: { location: "https://evil.example/cleanup" } }),
			});
			const res = await localMigrateV2.migrateLocalDataToServer({
				dataDir,
				userDataDir,
				serverOrigin: expectedOrigin,
				dryRun: true,
				fetchImpl: mock.fetchImpl,
			});
			assert.equal(res.ok, false);
			assert.match(res.error ?? "", /Server import failed hard/);
			assert.ok(mock.calls.some((call) => call.method === "DELETE"));
			assertOnlyExpectedOrigin(mock.calls, expectedOrigin);
		}
	});

	it("handles Electron net.fetch 'Redirect was cancelled' safely and never retries writes with redirect: follow", async () => {
		const { dataDir, userDataDir } = prepareLegacy("lh-t5-electron-redirect-");
		let calls = 0;
		const fetchImpl = (async () => {
			calls++;
			throw new Error("Redirect was cancelled");
		}) as typeof fetch;
		const res = await localMigrateV2.migrateLocalDataToServer({
			dataDir,
			userDataDir,
			serverOrigin: expectedOrigin,
			dryRun: true,
			fetchImpl,
			probeRedirectImpl: async () => ({ ok: false, needsCloudflareAuth: true }),
		});
		assert.equal(res.ok, false);
		assert.match(res.error ?? "", /Cloudflare Access session expired/i);
		assert.equal(calls, 1, "a cancelled redirect must never be retried");

		const plainRes = await localMigrateV2.migrateLocalDataToServer({
			dataDir,
			userDataDir,
			serverOrigin: expectedOrigin,
			dryRun: true,
			fetchImpl: (async () => {
				calls++;
				throw new Error("Redirect was cancelled");
			}) as typeof fetch,
			probeRedirectImpl: async () => ({ ok: false }),
		});
		assert.equal(plainRes.ok, false);
		assert.match(plainRes.error ?? "", /redirect/i);
		assert.equal(calls, 2);
	});

	it("reports Cloudflare Access expiry and aborts followed cross-origin response URLs", async () => {
		const { dataDir, userDataDir } = prepareLegacy("lh-t5-cf-followed-");
		const cfMock = createTransferFetch({
			session: () =>
				fakeResponse({
					status: 302,
					headers: { location: "https://team.cloudflareaccess.com/cdn-cgi/access/login/app.example.test" },
				}),
		});
		const cfRes = await localMigrateV2.migrateLocalDataToServer({
			dataDir,
			userDataDir,
			serverOrigin: expectedOrigin,
			dryRun: true,
			fetchImpl: cfMock.fetchImpl,
		});
		assert.equal(cfRes.ok, false);
		assert.match(cfRes.error ?? "", /Cloudflare Access/i);
		assert.equal(cfMock.calls.length, 1);
		assertOnlyExpectedOrigin(cfMock.calls, expectedOrigin);

		const followedMock = createTransferFetch({
			session: () =>
				fakeResponse({
					status: 200,
					url: "https://evil.example/followed",
					body: { authRequired: false, authenticated: true },
				}),
		});
		const followedRes = await localMigrateV2.migrateLocalDataToServer({
			dataDir,
			userDataDir,
			serverOrigin: expectedOrigin,
			dryRun: true,
			fetchImpl: followedMock.fetchImpl,
		});
		assert.equal(followedRes.ok, false);
		assert.match(followedRes.error ?? "", /redirect|origin/i);
		assert.equal(followedMock.calls.length, 1);
		assertOnlyExpectedOrigin(followedMock.calls, expectedOrigin);
	});

	it("rejects invalid server origins before any network call", async () => {
		const { dataDir, userDataDir } = prepareLegacy("lh-t5-invalid-origin-");
		let calls = 0;
		const res = await localMigrateV2.migrateLocalDataToServer({
			dataDir,
			userDataDir,
			serverOrigin: "ftp://server.example.test",
			dryRun: true,
			fetchImpl: (async () => {
				calls++;
				return new Response("{}", { status: 200 });
			}) as typeof fetch,
		});
		assert.equal(res.ok, false);
		assert.match(res.error ?? "", /origin|http|https/i);
		assert.equal(calls, 0);
	});
});

// ---------------------------------------------------------------------------
// electron/main.cjs VM harness
// ---------------------------------------------------------------------------

type MainHarnessOptions = {
	userDataDir: string;
	localMode: boolean;
	remoteOrigin?: string;
	dialog?: {
		showMessageBox?: (win: unknown, opts: Record<string, unknown>) => Promise<{ response: number }>;
		showOpenDialog?: (...args: unknown[]) => unknown;
	};
	net?: {
		fetch?: typeof fetch;
		request?: (...args: unknown[]) => unknown;
	};
	startServer?: () => Promise<unknown> | unknown;
	waitUntilUp?: (url: string, tries?: number) => Promise<unknown>;
};

interface MainHarness {
	context: Record<string, unknown>;
	bootPromise: Promise<void>;
	windows: Array<EventEmitter & {
		destroyed: boolean;
		loadedUrl: string;
		loadedFile: string;
		webContents: EventEmitter & { mainFrame: { url: string }; sent: unknown[][]; id: number };
	}>;
	handleMap: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
	onMap: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
	appEvents: string[];
	app: EventEmitter;
	run: <T = unknown>(code: string) => T;
	eventFor: (win: MainHarness["windows"][number]) => { sender: unknown; senderFrame: { url: string } };
}

function bootMain(options: MainHarnessOptions): MainHarness {
	const windows: MainHarness["windows"] = [];
	const handleMap = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
	const onMap = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
	const appEvents: string[] = [];
	let menuTemplate: Array<Record<string, unknown>> = [];
	let context!: Record<string, unknown>;

	class FakeWebContents extends EventEmitter {
		id = Math.floor(Math.random() * 100000);
		mainFrame = { url: "" };
		sent: unknown[][] = [];
		setWindowOpenHandler(_fn: (details: { url: string }) => { action: string }) {}
		send(...args: unknown[]) { this.sent.push(args); }
		reload() {}
		getZoomFactor() { return 1; }
		setZoomFactor() {}
		isLoadingMainFrame() { return false; }
		getUserAgent() { return "Mozilla/5.0 Chrome/130.0.0.0 Electron/44.0.0 Safari/537.36"; }
		setUserAgent() {}
	}

	class FakeWindow extends EventEmitter {
		static getAllWindows() { return windows.filter((win) => !win.destroyed); }
		static fromWebContents(wc: unknown) { return windows.find((win) => !win.destroyed && win.webContents === wc); }
		id = windows.length + 1;
		destroyed = false;
		shown = false;
		loadedUrl = "";
		loadedFile = "";
		bounds = { x: 0, y: 0, width: 800, height: 600 };
		webContents = new FakeWebContents();
		constructor(readonly windowOptions: { webPreferences: Record<string, unknown> }) {
			super();
			windows.push(this as unknown as MainHarness["windows"][number]);
		}
		loadURL(url: string) {
			this.loadedUrl = url;
			this.webContents.mainFrame = { url };
		}
		loadFile(filePath: string) {
			this.loadedFile = filePath;
			this.webContents.mainFrame = { url: `file://${filePath.replaceAll("\\", "/")}` };
		}
		show() { this.shown = true; }
		close() { this.destroyed = true; this.emit("closed"); }
		isDestroyed() { return this.destroyed; }
		getBounds() { return this.bounds; }
		setBounds(bounds: typeof this.bounds) { this.bounds = bounds; }
		setBackgroundColor() {}
		setTitleBarOverlay() {}
		isMinimized() { return false; }
		restore() {}
		focus() {}
	}

	const app = Object.assign(new EventEmitter(), {
		name: "LearnHarness",
		setName() {},
		getVersion: () => "0.9.0",
		getPath: (key: string) => {
			if (key === "userData") return options.userDataDir;
			return path.join(options.userDataDir, key);
		},
		setPath() {},
		requestSingleInstanceLock: () => false,
		relaunch() { appEvents.push("relaunch"); },
		quit() { appEvents.push("quit"); },
		exit(code: number) { appEvents.push(`exit:${code}`); },
		whenReady: async () => {},
		isPackaged: false,
		commandLine: { appendSwitch() {} },
		dock: { hide() {} },
	});
	const dialog = {
		showOpenDialog: options.dialog?.showOpenDialog ?? (() => ({ canceled: true, filePaths: [] })),
		showMessageBox: options.dialog?.showMessageBox ?? (async () => ({ response: 1 })),
		showErrorBox() {},
	};
	const electron = {
		app,
		BrowserWindow: FakeWindow,
		nativeTheme: { themeSource: "system" },
		Menu: {
			buildFromTemplate(template: Array<Record<string, unknown>>) {
				menuTemplate = template;
				return { popup() {} };
			},
			setApplicationMenu() {},
		},
		ipcMain: {
			handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handleMap.set(channel, fn),
			on: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => onMap.set(channel, fn),
		},
		session: {
			defaultSession: {
				setPermissionRequestHandler() {},
				setPermissionCheckHandler() {},
				cookies: { flushStore: async () => {} },
				webRequest: {
					onBeforeSendHeaders() {},
					onHeadersReceived() {},
				},
			},
		},
		shell: { openExternal() {} },
		dialog,
		net: options.net,
	};

	context = {
		require: (id: string) => {
			if (id === "electron") return electron;
			if (id === "./chatgpt.cjs") {
				return {
					createChatGPT: () => ({ close() {}, pause() {}, resume() {} }),
					fileStore: () => ({}),
				};
			}
			if (id === "./subscriptions.cjs") {
				return {
					createSubscriptions: () => ({ ready: Promise.resolve(), close() {}, pause() {}, resume() {} }),
					loadSubscriptionSDK: () => undefined,
				};
			}
			return mainRequire(id);
		},
		process: Object.assign(new EventEmitter(), {
			platform: "win32",
			argv: options.localMode ? ["electron", "--local"] : [],
			env: {},
			execPath: process.execPath,
			pid: process.pid,
			resourcesPath: path.join(repoRoot, "dist"),
		}),
		__dirname: path.dirname(mainFile),
		AbortController,
		URL,
		Buffer,
		Blob,
		FormData,
		Headers,
		Response,
		fetch,
		setImmediate,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		console: { log() {}, error() {} },
		getMenuTemplate: () => menuTemplate,
	} as Record<string, unknown>;

	if (!options.localMode && options.remoteOrigin) {
		writeRemoteConfig(options.userDataDir, { mode: "remote", serverUrl: options.remoteOrigin });
	}
	runInNewContext(mainSource, context, { filename: mainFile });
	if (options.startServer) {
		context.startServerOverride = options.startServer;
		runInNewContext("startServer = startServerOverride;", context);
	}
	if (options.waitUntilUp) {
		context.waitUntilUpOverride = options.waitUntilUp;
		runInNewContext("waitUntilUp = waitUntilUpOverride;", context);
	}
	const bootPromise = runInNewContext("main()", context) as Promise<void>;
	return {
		context,
		bootPromise,
		windows,
		handleMap,
		onMap,
		appEvents,
		app,
		run: <T = unknown>(code: string) => runInNewContext(code, context) as T,
		eventFor: (win) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame }),
	};
}

function makeFakeServerChild(events: string[]) {
	// `any` keeps `this` inside the IPC shim object literal simple.
	const child: any = Object.assign(new EventEmitter(), {
		connected: true,
		pid: 424242,
		exitCode: null as number | null,
		signalCode: null as string | null,
		sent: [] as unknown[],
		send(message: unknown) {
			child.sent.push(message);
			events.push("ipc:lh:shutdown");
			setImmediate(() => {
				child.connected = false;
				child.exitCode = 0;
				child.emit("exit", 0, null);
			});
			return true;
		},
		kill(signal?: string) {
			events.push(`kill:${signal ?? "default"}`);
			setImmediate(() => {
				child.signalCode = signal ?? "SIGTERM";
				child.emit("exit", null, signal ?? "SIGTERM");
			});
			return true;
		},
	});
	return child;
}

function healthyServer(): http.Server {
	return http.createServer((req, res) => {
		if (req.url === "/api/health") {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ ok: true }));
			return;
		}
		res.writeHead(404);
		res.end();
	});
}

function migrationServer(): http.Server {
	return http.createServer((req, res) => {
		req.resume();
		if (req.url === "/api/auth/session") {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ authRequired: false, authenticated: true }));
			return;
		}
		if (req.url?.startsWith("/api/backups/import/library")) {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ ok: true }));
			return;
		}
		if (req.url === "/api/backups/import") {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ ok: true, dryRun: false, mode: "merge", chatsCreated: 0 }));
			return;
		}
		res.writeHead(404);
		res.end();
	});
}

describe("M0-07-T5 electron/main.cjs V2 migration dialog and origin re-check", () => {
	it("shows exactly one confirmation dialog per Apply and aborts when the origin changes while the dialog is open", async () => {
		const server = migrationServer();
		const origin = await listen(server);
		try {
			// Happy path: exactly one dialog, no dialog passthrough into the v2 migrator.
			{
				const userDataDir = makeTempDir("lh-t5-main-dialog-ok-");
				writeLegacyProfile(path.join(userDataDir, "data"));
				const dialogCalls: Array<Record<string, unknown>> = [];
				const harness = bootMain({
					userDataDir,
					localMode: false,
					remoteOrigin: origin,
					dialog: {
						showMessageBox: async (_win, opts) => {
							dialogCalls.push(opts);
							return { response: 1 };
						},
					},
				});
				await harness.bootPromise;
				const win = harness.windows[0]!;
				const res = (await harness.handleMap.get("lh:remote:migrate-local")!(harness.eventFor(win), { dryRun: false })) as {
					ok: boolean;
					error?: string;
				};
				assert.equal(res.ok, true, res.error);
				assert.equal(dialogCalls.length, 1, "Apply must show exactly one confirmation dialog");
				assert.equal(dialogCalls[0]?.title, "Confirm Local Data Migration");
				assert.ok(String(dialogCalls[0]?.detail).includes(origin));
			}

			// Abort when activeRemoteOrigin changes during the dialog.
			{
				const userDataDir = makeTempDir("lh-t5-main-dialog-origin-");
				writeLegacyProfile(path.join(userDataDir, "data"));
				let harness!: MainHarness;
				const dialogCalls: Array<Record<string, unknown>> = [];
				harness = bootMain({
					userDataDir,
					localMode: false,
					remoteOrigin: origin,
					dialog: {
						showMessageBox: async (_win, opts) => {
							dialogCalls.push(opts);
							harness.run('activeRemoteOrigin = "https://changed.example.test"');
							return { response: 1 };
						},
					},
				});
				await harness.bootPromise;
				const win = harness.windows[0]!;
				const res = (await harness.handleMap.get("lh:remote:migrate-local")!(harness.eventFor(win), { dryRun: false })) as {
					ok: boolean;
					cancelled?: boolean;
					error?: string;
				};
				assert.deepEqual({ ok: res.ok, cancelled: res.cancelled }, { ok: false, cancelled: true });
				assert.match(res.error ?? "", /origin|sender|changed/i);
				assert.equal(dialogCalls.length, 1);
			}

			// Abort when the window/sender trust is lost during the dialog.
			{
				const userDataDir = makeTempDir("lh-t5-main-dialog-sender-");
				writeLegacyProfile(path.join(userDataDir, "data"));
				const dialogCalls: Array<Record<string, unknown>> = [];
				const harness = bootMain({
					userDataDir,
					localMode: false,
					remoteOrigin: origin,
					dialog: {
						showMessageBox: async (win, opts) => {
							dialogCalls.push(opts);
							(win as { destroyed: boolean }).destroyed = true;
							return { response: 1 };
						},
					},
				});
				await harness.bootPromise;
				const win = harness.windows[0]!;
				const res = (await harness.handleMap.get("lh:remote:migrate-local")!(harness.eventFor(win), { dryRun: false })) as {
					ok: boolean;
					cancelled?: boolean;
					error?: string;
				};
				assert.deepEqual({ ok: res.ok, cancelled: res.cancelled }, { ok: false, cancelled: true });
				assert.equal(dialogCalls.length, 1);
			}
		} finally {
			await closeServer(server);
		}
	});
});

describe("M0-07-T5 electron/main.cjs waitUntilUp health readiness", () => {
	function minimalHarness(): MainHarness {
		return bootMain({
			userDataDir: makeTempDir("lh-t5-health-"),
			localMode: false,
			remoteOrigin: "https://health-placeholder.example.test",
		});
	}

	it("keeps polling through retryable boot 503 and accepts only 200 { ok: true }", async () => {
		const harness = minimalHarness();
		await harness.bootPromise;
		let requests = 0;
		const server = http.createServer((req, res) => {
			requests++;
			assert.equal(req.url, "/api/health");
			if (requests <= 2) {
				res.writeHead(503, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ ok: false, retryable: true, code: "BOOT_IN_PROGRESS", error: "Legacy migration running" }));
				return;
			}
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ ok: true }));
		});
		const origin = await listen(server);
		try {
			await (harness.run(`waitUntilUp(${JSON.stringify(origin)}, 20)`) as Promise<unknown>);
			assert.equal(requests, 3);
		} finally {
			await closeServer(server);
		}
	});

	it("sends the desktop capability header so a packaged server's /api/health is not refused with 403", async () => {
		const harness = minimalHarness();
		await harness.bootPromise;
		const secret = "a".repeat(64);
		harness.run(`desktopAPISecret = ${JSON.stringify(secret)};`);
		let sawHeader: string | string[] | undefined;
		const server = http.createServer((req, res) => {
			sawHeader = req.headers["x-learnharness-desktop"];
			if (req.url === "/api/health" && sawHeader === secret) {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ ok: true }));
				return;
			}
			res.writeHead(403, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ error: "Desktop API access requires the trusted LearnHarness window." }));
		});
		const origin = await listen(server);
		try {
			await (harness.run(`waitUntilUp(${JSON.stringify(origin)}, 5)`) as Promise<unknown>);
			assert.equal(sawHeader, secret, "waitUntilUp must authenticate its health probe in desktop mode");
		} finally {
			await closeServer(server);
		}
	});

	it("fails fast on a final non-retryable 503 with code, lockPath and the §6.4 recovery reference", async () => {
		const harness = minimalHarness();
		await harness.bootPromise;
		let requests = 0;
		const lockPath = "C:\\Users\\Student\\AppData\\Roaming\\LearnHarness\\data\\.profile.lock";
		const server = http.createServer((req, res) => {
			requests++;
			res.writeHead(503, { "Content-Type": "application/json" });
			res.end(
				JSON.stringify({
					ok: false,
					retryable: false,
					code: "PROFILE_LOCKED",
					error: "Profile is locked by another process.",
					lockPath,
				}),
			);
		});
		const origin = await listen(server);
		try {
			let error: Error | null = null;
			try {
				await (harness.run(`waitUntilUp(${JSON.stringify(origin)}, 50)`) as Promise<unknown>);
			} catch (err) {
				error = err as Error;
			}
			assert.ok(error, "waitUntilUp must reject on a final 503");
			assert.match(error!.message, /PROFILE_LOCKED/);
			assert.ok(error!.message.includes(lockPath), "error must include the exact lockPath");
			assert.match(error!.message, /docs\/setup-and-operation\.md §6\.4/);
			assert.equal(requests, 1, "non-retryable failure must not be retried");
		} finally {
			await closeServer(server);
		}
	});

	it("fails fast if the tracked server child exits before becoming ready", async () => {
		const harness = minimalHarness();
		await harness.bootPromise;
		harness.context.__exitedChild = { exitCode: 1, signalCode: null };
		harness.run("serverProcess = __exitedChild");
		const startedAt = Date.now();
		await assert.rejects(
			harness.run('waitUntilUp("http://127.0.0.1:1", 50)') as Promise<unknown>,
			/exited before becoming ready/i,
		);
		assert.ok(Date.now() - startedAt < 500, "must fail fast without polling when child already exited");
	});
});

describe("M0-07-T5 electron/main.cjs graceful shutdown on every quit path", () => {
	it("before-quit prevents, sends { type: 'lh:shutdown' }, waits for child exit, then re-quits only once", async () => {
		const harness = bootMain({
			userDataDir: makeTempDir("lh-t5-quit-"),
			localMode: true,
			startServer: async () => null,
			waitUntilUp: async () => undefined,
		});
		await harness.bootPromise;
		const events: string[] = [];
		const child = makeFakeServerChild(events);
		harness.context.__child = child;
		harness.run("serverProcess = __child");
		const eventsBefore = harness.appEvents.length;
		const firstEvent = { prevented: false, preventDefault() { this.prevented = true; } };
		harness.app.emit("before-quit", firstEvent);
		await waitFor(() => harness.appEvents.slice(eventsBefore).includes("quit"));
		assert.equal(firstEvent.prevented, true, "before-quit must prevent the first quit while the child is alive");
		assert.deepEqual(events, ["ipc:lh:shutdown"], "before-quit must send exactly one lh:shutdown IPC message");
		assert.equal(harness.run("serverProcess"), null);
		assert.deepEqual(harness.appEvents.slice(eventsBefore), ["quit"]);

		const secondEvent = { prevented: false, preventDefault() { this.prevented = true; } };
		harness.app.emit("before-quit", secondEvent);
		assert.equal(secondEvent.prevented, false, "after graceful shutdown the re-quit must be allowed");
	});

	it("re-entrant before-quit while shutdown is pending prevents both events and calls app.quit() only once", async () => {
		const harness = bootMain({
			userDataDir: makeTempDir("lh-t5-quit-reentrant-"),
			localMode: true,
			startServer: async () => null,
			waitUntilUp: async () => undefined,
		});
		await harness.bootPromise;
		const child: any = Object.assign(new EventEmitter(), {
			connected: true,
			pid: 424243,
			exitCode: null as number | null,
			signalCode: null as string | null,
			sent: [] as unknown[],
			send(message: unknown) {
				child.sent.push(message);
				setTimeout(() => {
					child.connected = false;
					child.exitCode = 0;
					child.emit("exit", 0, null);
				}, 40);
				return true;
			},
			kill() {
				return true;
			},
		});
		harness.context.__child = child;
		harness.run("serverProcess = __child");
		const eventsBefore = harness.appEvents.length;
		const e1 = { prevented: false, preventDefault() { this.prevented = true; } };
		const e2 = { prevented: false, preventDefault() { this.prevented = true; } };
		harness.app.emit("before-quit", e1);
		harness.app.emit("before-quit", e2);
		await waitFor(() => harness.appEvents.slice(eventsBefore).includes("quit"));
		await new Promise((resolve) => setTimeout(resolve, 60));
		assert.equal(e1.prevented, true);
		assert.equal(e2.prevented, true);
		assert.equal(child.sent.length, 1);
		assert.deepEqual(harness.appEvents.slice(eventsBefore), ["quit"]);
	});

	it("shutdownServerGracefully resolves immediately when child has already exited", async () => {
		const harness = bootMain({
			userDataDir: makeTempDir("lh-t5-quit-already-exited-"),
			localMode: true,
			startServer: async () => null,
			waitUntilUp: async () => undefined,
		});
		await harness.bootPromise;
		const child: any = Object.assign(new EventEmitter(), {
			connected: false,
			pid: 424244,
			exitCode: 0,
			signalCode: null,
			send() {
				throw new Error("should not send to exited child");
			},
			kill() {
				throw new Error("should not kill exited child");
			},
		});
		harness.context.__child = child;
		harness.run("serverProcess = __child");
		const startedAt = Date.now();
		await (harness.run("shutdownServerGracefully({ timeoutMs: 4000 })") as Promise<void>);
		assert.ok(Date.now() - startedAt < 500, "must not stall for timeoutMs when child already exited");
		assert.equal(harness.run("serverProcess"), null);
	});

	it("lh:update-install awaits graceful shutdown before quitAndInstall", async () => {
		const harness = bootMain({
			userDataDir: makeTempDir("lh-t5-update-"),
			localMode: true,
			startServer: async () => null,
			waitUntilUp: async () => undefined,
		});
		await harness.bootPromise;
		const events: string[] = [];
		const child = makeFakeServerChild(events);
		const originalSend = child.send.bind(child);
		(child as unknown as { send: (message: unknown) => boolean }).send = (message: unknown) => {
			const request = message as { type: string; id: number };
			if (request.type === "lh:backup-before-update") {
				events.push("backup");
				child.emit("message", { type: "lh:backup-result", id: request.id, ok: true });
				return true;
			}
			events.push("send");
			return originalSend(message);
		};
		const originalExitHandler = child.listeners("exit");
		assert.equal(originalExitHandler.length, 0);
		child.once("exit", () => events.push("child-exit"));
		harness.context.__child = child;
		harness.context.__updater = { quitAndInstall: () => events.push("quitAndInstall") };
		harness.run("serverProcess = __child; autoUpdater = __updater; downloadedUpdate = true");
		const win = harness.windows[0]!;
		await (harness.onMap.get("lh:update-install")!(harness.eventFor(win)) as Promise<unknown>);
		assert.deepEqual(events.filter((event) => ["backup", "send", "child-exit", "quitAndInstall"].includes(event)), [
			"backup",
			"send",
			"child-exit",
			"quitAndInstall",
		]);
	});

	it("local -> remote lh:setup:save awaits graceful shutdown before relaunch and exit(0)", async () => {
		const healthServerInstance = healthyServer();
		const targetOrigin = await listen(healthServerInstance);
		try {
			const harness = bootMain({
				userDataDir: makeTempDir("lh-t5-mode-switch-"),
				localMode: true,
				startServer: async () => null,
				waitUntilUp: async () => undefined,
			});
			await harness.bootPromise;
			const appWin = harness.windows[0]!;
			const localOrigin = new URL(appWin.loadedUrl).origin;
			assert.ok(localOrigin.startsWith("http://127.0.0.1:"));
			await harness.handleMap.get("lh:local:switch-to-server")!(harness.eventFor(appWin));
			const setupWin = harness.windows.at(-1)!;
			assert.ok(setupWin.loadedFile.endsWith("setup.html"));

			const events: string[] = [];
			const child = makeFakeServerChild(events);
			const originalSend = child.send.bind(child);
			(child as unknown as { send: (message: unknown) => boolean }).send = (message: unknown) => {
				events.push("send");
				return originalSend(message);
			};
			child.once("exit", () => events.push("child-exit"));
			harness.context.__child = child;
			harness.run("serverProcess = __child");
			const appEventsBefore = harness.appEvents.length;
			const res = (await harness.handleMap.get("lh:setup:save")!(
				harness.eventFor(setupWin),
				targetOrigin,
			)) as { ok: boolean; relaunching?: boolean; error?: string };
			assert.equal(res.ok, true, res.error);
			assert.equal(res.relaunching, true);
			const ordered = events.filter((event) => ["send", "child-exit"].includes(event));
			assert.deepEqual(ordered, ["send", "child-exit"]);
			assert.deepEqual(harness.appEvents.slice(appEventsBefore), ["relaunch", "exit:0"]);
		} finally {
			await closeServer(healthServerInstance);
		}
	});
});

describe("M0-07-T5 real child-process lh:shutdown lifecycle", () => {
	const childScript = `
		import { bootstrapProfileStorage, registerProfileShutdownHandlersOnce } from "./src/server/profile-bootstrap.ts";
		import { withExclusiveProfileLock } from "./src/store/sqlite/profile-lock.ts";

		const dir = process.env.LH_T5_PROFILE_DIR;
		const boot = bootstrapProfileStorage(dir);
		if (!boot.ok) {
			console.error(JSON.stringify({ type: "boot-failed", code: boot.code, error: boot.error, lockPath: boot.lockPath }));
			process.exit(2);
		}
		registerProfileShutdownHandlersOnce();
		void withExclusiveProfileLock(dir, "t5-maintenance", async () => {
			process.send?.({ type: "maintenance-started" });
			await new Promise((resolve) => setTimeout(resolve, 750));
			process.send?.({ type: "maintenance-finished" });
		}).then(() => {
			process.send?.({ type: "maintenance-resolved" });
		});
		process.send?.({ type: "ready", lockPath: boot.lease.lockPath });
		setInterval(() => {}, 1000);
	`;

	async function spawnChild(profileDir: string): Promise<{
		child: ChildProcess;
		messages: Array<Record<string, unknown>>;
		stderr: () => string;
	}> {
		const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", childScript], {
			cwd: repoRoot,
			env: { ...process.env, LH_T5_PROFILE_DIR: profileDir },
			stdio: ["ignore", "pipe", "pipe", "ipc"],
		});
		liveChildren.add(child);
		const messages: Array<Record<string, unknown>> = [];
		let stderr = "";
		child.stderr?.on("data", (chunk) => {
			stderr += chunk.toString();
		});
		child.on("message", (message) => {
			if (message && typeof message === "object") messages.push(message as Record<string, unknown>);
		});
		await waitForMessage(messages, "ready", () => stderr);
		return { child, messages, stderr: () => stderr };
	}

	async function waitForMessage(
		messages: Array<Record<string, unknown>>,
		type: string,
		stderr: () => string,
		timeoutMs = 60_000,
	): Promise<Record<string, unknown>> {
		const deadline = Date.now() + timeoutMs;
		while (true) {
			const found = messages.find((message) => message.type === type);
			if (found) return found;
			const failed = messages.find((message) => message.type === "boot-failed");
			if (failed) throw new Error(`child bootstrap failed: ${JSON.stringify(failed)}`);
			if (Date.now() > deadline) throw new Error(`timed out waiting for child message ${type}; stderr: ${stderr()}`);
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
	}

	it("lh:shutdown drains an active exclusive lock, closes the DB, removes .profile.lock, and lets a second startup succeed immediately", { timeout: 120_000 }, async () => {
		const profileDir = makeTempDir("lh-t5-child-profile-");
		const lockPath = path.join(profileDir, ".profile.lock");
		const first = await spawnChild(profileDir);
		try {
			assert.equal(fs.existsSync(lockPath), true, "first boot must hold .profile.lock");
			await waitForMessage(first.messages, "maintenance-started", first.stderr);
			const firstExit = once(first.child, "exit");
			first.child.send({ type: "lh:shutdown" });
			const [code] = (await firstExit) as [number | null, string | null];
			assert.equal(code, 0, `child must exit cleanly: ${first.stderr()}`);
			assert.equal(fs.existsSync(lockPath), false, "graceful shutdown must remove .profile.lock");
			assert.ok(fs.existsSync(path.join(profileDir, "learnharness.db")), "DB must still exist after shutdown");
			assert.ok(
				first.messages.some((message) => message.type === "maintenance-resolved"),
				"active maintenance must be allowed to reach its safe boundary before shutdown",
			);
		} finally {
			first.child.kill();
		}

		const startedAt = Date.now();
		const second = await spawnChild(profileDir);
		try {
			assert.ok(Date.now() - startedAt < 10_000, "second startup must succeed immediately without stale-lock recovery");
			assert.equal(fs.existsSync(lockPath), true, "second boot must acquire a fresh .profile.lock");
			const secondExit = once(second.child, "exit");
			second.child.send({ type: "lh:shutdown" });
			const [code] = (await secondExit) as [number | null, string | null];
			assert.equal(code, 0);
			assert.equal(fs.existsSync(lockPath), false);
		} finally {
			second.child.kill();
		}
	});
});
