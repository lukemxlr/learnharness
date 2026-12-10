import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable, Transform } from "node:stream";
import { after, describe, it } from "node:test";
import { readBoundedFormData } from "../lib/bounded-form-data.ts";
import { CURRENT_CHAT_VERSION } from "../src/core/contracts.ts";
import { storeAttachment, resolveAttachmentFile } from "../src/server/attachments.ts";
import { writeTarGzFile } from "../src/server/backup-archive.ts";
import { importChunkedProfile } from "../src/server/backups.ts";
import {
	createBackupSnapshotV2,
	importArchiveTransferV2Async,
	importChunkedProfileV2Async,
	recoverInterruptedBackupRestoreV2,
} from "../src/server/backups-v2.ts";
import {
	assembleBackupTransferToFile,
	clearLibraryTransfer,
	MAX_LIBRARY_TRANSFER_FILE_BYTES,
	readLibraryTransfer,
	reconcileLibraryCatalog,
	stageLibraryTransferFile,
} from "../src/server/library.ts";
import { createSqliteChatStore } from "../src/store/sqlite/chats.ts";
import { closeAllAppDbs, closeAppDb, getAppDb } from "../src/store/sqlite/db.ts";
import { bootstrapProfileStorage } from "../src/server/profile-bootstrap.ts";
import { releaseAllProfileLocks } from "../src/store/sqlite/profile-lock.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);

// Platform-calibrated T11 server high-water ceiling. Linux/Node 26 measured
// 435.9-530.4 MiB for the same ~100 MiB transfer with the default V8 heap; the
// former 450 MiB ceiling sat at the measured median and failed 3/10 isolated runs
// (artifacts/m0-08-t5/diagnosis/t11-diagnosis-report.md). Windows/Node 24 measured
// 316-325 MiB and keeps the former 450 MiB ceiling on every non-Linux platform.
// Approved 2026-12-10: Linux 600 MiB, Windows 450 MiB. Streaming, request-size and
// integrity assertions are unchanged.
const T11_SERVER_RSS_LIMIT_BYTES = (process.platform === "linux" ? 600 : 450) * 1024 * 1024;

interface LocalMigrateResult {
	ok: boolean;
	error?: string;
	dryRun?: boolean;
	uploadedAttachments?: number;
	skippedAttachments?: number;
	localBackupPath?: string;
	preview?: Record<string, unknown>;
}

const localMigrateV2 = require("../electron/local-migrate-v2.cjs") as {
	migrateLocalDataToServer: (opts: {
		dataDir: string;
		userDataDir: string;
		serverOrigin: string;
		dryRun?: boolean;
		partSizeBytes?: number;
		fetchImpl: typeof fetch;
		onAfterDbSnapshotForTest?: () => void;
		onAfterVacuumIntoForTest?: () => void;
	}) => Promise<LocalMigrateResult>;
};

const createdDirs: string[] = [];

const bootstrappedDirs = new Set<string>();

function ensureProfileBootstrapped(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) result.lease.release();
	bootstrappedDirs.add(dir);
}

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	createdDirs.push(dir);
	return dir;
}

function openChatStore(dir: string) {
	ensureProfileBootstrapped(dir);
	return createSqliteChatStore(dir);
}

function sha256Hex(data: Buffer | string): string {
	return createHash("sha256").update(data).digest("hex");
}

function sha256File(filePath: string): string {
	return sha256Hex(fs.readFileSync(filePath));
}

function snapshotProfileFiles(dir: string): Map<string, string> {
	const result = new Map<string, string>();
	const walk = (absDir: string, prefix: string) => {
		if (!fs.existsSync(absDir)) return;
		for (const entry of fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			if (entry.name.startsWith(".") || entry.name.endsWith("-wal") || entry.name.endsWith("-shm")) continue;
			const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
			const abs = path.join(absDir, entry.name);
			if (entry.isDirectory()) walk(abs, rel);
			else if (entry.isFile()) result.set(rel, sha256File(abs));
		}
	};
	walk(dir, "");
	return result;
}

function insertChatWithAttachmentRef(dataDir: string, title: string, attId: string, filename: string): string {
	const store = openChatStore(dataDir);
	const created = store.createChat(title);
	store.saveMessages(created.id, [
		{
			id: `msg_${created.id}`,
			role: "user",
			timestamp: Date.parse("2026-06-01T10:00:00.000Z"),
			content: [{ type: "text", text: `See attachment /api/attachments/${attId} (${filename})` }],
		},
	]);
	return created.id;
}

function pdfBytes(sizeBytes = 4096, marker = ""): Buffer {
	return Buffer.concat([Buffer.from(`%PDF-1.4 T11 ${marker}\n`, "ascii"), randomBytes(Math.max(0, sizeBytes - 22))]);
}

function stripDbFiles(files: Map<string, string>): Map<string, string> {
	return new Map([...files.entries()].filter(([rel]) => rel !== "learnharness.db"));
}

function assertTransferRootEmpty(dataDir: string): void {
	const root = path.join(dataDir, ".library-transfers");
	assert.equal(fs.existsSync(root) ? fs.readdirSync(root).length : 0, 0, "aborted transfer must be cleaned up");
}

type CommitBehavior = "ok" | "http500" | "dbSwapCrash";

interface MigrationServerState {
	attachmentsPostCount: number;
	putCount: number;
	deleteCount: number;
	importPostCount: number;
}

interface MigrationServerOptions {
	remoteDir: string;
	shouldFailPart?: (index: number) => boolean;
	onPut?: (index: number) => void;
	commitBehavior?: () => CommitBehavior;
}

function toWebRequest(incoming: http.IncomingMessage, counter: { bytes: number }): Request {
	const headers = new Headers();
	for (const [key, value] of Object.entries(incoming.headers)) {
		if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
	}
	const method = incoming.method ?? "GET";
	const hasBody = method !== "GET" && method !== "HEAD";
	const body = hasBody
		? (Readable.toWeb(
				incoming.pipe(
					new Transform({
						transform(chunk: Buffer, _encoding, callback) {
							counter.bytes += chunk.length;
							callback(null, chunk);
						},
					}),
				),
			) as unknown as ReadableStream<Uint8Array>)
		: undefined;
	return new Request(`http://127.0.0.1${incoming.url ?? "/"}`, {
		method,
		headers,
		body,
		duplex: "half",
	} as RequestInit);
}

async function startMigrationServer(options: MigrationServerOptions) {
	const state: MigrationServerState = {
		attachmentsPostCount: 0,
		putCount: 0,
		deleteCount: 0,
		importPostCount: 0,
	};
	const server = http.createServer(async (incoming, outgoing) => {
		const request = toWebRequest(incoming, { bytes: 0 });
		let response: Response;
		try {
			const url = new URL(request.url);
			if (url.pathname === "/api/auth/session") {
				response = Response.json({ authRequired: false, authenticated: true });
			} else if (url.pathname === "/api/attachments") {
				state.attachmentsPostCount++;
				response = Response.json({ error: "Attachment pre-upload is forbidden." }, { status: 500 });
			} else if (url.pathname === "/api/backups/import/library") {
				const transferId = url.searchParams.get("id") ?? "";
				if (request.method === "PUT") {
					const index = state.putCount++;
					options.onPut?.(index);
					const form = await readBoundedFormData(request, MAX_LIBRARY_TRANSFER_FILE_BYTES + 1024 * 1024);
					const file = form.get("file");
					const fileId = form.get("fileId");
					if (!(file instanceof File) || typeof fileId !== "string") {
						response = Response.json({ error: "Invalid transfer part." }, { status: 400 });
					} else if (options.shouldFailPart?.(index)) {
						response = Response.json({ error: `Forced failure for part ${index}.` }, { status: 503 });
					} else {
						stageLibraryTransferFile(transferId, fileId, new Uint8Array(await file.arrayBuffer()), options.remoteDir);
						response = new Response(null, { status: 204 });
					}
				} else if (request.method === "DELETE") {
					state.deleteCount++;
					clearLibraryTransfer(transferId, options.remoteDir);
					response = new Response(null, { status: 204 });
				} else {
					response = new Response(null, { status: 405 });
				}
			} else if (url.pathname === "/api/backups/import" && request.method === "POST") {
				const payload = (await request.json()) as {
					archiveTransferId: string;
					partCount: number;
					archiveSha256: string;
					mode: string;
					dryRun: boolean;
				};
				state.importPostCount++;
				const behavior = options.commitBehavior?.() ?? "ok";
				if (behavior === "http500") {
					response = Response.json({ error: "Forced commit failure." }, { status: 500 });
				} else {
					const result = await importArchiveTransferV2Async({
						archiveTransferId: payload.archiveTransferId,
						partCount: payload.partCount,
						expectedArchiveSha256: payload.archiveSha256,
						mode: payload.mode === "replace" ? "replace" : "merge",
						dryRun: Boolean(payload.dryRun),
						dataDir: options.remoteDir,
						onAfterDbSwapForTest:
							behavior === "dbSwapCrash"
								? () => {
										throw new Error("Forced crash after DB swap.");
									}
								: undefined,
					});
					response = Response.json(result);
				}
			} else {
				response = Response.json({ error: "Not found." }, { status: 404 });
			}
		} catch (error) {
			response = Response.json(
				{ error: error instanceof Error ? error.message : String(error) },
				{ status: 500 },
			);
		}
		outgoing.statusCode = response.status;
		response.headers.forEach((value, key) => outgoing.setHeader(key, value));
		outgoing.setHeader("connection", "close");
		const body = response.body ? Buffer.from(await response.arrayBuffer()) : null;
		outgoing.end(body ?? undefined);
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address() as AddressInfo;
	return {
		origin: `http://127.0.0.1:${address.port}`,
		state,
		close: async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}

interface ChildHandle {
	child: ChildProcess;
	stderr: () => string;
	waitFor: <T extends { type: string }>(type: string, timeoutMs?: number) => Promise<T>;
}

function spawnChild(scriptPath: string, env: Record<string, string>): ChildHandle {
	const child = spawn(process.execPath, ["--import", "tsx", scriptPath], {
		cwd: REPO_ROOT,
		env: { ...process.env, ...env },
		stdio: ["ignore", "pipe", "pipe", "ipc"],
	});
	let stderr = "";
	child.stderr?.on("data", (chunk: Buffer) => {
		stderr += chunk.toString("utf8");
	});
	const buffered: Array<{ type: string }> = [];
	const waiters: Array<{
		type: string;
		resolve: (message: { type: string }) => void;
		reject: (error: Error) => void;
		timer: NodeJS.Timeout;
	}> = [];
	child.on("message", (message) => {
		if (!message || typeof message !== "object") return;
		const typed = message as { type: string };
		const index = waiters.findIndex((waiter) => waiter.type === typed.type);
		if (index >= 0) {
			const [waiter] = waiters.splice(index, 1);
			clearTimeout(waiter!.timer);
			waiter!.resolve(typed);
		} else {
			buffered.push(typed);
		}
	});
	child.once("exit", (code, signal) => {
		for (const waiter of waiters.splice(0)) {
			clearTimeout(waiter.timer);
			waiter.reject(
				new Error(
					`Child exited before ${waiter.type} (code=${String(code)}, signal=${String(signal)}): ${stderr}`,
				),
			);
		}
	});
	return {
		child,
		stderr: () => stderr,
		waitFor: <T extends { type: string }>(type: string, timeoutMs = 600_000) => {
			const existingIndex = buffered.findIndex((message) => message.type === type);
			if (existingIndex >= 0) {
				const [existing] = buffered.splice(existingIndex, 1);
				return Promise.resolve(existing as T);
			}
			return new Promise<T>((resolve, reject) => {
				const timer = setTimeout(() => {
					const index = waiters.findIndex((waiter) => waiter.timer === timer);
					if (index >= 0) waiters.splice(index, 1);
					reject(new Error(`Timed out waiting for ${type}: ${stderr}`));
				}, timeoutMs);
				waiters.push({ type, resolve: resolve as (message: { type: string }) => void, reject, timer });
			});
		},
	};
}

async function killChild(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return;
	const exited = once(child, "exit");
	child.kill();
	await exited;
}

function writeChildScript(source: string): string {
	const dir = makeTempDir("lh-t11-child-");
	const scriptPath = path.join(dir, "child.mts");
	fs.writeFileSync(scriptPath, source, "utf8");
	return scriptPath;
}

const MIGRATION_SERVER_CHILD = String.raw`
import http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable, Transform } from "node:stream";
import { pathToFileURL } from "node:url";

const repoRoot = process.env.T11_REPO_ROOT;
const mode = process.env.T11_SERVER_MODE ?? "v2";
const profileBootstrap = await import(
	pathToFileURL(path.join(repoRoot, "src/server/profile-bootstrap.ts")).href
);
const boot = profileBootstrap.bootstrapProfileStorage(process.env.LH_DATA_DIR);
if (!boot.ok) {
	throw new Error("T11 migration server bootstrap failed: " + boot.error);
}
boot.lease.release();
const libraryRoute = await import(
	pathToFileURL(path.join(repoRoot, "app/api/backups/import/library/route.ts")).href
);
const backupsV2 = await import(pathToFileURL(path.join(repoRoot, "src/server/backups-v2.ts")).href);
const importRoute =
	mode === "v1"
		? await import(pathToFileURL(path.join(repoRoot, "app/api/backups/import/route.ts")).href)
		: null;

let attachmentsPostCount = 0;
let putPartCount = 0;
let commitPostBytes = 0;
let maxRequestBytes = 0;
let peakRss = 0;
setInterval(() => {
	peakRss = Math.max(peakRss, process.memoryUsage().rss);
}, 25);

function stats() {
	const maxRss = process.resourceUsage().maxRSS * 1024;
	return {
		attachmentsPostCount,
		putPartCount,
		commitPostBytes,
		maxRequestBytes,
		maxRss,
		peakRss: Math.max(peakRss, process.memoryUsage().rss, maxRss),
	};
}

function toRequest(incoming, counter) {
	const headers = new Headers();
	for (const [key, value] of Object.entries(incoming.headers)) {
		if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
	}
	const method = incoming.method ?? "GET";
	const hasBody = method !== "GET" && method !== "HEAD";
	const body = hasBody
		? Readable.toWeb(
				incoming.pipe(
					new Transform({
						transform(chunk, _encoding, callback) {
							counter.bytes += chunk.length;
							maxRequestBytes = Math.max(maxRequestBytes, counter.bytes);
							callback(null, chunk);
						},
					}),
				),
			)
		: undefined;
	return new Request("http://127.0.0.1" + (incoming.url ?? "/"), {
		method,
		headers,
		body,
		duplex: "half",
	});
}

async function writeResponse(outgoing, response) {
	outgoing.statusCode = response.status;
	response.headers.forEach((value, key) => outgoing.setHeader(key, value));
	const body = response.body ? Buffer.from(await response.arrayBuffer()) : null;
	outgoing.end(body ?? undefined);
}

const server = http.createServer(async (incoming, outgoing) => {
	const counter = { bytes: 0 };
	const request = toRequest(incoming, counter);
	let response;
	try {
		const url = new URL(request.url);
		if (url.pathname === "/__stats") {
			response = Response.json(stats());
		} else if (url.pathname === "/api/auth/session") {
			response = Response.json({ authRequired: false, authenticated: true });
		} else if (url.pathname === "/api/attachments") {
			attachmentsPostCount++;
			response = Response.json({ error: "Attachment pre-upload is forbidden." }, { status: 500 });
		} else if (url.pathname === "/api/backups/import/library") {
			response =
				request.method === "PUT"
					? await libraryRoute.PUT(request)
					: request.method === "DELETE"
						? await libraryRoute.DELETE(request)
						: new Response(null, { status: 405 });
			if (request.method === "PUT") putPartCount++;
		} else if (url.pathname === "/api/backups/import" && request.method === "POST") {
			if (mode === "v1") {
				response = await importRoute.POST(request);
			} else {
				const payload = await request.json();
				response = Response.json(
					await backupsV2.importArchiveTransferV2Async({
						archiveTransferId: payload.archiveTransferId,
						partCount: payload.partCount,
						expectedArchiveSha256: payload.archiveSha256,
						mode: payload.mode === "replace" ? "replace" : "merge",
						dryRun: Boolean(payload.dryRun),
						dataDir: process.env.LH_DATA_DIR,
					}),
				);
			}
			commitPostBytes = counter.bytes;
		} else {
			response = Response.json({ error: "Not found." }, { status: 404 });
		}
	} catch (error) {
		response = Response.json(
			{ error: error instanceof Error ? error.message : String(error) },
			{ status: 500 },
		);
	}
	await writeResponse(outgoing, response);
});

server.listen(0, "127.0.0.1", () => {
	process.send?.({ type: "ready", port: server.address().port });
});
`;

const MIGRATION_CLIENT_CHILD = String.raw`
import path from "node:path";
import { createRequire } from "node:module";

const repoRoot = process.env.T11_REPO_ROOT;
const require = createRequire(import.meta.url);
const { migrateLocalDataToServer } = require(path.join(repoRoot, "electron/local-migrate-v2.cjs"));
let peakRss = 0;
const timer = setInterval(() => {
	peakRss = Math.max(peakRss, process.memoryUsage().rss);
}, 25);

try {
	const result = await migrateLocalDataToServer({
		dataDir: process.env.T11_DESKTOP_DIR,
		userDataDir: process.env.T11_USER_DATA_DIR,
		serverOrigin: process.env.T11_SERVER_ORIGIN,
		dryRun: process.env.T11_DRY_RUN === "true",
		fetchImpl: fetch,
	});
	const maxRss = process.resourceUsage().maxRSS * 1024;
	peakRss = Math.max(peakRss, process.memoryUsage().rss, maxRss);
	clearInterval(timer);
	process.send?.({ type: "result", result, peakRss, maxRss }, () => process.exit(0));
} catch (error) {
	clearInterval(timer);
	const message = error instanceof Error ? error.stack ?? error.message : String(error);
	console.error(message);
	process.send?.({ type: "error", error: message }, () => process.exit(1));
}
`;

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of createdDirs.reverse()) {
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			/* ignore */
		}
	}
});

describe("T11 Server Atomicity & Transport Contracts (3.5 + 3.10)", () => {
	it("rejects incoming archives with missing referenced attachments even when the target already has them (no _allowPreUploadedTargetAttachments)", async () => {
		const sourceDir = makeTempDir("lh-t11-src-no-preupload-");
		const targetDir = makeTempDir("lh-t11-tgt-no-preupload-");

		const pdfBytes = Buffer.from("%PDF-1.4 preuploaded-secret-test", "utf8");
		const storedOnTarget = storeAttachment({
			bytes: pdfBytes,
			filename: "lecture.pdf",
			mimeType: "application/pdf",
			dataDir: targetDir,
		});
		insertChatWithAttachmentRef(targetDir, "Target Existing", storedOnTarget.meta.id, "lecture.pdf");
		closeAppDb(targetDir);

		// Create an incoming SQLite DB referencing that exact attachment ID, WITHOUT bundling the attachment files.
		const incomingChatId = insertChatWithAttachmentRef(sourceDir, "Incoming Missing Att", storedOnTarget.meta.id, "lecture.pdf");
		closeAppDb(sourceDir);
		const incomingDbBytes = fs.readFileSync(path.join(sourceDir, "learnharness.db"));

		const beforeFiles = snapshotProfileFiles(targetDir);

		// Both dryRun and live merge via importChunkedProfileV2Async MUST reject!
		await assert.rejects(
			() =>
				importChunkedProfileV2Async({
					files: [{ path: "learnharness.db", contentBase64: incomingDbBytes.toString("base64") }],
					mode: "merge",
					dryRun: true,
					dataDir: targetDir,
				}),
			/attachment integrity check failed/i,
		);
		await assert.rejects(
			() =>
				importChunkedProfileV2Async({
					files: [{ path: "learnharness.db", contentBase64: incomingDbBytes.toString("base64") }],
					mode: "merge",
					dryRun: false,
					dataDir: targetDir,
				}),
			/attachment integrity check failed/i,
		);

		closeAppDb(targetDir);
		assert.deepEqual(snapshotProfileFiles(targetDir), beforeFiles, "target profile must remain byte-for-byte unchanged");
		assert.equal(openChatStore(targetDir).getChat(incomingChatId), null);
		closeAppDb(targetDir);
	});

	it("returns verified disk paths (Map<string, string>) from readLibraryTransfer without buffering files into RAM", async () => {
		const dataDir = makeTempDir("lh-t11-lib-transfer-paths-");
		const transferId = randomUUID();
		const fileId = "lib_f_t11pathstest01";
		const content = Buffer.from("Study library streaming contract content", "utf8");

		stageLibraryTransferFile(transferId, fileId, content, dataDir);
		const staged = readLibraryTransfer(transferId, dataDir);
		const mapped = staged.get(`library/files/${fileId}`);

		assert.equal(typeof mapped, "string", "readLibraryTransfer must return a disk file path, not a Buffer");
		assert.equal(Buffer.isBuffer(mapped), false);
		assert.ok(fs.existsSync(mapped as string));
		assert.deepEqual(fs.readFileSync(mapped as string), content);

		// Also verify writeTarGzFile streams diskPath entries cleanly
		const outArchive = path.join(dataDir, "streamed-disk.tar.gz");
		const archiveSize = writeTarGzFile(outArchive, [
			{ path: `library/files/${fileId}`, diskPath: mapped as string },
		]);
		assert.ok(archiveSize > 0);
		clearLibraryTransfer(transferId, dataDir);
	});

	it("rejects incomplete, corrupted, or SHA-256-mismatched archive transfers and rolls back post-DB-swap crashes cleanly", async () => {
		const sourceDir = makeTempDir("lh-t11-transfer-src-");
		const targetDir = makeTempDir("lh-t11-transfer-tgt-");

		// Seed source with DB + attachment + Study Library
		const srcAtt = storeAttachment({
			bytes: Buffer.from("%PDF-1.4 incoming atomic attachment", "utf8"),
			filename: "incoming.pdf",
			mimeType: "application/pdf",
			dataDir: sourceDir,
		});
		const srcChatId = insertChatWithAttachmentRef(sourceDir, "Incoming Atomic Chat", srcAtt.meta.id, "incoming.pdf");
		fs.mkdirSync(path.join(sourceDir, "library", "files"), { recursive: true });
		fs.writeFileSync(path.join(sourceDir, "library", "files", "notes.txt"), "atomic library notes");
		reconcileLibraryCatalog(sourceDir);
		closeAppDb(sourceDir);

		const snap = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const archivePath = path.join(sourceDir, ".backups", `${snap.id}.tar.gz`);
		const archiveBytes = fs.readFileSync(archivePath);
		const archiveSha = sha256Hex(archiveBytes);
		assert.ok(archiveBytes.length >= 4);

		// Seed target with existing chat + existing attachment
		const tgtAtt = storeAttachment({
			bytes: Buffer.from("%PDF-1.4 target existing attachment", "utf8"),
			filename: "target.pdf",
			mimeType: "application/pdf",
			dataDir: targetDir,
		});
		const tgtChatId = insertChatWithAttachmentRef(targetDir, "Target Existing Chat", tgtAtt.meta.id, "target.pdf");
		closeAppDb(targetDir);
		const baseline = snapshotProfileFiles(targetDir);

		// 1. Missing transfer -> clean LibraryValidationError
		await assert.rejects(
			() =>
				importArchiveTransferV2Async({
					archiveTransferId: randomUUID(),
					partCount: 1,
					mode: "merge",
					dryRun: false,
					dataDir: targetDir,
				}),
			/expired or is missing/i,
		);

		// 2. Incomplete multi-part transfer (only part 0 of 2 uploaded)
		const split = Math.floor(archiveBytes.length / 2);
		const partialId = randomUUID();
		stageLibraryTransferFile(partialId, "part_000000", archiveBytes.subarray(0, split), targetDir);
		await assert.rejects(
			() =>
				importArchiveTransferV2Async({
					archiveTransferId: partialId,
					partCount: 2,
					expectedArchiveSha256: archiveSha,
					mode: "merge",
					dryRun: false,
					dataDir: targetDir,
				}),
			/incomplete/i,
		);
		clearLibraryTransfer(partialId, targetDir);

		// 3. Corrupted part bytes / SHA-256 mismatch
		const corruptId = randomUUID();
		const corruptedPart1 = Buffer.from(archiveBytes.subarray(split));
		corruptedPart1[0] = (corruptedPart1[0]! ^ 0xff) & 0xff;
		stageLibraryTransferFile(corruptId, "part_000000", archiveBytes.subarray(0, split), targetDir);
		stageLibraryTransferFile(corruptId, "part_000001", corruptedPart1, targetDir);
		const destCheck = path.join(os.tmpdir(), `lh-t11-corrupt-check-${randomUUID()}.tar.gz`);
		await assert.rejects(
			() =>
				assembleBackupTransferToFile(corruptId, 2, destCheck, targetDir, {
					expectedSha256: archiveSha,
				}),
			/integrity check failed/i,
		);
		assert.equal(fs.existsSync(destCheck), false, "failed assembly must delete temp output file");
		await assert.rejects(
			() =>
				importArchiveTransferV2Async({
					archiveTransferId: corruptId,
					partCount: 2,
					expectedArchiveSha256: archiveSha,
					mode: "merge",
					dryRun: false,
					dataDir: targetDir,
				}),
			/integrity check failed/i,
		);
		clearLibraryTransfer(corruptId, targetDir);
		assert.deepEqual(
			snapshotProfileFiles(targetDir),
			baseline,
			"pre-swap transfer errors must leave target DB and attachments byte-for-byte unchanged",
		);

		// 4. Post-DB-swap crash -> rollback restores exact target DB state and leaves all attachments byte-for-byte unchanged
		const validId = randomUUID();
		stageLibraryTransferFile(validId, "part_000000", archiveBytes.subarray(0, split), targetDir);
		stageLibraryTransferFile(validId, "part_000001", archiveBytes.subarray(split), targetDir);

		await assert.rejects(
			() =>
				importArchiveTransferV2Async({
					archiveTransferId: validId,
					partCount: 2,
					expectedArchiveSha256: archiveSha,
					mode: "merge",
					dryRun: false,
					dataDir: targetDir,
					onAfterDbSwapForTest: () => {
						throw new Error("Simulated crash after DB swap");
					},
				}),
			/Simulated crash after DB swap/,
		);
		recoverInterruptedBackupRestoreV2(targetDir);
		closeAppDb(targetDir);

		const afterRollback = snapshotProfileFiles(targetDir);
		const stripDb = (m: Map<string, string>) => new Map([...m.entries()].filter(([k]) => k !== "learnharness.db"));
		assert.deepEqual(stripDb(afterRollback), stripDb(baseline), "rollback must leave all visible files/attachments byte-for-byte unchanged");
		assert.equal(openChatStore(targetDir).getChat(srcChatId), null, "incoming chat must not exist after rollback");
		assert.equal(openChatStore(targetDir).getChat(tgtChatId)?.title, "Target Existing Chat");
		assert.equal(resolveAttachmentFile(srcAtt.meta.id, targetDir), null, "incoming attachment must not leak into live profile after failed merge");
		assert.ok(resolveAttachmentFile(tgtAtt.meta.id, targetDir), "existing target attachment must remain resolvable");
		closeAppDb(targetDir);

		// 5. Retry succeeds cleanly and atomically activates DB + attachment + library
		const result = await importArchiveTransferV2Async({
			archiveTransferId: validId,
			partCount: 2,
			expectedArchiveSha256: archiveSha,
			mode: "merge",
			dryRun: false,
			dataDir: targetDir,
		});
		clearLibraryTransfer(validId, targetDir);
		assert.equal(result.chatsCreated, 1);
		assert.equal(openChatStore(targetDir).getChat(srcChatId)?.title, "Incoming Atomic Chat");
		assert.equal(openChatStore(targetDir).getChat(tgtChatId)?.title, "Target Existing Chat");
		const resolvedInc = resolveAttachmentFile(srcAtt.meta.id, targetDir);
		assert.ok(resolvedInc);
		assert.equal(sha256File(resolvedInc.filePath), srcAtt.meta.id);
		assert.equal(fs.readFileSync(path.join(targetDir, "library", "files", "notes.txt"), "utf8"), "atomic library notes");
		closeAppDb(targetDir);
	});
});

describe("T11 Desktop -> Server real HTTP end-to-end acceptance (3.5 + 3.10)", () => {
	it("aborts a multi-part HTTP transfer at part 2, at commit, and after the DB swap without leaking anything", async () => {
		const sourceDir = makeTempDir("lh-t11-http-src-");
		const remoteDir = makeTempDir("lh-t11-http-remote-");
		const userDataDir = makeTempDir("lh-t11-http-userdata-");

		const attA = storeAttachment({
			bytes: pdfBytes(4096, "incoming-a"),
			filename: "incoming-a.pdf",
			mimeType: "application/pdf",
			dataDir: sourceDir,
		});
		const attB = storeAttachment({
			bytes: pdfBytes(4096, "incoming-b"),
			filename: "incoming-b.pdf",
			mimeType: "application/pdf",
			dataDir: sourceDir,
		});
		const chatA = insertChatWithAttachmentRef(sourceDir, "Incoming Chat A", attA.meta.id, "incoming-a.pdf");
		const chatB = insertChatWithAttachmentRef(sourceDir, "Incoming Chat B", attB.meta.id, "incoming-b.pdf");
		fs.mkdirSync(path.join(sourceDir, "library", "files"), { recursive: true });
		fs.writeFileSync(path.join(sourceDir, "library", "files", "notes.txt"), "incoming library notes");
		reconcileLibraryCatalog(sourceDir);
		closeAppDb(sourceDir);

		const targetAtt = storeAttachment({
			bytes: Buffer.from("%PDF-1.4 existing target attachment", "utf8"),
			filename: "target.pdf",
			mimeType: "application/pdf",
			dataDir: remoteDir,
		});
		const targetChat = insertChatWithAttachmentRef(remoteDir, "Target Existing Chat", targetAtt.meta.id, "target.pdf");
		closeAppDb(remoteDir);
		const baseline = snapshotProfileFiles(remoteDir);

		const failingPart = { index: 1 as number | null };
		const commit = { behavior: "http500" as CommitBehavior };
		const server = await startMigrationServer({
			remoteDir,
			shouldFailPart: (index) => failingPart.index === index,
			commitBehavior: () => commit.behavior,
		});
		try {
			// Case A: part 0 succeeds, part 1 gets HTTP 503 -> client aborts and deletes the transfer.
			const putBefore = server.state.putCount;
			const resA = await localMigrateV2.migrateLocalDataToServer({
				dataDir: sourceDir,
				userDataDir,
				serverOrigin: server.origin,
				partSizeBytes: 2048,
				fetchImpl: fetch,
			});
			assert.equal(resA.ok, false);
			assert.equal(server.state.putCount - putBefore, 2, "part 0 must be staged, then part 1 must fail");
			assert.equal(server.state.importPostCount, 0);
			assert.equal(server.state.deleteCount, 1);
			assertTransferRootEmpty(remoteDir);
			closeAppDb(remoteDir);
			assert.deepEqual(snapshotProfileFiles(remoteDir), baseline, "aborted upload must leave the remote profile byte-for-byte unchanged");
			for (const att of [attA, attB]) {
				assert.equal(resolveAttachmentFile(att.meta.id, remoteDir), null, "incoming attachment must not leak");
			}
			assert.equal(server.state.attachmentsPostCount, 0);

			// Case B1: every part uploads, the first commit gets HTTP 500 -> no mutation at all.
			failingPart.index = null;
			commit.behavior = "http500";
			const putBeforeCommit = server.state.putCount;
			const resB1 = await localMigrateV2.migrateLocalDataToServer({
				dataDir: sourceDir,
				userDataDir,
				serverOrigin: server.origin,
				partSizeBytes: 2048,
				fetchImpl: fetch,
			});
			assert.equal(resB1.ok, false);
			assert.ok(server.state.putCount - putBeforeCommit >= 3, "the same archive must span multiple HTTP parts");
			assert.equal(server.state.importPostCount, 1);
			assert.equal(server.state.deleteCount, 2);
			assertTransferRootEmpty(remoteDir);
			closeAppDb(remoteDir);
			assert.deepEqual(snapshotProfileFiles(remoteDir), baseline, "failed commit must leave the remote profile byte-for-byte unchanged");
			assert.equal(server.state.attachmentsPostCount, 0);

			// Case B2: commit crashes after the DB swap -> startup recovery restores the previous profile.
			commit.behavior = "dbSwapCrash";
			const resB2 = await localMigrateV2.migrateLocalDataToServer({
				dataDir: sourceDir,
				userDataDir,
				serverOrigin: server.origin,
				partSizeBytes: 2048,
				fetchImpl: fetch,
			});
			assert.equal(resB2.ok, false);
			recoverInterruptedBackupRestoreV2(remoteDir);
			closeAppDb(remoteDir);
			assert.deepEqual(
				stripDbFiles(snapshotProfileFiles(remoteDir)),
				stripDbFiles(baseline),
				"post-DB-swap crash recovery must leave visible attachments and files byte-for-byte unchanged",
			);
			assertTransferRootEmpty(remoteDir);
			assert.equal(openChatStore(remoteDir).getChat(chatA), null);
			assert.equal(openChatStore(remoteDir).getChat(chatB), null);
			assert.equal(resolveAttachmentFile(attA.meta.id, remoteDir), null);
			assert.equal(resolveAttachmentFile(attB.meta.id, remoteDir), null);
			assert.equal(openChatStore(remoteDir).getChat(targetChat)?.title, "Target Existing Chat");
			assert.ok(resolveAttachmentFile(targetAtt.meta.id, remoteDir));
			assert.equal(server.state.attachmentsPostCount, 0);
			closeAppDb(remoteDir);

			// Case C: a clean retry activates the DB, both attachments, and the library atomically.
			commit.behavior = "ok";
			const putBeforeRetry = server.state.putCount;
			const resC = await localMigrateV2.migrateLocalDataToServer({
				dataDir: sourceDir,
				userDataDir,
				serverOrigin: server.origin,
				partSizeBytes: 2048,
				fetchImpl: fetch,
			});
			assert.equal(resC.ok, true, resC.error);
			assert.equal(resC.uploadedAttachments, 2);
			assert.equal(resC.skippedAttachments, 0);
			assert.ok(server.state.putCount - putBeforeRetry >= 3);
			assert.equal(server.state.attachmentsPostCount, 0);
			assertTransferRootEmpty(remoteDir);

			const remoteChats = openChatStore(remoteDir);
			assert.equal(remoteChats.getChat(chatA)?.title, "Incoming Chat A");
			assert.equal(remoteChats.getChat(chatB)?.title, "Incoming Chat B");
			assert.equal(remoteChats.getChat(targetChat)?.title, "Target Existing Chat");
			for (const att of [attA, attB, targetAtt]) {
				const resolved = resolveAttachmentFile(att.meta.id, remoteDir);
				assert.ok(resolved, `attachment ${att.meta.id} must resolve on the remote`);
				assert.equal(sha256File(resolved!.filePath), att.meta.id);
			}
			assert.equal(fs.readFileSync(path.join(remoteDir, "library", "files", "notes.txt"), "utf8"), "incoming library notes");
			closeAppDb(remoteDir);
		} finally {
			await server.close();
		}
	});

	it("fails closed on missing or corrupted desktop attachment integrity without swallowing skippedAttachments", async () => {
		const sourceDir = makeTempDir("lh-t11-integrity-src-");
		const remoteDir = makeTempDir("lh-t11-integrity-remote-");
		const userDataDir = makeTempDir("lh-t11-integrity-userdata-");

		const att1 = storeAttachment({
			bytes: pdfBytes(4096, "integrity-1"),
			filename: "integrity-1.pdf",
			mimeType: "application/pdf",
			dataDir: sourceDir,
		});
		const att2 = storeAttachment({
			bytes: pdfBytes(4096, "integrity-2"),
			filename: "integrity-2.pdf",
			mimeType: "application/pdf",
			dataDir: sourceDir,
		});
		insertChatWithAttachmentRef(sourceDir, "Integrity Chat 1", att1.meta.id, "integrity-1.pdf");
		insertChatWithAttachmentRef(sourceDir, "Integrity Chat 2", att2.meta.id, "integrity-2.pdf");
		closeAppDb(sourceDir);

		const targetAtt = storeAttachment({
			bytes: Buffer.from("%PDF-1.4 integrity target", "utf8"),
			filename: "target.pdf",
			mimeType: "application/pdf",
			dataDir: remoteDir,
		});
		insertChatWithAttachmentRef(remoteDir, "Integrity Target", targetAtt.meta.id, "target.pdf");
		closeAppDb(remoteDir);
		const baseline = snapshotProfileFiles(remoteDir);

		const server = await startMigrationServer({ remoteDir });
		try {
			// Case A: attachment metadata missing -> hard failure, never ok:true / skippedAttachments > 0.
			const missingMetaPath = path.join(sourceDir, "attachments", `${att2.meta.id}.meta.json`);
			const missingMetaBytes = fs.readFileSync(missingMetaPath);
			fs.rmSync(missingMetaPath);
			const resMissing = await localMigrateV2.migrateLocalDataToServer({
				dataDir: sourceDir,
				userDataDir,
				serverOrigin: server.origin,
				fetchImpl: fetch,
			});
			assert.equal(resMissing.ok, false);
			assert.equal(resMissing.skippedAttachments ?? 0, 0, "missing attachments must never be reported as skipped");
			assert.equal(server.state.attachmentsPostCount, 0);
			assertTransferRootEmpty(remoteDir);
			closeAppDb(remoteDir);
			assert.deepEqual(snapshotProfileFiles(remoteDir), baseline, "missing metadata must not alter the remote profile");

			// Case B: tampered binary SHA-256 -> client aborts before uploading any part.
			fs.writeFileSync(missingMetaPath, missingMetaBytes);
			const binaryPath = path.join(sourceDir, "attachments", att1.meta.id, att1.meta.filename);
			const tampered = fs.readFileSync(binaryPath);
			tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
			fs.writeFileSync(binaryPath, tampered);

			const putBefore = server.state.putCount;
			const resCorrupt = await localMigrateV2.migrateLocalDataToServer({
				dataDir: sourceDir,
				userDataDir,
				serverOrigin: server.origin,
				partSizeBytes: 2048,
				fetchImpl: fetch,
			});
			assert.equal(resCorrupt.ok, false);
			assert.match(resCorrupt.error ?? "", /attachment integrity/i);
			assert.equal(server.state.putCount, putBefore, "corrupt attachment must abort before the first HTTP part");
			assert.equal(server.state.attachmentsPostCount, 0);
			assertTransferRootEmpty(remoteDir);
			closeAppDb(remoteDir);
			assert.deepEqual(snapshotProfileFiles(remoteDir), baseline, "corrupt attachment must not alter the remote profile");
		} finally {
			await server.close();
		}
	});

	it("streams one frozen desktop snapshot even when the live profile mutates during the upload", async () => {
		const sourceDir = makeTempDir("lh-t11-snapshot-src-");
		const remoteDir = makeTempDir("lh-t11-snapshot-remote-");
		const userDataDir = makeTempDir("lh-t11-snapshot-userdata-");

		const attA = storeAttachment({
			bytes: pdfBytes(4096, "snapshot-a"),
			filename: "snapshot-a.pdf",
			mimeType: "application/pdf",
			dataDir: sourceDir,
		});
		const chatA = insertChatWithAttachmentRef(sourceDir, "Frozen Chat A", attA.meta.id, "snapshot-a.pdf");
		fs.mkdirSync(path.join(sourceDir, "library", "files"), { recursive: true });
		fs.writeFileSync(path.join(sourceDir, "library", "files", "notes.txt"), "original-v1");
		reconcileLibraryCatalog(sourceDir);
		closeAppDb(sourceDir);

		const mutation = {
			mutated: false,
			chatB: null as string | null,
			attBId: null as string | null,
		};
		const server = await startMigrationServer({
			remoteDir,
			onPut: (index) => {
				if (index !== 0 || mutation.mutated) return;
				mutation.mutated = true;
				const liveStore = openChatStore(sourceDir);
				const attB = storeAttachment({
					bytes: pdfBytes(2048, "concurrent-b"),
					filename: "concurrent-b.pdf",
					mimeType: "application/pdf",
					dataDir: sourceDir,
				});
				mutation.attBId = attB.meta.id;
				const created = liveStore.createChat("Concurrent Chat B");
				mutation.chatB = created.id;
				liveStore.saveMessages(created.id, [
					{
						id: `msg_${created.id}`,
						role: "user",
						timestamp: Date.parse("2026-06-02T10:00:00.000Z"),
						content: [{ type: "text", text: `See attachment /api/attachments/${attB.meta.id}` }],
					},
				]);
				closeAppDb(sourceDir);
				fs.writeFileSync(path.join(sourceDir, "library", "files", "notes.txt"), "mutated-v2");
				fs.rmSync(path.join(sourceDir, "attachments", attA.meta.id, attA.meta.filename));
			},
		});
		try {
			const res = await localMigrateV2.migrateLocalDataToServer({
				dataDir: sourceDir,
				userDataDir,
				serverOrigin: server.origin,
				partSizeBytes: 2048,
				fetchImpl: fetch,
			});
			assert.equal(res.ok, true, res.error);
			assert.equal(mutation.mutated, true, "the live profile mutation must have happened while the upload was in flight");
			assert.ok(mutation.chatB);
			assert.ok(mutation.attBId);
			assertTransferRootEmpty(remoteDir);
			closeAppDb(remoteDir);

			const remoteChats = openChatStore(remoteDir);
			assert.equal(remoteChats.getChat(chatA)?.title, "Frozen Chat A");
			assert.equal(remoteChats.getChat(mutation.chatB) ?? null, null, "later live mutations must not enter the frozen snapshot");
			const resolved = resolveAttachmentFile(attA.meta.id, remoteDir);
			assert.ok(resolved);
			assert.equal(sha256File(resolved!.filePath), attA.meta.id);
			assert.equal(resolveAttachmentFile(mutation.attBId, remoteDir), null);
			assert.equal(fs.readFileSync(path.join(remoteDir, "library", "files", "notes.txt"), "utf8"), "original-v1");
			closeAppDb(remoteDir);
		} finally {
			await server.close();
		}
	});

	it("streams a ~100 MiB profile over real TCP HTTP with bounded request sizes and peak RSS", async () => {
		const desktopUserData = makeTempDir("lh-t11-large-userdata-");
		const desktopDir = path.join(desktopUserData, "data");
		const remoteDir = makeTempDir("lh-t11-large-remote-");
		fs.mkdirSync(desktopDir, { recursive: true });

		const attachment = storeAttachment({
			bytes: Buffer.concat([Buffer.from("%PDF-1.4\n", "ascii"), randomBytes(128 * 1024)]),
			filename: "large-profile.pdf",
			mimeType: "application/pdf",
			dataDir: desktopDir,
		});
		const chatId = insertChatWithAttachmentRef(desktopDir, "Large Profile Chat", attachment.meta.id, "large-profile.pdf");
		const db = getAppDb(desktopDir);
		db.prepare("INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)").run(
			"m0_t11_large_padding",
			new Date().toISOString(),
			JSON.stringify({ padding: randomBytes(27 * 1024 * 1024).toString("base64") }),
		);
		closeAppDb(desktopDir);
		const dbSize = fs.statSync(path.join(desktopDir, "learnharness.db")).size;
		assert.ok(dbSize >= 30 * 1024 * 1024, `seeded SQLite profile must be large (got ${dbSize} bytes)`);

		const libraryFilesDir = path.join(desktopDir, "library", "files");
		fs.mkdirSync(libraryFilesDir, { recursive: true });
		for (let index = 0; index < 4; index++) {
			const fileBytes = Buffer.concat([Buffer.from("%PDF-1.4\n", "ascii"), randomBytes(16 * 1024 * 1024 - 9)]);
			fs.writeFileSync(path.join(libraryFilesDir, `large-${index}.pdf`), fileBytes);
		}
		reconcileLibraryCatalog(desktopDir);
		const desktopCatalog = JSON.parse(
			fs.readFileSync(path.join(desktopDir, "library", "catalog.json"), "utf8"),
		) as { entries: Array<{ kind: string; id: string; relPath: string; sha256?: string; sizeBytes?: number }> };
		const desktopLibraryFiles = desktopCatalog.entries.filter((entry) => entry.kind === "file");
		assert.equal(desktopLibraryFiles.length, 4);
		const expectedLibrarySha = new Set(desktopLibraryFiles.map((entry) => entry.sha256!));

		const serverScript = writeChildScript(MIGRATION_SERVER_CHILD);
		const clientScript = writeChildScript(MIGRATION_CLIENT_CHILD);
		const serverHandle = spawnChild(serverScript, {
			LH_DATA_DIR: remoteDir,
			T11_REPO_ROOT: REPO_ROOT,
			T11_SERVER_MODE: "v2",
		});
		let clientHandle: ChildHandle | null = null;
		try {
			const ready = await serverHandle.waitFor<{ type: string; port: number }>("ready", 120_000);
			const origin = `http://127.0.0.1:${ready.port}`;
			clientHandle = spawnChild(clientScript, {
				T11_REPO_ROOT: REPO_ROOT,
				T11_SERVER_ORIGIN: origin,
				T11_DESKTOP_DIR: desktopDir,
				T11_USER_DATA_DIR: desktopUserData,
				T11_DRY_RUN: "false",
			});
			const resultMessage = await clientHandle.waitFor<{
				type: string;
				result: LocalMigrateResult;
				peakRss: number;
				maxRss: number;
			}>("result");
			assert.equal(resultMessage.result.ok, true, resultMessage.result.error);
			assert.equal(resultMessage.result.uploadedAttachments, 1);
			assert.equal(resultMessage.result.skippedAttachments, 0);

			const statsResponse = await fetch(`${origin}/__stats`);
			assert.equal(statsResponse.ok, true);
			const stats = (await statsResponse.json()) as {
				attachmentsPostCount: number;
				putPartCount: number;
				commitPostBytes: number;
				maxRequestBytes: number;
				maxRss: number;
				peakRss: number;
			};
			console.log(
				`[T11 large HTTP] parts=${stats.putPartCount} maxRequestBytes=${stats.maxRequestBytes} ` +
					`commitPostBytes=${stats.commitPostBytes} clientPeakRss=${resultMessage.peakRss} ` +
					`serverPeakRss=${stats.peakRss} serverMaxRss=${stats.maxRss} ` +
					`serverRssLimit=${T11_SERVER_RSS_LIMIT_BYTES} platform=${process.platform}`,
			);

			assert.equal(stats.attachmentsPostCount, 0);
			assert.ok(stats.putPartCount >= 5, `expected at least 5 archive parts, got ${stats.putPartCount}`);
			assert.ok(
				stats.maxRequestBytes <= 17 * 1024 * 1024,
				`every request must stay below 17 MiB, observed ${stats.maxRequestBytes}`,
			);
			assert.ok(stats.commitPostBytes < 4096, `commit request must stay tiny, observed ${stats.commitPostBytes}`);
			assert.ok(
				resultMessage.peakRss < 380 * 1024 * 1024,
				`client peak RSS must stay bounded, observed ${resultMessage.peakRss}`,
			);
			assert.ok(
				stats.peakRss < T11_SERVER_RSS_LIMIT_BYTES,
				`server peak RSS must stay bounded, observed ${stats.peakRss} (limit ${T11_SERVER_RSS_LIMIT_BYTES})`,
			);

			const remoteChats = openChatStore(remoteDir);
			assert.equal(remoteChats.getChat(chatId)?.title, "Large Profile Chat");
			const resolved = resolveAttachmentFile(attachment.meta.id, remoteDir);
			assert.ok(resolved);
			assert.equal(sha256File(resolved!.filePath), attachment.meta.id);
			closeAppDb(remoteDir);

			const remoteCatalog = JSON.parse(
				fs.readFileSync(path.join(remoteDir, "library", "catalog.json"), "utf8"),
			) as { entries: Array<{ kind: string; relPath: string; sha256?: string }> };
			const remoteLibraryFiles = remoteCatalog.entries.filter((entry) => entry.kind === "file");
			assert.equal(remoteLibraryFiles.length, 4);
			for (const expected of expectedLibrarySha) {
				assert.ok(
					remoteLibraryFiles.some((entry) => entry.sha256 === expected),
					`remote Study Library is missing SHA-256 ${expected}`,
				);
			}
			for (const entry of remoteLibraryFiles) {
				const filePath = path.join(remoteDir, "library", "files", ...entry.relPath.split("/"));
				assert.equal(sha256File(filePath), entry.sha256, `remote Study Library file ${entry.relPath} must match`);
			}
		} finally {
			if (clientHandle) await killChild(clientHandle.child);
			await killChild(serverHandle.child);
		}
	});

	it("is wire-compatible with the real v1 Next.js import routes over real TCP HTTP", async () => {
		const desktopUserData = makeTempDir("lh-t11-v1-userdata-");
		const desktopDir = path.join(desktopUserData, "data");
		const remoteDir = makeTempDir("lh-t11-v1-remote-");
		fs.mkdirSync(path.join(desktopDir, "chats"), { recursive: true });
		fs.writeFileSync(
			path.join(desktopDir, "chats", "chat_t11_v1.json"),
			JSON.stringify({
				id: "chat_t11_v1",
				version: CURRENT_CHAT_VERSION,
				title: "Legacy V1 Chat",
				createdAt: "2026-05-01T10:00:00.000Z",
				updatedAt: "2026-05-01T10:05:00.000Z",
				modifiedAt: "2026-05-01T10:05:00.000Z",
				messages: [],
			}),
			"utf8",
		);
		const attachment = storeAttachment({
			bytes: Buffer.from("%PDF-1.4 legacy v1 attachment", "utf8"),
			filename: "legacy-v1.pdf",
			mimeType: "application/pdf",
			dataDir: desktopDir,
		});
		fs.mkdirSync(path.join(desktopDir, "library", "files"), { recursive: true });
		fs.writeFileSync(path.join(desktopDir, "library", "files", "notes.txt"), "legacy library notes");
		reconcileLibraryCatalog(desktopDir);

		const serverScript = writeChildScript(MIGRATION_SERVER_CHILD);
		const serverHandle = spawnChild(serverScript, {
			LH_DATA_DIR: remoteDir,
			T11_REPO_ROOT: REPO_ROOT,
			T11_SERVER_MODE: "v1",
		});
		try {
			const ready = await serverHandle.waitFor<{ type: string; port: number }>("ready", 120_000);
			const origin = `http://127.0.0.1:${ready.port}`;

			const dry = await localMigrateV2.migrateLocalDataToServer({
				dataDir: desktopDir,
				userDataDir: desktopUserData,
				serverOrigin: origin,
				dryRun: true,
				fetchImpl: fetch,
			});
			assert.equal(dry.ok, true, dry.error);
			assert.equal(dry.dryRun, true);
			assert.equal(dry.uploadedAttachments, 0);
			assert.equal(fs.existsSync(path.join(remoteDir, "chats", "chat_t11_v1.json")), false);

			const live = await localMigrateV2.migrateLocalDataToServer({
				dataDir: desktopDir,
				userDataDir: desktopUserData,
				serverOrigin: origin,
				dryRun: false,
				fetchImpl: fetch,
			});
			assert.equal(live.ok, true, live.error);
			assert.equal(live.dryRun, false);
			assert.equal(live.uploadedAttachments, 1);
			assert.equal(live.skippedAttachments, 0);

			const statsResponse = await fetch(`${origin}/__stats`);
			assert.equal(statsResponse.ok, true);
			const stats = (await statsResponse.json()) as {
				attachmentsPostCount: number;
				putPartCount: number;
			};
			assert.equal(stats.attachmentsPostCount, 0, "v2 live import routes must never receive pre-uploaded attachments");
			assert.ok(stats.putPartCount >= 2, "both dry-run and live import must stream archive parts");

			// Stop the child server before inspecting SQLite from the test process.
			await killChild(serverHandle.child);

			// Since M0-07-T4, app/api/backups/import/route.ts activates through the V2 SQLite engine.
			assert.equal(fs.existsSync(path.join(remoteDir, "learnharness.db")), true);
			const remoteChats = openChatStore(remoteDir);
			const migratedChat = remoteChats.getChat("chat_t11_v1");
			assert.ok(migratedChat, "migrated legacy chat must be present in SQLite");
			assert.equal(migratedChat!.title, "Legacy V1 Chat");
			closeAppDb(remoteDir);
			const resolved = resolveAttachmentFile(attachment.meta.id, remoteDir);
			assert.ok(resolved);
			assert.equal(sha256File(resolved!.filePath), attachment.meta.id);
			assert.equal(fs.readFileSync(path.join(remoteDir, "library", "files", "notes.txt"), "utf8"), "legacy library notes");
		} finally {
			await killChild(serverHandle.child);
		}
	});
});

describe("T11 external review blockers (1-5)", () => {
	it("Blocker 1: rejects desktop snapshot when SQLite DB and Study Library mutate between DB snapshot and file copy", async () => {
		const sourceDir = makeTempDir("lh-t11-b1-src-");
		const remoteDir = makeTempDir("lh-t11-b1-remote-");
		const userDataDir = makeTempDir("lh-t11-b1-userdata-");

		const initialStore = openChatStore(sourceDir);
		const chatInitial = initialStore.createChat("Initial Chat");
		closeAppDb(sourceDir);
		fs.mkdirSync(path.join(sourceDir, "library", "files"), { recursive: true });
		fs.writeFileSync(path.join(sourceDir, "library", "files", "notes.txt"), "library-v1", "utf8");
		reconcileLibraryCatalog(sourceDir);

		const server = await startMigrationServer({ remoteDir });
		try {
			const res = await localMigrateV2.migrateLocalDataToServer({
				dataDir: sourceDir,
				userDataDir,
				serverOrigin: server.origin,
				fetchImpl: fetch,
				onAfterDbSnapshotForTest: () => {
					// Simulate a second writer advancing BOTH SQLite and Study Library between snapshot and copy.
					const writer = openChatStore(sourceDir);
					writer.createChat("Concurrent Newer Chat");
					closeAppDb(sourceDir);
					fs.writeFileSync(path.join(sourceDir, "library", "files", "notes.txt"), "library-v2-newer", "utf8");
					reconcileLibraryCatalog(sourceDir);
				},
			});

			assert.equal(res.ok, false, "mixed DB+Library snapshot must be rejected");
			assert.match(res.error ?? "", /changed during snapshot/i);
			assert.equal(server.state.putCount, 0, "inconsistent snapshot must abort before uploading any part");
			assert.equal(server.state.importPostCount, 0);
			assert.equal(openChatStore(remoteDir).getChat(chatInitial.id), null);
			assert.equal(fs.existsSync(path.join(remoteDir, "library", "files", "notes.txt")), false);
			closeAppDb(remoteDir);
		} finally {
			await server.close();
		}
	});

	it("Blocker 2: preserves V1 JSON importChunkedProfile library-before-core order when libraryTransferId is used", async (t) => {
		const sourceDir = makeTempDir("lh-t11-b2-src-");
		const targetDir = makeTempDir("lh-t11-b2-tgt-");

		fs.mkdirSync(path.join(sourceDir, "library", "files"), { recursive: true });
		const noteBytes = Buffer.from("library payload for v1 json transfer", "utf8");
		fs.writeFileSync(path.join(sourceDir, "library", "files", "study.txt"), noteBytes);
		const catalog = reconcileLibraryCatalog(sourceDir);
		const libEntry = catalog.entries.find((e) => e.kind === "file");
		assert.ok(libEntry);

		const transferId = randomUUID();
		stageLibraryTransferFile(transferId, libEntry.id, noteBytes, targetDir);
		const libraryFiles = readLibraryTransfer(transferId, targetDir);
		const chatPayload = JSON.stringify({
			id: "chat_v1_b2",
			version: CURRENT_CHAT_VERSION,
			title: "Should Not Write On Library EACCES",
			createdAt: "2026-06-01T10:00:00.000Z",
			updatedAt: "2026-06-01T10:00:00.000Z",
			modifiedAt: "2026-06-01T10:00:00.000Z",
			messages: [],
		});
		const catalogBytes = fs.readFileSync(path.join(sourceDir, "library", "catalog.json"));

		const originalMkdirSync = fs.mkdirSync;
		const fault = t.mock.method(fs, "mkdirSync", (targetPath: fs.PathLike, options?: fs.MakeDirectoryOptions) => {
			if (String(targetPath).includes(".library-stage-")) {
				const err = Object.assign(new Error("EACCES: library stage denied"), { code: "EACCES" });
				throw err;
			}
			return originalMkdirSync(targetPath, options as fs.MakeDirectoryOptions);
		});
		try {
			assert.throws(
				() =>
					importChunkedProfile({
						files: [
							{ path: "chats/chat_v1_b2.json", contentBase64: Buffer.from(chatPayload, "utf8").toString("base64") },
							{ path: "library/catalog.json", contentBase64: catalogBytes.toString("base64") },
						],
						libraryFiles,
						mode: "merge",
						dryRun: false,
						dataDir: targetDir,
					}),
				/EACCES: library stage denied/,
			);
		} finally {
			fault.mock.restore();
			clearLibraryTransfer(transferId, targetDir);
		}

		assert.equal(
			fs.existsSync(path.join(targetDir, "chats", "chat_v1_b2.json")),
			false,
			"V1 JSON import with libraryTransferId must fail Library staging BEFORE writing chats",
		);
	});

	it("Blocker 3: V1 Next.js /api/backups/import route rejects mismatched archiveSha256 before activation", async () => {
		const desktopUserData = makeTempDir("lh-t11-b3-userdata-");
		const desktopDir = path.join(desktopUserData, "data");
		const remoteDir = makeTempDir("lh-t11-b3-remote-");
		fs.mkdirSync(path.join(desktopDir, "chats"), { recursive: true });
		fs.writeFileSync(
			path.join(desktopDir, "chats", "chat_t11_b3.json"),
			JSON.stringify({
				id: "chat_t11_b3",
				version: CURRENT_CHAT_VERSION,
				title: "Must Not Import On Bad Hash",
				createdAt: "2026-06-01T10:00:00.000Z",
				updatedAt: "2026-06-01T10:00:00.000Z",
				modifiedAt: "2026-06-01T10:00:00.000Z",
				messages: [],
			}),
			"utf8",
		);

		const serverScript = writeChildScript(MIGRATION_SERVER_CHILD);
		const serverHandle = spawnChild(serverScript, {
			LH_DATA_DIR: remoteDir,
			T11_REPO_ROOT: REPO_ROOT,
			T11_SERVER_MODE: "v1",
		});
		try {
			const ready = await serverHandle.waitFor<{ type: string; port: number }>("ready", 120_000);
			const origin = `http://127.0.0.1:${ready.port}`;

			const badShaFetch: typeof fetch = async (input, init) => {
				const url = new URL(String(input));
				if (url.pathname === "/api/backups/import" && init?.method === "POST" && typeof init.body === "string") {
					const parsed = JSON.parse(init.body) as Record<string, unknown>;
					parsed.archiveSha256 = "0".repeat(64);
					return fetch(input, { ...init, body: JSON.stringify(parsed) });
				}
				return fetch(input, init);
			};

			const res = await localMigrateV2.migrateLocalDataToServer({
				dataDir: desktopDir,
				userDataDir: desktopUserData,
				serverOrigin: origin,
				dryRun: false,
				fetchImpl: badShaFetch,
			});

			assert.equal(res.ok, false, "V1 import route must reject a mismatched archiveSha256");
			assert.match(res.error ?? "", /integrity check failed/i);
			assert.equal(fs.existsSync(path.join(remoteDir, "chats", "chat_t11_b3.json")), false);
		} finally {
			await killChild(serverHandle.child);
		}
	});

	it("Blocker 4: v0.8 desktop migration to V1 route rejects a chat referencing a missing attachment", async () => {
		const desktopUserData = makeTempDir("lh-t11-b4-userdata-");
		const desktopDir = path.join(desktopUserData, "data");
		const remoteDir = makeTempDir("lh-t11-b4-remote-");
		const missingAttId = "a".repeat(64);
		fs.mkdirSync(path.join(desktopDir, "chats"), { recursive: true });
		fs.writeFileSync(
			path.join(desktopDir, "chats", "chat_t11_b4.json"),
			JSON.stringify({
				id: "chat_t11_b4",
				version: CURRENT_CHAT_VERSION,
				title: "Chat With Missing Attachment",
				createdAt: "2026-06-01T10:00:00.000Z",
				updatedAt: "2026-06-01T10:00:00.000Z",
				modifiedAt: "2026-06-01T10:00:00.000Z",
				messages: [
					{
						id: "msg_b4",
						role: "user",
						timestamp: Date.parse("2026-06-01T10:00:00.000Z"),
						content: [{ type: "text", text: `Look at /api/attachments/${missingAttId}` }],
					},
				],
			}),
			"utf8",
		);

		const serverScript = writeChildScript(MIGRATION_SERVER_CHILD);
		const serverHandle = spawnChild(serverScript, {
			LH_DATA_DIR: remoteDir,
			T11_REPO_ROOT: REPO_ROOT,
			T11_SERVER_MODE: "v1",
		});
		try {
			const ready = await serverHandle.waitFor<{ type: string; port: number }>("ready", 120_000);
			const origin = `http://127.0.0.1:${ready.port}`;

			const res = await localMigrateV2.migrateLocalDataToServer({
				dataDir: desktopDir,
				userDataDir: desktopUserData,
				serverOrigin: origin,
				dryRun: false,
				fetchImpl: fetch,
			});

			assert.equal(res.ok, false, "v0.8 migration with missing referenced attachment must fail closed");
			assert.match(res.error ?? "", /attachment integrity/i);
			assert.equal(fs.existsSync(path.join(remoteDir, "chats", "chat_t11_b4.json")), false);
		} finally {
			await killChild(serverHandle.child);
		}
	});

	it("Blocker 5: hard process exit after V2 DB swap leaves zero orphaned transfer archive in tmpdir or targetDir after recovery", async () => {
		const sourceDir = makeTempDir("lh-t11-b5-src-");
		const remoteDir = makeTempDir("lh-t11-b5-remote-");
		const customTmpDir = makeTempDir("lh-t11-b5-tmpdir-");

		const srcAtt = storeAttachment({
			bytes: Buffer.from("%PDF-1.4 b5 incoming", "utf8"),
			filename: "b5.pdf",
			mimeType: "application/pdf",
			dataDir: sourceDir,
		});
		insertChatWithAttachmentRef(sourceDir, "B5 Incoming Chat", srcAtt.meta.id, "b5.pdf");
		closeAppDb(sourceDir);

		const snap = createBackupSnapshotV2({ dataDir: sourceDir, reason: "manual" });
		const archiveBytes = fs.readFileSync(path.join(sourceDir, ".backups", `${snap.id}.tar.gz`));
		const archiveSha = sha256Hex(archiveBytes);

		const tgtAtt = storeAttachment({
			bytes: Buffer.from("%PDF-1.4 b5 target", "utf8"),
			filename: "b5-tgt.pdf",
			mimeType: "application/pdf",
			dataDir: remoteDir,
		});
		const tgtChat = insertChatWithAttachmentRef(remoteDir, "B5 Target Chat", tgtAtt.meta.id, "b5-tgt.pdf");
		closeAppDb(remoteDir);

		const transferId = randomUUID();
		stageLibraryTransferFile(transferId, "part_000000", archiveBytes, remoteDir);

		const crashScript = writeChildScript(String.raw`
			import path from "node:path";
			import { pathToFileURL } from "node:url";
			const repoRoot = process.env.T11_REPO_ROOT;
			const backupsV2 = await import(pathToFileURL(path.join(repoRoot, "src/server/backups-v2.ts")).href);
			await backupsV2.importArchiveTransferV2Async({
				archiveTransferId: process.env.T11_TRANSFER_ID,
				partCount: 1,
				expectedArchiveSha256: process.env.T11_ARCHIVE_SHA,
				mode: "merge",
				dryRun: false,
				dataDir: process.env.T11_REMOTE_DIR,
				onAfterDbSwapForTest: () => {
					process.exit(42);
				},
			});
		`);
		const child = spawn(process.execPath, ["--import", "tsx", crashScript], {
			cwd: REPO_ROOT,
			env: {
				...process.env,
				TEMP: customTmpDir,
				TMP: customTmpDir,
				TMPDIR: customTmpDir,
				T11_REPO_ROOT: REPO_ROOT,
				T11_REMOTE_DIR: remoteDir,
				T11_TRANSFER_ID: transferId,
				T11_ARCHIVE_SHA: archiveSha,
			},
			stdio: ["ignore", "pipe", "pipe"],
		});
		const [exitCode] = await once(child, "exit");
		assert.equal(exitCode, 42, "child must crash with exit code 42 right after DB swap");

		clearLibraryTransfer(transferId, remoteDir);
		recoverInterruptedBackupRestoreV2(remoteDir);
		closeAppDb(remoteDir);

		assert.deepEqual(
			fs.readdirSync(customTmpDir).filter((name) => name.endsWith(".tar.gz") || name.startsWith("lh-")),
			[],
			"hard crash after V2 DB swap must not leave an assembled transfer archive in os.tmpdir()",
		);
		assert.deepEqual(
			fs.readdirSync(remoteDir).filter((name) => name.startsWith(".restore-")),
			[],
			"recovery must clean up rollback, staging, and transfer archive files inside targetDir",
		);
		assert.equal(openChatStore(remoteDir).getChat(tgtChat)?.title, "B5 Target Chat");
		assert.equal(resolveAttachmentFile(srcAtt.meta.id, remoteDir), null);
		closeAppDb(remoteDir);
	});

	it("Blocker 1b: rejects a WAL-only commit landing immediately after VACUUM INTO before post-snapshot fingerprint (live and dry-run)", async () => {
		for (const dryRun of [false, true]) {
			const sourceDir = makeTempDir(`lh-t11-b1b-src-${dryRun ? "dry" : "live"}-`);
			const remoteDir = makeTempDir(`lh-t11-b1b-remote-${dryRun ? "dry" : "live"}-`);
			const userDataDir = makeTempDir(`lh-t11-b1b-userdata-${dryRun ? "dry" : "live"}-`);

			const store = openChatStore(sourceDir);
			const initialChat = store.createChat("Row 1 Before Vacuum");
			// Keep WAL active without closing store yet, or reopen via separate writer on hook.
			closeAppDb(sourceDir);

			const server = await startMigrationServer({ remoteDir });
			let rawWalDb: DatabaseSync | null = null;
			try {
				const res = await localMigrateV2.migrateLocalDataToServer({
					dataDir: sourceDir,
					userDataDir,
					serverOrigin: server.origin,
					dryRun,
					fetchImpl: fetch,
					onAfterVacuumIntoForTest: () => {
						// WAL-only commit landing right after VACUUM INTO closes, BEFORE post-snapshot fingerprint!
						// Open SQLite directly without .profile.lock so verifySqliteSnapshotUnchanged is exercised.
						rawWalDb = new DatabaseSync(path.join(sourceDir, "learnharness.db"));
						rawWalDb.exec("PRAGMA wal_autocheckpoint = 0;");
						const nowIso = new Date().toISOString();
						rawWalDb
							.prepare(
								"INSERT INTO chats (id, version, title, created_at, updated_at, modified_at) VALUES (?, ?, ?, ?, ?, ?)",
							)
							.run(
								"chat_wal_after_vacuum",
								CURRENT_CHAT_VERSION,
								"Row 2 After Vacuum WAL Only",
								nowIso,
								nowIso,
								nowIso,
							);
						// Do not checkpoint/close yet so the commit lives in WAL only!
					},
				});

				assert.equal(res.ok, false, `WAL-only commit after VACUUM INTO must abort (${dryRun ? "dry-run" : "live"})`);
				assert.match(res.error ?? "", /changed during snapshot/i);
				assert.equal(server.state.putCount, 0, "stale DB snapshot must abort before any upload");
				assert.equal(server.state.importPostCount, 0);
				assert.equal(openChatStore(remoteDir).getChat(initialChat.id), null);
				if (!dryRun) {
					const localBackupsDir = path.join(userDataDir, "local-backups");
					const leftBackups = fs.existsSync(localBackupsDir) ? fs.readdirSync(localBackupsDir) : [];
					assert.deepEqual(leftBackups, [], "inconsistent safety copy must be cleaned up");
				}
				closeAppDb(sourceDir);
				closeAppDb(remoteDir);
			} finally {
				try { (rawWalDb as DatabaseSync | null)?.close(); } catch { /* ignore */ }
				await server.close();
			}
		}
	});

	it("Blocker 4b: rejects >1 MiB goal materials[].attachmentId and >1 MiB JSON-escaped attachment URL before upload", async () => {
		const missingAttId = "b".repeat(64);
		const bigPadding = "x".repeat(1_200_000);

		// Case A: >1 MiB legacy v0.8 goal with materials[].attachmentId -> must fail closed BEFORE upload
		{
			const desktopUserData = makeTempDir("lh-t11-b4b-goal-ud-");
			const desktopDir = path.join(desktopUserData, "data");
			const remoteDir = makeTempDir("lh-t11-b4b-goal-remote-");
			fs.mkdirSync(path.join(desktopDir, "goals"), { recursive: true });
			fs.writeFileSync(
				path.join(desktopDir, "goals", "goal_big.json"),
				JSON.stringify({
					id: "goal_big",
					kind: "exam",
					title: "Big Goal",
					padding: bigPadding,
					materials: [{ id: "mat_1", name: "missing.pdf", attachmentId: missingAttId }],
				}),
				"utf8",
			);

			const server = await startMigrationServer({ remoteDir });
			try {
				const res = await localMigrateV2.migrateLocalDataToServer({
					dataDir: desktopDir,
					userDataDir: desktopUserData,
					serverOrigin: server.origin,
					fetchImpl: fetch,
				});
				assert.equal(res.ok, false, ">1 MiB goal with missing materials[].attachmentId must fail closed");
				assert.match(res.error ?? "", /attachment integrity/i);
				assert.equal(server.state.putCount, 0, "must fail before uploading any part");
			} finally {
				await server.close();
			}
		}

		// Case B: >1 MiB legacy v0.8 chat with JSON-escaped \/api\/attachments\/<sha256> URL -> must fail closed BEFORE upload
		{
			const desktopUserData = makeTempDir("lh-t11-b4b-chat-ud-");
			const desktopDir = path.join(desktopUserData, "data");
			const remoteDir = makeTempDir("lh-t11-b4b-chat-remote-");
			fs.mkdirSync(path.join(desktopDir, "chats"), { recursive: true });
			const escapedChatJson = `{"id":"chat_big_escaped","version":${CURRENT_CHAT_VERSION},"title":"Escaped Big Chat","createdAt":"2026-06-01T10:00:00.000Z","updatedAt":"2026-06-01T10:00:00.000Z","modifiedAt":"2026-06-01T10:00:00.000Z","padding":"${bigPadding}","messages":[{"id":"m1","role":"user","timestamp":1780308000000,"content":[{"type":"text","text":"See \\/api\\/attachments\\/${missingAttId}"}]}]}`;
			fs.writeFileSync(path.join(desktopDir, "chats", "chat_big_escaped.json"), escapedChatJson, "utf8");

			const server = await startMigrationServer({ remoteDir });
			try {
				const res = await localMigrateV2.migrateLocalDataToServer({
					dataDir: desktopDir,
					userDataDir: desktopUserData,
					serverOrigin: server.origin,
					fetchImpl: fetch,
				});
				assert.equal(res.ok, false, ">1 MiB chat with JSON-escaped attachment URL must fail closed");
				assert.match(res.error ?? "", /attachment integrity/i);
				assert.equal(server.state.putCount, 0, "must fail before uploading any part");
			} finally {
				await server.close();
			}
		}
	});

	it("Blocker 5b: concurrent live importArchiveTransferV2Async calls do not delete each other's assembling archive", async () => {
		const src1Dir = makeTempDir("lh-t11-b5b-src1-");
		const src2Dir = makeTempDir("lh-t11-b5b-src2-");
		const targetDir = makeTempDir("lh-t11-b5b-tgt-");

		const att1 = storeAttachment({
			bytes: pdfBytes(512 * 1024, "b5b-1"),
			filename: "b5b-1.pdf",
			mimeType: "application/pdf",
			dataDir: src1Dir,
		});
		const chat1 = insertChatWithAttachmentRef(src1Dir, "Concurrent Import 1", att1.meta.id, "b5b-1.pdf");
		closeAppDb(src1Dir);
		const snap1 = createBackupSnapshotV2({ dataDir: src1Dir, reason: "manual" });
		const archive1 = fs.readFileSync(path.join(src1Dir, ".backups", `${snap1.id}.tar.gz`));

		const att2 = storeAttachment({
			bytes: Buffer.from("%PDF-1.4 b5b-2 tiny", "utf8"),
			filename: "b5b-2.pdf",
			mimeType: "application/pdf",
			dataDir: src2Dir,
		});
		insertChatWithAttachmentRef(src2Dir, "Concurrent Import 2", att2.meta.id, "b5b-2.pdf");
		closeAppDb(src2Dir);
		const snap2 = createBackupSnapshotV2({ dataDir: src2Dir, reason: "manual" });
		const archive2 = fs.readFileSync(path.join(src2Dir, ".backups", `${snap2.id}.tar.gz`));

		const transfer1 = randomUUID();
		const transfer2 = randomUUID();
		// Split archive1 into multiple parts so assembly takes multiple async I/O ticks while transfer2 starts immediately.
		const partSize1 = Math.max(1, Math.ceil(archive1.length / 8));
		let partCount1 = 0;
		for (let offset = 0; offset < archive1.length; offset += partSize1) {
			stageLibraryTransferFile(
				transfer1,
				`part_${String(partCount1).padStart(6, "0")}`,
				archive1.subarray(offset, Math.min(archive1.length, offset + partSize1)),
				targetDir,
			);
			partCount1++;
		}
		stageLibraryTransferFile(transfer2, "part_000000", archive2, targetDir);

		const [first, second] = await Promise.allSettled([
			importArchiveTransferV2Async({
				archiveTransferId: transfer1,
				partCount: partCount1,
				expectedArchiveSha256: sha256Hex(archive1),
				mode: "merge",
				dryRun: false,
				dataDir: targetDir,
			}),
			importArchiveTransferV2Async({
				archiveTransferId: transfer2,
				partCount: 1,
				expectedArchiveSha256: sha256Hex(archive2),
				mode: "merge",
				dryRun: false,
				dataDir: targetDir,
			}),
		]);
		clearLibraryTransfer(transfer1, targetDir);
		clearLibraryTransfer(transfer2, targetDir);

		assert.equal(first.status, "fulfilled", `first live import must succeed cleanly without ENOENT: ${first.status === "rejected" ? String(first.reason) : ""}`);
		assert.equal(second.status, "rejected", "second concurrent live import must be rejected with conflict");
		assert.match(String(second.reason), /already in progress|conflict|lock/i);
		assert.equal(openChatStore(targetDir).getChat(chat1)?.title, "Concurrent Import 1");
		assert.deepEqual(fs.readdirSync(targetDir).filter((name) => name.startsWith(".restore-")), []);
		closeAppDb(targetDir);
	});

	it("Blocker 1c: rejects a WAL-only edit using embedded NUL bytes across two SQLite TEXT columns (live and dry-run)", async () => {
		for (const dryRun of [false, true]) {
			const sourceDir = makeTempDir(`lh-t11-b1c-src-${dryRun ? "dry" : "live"}-`);
			const remoteDir = makeTempDir(`lh-t11-b1c-remote-${dryRun ? "dry" : "live"}-`);
			const userDataDir = makeTempDir(`lh-t11-b1c-userdata-${dryRun ? "dry" : "live"}-`);

			// Seed SQLite profile with two regular TEXT columns (`subject`, `topic`) whose old/new values collide under NUL-delimited hashing.
			const store = openChatStore(sourceDir);
			const chat = store.createChat("NUL Boundary Chat");
			const db = getAppDb(sourceDir);
			db.prepare("UPDATE chats SET subject = ?, topic = ? WHERE id = ?").run(
				"Math",
				"Algebra\0topic=string:Calculus",
				chat.id,
			);
			closeAppDb(sourceDir);

			const server = await startMigrationServer({ remoteDir });
			let rawWalDb: DatabaseSync | null = null;
			try {
				const res = await localMigrateV2.migrateLocalDataToServer({
					dataDir: sourceDir,
					userDataDir,
					serverOrigin: server.origin,
					dryRun,
					fetchImpl: fetch,
					onAfterVacuumIntoForTest: () => {
						rawWalDb = new DatabaseSync(path.join(sourceDir, "learnharness.db"));
						rawWalDb.exec("PRAGMA wal_autocheckpoint = 0;");
						rawWalDb
							.prepare("UPDATE chats SET subject = ?, topic = ? WHERE id = ?")
							.run("Math\0topic=string:Algebra", "Calculus", chat.id);
						// Leave WAL open without .profile.lock so only WAL changed!
					},
				});

				assert.equal(res.ok, false, `NUL-colliding WAL edit must abort (${dryRun ? "dry-run" : "live"})`);
				assert.match(res.error ?? "", /changed during snapshot/i);
				assert.equal(server.state.putCount, 0, "must abort before uploading any part");
				assert.equal(server.state.importPostCount, 0);
				closeAppDb(sourceDir);
				closeAppDb(remoteDir);
			} finally {
				try { (rawWalDb as DatabaseSync | null)?.close(); } catch { /* ignore */ }
				await server.close();
			}
		}
	});

	it("Blocker 1d: rejects WAL-only raw TEXT byte changes (EFBFBD -> 80) and INTEGER 1 -> REAL 1.0 changes (live and dry-run)", async () => {
		for (const dryRun of [false, true]) {
			// Case A: raw invalid-UTF-8 TEXT bytes that both decode to U+FFFD in JS
			{
				const sourceDir = makeTempDir(`lh-t11-b1d-utf8-src-${dryRun ? "dry" : "live"}-`);
				const remoteDir = makeTempDir(`lh-t11-b1d-utf8-remote-${dryRun ? "dry" : "live"}-`);
				const userDataDir = makeTempDir(`lh-t11-b1d-utf8-ud-${dryRun ? "dry" : "live"}-`);

				const store = openChatStore(sourceDir);
				const chat = store.createChat("Raw Text Bytes Chat");
				const db = getAppDb(sourceDir);
				db.prepare("UPDATE chats SET subject = CAST(X'EFBFBD' AS TEXT) WHERE id = ?").run(chat.id);
				closeAppDb(sourceDir);

				const server = await startMigrationServer({ remoteDir });
				let rawWalDb: DatabaseSync | null = null;
				try {
					const res = await localMigrateV2.migrateLocalDataToServer({
						dataDir: sourceDir,
						userDataDir,
						serverOrigin: server.origin,
						dryRun,
						fetchImpl: fetch,
						onAfterVacuumIntoForTest: () => {
							rawWalDb = new DatabaseSync(path.join(sourceDir, "learnharness.db"));
							rawWalDb.exec("PRAGMA wal_autocheckpoint = 0;");
							rawWalDb.prepare("UPDATE chats SET subject = CAST(X'80' AS TEXT) WHERE id = ?").run(chat.id);
						},
					});

					assert.equal(res.ok, false, `raw TEXT byte WAL edit must abort (${dryRun ? "dry-run" : "live"})`);
					assert.match(res.error ?? "", /changed during snapshot/i);
					assert.equal(server.state.putCount, 0);
					assert.equal(server.state.importPostCount, 0);
					if (!dryRun) {
						const localBackupsDir = path.join(userDataDir, "local-backups");
						assert.deepEqual(fs.existsSync(localBackupsDir) ? fs.readdirSync(localBackupsDir) : [], []);
					}
					closeAppDb(sourceDir);
					closeAppDb(remoteDir);
				} finally {
					try { (rawWalDb as DatabaseSync | null)?.close(); } catch { /* ignore */ }
					await server.close();
				}
			}

			// Case B: SQLite INTEGER 1 -> REAL 1.0 in an untyped column
			{
				const sourceDir = makeTempDir(`lh-t11-b1d-num-src-${dryRun ? "dry" : "live"}-`);
				const remoteDir = makeTempDir(`lh-t11-b1d-num-remote-${dryRun ? "dry" : "live"}-`);
				const userDataDir = makeTempDir(`lh-t11-b1d-num-ud-${dryRun ? "dry" : "live"}-`);

				const store = openChatStore(sourceDir);
				store.createChat("Int vs Real Chat");
				const db = getAppDb(sourceDir);
				db.exec("CREATE TABLE IF NOT EXISTS custom_untyped (id INTEGER PRIMARY KEY, val); INSERT INTO custom_untyped (id, val) VALUES (1, 1);");
				closeAppDb(sourceDir);

				const server = await startMigrationServer({ remoteDir });
				let rawWalDb: DatabaseSync | null = null;
				try {
					const res = await localMigrateV2.migrateLocalDataToServer({
						dataDir: sourceDir,
						userDataDir,
						serverOrigin: server.origin,
						dryRun,
						fetchImpl: fetch,
						onAfterVacuumIntoForTest: () => {
							rawWalDb = new DatabaseSync(path.join(sourceDir, "learnharness.db"));
							rawWalDb.exec("PRAGMA wal_autocheckpoint = 0;");
							rawWalDb.exec("UPDATE custom_untyped SET val = 1.0 WHERE id = 1;");
						},
					});

					assert.equal(res.ok, false, `INTEGER 1 -> REAL 1.0 WAL edit must abort (${dryRun ? "dry-run" : "live"})`);
					assert.match(res.error ?? "", /changed during snapshot/i);
					assert.equal(server.state.putCount, 0);
					assert.equal(server.state.importPostCount, 0);
					if (!dryRun) {
						const localBackupsDir = path.join(userDataDir, "local-backups");
						assert.deepEqual(fs.existsSync(localBackupsDir) ? fs.readdirSync(localBackupsDir) : [], []);
					}
					closeAppDb(sourceDir);
					closeAppDb(remoteDir);
				} finally {
					try { (rawWalDb as DatabaseSync | null)?.close(); } catch { /* ignore */ }
					await server.close();
				}
			}
		}
	});

	it("Blocker 1e: rejects WAL-only true rowid changes even when a table declares a column named _rowid_ (live and dry-run)", async () => {
		for (const dryRun of [false, true]) {
			const sourceDir = makeTempDir(`lh-t11-b1e-src-${dryRun ? "dry" : "live"}-`);
			const remoteDir = makeTempDir(`lh-t11-b1e-remote-${dryRun ? "dry" : "live"}-`);
			const userDataDir = makeTempDir(`lh-t11-b1e-ud-${dryRun ? "dry" : "live"}-`);

			const store = openChatStore(sourceDir);
			store.createChat("Shadowed Rowid Chat");
			const db = getAppDb(sourceDir);
			db.exec(
				"CREATE TABLE custom_shadow (_rowid_ TEXT, payload TEXT); INSERT INTO custom_shadow (rowid, _rowid_, payload) VALUES (10, 'same-col', 'same-payload');",
			);
			closeAppDb(sourceDir);

			const server = await startMigrationServer({ remoteDir });
			let rawWalDb: DatabaseSync | null = null;
			try {
				const res = await localMigrateV2.migrateLocalDataToServer({
					dataDir: sourceDir,
					userDataDir,
					serverOrigin: server.origin,
					dryRun,
					fetchImpl: fetch,
					onAfterVacuumIntoForTest: () => {
						rawWalDb = new DatabaseSync(path.join(sourceDir, "learnharness.db"));
						rawWalDb.exec("PRAGMA wal_autocheckpoint = 0;");
						rawWalDb.exec("UPDATE custom_shadow SET rowid = 20 WHERE rowid = 10;");
					},
				});

				assert.equal(res.ok, false, `true rowid change on table with _rowid_ column must abort (${dryRun ? "dry-run" : "live"})`);
				assert.match(res.error ?? "", /changed during snapshot/i);
				assert.equal(server.state.putCount, 0);
				assert.equal(server.state.importPostCount, 0);
				if (!dryRun) {
					const localBackupsDir = path.join(userDataDir, "local-backups");
					assert.deepEqual(fs.existsSync(localBackupsDir) ? fs.readdirSync(localBackupsDir) : [], []);
				}
				closeAppDb(sourceDir);
				closeAppDb(remoteDir);
			} finally {
				try { (rawWalDb as DatabaseSync | null)?.close(); } catch { /* ignore */ }
				await server.close();
			}
		}
	});

	it("Blocker 1f: rejects WAL-only true rowid changes when generated VIRTUAL/STORED columns shadow rowid/_rowid_ (live and dry-run)", async () => {
		const cases = [
			{
				label: "virtual-rowid",
				ddl: "CREATE TABLE custom_gen_v (payload TEXT, rowid TEXT GENERATED ALWAYS AS ('same') VIRTUAL); INSERT INTO custom_gen_v (_rowid_, payload) VALUES (10, 'p');",
				update: "UPDATE custom_gen_v SET _rowid_ = 20 WHERE _rowid_ = 10;",
			},
			{
				label: "stored-_rowid_",
				ddl: "CREATE TABLE custom_gen_s (rowid TEXT, payload TEXT, _rowid_ TEXT GENERATED ALWAYS AS ('same') STORED); INSERT INTO custom_gen_s (oid, rowid, payload) VALUES (10, 'r', 'p');",
				update: "UPDATE custom_gen_s SET oid = 20 WHERE oid = 10;",
			},
		];
		for (const testCase of cases) {
			for (const dryRun of [false, true]) {
				const sourceDir = makeTempDir(`lh-t11-b1f-${testCase.label}-src-${dryRun ? "dry" : "live"}-`);
				const remoteDir = makeTempDir(`lh-t11-b1f-${testCase.label}-remote-${dryRun ? "dry" : "live"}-`);
				const userDataDir = makeTempDir(`lh-t11-b1f-${testCase.label}-ud-${dryRun ? "dry" : "live"}-`);

				const store = openChatStore(sourceDir);
				store.createChat(`Generated Alias ${testCase.label}`);
				const db = getAppDb(sourceDir);
				db.exec(testCase.ddl);
				closeAppDb(sourceDir);

				const server = await startMigrationServer({ remoteDir });
				let rawWalDb: DatabaseSync | null = null;
				try {
					const res = await localMigrateV2.migrateLocalDataToServer({
						dataDir: sourceDir,
						userDataDir,
						serverOrigin: server.origin,
						dryRun,
						fetchImpl: fetch,
						onAfterVacuumIntoForTest: () => {
							rawWalDb = new DatabaseSync(path.join(sourceDir, "learnharness.db"));
							rawWalDb.exec("PRAGMA wal_autocheckpoint = 0;");
							rawWalDb.exec(testCase.update);
						},
					});

					assert.equal(res.ok, false, `generated alias ${testCase.label} WAL rowid change must abort (${dryRun ? "dry-run" : "live"})`);
					assert.match(res.error ?? "", /changed during snapshot/i);
					assert.equal(server.state.putCount, 0);
					assert.equal(server.state.importPostCount, 0);
					if (!dryRun) {
						const localBackupsDir = path.join(userDataDir, "local-backups");
						assert.deepEqual(fs.existsSync(localBackupsDir) ? fs.readdirSync(localBackupsDir) : [], []);
					}
					closeAppDb(sourceDir);
					closeAppDb(remoteDir);
				} finally {
					try { (rawWalDb as DatabaseSync | null)?.close(); } catch { /* ignore */ }
					await server.close();
				}
			}
		}
	});

	it("Blocker 1g: rejects WAL-only true rowid change even when all three aliases (rowid, _rowid_, oid) are shadowed (live and dry-run)", async () => {
		for (const dryRun of [false, true]) {
			const sourceDir = makeTempDir(`lh-t11-b1g-src-${dryRun ? "dry" : "live"}-`);
			const remoteDir = makeTempDir(`lh-t11-b1g-remote-${dryRun ? "dry" : "live"}-`);
			const userDataDir = makeTempDir(`lh-t11-b1g-ud-${dryRun ? "dry" : "live"}-`);

			const store = openChatStore(sourceDir);
			store.createChat("All Three Rowid Aliases Shadowed");
			const db = getAppDb(sourceDir);
			db.exec(`
				CREATE TABLE h (
					payload TEXT UNIQUE,
					rowid TEXT GENERATED ALWAYS AS ('same') VIRTUAL,
					_rowid_ TEXT,
					oid TEXT
				);
				INSERT INTO h (payload, _rowid_, oid) VALUES ('p', 'same', 'same');
			`);
			closeAppDb(sourceDir);

			const server = await startMigrationServer({ remoteDir });
			let rawWalDb: DatabaseSync | null = null;
			try {
				const res = await localMigrateV2.migrateLocalDataToServer({
					dataDir: sourceDir,
					userDataDir,
					serverOrigin: server.origin,
					dryRun,
					fetchImpl: fetch,
					onAfterVacuumIntoForTest: () => {
						rawWalDb = new DatabaseSync(path.join(sourceDir, "learnharness.db"));
						rawWalDb.exec("PRAGMA wal_autocheckpoint = 0;");
						rawWalDb.exec("INSERT OR REPLACE INTO h (payload, _rowid_, oid) VALUES ('p', 'same', 'same');");
					},
				});

				assert.equal(res.ok, false, `all-3-aliases-shadowed WAL rowid change must abort (${dryRun ? "dry-run" : "live"})`);
				assert.match(res.error ?? "", /changed during snapshot/i);
				assert.equal(server.state.putCount, 0);
				assert.equal(server.state.importPostCount, 0);
				if (!dryRun) {
					const localBackupsDir = path.join(userDataDir, "local-backups");
					assert.deepEqual(fs.existsSync(localBackupsDir) ? fs.readdirSync(localBackupsDir) : [], []);
				}
				closeAppDb(sourceDir);
				closeAppDb(remoteDir);
			} finally {
				try { (rawWalDb as DatabaseSync | null)?.close(); } catch { /* ignore */ }
				await server.close();
			}
		}
	});
});
