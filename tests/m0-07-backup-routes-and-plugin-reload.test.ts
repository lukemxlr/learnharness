/**
 * M0-07-T4 acceptance suite — Backup API routes, transfer lifetime & atomic plugin reload.
 *
 * All profiles live in isolated temp directories via `LH_DATA_DIR`; no real user profile is touched.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-07-t4-"));
const DATA_DIR = path.join(TEST_ROOT, "profile");
fs.mkdirSync(DATA_DIR, { recursive: true });
process.env.LH_DATA_DIR = DATA_DIR;
(process.env as Record<string, string | undefined>).NODE_ENV = "test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const { CURRENT_CHAT_VERSION } = await import("../src/core/contracts/chat.ts");
const { withAppReadTransaction } = await import("../src/store/sqlite/db.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { createSqliteJobStore } = await import("../src/store/sqlite/jobs.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const {
	getProfileHealth,
	ProfileQuarantinedError,
	releaseAllProfileLocks,
} = await import("../src/store/sqlite/profile-lock.ts");
const { createBackupSnapshot: createLegacyV1Backup } = await import("../src/server/backups.ts");
const {
	BackupNotFoundError,
	BackupPayloadTooLargeError,
	createBackupSnapshotV2Async,
	deleteBackupSnapshotV2,
	getBackupHttpStatus,
	inspectDataDirCountsV2,
	openBackupArchiveStreamV2,
	restoreFromArchiveSourceV2Async,
} = await import("../src/server/backups-v2.ts");
const { BackupConflictError } = await import("../src/server/backup-guards.ts");
const {
	assembleBackupTransferToFile,
	isLibraryTransferPinned,
	LibraryValidationError,
	readLibraryTransfer,
	reconcileLibraryCatalog,
	resolveLibraryQuotaBytes,
	stageLibraryTransferFile,
	withPinnedLibraryTransfer,
} = await import("../src/server/library.ts");
const { getPluginHost, initializePlugins, reloadPluginsAfterDataChange } = await import("../src/server/plugins.ts");
const { getOrBuildActivityIndex } = await import("../src/server/activity-index.ts");
const backupRoutes = await import("../app/api/backups/route.ts");
const backupIdRoutes = await import("../app/api/backups/[id]/route.ts");
const backupRestoreRoutes = await import("../app/api/backups/[id]/restore/route.ts");
const backupImportRoutes = await import("../app/api/backups/import/route.ts");
const backupImportLibraryRoutes = await import("../app/api/backups/import/library/route.ts");

const createdDirs: string[] = [TEST_ROOT];
let dataDirLease: { release(): void } | null = null;

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	createdDirs.push(dir);
	return dir;
}

function sha256Hex(bytes: Buffer | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function bootstrap(dir: string): void {
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
}

function seedProfile(dir: string, marker: string): { chatId: string; jobId: string } {
	const chat = createSqliteChatStore(dir).createChat(`Session ${marker}`);
	const job = createSqliteJobStore(dir).createJob({
		kind: "research",
		chatId: chat.id,
		toolCallId: `tc_${marker}`,
		activity: `queued-${marker}`,
	});
	return { chatId: chat.id, jobId: job.id };
}

function dbCounts(dir: string): { chats: number; jobs: number } {
	return withAppReadTransaction((db) => {
		const count = (table: string): number =>
			Number((db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c);
		return { chats: count("chats"), jobs: count("jobs") };
	}, dir);
}

function dbChatIds(dir: string): string[] {
	return withAppReadTransaction((db) => {
		return (db.prepare("SELECT id FROM chats ORDER BY id").all() as Array<{ id: string }>).map((row) => row.id);
	}, dir);
}

/** Hash every file (relative path + bytes) so any byte-level mutation is detected. */
function snapshotTree(root: string): Map<string, string> {
	const snapshot = new Map<string, string>();
	const walk = (dir: string, rel: string): void => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			const abs = path.join(dir, entry.name);
			const next = rel ? `${rel}/${entry.name}` : entry.name;
			if (entry.isDirectory()) walk(abs, next);
			else if (entry.isFile()) snapshot.set(next, sha256Hex(fs.readFileSync(abs)));
		}
	};
	walk(root, "");
	return snapshot;
}

function legacyChatJson(id: string, title: string): Buffer {
	return Buffer.from(JSON.stringify({
		id,
		version: CURRENT_CHAT_VERSION,
		title,
		createdAt: "2026-06-01T10:00:00.000Z",
		updatedAt: "2026-06-01T10:00:00.000Z",
		modifiedAt: "2026-06-01T10:00:00.000Z",
		messages: [],
	}), "utf8");
}

function createV1ArchiveBytes(): { bytes: Buffer; chatId: string; id: string } {
	const sourceDir = makeTempDir("lh-t4-v1-src-");
	const chatId = `chat_v1_route_${randomUUID().slice(0, 8)}`;
	fs.mkdirSync(path.join(sourceDir, "chats"), { recursive: true });
	fs.writeFileSync(path.join(sourceDir, "chats", `${chatId}.json`), legacyChatJson(chatId, "Legacy route chat"));
	fs.mkdirSync(path.join(sourceDir, "prompts"), { recursive: true });
	fs.writeFileSync(path.join(sourceDir, "prompts", "route-test.md"), "legacy prompt", "utf8");
	const meta = createLegacyV1Backup({ dataDir: sourceDir, reason: "manual", label: "v1-route" });
	const bytes = fs.readFileSync(path.join(sourceDir, ".backups", `${meta.id}.tar.gz`));
	// Stage the V1 snapshot in the live profile so the regular list/stream routes see it.
	const target = path.join(DATA_DIR, ".backups");
	fs.mkdirSync(target, { recursive: true });
	fs.copyFileSync(path.join(sourceDir, ".backups", `${meta.id}.tar.gz`), path.join(target, `${meta.id}.tar.gz`));
	fs.copyFileSync(path.join(sourceDir, ".backups", `${meta.id}.meta.json`), path.join(target, `${meta.id}.meta.json`));
	return { bytes, chatId, id: meta.id };
}

async function responseBytes(response: Response): Promise<Buffer> {
	return Buffer.from(await response.arrayBuffer());
}

function routeParams(id: string): { params: Promise<{ id: string }> } {
	return { params: Promise.resolve({ id }) };
}

function multipartImportRequest(bytes: Buffer, mode: "merge" | "replace", dryRun: boolean): Request {
	const form = new FormData();
	form.set("file", new File([new Uint8Array(bytes)], "backup.tar.gz"));
	form.set("mode", mode);
	form.set("dryRun", dryRun ? "true" : "false");
	return new Request("http://localhost/api/backups/import", { method: "POST", body: form });
}

function jsonImportRequest(body: unknown): Request {
	return new Request("http://localhost/api/backups/import", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

async function putLibraryTransfer(transferId: string, fileId: string, bytes: Uint8Array): Promise<Response> {
	const form = new FormData();
	form.set("fileId", fileId);
	form.set("file", new File([new Uint8Array(bytes)], "part.bin"));
	return backupImportLibraryRoutes.PUT(
		new Request(`http://localhost/api/backups/import/library?id=${transferId}`, { method: "PUT", body: form }),
	);
}

function deleteLibraryTransfer(transferId: string): Response {
	return backupImportLibraryRoutes.DELETE(
		new Request(`http://localhost/api/backups/import/library?id=${transferId}`, { method: "DELETE" }),
	);
}

function createBarrier(): { promise: Promise<void>; release: () => void } {
	let release!: () => void;
	const promise = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { promise, release };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

let v1Archive: { bytes: Buffer; chatId: string; id: string };
let v2RouteBackupId: string | null = null;

before(() => {
	const result = bootstrapProfileStorage(DATA_DIR);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) dataDirLease = result.lease;
	seedProfile(DATA_DIR, "seed");
	v1Archive = createV1ArchiveBytes();
});

after(() => {
	try {
		dataDirLease?.release();
	} catch {
		/* ignore */
	}
	releaseAllProfileLocks();
	for (const dir of createdDirs.reverse()) {
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			/* Windows may still hold a handle briefly */
		}
	}
});

describe("M0-07-T4 status mapping", () => {
	it("maps typed and message-based backup errors to the canonical HTTP contract", () => {
		assert.equal(getBackupHttpStatus(new BackupNotFoundError("x"), 400), 404);
		assert.equal(getBackupHttpStatus(new BackupPayloadTooLargeError("x"), 400), 413);
		assert.equal(getBackupHttpStatus(new BackupConflictError("x"), 400), 409);
		assert.equal(getBackupHttpStatus(new LibraryValidationError("x", 409), 400), 409);
		assert.equal(getBackupHttpStatus(new LibraryValidationError("x", 404), 400), 404);
		assert.equal(getBackupHttpStatus(new Error("Database snapshot exceeds the 256 MiB limit"), 500), 413);
		assert.equal(getBackupHttpStatus(new Error("Profile transfer storage quota reached."), 400), 413);
		assert.equal(getBackupHttpStatus(new Error("Backup archive exceeds the maximum profile size."), 400), 413);
		assert.equal(getBackupHttpStatus(new Error("Backup archive exceeds maximum uncompressed size (2304 MiB)."), 400), 413);
		assert.equal(getBackupHttpStatus(new Error("Backup archive exceeds maximum entry limit (100000)."), 400), 413);
		assert.equal(getBackupHttpStatus(new Error("backup-manifest.json exceeds maximum supported size (32 MiB)."), 400), 413);
		assert.equal(getBackupHttpStatus(new Error("Backup exceeds the supported archive entry limit."), 400), 413);
		assert.equal(getBackupHttpStatus(new Error("plain failure"), 400), 400);
		assert.equal(getBackupHttpStatus(new Error("plain failure"), 500), 500);
	});
});

describe("M0-07-T4 full API parity", () => {
	it("lists and streams an existing V1 backup through the regular routes", async () => {
		const listResponse = await backupRoutes.GET();
		assert.equal(listResponse.status, 200);
		const list = (await listResponse.json()) as {
			current: { chats: number; coreBytes?: number };
			backups: Array<{ id: string }>;
		};
		assert.ok(list.backups.some((backup) => backup.id === v1Archive.id), "V1 backup must be listed");
		const expected = dbCounts(DATA_DIR);
		assert.equal(list.current.chats, expected.chats);
		assert.ok(list.current.chats > 0);

		const download = await backupIdRoutes.GET(
			new Request(`http://localhost/api/backups/${v1Archive.id}`),
			routeParams(v1Archive.id),
		);
		assert.equal(download.status, 200);
		assert.equal(download.headers.get("content-type"), "application/gzip");
		assert.equal(download.headers.get("content-disposition"), `attachment; filename="learnharness-${v1Archive.id}.tar.gz"`);
		assert.equal(download.headers.get("cache-control"), "private, no-store");
		assert.equal(download.headers.get("x-content-type-options"), "nosniff");
		const downloaded = await responseBytes(download);
		const onDisk = fs.readFileSync(path.join(DATA_DIR, ".backups", `${v1Archive.id}.tar.gz`));
		assert.equal(downloaded.length, onDisk.length);
		assert.equal(sha256Hex(downloaded), sha256Hex(onDisk));
		assert.equal(download.headers.get("content-length"), String(onDisk.length));
	});

	it("applies the V1 backup via merge and replace routes", async () => {
		for (const mode of ["merge", "replace"] as const) {
			const response = await backupRestoreRoutes.POST(
				new Request("http://localhost/api/backups/restore", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ mode, dryRun: false }),
				}),
				routeParams(v1Archive.id),
			);
			assert.equal(response.status, 200, await response.clone().text());
			const preview = (await response.json()) as { dryRun: boolean; mode: string };
			assert.equal(preview.dryRun, false);
			assert.equal(preview.mode, mode);
		}
		assert.ok(dbChatIds(DATA_DIR).includes(v1Archive.chatId), "V1 replace must migrate the legacy chat");
	});

	it("creates a V2 backup, reports exact non-zero SQLite counts, and streams byte-identical archives", async () => {
		const createResponse = await backupRoutes.POST(
			new Request("http://localhost/api/backups", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ label: "route-v2", includeLibrary: true }),
			}),
		);
		assert.equal(createResponse.status, 201, await createResponse.clone().text());
		const created = (await createResponse.json()) as { backup: { id: string; counts: { chats: number } } };
		const id = created.backup.id;
		assert.ok(created.backup.counts.chats > 0);

		const listResponse = await backupRoutes.GET();
		const list = (await listResponse.json()) as {
			current: { chats: number; jobs: number; coreBytes?: number };
			privacy: { dataDir: string; backupDir: string; sharing: boolean };
			backups: Array<{ id: string }>;
		};
		assert.equal(listResponse.headers.get("cache-control"), "no-store");
		assert.equal(path.resolve(list.privacy.dataDir), path.resolve(DATA_DIR));
		assert.equal(list.privacy.backupDir, path.resolve(DATA_DIR, ".backups"));
		assert.equal(list.privacy.sharing, false);
		const expected = dbCounts(DATA_DIR);
		assert.equal(list.current.chats, expected.chats);
		assert.equal(list.current.jobs, expected.jobs);
		assert.ok(list.current.chats > 0, "V2 counts must not be zero");
		assert.ok((list.current.coreBytes ?? 0) > 0, "coreBytes must include learnharness.db");
		assert.ok(list.backups.some((backup) => backup.id === id));

		const download = await backupIdRoutes.GET(
			new Request(`http://localhost/api/backups/${id}`),
			routeParams(id),
		);
		assert.equal(download.status, 200);
		const downloaded = await responseBytes(download);
		const onDisk = fs.readFileSync(path.join(DATA_DIR, ".backups", `${id}.tar.gz`));
		assert.equal(downloaded.length, onDisk.length);
		assert.equal(sha256Hex(downloaded), sha256Hex(onDisk));

		// A cancelled/slow stream must release the Windows file descriptor deterministically.
		const loaded = await openBackupArchiveStreamV2(id);
		assert.ok(loaded);
		const reader = loaded.stream.getReader();
		const first = await reader.read();
		assert.equal(first.done, false);
		await reader.cancel();
		const archivePath = path.join(DATA_DIR, ".backups", `${id}.tar.gz`);
		const probe = `${archivePath}.fd-probe`;
		fs.renameSync(archivePath, probe);
		fs.renameSync(probe, archivePath);

		// Route-level cancel must release the descriptor too.
		const streamed = await backupIdRoutes.GET(
			new Request(`http://localhost/api/backups/${id}`),
			routeParams(id),
		);
		assert.ok(streamed.body);
		const routeReader = streamed.body!.getReader();
		await routeReader.read();
		await routeReader.cancel();
		fs.renameSync(archivePath, probe);
		fs.renameSync(probe, archivePath);

		v2RouteBackupId = id;
	});

	it("restores the V2 backup via merge & replace routes and deletes it", async () => {
		const id = v2RouteBackupId;
		assert.ok(id);
		for (const mode of ["merge", "replace"] as const) {
			const response = await backupRestoreRoutes.POST(
				new Request("http://localhost/api/backups/restore", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ mode, dryRun: false }),
				}),
				routeParams(id),
			);
			assert.equal(response.status, 200, await response.clone().text());
			const preview = (await response.json()) as { dryRun: boolean; mode: string; safetyBackup?: { id: string } };
			assert.equal(preview.dryRun, false);
			assert.equal(preview.mode, mode);
			assert.ok(preview.safetyBackup?.id);
		}

		const deleted = await backupIdRoutes.DELETE(
			new Request(`http://localhost/api/backups/${id}`, { method: "DELETE" }),
			routeParams(id),
		);
		assert.equal(deleted.status, 200);
		assert.deepEqual(await deleted.json(), { ok: true, id });
		const again = await backupIdRoutes.DELETE(
			new Request(`http://localhost/api/backups/${id}`, { method: "DELETE" }),
			routeParams(id),
		);
		assert.equal(again.status, 404);
		assert.equal(await deleteBackupSnapshotV2(id), false);
	});

	it("imports a V1 multipart archive through the regular route", async () => {
		const response = await backupImportRoutes.POST(multipartImportRequest(v1Archive.bytes, "merge", false));
		assert.equal(response.status, 200, await response.clone().text());
		const preview = (await response.json()) as { dryRun: boolean; warnings: string[] };
		assert.equal(preview.dryRun, false);
		assert.ok(Array.isArray(preview.warnings));
	});

	it("imports via archiveTransferId, rejects a checksum mismatch, and serializes transfer deletion", async () => {
		const transferId = randomUUID();
		const half = Math.ceil(v1Archive.bytes.length / 2);
		const parts = [v1Archive.bytes.subarray(0, half), v1Archive.bytes.subarray(half)];
		for (let index = 0; index < parts.length; index++) {
			const put = await putLibraryTransfer(transferId, `part_${String(index).padStart(6, "0")}`, parts[index]!);
			assert.equal(put.status, 204, await put.clone().text());
		}

		const badChecksum = await backupImportRoutes.POST(jsonImportRequest({
			archiveTransferId: transferId,
			partCount: parts.length,
			archiveSha256: "0".repeat(64),
			mode: "merge",
			dryRun: false,
		}));
		assert.equal(badChecksum.status, 400, await badChecksum.clone().text());

		// DELETE during assembly is rejected while the transfer is pinned.
		const barrier = createBarrier();
		const pinned = withPinnedLibraryTransfer(transferId, DATA_DIR, async () => {
			await barrier.promise;
		});
		await tick();
		const blockedDelete = deleteLibraryTransfer(transferId);
		assert.equal(blockedDelete.status, 409, await blockedDelete.clone().text());
		barrier.release();
		await pinned;

		const good = await backupImportRoutes.POST(jsonImportRequest({
			archiveTransferId: transferId,
			partCount: parts.length,
			archiveSha256: sha256Hex(v1Archive.bytes),
			mode: "merge",
			dryRun: false,
		}));
		assert.equal(good.status, 200, await good.clone().text());
		assert.equal(deleteLibraryTransfer(transferId).status, 204);
	});

	it("imports legacy chunked JSON with a pinned libraryTransferId", async () => {
		const sourceDir = makeTempDir("lh-t4-chunked-src-");
		fs.mkdirSync(path.join(sourceDir, "library", "files"), { recursive: true });
		const fileBytes = Buffer.from("chunked library payload", "utf8");
		fs.writeFileSync(path.join(sourceDir, "library", "files", "chunked.txt"), fileBytes);
		const catalog = reconcileLibraryCatalog(sourceDir);
		const fileEntry = catalog.entries.find((entry) => entry.kind === "file");
		assert.ok(fileEntry);

		const transferId = randomUUID();
		const put = await putLibraryTransfer(transferId, fileEntry.id, fileBytes);
		assert.equal(put.status, 204, await put.clone().text());

		const chatId = `chat_chunked_${randomUUID().slice(0, 8)}`;
		const response = await backupImportRoutes.POST(jsonImportRequest({
			files: [
				{ path: `chats/${chatId}.json`, contentBase64: legacyChatJson(chatId, "Chunked chat").toString("base64") },
				{
					path: "library/catalog.json",
					contentBase64: fs.readFileSync(path.join(sourceDir, "library", "catalog.json")).toString("base64"),
				},
			],
			libraryTransferId: transferId,
			mode: "merge",
			dryRun: false,
		}));
		assert.equal(response.status, 200, await response.clone().text());
		assert.ok(dbChatIds(DATA_DIR).includes(chatId));
		assert.ok(fs.existsSync(path.join(DATA_DIR, "library", "files", "chunked.txt")));
		assert.equal(deleteLibraryTransfer(transferId).status, 204);
	});
});

describe("M0-07-T4 dry-run byte invariance", () => {
	it("leaves the entire target tree (lock, DB, WAL/SHM) byte-identical for restore and import previews", async () => {
		const createResponse = await backupRoutes.POST(
			new Request("http://localhost/api/backups", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
		);
		assert.equal(createResponse.status, 201);
		const id = ((await createResponse.json()) as { backup: { id: string } }).backup.id;

		const before = snapshotTree(DATA_DIR);
		assert.ok(before.has(".profile.lock"), "owner lock must be present in the snapshot");

		const previewRestore = await backupRestoreRoutes.POST(
			new Request("http://localhost/api/backups/restore", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ mode: "merge", dryRun: true }),
			}),
			routeParams(id),
		);
		assert.equal(previewRestore.status, 200, await previewRestore.clone().text());
		assert.equal(((await previewRestore.json()) as { dryRun: boolean }).dryRun, true);

		const previewImport = await backupImportRoutes.POST(multipartImportRequest(v1Archive.bytes, "merge", true));
		assert.equal(previewImport.status, 200, await previewImport.clone().text());
		assert.equal(((await previewImport.json()) as { dryRun: boolean }).dryRun, true);

		const after = snapshotTree(DATA_DIR);
		assert.deepEqual([...after.keys()], [...before.keys()]);
		for (const [file, hash] of before) assert.equal(after.get(file), hash, `${file} changed during dry-run`);
	});
});

describe("M0-07-T4 incompatible v0.8 desktop payloads", () => {
	it("rejects attachment metadata without binaries in preview and apply, but accepts self-contained payloads", async () => {
		const binary = Buffer.from("self contained attachment bytes", "utf8");
		const attachmentId = sha256Hex(binary);
		const meta = Buffer.from(JSON.stringify({
			id: attachmentId,
			filename: "notes.pdf",
			mimeType: "application/pdf",
			sizeBytes: binary.length,
			createdAt: "2026-06-01T10:00:00.000Z",
		}), "utf8");
		const chatId = `chat_v08_${randomUUID().slice(0, 8)}`;
		const chat = Buffer.from(JSON.stringify({
			id: chatId,
			version: CURRENT_CHAT_VERSION,
			title: `Legacy note /api/attachments/${attachmentId}`,
			createdAt: "2026-06-01T10:00:00.000Z",
			updatedAt: "2026-06-01T10:00:00.000Z",
			modifiedAt: "2026-06-01T10:00:00.000Z",
			messages: [],
		}), "utf8");
		const incompleteFiles = [
			{ path: `chats/${chatId}.json`, contentBase64: chat.toString("base64") },
			{ path: `attachments/${attachmentId}.meta.json`, contentBase64: meta.toString("base64") },
		];

		for (const dryRun of [true, false]) {
			const response = await backupImportRoutes.POST(jsonImportRequest({
				files: incompleteFiles,
				mode: "merge",
				dryRun,
			}));
			assert.equal(response.status, 400, await response.clone().text());
			const body = (await response.json()) as { error: string };
			assert.match(body.error, /Update the LearnHarness Desktop app to v0\.9/i);
			assert.match(body.error, /\.tar\.gz backup archive/i);
		}

		const selfContained = [
			...incompleteFiles,
			{ path: `attachments/${attachmentId}/notes.pdf`, contentBase64: binary.toString("base64") },
		];
		const preview = await backupImportRoutes.POST(jsonImportRequest({
			files: selfContained,
			mode: "merge",
			dryRun: true,
		}));
		assert.equal(preview.status, 200, await preview.clone().text());
		assert.equal(((await preview.json()) as { dryRun: boolean }).dryRun, true);

		const applied = await backupImportRoutes.POST(jsonImportRequest({
			files: selfContained,
			mode: "merge",
			dryRun: false,
		}));
		assert.equal(applied.status, 200, await applied.clone().text());
		assert.ok(fs.existsSync(path.join(DATA_DIR, "attachments", attachmentId, "notes.pdf")));
	});
});

describe("M0-07-T4 transfer lifetime", () => {
	it("pins transfers against PUT/DELETE/expiry and expires missing transfers with 404", async () => {
		const transferId = randomUUID();
		const fileId = `lib_f_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
		const put = await putLibraryTransfer(transferId, fileId, Buffer.from("pinned bytes", "utf8"));
		assert.equal(put.status, 204, await put.clone().text());

		const barrier = createBarrier();
		const pinned = withPinnedLibraryTransfer(transferId, DATA_DIR, async () => {
			await barrier.promise;
		});
		await tick();
		assert.equal(isLibraryTransferPinned(transferId, DATA_DIR), true);
		assert.throws(
			() => stageLibraryTransferFile(transferId, fileId, Buffer.from("changed", "utf8"), DATA_DIR),
			(err: unknown) => err instanceof LibraryValidationError && err.statusCode === 409,
		);
		const blockedPut = await putLibraryTransfer(transferId, fileId, Buffer.from("changed", "utf8"));
		assert.equal(blockedPut.status, 409, await blockedPut.clone().text());
		const blockedDelete = deleteLibraryTransfer(transferId);
		assert.equal(blockedDelete.status, 409, await blockedDelete.clone().text());

		// Expiry sweep must skip pinned transfers.
		const oldId = randomUUID();
		stageLibraryTransferFile(oldId, fileId, Buffer.from("old", "utf8"), DATA_DIR);
		const oldDir = path.join(DATA_DIR, ".library-transfers", oldId);
		const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
		fs.utimesSync(oldDir, oldTime, oldTime);
		const oldBarrier = createBarrier();
		const oldPinned = withPinnedLibraryTransfer(oldId, DATA_DIR, async () => {
			await oldBarrier.promise;
		});
		await tick();
		stageLibraryTransferFile(randomUUID(), fileId, Buffer.from("fresh", "utf8"), DATA_DIR);
		assert.ok(fs.existsSync(oldDir), "pinned expired transfer must not be swept");
		oldBarrier.release();
		await oldPinned;

		barrier.release();
		await pinned;
		assert.equal(isLibraryTransferPinned(transferId, DATA_DIR), false);
		assert.equal(deleteLibraryTransfer(transferId).status, 204);

		await assert.rejects(
			() => assembleBackupTransferToFile(randomUUID(), 1, path.join(TEST_ROOT, "missing.tar.gz"), DATA_DIR),
			(err: unknown) => err instanceof LibraryValidationError && err.statusCode === 404,
		);
		assert.throws(
			() => readLibraryTransfer(randomUUID(), DATA_DIR),
			(err: unknown) => err instanceof LibraryValidationError && err.statusCode === 404,
		);
	});
});

describe("M0-07-T4 concurrency & lifetime", () => {
	it("serializes a concurrent DELETE against an in-flight restore", async () => {
		const created = await createBackupSnapshotV2Async({ reason: "manual", label: "concurrency" });
		const archivePath = path.join(DATA_DIR, ".backups", `${created.id}.tar.gz`);
		const reached = createBarrier();
		const release = createBarrier();
		const restorePromise = restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir: DATA_DIR,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
			onAfterMergeStagingForTest: async () => {
				reached.release();
				await release.promise;
			},
		});
		await reached.promise;
		let deleteSettled = false;
		const deletePromise = deleteBackupSnapshotV2(created.id).then((value) => {
			deleteSettled = true;
			return value;
		});
		await tick();
		assert.equal(deleteSettled, false, "DELETE must wait for the backup-queue restore to finish");
		release.release();
		const restored = await restorePromise;
		assert.equal(restored.dryRun, false);
		assert.equal(await deletePromise, true);
		assert.equal(fs.existsSync(archivePath), false);
	});
});

describe("M0-07-T4 plugin reload & activity index", () => {
	it("reloads exactly one plugin host after commit and reflects restored data", async () => {
		await initializePlugins();
		const oldHost = await getPluginHost();
		const created = await createBackupSnapshotV2Async({ reason: "manual", label: "plugin-reload" });

		const response = await backupRestoreRoutes.POST(
			new Request("http://localhost/api/backups/restore", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ mode: "merge", dryRun: false }),
			}),
			routeParams(created.id),
		);
		assert.equal(response.status, 200, await response.clone().text());
		const preview = (await response.json()) as { pluginReloadError?: string };
		assert.equal(preview.pluginReloadError, undefined);

		const newHost = await getPluginHost();
		assert.notEqual(newHost, oldHost, "post-commit reload must install a new plugin host");

		const index = getOrBuildActivityIndex();
		const restoredChatIds = dbChatIds(DATA_DIR);
		assert.ok(restoredChatIds.length > 0);
		for (const chatId of restoredChatIds) {
			assert.ok(Object.hasOwn(index.sessionWatermarks, chatId), `activity index missing restored chat ${chatId}`);
		}
	});

	it("never creates a duplicate host for concurrent getPluginHost() callers during dispose()", async () => {
		const current = await getPluginHost();
		const barrier = createBarrier();
		const originalDispose = current.dispose.bind(current);
		let disposed = false;
		current.dispose = async () => {
			await barrier.promise;
			disposed = true;
			await originalDispose();
		};

		const reload = reloadPluginsAfterDataChange();
		await tick();
		const pendingA = getPluginHost();
		const pendingB = getPluginHost();
		barrier.release();
		const [hostA, hostB] = await Promise.all([pendingA, pendingB, reload]);
		assert.equal(disposed, true);
		assert.equal(hostA, hostB, "concurrent callers must share one new host");
		assert.notEqual(hostA, current);
	});

	it("returns the committed restore result with pluginReloadError instead of a false 400", async () => {
		// Force the next runtime initialization to fail deterministically: the plugins path is a file.
		const pluginsPath = path.join(DATA_DIR, "plugins");
		fs.rmSync(pluginsPath, { recursive: true, force: true });
		fs.writeFileSync(pluginsPath, "not a directory", "utf8");
		try {
			const created = await createBackupSnapshotV2Async({ reason: "manual", label: "plugin-reload-failure" });
			const response = await backupRestoreRoutes.POST(
				new Request("http://localhost/api/backups/restore", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ mode: "merge", dryRun: false }),
				}),
				routeParams(created.id),
			);
			assert.equal(response.status, 200, await response.clone().text());
			const preview = (await response.json()) as { pluginReloadError?: string; warnings: string[] };
			assert.ok(preview.pluginReloadError, "committed restore must report the reload failure");
			assert.ok(
				preview.warnings.some((warning) => warning.startsWith("Restore committed, but plugin reload failed:")),
				"warning must explain the committed-but-unreloaded state",
			);
		} finally {
			fs.rmSync(pluginsPath, { force: true });
			fs.mkdirSync(pluginsPath, { recursive: true });
		}
	});
});

describe("M0-07-T4 live-recovery & rollback quarantine", () => {
	function prepareProfile(prefix: string): string {
		const dir = makeTempDir(prefix);
		const result = bootstrapProfileStorage(dir);
		assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
		if (result.ok) result.lease.release();
		return dir;
	}

	it("quarantines the profile when live recovery fails at the start of runGuarded", async () => {
		const dir = prepareProfile("lh-t4-quar-recovery-");
		const rollback = path.join(dir, `.restore-rollback-${randomUUID()}`);
		fs.mkdirSync(rollback);
		fs.writeFileSync(path.join(rollback, "origin.txt"), "unrecoverable", "utf8");

		const archivePath = path.join(TEST_ROOT, "recovery-source.tar.gz");
		fs.writeFileSync(archivePath, v1Archive.bytes);

		await assert.rejects(
			() =>
				restoreFromArchiveSourceV2Async({
					source: archivePath,
					targetDir: dir,
					mode: "replace",
					dryRun: false,
					safetyReason: "pre-restore",
				}),
			/Contradictory restore recovery state/,
		);
		const health = getProfileHealth(dir);
		assert.equal(health.ok, false);
		assert.equal(health.status, 503);
		assert.equal(health.retryable, false);
		assert.throws(() => inspectDataDirCountsV2(dir), ProfileQuarantinedError);
		let caught: unknown;
		try {
			inspectDataDirCountsV2(dir);
		} catch (err) {
			caught = err;
		}
		assert.equal(getBackupHttpStatus(caught, 500), 503);
	});

	it("quarantines the profile when the replace rollback itself fails", async () => {
		const dir = prepareProfile("lh-t4-quar-rollback-");
		const archivePath = path.join(TEST_ROOT, "rollback-source.tar.gz");
		fs.writeFileSync(archivePath, v1Archive.bytes);

		await assert.rejects(
			() =>
				restoreFromArchiveSourceV2Async({
					source: archivePath,
					targetDir: dir,
					mode: "replace",
					dryRun: false,
					safetyReason: "pre-restore",
					onAfterDbSwapForTest: () => {
						const rollbackName = fs
							.readdirSync(dir, { withFileTypes: true })
							.find((entry) => entry.isDirectory() && entry.name.startsWith(".restore-rollback-"))?.name;
						assert.ok(rollbackName);
						fs.rmSync(path.join(dir, rollbackName, "learnharness.db"), { force: true });
						fs.rmSync(path.join(dir, "learnharness.db"), { force: true });
						throw new Error("Injected post-swap failure");
					},
				}),
			/Backup rollback could not locate the original learnharness\.db/,
		);
		const health = getProfileHealth(dir);
		assert.equal(health.ok, false);
		assert.equal(health.status, 503);
		assert.equal(health.retryable, false);
	});

	it("reports 503 from /api/health for a quarantined profile in an isolated server process", () => {
		const dir = makeTempDir("lh-t4-quar-health-");
		const archivePath = path.join(TEST_ROOT, "health-source.tar.gz");
		fs.writeFileSync(archivePath, v1Archive.bytes);
		const scriptPath = path.join(TEST_ROOT, "quarantine-health-child.mjs");
		fs.writeFileSync(scriptPath, `
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
const repo = process.env.LH_REPO;
const dir = process.env.LH_CHILD_DATA_DIR;
const archive = process.env.LH_CHILD_ARCHIVE;
const imp = (rel) => import(pathToFileURL(path.join(repo, rel)).href);
const { bootstrapProfileStorage } = await imp("src/server/profile-bootstrap.ts");
const boot = bootstrapProfileStorage(dir);
if (!boot.ok) { process.stdout.write(JSON.stringify({ bootstrap: boot })); process.exit(0); }
boot.lease.release();
const rollback = path.join(dir, ".restore-rollback-" + randomUUID());
fs.mkdirSync(rollback);
fs.writeFileSync(path.join(rollback, "origin.txt"), "x");
const { restoreFromArchiveSourceV2Async } = await imp("src/server/backups-v2.ts");
let restoreError = null;
try {
  await restoreFromArchiveSourceV2Async({ source: archive, targetDir: dir, mode: "replace", dryRun: false, safetyReason: "pre-restore" });
} catch (error) { restoreError = error && error.message ? error.message : String(error); }
const { GET } = await imp("app/api/health/route.ts");
const response = GET();
const body = await response.json();
process.stdout.write(JSON.stringify({ restoreError, status: response.status, body }));
`, "utf8");
		const child = spawnSync(process.execPath, ["--import", "tsx", scriptPath], {
			cwd: REPO_ROOT,
			env: {
				...process.env,
				LH_DATA_DIR: dir,
				LH_CHILD_DATA_DIR: dir,
				LH_CHILD_ARCHIVE: archivePath,
				LH_REPO: REPO_ROOT,
			},
			encoding: "utf8",
			timeout: 180_000,
		});
		assert.equal(child.status, 0, `child failed: ${child.stderr || child.stdout}`);
		const parsed = JSON.parse(child.stdout.trim()) as {
			restoreError?: string | null;
			status?: number;
			body?: { ok: boolean; retryable: boolean; code: string };
		};
		assert.match(parsed.restoreError ?? "", /Contradictory restore recovery state/);
		assert.equal(parsed.status, 503);
		assert.equal(parsed.body?.ok, false);
		assert.equal(parsed.body?.retryable, false);
	});

	it("returns 400 on invalid backup IDs and 503 on quarantined import/restore routes (dryRun true & false)", async () => {
		const invalidGet = await backupIdRoutes.GET(new Request("http://localhost/api/backups/..bad"), {
			params: Promise.resolve({ id: "..bad" }),
		});
		assert.equal(invalidGet.status, 400);

		const invalidDelete = await backupIdRoutes.DELETE(
			new Request("http://localhost/api/backups/..bad", { method: "DELETE" }),
			{ params: Promise.resolve({ id: "..bad" }) },
		);
		assert.equal(invalidDelete.status, 400);

		const invalidRestore = await backupRestoreRoutes.POST(
			new Request("http://localhost/api/backups/..bad/restore", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ mode: "replace", dryRun: true }),
			}),
			{ params: Promise.resolve({ id: "..bad" }) },
		);
		assert.equal(invalidRestore.status, 400);

		const { quarantineProfile, resetProfileLifecycleForTest } = await import("../src/store/sqlite/profile-lock.ts");
		// Unbootstrapped profile must also fail closed with 503 on POST /api/backups without creating .backups files.
		const backupsBeforeUninit = fs.existsSync(path.join(DATA_DIR, ".backups"))
			? fs.readdirSync(path.join(DATA_DIR, ".backups")).sort()
			: [];
		resetProfileLifecycleForTest(DATA_DIR);
		try {
			const uninitPost = await backupRoutes.POST(
				new Request("http://localhost/api/backups", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ label: "must-reject-unbootstrapped" }),
				}),
			);
			assert.equal(uninitPost.status, 503);
			const backupsAfterUninit = fs.existsSync(path.join(DATA_DIR, ".backups"))
				? fs.readdirSync(path.join(DATA_DIR, ".backups")).sort()
				: [];
			assert.deepEqual(backupsAfterUninit, backupsBeforeUninit);
		} finally {
			const reboot = bootstrapProfileStorage(DATA_DIR);
			assert.equal(reboot.ok, true);
			if (reboot.ok) reboot.lease.release();
		}

		quarantineProfile(DATA_DIR, new Error("Simulated quarantine for route check"));
		try {
			const dryImport = await backupImportRoutes.POST(
				new Request("http://localhost/api/backups/import", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ files: [], mode: "merge", dryRun: true }),
				}),
			);
			assert.equal(dryImport.status, 503);

			const liveImport = await backupImportRoutes.POST(
				new Request("http://localhost/api/backups/import", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ files: [], mode: "merge", dryRun: false }),
				}),
			);
			assert.equal(liveImport.status, 503);

			const restoreRes = await backupRestoreRoutes.POST(
				new Request("http://localhost/api/backups/manual_20260101T000000Z_abcdef/restore", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ mode: "replace", dryRun: true }),
				}),
				{ params: Promise.resolve({ id: "manual_20260101T000000Z_abcdef" }) },
			);
			assert.equal(restoreRes.status, 503);
		} finally {
			resetProfileLifecycleForTest(DATA_DIR);
			const reboot = bootstrapProfileStorage(DATA_DIR);
			assert.equal(reboot.ok, true);
			if (reboot.ok) reboot.lease.release();
		}
	});
});

describe("M0-07-T4 static import decoupling (§2.4)", () => {
	it("never imports src/server/backups.ts from the live V2 pipeline or backup routes", () => {
		const routeDir = path.join(REPO_ROOT, "app", "api", "backups");
		const files: string[] = [
			path.join(REPO_ROOT, "src", "server", "backups-v2.ts"),
			path.join(REPO_ROOT, "src", "server", "index.ts"),
		];
		const collect = (dir: string): void => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				const abs = path.join(dir, entry.name);
				if (entry.isDirectory()) collect(abs);
				else if (entry.isFile() && entry.name.endsWith(".ts")) files.push(abs);
			}
		};
		collect(routeDir);
		const serverBackupsModule = path.join(REPO_ROOT, "src", "server", "backups.ts");
		const specifierRe = /(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g;
		for (const file of files) {
			const source = fs.readFileSync(file, "utf8");
			for (const match of source.matchAll(specifierRe)) {
				const specifier = match[1]!;
				if (!specifier.endsWith("backups.ts")) continue;
				const resolved = specifier.startsWith(".")
					? path.resolve(path.dirname(file), specifier)
					: path.resolve(REPO_ROOT, specifier.replace(/^@\//, ""));
				assert.notEqual(
					resolved.toLowerCase(),
					serverBackupsModule.toLowerCase(),
					`${path.relative(REPO_ROOT, file)} must not import src/server/backups.ts`,
				);
			}
		}
		const indexSource = fs.readFileSync(path.join(REPO_ROOT, "src", "server", "index.ts"), "utf8");
		assert.equal(indexSource.includes('"./backups.ts"'), false);
		assert.ok(indexSource.includes('"./backups-v2.ts"'));
		assert.ok(indexSource.includes('"./backup-guards.ts"'));
	});
});

describe("M0-07-T4 transfer stream failure containment", () => {
	it("answers with a controlled error instead of crashing when the write stream emits an async ENOSPC", () => {
		const dir = makeTempDir("lh-t4-stream-enospc-");
		const scriptPath = path.join(TEST_ROOT, "transfer-stream-enospc-child.mjs");
		fs.writeFileSync(scriptPath, `
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
const repo = process.env.LH_REPO;
const dir = process.env.LH_CHILD_DATA_DIR;
const imp = (rel) => import(pathToFileURL(path.join(repo, rel)).href);
const { bootstrapProfileStorage } = await imp("src/server/profile-bootstrap.ts");
const boot = bootstrapProfileStorage(dir);
if (!boot.ok) {
	process.stdout.write(JSON.stringify({ bootstrap: boot }));
	process.exit(0);
}
const { stageLibraryTransferFile } = await imp("src/server/library.ts");
const transferId = randomUUID();
const payload = Buffer.from("multipart transfer crash injection payload ".repeat(64), "utf8");
const half = Math.ceil(payload.length / 2);
stageLibraryTransferFile(transferId, "part_000000", payload.subarray(0, half), dir);
stageLibraryTransferFile(transferId, "part_000001", payload.subarray(half), dir);
const realCreateWriteStream = fs.createWriteStream;
const enospc = Object.assign(new Error("ENOSPC: no space left on device, open"), {
	code: "ENOSPC",
	errno: -28,
	syscall: "open",
});
fs.createWriteStream = function (...args) {
	const stream = realCreateWriteStream.apply(fs, args);
	process.nextTick(() => stream.destroy(enospc));
	return stream;
};
const { POST } = await imp("app/api/backups/import/route.ts");
let status = null;
let body = null;
let thrown = null;
try {
	const response = await POST(new Request("http://localhost/api/backups/import", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ archiveTransferId: transferId, partCount: 2, mode: "merge", dryRun: false }),
	}));
	status = response.status;
	body = await response.json();
} catch (error) {
	thrown = error && error.message ? error.message : String(error);
}
fs.createWriteStream = realCreateWriteStream;
const leftovers = fs.readdirSync(dir, { recursive: true })
	.map(String)
	.filter((name) => name.includes(".restore-transfer-") || name.includes("lh-transfer-import-v2-"));
process.stdout.write(JSON.stringify({ status, body, thrown, leftovers }));
`, "utf8");
		const child = spawnSync(process.execPath, ["--import", "tsx", scriptPath], {
			cwd: REPO_ROOT,
			env: {
				...process.env,
				LH_DATA_DIR: dir,
				LH_CHILD_DATA_DIR: dir,
				LH_REPO: REPO_ROOT,
				NODE_ENV: "test",
			},
			encoding: "utf8",
			timeout: 180_000,
		});
		assert.equal(child.status, 0, `child must not crash on an async write-stream error: ${child.stderr || child.stdout}`);
		const parsed = JSON.parse(child.stdout.trim()) as {
			status: number | null;
			body: { error?: string } | null;
			thrown: string | null;
			leftovers: string[];
		};
		assert.equal(parsed.thrown, null, "assembly error must surface through the route response");
		assert.ok(parsed.status !== null && parsed.status >= 400, `expected controlled HTTP error, got ${parsed.status}`);
		assert.ok(parsed.body?.error, "controlled error response must carry a JSON error message");
		assert.deepEqual(parsed.leftovers, [], "partial transfer archive must be removed");
	});
});

describe("M0-07-T4 pinned transfer quota accounting", () => {
	it("counts pinned transfer files toward the quota and only skips expiry for pinned transfers", async () => {
		const previousQuota = process.env.LH_LIBRARY_QUOTA_BYTES;
		process.env.LH_LIBRARY_QUOTA_BYTES = String(1024 * 1024);
		const transferA = randomUUID();
		const transferB = randomUUID();
		const fileA = `lib_f_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
		const fileB = `lib_f_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
		const dirA = path.join(DATA_DIR, ".library-transfers", transferA);
		const isQuotaError = (err: unknown): boolean =>
			err instanceof LibraryValidationError && err.statusCode === 413;
		try {
			stageLibraryTransferFile(transferA, fileA, Buffer.from("occupies the transfer quota", "utf8"), DATA_DIR);
			// Inflate the staged part logically so the transfer alone consumes the quota budget
			// (the staging check allows `quota + 256 MiB` of staged parts).
			fs.truncateSync(path.join(dirA, fileA), resolveLibraryQuotaBytes() + 256 * 1024 * 1024);

			assert.throws(
				() => stageLibraryTransferFile(transferB, fileB, Buffer.from("b", "utf8"), DATA_DIR),
				isQuotaError,
				"unpinned staged bytes must count toward the quota",
			);

			// Pinned transfers must still count toward the quota, but must never be swept by expiry.
			const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
			fs.utimesSync(dirA, oldTime, oldTime);
			const barrier = createBarrier();
			const pinned = withPinnedLibraryTransfer(transferA, DATA_DIR, async () => {
				await barrier.promise;
			});
			await tick();
			assert.throws(
				() => stageLibraryTransferFile(transferB, fileB, Buffer.from("b", "utf8"), DATA_DIR),
				isQuotaError,
				"pinned staged bytes must still count toward the quota",
			);
			assert.ok(fs.existsSync(path.join(dirA, fileA)), "pinned expired transfer must not be swept during quota accounting");
			barrier.release();
			await pinned;
		} finally {
			fs.rmSync(dirA, { recursive: true, force: true });
			fs.rmSync(path.join(DATA_DIR, ".library-transfers", transferB), { recursive: true, force: true });
			if (previousQuota === undefined) delete process.env.LH_LIBRARY_QUOTA_BYTES;
			else process.env.LH_LIBRARY_QUOTA_BYTES = previousQuota;
		}
	});
});
