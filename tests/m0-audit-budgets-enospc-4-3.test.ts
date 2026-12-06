import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * T12 / 4.3+3.10 multiprocess acceptance:
 *  - real 150 MiB + 150 MiB SQLite cores: >256 MiB merge rejected before activation
 *  - real ~220 MiB merged core: accepted and still safely backupable
 *  - real ~1.86 GiB profile (100 MiB core DB + 72 x 25 MiB Study Library):
 *    export / replace / merge in separate child processes with external disk measurement
 *  - cross-process ENOSPC fault injection before and inside the journaled swap window,
 *    plus a hard crash in the swap window and a fresh-process recovery.
 *
 * Every profile lives in a fresh os.tmpdir() directory. LH_DATA_DIR is redirected to a
 * throw-away safety directory BEFORE production modules are loaded, so a missing explicit
 * dataDir can never reach a real user profile.
 */

const MIB = 1024 * 1024;
const MAX_CORE_BYTES = 256 * MIB;
const RSS_CAP_MIB = 640;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEMP_ROOT = path.resolve(os.tmpdir());
const TEST_PREFIX = "lh-t12-mp-";

const tempDirs: string[] = [];

function assertInsideTempRoot(dir: string): void {
	const rel = path.relative(TEMP_ROOT, path.resolve(dir));
	assert.ok(rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel), `refusing to use non-temp path: ${dir}`);
}

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(TEMP_ROOT, prefix));
	assertInsideTempRoot(dir);
	tempDirs.push(dir);
	return dir;
}

const bootstrappedDirs = new Set<string>();

function ensureProfileBootstrapped(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) result.lease.release();
	bootstrappedDirs.add(dir);
}

// Redirect any accidental default-profile access into a disposable directory before importing
// production modules. All real calls below still pass an explicit dataDir.
const PARENT_SAFETY_DIR = fs.mkdtempSync(path.join(TEMP_ROOT, `${TEST_PREFIX}parent-safety-`));
tempDirs.push(PARENT_SAFETY_DIR);
process.env.LH_DATA_DIR = PARENT_SAFETY_DIR;

const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { closeAllAppDbs, closeAppDb, resolveAppDbPath, verifyDbIntegrity, withAppTransaction } = await import(
	"../src/store/sqlite/db.ts"
);
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { CURRENT_SETTINGS_VERSION } = await import("../src/core/settings.ts");

interface ProfileState {
	dbIntegrity: boolean;
	dbBytes: number;
	chats: Array<{ id: string; title: string }>;
	messages: Array<{ chatId: string; bytes: number; sha256: string }>;
	settingsSha256: string | null;
	attachments: Array<{ rel: string; sha256: string }>;
	library: Array<{ rel: string; sha256: string }>;
	restoreLeftovers: string[];
	backupTempFiles: string[];
}

interface LogicalProfileState {
	chats: ProfileState["chats"];
	messages: ProfileState["messages"];
	settingsSha256: string | null;
	attachments: ProfileState["attachments"];
	library: ProfileState["library"];
	dbIntegrity: boolean;
}

interface ChildConfig {
	op: "export" | "import" | "backup" | "recover-restore";
	repo: string;
	dataDir: string;
	source?: string;
	mode?: "merge" | "replace";
	restoreMode?: "merge" | "replace";
	dryRun?: boolean;
	includeLibrary?: boolean;
	reason?: string;
	inject?:
		| "export-write"
		| "extract-write"
		| "statfs-zero"
		| "journal-db-swapped"
		| "after-db-swap"
		| "crash-after-db-swap";
}

interface SnapshotCountsLite {
	coreBytes?: number;
	libraryBytes?: number;
	libraryFiles?: number;
	chats?: number;
	[key: string]: unknown;
}

interface SnapshotLite {
	id?: string;
	sizeBytes?: number;
	counts?: SnapshotCountsLite;
	includesLibrary?: boolean;
}

interface PreviewLite {
	mode?: string;
	dryRun?: boolean;
	chatsCreated?: number;
	chatsUpdated?: number;
	counts?: SnapshotCountsLite;
	bytesWritten?: number;
	safetyBackup?: SnapshotLite;
	[key: string]: unknown;
}

interface ChildErrorLite {
	name?: string;
	code?: string | null;
	message?: string;
	injectionEvidence?: Record<string, unknown> | null;
}

interface ChildResult {
	ok: boolean;
	op?: string;
	error?: ChildErrorLite;
	durationMs?: number;
	maxRssMiB?: number;
	peakIntervalRssMiB?: number;
	peakRssMiB?: number;
	snapshot?: SnapshotLite;
	archivePath?: string;
	archiveBytes?: number;
	preview?: PreviewLite;
	injectionEvidence?: Record<string, unknown> | null;
	recovered?: ProfileState;
	afterRestore?: ProfileState;
	recoveryLeftovers?: string[];
	backupTempsAfterRecovery?: string[];
	afterRestoreLeftovers?: string[];
	afterRestoreBackupTemps?: string[];
	restore?: { ok: boolean; error?: ChildErrorLite; preview?: PreviewLite };
}

interface ChildRun {
	code: number | null;
	signal: NodeJS.Signals | null;
	stdout: string;
	stderr: string;
	result: ChildResult | null;
	timedOut: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Files, hashes and fixtures
// ─────────────────────────────────────────────────────────────────────────────────────────────

function hashFile(filePath: string): string {
	const hash = createHash("sha256");
	const buffer = Buffer.allocUnsafe(MIB);
	const fd = fs.openSync(filePath, "r");
	try {
		for (;;) {
			const count = fs.readSync(fd, buffer, 0, buffer.length, null);
			if (count <= 0) break;
			hash.update(count === buffer.length ? buffer : buffer.subarray(0, count));
		}
	} finally {
		fs.closeSync(fd);
	}
	return hash.digest("hex");
}

function sha256Text(text: string): string {
	return createHash("sha256").update(text, "utf8").digest("hex");
}

function writeDeterministicPdf(filePath: string, sizeBytes: number, seed: number): string {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const header = Buffer.from(`%PDF-1.4\n%file-${seed}\n`, "ascii");
	assert.ok(sizeBytes > header.length, "PDF fixture must be larger than its header");
	const block = Buffer.alloc(4 * MIB, 0x41);
	const hash = createHash("sha256");
	const fd = fs.openSync(filePath, "w");
	try {
		fs.writeSync(fd, header);
		hash.update(header);
		let remaining = sizeBytes - header.length;
		let sequence = 0;
		while (remaining > 0) {
			const take = Math.min(block.length, remaining);
			// Every 4 MiB block carries its own deterministic identity, keeping all 72 files distinct.
			block.writeUInt32LE((seed * 1_000_000 + sequence) >>> 0, 0);
			block.writeUInt32LE(seed >>> 0, 4);
			const slice = take === block.length ? block : block.subarray(0, take);
			fs.writeSync(fd, slice);
			hash.update(slice);
			remaining -= take;
			sequence++;
		}
	} finally {
		fs.closeSync(fd);
	}
	return hash.digest("hex");
}

function walkFileHashes(rootDir: string): Array<{ rel: string; sha256: string }> {
	const out: Array<{ rel: string; sha256: string }> = [];
	const visit = (dir: string, relBase: string): void => {
		if (!fs.existsSync(dir)) return;
		const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			if (entry.isSymbolicLink()) continue;
			const abs = path.join(dir, entry.name);
			const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
			if (entry.isDirectory()) visit(abs, rel);
			else if (entry.isFile()) out.push({ rel, sha256: hashFile(abs) });
		}
	};
	visit(rootDir, "");
	return out;
}

function readDirNames(dir: string): string[] {
	try {
		return fs.readdirSync(dir).sort();
	} catch {
		return [];
	}
}

function inspectProfileState(dataDir: string): ProfileState {
	const dbPath = resolveAppDbPath(dataDir);
	const integrity = verifyDbIntegrity(dbPath);
	const chats: ProfileState["chats"] = [];
	const messages: ProfileState["messages"] = [];
	let dbBytes = 0;
	if (fs.existsSync(dbPath)) {
		dbBytes = fs.statSync(dbPath).size;
		const db = new DatabaseSync(dbPath, { readOnly: true });
		try {
			const chatRows = db.prepare("SELECT id, title FROM chats ORDER BY id").all() as Array<{
				id: unknown;
				title: unknown;
			}>;
			for (const row of chatRows) chats.push({ id: String(row.id), title: String(row.title) });
			const messageRows = db.prepare("SELECT chat_id, messages_json FROM chat_messages ORDER BY chat_id").all() as Array<{
				chat_id: unknown;
				messages_json: unknown;
			}>;
			for (const row of messageRows) {
				const text = String(row.messages_json);
				messages.push({
					chatId: String(row.chat_id),
					bytes: Buffer.byteLength(text, "utf8"),
					sha256: sha256Text(text),
				});
			}
		} finally {
			db.close();
		}
	}
	const settingsPath = path.join(dataDir, "settings.json");
	return {
		dbIntegrity: integrity.ok,
		dbBytes,
		chats,
		messages,
		settingsSha256: fs.existsSync(settingsPath) ? hashFile(settingsPath) : null,
		attachments: walkFileHashes(path.join(dataDir, "attachments")),
		library: walkFileHashes(path.join(dataDir, "library", "files")),
		restoreLeftovers: readDirNames(dataDir).filter((name) => name.startsWith(".restore-")),
		backupTempFiles: readDirNames(path.join(dataDir, ".backups")).filter(
			(name) => name.startsWith(".snapshot-") || name.includes(".tmp-"),
		),
	};
}

function logicalState(state: ProfileState): LogicalProfileState {
	return {
		chats: state.chats,
		messages: state.messages,
		settingsSha256: state.settingsSha256,
		attachments: state.attachments,
		library: state.library,
		dbIntegrity: state.dbIntegrity,
	};
}

function assertLogicalStateEquals(actual: ProfileState, expected: ProfileState, context: string): void {
	assert.deepEqual(logicalState(actual), logicalState(expected), context);
}

function mergeLogicalStates(target: ProfileState, source: ProfileState): ProfileState {
	const mergeBy = <T, K extends string>(left: T[], right: T[], key: (value: T) => K): T[] => {
		const map = new Map<K, T>();
		for (const item of left) map.set(key(item), item);
		for (const item of right) map.set(key(item), item);
		return [...map.values()].sort((a, b) => key(a).localeCompare(key(b)));
	};
	return {
		dbIntegrity: target.dbIntegrity && source.dbIntegrity,
		dbBytes: 0,
		chats: mergeBy(target.chats, source.chats, (item) => item.id),
		messages: mergeBy(target.messages, source.messages, (item) => item.chatId),
		settingsSha256: target.settingsSha256,
		attachments: mergeBy(target.attachments, source.attachments, (item) => item.rel),
		library: mergeBy(target.library, source.library, (item) => item.rel),
		restoreLeftovers: [],
		backupTempFiles: [],
	};
}

function writeCanonicalSettings(dataDir: string, marker: string): void {
	const text = `${JSON.stringify({ version: CURRENT_SETTINGS_VERSION, marker }, null, "\t")}\n`;
	fs.writeFileSync(path.join(dataDir, "settings.json"), text, "utf8");
}

function buildBigChatProfile(
	dataDir: string,
	label: string,
	totalMiB: number,
	chunkMiB: number,
): { chatIds: string[]; state: ProfileState } {
	fs.mkdirSync(dataDir, { recursive: true });
	ensureProfileBootstrapped(dataDir);
	const store = createSqliteChatStore(dataDir);
	const count = Math.ceil(totalMiB / chunkMiB);
	const chatIds: string[] = [];
	for (let index = 0; index < count; index++) {
		chatIds.push(store.createChat(`Chat ${label} ${String(index).padStart(3, "0")}`).id);
	}
	const unit = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".repeat(16 * 1024);
	withAppTransaction((db) => {
		const updateMessages = db.prepare("UPDATE chat_messages SET messages_json = ? WHERE chat_id = ?");
		const updateChat = db.prepare("UPDATE chats SET message_count = 1 WHERE id = ?");
		for (let index = 0; index < chatIds.length; index++) {
			const chunkBytes = index === chatIds.length - 1 ? totalMiB - chunkMiB * (chatIds.length - 1) : chunkMiB;
			const marker = `${label}-${index}`;
			const head = "BEGIN-";
			const tail = `-END-${marker}-`;
			const fillerBytes = Math.max(0, chunkBytes * MIB - head.length - marker.length - tail.length);
			const content =
				head + marker + unit.repeat(Math.ceil(fillerBytes / unit.length)).slice(0, fillerBytes) + tail;
			const messagesJson = `[{"id":"msg_${marker}","role":"user","content":"${content}","timestamp":1735689600000}]`;
			updateMessages.run(messagesJson, chatIds[index]!);
			updateChat.run(chatIds[index]!);
		}
	}, dataDir);
	closeAppDb(dataDir);
	writeCanonicalSettings(dataDir, label);
	return { chatIds, state: inspectProfileState(dataDir) };
}

interface LibraryFileSpec {
	name: string;
	sizeBytes: number;
	seed: number;
}

interface LibraryCatalogEntryLite {
	id: string;
	kind: "file" | "folder";
	parentId: string | null;
	name: string;
	relPath: string;
	createdAt: string;
	updatedAt: string;
	sha256?: string;
	sizeBytes?: number;
	mimeType?: string;
	attachmentKind?: string;
	[key: string]: unknown;
}

function libraryEntryId(label: string, index: number): string {
	const safe = label.replace(/[^A-Za-z0-9]/g, "").slice(0, 16) || "T12";
	return `lib_f_${safe}${String(index).padStart(6, "0")}`;
}

function writeLibraryCatalog(
	dataDir: string,
	entries: LibraryCatalogEntryLite[],
): void {
	const updatedAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
	const normalized = entries.map((entry) => ({ ...entry, updatedAt: entry.updatedAt || updatedAt }));
	const catalog = { version: 1, updatedAt, entries: normalized };
	fs.mkdirSync(path.join(dataDir, "library"), { recursive: true });
	fs.writeFileSync(
		path.join(dataDir, "library", "catalog.json"),
		`${JSON.stringify(catalog, null, "\t")}\n`,
		"utf8",
	);
}

function buildLibraryFixture(
	dataDir: string,
	label: string,
	specs: LibraryFileSpec[],
): Array<{ rel: string; sha256: string }> {
	const filesDir = path.join(dataDir, "library", "files");
	fs.mkdirSync(filesDir, { recursive: true });
	const createdAt = new Date().toISOString();
	const updatedAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
	const entries: LibraryCatalogEntryLite[] = [];
	const expected: Array<{ rel: string; sha256: string }> = [];
	for (let index = 0; index < specs.length; index++) {
		const spec = specs[index]!;
		const sha256 = writeDeterministicPdf(path.join(filesDir, spec.name), spec.sizeBytes, spec.seed);
		entries.push({
			id: libraryEntryId(label, index),
			kind: "file",
			parentId: null,
			name: spec.name,
			relPath: spec.name,
			createdAt,
			updatedAt,
			sha256,
			sizeBytes: spec.sizeBytes,
			mimeType: "application/pdf",
			attachmentKind: "pdf",
		});
		expected.push({ rel: spec.name, sha256 });
	}
	writeLibraryCatalog(dataDir, entries);
	return expected;
}

function addLibraryFixtureFile(dataDir: string, label: string, index: number, spec: LibraryFileSpec): { rel: string; sha256: string } {
	const catalogPath = path.join(dataDir, "library", "catalog.json");
	const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8")) as {
		version: 1;
		updatedAt: string;
		entries: LibraryCatalogEntryLite[];
	};
	const sha256 = writeDeterministicPdf(path.join(dataDir, "library", "files", spec.name), spec.sizeBytes, spec.seed);
	const createdAt = new Date().toISOString();
	catalog.entries.push({
		id: libraryEntryId(label, index),
		kind: "file",
		parentId: null,
		name: spec.name,
		relPath: spec.name,
		createdAt,
		updatedAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
		sha256,
		sizeBytes: spec.sizeBytes,
		mimeType: "application/pdf",
		attachmentKind: "pdf",
	});
	writeLibraryCatalog(dataDir, catalog.entries);
	return { rel: spec.name, sha256 };
}

function seedAttachmentPdf(dataDir: string, filename: string, sizeBytes: number, seed: number): string {
	const tmpFile = path.join(dataDir, `.seed-attachment-${seed}-${filename}`);
	const id = writeDeterministicPdf(tmpFile, sizeBytes, seed);
	const attachmentDir = path.join(dataDir, "attachments", id);
	fs.mkdirSync(attachmentDir, { recursive: true });
	fs.renameSync(tmpFile, path.join(attachmentDir, filename));
	fs.writeFileSync(
		path.join(dataDir, "attachments", `${id}.meta.json`),
		`${JSON.stringify(
			{
				id,
				filename,
				mimeType: "application/pdf",
				sizeBytes,
				createdAt: "2026-12-06T12:00:00.000Z",
			},
			null,
			"\t",
		)}\n`,
		"utf8",
	);
	return id;
}

function seedSmallProfile(dataDir: string, label: string): { chatId: string; attId: string; state: ProfileState } {
	fs.mkdirSync(dataDir, { recursive: true });
	ensureProfileBootstrapped(dataDir);
	const store = createSqliteChatStore(dataDir);
	const chat = store.createChat(`Chat ${label}`);
	const attId = seedAttachmentPdf(dataDir, `${label}-attachment.pdf`, 2 * MIB, label.charCodeAt(0));
	store.saveMessages(chat.id, [
		{
			id: `msg_${label}`,
			role: "user",
			content: `See /api/attachments/${attId}`,
			timestamp: Date.parse("2026-12-06T12:00:00.000Z"),
		},
	]);
	closeAppDb(dataDir);
	writeCanonicalSettings(dataDir, label);
	buildLibraryFixture(dataDir, label, [
		{ name: `${label}-library.pdf`, sizeBytes: 2 * MIB, seed: label.charCodeAt(0) + 31 },
	]);
	return { chatId: chat.id, attId, state: inspectProfileState(dataDir) };
}

function listBackupFileHashes(dataDir: string): Array<{ rel: string; sha256: string }> {
	const backupsDir = path.join(dataDir, ".backups");
	if (!fs.existsSync(backupsDir)) return [];
	const out: Array<{ rel: string; sha256: string }> = [];
	for (const entry of fs.readdirSync(backupsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.isFile()) continue;
		if (entry.name.startsWith(".snapshot-") || entry.name.includes(".tmp-")) continue;
		out.push({ rel: entry.name, sha256: hashFile(path.join(backupsDir, entry.name)) });
	}
	return out;
}

function assertNoRestoreLeftovers(dataDir: string, context: string): void {
	const leftovers = readDirNames(dataDir).filter((name) => name.startsWith(".restore-"));
	assert.deepEqual(leftovers, [], `${context}: zero .restore-* leftovers`);
}

function assertNoBackupTemps(dataDir: string, context: string): void {
	const temps = readDirNames(path.join(dataDir, ".backups")).filter(
		(name) => name.startsWith(".snapshot-") || name.includes(".tmp-"),
	);
	assert.deepEqual(temps, [], `${context}: zero .backups temp files`);
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Disk measurement
// ─────────────────────────────────────────────────────────────────────────────────────────────

function measureDirBytes(dir: string): number {
	let total = 0;
	const visit = (current: string): void => {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(current, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.isSymbolicLink()) continue;
			const abs = path.join(current, entry.name);
			if (entry.isDirectory()) visit(abs);
			else if (entry.isFile()) {
				try {
					total += fs.statSync(abs).size;
				} catch {
					/* file vanished while sampling */
				}
			}
		}
	};
	visit(dir);
	return total;
}

function measureLogicalProfileBytes(dir: string): number {
	let total = 0;
	const excludedTop = new Set([".backups", ".profile.lock"]);
	const visit = (current: string, top: boolean): void => {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(current, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.isSymbolicLink()) continue;
			if (top && (excludedTop.has(entry.name) || entry.name.startsWith(".restore-"))) continue;
			if (entry.name.endsWith("-wal") || entry.name.endsWith("-shm") || entry.name.endsWith("-journal")) continue;
			const abs = path.join(current, entry.name);
			if (entry.isDirectory()) visit(abs, false);
			else if (entry.isFile()) {
				try {
					total += fs.statSync(abs).size;
				} catch {
					/* file vanished while measuring */
				}
			}
		}
	};
	visit(dir, true);
	return total;
}

interface DiskSampling {
	stop(): { peakBytes: number; finalBytes: number };
}

function startDiskSampling(dir: string): DiskSampling {
	let peakBytes = measureDirBytes(dir);
	const timer = setInterval(() => {
		const bytes = measureDirBytes(dir);
		if (bytes > peakBytes) peakBytes = bytes;
	}, 250);
	return {
		stop() {
			clearInterval(timer);
			const finalBytes = measureDirBytes(dir);
			return { peakBytes: Math.max(peakBytes, finalBytes), finalBytes };
		},
	};
}

async function runMeasured(
	config: ChildConfig,
	dir: string,
	timeoutMs: number,
): Promise<{ run: ChildRun; disk: { peakBytes: number; finalBytes: number } }> {
	const sampling = startDiskSampling(dir);
	try {
		const run = await runChild(config, timeoutMs);
		return { run, disk: sampling.stop() };
	} catch (err) {
		sampling.stop();
		throw err;
	}
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Child-process driver
// ─────────────────────────────────────────────────────────────────────────────────────────────

const CHILD_DRIVER_SOURCE = String.raw`
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

let cfg = {};
try { cfg = JSON.parse(process.env.T12_CHILD_CONFIG || "{}"); } catch { cfg = {}; }
const repo = String(cfg.repo || "");
const MiB = 1024 * 1024;
const startMs = Date.now();
let peakIntervalRssBytes = 0;
const rssTimer = setInterval(function () {
	const rss = process.memoryUsage().rss;
	if (rss > peakIntervalRssBytes) peakIntervalRssBytes = rss;
}, 50);
let injectionEvidence = null;

function maxRssBytes() {
	const raw = Number(process.resourceUsage().maxRSS) || 0;
	return process.platform === "darwin" ? raw : raw * 1024;
}

function metrics() {
	const maxRssMiB = maxRssBytes() / MiB;
	const peakIntervalRssMiB = peakIntervalRssBytes / MiB;
	return {
		durationMs: Date.now() - startMs,
		maxRssMiB: maxRssMiB,
		peakIntervalRssMiB: peakIntervalRssMiB,
		peakRssMiB: Math.max(maxRssMiB, peakIntervalRssMiB),
	};
}

function enospc(syscall) {
	const err = new Error("ENOSPC: no space left on device, " + syscall);
	err.code = "ENOSPC";
	err.errno = -28;
	err.syscall = syscall;
	return err;
}

function errInfo(err) {
	return {
		name: err && err.name ? String(err.name) : "Error",
		code: err && err.code ? String(err.code) : null,
		message: err && err.message ? String(err.message) : String(err),
	};
}

function walk(dir, relBase, out) {
	if (!fs.existsSync(dir)) return;
	const entries = fs.readdirSync(dir, { withFileTypes: true }).sort(function (a, b) { return a.name.localeCompare(b.name); });
	for (const entry of entries) {
		if (entry.isSymbolicLink()) continue;
		const abs = path.join(dir, entry.name);
		const rel = relBase ? relBase + "/" + entry.name : entry.name;
		if (entry.isDirectory()) walk(abs, rel, out);
		else if (entry.isFile()) out.push({ abs: abs, rel: rel });
	}
}

function hashFile(file) {
	const hash = createHash("sha256");
	const fd = fs.openSync(file, "r");
	const buf = Buffer.allocUnsafe(MiB);
	try {
		for (;;) {
			const n = fs.readSync(fd, buf, 0, buf.length, null);
			if (n <= 0) break;
			hash.update(n === buf.length ? buf : buf.subarray(0, n));
		}
	} finally { fs.closeSync(fd); }
	return hash.digest("hex");
}

function sha256Text(text) {
	return createHash("sha256").update(text, "utf8").digest("hex");
}

async function inspectState(dataDir) {
	const dbMod = await import(pathToFileURL(path.join(repo, "src/store/sqlite/db.ts")).href);
	const { DatabaseSync } = await import("node:sqlite");
	const dbPath = dbMod.resolveAppDbPath(dataDir);
	const integrity = dbMod.verifyDbIntegrity(dbPath);
	const chats = [];
	const messages = [];
	let dbBytes = 0;
	if (fs.existsSync(dbPath)) {
		dbBytes = fs.statSync(dbPath).size;
		const db = new DatabaseSync(dbPath, { readOnly: true });
		try {
			const chatRows = db.prepare("SELECT id, title FROM chats ORDER BY id").all();
			for (const row of chatRows) chats.push({ id: String(row.id), title: String(row.title) });
			const msgRows = db.prepare("SELECT chat_id, messages_json FROM chat_messages ORDER BY chat_id").all();
			for (const row of msgRows) {
				const text = String(row.messages_json);
				messages.push({ chatId: String(row.chat_id), bytes: Buffer.byteLength(text, "utf8"), sha256: sha256Text(text) });
			}
		} finally { db.close(); }
	}
	const settingsPath = path.join(dataDir, "settings.json");
	const settingsSha256 = fs.existsSync(settingsPath) ? hashFile(settingsPath) : null;
	const attachments = [];
	const library = [];
	walk(path.join(dataDir, "attachments"), "", attachments);
	walk(path.join(dataDir, "library", "files"), "", library);
	const readdir = function (dir) {
		try { return fs.readdirSync(dir).sort(); } catch { return []; }
	};
	return {
		dbIntegrity: Boolean(integrity.ok),
		dbBytes: dbBytes,
		chats: chats,
		messages: messages,
		settingsSha256: settingsSha256,
		attachments: attachments.map(function (f) { return { rel: f.rel, sha256: hashFile(f.abs) }; }),
		library: library.map(function (f) { return { rel: f.rel, sha256: hashFile(f.abs) }; }),
		restoreLeftovers: readdir(dataDir).filter(function (n) { return n.indexOf(".restore-") === 0; }),
		backupTempFiles: readdir(path.join(dataDir, ".backups")).filter(function (n) {
			return n.indexOf(".snapshot-") === 0 || n.indexOf(".tmp-") >= 0;
		}),
	};
}

function rollbackInfo(dataDir) {
	const names = [];
	try {
		for (const name of fs.readdirSync(dataDir)) if (name.indexOf(".restore-rollback-") === 0) names.push(name);
	} catch { /* ignore */ }
	let dbPresent = false;
	let phase = null;
	for (const name of names) {
		const dir = path.join(dataDir, name);
		if (fs.existsSync(path.join(dir, "learnharness.db"))) dbPresent = true;
		const journalPath = path.join(dir, ".replace-journal.json");
		if (fs.existsSync(journalPath)) {
			try { phase = JSON.parse(fs.readFileSync(journalPath, "utf8")).phase || null; } catch { /* ignore */ }
		}
	}
	return { rollbackDirs: names, rollbackDbPresent: dbPresent, journalPhase: phase };
}

async function loadBackups() {
	return import(pathToFileURL(path.join(repo, "src/server/backups-v2.ts")).href);
}

function patchExtractWrite(dataDir) {
	const orig = fs.writeSync;
	fs.writeSync = function (...args) {
		if (typeof args[0] === "number" && args[0] > 2) {
			injectionEvidence = {
				extractWriteThrown: true,
				liveDbPresent: fs.existsSync(path.join(dataDir, "learnharness.db")),
			};
			throw enospc("write");
		}
		return orig.apply(fs, args);
	};
}

function patchStatfs() {
	let calls = 0;
	fs.statfsSync = function () {
		calls++;
		injectionEvidence = { statfsCalls: calls, statfsZeroed: true };
		return { type: 0, bsize: 4096, frsize: 4096, blocks: 1000, bfree: 0, bavail: 0, files: 0, ffree: 0 };
	};
}

function patchJournalWrite(dataDir) {
	const orig = fs.writeFileSync;
	let sawPreDbSwap = false;
	fs.writeFileSync = function (file, data, options) {
		if (typeof data === "string") {
			if (data.indexOf('"phase":"pre_db_swap"') >= 0) {
				sawPreDbSwap = true;
			} else if (sawPreDbSwap && data.indexOf('"phase":"db_swapped"') >= 0) {
				injectionEvidence = Object.assign({
					sawPreDbSwap: sawPreDbSwap,
					liveDbPresent: fs.existsSync(path.join(dataDir, "learnharness.db")),
				}, rollbackInfo(dataDir));
				throw enospc("write");
			}
		}
		return orig.call(fs, file, data, options);
	};
}

async function runExport() {
	const backups = await loadBackups();
	let injectArchiveWrite = false;
	if (cfg.inject === "export-write") {
		const orig = fs.writeSync;
		fs.writeSync = function (...args) {
			if (injectArchiveWrite && typeof args[0] === "number" && args[0] > 2) {
				injectionEvidence = { archiveWriteThrown: true, afterDbSnapshot: true };
				throw enospc("write");
			}
			return orig.apply(fs, args);
		};
	}
	const options = {
		dataDir: cfg.dataDir,
		reason: cfg.reason || "manual",
		includeLibrary: cfg.includeLibrary !== false,
	};
	if (cfg.inject === "export-write") {
		options.onAfterDbSnapshotForTest = function () {
			injectArchiveWrite = true;
			injectionEvidence = { afterDbSnapshot: true, archiveWriteThrown: false };
		};
	}
	const snapshot = await backups.createBackupSnapshotV2Async(options);
	const archivePath = path.join(cfg.dataDir, ".backups", snapshot.id + ".tar.gz");
	return Object.assign({
		ok: true,
		op: "export",
		snapshot: snapshot,
		archivePath: archivePath,
		archiveBytes: fs.statSync(archivePath).size,
		injectionEvidence: injectionEvidence,
	}, metrics());
}

async function runBackup() {
	const backups = await loadBackups();
	const snapshot = await backups.createBackupSnapshotV2Async({
		dataDir: cfg.dataDir,
		reason: cfg.reason || "pre-restore",
		includeLibrary: cfg.includeLibrary !== false,
	});
	const archivePath = path.join(cfg.dataDir, ".backups", snapshot.id + ".tar.gz");
	return Object.assign({
		ok: true,
		op: "backup",
		snapshot: snapshot,
		archivePath: archivePath,
		archiveBytes: fs.statSync(archivePath).size,
		injectionEvidence: injectionEvidence,
	}, metrics());
}

async function runImport() {
	const backups = await loadBackups();
	const dataDir = String(cfg.dataDir);
	const dbPath = path.join(dataDir, "learnharness.db");
	if (cfg.inject === "extract-write") patchExtractWrite(dataDir);
	if (cfg.inject === "statfs-zero") patchStatfs();
	if (cfg.inject === "journal-db-swapped") patchJournalWrite(dataDir);
	const options = {
		source: cfg.source,
		dataDir: dataDir,
		mode: cfg.mode || "merge",
		dryRun: Boolean(cfg.dryRun),
	};
	if (cfg.inject === "after-db-swap") {
		options.onAfterDbSwapForTest = function () {
			injectionEvidence = Object.assign({ liveDbPresent: fs.existsSync(dbPath) }, rollbackInfo(dataDir));
			throw enospc("rename");
		};
	}
	if (cfg.inject === "crash-after-db-swap") {
		options.onAfterDbSwapForTest = function () {
			injectionEvidence = Object.assign({ crashedAfterDbSwap: true, liveDbPresent: fs.existsSync(dbPath) }, rollbackInfo(dataDir));
			process.exit(1);
		};
	}
	const preview = await backups.importBackupArchiveV2Async(options);
	return Object.assign({
		ok: true,
		op: "import",
		preview: preview,
		mode: options.mode,
		dryRun: options.dryRun,
		injectionEvidence: injectionEvidence,
	}, metrics());
}

async function runRecoverRestore() {
	const backups = await loadBackups();
	backups.recoverInterruptedBackupRestoreV2(String(cfg.dataDir));
	const recovered = await inspectState(String(cfg.dataDir));
	const recoveryLeftovers = recovered.restoreLeftovers;
	const backupTempsAfterRecovery = recovered.backupTempFiles;
	let restore;
	try {
		const preview = await backups.importBackupArchiveV2Async({
			source: cfg.source,
			dataDir: cfg.dataDir,
			mode: cfg.restoreMode || "replace",
			dryRun: false,
		});
		restore = { ok: true, preview: preview };
	} catch (err) {
		restore = { ok: false, error: errInfo(err) };
	}
	const afterRestore = await inspectState(String(cfg.dataDir));
	return Object.assign({
		ok: true,
		op: "recover-restore",
		recovered: recovered,
		recoveryLeftovers: recoveryLeftovers,
		backupTempsAfterRecovery: backupTempsAfterRecovery,
		restore: restore,
		afterRestore: afterRestore,
		afterRestoreLeftovers: afterRestore.restoreLeftovers,
		afterRestoreBackupTemps: afterRestore.backupTempFiles,
		injectionEvidence: injectionEvidence,
	}, metrics());
}

async function ensureBootstrapped() {
	const bootMod = await import(pathToFileURL(path.join(repo, "src/server/profile-bootstrap.ts")).href);
	const boot = bootMod.bootstrapProfileStorage(String(cfg.dataDir));
	if (!boot.ok) throw new Error("bootstrap failed: " + boot.code + " " + boot.error);
}

async function run() {
	await ensureBootstrapped();
	if (cfg.op === "export") return runExport();
	if (cfg.op === "import") return runImport();
	if (cfg.op === "backup") return runBackup();
	if (cfg.op === "recover-restore") return runRecoverRestore();
	throw new Error("Unknown T12 child op: " + String(cfg.op));
}

try {
	const result = await run();
	console.log("T12_RESULT " + JSON.stringify(result));
} catch (err) {
	console.log("T12_RESULT " + JSON.stringify(Object.assign({
		ok: false,
		op: cfg.op,
		error: Object.assign(errInfo(err), { injectionEvidence: injectionEvidence }),
		injectionEvidence: injectionEvidence,
	}, metrics())));
} finally {
	clearInterval(rssTimer);
}
`;

let driverPath: string | null = null;

function ensureChildDriver(): string {
	if (driverPath) return driverPath;
	const dir = makeTempDir(`${TEST_PREFIX}driver-`);
	driverPath = path.join(dir, "t12-child-driver.mts");
	fs.writeFileSync(driverPath, CHILD_DRIVER_SOURCE, "utf8");
	return driverPath;
}

function parseChildResult(stdout: string): ChildResult | null {
	const lines = stdout.split(/\r?\n/).filter((line) => line.startsWith("T12_RESULT "));
	const last = lines.at(-1);
	if (!last) return null;
	try {
		return JSON.parse(last.slice("T12_RESULT ".length)) as ChildResult;
	} catch {
		return null;
	}
}

function runChild(config: ChildConfig, timeoutMs: number): Promise<ChildRun> {
	const driver = ensureChildDriver();
	return new Promise((resolve, reject) => {
		const nodeOptions = [process.env.NODE_OPTIONS ?? "", "--max-old-space-size=4096"]
			.filter((value) => value.length > 0)
			.join(" ");
		const child = spawn(process.execPath, ["--import", "tsx", driver], {
			cwd: REPO_ROOT,
			windowsHide: true,
			env: {
				...process.env,
				LH_DATA_DIR: config.dataDir,
				NODE_OPTIONS: nodeOptions,
				T12_CHILD_CONFIG: JSON.stringify(config),
			},
		});
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
		}, timeoutMs);
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.on("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.on("close", (code, signal) => {
			clearTimeout(timer);
			resolve({
				code,
				signal,
				stdout,
				stderr,
				result: parseChildResult(stdout),
				timedOut,
			});
		});
	});
}

function childMetricsOk(result: ChildResult, context: string): void {
	assert.ok(Number.isFinite(result.peakRssMiB), `${context}: child did not report peakRssMiB`);
	assert.ok(Number.isFinite(result.peakIntervalRssMiB), `${context}: child did not report peakIntervalRssMiB`);
	assert.ok(
		(result.peakRssMiB ?? Infinity) < RSS_CAP_MIB,
		`${context}: child OS peak RSS ${result.peakRssMiB?.toFixed(1)} MiB must stay below ${RSS_CAP_MIB} MiB`,
	);
	assert.ok(
		(result.peakIntervalRssMiB ?? Infinity) < RSS_CAP_MIB,
		`${context}: child interval RSS peak ${result.peakIntervalRssMiB?.toFixed(1)} MiB must stay below ${RSS_CAP_MIB} MiB`,
	);
}

function childFailureDiagnostics(run: ChildRun): string {
	return `exit=${String(run.code)} signal=${String(run.signal)} timedOut=${String(run.timedOut)}\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`;
}

function expectChildResult(run: ChildRun, context: string): ChildResult {
	assert.equal(run.timedOut, false, `${context}: child timed out\n${childFailureDiagnostics(run)}`);
	assert.equal(run.code, 0, `${context}: child must exit 0\n${childFailureDiagnostics(run)}`);
	assert.ok(run.result, `${context}: missing T12_RESULT\n${childFailureDiagnostics(run)}`);
	return run.result;
}

function expectChildOk(run: ChildRun, context: string): ChildResult {
	const result = expectChildResult(run, context);
	assert.equal(result.ok, true, `${context}: child failed: ${result.error?.message ?? "unknown"}`);
	childMetricsOk(result, context);
	return result;
}

function expectChildError(run: ChildRun, context: string): ChildResult {
	const result = expectChildResult(run, context);
	assert.equal(result.ok, false, `${context}: child unexpectedly succeeded`);
	childMetricsOk(result, context);
	return result;
}

function expectChildEnospc(run: ChildRun, context: string): ChildResult {
	const result = expectChildError(run, context);
	assert.equal(result.error?.code, "ENOSPC", `${context}: expected ENOSPC, got ${String(result.error?.code)} (${result.error?.message ?? ""})`);
	return result;
}

function expectChildRejected(run: ChildRun, pattern: RegExp, context: string): ChildResult {
	const result = expectChildError(run, context);
	assert.match(result.error?.message ?? "", pattern, `${context}: unexpected rejection message`);
	return result;
}

function expectCrash(run: ChildRun, context: string): void {
	assert.equal(run.timedOut, false, `${context}: child timed out\n${childFailureDiagnostics(run)}`);
	assert.notEqual(run.code, 0, `${context}: child must exit non-zero\n${childFailureDiagnostics(run)}`);
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Measurements
// ─────────────────────────────────────────────────────────────────────────────────────────────

function mib(bytes: number): number {
	return bytes / MIB;
}

function formatMeasurementLine(input: {
	op: string;
	profileMiB: number;
	archiveMiB: number;
	peakRssMiB: number;
	peakDiskMiB: number;
	finalDiskMiB: number;
	durationMs: number;
}): string {
	return `[T12 near-2GiB] op=${input.op} profileMiB=${input.profileMiB.toFixed(1)} archiveMiB=${input.archiveMiB.toFixed(
		2,
	)} peakRssMiB=${input.peakRssMiB.toFixed(1)} peakDiskMiB=${input.peakDiskMiB.toFixed(1)} finalDiskMiB=${input.finalDiskMiB.toFixed(
		1,
	)} durationMs=${Math.round(input.durationMs)}`;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Cleanup
// ─────────────────────────────────────────────────────────────────────────────────────────────

after(() => {
	try {
		closeAllAppDbs();
		releaseAllProfileLocks();
	} catch {
		/* ignore */
	}
	const failures: string[] = [];
	for (const dir of [...tempDirs].reverse()) {
		try {
			fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
		} catch (err) {
			failures.push(`${dir}: ${(err as Error).message}`);
		}
	}
	if (failures.length > 0) {
		throw new Error(`T12 temp cleanup failed:\n${failures.join("\n")}`);
	}
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 1) 256 MiB post-merge core cap with real SQLite cores
// ─────────────────────────────────────────────────────────────────────────────────────────────

describe("T12 multiprocess budgets and ENOSPC recovery", () => {
	it("1a: rejects >256 MiB merge (dry-run and live) built from two real ~150 MiB SQLite cores", async () => {
		const dirA = makeTempDir(`${TEST_PREFIX}cap-a-`);
		const dirB = makeTempDir(`${TEST_PREFIX}cap-b-`);
		const a = buildBigChatProfile(dirA, "A", 150, 5);
		buildBigChatProfile(dirB, "B", 150, 5);

		const aBefore = a.state;
		assert.ok(aBefore.dbBytes >= 145 * MIB && aBefore.dbBytes <= 155 * MIB, `A core must be ~150 MiB, got ${mib(aBefore.dbBytes).toFixed(2)} MiB`);
		assert.ok(aBefore.dbIntegrity, "A DB must be intact before merge");

		const exportB = expectChildOk(
			await runChild(
				{
					op: "export",
					repo: REPO_ROOT,
					dataDir: dirB,
					reason: "manual",
					includeLibrary: false,
				},
				180_000,
			),
			"export B",
		);
		const archiveB = exportB.archivePath;
		assert.ok(archiveB && fs.existsSync(archiveB), "B archive must be a real V2 archive on disk");
		assert.equal(exportB.snapshot?.includesLibrary, false, "B export must exclude library");
		assert.ok((exportB.snapshot?.counts?.coreBytes ?? 0) <= MAX_CORE_BYTES, "B export core must be <=256 MiB");
		console.log(
			`[T12 cap] op=1a profileADbMiB=${mib(aBefore.dbBytes).toFixed(2)} profileBDbMiB=${mib(
				inspectProfileState(dirB).dbBytes,
			).toFixed(2)} exportBCoreBytesMiB=${mib(exportB.snapshot?.counts?.coreBytes ?? 0).toFixed(2)}`,
		);

		for (const dryRun of [true, false]) {
			const rejected = expectChildRejected(
				await runChild(
					{
						op: "import",
						repo: REPO_ROOT,
						dataDir: dirA,
						source: archiveB,
						mode: "merge",
						dryRun,
					},
					240_000,
				),
				/256 MiB/i,
				`merge A<-B dryRun=${String(dryRun)}`,
			);
			assert.equal(rejected.preview, undefined, "rejected merge must not return a preview");
			assertLogicalStateEquals(inspectProfileState(dirA), aBefore, `merge A<-B dryRun=${String(dryRun)}: A unchanged`);
			assertNoRestoreLeftovers(dirA, `merge A<-B dryRun=${String(dryRun)}`);
			assertNoBackupTemps(dirA, `merge A<-B dryRun=${String(dryRun)}`);
		}
	});

	it("1b: accepts a real ~220 MiB SQLite merge and still creates a <=256 MiB safety backup", async () => {
		const dirC = makeTempDir(`${TEST_PREFIX}cap-c-`);
		const dirD = makeTempDir(`${TEST_PREFIX}cap-d-`);
		const c = buildBigChatProfile(dirC, "C", 110, 5);
		const d = buildBigChatProfile(dirD, "D", 110, 5);

		assert.ok(c.state.dbBytes >= 105 * MIB && c.state.dbBytes <= 115 * MIB, "C core must be ~110 MiB");
		assert.ok(d.state.dbBytes >= 105 * MIB && d.state.dbBytes <= 115 * MIB, "D core must be ~110 MiB");

		const exportD = expectChildOk(
			await runChild(
				{
					op: "export",
					repo: REPO_ROOT,
					dataDir: dirD,
					reason: "manual",
					includeLibrary: false,
				},
				180_000,
			),
			"export D",
		);
		const archiveD = exportD.archivePath;
		assert.ok(archiveD && fs.existsSync(archiveD), "D archive must exist");

		const merge = expectChildOk(
			await runChild(
				{
					op: "import",
					repo: REPO_ROOT,
					dataDir: dirC,
					source: archiveD,
					mode: "merge",
					dryRun: false,
				},
				300_000,
			),
			"merge C<-D",
		);
		assert.equal(merge.preview?.mode, "merge");
		assert.equal(merge.preview?.dryRun, false);
		assert.equal(merge.preview?.chatsCreated, d.chatIds.length, "all D chats must be new in C");

		const merged = inspectProfileState(dirC);
		const expectedMerged = mergeLogicalStates(c.state, d.state);
		assertLogicalStateEquals(merged, expectedMerged, "merged C must contain every chat/message from C and D");
		assert.ok(merged.dbBytes > 200 * MIB && merged.dbBytes <= MAX_CORE_BYTES, `merged C core must stay <=256 MiB, got ${mib(merged.dbBytes).toFixed(2)} MiB`);

		const safety = expectChildOk(
			await runChild(
				{
					op: "backup",
					repo: REPO_ROOT,
					dataDir: dirC,
					reason: "pre-restore",
					includeLibrary: false,
				},
				180_000,
			),
			"safety backup after merge",
		);
		const coreBytes = safety.snapshot?.counts?.coreBytes ?? 0;
		assert.ok(coreBytes > 200 * MIB, `safety backup coreBytes must cover the merged core, got ${mib(coreBytes).toFixed(2)} MiB`);
		assert.ok(coreBytes <= MAX_CORE_BYTES, `safety backup coreBytes must be <=256 MiB, got ${mib(coreBytes).toFixed(2)} MiB`);
		assert.ok(safety.archivePath && fs.existsSync(safety.archivePath), "safety backup archive must exist");
		assert.equal(safety.snapshot?.counts?.chats, c.chatIds.length + d.chatIds.length);
		assertLogicalStateEquals(inspectProfileState(dirC), expectedMerged, "safety backup must not change merged C");
		console.log(
			`[T12 cap] op=1b mergedDbMiB=${mib(merged.dbBytes).toFixed(2)} safetyCoreBytesMiB=${mib(coreBytes).toFixed(
				2,
			)} chats=${String(safety.snapshot?.counts?.chats)}`,
		);
	});

	it("2: exports, replaces, and merges a real ~1.86 GiB profile in separate children under the RSS/disk budget", async () => {
		const dirBig = makeTempDir(`${TEST_PREFIX}big-`);
		const bigChats = buildBigChatProfile(dirBig, "BIG", 100, 1);
		const bigLibrarySpecs: LibraryFileSpec[] = Array.from({ length: 72 }, (_, index) => ({
			name: `textbook-${String(index).padStart(2, "0")}.pdf`,
			sizeBytes: 25 * MIB,
			seed: 1000 + index,
		}));
		buildLibraryFixture(dirBig, "BIG", bigLibrarySpecs);
		const initial = inspectProfileState(dirBig);
		assert.equal(initial.chats.length, bigChats.chatIds.length);
		assert.equal(initial.library.length, 72);
		const initialProfileMiB = mib(measureLogicalProfileBytes(dirBig));
		assert.ok(
			initialProfileMiB >= 1850 && initialProfileMiB <= 1920,
			`big profile must be near 2 GiB, got ${initialProfileMiB.toFixed(1)} MiB`,
		);
		assert.ok(initial.dbIntegrity, "big profile DB must be intact");

		const exportMeasured = await runMeasured(
			{
				op: "export",
				repo: REPO_ROOT,
				dataDir: dirBig,
				reason: "manual",
				includeLibrary: true,
			},
			dirBig,
			900_000,
		);
		const exportResult = expectChildOk(exportMeasured.run, "big export");
		const archivePath = exportResult.archivePath;
		assert.ok(archivePath && fs.existsSync(archivePath), "big export archive must exist");
		assert.equal(exportResult.snapshot?.includesLibrary, true);
		assert.equal(exportResult.snapshot?.counts?.libraryFiles, 72);
		assert.equal(exportResult.snapshot?.counts?.libraryBytes, 72 * 25 * MIB);
		assert.ok((exportResult.snapshot?.counts?.coreBytes ?? 0) >= 100 * MIB);
		assert.ok((exportResult.snapshot?.counts?.coreBytes ?? Infinity) <= MAX_CORE_BYTES);
		console.log(
			`[T12 big] op=export coreBytesMiB=${mib(exportResult.snapshot?.counts?.coreBytes ?? 0).toFixed(2)} chats=${String(
				exportResult.snapshot?.counts?.chats,
			)} libraryFiles=${String(exportResult.snapshot?.counts?.libraryFiles)}`,
		);

		const exportProfileMiB = mib(measureLogicalProfileBytes(dirBig));
		const exportArchiveMiB = mib(exportResult.archiveBytes ?? fs.statSync(archivePath).size);
		const exportDisk = exportMeasured.disk;
		console.log(
			formatMeasurementLine({
				op: "export",
				profileMiB: exportProfileMiB,
				archiveMiB: exportArchiveMiB,
				peakRssMiB: exportResult.peakRssMiB ?? 0,
				peakDiskMiB: mib(exportDisk.peakBytes),
				finalDiskMiB: mib(exportDisk.finalBytes),
				durationMs: exportResult.durationMs ?? 0,
			}),
		);
		assert.ok(exportDisk.peakBytes >= exportDisk.finalBytes, "export peak disk must cover final disk");
		assert.ok(mib(exportDisk.finalBytes) >= exportProfileMiB, "export final disk must cover the logical profile");
		assertLogicalStateEquals(inspectProfileState(dirBig), initial, "big export must not mutate the source profile");
		assertNoRestoreLeftovers(dirBig, "big export");
		assertNoBackupTemps(dirBig, "big export");

		// Mutate the live profile AFTER export: add a chat, change settings, add a library file.
		const mutatedChats = createSqliteChatStore(dirBig);
		mutatedChats.createChat("Mutated Chat");
		closeAppDb(dirBig);
		writeCanonicalSettings(dirBig, "MUTATED");
		addLibraryFixtureFile(dirBig, "MUT", 9000, {
			name: "mutated-note.pdf",
			sizeBytes: 1 * MIB,
			seed: 4242,
		});
		const mutated = inspectProfileState(dirBig);
		assert.equal(mutated.chats.length, initial.chats.length + 1);
		assert.equal(mutated.library.length, initial.library.length + 1);
		assert.notEqual(mutated.settingsSha256, initial.settingsSha256);

		const replaceMeasured = await runMeasured(
			{
				op: "import",
				repo: REPO_ROOT,
				dataDir: dirBig,
				source: archivePath,
				mode: "replace",
				dryRun: false,
			},
			dirBig,
			900_000,
		);
		const replaceResult = expectChildOk(replaceMeasured.run, "big replace");
		assert.equal(replaceResult.preview?.mode, "replace");
		assert.equal(replaceResult.preview?.dryRun, false);
		console.log(
			`[T12 big] op=replace coreBytesMiB=${mib(replaceResult.preview?.counts?.coreBytes ?? 0).toFixed(2)} chats=${String(
				replaceResult.preview?.counts?.chats,
			)}`,
		);
		const replaceProfileMiB = mib(measureLogicalProfileBytes(dirBig));
		const replaceDisk = replaceMeasured.disk;
		console.log(
			formatMeasurementLine({
				op: "replace",
				profileMiB: replaceProfileMiB,
				archiveMiB: mib(fs.statSync(archivePath).size),
				peakRssMiB: replaceResult.peakRssMiB ?? 0,
				peakDiskMiB: mib(replaceDisk.peakBytes),
				finalDiskMiB: mib(replaceDisk.finalBytes),
				durationMs: replaceResult.durationMs ?? 0,
			}),
		);
		assert.ok(replaceDisk.peakBytes >= replaceDisk.finalBytes, "replace peak disk must cover final disk");
		assert.ok(mib(replaceDisk.finalBytes) >= replaceProfileMiB, "replace final disk must cover the logical profile");
		assertLogicalStateEquals(inspectProfileState(dirBig), initial, "replace must restore the exact exported profile");
		assert.equal(inspectProfileState(dirBig).library.length, 72, "replace must remove the mutated library file");
		assertNoRestoreLeftovers(dirBig, "big replace");
		assertNoBackupTemps(dirBig, "big replace");

		// Merge the same archive into a target that owns chats and its own Study Library file.
		const dirMergeTarget = makeTempDir(`${TEST_PREFIX}big-merge-target-`);
		ensureProfileBootstrapped(dirMergeTarget);
		const targetStore = createSqliteChatStore(dirMergeTarget);
		const targetChatA = targetStore.createChat("Target Alpha");
		targetStore.saveMessages(targetChatA.id, [
			{
				id: "msg_target_alpha",
				role: "user",
				content: "target alpha message",
				timestamp: Date.parse("2026-12-06T12:00:00.000Z"),
			},
		]);
		const targetChatB = targetStore.createChat("Target Beta");
		targetStore.saveMessages(targetChatB.id, [
			{
				id: "msg_target_beta",
				role: "user",
				content: "target beta message",
				timestamp: Date.parse("2026-12-06T12:00:01.000Z"),
			},
		]);
		closeAppDb(dirMergeTarget);
		writeCanonicalSettings(dirMergeTarget, "TARGET");
		buildLibraryFixture(dirMergeTarget, "TARGET", [
			{ name: "own-summary.pdf", sizeBytes: 2 * MIB, seed: 777 },
		]);
		const targetState = inspectProfileState(dirMergeTarget);
		assert.equal(targetState.chats.length, 2);
		assert.equal(targetState.library.length, 1);

		const mergeMeasured = await runMeasured(
			{
				op: "import",
				repo: REPO_ROOT,
				dataDir: dirMergeTarget,
				source: archivePath,
				mode: "merge",
				dryRun: false,
			},
			dirMergeTarget,
			900_000,
		);
		const mergeResult = expectChildOk(mergeMeasured.run, "big merge");
		assert.equal(mergeResult.preview?.mode, "merge");
		console.log(
			`[T12 big] op=merge coreBytesMiB=${mib(mergeResult.preview?.counts?.coreBytes ?? 0).toFixed(2)} chats=${String(
				mergeResult.preview?.counts?.chats,
			)}`,
		);
		const mergedTarget = inspectProfileState(dirMergeTarget);
		const mergeProfileMiB = mib(measureLogicalProfileBytes(dirMergeTarget));
		const mergeDisk = mergeMeasured.disk;
		console.log(
			formatMeasurementLine({
				op: "merge",
				profileMiB: mergeProfileMiB,
				archiveMiB: mib(fs.statSync(archivePath).size),
				peakRssMiB: mergeResult.peakRssMiB ?? 0,
				peakDiskMiB: mib(mergeDisk.peakBytes),
				finalDiskMiB: mib(mergeDisk.finalBytes),
				durationMs: mergeResult.durationMs ?? 0,
			}),
		);
		assert.ok(mergeDisk.peakBytes >= mergeDisk.finalBytes, "merge peak disk must cover final disk");
		assert.ok(mib(mergeDisk.finalBytes) >= mergeProfileMiB, "merge final disk must cover the logical profile");
		assertLogicalStateEquals(mergedTarget, mergeLogicalStates(targetState, initial), "merge must keep target and source chats/files");
		assert.equal(mergedTarget.chats.length, initial.chats.length + 2);
		assert.equal(mergedTarget.library.length, initial.library.length + 1);
		assert.ok(
			mergedTarget.library.some((file) => file.rel === "own-summary.pdf"),
			"merge must keep the target's own Study Library file",
		);
		assertNoRestoreLeftovers(dirMergeTarget, "big merge");
		assertNoBackupTemps(dirMergeTarget, "big merge");
	});

	it("3a: ENOSPC before swap leaves live profile and existing backups byte-identical (export, restore write, statfs)", async () => {
		const dirTarget = makeTempDir(`${TEST_PREFIX}enospc-before-target-`);
		const dirSource = makeTempDir(`${TEST_PREFIX}enospc-before-source-`);
		seedSmallProfile(dirTarget, "T3A");
		seedSmallProfile(dirSource, "S3A");

		const sourceExport = expectChildOk(
			await runChild(
				{
					op: "export",
					repo: REPO_ROOT,
					dataDir: dirSource,
					reason: "manual",
					includeLibrary: true,
				},
				180_000,
			),
			"ENOSPC source export",
		);
		const sourceArchive = sourceExport.archivePath;
		assert.ok(sourceArchive && fs.existsSync(sourceArchive), "source archive must exist");

		// Baseline backup: proves a failed export does not disturb already published backups.
		expectChildOk(
			await runChild(
				{
					op: "export",
					repo: REPO_ROOT,
					dataDir: dirTarget,
					reason: "manual",
					includeLibrary: true,
				},
				180_000,
			),
			"ENOSPC baseline export",
		);
		const targetBefore = inspectProfileState(dirTarget);
		const backupsBefore = listBackupFileHashes(dirTarget);
		const targetSizeBefore = measureLogicalProfileBytes(dirTarget);

		const failedExport = expectChildEnospc(
			await runChild(
				{
					op: "export",
					repo: REPO_ROOT,
					dataDir: dirTarget,
					reason: "manual",
					includeLibrary: true,
					inject: "export-write",
				},
				180_000,
			),
			"export ENOSPC in fs.writeSync",
		);
		assert.equal(failedExport.injectionEvidence?.archiveWriteThrown, true);
		assert.equal(failedExport.injectionEvidence?.afterDbSnapshot, true);
		assert.deepEqual(listBackupFileHashes(dirTarget), backupsBefore, "failed export must leave existing backups unchanged");
		assertLogicalStateEquals(inspectProfileState(dirTarget), targetBefore, "failed export must leave live profile unchanged");
		assert.equal(measureLogicalProfileBytes(dirTarget), targetSizeBefore, "failed export must not leave live allocations");
		assertNoRestoreLeftovers(dirTarget, "export ENOSPC");
		assertNoBackupTemps(dirTarget, "export ENOSPC");

		for (const mode of ["replace", "merge"] as const) {
			for (const inject of ["extract-write", "statfs-zero"] as const) {
				const before = inspectProfileState(dirTarget);
				const backups = listBackupFileHashes(dirTarget);
				const sizeBefore = measureLogicalProfileBytes(dirTarget);
				const failedRestore = expectChildEnospc(
					await runChild(
						{
							op: "import",
							repo: REPO_ROOT,
							dataDir: dirTarget,
							source: sourceArchive,
							mode,
							dryRun: false,
							inject,
						},
						180_000,
					),
					`${mode} ENOSPC (${inject})`,
				);
				if (inject === "extract-write") {
					assert.equal(failedRestore.injectionEvidence?.extractWriteThrown, true);
					assert.equal(failedRestore.injectionEvidence?.liveDbPresent, true);
				} else {
					assert.equal(failedRestore.injectionEvidence?.statfsZeroed, true);
					assert.ok(Number(failedRestore.injectionEvidence?.statfsCalls ?? 0) > 0);
				}
				assert.deepEqual(listBackupFileHashes(dirTarget), backups, `${mode} ${inject}: backups unchanged`);
				assertLogicalStateEquals(inspectProfileState(dirTarget), before, `${mode} ${inject}: live profile unchanged`);
				assert.equal(measureLogicalProfileBytes(dirTarget), sizeBefore, `${mode} ${inject}: live profile size unchanged`);
				assertNoRestoreLeftovers(dirTarget, `${mode} ${inject}`);
				assertNoBackupTemps(dirTarget, `${mode} ${inject}`);
			}
		}
	});

	it("3b: ENOSPC on db_swapped journal and after DB swap rolls back to the exact pre-state (merge & replace)", async () => {
		const dirTarget = makeTempDir(`${TEST_PREFIX}enospc-swap-target-`);
		const dirSource = makeTempDir(`${TEST_PREFIX}enospc-swap-source-`);
		seedSmallProfile(dirTarget, "T3B");
		seedSmallProfile(dirSource, "S3B");
		const sourceExport = expectChildOk(
			await runChild(
				{
					op: "export",
					repo: REPO_ROOT,
					dataDir: dirSource,
					reason: "manual",
					includeLibrary: true,
				},
				180_000,
			),
			"ENOSPC swap source export",
		);
		const sourceArchive = sourceExport.archivePath;
		assert.ok(sourceArchive && fs.existsSync(sourceArchive));

		const targetBefore = inspectProfileState(dirTarget);
		const sizeBefore = measureLogicalProfileBytes(dirTarget);

		for (const mode of ["replace", "merge"] as const) {
			for (const inject of ["journal-db-swapped", "after-db-swap"] as const) {
				const failed = expectChildEnospc(
					await runChild(
						{
							op: "import",
							repo: REPO_ROOT,
							dataDir: dirTarget,
							source: sourceArchive,
							mode,
							dryRun: false,
							inject,
						},
						240_000,
					),
					`${mode} swap ENOSPC (${inject})`,
				);
				const evidence = failed.injectionEvidence ?? {};
				assert.equal(evidence.rollbackDbPresent, true, `${mode} ${inject}: original DB must be detached in rollback`);
				if (inject === "journal-db-swapped") {
					assert.equal(evidence.sawPreDbSwap, true);
					assert.equal(evidence.liveDbPresent, false, "journal ENOSPC must happen after detaching the live DB");
					assert.equal(evidence.journalPhase, "pre_db_swap");
				} else {
					assert.equal(evidence.liveDbPresent, true, "after-db-swap ENOSPC must happen with the merged DB live");
					assert.equal(evidence.journalPhase, "db_swapped");
				}
				assertLogicalStateEquals(inspectProfileState(dirTarget), targetBefore, `${mode} ${inject}: rollback state`);
				assert.equal(measureLogicalProfileBytes(dirTarget), sizeBefore, `${mode} ${inject}: rollback must not allocate`);
				assertNoRestoreLeftovers(dirTarget, `${mode} ${inject}`);
				assertNoBackupTemps(dirTarget, `${mode} ${inject}`);
			}
		}
	});

	it("3c: hard crash after DB swap + fresh-process recovery restores the exact pre-state, cleans orphans, then restores", async () => {
		const dirTarget = makeTempDir(`${TEST_PREFIX}crash-target-`);
		const dirSource = makeTempDir(`${TEST_PREFIX}crash-source-`);
		seedSmallProfile(dirTarget, "T3C");
		seedSmallProfile(dirSource, "S3C");
		const sourceExport = expectChildOk(
			await runChild(
				{
					op: "export",
					repo: REPO_ROOT,
					dataDir: dirSource,
					reason: "manual",
					includeLibrary: true,
				},
				180_000,
			),
			"crash source export",
		);
		const sourceArchive = sourceExport.archivePath;
		assert.ok(sourceArchive && fs.existsSync(sourceArchive));

		const targetBefore = inspectProfileState(dirTarget);
		const sourceBefore = inspectProfileState(dirSource);

		const crashed = await runChild(
			{
				op: "import",
				repo: REPO_ROOT,
				dataDir: dirTarget,
				source: sourceArchive,
				mode: "replace",
				dryRun: false,
				inject: "crash-after-db-swap",
			},
			180_000,
		);
		expectCrash(crashed, "crash after DB swap");
		assert.equal(crashed.result, null, "crashed child must not publish a result envelope");

		const rollbackNames = readDirNames(dirTarget).filter((name) => name.startsWith(".restore-rollback-"));
		assert.equal(rollbackNames.length, 1, "crash must leave exactly one rollback directory");
		const rollbackDir = path.join(dirTarget, rollbackNames[0]!);
		const journalPath = path.join(rollbackDir, ".replace-journal.json");
		assert.ok(fs.existsSync(journalPath), "crash must leave an active restore journal");
		const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as {
			phase?: unknown;
			targets?: unknown;
			originals?: unknown;
		};
		assert.equal(journal.phase, "db_swapped", "crash journal must be in the db_swapped phase");
		assert.ok(Array.isArray(journal.targets) && Array.isArray(journal.originals));
		assert.ok((journal.originals as unknown[]).includes("learnharness.db"), "original DB must be in rollback");
		assert.ok(fs.existsSync(path.join(rollbackDir, "learnharness.db")), "rollback must hold the original DB");
		const stageNames = readDirNames(dirTarget).filter((name) => name.startsWith(".restore-stage-"));
		assert.ok(stageNames.length >= 1, "crash must leave an orphaned .restore-stage-*");

		// Prove the live DB was already swapped to the incoming source before the hard exit.
		const liveDb = new DatabaseSync(resolveAppDbPath(dirTarget), { readOnly: true });
		let liveTitles: string[];
		try {
			liveTitles = (liveDb.prepare("SELECT title FROM chats ORDER BY title").all() as Array<{ title: unknown }>).map(
				(row) => String(row.title),
			);
		} finally {
			liveDb.close();
		}
		assert.deepEqual(liveTitles, ["Chat S3C"], "crashed child must have swapped the incoming DB before exiting");

		// Additional provably safe orphan cleanup targets inside .backups.
		const backupsDir = path.join(dirTarget, ".backups");
		fs.mkdirSync(backupsDir, { recursive: true });
		const orphanSnapshot = path.join(backupsDir, `.snapshot-${randomUUID()}.db`);
		const orphanArchive = path.join(backupsDir, `manual_orphan.tar.gz.tmp-${randomUUID()}`);
		fs.writeFileSync(orphanSnapshot, "partial-snapshot");
		fs.writeFileSync(orphanArchive, "partial-archive");
		assert.ok(fs.existsSync(orphanSnapshot) && fs.existsSync(orphanArchive));

		const recovered = expectChildOk(
			await runChild(
				{
					op: "recover-restore",
					repo: REPO_ROOT,
					dataDir: dirTarget,
					source: sourceArchive,
					restoreMode: "replace",
				},
				300_000,
			),
			"fresh recovery + restore",
		);
		assert.ok(recovered.recovered, "recovery child must report the recovered state");
		assertLogicalStateEquals(recovered.recovered!, targetBefore, "recovery must restore the exact pre-crash target state");
		assert.deepEqual(recovered.recoveryLeftovers, [], "recovery must clean all .restore-* leftovers before DB open");
		assert.deepEqual(recovered.backupTempsAfterRecovery, [], "recovery must clean orphaned .backups temp files");
		assert.equal(recovered.restore?.ok, true, `regular restore after recovery failed: ${recovered.restore?.error?.message ?? ""}`);
		assert.ok(recovered.afterRestore, "recovery child must report the post-restore state");
		assertLogicalStateEquals(recovered.afterRestore!, sourceBefore, "regular restore must activate the source profile");
		assert.deepEqual(recovered.afterRestoreLeftovers, [], "regular restore must leave zero .restore-* leftovers");
		assert.deepEqual(recovered.afterRestoreBackupTemps, [], "regular restore must leave zero .backups temp files");
		assertNoRestoreLeftovers(dirTarget, "recovery + restore");
		assertNoBackupTemps(dirTarget, "recovery + restore");
	});
});
