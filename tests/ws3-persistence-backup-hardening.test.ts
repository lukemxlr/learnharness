import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	BackupConflictError,
	createBackupSnapshot,
	importBackupArchiveAsync,
	restoreBackupSnapshotAsync,
} from "../src/server/backups.ts";
import { packTarGz } from "../src/server/backup-archive.ts";
import { reconcileLibraryCatalog } from "../src/server/library.ts";
import { beginTurn, endTurn } from "../src/server/turn-liveness.ts";
import { AUTH_FILE } from "../config.ts";
import { authStore } from "../src/store/auth.ts";

function makeTempProfile(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function seedProfile(dataDir: string, marker: string, largeLibraryMiB = 0): void {
	fs.mkdirSync(path.join(dataDir, "chats"), { recursive: true });
	fs.writeFileSync(
		path.join(dataDir, "chats", "chat-1.json"),
		JSON.stringify({ id: "chat-1", title: `Chat ${marker}`, messages: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }),
	);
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
}

describe("WS-3: persistence, concurrency, and streaming backup/restore hardening", () => {
	it("merges staged Study Library files alongside existing local files", async () => {
		const dir = makeTempProfile("lh-ws3-merge-");
		try {
			const files = path.join(dir, "library", "files");
			fs.mkdirSync(files, { recursive: true });
			fs.writeFileSync(path.join(files, "incoming.txt"), "incoming");
			const snapshot = createBackupSnapshot({ dataDir: dir, reason: "manual", includeLibrary: true });
			fs.unlinkSync(path.join(files, "incoming.txt"));
			fs.writeFileSync(path.join(files, "local.txt"), "local");
			const preview = await restoreBackupSnapshotAsync({ id: snapshot.id, mode: "merge", dryRun: true, dataDir: dir });
			assert.equal(preview.counts.libraryFiles, 1);
			assert.deepEqual(fs.readdirSync(files), ["local.txt"]);
			await restoreBackupSnapshotAsync({ id: snapshot.id, mode: "merge", dataDir: dir });
			assert.equal(fs.readFileSync(path.join(files, "incoming.txt"), "utf8"), "incoming");
			assert.equal(fs.readFileSync(path.join(files, "local.txt"), "utf8"), "local");
		} finally {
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
				importBackupArchiveAsync({ source, mode: "replace", dryRun: true, dataDir: dir }),
				/Invalid Study Library catalog/,
			);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("rejects backup restore with 409 BackupConflictError while a chat turn is running", async () => {
		const dir = makeTempProfile("lh-ws3-conflict-");
		try {
			seedProfile(dir, "v1");
			const snap = createBackupSnapshot({ dataDir: dir, reason: "manual", includeLibrary: false });
			beginTurn("active-chat-ws3");
			try {
				await assert.rejects(
					() => restoreBackupSnapshotAsync({ id: snap.id, mode: "replace", dryRun: false, dataDir: dir }),
					(err: unknown) => err instanceof BackupConflictError && err.status === 409,
				);
			} finally {
				endTurn("active-chat-ws3");
			}
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("rejects replacement when a turn starts during archive extraction", async () => {
		const dir = makeTempProfile("lh-ws3-late-turn-");
		try {
			seedProfile(dir, "backup");
			const snap = createBackupSnapshot({ dataDir: dir, reason: "manual" });
			seedProfile(dir, "live");
			const restore = restoreBackupSnapshotAsync({ id: snap.id, dataDir: dir });
			beginTurn("late-chat-ws3");
			try {
				await assert.rejects(restore, BackupConflictError);
				assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).unknownMarker, "live");
			} finally {
				endTurn("late-chat-ws3");
			}
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("rolls back live profile completely when replace restore aborts/crashes mid-swap", async () => {
		const dir = makeTempProfile("lh-ws3-rollback-");
		try {
			seedProfile(dir, "original-backup");
			const snap = createBackupSnapshot({ dataDir: dir, reason: "manual", includeLibrary: false });

			// Mutate live profile after snapshot
			fs.writeFileSync(
				path.join(dir, "chats", "chat-1.json"),
				JSON.stringify({ id: "chat-1", title: "Live Unsaved Work", messages: [] }),
			);

			await assert.rejects(
				() =>
					restoreBackupSnapshotAsync({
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
			const chatAfter = JSON.parse(fs.readFileSync(path.join(dir, "chats", "chat-1.json"), "utf8")) as { title: string };
			assert.equal(chatAfter.title, "Live Unsaved Work");
			const stray = fs.readdirSync(dir).filter((n) => n.startsWith(".restore-stage-") || n.startsWith(".restore-rollback-"));
			assert.deepEqual(stray, []);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("streams a large (~120 MiB) Study Library backup and restore with bounded RSS/heap growth", async () => {
		const dir = makeTempProfile("lh-ws3-large-");
		try {
			seedProfile(dir, "large-v1", 120);
			const snap = createBackupSnapshot({ dataDir: dir, reason: "manual", includeLibrary: true });
			assert.ok(snap.includesLibrary);
			assert.ok((snap.counts.libraryBytes ?? 0) >= 120 * 1024 * 1024, `Expected >=120 MiB in snapshot, got ${snap.counts.libraryBytes}`);

			// Mutate live state before restore
			fs.writeFileSync(
				path.join(dir, "chats", "chat-1.json"),
				JSON.stringify({ id: "chat-1", title: "Modified Before Restore", messages: [] }),
			);

			const memBefore = process.memoryUsage();
			const result = await restoreBackupSnapshotAsync({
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

			// Verify restored chat + all 10 library files intact
			const restoredChat = JSON.parse(fs.readFileSync(path.join(dir, "chats", "chat-1.json"), "utf8")) as { title: string };
			assert.equal(restoredChat.title, "Chat large-v1");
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
