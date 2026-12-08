import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import { createServer as createNetServer } from "node:net";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { after, describe, it } from "node:test";
import { gunzipSync } from "node:zlib";
import type { MockExamSimulation } from "../src/core/contracts/exam-sim.ts";
import type { LearningGoal } from "../src/core/contracts/goals.ts";
import type { EvidenceEntry } from "../src/core/contracts/learner.ts";

/**
 * M0-07-T7 acceptance suite: real `next build` purity + standalone multi-bundle HTTP E2E,
 * real OS-process crash matrix, a genuinely contended second OS process, a real Windows
 * file-handle quarantine proof, and the M0 latency/streaming budget.
 *
 * Every profile lives under a fresh os.tmpdir() root. LH_DATA_DIR / LH_AUTH_FILE are
 * redirected BEFORE importing config so no real user profile or repo/data is ever touched.
 * Every spawned child is tracked and killed in `after` (and in each test's finally).
 */

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-07-t7-"));
const MAIN_DATA_DIR = path.join(TEST_ROOT, "main-profile");
fs.mkdirSync(MAIN_DATA_DIR, { recursive: true });
process.env.LH_DATA_DIR = MAIN_DATA_DIR;
process.env.LH_AUTH_FILE = path.join(TEST_ROOT, "main-auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n", "utf8");

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const STANDALONE_DIR = path.join(REPO_ROOT, ".next", "standalone");
const STANDALONE_SERVER = path.join(STANDALONE_DIR, "server.js");
const NEXT_BIN = path.join(REPO_ROOT, "node_modules", "next", "dist", "bin", "next");
const PROFILE_LOCK_NAME = ".profile.lock";
const STREAM_PAYLOAD_BYTES = 64 * 1024 * 1024;

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { createBackupSnapshotV2 } = await import("../src/server/backups-v2.ts");
const {
	closeAllAppDbs,
	closeAppDb,
	getAppDb,
	resolveAppDbPath,
} = await import("../src/store/sqlite/db.ts");
const {
	getProfileHealth,
	releaseAllProfileLocks,
	resetProfileLifecycleForTest,
} = await import("../src/store/sqlite/profile-lock.ts");
const { stores } = await import("../src/server/stores.ts");
const { DatabaseSync } = await import("node:sqlite");

function readChatTitles(dbPath: string): string[] {
	const db = new DatabaseSync(dbPath, { readOnly: true });
	try {
		return (db.prepare("SELECT title FROM chats ORDER BY title").all() as Array<{ title: string }>).map(
			(row) => row.title,
		);
	} finally {
		db.close();
	}
}

const activeChildren = new Set<ChildProcess>();

function track(child: ChildProcess): ChildProcess {
	activeChildren.add(child);
	child.once("exit", () => activeChildren.delete(child));
	return child;
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeProfileDir(prefix: string): string {
	return fs.mkdtempSync(path.join(TEST_ROOT, `${prefix}-`));
}

function sha256Hex(data: Buffer): string {
	return createHash("sha256").update(data).digest("hex");
}

function hashFile(filePath: string): string {
	return sha256Hex(fs.readFileSync(filePath));
}

function walkRelativeFiles(root: string): string[] {
	const out: string[] = [];
	const walk = (dir: string, prefix: string): void => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
			if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
			else out.push(rel);
		}
	};
	if (fs.existsSync(root)) walk(root, "");
	return out.sort();
}

function profileArtifacts(root: string): string[] {
	const re = /(^|\/)(\.profile\.lock|learnharness\.db(?:-(?:wal|shm|journal))?)$/i;
	return walkRelativeFiles(root).filter((rel) => re.test(rel));
}

function insertFixtureChat(db: DatabaseSyncType, chatId: string, title: string): void {
	const now = "2026-12-07T10:00:00.000Z";
	db.prepare(
		`INSERT INTO chats (
			id, version, title, kind, auto_title_pending,
			created_at, updated_at, modified_at,
			message_count, phase, pending_question, pending_problem
		) VALUES (?, 1, ?, 'teach', 0, ?, ?, ?, 1, 'probe', 0, 0)`,
	).run(chatId, title, now, now, now);
	db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run(
		chatId,
		JSON.stringify([
			{ id: `msg_${chatId}`, role: "user", content: `payload ${title}`, timestamp: 1_765_000_000_000 },
		]),
	);
}

function bootstrapOk(dir: string) {
	const result = bootstrapProfileStorage(dir);
	if (!result.ok) assert.fail(`bootstrap failed (${result.code}): ${result.error}`);
	return result;
}

function closeAndReleaseProfile(dir: string): void {
	closeAppDb(dir);
	releaseAllProfileLocks();
	resetProfileLifecycleForTest(dir);
}

function seedBootstrappedProfile(dir: string, chatId: string, title: string): void {
	fs.mkdirSync(dir, { recursive: true });
	const boot = bootstrapOk(dir);
	insertFixtureChat(getAppDb(dir), chatId, title);
	closeAppDb(dir);
	boot.lease.release();
	closeAndReleaseProfile(dir);
}

function writeProfileFile(dir: string, rel: string, content: string | Buffer): void {
	const abs = path.join(dir, rel);
	fs.mkdirSync(path.dirname(abs), { recursive: true });
	fs.writeFileSync(abs, content);
}

function attachmentRelPath(content: Buffer): string {
	return `attachments/${sha256Hex(content)}/note.txt`;
}

const ORIGINAL_GRAPH = '{"id":"node_original","statement":"ORIGINAL-NODE-ONLY"}\n';
const INCOMING_GRAPH = '{"id":"node_incoming","statement":"INCOMING-NODE-ONLY"}\n';
const ORIGINAL_ATTACHMENT = Buffer.from("ORIGINAL-ATTACHMENT-PAYLOAD", "utf8");
const INCOMING_ATTACHMENT = Buffer.from("INCOMING-ATTACHMENT-PAYLOAD", "utf8");

/** Seed a profile with DB + managed file domains used to prove file-swap rollback. */
function seedCrashProfile(dir: string, chatId: string, title: string): void {
	seedBootstrappedProfile(dir, chatId, title);
	writeProfileFile(dir, "graph/nodes.jsonl", ORIGINAL_GRAPH);
	writeProfileFile(dir, "settings.json", '{"version":1,"marker":"original"}\n');
	writeProfileFile(dir, attachmentRelPath(ORIGINAL_ATTACHMENT), ORIGINAL_ATTACHMENT);
}

let incomingArchivePath: string | null = null;

/** Build one valid V2 archive whose content differs from every crash-test target profile. */
function getIncomingArchive(): string {
	if (incomingArchivePath) return incomingArchivePath;
	const dir = makeProfileDir("incoming-source");
	seedBootstrappedProfile(dir, "chat_incoming_archive", "Incoming Archive Chat");
	writeProfileFile(dir, "graph/nodes.jsonl", INCOMING_GRAPH);
	writeProfileFile(dir, "settings.json", '{"version":1,"marker":"incoming"}\n');
	writeProfileFile(dir, attachmentRelPath(INCOMING_ATTACHMENT), INCOMING_ATTACHMENT);

	const boot = bootstrapOk(dir);
	closeAppDb(dir);
	const meta = createBackupSnapshotV2({ dataDir: dir, reason: "manual", label: "incoming crash fixture" });
	boot.lease.release();
	closeAndReleaseProfile(dir);
	const archive = path.join(dir, ".backups", `${meta.id}.tar.gz`);
	assert.equal(fs.existsSync(archive), true, `incoming archive missing: ${archive}`);
	incomingArchivePath = archive;
	return archive;
}

function scriptPath(name: string, content: string): string {
	const file = path.join(TEST_ROOT, name);
	if (!fs.existsSync(file)) fs.writeFileSync(file, content, "utf8");
	return file;
}

const HOLD_LOCK_PS1 = String.raw`param([string]$LockPath, [string]$SignalFile, [string]$PidFile)
$ErrorActionPreference = 'Stop'
try {
  $handle = [System.IO.File]::Open($LockPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
  Set-Content -LiteralPath $PidFile -Value $PID -NoNewline
  Set-Content -LiteralPath $SignalFile -Value 'LOCKED' -NoNewline
  Start-Sleep -Seconds 300
  $handle.Dispose()
} catch {
  Set-Content -LiteralPath $SignalFile -Value ('ERROR:' + $_.Exception.Message)
}`;

const CRASH_CHILD_SCRIPT = String.raw`import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const repo = process.env.LH_REPO_ROOT;
const target = process.env.LH_TARGET_DIR;
const archive = process.env.LH_ARCHIVE;
const point = process.env.LH_CRASH_POINT;
const signalFile = process.env.LH_SIGNAL_FILE;
const holderPidFile = process.env.LH_HOLDER_PID_FILE;
const holdScript = process.env.LH_HOLD_SCRIPT;
const mod = (rel) => pathToFileURL(path.join(repo, rel)).href;
const { bootstrapProfileStorage } = await import(mod("src/server/profile-bootstrap.ts"));
const { importBackupArchiveV2Async } = await import(mod("src/server/backups-v2.ts"));
const { getProfileHealth } = await import(mod("src/store/sqlite/profile-lock.ts"));

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function blockForever() {
  sleep(180000);
}
function signal(name) {
  fs.writeFileSync(signalFile, name);
}
function rollbackDir() {
  const name = fs.readdirSync(target).find((entry) => entry.startsWith(".restore-rollback-"));
  if (!name) throw new Error("rollback dir missing");
  return path.join(target, name);
}

const boot = bootstrapProfileStorage(target);
if (!boot.ok) {
  console.log("RESULT:" + JSON.stringify({ ok: false, boot }));
  process.exit(2);
}

const hooks = {};
if (point === "after-commit" && process.platform !== "win32") {
  // Pause after the real atomic commit-marker rename, before POSIX cleanup.
  const rename = fs.renameSync;
  fs.renameSync = function (from, to) {
    const result = rename.call(this, from, to);
    if (path.basename(String(to)) === ".restore-committed" && path.dirname(String(to)).startsWith(target + path.sep)) {
      signal("CRASH_AFTER_COMMIT");
      blockForever();
    }
    return result;
  };
}
if (point === "before-rename-wal" || point === "v1-staged") {
  hooks.onAfterJournalWriteForTest = () => {
    const rd = rollbackDir();
    const journalPath = path.join(rd, ".replace-journal.json");
    if (point === "v1-staged") {
      const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
      fs.writeFileSync(journalPath, JSON.stringify({ targets: journal.targets, originals: journal.originals }));
      for (const item of journal.originals || []) {
        const live = path.join(target, item);
        const saved = path.join(rd, item);
        if (fs.existsSync(live)) fs.renameSync(live, saved);
      }
    }
    signal(point === "v1-staged" ? "CRASH_V1_STAGED" : "CRASH_BEFORE_RENAME");
    blockForever();
  };
}
if (point === "between-db-and-files" || point === "after-commit") {
  hooks.onAfterDbSwapForTest = () => {
    if (point !== "after-commit") {
      signal("CRASH_BETWEEN_DB_AND_FILES");
      blockForever();
    }
    if (process.platform !== "win32") return;
    const rd = rollbackDir();
    const lockPath = path.join(rd, "settings.json");
    const lockSignal = signalFile + ".lock";
    spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", holdScript, lockPath, lockSignal, holderPidFile], {
      stdio: "ignore",
      windowsHide: true,
    });
    const deadline = Date.now() + 20000;
    while (!fs.existsSync(lockSignal) && Date.now() < deadline) sleep(25);
    if (!fs.existsSync(lockSignal)) throw new Error("handle holder failed to acquire lock");
    if (fs.readFileSync(lockSignal, "utf8").trim() !== "LOCKED") {
      throw new Error("handle holder failed: " + fs.readFileSync(lockSignal, "utf8"));
    }
  };
  if (point === "after-commit") {
    hooks.postCommitReload = () => {
      const rd = rollbackDir();
      if (!fs.existsSync(path.join(rd, ".restore-committed"))) {
        throw new Error("commit marker missing after commit");
      }
      signal("CRASH_AFTER_COMMIT");
      blockForever();
    };
  }
}

try {
  const result = await importBackupArchiveV2Async({
    source: archive,
    mode: "replace",
    dryRun: false,
    onAfterJournalWriteForTest: hooks.onAfterJournalWriteForTest,
    onAfterDbSwapForTest: hooks.onAfterDbSwapForTest,
    postCommitReload: hooks.postCommitReload,
  });
  console.log("RESULT:" + JSON.stringify({ ok: true, counts: result.counts }));
} catch (error) {
  console.log("RESULT:" + JSON.stringify({
    ok: false,
    error: error && error.message ? error.message : String(error),
    health: getProfileHealth(target),
  }));
  process.exitCode = 1;
}`;

const CHECK_RESTART_SCRIPT = String.raw`import { pathToFileURL } from "node:url";
import path from "node:path";
const repo = process.env.LH_REPO_ROOT;
const target = process.env.LH_TARGET_DIR;
const mod = (rel) => pathToFileURL(path.join(repo, rel)).href;
const { bootstrapProfileStorage } = await import(mod("src/server/profile-bootstrap.ts"));
const { acquireProfileOwnerLock, getProfileHealth } = await import(mod("src/store/sqlite/profile-lock.ts"));
const { GET: healthGet } = await import(mod("app/api/health/route.ts"));

let lockError = null;
try {
  const lease = acquireProfileOwnerLock(target);
  lease.release();
} catch (error) {
  lockError = {
    name: error && error.name ? error.name : null,
    code: error && error.code ? error.code : null,
    reason: error && error.reason ? error.reason : null,
    lockPath: error && error.lockPath ? error.lockPath : null,
    message: error && error.message ? error.message : String(error),
  };
}
const boot = bootstrapProfileStorage(target);
const health = getProfileHealth(target);
const httpRes = healthGet();
const httpHealth = { status: httpRes.status, body: await httpRes.json() };
console.log("RESULT:" + JSON.stringify({
  lockError,
  bootOk: boot.ok,
  bootCode: boot.ok ? null : boot.code,
  bootError: boot.ok ? null : boot.error,
  bootLockPath: boot.ok ? null : boot.lockPath,
  health,
  httpHealth,
}));`;

const RECOVER_CHILD_SCRIPT = String.raw`import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const repo = process.env.LH_REPO_ROOT;
const target = process.env.LH_TARGET_DIR;
const mod = (rel) => pathToFileURL(path.join(repo, rel)).href;
const { bootstrapProfileStorage } = await import(mod("src/server/profile-bootstrap.ts"));
const { markProfileServiceReady, getProfileHealth, releaseAllProfileLocks } = await import(mod("src/store/sqlite/profile-lock.ts"));
const { getAppDb, closeAppDb } = await import(mod("src/store/sqlite/db.ts"));
const { GET: healthGet } = await import(mod("app/api/health/route.ts"));

const preBootHealth = getProfileHealth(target);
const preBootHttpRes = healthGet();
const preBootHttp = { status: preBootHttpRes.status, body: await preBootHttpRes.json() };

const boot = bootstrapProfileStorage(target);
if (!boot.ok) {
  console.log("RESULT:" + JSON.stringify({ bootOk: false, code: boot.code, error: boot.error, health: getProfileHealth(target) }));
  process.exit(1);
}
const midBootHealth = getProfileHealth(target);
const midBootHttpRes = healthGet();
const midBootHttp = { status: midBootHttpRes.status, body: await midBootHttpRes.json() };

markProfileServiceReady(target);
const health = getProfileHealth(target);
const readyHttpRes = healthGet();
const readyHttp = { status: readyHttpRes.status, body: await readyHttpRes.json() };
const db = getAppDb(target);
const titles = (db.prepare("SELECT title FROM chats ORDER BY title").all()).map((row) => row.title);
closeAppDb(target);
const restoreArtifacts = fs.readdirSync(target).filter((name) => name.startsWith(".restore-"));
const lockExistsBeforeRelease = fs.existsSync(path.join(target, ".profile.lock"));
boot.lease.release();
releaseAllProfileLocks();
console.log("RESULT:" + JSON.stringify({
  bootOk: true,
  migrationStatus: boot.migration.status,
  preBootHealth,
  preBootHttp,
  midBootHealth,
  midBootHttp,
  health,
  readyHttp,
  titles,
  restoreArtifacts,
  lockExistsBeforeRelease,
  dbExists: fs.existsSync(path.join(target, "learnharness.db")),
}));`;

const QUARANTINE_CHILD_SCRIPT = String.raw`import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
const repo = process.env.LH_REPO_ROOT;
const target = process.env.LH_TARGET_DIR;
const archive = process.env.LH_ARCHIVE;
const signalFile = process.env.LH_SIGNAL_FILE;
const holderPidFile = process.env.LH_HOLDER_PID_FILE;
const holdScript = process.env.LH_HOLD_SCRIPT;
const mod = (rel) => pathToFileURL(path.join(repo, rel)).href;
const { bootstrapProfileStorage } = await import(mod("src/server/profile-bootstrap.ts"));
const { importBackupArchiveV2Async } = await import(mod("src/server/backups-v2.ts"));
const { getProfileHealth } = await import(mod("src/store/sqlite/profile-lock.ts"));
const { getAppDb } = await import(mod("src/store/sqlite/db.ts"));
const { GET: healthGet } = await import(mod("app/api/health/route.ts"));

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
const boot = bootstrapProfileStorage(target);
if (!boot.ok) {
  console.log("RESULT:" + JSON.stringify({ ok: false, phase: "bootstrap", boot }));
  process.exit(2);
}
let result;
try {
  await importBackupArchiveV2Async({
    source: archive,
    mode: "replace",
    dryRun: false,
    onAfterDbSwapForTest: () => {
      const lockPath = path.join(target, "learnharness.db");
      const lockSignal = signalFile + ".lock";
      spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", holdScript, lockPath, lockSignal, holderPidFile], {
        stdio: "ignore",
        windowsHide: true,
      });
      const deadline = Date.now() + 20000;
      while (!fs.existsSync(lockSignal) && Date.now() < deadline) sleep(25);
      if (!fs.existsSync(lockSignal)) throw new Error("handle holder failed to acquire lock");
      if (fs.readFileSync(lockSignal, "utf8").trim() !== "LOCKED") {
        throw new Error("handle holder failed: " + fs.readFileSync(lockSignal, "utf8"));
      }
      throw new Error("forced post-DB-swap failure for quarantine proof");
    },
  });
  result = { ok: true, health: getProfileHealth(target) };
} catch (error) {
  let dbError = null;
  try {
    getAppDb(target);
  } catch (dbErr) {
    dbError = {
      name: dbErr && dbErr.name ? dbErr.name : null,
      code: dbErr && dbErr.code ? dbErr.code : null,
      retryable: dbErr && dbErr.retryable !== undefined ? dbErr.retryable : null,
      status: dbErr && dbErr.status !== undefined ? dbErr.status : null,
    };
  }
  const httpRes = healthGet();
  const httpHealth = { status: httpRes.status, body: await httpRes.json() };
  result = {
    ok: false,
    error: error && error.message ? error.message : String(error),
    health: getProfileHealth(target),
    httpHealth,
    dbError,
  };
}
console.log("RESULT:" + JSON.stringify(result));`;

function runScriptSync(script: string, env: Record<string, string>, timeoutMs = 120_000) {
	const res = spawnSync(process.execPath, ["--import", "tsx", script], {
		cwd: REPO_ROOT,
		env: { ...process.env, ...env },
		encoding: "utf8",
		timeout: timeoutMs,
		windowsHide: true,
	});
	const stdout = res.stdout ?? "";
	const stderr = res.stderr ?? "";
	const line = stdout
		.split(/\r?\n/)
		.reverse()
		.find((entry) => entry.startsWith("RESULT:"));
	if (!line) {
		assert.fail(
			`child produced no RESULT line (status=${String(res.status)} signal=${String(res.signal)})\nstdout=${stdout}\nstderr=${stderr}`,
		);
	}
	return JSON.parse(line.slice("RESULT:".length)) as Record<string, unknown>;
}

function readSignal(file: string): string {
	try {
		return fs.readFileSync(file, "utf8").trim();
	} catch {
		return "";
	}
}

async function waitForSignal(file: string, expected: string, timeoutMs = 60_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = readSignal(file);
		if (value === expected) return;
		if (value.startsWith("ERROR:")) throw new Error(value);
		await delay(50);
	}
	throw new Error(`timed out waiting for signal "${expected}" in ${file}`);
}

async function waitForChildReady(child: ChildProcess, marker: string, timeoutMs = 30_000): Promise<void> {
	await new Promise<void>((resolve, reject) => {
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
	try {
		child.kill("SIGKILL");
	} catch {
		/* already gone */
	}
	await exited;
}

async function spawnCrashRestore(target: string, point: string): Promise<{ child: ChildProcess; signalFile: string; holderPidFile: string }> {
	const signalFile = path.join(TEST_ROOT, `signal-${point}-${path.basename(target)}.txt`);
	const holderPidFile = path.join(TEST_ROOT, `holder-${point}-${path.basename(target)}.pid`);
	const child = track(
		spawn(
			process.execPath,
			[
				"--import",
				"tsx",
				scriptPath("crash-restore-child.mjs", CRASH_CHILD_SCRIPT),
			],
			{
				cwd: REPO_ROOT,
				env: {
					...process.env,
					LH_DATA_DIR: target,
					LH_TARGET_DIR: target,
					LH_ARCHIVE: getIncomingArchive(),
					LH_CRASH_POINT: point,
					LH_SIGNAL_FILE: signalFile,
					LH_HOLDER_PID_FILE: holderPidFile,
					LH_HOLD_SCRIPT: scriptPath("hold-lock.ps1", HOLD_LOCK_PS1),
					LH_REPO_ROOT: REPO_ROOT,
				},
				stdio: ["ignore", "pipe", "pipe"],
				windowsHide: true,
			},
		),
	);
	child.stdout?.resume();
	child.stderr?.resume();
	return { child, signalFile, holderPidFile };
}

function killHolderFromPidFile(pidFile: string): void {
	try {
		const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
		if (Number.isFinite(pid) && pid > 0) {
			spawnSync("taskkill", ["/PID", String(pid), "/F", "/T"], { windowsHide: true, timeout: 10_000 });
		}
	} catch {
		/* holder never started or already gone */
	}
}

function spawnWalWriter(target: string, chatId: string, title: string): ChildProcess {
	const script = `
		import { DatabaseSync } from "node:sqlite";
		const db = new DatabaseSync(${JSON.stringify(path.join(target, "learnharness.db"))});
		db.exec("PRAGMA journal_mode = WAL;");
		db.exec("PRAGMA wal_autocheckpoint = 0;");
		const now = "2026-12-07T11:00:00.000Z";
		db.prepare("INSERT INTO chats (id, version, title, kind, auto_title_pending, created_at, updated_at, modified_at, message_count, phase, pending_question, pending_problem) VALUES (?, 1, ?, 'teach', 0, ?, ?, ?, 1, 'probe', 0, 0)")
			.run(${JSON.stringify(chatId)}, ${JSON.stringify(title)}, now, now, now);
		db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)").run(
			${JSON.stringify(chatId)},
			JSON.stringify([{ id: "msg_${chatId}", role: "user", content: "committed only in WAL", timestamp: 1765000000000 }])
		);
		process.stdout.write("READY\\n");
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000);
	`;
	return track(
		spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
			cwd: REPO_ROOT,
			env: { ...process.env, LH_DATA_DIR: target, LH_TARGET_DIR: target },
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		}),
	);
}

function findRollbackDir(target: string): string {
	const entry = fs.readdirSync(target).find((name) => name.startsWith(".restore-rollback-"));
	assert.ok(entry, `expected a rollback dir in ${target}`);
	return path.join(target, entry);
}

function assertHealthPermanentLock(health: Record<string, unknown>, lockPath: string): void {
	assert.equal(health.ok, false);
	assert.equal(health.status, 503);
	assert.equal(health.retryable, false);
	assert.equal(health.code, "PROFILE_LOCKED");
	assert.equal(typeof health.lockPath, "string");
	assert.equal(
		String(health.lockPath).toLowerCase(),
		lockPath.toLowerCase(),
		"health must report the exact .profile.lock path",
	);
}

async function assertStaleRestartAndRecover(
	target: string,
	expectedTitles: string[],
	expectedRestoreArtifacts: string[],
): Promise<void> {
	const lockPath = path.join(target, PROFILE_LOCK_NAME);
	const rollbackDir = findRollbackDir(target);
	const journalPath = path.join(rollbackDir, ".replace-journal.json");
	const markerPath = path.join(rollbackDir, ".restore-committed");
	const journalNames = fs.readdirSync(rollbackDir).sort();
	const journalHashes = new Map<string, string>();
	for (const name of journalNames) {
		const file = path.join(rollbackDir, name);
		if (fs.lstatSync(file).isFile()) journalHashes.set(name, hashFile(file));
	}

	// 1) First restart: deterministic stale-lock failure, journal/rollback bytes untouched.
	const check = runScriptSync(scriptPath("check-restart-child.mjs", CHECK_RESTART_SCRIPT), {
		LH_DATA_DIR: target,
		LH_TARGET_DIR: target,
		LH_REPO_ROOT: REPO_ROOT,
	});
	assert.equal(check.bootOk, false);
	assert.equal(check.bootCode, "PROFILE_LOCKED");
	const lockError = check.lockError as Record<string, unknown>;
	assert.equal(lockError.code, "PROFILE_LOCKED");
	assert.equal(lockError.reason, "stale");
	assert.equal(typeof lockError.lockPath, "string");
	assertHealthPermanentLock(check.health as Record<string, unknown>, lockPath);
	const checkHttp = check.httpHealth as { status: number; body: Record<string, unknown> };
	assert.equal(checkHttp.status, 503);
	assertHealthPermanentLock({ status: checkHttp.status, ...checkHttp.body }, lockPath);
	assert.notEqual(
		fs.existsSync(journalPath),
		fs.existsSync(markerPath),
		"exactly one of the active journal / committed marker must exist at the crash point",
	);
	assert.equal(fs.existsSync(rollbackDir), true);
	assert.deepEqual(fs.readdirSync(rollbackDir).sort(), journalNames, "first restart must not delete or add rollback files");
	for (const [name, hash] of journalHashes) {
		assert.equal(hashFile(path.join(rollbackDir, name)), hash, `first restart mutated ${name}`);
	}

	// 2) Documented offline release: remove ONLY .profile.lock.
	fs.unlinkSync(lockPath);
	assert.equal(fs.existsSync(lockPath), false);
	assert.equal(fs.existsSync(rollbackDir), true);
	assert.deepEqual(fs.readdirSync(rollbackDir).sort(), journalNames, "offline release must touch only .profile.lock");

	// 3) Next restart: automatic recovery -> exact consistent state -> 200.
	const recovered = runScriptSync(scriptPath("recover-profile-child.mjs", RECOVER_CHILD_SCRIPT), {
		LH_DATA_DIR: target,
		LH_TARGET_DIR: target,
		LH_REPO_ROOT: REPO_ROOT,
	});
	assert.equal(recovered.bootOk, true, `recovery bootstrap failed: ${String(recovered.code ?? "")} ${String(recovered.error ?? "")}`);
	assert.equal(recovered.dbExists, true);
	// Prove temporary boot 503 (retryable: true, BOOT_IN_PROGRESS) -> 200 { ok: true } transition
	for (const stage of ["preBoot", "midBoot"] as const) {
		const h = recovered[`${stage}Health`] as Record<string, unknown>;
		assert.equal(h.ok, false, `${stage} health must not be ok`);
		assert.equal(h.status, 503, `${stage} health status must be 503`);
		assert.equal(h.retryable, true, `${stage} health must be retryable: true`);
		assert.equal(h.code, "BOOT_IN_PROGRESS", `${stage} health code must be BOOT_IN_PROGRESS`);
		const httpStage = recovered[`${stage}Http`] as { status: number; body: Record<string, unknown> };
		assert.equal(httpStage.status, 503, `${stage} /api/health HTTP status must be 503`);
		assert.equal(httpStage.body.ok, false);
		assert.equal(httpStage.body.retryable, true);
		assert.equal(httpStage.body.code, "BOOT_IN_PROGRESS");
	}
	const health = recovered.health as Record<string, unknown>;
	assert.equal(health.ok, true);
	assert.equal(health.status, 200);
	const readyHttp = recovered.readyHttp as { status: number; body: Record<string, unknown> };
	assert.equal(readyHttp.status, 200);
	assert.deepEqual(readyHttp.body, { ok: true });
	assert.deepEqual(recovered.titles, expectedTitles);
	assert.deepEqual(recovered.restoreArtifacts, expectedRestoreArtifacts);
	assert.equal(fs.existsSync(rollbackDir), false, "recovery must clean the rollback dir");
	assert.equal(fs.existsSync(`${target}/.profile.lock`), false, "clean child shutdown must release the lock");
}

async function freePort(): Promise<number> {
	return new Promise<number>((resolve, reject) => {
		const server = createNetServer();
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (!address || typeof address === "string") {
				server.close();
				reject(new Error("could not allocate a free port"));
				return;
			}
			server.close(() => resolve(address.port));
		});
		server.on("error", reject);
	});
}

interface HttpResult {
	status: number;
	body: Record<string, unknown>;
	headers: Headers;
	text: string;
}

async function httpJson(url: string, init?: RequestInit): Promise<HttpResult> {
	const response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
	const text = await response.text();
	let body: Record<string, unknown> = {};
	try {
		body = JSON.parse(text) as Record<string, unknown>;
	} catch {
		body = { raw: text };
	}
	return { status: response.status, body, headers: response.headers, text };
}

interface ServerHandle {
	child: ChildProcess;
	url: string;
	dataDir: string;
	logs: () => string;
	stop: () => Promise<void>;
}

async function startStandaloneServer(dataDir: string, authFile: string): Promise<ServerHandle> {
	assert.equal(fs.existsSync(STANDALONE_SERVER), true, "next build must produce .next/standalone/server.js");
	const port = await freePort();
	const tail: string[] = [];
	const keep = (chunk: Buffer): void => {
		tail.push(chunk.toString("utf8"));
		while (tail.length > 200) tail.shift();
	};
	const child = track(
		spawn(process.execPath, [STANDALONE_SERVER], {
			cwd: STANDALONE_DIR,
			env: {
				...process.env,
				NODE_ENV: "production",
				NEXT_TELEMETRY_DISABLED: "1",
				HOSTNAME: "127.0.0.1",
				PORT: String(port),
				LH_DATA_DIR: dataDir,
				LH_AUTH_FILE: authFile,
			},
			stdio: ["ignore", "pipe", "pipe", "ipc"],
			windowsHide: true,
		}),
	);
	child.stdout?.on("data", keep);
	child.stderr?.on("data", keep);
	const url = `http://127.0.0.1:${port}`;
	const logs = (): string => tail.join("");
	const deadline = Date.now() + 90_000;
	let lastStatus = 0;
	let lastBody: Record<string, unknown> = {};
	while (Date.now() < deadline) {
		if (child.exitCode !== null) {
			throw new Error(`standalone server exited before becoming healthy (code=${String(child.exitCode)})\n${logs()}`);
		}
		try {
			const res = await httpJson(`${url}/api/health`);
			lastStatus = res.status;
			lastBody = res.body;
			if (res.status === 200) {
				return {
					child,
					url,
					dataDir,
					logs,
					stop: async () => stopServer(child, dataDir, logs),
				};
			}
			if (res.status === 503 && res.body.retryable === false) {
				throw new Error(`standalone server failed permanently: ${JSON.stringify(res.body)}\n${logs()}`);
			}
		} catch (err) {
			if (err instanceof Error && err.message.includes("failed permanently")) throw err;
		}
		await delay(250);
	}
	throw new Error(`standalone server never became healthy (last ${lastStatus}: ${JSON.stringify(lastBody)})\n${logs()}`);
}

async function stopServer(child: ChildProcess, dataDir: string, logs: () => string): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return;
	const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
	const sent = await new Promise<boolean>((resolve) => {
		try {
			child.send({ type: "lh:shutdown" }, (err) => resolve(!err));
		} catch {
			resolve(false);
		}
	});
	if (!sent) {
		try {
			child.kill("SIGTERM");
		} catch {
			/* already gone */
		}
	}
	const timeout = delay(12_000).then(() => "timeout" as const);
	const result = await Promise.race([exited.then(() => "exited" as const), timeout]);
	if (result === "timeout") {
		try {
			child.kill("SIGKILL");
		} catch {
			/* ignore */
		}
		await exited;
		throw new Error(`standalone server did not exit on graceful lh:shutdown IPC\n${logs()}`);
	}
	const lockPath = path.join(dataDir, PROFILE_LOCK_NAME);
	for (let attempt = 0; attempt < 30 && fs.existsSync(lockPath); attempt++) {
		await delay(100);
	}
	assert.equal(fs.existsSync(lockPath), false, "graceful shutdown must remove .profile.lock");
}

function assertTarGzipContains(bytes: Buffer, requiredEntries: string[]): void {
	assert.ok(bytes.length > 0, "backup download must not be empty");
	const tar = gunzipSync(bytes);
	assert.ok(tar.length > 0, "gunzipped tar must not be empty");
	assert.equal(tar.subarray(257, 262).toString("ascii"), "ustar", "archive must be a POSIX tar stream");
	for (const entry of requiredEntries) {
		assert.ok(tar.includes(Buffer.from(entry, "utf8")), `tar archive must contain ${entry}`);
	}
}

/** Write a valid v0.8.2 JSON-only profile that boot migration must convert to SQLite. */
function seedV082LegacyProfile(dir: string): void {
	fs.mkdirSync(dir, { recursive: true });
	writeProfileFile(
		dir,
		"chats/chat_legacy_e2e.json",
		JSON.stringify({
			id: "chat_legacy_e2e",
			version: 1,
			title: "Legacy v0.8.2 E2E Chat",
			createdAt: "2026-05-01T10:00:00.000Z",
			updatedAt: "2026-05-01T10:00:00.000Z",
			messages: [
				{ id: "m1", role: "user", content: "legacy hello", timestamp: 1_746_000_000_000 },
				{ id: "m2", role: "assistant", content: [{ type: "text", text: "legacy answer" }], timestamp: 1_746_000_001_000 },
			],
		}),
	);
	writeProfileFile(
		dir,
		"learner/competencies.json",
		JSON.stringify([
			{
				id: "comp_legacy_e2e",
				subject: "Mathematics",
				topic: "Algebra",
				title: "Legacy Competency E2E",
				aliases: [],
				goalIds: [],
				roadmapNodeIds: [],
				createdAt: "2026-05-01T10:00:00.000Z",
				updatedAt: "2026-05-01T10:00:00.000Z",
			},
		]),
	);
	writeProfileFile(
		dir,
		"learner/evidence.jsonl",
		`${JSON.stringify({
			id: "ev_legacy_e2e",
			dedupeKey: "chat_legacy_e2e:turn_1",
			at: "2026-05-01T10:05:00.000Z",
			sourceKind: "teach",
			chatId: "chat_legacy_e2e",
			subject: "Mathematics",
			topic: "Algebra",
			competencyIds: ["comp_legacy_e2e"],
			promptSummary: "Solve for x",
			learnerAnswerSummary: "x = 4",
			original: {
				outcome: "solved",
				rung: "R0",
				missClass: null,
				verdict: "Solved independently",
				gradingMethod: "ai_assessment",
			},
			adjustments: [],
		})}\n`,
	);
	writeProfileFile(
		dir,
		"goals/goal_legacy_e2e.json",
		JSON.stringify({
			id: "goal_legacy_e2e",
			kind: "learning_goal",
			title: "Legacy Goal E2E",
			subject: "Mathematics",
			status: "active",
			materials: [],
			scopeContract: {
				summary: "Legacy algebra scope",
				includedTopics: ["Linear equations"],
				excludedTopics: [],
				permittedAids: [],
				sourceAnchors: [],
			},
			modules: [],
			nodes: [],
			architectRounds: [],
			advisoryPivots: [],
			linkedSessionIds: ["chat_legacy_e2e"],
			linkedExamSimIds: [],
			createdAt: "2026-05-01T09:00:00.000Z",
			updatedAt: "2026-05-01T09:00:00.000Z",
		}),
	);
	writeProfileFile(
		dir,
		"activity-index.json",
		JSON.stringify({
			version: 1,
			rebuiltAt: "2026-05-01T09:00:00.000Z",
			updatedAt: "2026-05-01T10:00:00.000Z",
			days: {},
			sessionWatermarks: {},
		}),
	);
}

function makeEvidence(id: string, dedupeKey: string): EvidenceEntry {
	return {
		id,
		dedupeKey,
		at: "2026-12-07T10:05:00.000Z",
		sourceKind: "practice",
		chatId: "chat_perf",
		subject: "Mathematics",
		topic: "Algebra",
		competencyIds: [],
		promptSummary: `Solve problem ${id}`,
		learnerAnswerSummary: "x = 2",
		original: {
			outcome: "solved",
			rung: "R0",
			missClass: null,
			verdict: "Solved independently",
			gradingMethod: "ai_assessment",
		},
		adjustments: [],
	};
}

function makeGoal(id: string): LearningGoal {
	return {
		id,
		kind: "learning_goal",
		title: `Perf Goal ${id}`,
		subject: "Mathematics",
		status: "active",
		materials: [],
		scopeContract: {
			summary: "Perf scope",
			includedTopics: [],
			excludedTopics: [],
			permittedAids: [],
			sourceAnchors: [],
		},
		modules: [],
		nodes: [],
		architectRounds: [],
		advisoryPivots: [],
		linkedSessionIds: [],
		linkedExamSimIds: [],
		createdAt: "2026-12-07T09:00:00.000Z",
		updatedAt: "2026-12-07T09:00:00.000Z",
	};
}

function makeSimulation(id: string): MockExamSimulation {
	return {
		id,
		title: `Perf Exam ${id}`,
		subject: "Mathematics",
		sourceMode: "goal_scope",
		status: "draft",
		durationMinutes: 60,
		permittedAids: [],
		instructions: "Show all steps.",
		tasks: [
			{
				id: "t1",
				number: 1,
				title: "Algebra",
				prompt: "Solve for x.",
				maxPoints: 10,
				estimatedMinutes: 10,
				operators: ["calculate"],
				competencyIds: [],
			},
		],
		answers: {},
		elapsedSeconds: 0,
		createdAt: "2026-12-07T09:00:00.000Z",
		updatedAt: "2026-12-07T09:00:00.000Z",
	};
}

function percentile(sorted: readonly number[], p: number): number {
	if (sorted.length === 0) return Number.NaN;
	const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
	return sorted[index]!;
}

function measureWrites(label: string, operation: (index: number) => void): { median: number; p95: number; max: number } {
	for (let i = 0; i < 5; i++) operation(-1 - i);
	const samples: number[] = [];
	for (let i = 0; i < 25; i++) {
		const start = performance.now();
		operation(i);
		samples.push(performance.now() - start);
	}
	samples.sort((a, b) => a - b);
	const median = percentile(samples, 50);
	const p95 = percentile(samples, 95);
	const max = samples[samples.length - 1]!;
	console.log(
		`[M0-07-T7 perf] ${label}: median=${median.toFixed(2)}ms p95=${p95.toFixed(2)}ms max=${max.toFixed(2)}ms (n=${samples.length})`,
	);
	assert.ok(median < 25, `${label} median ${median.toFixed(2)}ms must stay below 25ms`);
	assert.ok(p95 < 25, `${label} p95 ${p95.toFixed(2)}ms must stay below 25ms`);
	return { median, p95, max };
}

after(async () => {
	for (const child of [...activeChildren]) {
		await killAndWait(child);
	}
	closeAllAppDbs();
	releaseAllProfileLocks();
	try {
		fs.rmSync(TEST_ROOT, { recursive: true, force: true });
	} catch {
		/* best-effort cleanup under os.tmpdir() */
	}
});

describe("M0-07-T7 block 1: next build purity + multi-bundle standalone HTTP E2E", () => {
	it("runs a real next build with zero profile/DB artifacts in LH_DATA_DIR", { timeout: 1_500_000 }, () => {
		const buildDataDir = makeProfileDir("build-data");
		const authFile = path.join(TEST_ROOT, "build-auth.json");
		fs.writeFileSync(authFile, "{}\n", "utf8");
		const before = profileArtifacts(buildDataDir);
		assert.deepEqual(before, [], "build data dir must start empty");

		const args = ["build"];
		const started = performance.now();
		const result = spawnSync(process.execPath, [NEXT_BIN, ...args], {
			cwd: REPO_ROOT,
			env: {
				...process.env,
				NODE_OPTIONS: "--max-old-space-size=4096",
				NEXT_TELEMETRY_DISABLED: "1",
				LH_DATA_DIR: buildDataDir,
				LH_AUTH_FILE: authFile,
			},
			encoding: "utf8",
			timeout: 1_400_000,
			maxBuffer: 64 * 1024 * 1024,
			windowsHide: true,
		});
		const durationMs = performance.now() - started;
		const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
		assert.equal(
			result.status,
			0,
			`next build failed (status=${String(result.status)} signal=${String(result.signal)})\n${output.slice(-12_000)}`,
		);
		assert.equal(fs.existsSync(STANDALONE_SERVER), true, "next build must produce .next/standalone/server.js");
		assert.equal(fs.existsSync(path.join(REPO_ROOT, ".next", "BUILD_ID")), true, "next build must produce BUILD_ID");

		const afterBuild = profileArtifacts(buildDataDir);
		assert.deepEqual(afterBuild, [], `build must create ZERO lock/DB artifacts in LH_DATA_DIR, found: ${afterBuild.join(", ")}`);
		console.log(
			`[M0-07-T7 build] next build ok in ${(durationMs / 1000).toFixed(1)}s; profile artifacts=${afterBuild.length}`,
		);
	});

	it("case 1a: fresh profile serves every route bundle and restores/imports across them", { timeout: 300_000 }, async () => {
		const dataDir = makeProfileDir("e2e-fresh");
		const authFile = path.join(TEST_ROOT, "e2e-fresh-auth.json");
		fs.writeFileSync(authFile, "{}\n", "utf8");
		let server: ServerHandle | null = null;
		let restarted: ServerHandle | null = null;
		try {
			server = await startStandaloneServer(dataDir, authFile);

			let res = await httpJson(`${server.url}/api/health`);
			assert.equal(res.status, 200);
			assert.deepEqual(res.body, { ok: true });

			const created = await httpJson(`${server.url}/api/chats`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ title: "E2E Multi Bundle Chat" }),
			});
			assert.equal(created.status, 200);
			const chatId = String(created.body.id);
			assert.ok(chatId.length > 0);

			res = await httpJson(`${server.url}/api/chats`);
			assert.equal(res.status, 200);
			const listed = res.body.chats as Array<Record<string, unknown>>;
			assert.ok(listed.some((chat) => chat.id === chatId && chat.title === "E2E Multi Bundle Chat"));

			res = await httpJson(`${server.url}/api/learner/memory`);
			assert.equal(res.status, 200);
			assert.equal(typeof res.body, "object");

			const backupCreated = await httpJson(`${server.url}/api/backups`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ label: "T7 multi-bundle" }),
			});
			assert.equal(backupCreated.status, 201);
			const backup = backupCreated.body.backup as Record<string, unknown>;
			const backupId = String(backup.id);
			assert.ok(backupId.length > 0);

			res = await httpJson(`${server.url}/api/backups`);
			assert.equal(res.status, 200);
			const backupList = res.body.backups as Array<Record<string, unknown>>;
			assert.ok(backupList.some((item) => item.id === backupId));
			assert.ok(Number((res.body.current as Record<string, unknown>).chats) >= 1);

			const download = await fetch(`${server.url}/api/backups/${backupId}`, {
				headers: { "accept-encoding": "identity" },
				signal: AbortSignal.timeout(60_000),
			});
			assert.equal(download.status, 200);
			assert.match(download.headers.get("content-type") ?? "", /application\/gzip/);
			const archiveBytes = Buffer.from(await download.arrayBuffer());
			assert.ok(archiveBytes.length > 0, "downloaded backup archive must be non-empty");
			const contentLengthHeader = download.headers.get("content-length");
			if (contentLengthHeader !== null) {
				assert.equal(Number(contentLengthHeader), archiveBytes.length);
			}
			assertTarGzipContains(archiveBytes, ["backup-manifest.json", "learnharness.db"]);

			const dryRun = await httpJson(`${server.url}/api/backups/${backupId}/restore`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ mode: "replace", dryRun: true }),
			});
			assert.equal(dryRun.status, 200);
			assert.equal(dryRun.body.dryRun, true);
			assert.equal(dryRun.body.mode, "replace");

			const drift = await httpJson(`${server.url}/api/chats`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ title: "Post Backup Drift Chat" }),
			});
			assert.equal(drift.status, 200);

			const replaced = await httpJson(`${server.url}/api/backups/${backupId}/restore`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ mode: "replace", dryRun: false }),
			});
			assert.equal(replaced.status, 200);
			assert.equal(replaced.body.dryRun, false);
			assert.equal(replaced.body.mode, "replace");

			res = await httpJson(`${server.url}/api/chats`);
			const afterReplace = res.body.chats as Array<Record<string, unknown>>;
			assert.ok(afterReplace.some((chat) => chat.id === chatId), "replace restore must bring the backed-up chat back");
			assert.ok(
				!afterReplace.some((chat) => chat.title === "Post Backup Drift Chat"),
				"replace restore must remove post-backup drift (shared globalThis coordination across route bundles)",
			);

			const preserved = await httpJson(`${server.url}/api/chats`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ title: "Merge Preserved Chat" }),
			});
			assert.equal(preserved.status, 200);

			const merged = await httpJson(`${server.url}/api/backups/${backupId}/restore`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ mode: "merge", dryRun: false }),
			});
			assert.equal(merged.status, 200);
			assert.equal(merged.body.mode, "merge");

			res = await httpJson(`${server.url}/api/chats`);
			const afterMerge = res.body.chats as Array<Record<string, unknown>>;
			assert.ok(afterMerge.some((chat) => chat.id === chatId));
			assert.ok(afterMerge.some((chat) => chat.title === "Merge Preserved Chat"));

			const form = new FormData();
			form.set("file", new File([new Uint8Array(archiveBytes)], "learnharness-backup.tar.gz", { type: "application/gzip" }));
			form.set("mode", "merge");
			form.set("dryRun", "true");
			const importDryRun = await httpJson(`${server.url}/api/backups/import`, { method: "POST", body: form });
			assert.equal(importDryRun.status, 200);
			assert.equal(importDryRun.body.dryRun, true);

			const formApply = new FormData();
			formApply.set("file", new File([new Uint8Array(archiveBytes)], "learnharness-backup.tar.gz", { type: "application/gzip" }));
			formApply.set("mode", "merge");
			formApply.set("dryRun", "false");
			const imported = await httpJson(`${server.url}/api/backups/import`, { method: "POST", body: formApply });
			assert.equal(imported.status, 200);
			assert.equal(imported.body.dryRun, false);
			assert.equal(imported.body.mode, "merge");

			// Cross-bundle read after the restore/import sequence still reflects the same DB authority.
			res = await httpJson(`${server.url}/api/backups`);
			assert.equal(res.status, 200);
			assert.equal(Number((res.body.current as Record<string, unknown>).chats), afterMerge.length);

			await server.stop();
			assert.equal(fs.existsSync(path.join(dataDir, PROFILE_LOCK_NAME)), false, "graceful shutdown must delete .profile.lock");
			server = null;

			restarted = await startStandaloneServer(dataDir, authFile);
			res = await httpJson(`${restarted.url}/api/health`);
			assert.equal(res.status, 200);
			assert.deepEqual(res.body, { ok: true });
			res = await httpJson(`${restarted.url}/api/chats`);
			assert.ok((res.body.chats as Array<Record<string, unknown>>).length >= 2);
			await restarted.stop();
			restarted = null;
		} finally {
			if (server) await server.stop().catch(() => {});
			if (restarted) await restarted.stop().catch(() => {});
		}
	});

	it("case 1b: v0.8.2 JSON profile migrates on standalone boot and serves migrated data", { timeout: 300_000 }, async () => {
		const dataDir = makeProfileDir("e2e-legacy");
		const authFile = path.join(TEST_ROOT, "e2e-legacy-auth.json");
		fs.writeFileSync(authFile, "{}\n", "utf8");
		seedV082LegacyProfile(dataDir);
		assert.equal(fs.existsSync(path.join(dataDir, "learnharness.db")), false);
		let server: ServerHandle | null = null;
		try {
			server = await startStandaloneServer(dataDir, authFile);
			const health = await httpJson(`${server.url}/api/health`);
			assert.equal(health.status, 200);
			assert.deepEqual(health.body, { ok: true });
			assert.equal(fs.existsSync(path.join(dataDir, "learnharness.db")), true, "boot migration must create learnharness.db");

			const chats = await httpJson(`${server.url}/api/chats`);
			assert.equal(chats.status, 200);
			const titles = (chats.body.chats as Array<Record<string, unknown>>).map((chat) => chat.title);
			assert.ok(titles.includes("Legacy v0.8.2 E2E Chat"), `migrated chat missing: ${JSON.stringify(titles)}`);

			const memory = await httpJson(`${server.url}/api/learner/memory`);
			assert.equal(memory.status, 200);
			assert.match(memory.text, /Legacy Competency E2E/);
			assert.match(memory.text, /ev_legacy_e2e/);

			// Exercise backup routes on the migrated v0.8.2 profile as well.
			const legacyBackup = await httpJson(`${server.url}/api/backups`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ label: "T7 migrated legacy" }),
			});
			assert.equal(legacyBackup.status, 201);
			const legacyBackupId = String((legacyBackup.body.backup as Record<string, unknown>).id);
			assert.ok(legacyBackupId.length > 0);
			const legacyList = await httpJson(`${server.url}/api/backups`);
			assert.equal(legacyList.status, 200);
			assert.ok((legacyList.body.backups as Array<Record<string, unknown>>).some((b) => b.id === legacyBackupId));
			const legacyDownload = await fetch(`${server.url}/api/backups/${legacyBackupId}`, {
				headers: { "accept-encoding": "identity" },
				signal: AbortSignal.timeout(60_000),
			});
			assert.equal(legacyDownload.status, 200);
			assertTarGzipContains(Buffer.from(await legacyDownload.arrayBuffer()), ["backup-manifest.json", "learnharness.db"]);
			const legacyDryRun = await httpJson(`${server.url}/api/backups/${legacyBackupId}/restore`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ mode: "replace", dryRun: true }),
			});
			assert.equal(legacyDryRun.status, 200);
			assert.equal(legacyDryRun.body.dryRun, true);

			await server.stop();
			server = null;
		} finally {
			if (server) await server.stop().catch(() => {});
		}
	});
});

describe("M0-07-T7 block 2: real OS-process SIGKILL crash matrix and two-step recovery", () => {
	it("(a) crash before first rename with live WAL preserves pre-restore state + WAL data", { timeout: 180_000 }, async () => {
		const target = makeProfileDir("crash-a");
		seedCrashProfile(target, "chat_original_a", "Original Crash A Chat");
		const { child: crashChild, signalFile } = await spawnCrashRestore(target, "before-rename-wal");
		try {
			await waitForSignal(signalFile, "CRASH_BEFORE_RENAME");
			const rollbackDir = findRollbackDir(target);
			const journalPath = path.join(rollbackDir, ".replace-journal.json");
			assert.equal(fs.existsSync(journalPath), true);
			const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as Record<string, unknown>;
			assert.equal(journal.phase, "pre_db_swap");
			assert.equal(fs.existsSync(resolveAppDbPath(target)), true, "no rename may have happened before this crash point");

			const walWriter = spawnWalWriter(target, "chat_wal_only_a", "WAL Only A Chat");
			try {
				await waitForChildReady(walWriter, "READY");
			} finally {
				await killAndWait(walWriter);
			}
			const walPath = `${resolveAppDbPath(target)}-wal`;
			assert.equal(fs.existsSync(walPath), true, "external writer must leave a WAL file");
			assert.ok(fs.statSync(walPath).size > 32, "WAL must contain committed frames");

			await killAndWait(crashChild);
		} finally {
			await killAndWait(crashChild).catch(() => {});
		}

		await assertStaleRestartAndRecover(target, ["Original Crash A Chat", "WAL Only A Chat"], []);
		const attachments = walkRelativeFiles(target).filter((name) => name.startsWith("attachments/"));
		assert.ok(attachments.includes(attachmentRelPath(ORIGINAL_ATTACHMENT)), "original attachment must survive WAL rollback");
	});

	it("(b) crash between DB swap and file swap rolls back DB + files exactly", { timeout: 180_000 }, async () => {
		const target = makeProfileDir("crash-b");
		seedCrashProfile(target, "chat_original_b", "Original Crash B Chat");
		const { child: crashChild, signalFile } = await spawnCrashRestore(target, "between-db-and-files");
		try {
			await waitForSignal(signalFile, "CRASH_BETWEEN_DB_AND_FILES");
			const rollbackDir = findRollbackDir(target);
			const journal = JSON.parse(
				fs.readFileSync(path.join(rollbackDir, ".replace-journal.json"), "utf8"),
			) as Record<string, unknown>;
			assert.equal(journal.phase, "db_swapped");
			assert.equal(fs.existsSync(path.join(rollbackDir, "learnharness.db")), true, "original DB must be detached");
			assert.deepEqual(
				readChatTitles(resolveAppDbPath(target)),
				["Incoming Archive Chat"],
				"live DB must already be the incoming DB at this crash point",
			);
			assert.deepEqual(
				walkRelativeFiles(target).filter((name) => name.startsWith("graph/")),
				[],
				"file swap must not have run yet (originals are detached)",
			);
			assert.equal(
				fs.readFileSync(path.join(rollbackDir, "graph", "nodes.jsonl"), "utf8"),
				ORIGINAL_GRAPH,
				"original graph must be parked in the rollback dir",
			);
			await killAndWait(crashChild);
		} finally {
			await killAndWait(crashChild).catch(() => {});
		}

		await assertStaleRestartAndRecover(target, ["Original Crash B Chat"], []);
		assert.equal(fs.readFileSync(path.join(target, "graph/nodes.jsonl"), "utf8"), ORIGINAL_GRAPH);
		assert.ok(walkRelativeFiles(target).includes(attachmentRelPath(ORIGINAL_ATTACHMENT)));
		assert.ok(!walkRelativeFiles(target).includes(attachmentRelPath(INCOMING_ATTACHMENT)));
	});

	it("(b2) crash with a V1 (phase-less) journal and staged originals rolls back before migration", { timeout: 180_000 }, async () => {
		const target = makeProfileDir("crash-v1");
		seedCrashProfile(target, "chat_original_v1", "Original Crash V1 Chat");
		const { child: crashChild, signalFile } = await spawnCrashRestore(target, "v1-staged");
		try {
			await waitForSignal(signalFile, "CRASH_V1_STAGED");
			const rollbackDir = findRollbackDir(target);
			const journal = JSON.parse(
				fs.readFileSync(path.join(rollbackDir, ".replace-journal.json"), "utf8"),
			) as Record<string, unknown>;
			assert.equal(journal.phase, undefined, "V1 journal must not carry a phase");
			assert.equal(fs.existsSync(resolveAppDbPath(target)), false, "originals must be detached for the staged V1 crash");
			assert.equal(fs.existsSync(path.join(rollbackDir, "learnharness.db")), true);
			assert.equal(
				fs.readdirSync(target).some((name) => name.startsWith(".restore-stage-")),
				true,
				"staged replacement files must still exist at the crash point",
			);
			await killAndWait(crashChild);
		} finally {
			await killAndWait(crashChild).catch(() => {});
		}

		await assertStaleRestartAndRecover(target, ["Original Crash V1 Chat"], []);
		assert.equal(fs.readFileSync(path.join(target, "graph/nodes.jsonl"), "utf8"), ORIGINAL_GRAPH);
	});

	it("(c) crash after .restore-committed keeps the new state and cleans markers on recovery", { timeout: 180_000 }, async () => {
		const target = makeProfileDir("crash-c");
		seedCrashProfile(target, "chat_original_c", "Original Crash C Chat");
		const { child: crashChild, signalFile, holderPidFile } = await spawnCrashRestore(target, "after-commit");
		try {
			await waitForSignal(signalFile, "CRASH_AFTER_COMMIT");
			const rollbackDir = findRollbackDir(target);
			assert.equal(fs.existsSync(path.join(rollbackDir, ".restore-committed")), true, "commit marker must exist");
			assert.equal(fs.existsSync(path.join(rollbackDir, ".replace-journal.json")), false, "journal must be committed");
			assert.deepEqual(
				readChatTitles(resolveAppDbPath(target)),
				["Incoming Archive Chat"],
				"committed state must be the incoming profile",
			);
			assert.equal(fs.readFileSync(path.join(target, "graph/nodes.jsonl"), "utf8"), INCOMING_GRAPH);
			await killAndWait(crashChild);
		} finally {
			await killAndWait(crashChild).catch(() => {});
			killHolderFromPidFile(holderPidFile);
			await delay(300);
		}

		await assertStaleRestartAndRecover(target, ["Incoming Archive Chat"], []);
		assert.equal(fs.readFileSync(path.join(target, "graph/nodes.jsonl"), "utf8"), INCOMING_GRAPH);
		assert.ok(walkRelativeFiles(target).includes(attachmentRelPath(INCOMING_ATTACHMENT)));
	});
});

describe("M0-07-T7 block 3: second OS process contention and real Windows handle quarantine", () => {
	it("rejects a second OS process deterministically while the first holds the paused swap", { timeout: 180_000 }, async () => {
		const target = makeProfileDir("contention");
		seedCrashProfile(target, "chat_contention", "Contention Original Chat");
		const { child: crashChild, signalFile } = await spawnCrashRestore(target, "between-db-and-files");
		try {
			await waitForSignal(signalFile, "CRASH_BETWEEN_DB_AND_FILES");
			const rollbackDir = findRollbackDir(target);
			const journalPath = path.join(rollbackDir, ".replace-journal.json");
			const journalBefore = fs.readFileSync(journalPath);
			const dbBefore = hashFile(resolveAppDbPath(target));
			const liveGraphPath = path.join(target, "graph/nodes.jsonl");
			const stagedRollbackGraphPath = path.join(rollbackDir, "graph/nodes.jsonl");
			const observedGraphPath = fs.existsSync(liveGraphPath) ? liveGraphPath : stagedRollbackGraphPath;
			assert.equal(fs.existsSync(observedGraphPath), true, "expected original graph file in target or rollback dir");
			const graphBefore = fs.readFileSync(observedGraphPath, "utf8");
			assert.equal(graphBefore, ORIGINAL_GRAPH);

			const second = runScriptSync(scriptPath("check-restart-child.mjs", CHECK_RESTART_SCRIPT), {
				LH_DATA_DIR: target,
				LH_TARGET_DIR: target,
				LH_REPO_ROOT: REPO_ROOT,
			});
			assert.equal(second.bootOk, false);
			assert.equal(second.bootCode, "PROFILE_LOCKED");
			const lockError = second.lockError as Record<string, unknown>;
			assert.equal(lockError.code, "PROFILE_LOCKED");
			assert.equal(lockError.reason, "active", "second OS process must see a live owner, not a stale lock");
			assertHealthPermanentLock(second.health as Record<string, unknown>, path.join(target, PROFILE_LOCK_NAME));
			const secondHttp = second.httpHealth as { status: number; body: Record<string, unknown> };
			assert.equal(secondHttp.status, 503);
			assertHealthPermanentLock({ status: secondHttp.status, ...secondHttp.body }, path.join(target, PROFILE_LOCK_NAME));

			// Also boot a real second standalone HTTP server process against the same locked profile
			// and verify live HTTP GET /api/health returns permanent 503 PROFILE_LOCKED without touching the swap.
			if (fs.existsSync(STANDALONE_SERVER)) {
				const authFile = path.join(TEST_ROOT, "contention-auth.json");
				fs.writeFileSync(authFile, "{}\n", "utf8");
				const port = await freePort();
				const secondServer = track(
					spawn(process.execPath, [STANDALONE_SERVER], {
						cwd: STANDALONE_DIR,
						env: {
							...process.env,
							NODE_ENV: "production",
							NEXT_TELEMETRY_DISABLED: "1",
							HOSTNAME: "127.0.0.1",
							PORT: String(port),
							LH_DATA_DIR: target,
							LH_AUTH_FILE: authFile,
						},
						stdio: ["ignore", "pipe", "pipe", "ipc"],
						windowsHide: true,
					}),
				);
				secondServer.stdout?.resume();
				secondServer.stderr?.resume();
				try {
					const deadline = Date.now() + 60_000;
					let observedPermanent: HttpResult | null = null;
					while (Date.now() < deadline) {
						try {
							const res = await httpJson(`http://127.0.0.1:${port}/api/health`);
							if (res.status === 503 && res.body.retryable === false) {
								observedPermanent = res;
								break;
							}
						} catch {
							/* server still starting */
						}
						await delay(200);
					}
					assert.ok(observedPermanent, "second standalone server must report permanent 503 /api/health");
					assertHealthPermanentLock(
						{ status: observedPermanent.status, ...observedPermanent.body },
						path.join(target, PROFILE_LOCK_NAME),
					);
				} finally {
					await killAndWait(secondServer).catch(() => {});
				}
			}

			assert.deepEqual(fs.readFileSync(journalPath), journalBefore, "second process must not touch the live journal");
			assert.equal(hashFile(resolveAppDbPath(target)), dbBefore, "second process must not touch the mid-swap DB");
			assert.deepEqual(
				fs.readFileSync(observedGraphPath, "utf8"),
				graphBefore,
				"second process must not run recovery or swap files",
			);
		} finally {
			await killAndWait(crashChild).catch(() => {});
		}
	});

	it("forces rollback failure with an exclusive Windows handle, quarantines durably and keeps the journal", {
		timeout: 180_000,
		skip: process.platform !== "win32" && "Windows FileShare.None handle semantics",
	}, async () => {
		const target = makeProfileDir("quarantine");
		seedCrashProfile(target, "chat_quarantine", "Quarantine Original Chat");
		const signalFile = path.join(TEST_ROOT, `quarantine-signal-${path.basename(target)}.txt`);
		const holderPidFile = path.join(TEST_ROOT, `quarantine-holder-${path.basename(target)}.pid`);
		try {
			const result = runScriptSync(scriptPath("quarantine-child.mjs", QUARANTINE_CHILD_SCRIPT), {
				LH_DATA_DIR: target,
				LH_TARGET_DIR: target,
				LH_ARCHIVE: getIncomingArchive(),
				LH_SIGNAL_FILE: signalFile,
				LH_HOLDER_PID_FILE: holderPidFile,
				LH_HOLD_SCRIPT: scriptPath("hold-lock.ps1", HOLD_LOCK_PS1),
				LH_REPO_ROOT: REPO_ROOT,
			});
			assert.equal(result.ok, false);
			assert.match(String(result.error), /forced post-DB-swap failure|EPERM|EBUSY|Permission denied/i);
			const health = result.health as Record<string, unknown>;
			assert.equal(health.ok, false);
			assert.equal(health.status, 503);
			assert.equal(health.retryable, false);
			assert.equal(health.code, "PROFILE_QUARANTINED");
			const httpHealth = result.httpHealth as { status: number; body: Record<string, unknown> };
			assert.equal(httpHealth.status, 503);
			assert.equal(httpHealth.body.ok, false);
			assert.equal(httpHealth.body.retryable, false);
			assert.equal(httpHealth.body.code, "PROFILE_QUARANTINED");
			const dbError = result.dbError as Record<string, unknown>;
			assert.equal(dbError.code, "PROFILE_QUARANTINED");
			assert.equal(dbError.retryable, false);
			assert.equal(dbError.status, 503);

			const rollbackDir = findRollbackDir(target);
			assert.equal(fs.existsSync(path.join(rollbackDir, ".replace-journal.json")), true, "failed rollback must keep the journal");
			assert.equal(fs.existsSync(path.join(rollbackDir, "learnharness.db")), true, "rollback originals must remain");
			console.log(`[M0-07-T7 quarantine] health=${String(health.code)} retryable=${String(health.retryable)} journalKept=true`);
		} finally {
			killHolderFromPidFile(holderPidFile);
			await delay(500);
			closeAndReleaseProfile(target);
			try {
				fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
			} catch {
				/* holder may need a moment to release the Windows handle */
			}
		}
	});
});

describe("M0-07-T7 block 4: M0-Gate latency and streaming budgets", () => {
	it("keeps live SQLite chat/evidence/goal/exam-sim writes below 25 ms", { timeout: 180_000 }, () => {
		const boot = bootstrapOk(MAIN_DATA_DIR);
		try {
			const results = {
				chat: measureWrites("chat", (index) => {
					stores.chatStore.createChat(`Perf Chat ${index}`, undefined, undefined, true);
				}),
				evidence: measureWrites("evidence", (index) => {
					stores.learnerStore.appendEvidence(
						makeEvidence(`ev_perf_${index}`, `perf-chat:${index}`),
					);
				}),
				goal: measureWrites("goal", (index) => {
					stores.goalsStore.saveGoal(makeGoal(`goal_perf_${index}`));
				}),
				examSim: measureWrites("exam-sim", (index) => {
					stores.examSimStore.saveSimulation(makeSimulation(`sim_perf_${index}`));
				}),
			};
			for (const [label, value] of Object.entries(results)) {
				assert.ok(value.p95 < 25, `${label} p95 ${value.p95.toFixed(2)}ms must stay below 25ms`);
			}
		} finally {
			closeAppDb(MAIN_DATA_DIR);
			boot.lease.release();
			closeAndReleaseProfile(MAIN_DATA_DIR);
		}
	});

	it("streams a multi-megabyte archive and restore with bounded RSS, then cancels cleanly", { timeout: 300_000 }, async () => {
		const dir = makeProfileDir("stream-profile");
		const boot = bootstrapOk(dir);
		try {
		const attachmentBytes = STREAM_PAYLOAD_BYTES;
		const attachmentHash = createHash("sha256");
		const attachmentTarget = path.join(dir, "attachments", ".pending");
		fs.mkdirSync(path.dirname(attachmentTarget), { recursive: true });
		const fd = fs.openSync(attachmentTarget, "w");
		try {
			for (let written = 0; written < attachmentBytes; written += 1024 * 1024) {
				const chunk = randomBytes(Math.min(1024 * 1024, attachmentBytes - written));
				fs.writeSync(fd, chunk);
				attachmentHash.update(chunk);
			}
		} finally {
			fs.closeSync(fd);
		}
		const attachmentId = attachmentHash.digest("hex");
		const finalAttachmentPath = path.join(dir, "attachments", attachmentId, "blob.bin");
		fs.mkdirSync(path.dirname(finalAttachmentPath), { recursive: true });
		fs.renameSync(attachmentTarget, finalAttachmentPath);
		insertFixtureChat(getAppDb(dir), "chat_stream_base", "Stream Base Chat");
		closeAppDb(dir);

		const meta = createBackupSnapshotV2({ dataDir: dir, reason: "manual", label: "streaming budget" });
		const archivePath = path.join(dir, ".backups", `${meta.id}.tar.gz`);
		const archiveBytes = fs.statSync(archivePath).size;
		assert.ok(archiveBytes >= STREAM_PAYLOAD_BYTES, "archive must include the multi-megabyte attachment");
		console.log(`[M0-07-T7 stream] archive=${(archiveBytes / (1024 * 1024)).toFixed(2)} MiB attachment=${(attachmentBytes / (1024 * 1024)).toFixed(2)} MiB`);

		insertFixtureChat(getAppDb(dir), "chat_stream_drift", "Stream Drift Chat");
		closeAppDb(dir);

		// Streaming download: bounded RSS, complete consumption.
		const { openBackupArchiveStreamV2, deleteBackupSnapshotV2, restoreBackupSnapshotV2Async } = await import(
			"../src/server/backups-v2.ts"
		);
		const opened = await openBackupArchiveStreamV2(meta.id, dir);
		assert.ok(opened, "streamed archive must exist");
		const baseRss = process.memoryUsage().rss;
		let peakRss = baseRss;
		const rssTimer = setInterval(() => {
			peakRss = Math.max(peakRss, process.memoryUsage().rss);
		}, 10);
		let streamed = 0;
		try {
			const reader = opened.stream.getReader();
			for (;;) {
				const next = await reader.read();
				if (next.done) break;
				streamed += next.value.byteLength;
				peakRss = Math.max(peakRss, process.memoryUsage().rss);
			}
		} finally {
			clearInterval(rssTimer);
		}
		assert.equal(streamed, opened.sizeBytes);
		assert.equal(streamed, archiveBytes);
		const downloadDelta = peakRss - baseRss;
		console.log(
			`[M0-07-T7 stream] download peak RSS delta=${(downloadDelta / (1024 * 1024)).toFixed(2)} MiB (archive ${(archiveBytes / (1024 * 1024)).toFixed(2)} MiB)`,
		);
		assert.ok(downloadDelta < archiveBytes * 0.75, `streaming download RSS delta ${downloadDelta} must stay well below archive size ${archiveBytes}`);

		// Cancellation: close the OS handle immediately and keep snapshot management usable.
		const cancelled = await openBackupArchiveStreamV2(meta.id, dir);
		assert.ok(cancelled);
		const cancelReader = cancelled.stream.getReader();
		const firstChunk = await cancelReader.read();
		assert.equal(firstChunk.done, false);
		await cancelReader.cancel();
		const deleted = await deleteBackupSnapshotV2(meta.id, dir);
		assert.equal(deleted, true, "cancelled stream must release its Windows file handle");
		assert.equal(fs.existsSync(archivePath), false);

		// Restore sample: re-create the archive, add post-snapshot drift, then measure streaming extraction/swap.
		const restoreMeta = createBackupSnapshotV2({ dataDir: dir, reason: "manual", label: "restore streaming budget" });
		const restoreArchive = path.join(dir, ".backups", `${restoreMeta.id}.tar.gz`);
		const restoreBytes = fs.statSync(restoreArchive).size;
		insertFixtureChat(getAppDb(dir), "chat_stream_post_snapshot", "Stream Post Snapshot Drift");
		closeAppDb(dir);
		const restoreBase = process.memoryUsage().rss;
		let restorePeak = restoreBase;
		const restoreTimer = setInterval(() => {
			restorePeak = Math.max(restorePeak, process.memoryUsage().rss);
		}, 10);
		let restoreResult;
		try {
			restoreResult = await restoreBackupSnapshotV2Async({ id: restoreMeta.id, mode: "replace", dryRun: false, dataDir: dir });
		} finally {
			clearInterval(restoreTimer);
		}
		assert.equal(restoreResult.dryRun, false);
		assert.equal(restoreResult.mode, "replace");
		const restoreDelta = restorePeak - restoreBase;
		console.log(
			`[M0-07-T7 stream] restore peak RSS delta=${(restoreDelta / (1024 * 1024)).toFixed(2)} MiB (archive ${(restoreBytes / (1024 * 1024)).toFixed(2)} MiB)`,
		);
		assert.ok(restoreDelta < restoreBytes, `restore RSS delta ${restoreDelta} must stay below archive size ${restoreBytes}`);
		assert.equal(fs.existsSync(finalAttachmentPath), true, "restore must materialize the streamed attachment");
		assert.equal(fs.statSync(finalAttachmentPath).size, attachmentBytes);
		const titles = (getAppDb(dir).prepare("SELECT title FROM chats ORDER BY title").all() as Array<{ title: string }>).map(
			(row) => row.title,
		);
		closeAppDb(dir);
		assert.deepEqual(titles, ["Stream Base Chat", "Stream Drift Chat"]);
		assert.equal(await deleteBackupSnapshotV2(restoreMeta.id, dir), true);
		} finally {
			closeAppDb(dir);
			boot.lease.release();
			closeAndReleaseProfile(dir);
		}
	});
});
