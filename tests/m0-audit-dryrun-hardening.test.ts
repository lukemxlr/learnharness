import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { after, describe, it, mock } from "node:test";

import type { LibraryEntry } from "../src/core/contracts/library.ts";

const ISOLATED_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-dryrun-hardening-"));
// Keep staging and leak assertions local to this test process during combined runs.
mock.method(os, "tmpdir", () => ISOLATED_ROOT);
process.env.LH_DATA_DIR = path.join(ISOLATED_ROOT, "default-data");
process.env.LH_AUTH_FILE = path.join(ISOLATED_ROOT, "auth.json");

const { closeAllAppDbs, closeAppDb, getAppDb, resolveAppDbPath } = await import("../src/store/sqlite/db.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const {
	ProfileExclusiveLockError,
	ProfileLockError,
	releaseAllProfileLocks,
	withExclusiveProfileLock,
	withExclusiveProfileLockSync,
} = await import("../src/store/sqlite/profile-lock.ts");
const { BackupConflictError } = await import("../src/server/backups.ts");
const { extractTarGzToDir } = await import("../src/server/backup-archive.ts");
const { storeAttachment } = await import("../src/server/attachments.ts");
const { readLibraryCatalogRaw, reconcileLibraryCatalog } = await import("../src/server/library.ts");
const {
	createBackupSnapshotV2,
	restoreBackupSnapshotV2Async,
	restoreFromArchiveSourceV2Async,
} = await import("../src/server/backups-v2.ts");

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

async function spawnLongLivedLockHolder(dir: string): Promise<{ child: ChildProcess; pid: number }> {
	const repoRoot = path.resolve(import.meta.dirname, "..");
	const script = `
		import { acquireProfileOwnerLock } from "./src/store/sqlite/profile-lock.ts";
		acquireProfileOwnerLock(process.env.LH_TEST_DIR);
		process.stdout.write("READY\\n");
		setInterval(() => {}, 60_000);
	`;
	const child = spawn(
		process.execPath,
		["--experimental-strip-types", "--input-type=module", "-e", script],
		{
			cwd: repoRoot,
			env: { ...process.env, LH_DATA_DIR: dir, LH_TEST_DIR: dir },
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	await new Promise<void>((resolve, reject) => {
		let stdout = "";
		let stderr = "";
		const timer = setTimeout(() => reject(new Error(`lock holder timed out (stderr=${stderr})`)), 15_000);
		child.stdout?.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
			if (stdout.includes("READY")) {
				clearTimeout(timer);
				resolve();
			}
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.once("exit", (code) => {
			clearTimeout(timer);
			reject(new Error(`lock holder exited early with code ${String(code)} (stderr=${stderr})`));
		});
	});
	return { child, pid: child.pid! };
}

async function killAndWait(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return;
	const waitExit = new Promise<void>((resolve) => {
		child.once("exit", () => resolve());
	});
	child.kill("SIGKILL");
	await waitExit;
}

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	mock.restoreAll();
	try {
		fs.rmSync(ISOLATED_ROOT, { recursive: true, force: true });
	} catch {
		/* best-effort cleanup */
	}
});

describe("Dry-Run Hardening — Slice 1: Durchgehender Profilbesitz & interne Wartung (inkl. Restore nach ID)", () => {
	it("blocks both replace and merge dry-run when a foreign process acquires .profile.lock during async extraction", async () => {
		const sourceDir = makeTempDir("dr-s1-source-");
		openChatStore(sourceDir).createChat("Source Archive Chat");
		const backup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const archivePath = path.join(sourceDir, ".backups", `${backup.id}.tar.gz`);
		closeAppDb(sourceDir);

		for (const mode of ["replace", "merge"] as const) {
			const targetDir = makeTempDir(`dr-s1-target-${mode}-`);
			openChatStore(targetDir).createChat("Target Live Chat");
			closeAppDb(targetDir);

			let holder: ChildProcess | null = null;
			try {
				await assert.rejects(
					restoreFromArchiveSourceV2Async({
						source: archivePath,
						mode,
						dryRun: true,
						targetDir,
						safetyReason: "pre-restore",
						async onAfterDryRunExtractForTest() {
							// Foreign process acquires .profile.lock AFTER extraction, BEFORE live profile reads
							const spawned = await spawnLongLivedLockHolder(targetDir);
							holder = spawned.child;
						},
					}),
					(err: unknown) => {
						assert.ok(err instanceof ProfileLockError, `expected ProfileLockError for ${mode}, got ${String(err)}`);
						return true;
					},
					`${mode} dry-run must reject when foreign process acquires lock during extraction`,
				);
			} finally {
				if (holder) await killAndWait(holder);
			}
		}
	});

	it("blocks both replace and merge dry-run when an in-process exclusive maintenance lock starts during async extraction", async () => {
		const sourceDir = makeTempDir("dr-s1-maint-source-");
		openChatStore(sourceDir).createChat("Source Maint Chat");
		const backup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const archivePath = path.join(sourceDir, ".backups", `${backup.id}.tar.gz`);
		closeAppDb(sourceDir);

		for (const mode of ["replace", "merge"] as const) {
			const targetDir = makeTempDir(`dr-s1-maint-target-${mode}-`);
			openChatStore(targetDir).createChat("Target Maint Chat");
			closeAppDb(targetDir);

			const maintControl: { release: (() => void) | null } = { release: null };
			let maintPromise: Promise<void> | null = null;
			try {
				await assert.rejects(
					restoreFromArchiveSourceV2Async({
						source: archivePath,
						mode,
						dryRun: true,
						targetDir,
						safetyReason: "pre-restore",
						async onAfterDryRunExtractForTest() {
							// Start an active in-process exclusive maintenance operation while dry-run is mid-flight
							await new Promise<void>((started) => {
								maintPromise = withExclusiveProfileLock(targetDir, "simulated-maintenance", async () => {
									started();
									await new Promise<void>((done) => {
										maintControl.release = done;
									});
								});
							});
						},
					}),
					(err: unknown) => {
						assert.ok(
							err instanceof ProfileExclusiveLockError || err instanceof BackupConflictError,
							`expected exclusive lock/conflict error for ${mode}, got ${String(err)}`,
						);
						return true;
					},
					`${mode} dry-run must reject when in-process maintenance starts during extraction`,
				);
			} finally {
				maintControl.release?.();
				if (maintPromise) await maintPromise;
			}
		}
	});

	it("restoreBackupSnapshotV2Async (by backup ID) rejects foreign profile owner BEFORE reading .backups metadata in both dry-run modes", async () => {
		const targetDir = makeTempDir("dr-s1-byid-target-");
		openChatStore(targetDir).createChat("By-ID Chat");
		const backup = createBackupSnapshotV2({ dataDir: targetDir, reason: "manual" });
		closeAppDb(targetDir);

		// Corrupt .meta.json so if restoreBackupSnapshotV2Async reads metadata before lock check, it would throw SyntaxError instead of ProfileLockError!
		const metaPath = path.join(targetDir, ".backups", `${backup.id}.meta.json`);
		const origMeta = fs.readFileSync(metaPath);
		fs.writeFileSync(metaPath, "{not-valid-json", "utf8");

		const { child } = await spawnLongLivedLockHolder(targetDir);
		try {
			for (const mode of ["replace", "merge"] as const) {
				await assert.rejects(
					restoreBackupSnapshotV2Async({
						id: backup.id,
						mode,
						dryRun: true,
						dataDir: targetDir,
					}),
					(err: unknown) => {
						assert.ok(
							err instanceof ProfileLockError,
							`restoreBackupSnapshotV2Async (${mode} dryRun) must fail with ProfileLockError BEFORE reading metadata, got ${String(err)}`,
						);
						return true;
					},
				);
			}
		} finally {
			await killAndWait(child);
			fs.writeFileSync(metaPath, origMeta);
		}
	});

	it("restoreBackupSnapshotV2Async aborts both merge and replace dry-run when the selected backup is deleted during extraction (even after maintenance already finished)", async () => {
		for (const mode of ["merge", "replace"] as const) {
			const targetDir = makeTempDir(`dr-s1-byid-deleted-${mode}-`);
			const chats = openChatStore(targetDir);
			const chat = chats.createChat("Chat Before Backup Delete");
			const backup = createBackupSnapshotV2({ dataDir: targetDir, reason: "manual" });
			closeAppDb(targetDir);

			const archivePath = path.join(targetDir, ".backups", `${backup.id}.tar.gz`);
			const metaPath = path.join(targetDir, ".backups", `${backup.id}.meta.json`);

			await assert.rejects(
				restoreBackupSnapshotV2Async({
					id: backup.id,
					mode,
					dryRun: true,
					dataDir: targetDir,
					async onAfterDryRunExtractForTest() {
						// Maintenance runs, deletes the selected backup + live chat, AND FINISHES (releases lock!) before dry-run resumes
						await withExclusiveProfileLock(targetDir, "completed-maintenance-delete", () => {
							fs.unlinkSync(archivePath);
							fs.unlinkSync(metaPath);
						});
						openChatStore(targetDir).deleteChat(chat.id);
						closeAppDb(targetDir);
					},
				}),
				(err: unknown) => {
					assert.ok(
						err instanceof BackupConflictError,
						`expected BackupConflictError when backup ${backup.id} was deleted (${mode}), got ${String(err)}`,
					);
					assert.match(err.message, /deleted|removed|no longer/i);
					return true;
				},
			);
		}
	});

	it("restoreBackupSnapshotV2Async aborts both merge and replace dry-run when the selected backup is replaced under the SAME ID during extraction (even after maintenance already finished)", async () => {
		const altSourceDir = makeTempDir("dr-s1-byid-alt-source-");
		openChatStore(altSourceDir).createChat("Different Replacement Backup Chat");
		const altBackup = createBackupSnapshotV2({ dataDir: altSourceDir, reason: "manual" });
		const altArchiveBytes = fs.readFileSync(path.join(altSourceDir, ".backups", `${altBackup.id}.tar.gz`));
		const altMetaObj = JSON.parse(
			fs.readFileSync(path.join(altSourceDir, ".backups", `${altBackup.id}.meta.json`), "utf8"),
		) as Record<string, unknown>;
		closeAppDb(altSourceDir);

		for (const mode of ["merge", "replace"] as const) {
			const targetDir = makeTempDir(`dr-s1-byid-replaced-${mode}-`);
			openChatStore(targetDir).createChat("Original Backup Chat");
			const backup = createBackupSnapshotV2({ dataDir: targetDir, reason: "manual" });
			closeAppDb(targetDir);

			const archivePath = path.join(targetDir, ".backups", `${backup.id}.tar.gz`);
			const metaPath = path.join(targetDir, ".backups", `${backup.id}.meta.json`);

			await assert.rejects(
				restoreBackupSnapshotV2Async({
					id: backup.id,
					mode,
					dryRun: true,
					dataDir: targetDir,
					async onAfterDryRunExtractForTest() {
						// Maintenance replaces the archive & meta under the EXACT SAME backup ID and finishes (lock released!)
						await withExclusiveProfileLock(targetDir, "completed-maintenance-replace", () => {
							fs.writeFileSync(archivePath, altArchiveBytes);
							fs.writeFileSync(
								metaPath,
								JSON.stringify({ ...altMetaObj, id: backup.id }, null, "\t"),
								"utf8",
							);
						});
					},
				}),
				(err: unknown) => {
					assert.ok(
						err instanceof BackupConflictError,
						`expected BackupConflictError when backup ${backup.id} was replaced under same ID (${mode}), got ${String(err)}`,
					);
					assert.match(err.message, /replaced|changed|modified/i);
					return true;
				},
			);
		}
	});

	it("extractTarGzToDir rejects promptly with ENOENT (no hang, no unhandled error) when createReadStream fails to open", async () => {
		const missingArchive = path.join(ISOLATED_ROOT, "missing-before-open.tar.gz");
		const stageDir = makeTempDir("dr-s1-extract-enoent-");
		const uncaught: unknown[] = [];
		const onUncaught = (err: unknown) => {
			uncaught.push(err);
		};
		process.on("uncaughtException", onUncaught);

		try {
			const outcome = await Promise.race([
				extractTarGzToDir(missingArchive, stageDir).then(
					() => ({ kind: "resolved" as const }),
					(err: unknown) => ({ kind: "rejected" as const, err }),
				),
				new Promise<{ kind: "timeout" }>((resolve) => setTimeout(() => resolve({ kind: "timeout" }), 2_000)),
			]);

			assert.deepEqual(uncaught, [], `expected zero unhandled stream errors, got: ${String(uncaught[0])}`);
			assert.equal(outcome.kind, "rejected", `expected prompt rejection on missing archive, got ${outcome.kind}`);
			assert.equal((outcome.err as NodeJS.ErrnoException).code, "ENOENT");
		} finally {
			process.off("uncaughtException", onUncaught);
		}
	});

	it("restoreBackupSnapshotV2Async aborts both merge and replace dry-run with BackupConflictError (no unhandled ENOENT, no hang, no staging leftovers) when maintenance deletes the archive after selection and before createReadStream opens it", async () => {
		const listDryRunStageDirs = () =>
			fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("lh-restore-dryrun-"));

		for (const mode of ["merge", "replace"] as const) {
			const targetDir = makeTempDir(`dr-s1-byid-open-enoent-${mode}-`);
			openChatStore(targetDir).createChat("Chat Before Open-Race Delete");
			const backup = createBackupSnapshotV2({ dataDir: targetDir, reason: "manual" });
			closeAppDb(targetDir);

			const archivePath = path.join(targetDir, ".backups", `${backup.id}.tar.gz`);
			const metaPath = path.join(targetDir, ".backups", `${backup.id}.meta.json`);
			const resolvedArchivePath = path.resolve(archivePath).toLowerCase();
			const stagesBefore = new Set(listDryRunStageDirs());

			const uncaught: unknown[] = [];
			const onUncaught = (err: unknown) => {
				uncaught.push(err);
			};
			process.on("uncaughtException", onUncaught);

			let deletedBeforeOpen = false;
			const origCreateReadStream = fs.createReadStream;
			fs.createReadStream = ((p: fs.PathLike, opts?: Parameters<typeof fs.createReadStream>[1]) => {
				if (!deletedBeforeOpen && path.resolve(String(p)).toLowerCase() === resolvedArchivePath) {
					deletedBeforeOpen = true;
					// Maintenance removes the backup and releases its exclusive lock AFTER selection, BEFORE stream open.
					withExclusiveProfileLockSync(targetDir, "completed-maintenance-delete-before-open", () => {
						fs.unlinkSync(archivePath);
						fs.unlinkSync(metaPath);
					});
				}
				return origCreateReadStream(p, opts);
			}) as typeof fs.createReadStream;

			try {
				const outcome = await Promise.race([
					restoreBackupSnapshotV2Async({
						id: backup.id,
						mode,
						dryRun: true,
						dataDir: targetDir,
					}).then(
						(preview) => ({ kind: "resolved" as const, preview }),
						(err: unknown) => ({ kind: "rejected" as const, err }),
					),
					new Promise<{ kind: "timeout" }>((resolve) => setTimeout(() => resolve({ kind: "timeout" }), 2_000)),
				]);

				assert.equal(deletedBeforeOpen, true, "precondition: archive must be deleted right before stream open");
				assert.deepEqual(
					uncaught,
					[],
					`expected zero unhandled ENOENT errors (${mode}), got: ${String(uncaught[0])}`,
				);
				assert.equal(outcome.kind, "rejected", `expected prompt rejection for ${mode}, got ${outcome.kind}`);
				assert.ok(
					outcome.err instanceof BackupConflictError,
					`expected BackupConflictError for ${mode}, got ${String(outcome.err)}`,
				);
				assert.match(outcome.err.message, /deleted|removed/i);
			} finally {
				fs.createReadStream = origCreateReadStream;
				process.off("uncaughtException", onUncaught);
			}

			const newStages = listDryRunStageDirs().filter((name) => !stagesBefore.has(name));
			assert.deepEqual(newStages, [], `expected zero leftover dry-run staging dirs (${mode}), found: ${newStages.join(", ")}`);
			const targetLeftovers = fs
				.readdirSync(targetDir)
				.filter((name) => name.startsWith(".restore-stage-") || name.startsWith(".restore-rollback-"));
			assert.deepEqual(targetLeftovers, [], `expected zero staging/rollback dirs in targetDir (${mode})`);
		}
	});

	it("restoreBackupSnapshotV2Async does NOT misreport non-ENOENT stream read errors (e.g. EACCES) as a deleted backup in merge or replace dry-run", async () => {
		const listDryRunStageDirs = () =>
			fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("lh-restore-dryrun-"));

		for (const mode of ["merge", "replace"] as const) {
			const targetDir = makeTempDir(`dr-s1-byid-open-eacces-${mode}-`);
			openChatStore(targetDir).createChat("Chat For Non-ENOENT Read Error");
			const backup = createBackupSnapshotV2({ dataDir: targetDir, reason: "manual" });
			closeAppDb(targetDir);

			const archivePath = path.join(targetDir, ".backups", `${backup.id}.tar.gz`);
			const resolvedArchivePath = path.resolve(archivePath).toLowerCase();
			const stagesBefore = new Set(listDryRunStageDirs());

			const uncaught: unknown[] = [];
			const onUncaught = (err: unknown) => {
				uncaught.push(err);
			};
			process.on("uncaughtException", onUncaught);

			const origCreateReadStream = fs.createReadStream;
			let injected = false;
			fs.createReadStream = ((p: fs.PathLike, opts?: Parameters<typeof fs.createReadStream>[1]) => {
				if (!injected && path.resolve(String(p)).toLowerCase() === resolvedArchivePath) {
					injected = true;
					const failingStream = new Readable({ read() {} });
					const eaccesErr = Object.assign(
						new Error(`EACCES: permission denied, open '${archivePath}'`),
						{ code: "EACCES", syscall: "open", path: archivePath },
					);
					process.nextTick(() => failingStream.destroy(eaccesErr));
					return failingStream as unknown as fs.ReadStream;
				}
				return origCreateReadStream(p, opts);
			}) as typeof fs.createReadStream;

			try {
				const outcome = await Promise.race([
					restoreBackupSnapshotV2Async({
						id: backup.id,
						mode,
						dryRun: true,
						dataDir: targetDir,
					}).then(
						(preview) => ({ kind: "resolved" as const, preview }),
						(err: unknown) => ({ kind: "rejected" as const, err }),
					),
					new Promise<{ kind: "timeout" }>((resolve) => setTimeout(() => resolve({ kind: "timeout" }), 2_000)),
				]);

				assert.equal(injected, true, "precondition: EACCES stream error must be injected");
				assert.deepEqual(
					uncaught,
					[],
					`expected zero unhandled EACCES stream errors (${mode}), got: ${String(uncaught[0])}`,
				);
				assert.equal(outcome.kind, "rejected", `expected prompt rejection for ${mode}, got ${outcome.kind}`);
				assert.equal(
					outcome.err instanceof BackupConflictError,
					false,
					`non-ENOENT read error (${mode}) must NOT be misclassified as BackupConflictError`,
				);
				assert.equal((outcome.err as NodeJS.ErrnoException).code, "EACCES");
				assert.doesNotMatch(String((outcome.err as Error).message), /deleted|removed/i);
			} finally {
				fs.createReadStream = origCreateReadStream;
				process.off("uncaughtException", onUncaught);
			}

			const newStages = listDryRunStageDirs().filter((name) => !stagesBefore.has(name));
			assert.deepEqual(newStages, [], `expected zero leftover dry-run staging dirs (${mode}), found: ${newStages.join(", ")}`);
		}
	});
});

function sha256IfExists(filePath: string): string | null {
	if (!fs.existsSync(filePath)) return null;
	return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

describe("Dry-Run Hardening — Slice 2: Offene WAL-DB (kein -shm-Write), WAL-Checkpoint-Schutz & Hot-Journal", () => {
	it("both merge and replace dry-run (including by backup ID) leave open WAL DB, -wal, -shm, and -journal byte-for-byte unchanged while reading WAL commits", async () => {
		const targetDir = makeTempDir("dr-s2-openwal-target-");
		const targetChats = openChatStore(targetDir);
		const sharedChat = targetChats.createChat("Initial Title");
		// Take a v2 backup BEFORE our uncheckpointed WAL update (so backup has older version of sharedChat)
		const backup = createBackupSnapshotV2({ dataDir: targetDir, reason: "manual" });
		const archivePath = path.join(targetDir, ".backups", `${backup.id}.tar.gz`);

		// Disable auto-checkpoint and commit a newer rename into WAL on the OPEN cached handle!
		const db = getAppDb(targetDir);
		db.exec("PRAGMA wal_autocheckpoint = 0;");
		targetChats.renameChat(sharedChat.id, "Uncheckpointed WAL Title");

		const dbPath = resolveAppDbPath(targetDir);
		const walPath = `${dbPath}-wal`;
		const shmPath = `${dbPath}-shm`;
		const journalPath = `${dbPath}-journal`;

		assert.ok(fs.existsSync(walPath) && fs.statSync(walPath).size > 0, "precondition: non-empty -wal");
		assert.ok(fs.existsSync(shmPath) && fs.statSync(shmPath).size > 0, "precondition: existing -shm");

		const mainHashBefore = sha256IfExists(dbPath);
		const walHashBefore = sha256IfExists(walPath);
		const shmHashBefore = sha256IfExists(shmPath);
		const journalHashBefore = sha256IfExists(journalPath);

		try {
			for (const mode of ["merge", "replace"] as const) {
				const preview = await restoreFromArchiveSourceV2Async({
					source: archivePath,
					mode,
					dryRun: true,
					targetDir,
					safetyReason: "pre-restore",
				});
				assert.equal(preview.dryRun, true);
				if (mode === "merge") {
					// Backup has older version of sharedChat while live WAL has newer title -> must skip (1), not create!
					assert.equal(preview.chatsCreated, 0);
					assert.equal(preview.chatsUpdated, 0);
					assert.equal(preview.chatsSkipped, 1);
				}
				assert.equal(sha256IfExists(dbPath), mainHashBefore, `${mode} dry-run mutated live learnharness.db`);
				assert.equal(sha256IfExists(walPath), walHashBefore, `${mode} dry-run mutated live -wal`);
				assert.equal(sha256IfExists(shmPath), shmHashBefore, `${mode} dry-run mutated live -shm`);
				assert.equal(sha256IfExists(journalPath), journalHashBefore, `${mode} dry-run changed -journal`);
			}

			// Also verify restoreBackupSnapshotV2Async (by backup ID) in merge dry-run
			const byIdPreview = await restoreBackupSnapshotV2Async({
				id: backup.id,
				mode: "merge",
				dryRun: true,
				dataDir: targetDir,
			});
			assert.equal(byIdPreview.dryRun, true);
			assert.equal(byIdPreview.chatsSkipped, 1);
			assert.equal(sha256IfExists(dbPath), mainHashBefore, "by-ID dry-run mutated live learnharness.db");
			assert.equal(sha256IfExists(walPath), walHashBefore, "by-ID dry-run mutated live -wal");
			assert.equal(sha256IfExists(shmPath), shmHashBefore, "by-ID dry-run mutated live -shm");
		} finally {
			closeAppDb(targetDir);
		}
	});

	it("aborts merge dry-run clearly with BackupConflictError when a WAL checkpoint runs between main-DB copy and WAL copy", async () => {
		const targetDir = makeTempDir("dr-s2-ckpt-target-");
		const targetChats = openChatStore(targetDir);
		const sharedChat = targetChats.createChat("Older Title");
		const backup = createBackupSnapshotV2({ dataDir: targetDir, reason: "manual" });
		const archivePath = path.join(targetDir, ".backups", `${backup.id}.tar.gz`);

		// Put a newer update strictly in WAL on the open handle
		const db = getAppDb(targetDir);
		db.exec("PRAGMA wal_autocheckpoint = 0;");
		targetChats.renameChat(sharedChat.id, "Newer WAL-Only Title");

		let checkpointFired = false;
		try {
			await assert.rejects(
				restoreFromArchiveSourceV2Async({
					source: archivePath,
					mode: "merge",
					dryRun: true,
					targetDir,
					safetyReason: "pre-restore",
					onDuringDryRunDbCopyForTest() {
						checkpointFired = true;
						// Simulate a concurrent WAL checkpoint(TRUNCATE) between copying main DB and copying -wal!
						db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
					},
				}),
				(err: unknown) => {
					assert.ok(
						err instanceof BackupConflictError,
						`expected BackupConflictError on mid-copy WAL checkpoint, got ${String(err)}`,
					);
					return true;
				},
			);
			assert.equal(checkpointFired, true, "test seam must have fired between main-DB copy and WAL copy");
		} finally {
			closeAppDb(targetDir);
		}
	});

	it("rejects merge dry-run cleanly when a closed DELETE-mode DB has a non-empty rollback -journal file", async () => {
		const sourceDir = makeTempDir("dr-s2-journal-source-");
		openChatStore(sourceDir).createChat("Source Journal Chat");
		const backup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const archivePath = path.join(sourceDir, ".backups", `${backup.id}.tar.gz`);
		closeAppDb(sourceDir);

		const targetDir = makeTempDir("dr-s2-journal-target-");
		openChatStore(targetDir).createChat("Target Journal Chat");
		closeAppDb(targetDir);
		const dbPath = resolveAppDbPath(targetDir);
		// Put DB in DELETE mode and create a non-empty hot rollback journal
		const tmp = new DatabaseSync(dbPath);
		tmp.exec("PRAGMA journal_mode = DELETE;");
		tmp.close();
		fs.writeFileSync(`${dbPath}-journal`, Buffer.alloc(512, 0xaa));

		await assert.rejects(
			restoreFromArchiveSourceV2Async({
				source: archivePath,
				mode: "merge",
				dryRun: true,
				targetDir,
				safetyReason: "pre-restore",
			}),
			(err: unknown) => {
				assert.ok(err instanceof BackupConflictError, `expected BackupConflictError on hot journal, got ${String(err)}`);
				assert.match(err.message, /journal/i);
				return true;
			},
		);
	});
});

describe("Dry-Run Hardening — Slice 3: Keine Live-Hardlinks (nlink=1) & konsistenter Dateilese-Abgleich", () => {
	it("never creates hardlinks to live Study Library or Attachment files during merge or replace dry-run (nlink stays 1)", async () => {
		const targetDir = makeTempDir("dr-s3-nlink-target-");
		const sourceDir = makeTempDir("dr-s3-nlink-source-");

		// Seed target with live Study Library file + live Attachment
		openChatStore(targetDir).createChat("Target Nlink Chat");
		closeAppDb(targetDir);
		const liveLibFile = path.join(targetDir, "library", "files", "existing.md");
		fs.mkdirSync(path.dirname(liveLibFile), { recursive: true });
		fs.writeFileSync(liveLibFile, "Live existing library content\n", "utf8");
		reconcileLibraryCatalog(targetDir, true);

		const liveAtt = storeAttachment({
			bytes: Buffer.from("live-attachment-bytes"),
			filename: "live.txt",
			mimeType: "text/plain",
			dataDir: targetDir,
		});
		const liveAttFile = path.join(targetDir, "attachments", liveAtt.meta.id, liveAtt.meta.filename);

		// Seed source with incoming Study Library file + incoming Attachment
		openChatStore(sourceDir).createChat("Source Nlink Chat");
		closeAppDb(sourceDir);
		const srcLibFile = path.join(sourceDir, "library", "files", "incoming.md");
		fs.mkdirSync(path.dirname(srcLibFile), { recursive: true });
		fs.writeFileSync(srcLibFile, "Incoming library content\n", "utf8");
		reconcileLibraryCatalog(sourceDir, true);

		storeAttachment({
			bytes: Buffer.from("incoming-attachment-bytes"),
			filename: "incoming.txt",
			mimeType: "text/plain",
			dataDir: sourceDir,
		});

		const backup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual", includeLibrary: true });
		const archivePath = path.join(sourceDir, ".backups", `${backup.id}.tar.gz`);
		closeAppDb(sourceDir);

		const resolvedTargetPrefix = `${path.resolve(targetDir).toLowerCase()}${path.sep}`;
		const liveHardlinkCalls: string[] = [];
		let maxObservedLibNlink = fs.lstatSync(liveLibFile).nlink;
		let maxObservedAttNlink = fs.lstatSync(liveAttFile).nlink;

		const origLinkSync = fs.linkSync;
		fs.linkSync = ((existingPath: fs.PathLike, newPath: fs.PathLike) => {
			const srcResolved = path.resolve(String(existingPath)).toLowerCase();
			if (srcResolved.startsWith(resolvedTargetPrefix)) {
				liveHardlinkCalls.push(`${String(existingPath)} -> ${String(newPath)}`);
			}
			const res = origLinkSync(existingPath, newPath);
			maxObservedLibNlink = Math.max(maxObservedLibNlink, fs.lstatSync(liveLibFile).nlink);
			maxObservedAttNlink = Math.max(maxObservedAttNlink, fs.lstatSync(liveAttFile).nlink);
			return res;
		}) as typeof fs.linkSync;

		try {
			for (const mode of ["merge", "replace"] as const) {
				const preview = await restoreFromArchiveSourceV2Async({
					source: archivePath,
					mode,
					dryRun: true,
					targetDir,
					safetyReason: "pre-restore",
				});
				assert.equal(preview.dryRun, true);
				if (mode === "merge") {
					// Incoming attachment (binary + meta = 2 files or 1 attachment counted per existing contract)
					assert.ok(preview.attachmentsIngested > 0, "merge dry-run must still count incoming attachments");
				}
			}
		} finally {
			fs.linkSync = origLinkSync;
		}

		assert.deepEqual(
			liveHardlinkCalls,
			[],
			`dry-run must NEVER hardlink any live profile file (observed: ${liveHardlinkCalls.join(", ")})`,
		);
		assert.equal(maxObservedLibNlink, 1, "live Study Library file nlink must remain 1 throughout dry-run");
		assert.equal(maxObservedAttNlink, 1, "live Attachment file nlink must remain 1 throughout dry-run");
	});

	it("reports exact attachmentsIngested counts for existing vs missing attachments without live hardlinks", async () => {
		const targetDir = makeTempDir("dr-s3-att-exact-target-");
		const sourceDir = makeTempDir("dr-s3-att-exact-source-");
		const alreadyPresentOnlySourceDir = makeTempDir("dr-s3-att-zero-source-");

		const sharedBytes = Buffer.from("shared-existing-attachment-bytes");
		const targetOnlyBytes = Buffer.from("target-only-attachment-bytes");
		const missingBytes1 = Buffer.from("missing-incoming-attachment-one");
		const missingBytes2 = Buffer.from("missing-incoming-attachment-two");

		openChatStore(targetDir).createChat("Target Att Chat");
		closeAppDb(targetDir);
		const sharedAtt = storeAttachment({ bytes: sharedBytes, filename: "shared.txt", mimeType: "text/plain", dataDir: targetDir });
		storeAttachment({ bytes: targetOnlyBytes, filename: "target-only.txt", mimeType: "text/plain", dataDir: targetDir });
		const liveSharedAttPath = path.join(targetDir, "attachments", sharedAtt.meta.id, sharedAtt.meta.filename);

		// Source 1: 1 already-existing attachment (shared) + 2 missing attachments -> expect EXACTLY 2
		openChatStore(sourceDir).createChat("Source Att Mixed Chat");
		closeAppDb(sourceDir);
		storeAttachment({ bytes: sharedBytes, filename: "shared.txt", mimeType: "text/plain", dataDir: sourceDir });
		storeAttachment({ bytes: missingBytes1, filename: "missing1.txt", mimeType: "text/plain", dataDir: sourceDir });
		storeAttachment({ bytes: missingBytes2, filename: "missing2.txt", mimeType: "text/plain", dataDir: sourceDir });
		const mixedBackup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const mixedArchive = path.join(sourceDir, ".backups", `${mixedBackup.id}.tar.gz`);
		closeAppDb(sourceDir);

		// Source 2: ONLY the already-existing attachment -> expect EXACTLY 0
		openChatStore(alreadyPresentOnlySourceDir).createChat("Source Att Existing Only Chat");
		closeAppDb(alreadyPresentOnlySourceDir);
		storeAttachment({ bytes: sharedBytes, filename: "shared.txt", mimeType: "text/plain", dataDir: alreadyPresentOnlySourceDir });
		const existingOnlyBackup = createBackupSnapshotV2({ dataDir: alreadyPresentOnlySourceDir, reason: "manual" });
		const existingOnlyArchive = path.join(alreadyPresentOnlySourceDir, ".backups", `${existingOnlyBackup.id}.tar.gz`);
		closeAppDb(alreadyPresentOnlySourceDir);

		const resolvedTargetPrefix = `${path.resolve(targetDir).toLowerCase()}${path.sep}`;
		const liveHardlinks: string[] = [];
		const origLinkSync = fs.linkSync;
		fs.linkSync = ((existingPath: fs.PathLike, newPath: fs.PathLike) => {
			if (path.resolve(String(existingPath)).toLowerCase().startsWith(resolvedTargetPrefix)) {
				liveHardlinks.push(`${String(existingPath)} -> ${String(newPath)}`);
			}
			return origLinkSync(existingPath, newPath);
		}) as typeof fs.linkSync;

		try {
			const mixedPreview = await restoreFromArchiveSourceV2Async({
				source: mixedArchive,
				mode: "merge",
				dryRun: true,
				targetDir,
				safetyReason: "pre-restore",
			});
			assert.equal(mixedPreview.attachmentsIngested, 2, "must count ONLY the 2 missing attachments, not the already-existing one");

			const zeroPreview = await restoreFromArchiveSourceV2Async({
				source: existingOnlyArchive,
				mode: "merge",
				dryRun: true,
				targetDir,
				safetyReason: "pre-restore",
			});
			assert.equal(zeroPreview.attachmentsIngested, 0, "must report 0 when all incoming attachments already exist in target");
		} finally {
			fs.linkSync = origLinkSync;
		}

		assert.deepEqual(liveHardlinks, [], "must not create any live hardlinks");
		assert.equal(fs.lstatSync(liveSharedAttPath).nlink, 1);
	});

	it("applies a same-ID Study Library file-to-folder move (topic.md -> moved.md plus final folder topic.md/child.md) on dry-run and two live merges without live mutations or hardlinks", async () => {
		const targetDir = makeTempDir("dr-s3-collision-target-");
		const sourceDir = makeTempDir("dr-s3-collision-source-");
		const TARGET_UPDATED_AT = "2026-02-01T00:00:00.000Z";
		const SOURCE_UPDATED_AT = "2026-07-01T00:00:00.000Z";
		const FILE_MTIME = new Date("2026-01-15T00:00:00.000Z");

		// 1. Target has a regular file `topic.md` that is genuinely older than the incoming move.
		openChatStore(targetDir).createChat("Target Collision Chat");
		closeAppDb(targetDir);
		const liveTopicPath = path.join(targetDir, "library", "files", "topic.md");
		const liveLibraryCatalogPath = path.join(targetDir, "library", "catalog.json");
		fs.mkdirSync(path.dirname(liveTopicPath), { recursive: true });
		fs.writeFileSync(liveTopicPath, "Original live topic file\n", "utf8");
		fs.utimesSync(liveTopicPath, FILE_MTIME, FILE_MTIME);
		const targetCatalog = reconcileLibraryCatalog(targetDir, true);
		const topicEntry = targetCatalog.entries.find((e) => e.relPath === "topic.md");
		assert.ok(topicEntry, "precondition: target catalog has topic.md");
		// Pin the target timestamp explicitly: reconcile would otherwise refresh it to "now" at plan time.
		fs.writeFileSync(
			liveLibraryCatalogPath,
			`${JSON.stringify(
				{
					...targetCatalog,
					updatedAt: TARGET_UPDATED_AT,
					entries: targetCatalog.entries.map((entry) =>
						entry.id === topicEntry.id
							? { ...entry, createdAt: TARGET_UPDATED_AT, updatedAt: TARGET_UPDATED_AT }
							: entry,
					),
				},
				null,
				"\t",
			)}\n`,
			"utf8",
		);
		const liveTopicBefore = fs.readFileSync(liveTopicPath);
		const liveCatalogBefore = fs.readFileSync(liveLibraryCatalogPath);

		// 2. Source has the SAME stable ID moved to `moved.md`, plus a folder `topic.md` containing `topic.md/child.md`.
		openChatStore(sourceDir).createChat("Source Collision Chat");
		closeAppDb(sourceDir);
		const srcLibFiles = path.join(sourceDir, "library", "files");
		fs.mkdirSync(path.join(srcLibFiles, "topic.md"), { recursive: true });
		fs.writeFileSync(path.join(srcLibFiles, "moved.md"), "Original live topic file\n", "utf8");
		fs.utimesSync(path.join(srcLibFiles, "moved.md"), FILE_MTIME, FILE_MTIME);
		fs.writeFileSync(path.join(srcLibFiles, "topic.md", "child.md"), "Child under folder named topic.md\n", "utf8");

		// Preserve the exact same stable ID for moved.md as target's topic.md, with a strictly newer timestamp.
		const movedCatalog = {
			version: 1,
			updatedAt: SOURCE_UPDATED_AT,
			entries: [
				{
					...topicEntry,
					name: "moved.md",
					relPath: "moved.md",
					createdAt: SOURCE_UPDATED_AT,
					updatedAt: SOURCE_UPDATED_AT,
				},
			],
		};
		fs.writeFileSync(path.join(sourceDir, "library", "catalog.json"), JSON.stringify(movedCatalog, null, "\t"), "utf8");
		reconcileLibraryCatalog(sourceDir, true);
		const sourceMovedEntry = readLibraryCatalogRaw(sourceDir).entries.find((e) => e.id === topicEntry.id);
		assert.ok(sourceMovedEntry, "precondition: source keeps the same stable ID");
		assert.equal(sourceMovedEntry.relPath, "moved.md");
		assert.ok(
			Date.parse(sourceMovedEntry.updatedAt) > Date.parse(TARGET_UPDATED_AT),
			"precondition: the incoming move must actually be newer than the live target entry",
		);

		const backup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual", includeLibrary: true });
		const archivePath = path.join(sourceDir, ".backups", `${backup.id}.tar.gz`);
		closeAppDb(sourceDir);

		const resolvedTargetPrefix = `${path.resolve(targetDir).toLowerCase()}${path.sep}`;
		const liveHardlinks: string[] = [];
		const origLinkSync = fs.linkSync;
		fs.linkSync = ((existingPath: fs.PathLike, newPath: fs.PathLike) => {
			if (path.resolve(String(existingPath)).toLowerCase().startsWith(resolvedTargetPrefix)) {
				liveHardlinks.push(`${String(existingPath)} -> ${String(newPath)}`);
			}
			return origLinkSync(existingPath, newPath);
		}) as typeof fs.linkSync;

		try {
			// The final plan moves the stable ID to moved.md and frees the old topic.md file path for the
			// incoming topic.md folder, so dry-run MUST succeed without reserving the stale live path.
			const preview = await restoreFromArchiveSourceV2Async({
				source: archivePath,
				mode: "merge",
				dryRun: true,
				targetDir,
				safetyReason: "pre-restore",
			});
			assert.equal(preview.dryRun, true);
		} finally {
			fs.linkSync = origLinkSync;
		}

		assert.deepEqual(liveHardlinks, [], "merge dry-run must not create any live hardlinks");
		assert.deepEqual(fs.readFileSync(liveTopicPath), liveTopicBefore, "dry-run must keep live topic.md byte-for-byte unchanged");
		assert.deepEqual(fs.readFileSync(liveLibraryCatalogPath), liveCatalogBefore, "dry-run must keep the live catalog unchanged");
		assert.equal(fs.lstatSync(liveTopicPath).nlink, 1);

		// Two live merges must both keep the stable ID, final paths, hashes/bytes and stay idempotent.
		const movedBytes = Buffer.from("Original live topic file\n", "utf8");
		const childBytes = Buffer.from("Child under folder named topic.md\n", "utf8");
		for (const round of [1, 2]) {
			await restoreFromArchiveSourceV2Async({
				source: archivePath,
				mode: "merge",
				dryRun: false,
				targetDir,
				safetyReason: "pre-restore",
			});
			const catalog = readLibraryCatalogRaw(targetDir);
			const moved: LibraryEntry | undefined = catalog.entries.find((e) => e.id === topicEntry.id);
			const topicFolder = catalog.entries.find((e) => e.kind === "folder" && e.relPath === "topic.md");
			const child = catalog.entries.find((e) => e.kind === "file" && e.relPath === "topic.md/child.md");
			assert.ok(moved, `merge ${round}: stable ID must survive`);
			assert.equal(moved.relPath, "moved.md", `merge ${round}: final moved path`);
			assert.equal(moved.sha256, createHash("sha256").update(movedBytes).digest("hex"));
			assert.equal(moved.sizeBytes, movedBytes.length);
			assert.ok(topicFolder, `merge ${round}: final folder topic.md`);
			assert.ok(child, `merge ${round}: final child path`);
			assert.equal(child.sha256, createHash("sha256").update(childBytes).digest("hex"));
			assert.deepEqual(fs.readFileSync(path.join(targetDir, "library", "files", "moved.md")), movedBytes);
			assert.deepEqual(fs.readFileSync(path.join(targetDir, "library", "files", "topic.md", "child.md")), childBytes);
			assert.equal(catalog.entries.length, 3, `merge ${round}: no duplicate entries`);
			assert.equal(
				catalog.entries.some((entry) => entry.relPath.includes("(restored")),
				false,
				`merge ${round}: no spurious renames`,
			);
		}
	});

	it("aborts merge dry-run clearly with BackupConflictError when live profile files change concurrently during snapshot", async () => {
		const targetDir = makeTempDir("dr-s3-filedrift-target-");
		const sourceDir = makeTempDir("dr-s3-filedrift-source-");

		openChatStore(targetDir).createChat("Target Drift Chat");
		closeAppDb(targetDir);
		fs.mkdirSync(path.join(targetDir, "graph"), { recursive: true });
		const liveNodesPath = path.join(targetDir, "graph", "nodes.jsonl");
		fs.writeFileSync(liveNodesPath, `${JSON.stringify({ id: "n_old", statement: "Old" })}\n`, "utf8");

		openChatStore(sourceDir).createChat("Source Drift Chat");
		closeAppDb(sourceDir);
		fs.mkdirSync(path.join(sourceDir, "graph"), { recursive: true });
		fs.writeFileSync(
			path.join(sourceDir, "graph", "nodes.jsonl"),
			`${JSON.stringify({ id: "n_inc", statement: "Incoming" })}\n`,
			"utf8",
		);
		const backup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const archivePath = path.join(sourceDir, ".backups", `${backup.id}.tar.gz`);
		closeAppDb(sourceDir);

		await assert.rejects(
			restoreFromArchiveSourceV2Async({
				source: archivePath,
				mode: "merge",
				dryRun: true,
				targetDir,
				safetyReason: "pre-restore",
				onDuringDryRunDbCopyForTest() {
					// Mutate live graph/nodes.jsonl mid-snapshot (different domain from DB!)
					fs.appendFileSync(liveNodesPath, `${JSON.stringify({ id: "n_concurrent", statement: "Concurrent" })}\n`, "utf8");
				},
			}),
			(err: unknown) => {
				assert.ok(err instanceof BackupConflictError, `expected BackupConflictError on file drift, got ${String(err)}`);
				assert.match(err.message, /changed concurrently/i);
				return true;
			},
		);
	});
});
