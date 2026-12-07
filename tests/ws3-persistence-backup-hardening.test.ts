import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

// Isolate LH_DATA_DIR & LH_AUTH_FILE BEFORE loading config / stores / backup modules so repo/data & auth.json are never touched.
const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ws3-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;
process.env.LH_AUTH_FILE = path.join(BOOT_DATA_DIR, "auth.json");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs, closeAppDb } = await import("../src/store/sqlite/db.ts");
const {
	ProfileExclusiveLockError,
	releaseAllProfileLocks,
} = await import("../src/store/sqlite/profile-lock.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { BackupConflictError } = await import("../src/server/backup-guards.ts");
const {
	createBackupSnapshotV2Async,
	importBackupArchiveV2Async,
	restoreBackupSnapshotV2Async,
} = await import("../src/server/backups-v2.ts");
const { packTarGz } = await import("../src/server/backup-archive.ts");
const { reconcileLibraryCatalog } = await import("../src/server/library.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { AUTH_FILE } = await import("../config.ts");
const { authStore } = await import("../src/store/auth.ts");

const createdDirs: string[] = [BOOT_DATA_DIR];
const bootstrappedDirs = new Set<string>();

function ensureProfileBootstrapped(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	// The owner lease is not needed for these unit-level backup exercises; the profile
	// stays ready and each restore/import acquires its own exclusive maintenance lock.
	result.lease.release();
	bootstrappedDirs.add(dir);
}

function makeTempProfile(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	createdDirs.push(dir);
	ensureProfileBootstrapped(dir);
	return dir;
}

ensureProfileBootstrapped(BOOT_DATA_DIR);

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of createdDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

interface SeededProfile {
	chatId: string;
	title: string;
}

function seedProfile(dataDir: string, marker: string, largeLibraryMiB = 0): SeededProfile {
	const chatStore = createSqliteChatStore(dataDir);
	const title = `Chat ${marker}`;
	const chat = chatStore.createChat(title, "practice");
	fs.writeFileSync(
		path.join(dataDir, "settings.json"),
		JSON.stringify({ version: 1, general: { startPage: "dashboard" }, unknownMarker: marker }),
	);

	if (largeLibraryMiB > 0) {
		const libFilesDir = path.join(dataDir, "library", "files");
		const libMetaDir = path.join(dataDir, "library", ".meta");
		fs.mkdirSync(libFilesDir, { recursive: true });
		fs.mkdirSync(libMetaDir, { recursive: true });
		// Write compressible-but-large binary chunks across multiple files so tar.gz stays fast while uncompressed size is realistic
		const chunk = Buffer.alloc(1024 * 1024, 0x41); // 1 MiB
		const fileCount = 30;
		const perFileMiB = Math.max(1, Math.floor(largeLibraryMiB / fileCount));
		for (let i = 0; i < fileCount; i++) {
			const relPath = `lecture-${i}.txt`;
			const absPath = path.join(libFilesDir, relPath);
			const fd = fs.openSync(absPath, "w");
			try {
				for (let m = 0; m < perFileMiB; m++) {
					chunk[0] = 0x41 + ((i * 7 + m) % 26);
					fs.writeSync(fd, chunk);
				}
			} finally {
				fs.closeSync(fd);
			}
		}
		reconcileLibraryCatalog(dataDir);
	}

	return { chatId: chat.id, title };
}

describe("WS-3: persistence, concurrency, and streaming backup/restore hardening", () => {
	it("merges staged Study Library files alongside existing local files", async () => {
		const dir = makeTempProfile("lh-ws3-merge-");
		try {
			seedProfile(dir, "merge-backup");
			const files = path.join(dir, "library", "files");
			fs.mkdirSync(files, { recursive: true });
			fs.writeFileSync(path.join(files, "incoming.txt"), "incoming");
			reconcileLibraryCatalog(dir);
			const snapshot = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual", includeLibrary: true });
			fs.unlinkSync(path.join(files, "incoming.txt"));
			fs.writeFileSync(path.join(files, "local.txt"), "local");
			reconcileLibraryCatalog(dir);
			const preview = await restoreBackupSnapshotV2Async({ id: snapshot.id, mode: "merge", dryRun: true, dataDir: dir });
			assert.equal(preview.counts.libraryFiles, 1);
			assert.deepEqual(fs.readdirSync(files), ["local.txt"]);
			await restoreBackupSnapshotV2Async({ id: snapshot.id, mode: "merge", dataDir: dir });
			assert.equal(fs.readFileSync(path.join(files, "incoming.txt"), "utf8"), "incoming");
			assert.equal(fs.readFileSync(path.join(files, "local.txt"), "utf8"), "local");
		} finally {
			closeAppDb(dir);
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("checks the Study Library catalog even for a legacy replace preview", async () => {
		const dir = makeTempProfile("lh-ws3-invalid-library-");
		try {
			const source = packTarGz([{
				path: "library/catalog.json", bytes: Buffer.from('{"version":0,"entries":[]}'), mtimeMs: 0,
			}]);
			await assert.rejects(
				importBackupArchiveV2Async({ source, mode: "replace", dryRun: true, dataDir: dir }),
				/Invalid Study Library catalog/,
			);
		} finally {
			closeAppDb(dir);
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("rejects backup restore with 409 BackupConflictError while a chat turn is running", async () => {
		const dir = makeTempProfile("lh-ws3-conflict-");
		try {
			seedProfile(dir, "v1");
			const snap = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual", includeLibrary: false });
			beginTurn("active-chat-ws3");
			try {
				await assert.rejects(
					() => restoreBackupSnapshotV2Async({ id: snap.id, mode: "replace", dryRun: false, dataDir: dir }),
					(err: unknown) => err instanceof BackupConflictError && err.status === 409,
				);
			} finally {
				endTurn("active-chat-ws3");
			}
		} finally {
			closeAppDb(dir);
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("blocks a turn that starts during archive extraction or the swap window (draining/exclusive 409)", async () => {
		// `beginTurn` uses the default profile, so exercise this against the bootstrapped
		// default LH_DATA_DIR exactly as a live server process would.
		const dir = BOOT_DATA_DIR;
		try {
			const backup = seedProfile(dir, "backup");
			const snap = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual" });
			const live = seedProfile(dir, "live");
			const chatStore = createSqliteChatStore(dir);
			chatStore.renameChat(live.chatId, "Live Unsaved Work");

			let midSwapTurnBlocked = false;
			const restore = restoreBackupSnapshotV2Async({
				id: snap.id,
				mode: "replace",
				dryRun: false,
				dataDir: dir,
				onAfterDbSwapForTest: () => {
					assert.throws(
						() => beginTurn("late-chat-ws3"),
						(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
					);
					midSwapTurnBlocked = true;
				},
			});
			// restoreFromArchiveSourceV2Async enters `draining` synchronously, so a late turn
			// is rejected before archive extraction even begins.
			assert.throws(
				() => beginTurn("late-chat-ws3"),
				(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
			);
			await restore;
			assert.equal(midSwapTurnBlocked, true, "the swap window must remain admission-closed");

			// The replacement committed atomically from the verified backup; the blocked turn
			// never touched the live profile.
			const restored = createSqliteChatStore(dir);
			assert.equal(restored.getChat(backup.chatId)?.title, backup.title);
			assert.equal(restored.getChat(live.chatId), null);
			const settingsAfter = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")) as { unknownMarker: string };
			assert.equal(settingsAfter.unknownMarker, "backup");
			const stray = fs.readdirSync(dir).filter((n) => n.startsWith(".restore-stage-") || n.startsWith(".restore-rollback-"));
			assert.deepEqual(stray, []);
		} finally {
			endTurn("late-chat-ws3");
			closeAppDb(dir);
		}
	});

	it("rolls back live profile completely when replace restore aborts/crashes mid-swap", async () => {
		const dir = makeTempProfile("lh-ws3-rollback-");
		try {
			seedProfile(dir, "original-backup");
			const snap = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual", includeLibrary: false });
			const live = seedProfile(dir, "live");
			const chatStore = createSqliteChatStore(dir);
			chatStore.renameChat(live.chatId, "Live Unsaved Work");

			await assert.rejects(
				() =>
					restoreBackupSnapshotV2Async({
						id: snap.id,
						mode: "replace",
						dryRun: false,
						dataDir: dir,
						onBeforeCommitForTest: () => {
							throw new Error("Simulated mid-swap crash");
						},
					}),
				/Simulated mid-swap crash/,
			);

			// Live profile MUST be intact after rollback, and no stray staging/rollback dirs left behind
			const chatAfter = createSqliteChatStore(dir).getChat(live.chatId);
			assert.equal(chatAfter?.title, "Live Unsaved Work");
			const settingsAfter = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")) as { unknownMarker: string };
			assert.equal(settingsAfter.unknownMarker, "live");
			const stray = fs.readdirSync(dir).filter((n) => n.startsWith(".restore-stage-") || n.startsWith(".restore-rollback-"));
			assert.deepEqual(stray, []);
		} finally {
			closeAppDb(dir);
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("streams a large (~120 MiB) Study Library backup and restore with bounded RSS/heap growth", async () => {
		const dir = makeTempProfile("lh-ws3-large-");
		try {
			const backup = seedProfile(dir, "large-v1", 120);
			const snap = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual", includeLibrary: true });
			assert.ok(snap.includesLibrary);
			assert.ok((snap.counts.libraryBytes ?? 0) >= 120 * 1024 * 1024, `Expected >=120 MiB in snapshot, got ${snap.counts.libraryBytes}`);

			// Mutate live state before restore
			const live = seedProfile(dir, "modified-before-restore");
			createSqliteChatStore(dir).renameChat(live.chatId, "Modified Before Restore");

			const memBefore = process.memoryUsage();
			const result = await restoreBackupSnapshotV2Async({
				id: snap.id,
				mode: "replace",
				dryRun: false,
				dataDir: dir,
			});
			const memAfter = process.memoryUsage();

			const rssDeltaMiB = (memAfter.rss - memBefore.rss) / (1024 * 1024);
			const heapDeltaMiB = (memAfter.heapUsed - memBefore.heapUsed) / (1024 * 1024);

			assert.equal(result.dryRun, false);
			assert.equal(result.mode, "replace");
			assert.ok(result.bytesWritten >= 120 * 1024 * 1024, `All 120 MiB restored (got ${result.bytesWritten})`);

			// Verify restored SQLite chat + all 30 library files intact
			const restoredStore = createSqliteChatStore(dir);
			assert.equal(restoredStore.getChat(backup.chatId)?.title, backup.title);
			assert.equal(restoredStore.getChat(live.chatId), null);
			for (let i = 0; i < 30; i++) {
				const st = fs.statSync(path.join(dir, "library", "files", `lecture-${i}.txt`));
				assert.equal(st.size, 4 * 1024 * 1024);
			}

			// Streaming extraction should NOT double-buffer the 120 MiB archive (~240+ MiB spike)
			assert.ok(
				rssDeltaMiB < 180,
				`Expected bounded RSS delta during streaming 120 MiB restore, got ${rssDeltaMiB.toFixed(1)} MiB (heap delta ${heapDeltaMiB.toFixed(1)} MiB)`,
			);
		} finally {
			closeAppDb(dir);
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("authStore.setAuthVar refuses to overwrite a corrupt auth.json with {}", () => {
		const hadExisting = fs.existsSync(AUTH_FILE);
		const prevBytes = hadExisting ? fs.readFileSync(AUTH_FILE) : null;
		fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
		try {
			fs.writeFileSync(AUTH_FILE, "{ corrupt json", "utf8");
			assert.throws(() => authStore.setAuthVar("OPENAI_API_KEY", "sk-test"), /corrupt/i);
			// File must remain untouched rather than silently wiped to { OPENAI_API_KEY }
			assert.equal(fs.readFileSync(AUTH_FILE, "utf8"), "{ corrupt json");
		} finally {
			if (hadExisting && prevBytes) fs.writeFileSync(AUTH_FILE, prevBytes);
			else fs.rmSync(AUTH_FILE, { force: true });
		}
	});
});
