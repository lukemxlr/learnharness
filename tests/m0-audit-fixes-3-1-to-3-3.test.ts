import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";

const ISOLATED_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-audit-3-1-3-3-"));
process.env.LH_DATA_DIR = path.join(ISOLATED_ROOT, "default-data");
process.env.LH_AUTH_FILE = path.join(ISOLATED_ROOT, "auth.json");

const { closeAllAppDbs, closeAppDb, getAppDb, resolveAppDbPath, withAppTransaction } = await import("../src/store/sqlite/db.ts");
const { ensureAppDbSchema } = await import("../src/store/sqlite/schema.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { migrateLegacyProfileToSqlite } = await import("../src/store/sqlite/migrate-legacy.ts");
const profileLockMod = await import("../src/store/sqlite/profile-lock.ts");
const {
	acquireProfileOwnerLock,
	assertProfileAccessAllowedReadOnly,
	assertProfileWritable,
	PROFILE_LOCK_FILENAME,
	ProfileExclusiveLockError,
	ProfileLockError,
	releaseAllProfileLocks,
} = profileLockMod;

function runDocumentedOfflineLockRemoval(lockPath: string): void {
	if (process.platform === "win32") {
		const escaped = lockPath.replace(/'/g, "''");
		const res = spawnSync(
			"powershell.exe",
			["-NoProfile", "-NonInteractive", "-Command", `Remove-Item -LiteralPath '${escaped}'`],
			{ encoding: "utf8", timeout: 15_000 },
		);
		assert.equal(res.status, 0, `documented PowerShell Remove-Item failed: ${res.stderr}`);
		return;
	}
	const res = spawnSync("rm", ["--", lockPath], { encoding: "utf8", timeout: 15_000 });
	assert.equal(res.status, 0, `documented rm failed: ${res.stderr}`);
}

function assertProcessNotAlive(pid: number): void {
	assert.throws(
		() => process.kill(pid, 0),
		(err: unknown) => (err as NodeJS.ErrnoException)?.code === "ESRCH",
		`expected PID ${pid} to be stopped (ESRCH) before offline lock removal`,
	);
}
const { writeFileAtomicSync } = await import("../src/store/atomic-write.ts");
const { createBackupSnapshotV2, restoreFromArchiveSourceV2Async } = await import("../src/server/backups-v2.ts");
const { reconcileLibraryCatalog } = await import("../src/server/library.ts");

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

function makeTempProfileDir(prefix: string): string {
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

function sha256File(filePath: string): string {
	return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function seedMinimalLegacyProfile(dir: string, title = "Legacy Chat"): void {
	fs.mkdirSync(path.join(dir, "chats"), { recursive: true });
	const now = "2026-05-01T10:00:00.000Z";
	const record = {
		version: 1,
		id: "chat_legacy_1",
		title,
		kind: "teach",
		createdAt: now,
		updatedAt: now,
		modifiedAt: now,
		messages: [],
	};
	fs.writeFileSync(path.join(dir, "chats", "chat_legacy_1.json"), JSON.stringify(record, null, "\t"), "utf8");
}

function createCompetingStandaloneDb(dbPath: string, chatTitle: string): Buffer {
	const db = new DatabaseSync(dbPath);
	try {
		db.exec("PRAGMA foreign_keys = ON;");
		db.exec("PRAGMA synchronous = FULL;");
		ensureAppDbSchema(db);
		const now = "2026-06-01T12:00:00.000Z";
		db.prepare(
			`INSERT INTO chats (
				id, version, title, kind, auto_title_pending,
				created_at, updated_at, modified_at,
				message_count, phase, pending_question, pending_problem
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run("chat_winner", 1, chatTitle, "teach", 0, now, now, now, 0, "probing", 0, 0);
		db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run("chat_winner", "[]");
		db.exec("PRAGMA journal_mode = DELETE;");
	} finally {
		db.close();
	}
	return fs.readFileSync(dbPath);
}

function seedSqliteProfileWithGraphAndFlashcards(
	dir: string,
	opts: {
		chatTitle: string;
		nodeId: string;
		nodeStatement: string;
		coverageChatId: string;
		coverageFoldedAt: string;
		cardId: string;
		cardFront: string;
		cardUpdatedAt: string;
	},
): void {
	const chats = openChatStore(dir);
	chats.createChat(opts.chatTitle);
	closeAppDb(dir);

	fs.mkdirSync(path.join(dir, "graph"), { recursive: true });
	fs.writeFileSync(path.join(dir, "graph", "format.json"), `${JSON.stringify({ version: 1 })}\n`, "utf8");
	fs.writeFileSync(
		path.join(dir, "graph", "nodes.jsonl"),
		`${JSON.stringify({
			id: opts.nodeId,
			statement: opts.nodeStatement,
			subject: "Math",
			aliases: [],
			provenance: [{ chatId: opts.coverageChatId, msgId: "m1" }],
		})}\n`,
		"utf8",
	);
	fs.writeFileSync(
		path.join(dir, "graph", "coverage.jsonl"),
		`${JSON.stringify({
			chatId: opts.coverageChatId,
			fp: "fp_1",
			foldedAt: opts.coverageFoldedAt,
		})}\n`,
		"utf8",
	);

	fs.mkdirSync(path.join(dir, "core-plugin-data", "flashcards"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, "core-plugin-data", "flashcards", "flashcards.json"),
		JSON.stringify(
			{
				version: 1,
				decks: [{ id: "deck_1", name: "Math", updatedAt: opts.cardUpdatedAt }],
				cards: [
					{
						id: opts.cardId,
						deckId: "deck_1",
						front: opts.cardFront,
						back: "Answer",
						updatedAt: opts.cardUpdatedAt,
					},
				],
			},
			null,
			"\t",
		),
		"utf8",
	);
}

function withInjectedLinkError<T>(
	code: string,
	predicate: (destPath: string) => boolean,
	fn: () => T,
): T {
	const origLinkSync = fs.linkSync;
	fs.linkSync = ((existingPath: fs.PathLike, newPath: fs.PathLike) => {
		const dest = String(newPath);
		if (predicate(dest)) {
			const err = new Error(`${code}: hard link not supported for '${dest}'`) as NodeJS.ErrnoException;
			err.code = code;
			throw err;
		}
		return origLinkSync(existingPath, newPath);
	}) as typeof fs.linkSync;
	try {
		return fn();
	} finally {
		fs.linkSync = origLinkSync;
	}
}

function withInjectedRenameEperm<T>(
	predicate: (destPath: string) => boolean,
	fn: () => Promise<T>,
): Promise<T> {
	const origRenameSync = fs.renameSync;
	fs.renameSync = ((oldPath: fs.PathLike, newPath: fs.PathLike) => {
		const dest = String(newPath);
		if (predicate(dest)) {
			const err = new Error(`EPERM: operation not permitted, rename '${String(oldPath)}' -> '${dest}'`) as NodeJS.ErrnoException;
			err.code = "EPERM";
			throw err;
		}
		return origRenameSync(oldPath, newPath);
	}) as typeof fs.renameSync;
	return fn().finally(() => {
		fs.renameSync = origRenameSync;
	});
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

describe("Audit 3.3 — Legacy-Migration: atomares No-Overwrite & konkurrierende Migrationen", () => {
	it("never overwrites a competing learnharness.db created right before activation", () => {
		const dir = makeTempProfileDir("mig-no-overwrite-");
		seedMinimalLegacyProfile(dir, "Migrated Loser Chat");
		const targetDbPath = resolveAppDbPath(dir);
		let winnerBytes: Buffer | null = null;
		let winnerHash = "";
		let capturedStagingPath = "";

		const result = migrateLegacyProfileToSqlite(dir, {
			beforeActivate({ stagingDbPath }) {
				capturedStagingPath = stagingDbPath;
				winnerBytes = createCompetingStandaloneDb(targetDbPath, "Competing Winner DB");
				winnerHash = createHash("sha256").update(winnerBytes).digest("hex");
			},
		});

		assert.equal(result.status, "skipped_target_exists");
		assert.equal(result.report, null);
		assert.equal(fs.existsSync(targetDbPath), true);
		assert.equal(sha256File(targetDbPath), winnerHash, "competing target DB must remain byte-for-byte intact");
		assert.equal(fs.existsSync(capturedStagingPath), false, "losing staging DB must be cleaned up");

		const chats = openChatStore(dir).listChats();
		assert.deepEqual(
			chats.map((c) => c.title),
			["Competing Winner DB"],
		);
		closeAppDb(dir);
	});

	it("uses unique staging paths and blocks a concurrent migration from a second process", () => {
		const dir = makeTempProfileDir("mig-parallel-");
		seedMinimalLegacyProfile(dir, "Concurrent Legacy Chat");
		const targetDbPath = resolveAppDbPath(dir);
		const repoRoot = path.resolve(import.meta.dirname, "..");

		let childExitStatus: number | null = null;
		let childStdout = "";
		let childStderr = "";
		let observedStagingPath = "";

		const result = migrateLegacyProfileToSqlite(dir, {
			beforeActivate({ stagingDbPath }) {
				observedStagingPath = stagingDbPath;
				assert.match(path.basename(stagingDbPath), /^learnharness\.db\.migrating-[0-9a-f-]+$/i);

				const script = `
					import { migrateLegacyProfileToSqlite } from "./src/store/sqlite/migrate-legacy.ts";
					try {
						const res = migrateLegacyProfileToSqlite(process.env.LH_TEST_DIR);
						console.log(JSON.stringify({ ok: true, status: res.status }));
					} catch (err) {
						console.log(JSON.stringify({ ok: false, name: err?.name, message: String(err?.message ?? err) }));
						process.exit(42);
					}
				`;
				const child = spawnSync(
					process.execPath,
					["--experimental-strip-types", "--input-type=module", "-e", script],
					{
						cwd: repoRoot,
						env: { ...process.env, LH_DATA_DIR: dir, LH_TEST_DIR: dir },
						encoding: "utf8",
						timeout: 15_000,
					},
				);
				childExitStatus = child.status;
				childStdout = child.stdout;
				childStderr = child.stderr;

				assert.equal(
					fs.existsSync(stagingDbPath),
					true,
					`concurrent migration deleted active staging file (stdout=${childStdout}, stderr=${childStderr})`,
				);
			},
		});

		assert.equal(result.status, "migrated");
		assert.equal(childExitStatus, 42, `expected second concurrent migration to be rejected, got stdout=${childStdout} stderr=${childStderr}`);
		assert.equal(fs.existsSync(targetDbPath), true);
		assert.equal(fs.existsSync(observedStagingPath), false);

		const chats = openChatStore(dir).listChats();
		assert.equal(chats.length, 1);
		assert.equal(chats[0]?.title, "Concurrent Legacy Chat");
		closeAppDb(dir);
	});

	it("blocks after an externally killed migration until explicit offline lock recovery, then migrates cleanly without duplicates", async () => {
		const dir = makeTempProfileDir("mig-crash-proc-");
		seedMinimalLegacyProfile(dir, "Crash Recovery Chat");
		const repoRoot = path.resolve(import.meta.dirname, "..");

		const crashScript = `
			import { migrateLegacyProfileToSqlite } from "./src/store/sqlite/migrate-legacy.ts";
			migrateLegacyProfileToSqlite(process.env.LH_TEST_DIR, {
				beforeActivate() {
					process.stdout.write("READY\\n");
					// Busy-wait synchronously so parent can externally terminate us with SIGKILL (no exit hooks!)
					const sab = new SharedArrayBuffer(4);
					Atomics.wait(new Int32Array(sab), 0, 0, 30_000);
				},
			});
		`;
		const child = spawn(
			process.execPath,
			["--experimental-strip-types", "--input-type=module", "-e", crashScript],
			{
				cwd: repoRoot,
				env: { ...process.env, LH_DATA_DIR: dir, LH_TEST_DIR: dir },
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		const killedPid = child.pid!;
		try {
			await new Promise<void>((resolve, reject) => {
				let stdout = "";
				let stderr = "";
				const timer = setTimeout(() => reject(new Error(`migration child timed out (stderr=${stderr})`)), 15_000);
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
					reject(new Error(`migration child exited early with ${String(code)} (stderr=${stderr})`));
				});
			});
		} finally {
			await killAndWait(child);
		}

		assert.equal(fs.existsSync(resolveAppDbPath(dir)), false);
		assert.equal(
			fs.existsSync(path.join(dir, PROFILE_LOCK_FILENAME)),
			true,
			"externally killed process must leave .profile.lock on disk",
		);
		const leftoversBeforeRecovery = fs.readdirSync(dir).filter((name) => name.startsWith("learnharness.db.migrating"));
		assert.equal(leftoversBeforeRecovery.length, 1);

		// Automatic stale-lock takeover is disabled: next migration MUST block with clear offline guidance (no force-unlock helper)
		const lockPath = path.join(dir, PROFILE_LOCK_FILENAME);
		assert.throws(
			() => migrateLegacyProfileToSqlite(dir),
			(err: unknown) => {
				assert.ok(err instanceof ProfileLockError);
				assert.equal(err.reason, "stale");
				assert.equal(err.ownerPid, killedPid);
				assert.match(err.message, /stale/i);
				assert.doesNotMatch(err.message, /clearStaleProfileLockOffline/);
				assert.match(err.message, /docs\/setup-and-operation\.md/i);
				return true;
			},
		);
		assert.equal(fs.existsSync(lockPath), true);

		// Verify process is offline, then remove ONLY .profile.lock per the documented offline procedure
		assertProcessNotAlive(killedPid);
		runDocumentedOfflineLockRemoval(lockPath);
		assert.equal(fs.existsSync(lockPath), false);

		const retry = migrateLegacyProfileToSqlite(dir);
		assert.equal(retry.status, "migrated");
		const leftovers = fs.readdirSync(dir).filter((name) => name.startsWith("learnharness.db.migrating"));
		assert.deepEqual(leftovers, []);

		const chats = openChatStore(dir).listChats();
		assert.equal(chats.length, 1);
		assert.equal(chats[0]?.title, "Crash Recovery Chat");
		closeAppDb(dir);
	});

	it("fails cleanly without creating learnharness.db when atomic linkSync publication is unsupported (no COPYFILE_EXCL fallback)", () => {
		const dir = makeTempProfileDir("mig-no-copyfile-excl-");
		seedMinimalLegacyProfile(dir, "Atomic Publish Required Chat");
		const targetDbPath = resolveAppDbPath(dir);
		const legacyChatPath = path.join(dir, "chats", "chat_legacy_1.json");
		const legacyHashBefore = sha256File(legacyChatPath);

		let interceptedCount = 0;
		for (const fsCode of ["ENOTSUP", "EXDEV", "ENOSYS", "EISDIR"]) {
			assert.throws(
				() =>
					withInjectedLinkError(
						fsCode,
						(dest) => {
							if (path.resolve(dest) === path.resolve(targetDbPath)) {
								interceptedCount++;
								return true;
							}
							return false;
						},
						() => migrateLegacyProfileToSqlite(dir),
					),
				(err: unknown) => {
					assert.ok(err instanceof Error);
					assert.match(err.message, /atomic|hard link/i);
					assert.match(err.message, new RegExp(fsCode));
					return true;
				},
				`expected clear abort when linkSync fails with ${fsCode}`,
			);
			assert.equal(
				fs.existsSync(targetDbPath),
				false,
				`learnharness.db must NOT be created when atomic publish fails with ${fsCode}`,
			);
			const leftovers = fs.readdirSync(dir).filter((name) => name.startsWith("learnharness.db.migrating"));
			assert.deepEqual(leftovers, [], `staging leftovers must be cleaned up after ${fsCode}`);
			assert.equal(sha256File(legacyChatPath), legacyHashBefore, "legacy JSON must stay byte-for-byte intact");
		}
		assert.equal(interceptedCount, 4, "linkSync fault injection must actually fire for all 4 codes");

		// A subsequent normal run without linkSync fault must still migrate cleanly
		const okResult = migrateLegacyProfileToSqlite(dir);
		assert.equal(okResult.status, "migrated");
		assert.equal(openChatStore(dir).listChats()[0]?.title, "Atomic Publish Required Chat");
		closeAppDb(dir);
	});
});

describe("Audit 3.2 — Staging-Isolation: Dry-Run & Abbruch auch beim Windows-Fallback bytegenau unverändert", () => {
	it("never mutates live graph/nodes.jsonl, graph/coverage.jsonl, or flashcards.json during dry-run or aborted merge under EPERM", async () => {
		const targetDir = makeTempProfileDir("stage-target-");
		const sourceDir = makeTempProfileDir("stage-source-");

		seedSqliteProfileWithGraphAndFlashcards(targetDir, {
			chatTitle: "Live Target Chat",
			nodeId: "node_live",
			nodeStatement: "Original live node statement",
			coverageChatId: "chat_cov_1",
			coverageFoldedAt: "2026-05-01T10:00:00.000Z",
			cardId: "card_live",
			cardFront: "Original live card",
			cardUpdatedAt: "2026-05-01T10:00:00.000Z",
		});

		seedSqliteProfileWithGraphAndFlashcards(sourceDir, {
			chatTitle: "Incoming Source Chat",
			nodeId: "node_incoming",
			nodeStatement: "Incoming merged node statement",
			coverageChatId: "chat_cov_1",
			coverageFoldedAt: "2026-06-01T10:00:00.000Z",
			cardId: "card_incoming",
			cardFront: "Incoming merged card",
			cardUpdatedAt: "2026-06-01T10:00:00.000Z",
		});

		const backup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const archivePath = path.join(sourceDir, ".backups", `${backup.id}.tar.gz`);
		closeAppDb(sourceDir);

		const liveNodesPath = path.join(targetDir, "graph", "nodes.jsonl");
		const liveCovPath = path.join(targetDir, "graph", "coverage.jsonl");
		const liveFlashPath = path.join(targetDir, "core-plugin-data", "flashcards", "flashcards.json");

		const beforeNodes = fs.readFileSync(liveNodesPath);
		const beforeCov = fs.readFileSync(liveCovPath);
		const beforeFlash = fs.readFileSync(liveFlashPath);

		for (const fileSuffix of ["nodes.jsonl", "coverage.jsonl", "flashcards.json"]) {
			// 1. Dry-run with Windows EPERM on staged rewrite must NEVER touch live files
			await assert.rejects(
				withInjectedRenameEperm(
					(dest) => (dest.includes(".restore-stage-") || dest.includes("lh-restore-dryrun-")) && dest.endsWith(fileSuffix),
					() =>
						restoreFromArchiveSourceV2Async({
							source: archivePath,
							mode: "merge",
							dryRun: true,
							targetDir,
							safetyReason: "pre-restore",
						}),
				),
				/EPERM/,
			);

			assert.deepEqual(
				fs.readFileSync(liveNodesPath),
				beforeNodes,
				`dry-run mutated live nodes.jsonl when EPERM hit ${fileSuffix}`,
			);
			assert.deepEqual(
				fs.readFileSync(liveCovPath),
				beforeCov,
				`dry-run mutated live coverage.jsonl when EPERM hit ${fileSuffix}`,
			);
			assert.deepEqual(
				fs.readFileSync(liveFlashPath),
				beforeFlash,
				`dry-run mutated live flashcards.json when EPERM hit ${fileSuffix}`,
			);

			// 2. Aborted live merge with Windows EPERM on staged rewrite must NEVER touch live files
			await assert.rejects(
				withInjectedRenameEperm(
					(dest) => dest.includes(".restore-stage-") && dest.endsWith(fileSuffix),
					() =>
						restoreFromArchiveSourceV2Async({
							source: archivePath,
							mode: "merge",
							dryRun: false,
							targetDir,
							safetyReason: "pre-restore",
						}),
				),
				/EPERM/,
			);

			assert.deepEqual(
				fs.readFileSync(liveNodesPath),
				beforeNodes,
				`aborted merge mutated live nodes.jsonl when EPERM hit ${fileSuffix}`,
			);
			assert.deepEqual(
				fs.readFileSync(liveCovPath),
				beforeCov,
				`aborted merge mutated live coverage.jsonl when EPERM hit ${fileSuffix}`,
			);
			assert.deepEqual(
				fs.readFileSync(liveFlashPath),
				beforeFlash,
				`aborted merge mutated live flashcards.json when EPERM hit ${fileSuffix}`,
			);
		}

		// 3. Normal dry-run without fault also leaves live files byte-for-byte unchanged
		const preview = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			mode: "merge",
			dryRun: true,
			targetDir,
			safetyReason: "pre-restore",
		});
		assert.equal(preview.dryRun, true);
		assert.equal(preview.graphNodesAdded, 1);
		assert.equal(preview.flashcardsRestored, 1);
		assert.deepEqual(fs.readFileSync(liveNodesPath), beforeNodes);
		assert.deepEqual(fs.readFileSync(liveCovPath), beforeCov);
		assert.deepEqual(fs.readFileSync(liveFlashPath), beforeFlash);
	});

	it("writeFileAtomicSync refuses Windows in-place fallback on hardlinked files (nlink > 1)", async () => {
		const dir = makeTempProfileDir("atomic-hardlink-");
		const liveFile = path.join(dir, "live.json");
		const hardlinkFile = path.join(dir, "staged.json");
		const originalContent = '{"original":true}\n';
		fs.writeFileSync(liveFile, originalContent, "utf8");
		fs.linkSync(liveFile, hardlinkFile);

		await assert.rejects(
			withInjectedRenameEperm(
				(dest) => dest === hardlinkFile,
				async () => {
					writeFileAtomicSync(hardlinkFile, '{"corrupted":true}\n', { allowInPlaceFallback: true });
				},
			),
			/EPERM/,
		);

		assert.equal(fs.readFileSync(liveFile, "utf8"), originalContent, "hardlinked live file must not be overwritten in-place");
	});

	it("Study Library dry-run and aborted merge never overwrite an uncataloged empty live file via hardlink", async () => {
		const targetDir = makeTempProfileDir("dryrun-lib-target-");
		const sourceDir = makeTempProfileDir("dryrun-lib-source-");

		// Target has an empty notes.md (0 bytes -> skipped by reconcileLibraryCatalog)
		openChatStore(targetDir).createChat("Target Lib Chat");
		closeAppDb(targetDir);
		const liveNotesPath = path.join(targetDir, "library", "files", "notes.md");
		fs.mkdirSync(path.dirname(liveNotesPath), { recursive: true });
		fs.writeFileSync(liveNotesPath, Buffer.alloc(0));
		reconcileLibraryCatalog(targetDir, true);
		const liveNotesBefore = fs.readFileSync(liveNotesPath);
		assert.equal(liveNotesBefore.length, 0);

		// Source has a non-empty notes.md in Study Library
		openChatStore(sourceDir).createChat("Source Lib Chat");
		closeAppDb(sourceDir);
		const srcNotesPath = path.join(sourceDir, "library", "files", "notes.md");
		fs.mkdirSync(path.dirname(srcNotesPath), { recursive: true });
		fs.writeFileSync(srcNotesPath, "Incoming Study Library Notes Content\n", "utf8");
		reconcileLibraryCatalog(sourceDir, true);
		const backup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual", includeLibrary: true });
		const archivePath = path.join(sourceDir, ".backups", `${backup.id}.tar.gz`);
		closeAppDb(sourceDir);

		// 1. Merge dry-run MUST leave live empty notes.md untouched (0 bytes)
		const preview = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			mode: "merge",
			dryRun: true,
			targetDir,
			safetyReason: "pre-restore",
		});
		assert.equal(preview.dryRun, true);
		assert.deepEqual(
			fs.readFileSync(liveNotesPath),
			liveNotesBefore,
			"merge dry-run must NOT overwrite live Study Library file via hardlink",
		);

		// 2. Aborted live merge after staging MUST ALSO leave live empty notes.md untouched
		await assert.rejects(
			restoreFromArchiveSourceV2Async({
				source: archivePath,
				mode: "merge",
				dryRun: false,
				targetDir,
				safetyReason: "pre-restore",
				onAfterMergeStagingForTest() {
					throw new Error("simulated abort after merge staging");
				},
			}),
			/simulated abort after merge staging/,
		);
		assert.deepEqual(
			fs.readFileSync(liveNotesPath),
			liveNotesBefore,
			"aborted live merge must NOT overwrite live Study Library file via hardlink",
		);
	});

	it("merge and replace dry-run leave a closed DELETE-mode DB and a closed WAL-mode DB + sidecars byte-for-byte unchanged", async () => {
		const sourceDir = makeTempProfileDir("dryrun-db-source-");
		openChatStore(sourceDir).createChat("Source Preview Chat");
		const backup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const archivePath = path.join(sourceDir, ".backups", `${backup.id}.tar.gz`);
		closeAppDb(sourceDir);

		// Case A: Closed DELETE-mode DB (header bytes [1, 1], zero sidecars)
		const deleteDir = makeTempProfileDir("dryrun-db-delete-");
		const deleteDbPath = resolveAppDbPath(deleteDir);
		createCompetingStandaloneDb(deleteDbPath, "Delete Mode Chat");
		const deleteBytesBefore = fs.readFileSync(deleteDbPath);
		assert.deepEqual([...deleteBytesBefore.subarray(18, 20)], [1, 1], "precondition: DELETE journal format [1,1]");
		const deleteEntriesBefore = fs.readdirSync(deleteDir).sort();

		for (const mode of ["merge", "replace"] as const) {
			const preview = await restoreFromArchiveSourceV2Async({
				source: archivePath,
				mode,
				dryRun: true,
				targetDir: deleteDir,
				safetyReason: "pre-restore",
			});
			assert.equal(preview.dryRun, true);
			assert.deepEqual(
				fs.readFileSync(deleteDbPath),
				deleteBytesBefore,
				`${mode} dry-run must not mutate closed DELETE-mode learnharness.db bytes (header must stay [1,1])`,
			);
			assert.equal(fs.existsSync(`${deleteDbPath}-wal`), false, `${mode} dry-run must not create -wal`);
			assert.equal(fs.existsSync(`${deleteDbPath}-shm`), false, `${mode} dry-run must not create -shm`);
			assert.deepEqual(
				fs.readdirSync(deleteDir).sort(),
				deleteEntriesBefore,
				`${mode} dry-run must not leave or create files inside targetDir`,
			);
		}

		// Case B: Closed WAL-mode DB with uncheckpointed WAL frames (header [2, 2] + non-empty -wal)
		const walDir = makeTempProfileDir("dryrun-db-wal-");
		const walDbPath = resolveAppDbPath(walDir);
		createCompetingStandaloneDb(walDbPath, "Base WAL Chat");
		const walDb = new DatabaseSync(walDbPath);
		try {
			walDb.exec("PRAGMA journal_mode = WAL;");
			walDb.exec("PRAGMA wal_autocheckpoint = 0;");
			const now = "2026-06-02T12:00:00.000Z";
			walDb
				.prepare(
					`INSERT INTO chats (
						id, version, title, kind, auto_title_pending,
						created_at, updated_at, modified_at,
						message_count, phase, pending_question, pending_problem
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.run("chat_wal_only", 1, "WAL Only Chat", "teach", 0, now, now, now, 0, "probing", 0, 0);
			walDb.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run("chat_wal_only", "[]");
			// Keep a second connection briefly? No: preserve WAL frames by copying wal before close OR using SQLITE_FCNTL?
			// Copy main + wal right while open, then recreate a standalone closed WAL pair in walDirCopy!
		} finally {
			// Snapshot wal bytes before close (on clean single-connection close SQLite checkpoints WAL)
			const walBytesSnapshot = fs.existsSync(`${walDbPath}-wal`) ? fs.readFileSync(`${walDbPath}-wal`) : Buffer.alloc(0);
			const mainBytesSnapshot = fs.readFileSync(walDbPath);
			walDb.close();
			if (walBytesSnapshot.length > 0) {
				fs.writeFileSync(walDbPath, mainBytesSnapshot);
				fs.writeFileSync(`${walDbPath}-wal`, walBytesSnapshot);
			}
		}

		const walMainBefore = fs.readFileSync(walDbPath);
		const walSidecarBefore = fs.readFileSync(`${walDbPath}-wal`);
		assert.deepEqual([...walMainBefore.subarray(18, 20)], [2, 2], "precondition: WAL journal format [2,2]");
		assert.ok(walSidecarBefore.length > 0, "precondition: non-empty -wal sidecar");

		const walPreview = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			mode: "merge",
			dryRun: true,
			targetDir: walDir,
			safetyReason: "pre-restore",
		});
		assert.equal(walPreview.dryRun, true);
		assert.deepEqual(fs.readFileSync(walDbPath), walMainBefore, "merge dry-run must not mutate WAL main DB bytes");
		assert.deepEqual(
			fs.readFileSync(`${walDbPath}-wal`),
			walSidecarBefore,
			"merge dry-run must not mutate or checkpoint -wal sidecar",
		);
	});

	it("both replace and merge dry-run reject access when another process owns the profile (with and without existing DB)", async () => {
		const sourceDir = makeTempProfileDir("dryrun-lock-source-");
		openChatStore(sourceDir).createChat("Source Lock Check Chat");
		const backup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const archivePath = path.join(sourceDir, ".backups", `${backup.id}.tar.gz`);
		closeAppDb(sourceDir);

		for (const withExistingDb of [false, true]) {
			const targetDir = makeTempProfileDir(`dryrun-foreign-lock-${withExistingDb ? "db" : "nodb"}-`);
			if (withExistingDb) {
				createCompetingStandaloneDb(resolveAppDbPath(targetDir), "Existing Target Chat");
			}
			const { child } = await spawnLongLivedLockHolder(targetDir);
			try {
				const entriesBefore = fs.readdirSync(targetDir).sort();
				for (const mode of ["replace", "merge"] as const) {
					await assert.rejects(
						restoreFromArchiveSourceV2Async({
							source: archivePath,
							mode,
							dryRun: true,
							targetDir,
							safetyReason: "pre-restore",
						}),
						(err: unknown) => {
							assert.ok(err instanceof Error);
							assert.equal(err.name, "ProfileLockError");
							return true;
						},
						`${mode} dry-run (withDb=${withExistingDb}) must reject foreign profile owner`,
					);
				}
				assert.deepEqual(
					fs.readdirSync(targetDir).sort(),
					entriesBefore,
					"rejected dry-run must not create any staging directories inside foreign-owned targetDir",
				);
			} finally {
				await killAndWait(child);
			}
		}
	});
});

describe("Audit 3.1 — Single-Writer-Exklusivität & Lost-Update-Schutz beim Merge", () => {
	it("rejects a second OS process trying to open or write an already-owned profile", () => {
		const dir = makeTempProfileDir("single-writer-");
		const repoRoot = path.resolve(import.meta.dirname, "..");

		// Process 1 opens the SQLite DB -> acquires OS .profile.lock
		const chats = openChatStore(dir);
		const created = chats.createChat("Process 1 Chat");
		assert.equal(fs.existsSync(path.join(dir, PROFILE_LOCK_FILENAME)), true);

		// Process 2 tries to open the same profile via getAppDb / ChatStore -> MUST be rejected with ProfileLockError!
		const secondProcScript = `
			import { createSqliteChatStore } from "./src/store/sqlite/chats.ts";
			import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";
			import { acquireProfileOwnerLock } from "./src/store/sqlite/profile-lock.ts";
			try {
				const boot = bootstrapProfileStorage(process.env.LH_TEST_DIR);
				if (!boot.ok) {
					// Surface the exact ProfileLockError a direct pre-bootstrap open used to raise.
					acquireProfileOwnerLock(process.env.LH_TEST_DIR);
					throw new Error(boot.error);
				}
				createSqliteChatStore(process.env.LH_TEST_DIR).createChat("Rogue Second Process Chat", "teach");
				console.log(JSON.stringify({ ok: true }));
			} catch (err) {
				console.log(JSON.stringify({ ok: false, name: err?.name, code: err?.code, message: String(err?.message ?? err) }));
				process.exit(43);
			}
		`;
		const second = spawnSync(
			process.execPath,
			["--experimental-strip-types", "--input-type=module", "-e", secondProcScript],
			{
				cwd: repoRoot,
				env: { ...process.env, LH_DATA_DIR: dir, LH_TEST_DIR: dir },
				encoding: "utf8",
				timeout: 15_000,
			},
		);
		assert.equal(
			second.status,
			43,
			`second OS process must be rejected while Process 1 owns profile (stdout=${second.stdout} stderr=${second.stderr})`,
		);
		const secondJson = JSON.parse(second.stdout.trim()) as { ok: boolean; name?: string; code?: string };
		assert.equal(secondJson.name, "ProfileLockError");
		assert.equal(secondJson.code, "PROFILE_LOCKED");

		// Only Process 1's chat exists
		assert.deepEqual(
			chats.listChats().map((c) => c.id),
			[created.id],
		);
		closeAppDb(dir);

		// Explicit process owner lease survives closeAppDb() until release()
		const lease = acquireProfileOwnerLock(dir);
		const blockedWhileClosed = spawnSync(
			process.execPath,
			["--experimental-strip-types", "--input-type=module", "-e", secondProcScript],
			{
				cwd: repoRoot,
				env: { ...process.env, LH_DATA_DIR: dir, LH_TEST_DIR: dir },
				encoding: "utf8",
				timeout: 15_000,
			},
		);
		assert.equal(blockedWhileClosed.status, 43);
		lease.release();
	});

	it("removes clearStaleProfileLockOffline, blocks stale and empty .profile.lock after external SIGKILL with actionable offline guidance, and restores access with unchanged data after the documented offline procedure", async () => {
		// 0. No force-unlock / clearStaleProfileLockOffline helper is exported
		assert.equal(
			"clearStaleProfileLockOffline" in profileLockMod,
			false,
			"clearStaleProfileLockOffline must be removed; offline recovery is a documented OS/operator procedure",
		);

		const dir = makeTempProfileDir("stale-and-empty-lock-offline-recovery-");
		const lockPath = path.join(dir, PROFILE_LOCK_FILENAME);
		const dbPath = resolveAppDbPath(dir);
		const promptPath = path.join(dir, "prompts", "custom-note.txt");
		fs.mkdirSync(path.dirname(promptPath), { recursive: true });
		fs.writeFileSync(promptPath, "Unchanged profile file content\n", "utf8");

		const chats = openChatStore(dir);
		const seededChat = chats.createChat("Persisted Before External Kill");
		chats.saveMessages(seededChat.id, [
			{
				id: "msg_offline_1",
				role: "user",
				content: "Important learning record",
				timestamp: 1_751_371_200_000,
			},
		]);
		closeAppDb(dir);

		const dbHashBefore = sha256File(dbPath);
		const promptHashBefore = sha256File(promptPath);

		// 1. Spawn a real child holding .profile.lock, confirm active lock blocks access, then kill EXTERNALLY (SIGKILL)
		const { child: liveHolder, pid: killedPid } = await spawnLongLivedLockHolder(dir);
		try {
			assert.throws(
				() => getAppDb(dir),
				(err: unknown) => {
					assert.ok(err instanceof ProfileLockError);
					assert.equal(err.reason, "active");
					assert.equal(err.ownerPid, killedPid);
					return true;
				},
			);
			assert.equal(fs.existsSync(lockPath), true, "active lock must stay untouched while process is running");
		} finally {
			await killAndWait(liveHolder);
		}

		// Orphaned (stale) .profile.lock MUST remain on disk after external SIGKILL
		assert.equal(fs.existsSync(lockPath), true, ".profile.lock must remain after external SIGKILL");
		const lockBytesBefore = fs.readFileSync(lockPath);

		// Automatic takeover MUST NOT occur: both write/open and read-only checks block with clear offline guidance
		for (const probe of [() => getAppDb(dir), () => assertProfileAccessAllowedReadOnly(dir)]) {
			assert.throws(
				probe,
				(err: unknown) => {
					assert.ok(err instanceof ProfileLockError);
					assert.equal(err.reason, "stale");
					assert.equal(err.ownerPid, killedPid);
					assert.doesNotMatch(err.message, /clearStaleProfileLockOffline/);
					assert.match(err.message, /automatic takeover is disabled/i);
					assert.match(err.message, /stop all learnharness processes/i);
					assert.match(err.message, /automatic restarts|auto-restart/i);
					assert.match(err.message, /sidecars|wal|restore journals/i);
					assert.match(err.message, /docs\/setup-and-operation\.md/i);
					return true;
				},
			);
		}
		assert.deepEqual(fs.readFileSync(lockPath), lockBytesBefore, "blocked access must not unlink or modify stale lock");

		// Documented offline procedure: verify process is gone, remove ONLY .profile.lock (DB & files untouched)
		assertProcessNotAlive(killedPid);
		runDocumentedOfflineLockRemoval(lockPath);
		assert.equal(fs.existsSync(lockPath), false);
		assert.equal(sha256File(dbPath), dbHashBefore, "offline lock removal must leave learnharness.db byte-identical");
		assert.equal(sha256File(promptPath), promptHashBefore, "offline lock removal must leave profile files untouched");

		const reopenedChats = openChatStore(dir);
		const afterStaleList = reopenedChats.listChats();
		assert.equal(afterStaleList.length, 1);
		assert.equal(afterStaleList[0]?.title, "Persisted Before External Kill");
		const afterStaleChat = reopenedChats.getChat(seededChat.id);
		assert.equal(afterStaleChat?.messages.length, 1);
		assert.equal(afterStaleChat?.messages[0]?.content, "Important learning record");
		closeAppDb(dir);

		// 2. Empty (0-byte) .profile.lock left by external SIGKILL right after openSync("wx") before payload write
		const emptyCreatorScript = `
			import fs from "node:fs";
			import path from "node:path";
			const lockPath = path.join(process.env.LH_TEST_DIR, ".profile.lock");
			const fd = fs.openSync(lockPath, "wx", 0o600);
			process.stdout.write("READY\\n");
			setInterval(() => { void fd; }, 60_000);
		`;
		const emptyChild = spawn(
			process.execPath,
			["--experimental-strip-types", "--input-type=module", "-e", emptyCreatorScript],
			{
				cwd: path.resolve(import.meta.dirname, ".."),
				env: { ...process.env, LH_TEST_DIR: dir },
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		const emptyChildPid = emptyChild.pid!;
		try {
			await new Promise<void>((resolve, reject) => {
				let stdout = "";
				const timer = setTimeout(() => reject(new Error("empty lock creator timed out")), 15_000);
				emptyChild.stdout?.on("data", (chunk: Buffer) => {
					stdout += chunk.toString("utf8");
					if (stdout.includes("READY")) {
						clearTimeout(timer);
						resolve();
					}
				});
				emptyChild.once("exit", (code) => {
					clearTimeout(timer);
					reject(new Error(`empty lock creator exited early (${String(code)})`));
				});
			});
		} finally {
			await killAndWait(emptyChild);
		}

		assert.equal(fs.existsSync(lockPath), true);
		assert.equal(fs.statSync(lockPath).size, 0, "killed creator must leave 0-byte .profile.lock");

		for (const probe of [() => getAppDb(dir), () => assertProfileAccessAllowedReadOnly(dir)]) {
			assert.throws(
				probe,
				(err: unknown) => {
					assert.ok(err instanceof ProfileLockError);
					assert.equal(err.reason, "unreadable");
					assert.equal(err.ownerPid, null);
					assert.doesNotMatch(err.message, /clearStaleProfileLockOffline/);
					assert.match(err.message, /empty|unreadable|incomplete/i);
					assert.match(err.message, /automatic takeover is disabled/i);
					assert.match(err.message, /sidecars|wal|restore journals/i);
					assert.match(err.message, /docs\/setup-and-operation\.md/i);
					return true;
				},
			);
		}
		assert.equal(fs.existsSync(lockPath), true);
		assert.equal(fs.statSync(lockPath).size, 0, "blocked access must leave empty .profile.lock untouched");

		// Documented offline procedure for empty lock: confirm offline, remove ONLY .profile.lock
		assertProcessNotAlive(emptyChildPid);
		runDocumentedOfflineLockRemoval(lockPath);
		assert.equal(fs.existsSync(lockPath), false);
		assert.equal(sha256File(promptPath), promptHashBefore);

		const reopenedAfterEmpty = openChatStore(dir);
		const afterEmptyList = reopenedAfterEmpty.listChats();
		assert.equal(afterEmptyList.length, 1);
		assert.equal(afterEmptyList[0]?.title, "Persisted Before External Kill");
		assert.equal(reopenedAfterEmpty.getChat(seededChat.id)?.messages[0]?.content, "Important learning record");
		closeAppDb(dir);

		// 3. Verify docs/setup-and-operation.md documents the executable offline recovery steps for Windows/Electron & Server
		const opsDoc = fs.readFileSync(
			path.resolve(import.meta.dirname, "..", "docs", "setup-and-operation.md"),
			"utf8",
		);
		assert.match(opsDoc, /\.profile\.lock/);
		assert.match(opsDoc, /LearnHarness\.exe/i);
		assert.match(opsDoc, /systemctl stop learnharness/i);
		assert.match(opsDoc, /Restart=on-failure|automatic restart/i);
		assert.match(opsDoc, /Remove-Item -LiteralPath/i);
		assert.match(opsDoc, /learnharness\.db-wal/i);
		assert.match(opsDoc, /\.replace-journal\.json/i);
		assert.match(opsDoc, /leave.*\.profile\.lock.*untouched|do not delete/i);
	});

	it("blocks in-process DB and file writers while a live merge holds the exclusive profile gate", async () => {
		const targetDir = makeTempProfileDir("merge-inproc-target-");
		const sourceDir = makeTempProfileDir("merge-inproc-source-");

		openChatStore(targetDir).createChat("Target Chat");
		closeAppDb(targetDir);

		openChatStore(sourceDir).createChat("Source Chat");
		const backup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const archivePath = path.join(sourceDir, ".backups", `${backup.id}.tar.gz`);
		closeAppDb(sourceDir);

		let gateChecked = false;
		const preview = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			mode: "merge",
			dryRun: false,
			targetDir,
			safetyReason: "pre-restore",
			onAfterMergeStagingForTest() {
				gateChecked = true;
				assert.throws(() => getAppDb(targetDir), ProfileExclusiveLockError);
				assert.throws(
					() => withAppTransaction(() => "nope", targetDir),
					ProfileExclusiveLockError,
				);
				assert.throws(() => assertProfileWritable(targetDir), ProfileExclusiveLockError);
			},
		});

		assert.equal(gateChecked, true);
		assert.equal(preview.dryRun, false);
		assert.equal(openChatStore(targetDir).listChats().length, 2);
		assertProfileWritable(targetDir);
		closeAppDb(targetDir);
	});

	it("never loses a committed DB write or atomically replaced prompt file written between merge copy and swap", async () => {
		const targetDir = makeTempProfileDir("merge-lost-update-target-");
		const sourceDir = makeTempProfileDir("merge-lost-update-source-");
		const repoRoot = path.resolve(import.meta.dirname, "..");

		// Seed target profile with a chat + custom prompt
		const targetChats = openChatStore(targetDir);
		const targetChat = targetChats.createChat("Old Target Title");
		closeAppDb(targetDir);
		fs.mkdirSync(path.join(targetDir, "prompts"), { recursive: true });
		const targetPromptPath = path.join(targetDir, "prompts", "custom.md");
		fs.writeFileSync(targetPromptPath, "Old prompt content\n", "utf8");

		// Seed source profile with a distinct chat + distinct prompt
		openChatStore(sourceDir).createChat("Incoming Source Chat");
		fs.mkdirSync(path.join(sourceDir, "prompts"), { recursive: true });
		fs.writeFileSync(path.join(sourceDir, "prompts", "incoming.md"), "Incoming prompt content\n", "utf8");
		const backup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const archivePath = path.join(sourceDir, ".backups", `${backup.id}.tar.gz`);
		closeAppDb(sourceDir);

		// Simulate an external rogue process committing BOTH a raw SQLite chat title update AND
		// an atomic rename of prompts/custom.md right AFTER the merge copy was created and BEFORE swap.
		await assert.rejects(
			restoreFromArchiveSourceV2Async({
				source: archivePath,
				mode: "merge",
				dryRun: false,
				targetDir,
				safetyReason: "pre-restore",
				onAfterMergeStagingForTest() {
					const rogueWriter = `
						import fs from "node:fs";
						import path from "node:path";
						import { DatabaseSync } from "node:sqlite";

						const dir = process.env.LH_TEST_DIR;
						const chatId = process.env.LH_TEST_CHAT_ID;
						const dbPath = path.join(dir, "learnharness.db");
						const db = new DatabaseSync(dbPath);
						try {
							db.exec("PRAGMA journal_mode = WAL;");
							db.exec("PRAGMA busy_timeout = 5000;");
							db.prepare("UPDATE chats SET title = ?, updated_at = ?, modified_at = ? WHERE id = ?")
								.run("Committed Concurrent Title", "2026-07-01T12:00:00.000Z", "2026-07-01T12:00:00.000Z", chatId);
						} finally {
							db.close();
						}

						const promptPath = path.join(dir, "prompts", "custom.md");
						const tmpPath = promptPath + ".rogue-tmp";
						fs.writeFileSync(tmpPath, "Committed concurrent prompt\\n", "utf8");
						fs.renameSync(tmpPath, promptPath);
					`;
					const run = spawnSync(
						process.execPath,
						["--experimental-strip-types", "--input-type=module", "-e", rogueWriter],
						{
							cwd: repoRoot,
							env: { ...process.env, LH_TEST_DIR: targetDir, LH_TEST_CHAT_ID: targetChat.id },
							encoding: "utf8",
							timeout: 15_000,
						},
					);
					assert.equal(run.status, 0, `rogue writer failed: ${run.stderr}`);
				},
			}),
			/changed concurrently|conflict/i,
		);

		// Both committed changes MUST survive intact in the live target profile!
		const survivingChat = openChatStore(targetDir).getChat(targetChat.id);
		assert.equal(survivingChat?.title, "Committed Concurrent Title");
		assert.equal(fs.readFileSync(targetPromptPath, "utf8"), "Committed concurrent prompt\n");
		assert.equal(fs.existsSync(path.join(targetDir, "prompts", "incoming.md")), false);
		closeAppDb(targetDir);
	});

	it("never loses a newly created file in a managed directory created between merge copy and swap", async () => {
		const targetDir = makeTempProfileDir("merge-new-file-target-");
		const sourceDir = makeTempProfileDir("merge-new-file-source-");

		openChatStore(targetDir).createChat("Target Only");
		closeAppDb(targetDir);

		openChatStore(sourceDir).createChat("Source Only");
		fs.mkdirSync(path.join(sourceDir, "prompts"), { recursive: true });
		fs.writeFileSync(path.join(sourceDir, "prompts", "from-source.md"), "From source\n", "utf8");
		const backup = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const archivePath = path.join(sourceDir, ".backups", `${backup.id}.tar.gz`);
		closeAppDb(sourceDir);

		// Note: targetDir has NO prompts/ directory at snapshot time!
		const brandNewPrompt = path.join(targetDir, "prompts", "created-mid-merge.md");

		await assert.rejects(
			restoreFromArchiveSourceV2Async({
				source: archivePath,
				mode: "merge",
				dryRun: false,
				targetDir,
				safetyReason: "pre-restore",
				onAfterMergeStagingForTest() {
					fs.mkdirSync(path.dirname(brandNewPrompt), { recursive: true });
					fs.writeFileSync(brandNewPrompt, "Must not vanish\n", "utf8");
				},
			}),
			/changed concurrently|conflict/i,
		);

		assert.equal(fs.existsSync(brandNewPrompt), true, "newly created prompt file must survive rollback");
		assert.equal(fs.readFileSync(brandNewPrompt, "utf8"), "Must not vanish\n");
		assert.equal(fs.existsSync(path.join(targetDir, "prompts", "from-source.md")), false);
		closeAppDb(targetDir);
	});
});
