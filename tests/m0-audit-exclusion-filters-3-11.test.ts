import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { packTarGz, unpackTarGz } from "../src/server/backup-archive.ts";

// Isolate LH_DATA_DIR BEFORE dynamic store imports so real profiles are never touched.
const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-audit-3-11-server-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;

const { closeAllAppDbs, closeAppDb, getAppDb } = await import("../src/store/sqlite/db.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { listLibrary, resolveLibraryEntryById, planLibraryRestore } = await import("../src/server/library.ts");
const { importBackupArchive, importChunkedProfile, restoreFromArchiveSourceAsync } = await import("../src/server/backups.ts");
const {
	BACKUP_ARCHIVE_FORMAT_VERSION_V1,
	BACKUP_ARCHIVE_FORMAT_VERSION_V2,
	createBackupSnapshotV2,
	restoreFromArchiveSourceV2Async,
} = await import("../src/server/backups-v2.ts");

const createdDirs: string[] = [BOOT_DATA_DIR];
const bootstrappedDirs = new Set<string>();

function ensureProfileBootstrapped(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) result.lease.release();
	closeAppDb(dir);
	bootstrappedDirs.add(dir);
}
ensureProfileBootstrapped(BOOT_DATA_DIR);

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	createdDirs.push(dir);
	return dir;
}

function sha256Hex(bytes: Buffer | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function writeFileAt(dataDir: string, rel: string, content: string | Buffer): void {
	const abs = path.join(dataDir, ...rel.split("/"));
	fs.mkdirSync(path.dirname(abs), { recursive: true });
	fs.writeFileSync(abs, content);
}

function writeAttachment(dataDir: string, filename: string, content: Buffer): string {
	const id = sha256Hex(content);
	const attachmentDir = path.join(dataDir, "attachments", id);
	fs.mkdirSync(attachmentDir, { recursive: true });
	fs.writeFileSync(path.join(attachmentDir, filename), content);
	fs.writeFileSync(
		path.join(dataDir, "attachments", `${id}.meta.json`),
		JSON.stringify({
			id,
			filename,
			mimeType: "application/pdf",
			sizeBytes: content.length,
			createdAt: "2026-05-01T00:00:00.000Z",
		}),
		"utf8",
	);
	return id;
}

/** Builds an independent historical V1 archive (no learnharness.db) with manifest checksums. */
function buildV1Archive(
	entries: ReadonlyArray<{ path: string; bytes: Buffer }>,
	checksumOverrides: Record<string, string> = {},
	extraManifestChecksums: Record<string, string> = {},
): Buffer {
	const fileChecksums: Record<string, string> = { ...checksumOverrides };
	for (const entry of entries) {
		if (!(entry.path in fileChecksums)) fileChecksums[entry.path] = sha256Hex(entry.bytes);
	}
	Object.assign(fileChecksums, extraManifestChecksums);
	return packTarGz([
		...entries,
		{
			path: "backup-manifest.json",
			bytes: Buffer.from(JSON.stringify({ formatVersion: BACKUP_ARCHIVE_FORMAT_VERSION_V1, fileChecksums }, null, "\t")),
		},
	]);
}

function archivePaths(archive: Buffer): string[] {
	return unpackTarGz(archive).map((entry) => entry.path);
}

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

const SECRET_AND_INDEX_PATHS = [
	// .env* prefix variants across allowed directories
	"prompts/.env",
	"prompts/.envlocal",
	"graph/.env-bak",
	"themes/.ENV2",
	"prompts/nested/.env.backup",
	// user-auth.json* variants
	"prompts/user-auth.json",
	"graph/user-auth.json-bak",
	"themes/user-auth.json2",
	"core-plugin-data/user-auth.json.bak",
	// *-credentials.json* variants
	"prompts/google-credentials.json",
	"graph/custom-credentials.json2",
	"themes/api-credentials.json-bak",
	"core-plugin-data/sub/custom-credentials.json.old",
	// existing exact secret
	"core-plugin-data/auth.json",
	// search.db* / library-search.db* variants
	"prompts/search.db",
	"graph/search.db-extra",
	"themes/search.db.tmp",
	"core-plugin-data/search.db2",
	"prompts/library-search.db",
	"graph/library-search.db.tmp",
	"themes/library-search.db-extra",
	// existing derived index rules
	"core-plugin-data/fts.db",
	"graph/custom-search.db",
	"themes/custom.fts.db",
	"core-plugin-data/search-index.bin",
	// *.extracted.json outside attachments/ (case-insensitive)
	"prompts/foo.extracted.json",
	"graph/bar.extracted.json",
	"core-plugin-data/baz.extracted.json",
	"themes/UPPER.Extracted.JSON",
	"prompts/nested/caches/deep.extracted.json",
	// plugin credential files at plugin data locations (issue #30)
	"core-plugin-data/demo-plugin/credentials.json",
	"core-plugin-data/demo-plugin/.credentials.json-0b5c1e8a-3f2d-4c6b-9a1e-7d4f2b8c6e10.tmp",
	"plugins/demo-plugin/data/credentials.json",
	"plugins/demo-plugin/data/.credentials.json-0b5c1e8a-3f2d-4c6b-9a1e-7d4f2b8c6e10.tmp",
];

const INCLUDED_PATHS = [
	"settings.json",
	"prompts/keep.md",
	"graph/nodes.jsonl",
	"themes/theme.json",
	"core-plugin-data/flashcards/flashcards.json",
	// look-alikes that stay included: nested or non-credential plugin data (issue #30)
	"core-plugin-data/flashcards/cache/credentials.json",
	"core-plugin-data/demo-plugin/settings.json",
];

function seedExportProfile(dataDir: string): string {
	for (const rel of SECRET_AND_INDEX_PATHS) writeFileAt(dataDir, rel, `excluded ${rel}`);
	for (const rel of INCLUDED_PATHS) writeFileAt(dataDir, rel, `included ${rel}`);
	return writeAttachment(dataDir, "notes.extracted.json", Buffer.from("%PDF canonical extracted attachment", "utf8"));
}

describe("M0 Audit 3.11 (Server): strict exclusion filters and V1 checksum tolerance", () => {
	for (const format of [1, 2]) {
		it(`V${format} archives cannot bypass exclusion filters through canonical extracted-looking attachments`, async () => {
			const source = makeTempDir("lh-attachment-filter-source-");
			const snapshot = createBackupSnapshotV2({ dataDir: source, reason: "manual", includeLibrary: false });
			const base = format === 2 ? unpackTarGz(fs.readFileSync(path.join(source, ".backups", `${snapshot.id}.tar.gz`))).filter((e) => e.path !== "backup-manifest.json") : [];
			const entries = [...base];
			const attachments = ["user-auth.json-bak.extracted.json", ".env.extracted.json", "api-credentials.json.extracted.json", "search.db.extracted.json", "notes.tmp-test.extracted.json", "notes.extracted.json"].map((filename) => {
				const bytes = Buffer.from(`original ${filename}`);
				const id = writeAttachment(source, filename, bytes);
				const rel = `attachments/${id}/${filename}`;
				entries.push({ path: rel, bytes }, { path: `attachments/${id}.meta.json`, bytes: fs.readFileSync(path.join(source, "attachments", `${id}.meta.json`)) });
				return rel;
			});
			const fileChecksums = Object.fromEntries(entries.map((e) => [e.path, sha256Hex(e.bytes)]));
			entries.push({ path: "backup-manifest.json", bytes: Buffer.from(JSON.stringify({ formatVersion: format, fileChecksums })) });
			const targetDir = makeTempDir("lh-attachment-filter-target-");
			await assert.rejects(() => restoreFromArchiveSourceV2Async({ source: packTarGz(entries), targetDir, mode: "replace", dryRun: false, safetyReason: "pre-restore" }), /attachment integrity check failed/i);
			for (const rel of attachments) assert.equal(fs.existsSync(path.join(targetDir, rel)), false, rel);
			closeAppDb(targetDir);
			closeAppDb(source);
		});
	}

	it("V1 Multipart merge preserves Library when core prompt creation fails", async (t) => {
		closeAppDb(BOOT_DATA_DIR);
fs.rmSync(BOOT_DATA_DIR, { recursive: true, force: true });
		fs.mkdirSync(BOOT_DATA_DIR, { recursive: true });
		const bytes = Buffer.from("incoming library");
		const now = "2026-04-01T00:00:00.000Z";
		const archive = buildV1Archive([
			{ path: "prompts/system-prompt.md", bytes: Buffer.from("incoming prompt") },
			{ path: "library/catalog.json", bytes: Buffer.from(JSON.stringify({ version: 1, updatedAt: now, entries: [{
				id: "lib_f_keep12345678", kind: "file", name: "incoming.txt", relPath: "incoming.txt", parentId: null,
				mimeType: "text/plain", attachmentKind: "text", sizeBytes: bytes.length, sha256: sha256Hex(bytes), createdAt: now, updatedAt: now,
			}] })) },
			{ path: "library/files/lib_f_keep12345678", bytes },
		]);
		const rename = fs.renameSync;
		let injected = 0;
		t.mock.method(fs, "renameSync", (...args: Parameters<typeof fs.renameSync>) => {
			if (path.resolve(String(args[1])) === path.join(BOOT_DATA_DIR, "prompts")) {
				injected++;
				throw Object.assign(new Error("Prompt directory denied"), { code: "EACCES" });
			}
			return Reflect.apply(rename, fs, args);
		});
		const { POST } = await import("../app/api/backups/import/route.ts");
		const form = new FormData();
		form.set("file", new File([new Uint8Array(archive)], "merge.tar.gz"));
		form.set("mode", "merge");
		form.set("dryRun", "false");
		const response = await POST(new Request("http://localhost/api/backups/import", { method: "POST", body: form }));
		assert.equal(response.status, 400, await response.text());
		assert.ok(injected > 0);
		assert.equal(fs.existsSync(path.join(BOOT_DATA_DIR, "library/files/incoming.txt")), false);
	});

	it("V1 Library tolerance rejects duplicate excluded entries and unreferenced files in both previews", () => {
		const now = "2026-04-01T00:00:00.000Z";
		const excluded = { id: "lib_f_extr12345678", kind: "file", name: "notes.extracted.json", relPath: "notes.extracted.json", parentId: null, createdAt: now, updatedAt: now };
		for (const mode of ["merge", "replace"] as const) {
			for (const second of [excluded, { ...excluded, id: "lib_f_extr87654321" }]) {
				const archive = new Map([
					["library/catalog.json", Buffer.from(JSON.stringify({ version: 1, updatedAt: now, entries: [excluded, second] }))],
					[`library/files/${excluded.id}`, Buffer.from("excluded")],
					["library/files/lib_f_extra1234567", Buffer.from("unreferenced")],
				]);
				assert.throws(() => planLibraryRestore(archive, makeTempDir("lh-duplicate-library-"), mode, false, { skipExcludedEntries: true }), /duplicate Study Library catalog entry/i);
			}
		}
	});

	it("V1 JSON merge rejects Library preparation failure before importing core data", (t) => {
		const targetDir = makeTempDir("lh-v1-merge-library-order-");
		const bytes = Buffer.from("incoming library");
		const now = "2026-04-01T00:00:00.000Z";
		const entries = [
			{ path: "prompts/system-prompt.md", bytes: Buffer.from("incoming prompt") },
			{ path: "library/catalog.json", bytes: Buffer.from(JSON.stringify({ version: 1, updatedAt: now, entries: [{
				id: "lib_f_keep12345678", kind: "file", name: "incoming.txt", relPath: "incoming.txt", parentId: null,
				mimeType: "text/plain", attachmentKind: "text", sizeBytes: bytes.length, sha256: sha256Hex(bytes), createdAt: now, updatedAt: now,
			}] })) },
			{ path: "library/files/lib_f_keep12345678", bytes },
		];
		const mkdir = fs.mkdirSync;
		let injected = false;
		t.mock.method(fs, "mkdirSync", (...args: Parameters<typeof fs.mkdirSync>) => {
			if (String(args[0]).includes(`${path.sep}.library-stage-`)) {
				injected = true;
				throw Object.assign(new Error("Library preparation denied"), { code: "EACCES" });
			}
			return mkdir(...args);
		});
		assert.throws(() => importChunkedProfile({
			files: entries.map((entry) => ({ path: entry.path, contentBase64: entry.bytes.toString("base64") })),
			dataDir: targetDir, mode: "merge",
		}), /Library preparation denied/);
		assert.equal(injected, true);
		assert.equal(fs.existsSync(path.join(targetDir, "prompts/system-prompt.md")), false);
	});
	for (const transport of ["sync", "json"] as const) {
		for (const phase of ["preparation", "installation"] as const) {
			it(`V1 ${transport} failed Library activation during ${phase} cannot resume after profile rollback`, async (t) => {
				const targetDir = makeTempDir("lh-v1-library-rollback-");
				writeFileAt(targetDir, "library/files/original.txt", "original library");
				writeFileAt(targetDir, "chats/keep.json", "original chat");
				listLibrary({ dataDir: targetDir });
				const bytes = Buffer.from("incoming library");
				const now = "2026-04-01T00:00:00.000Z";
				const entries = [
					{ path: "prompts/incoming.md", bytes: Buffer.from("incoming prompt") },
					{ path: "library/catalog.json", bytes: Buffer.from(JSON.stringify({ version: 1, updatedAt: now, entries: [{
						id: "lib_f_keep12345678", kind: "file", name: "incoming.txt", relPath: "incoming.txt", parentId: null,
						mimeType: "text/plain", attachmentKind: "text", sizeBytes: bytes.length, sha256: sha256Hex(bytes), createdAt: now, updatedAt: now,
					}] })) },
					{ path: "library/files/lib_f_keep12345678", bytes },
				];
				const rename = fs.renameSync;
				let injected = false;
				const fault = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
					if (phase === "preparation"
						? path.basename(String(from)).startsWith(".library-stage-")
						: path.basename(String(from)) === "library" && String(from).includes(".library-prepared")) {
						injected = true;
						throw Object.assign(new Error("Library activation locked"), { code: "EPERM" });
					}
					return rename(from, to);
				});
				try {
					assert.throws(() => transport === "sync"
						? importBackupArchive({ archiveBytes: buildV1Archive(entries), dataDir: targetDir, mode: "replace" })
						: importChunkedProfile({ files: entries.map((entry) => ({ path: entry.path, contentBase64: entry.bytes.toString("base64") })), dataDir: targetDir, mode: "replace" }), /Library activation locked/);
				} finally {
					fault.mock.restore();
				}
				assert.equal(injected, true);
				// Reopening invokes recovery, so checking only the files immediately after failure misses data loss.
				assert.deepEqual(listLibrary({ dataDir: targetDir }).entries.map((entry) => entry.name), ["original.txt"]);
				assert.equal(fs.readFileSync(path.join(targetDir, "library/files/original.txt"), "utf8"), "original library");
				assert.equal(fs.readFileSync(path.join(targetDir, "chats/keep.json"), "utf8"), "original chat");
				assert.equal(fs.existsSync(path.join(targetDir, "prompts/incoming.md")), false);
			});
		}
	}
	for (const transport of ["sync", "json"] as const) {
		it(`V1 ${transport} replace preserves the live profile when an extraction cache is locked`, { skip: process.platform !== "win32" }, async () => {
			closeAppDb(BOOT_DATA_DIR);
fs.rmSync(BOOT_DATA_DIR, { recursive: true, force: true });
			const original = Buffer.from("%PDF original retained on failed replace");
			const id = writeAttachment(BOOT_DATA_DIR, "document.pdf", original);
			const cachePath = `attachments/${id}/${id}.extracted.json`;
			writeFileAt(BOOT_DATA_DIR, cachePath, '{"pages":["cached"]}');
			const retained = ["chats/keep.json", "jobs/keep.json", "settings.json", "library/keep.txt", "activity-index.json"];
			for (const rel of retained) writeFileAt(BOOT_DATA_DIR, rel, `original ${rel}`);
			const entries = [{ path: "prompts/incoming.md", bytes: Buffer.from("incoming") }];
			const { POST } = await import("../app/api/backups/import/route.ts");
			const lock = spawn("powershell.exe", ["-NoProfile", "-Command", "$ErrorActionPreference='Stop'; $stream=[System.IO.File]::Open($env:LH_TEST_LOCK_PATH, 'Open', 'ReadWrite', 'None'); try { [Console]::WriteLine('locked'); [Console]::ReadLine() | Out-Null } finally { $stream.Dispose() }"], {
				env: { ...process.env, LH_TEST_LOCK_PATH: path.join(BOOT_DATA_DIR, cachePath) }, windowsHide: true,
			});
			const exited = once(lock, "exit");
			try {
				const [ready] = await Promise.race([once(lock.stdout, "data"), exited.then(() => { throw new Error("Lock process exited before acquiring the lock"); })]);
				assert.equal(ready.toString().trim(), "locked");
				assert.throws(() => fs.readFileSync(path.join(BOOT_DATA_DIR, cachePath)), { code: "EBUSY" });
				if (transport === "sync") {
					assert.throws(() => importBackupArchive({ archiveBytes: buildV1Archive(entries), dataDir: BOOT_DATA_DIR, mode: "replace" }));
				} else {
					const response = await POST(new Request("http://localhost/api/backups/import", {
						method: "POST", headers: { "content-type": "application/json" },
						body: JSON.stringify({ mode: "replace", files: entries.map((e) => ({ path: e.path, contentBase64: e.bytes.toString("base64") })) }),
					}));
					assert.equal(response.status, 400, await response.text());
				}
				for (const rel of retained) assert.equal(fs.readFileSync(path.join(BOOT_DATA_DIR, rel), "utf8"), `original ${rel}`);
				assert.deepEqual(fs.readFileSync(path.join(BOOT_DATA_DIR, "attachments", id, "document.pdf")), original);
				assert.equal(fs.existsSync(path.join(BOOT_DATA_DIR, "prompts/incoming.md")), false);
			} finally {
				lock.stdin.end("\n");
				await exited;
			}
			assert.equal(fs.readFileSync(path.join(BOOT_DATA_DIR, cachePath), "utf8"), '{"pages":["cached"]}');
		});
	}
	for (const lockedKind of ["cache", "original"] as const) {
		it(`V1 merge ${lockedKind === "cache" ? "skips a read-locked PDF extraction cache in its safety backup" : "rejects a read-locked canonical extracted-looking original before writing"}`, { skip: process.platform !== "win32" }, async () => {
			closeAppDb(BOOT_DATA_DIR);
fs.rmSync(BOOT_DATA_DIR, { recursive: true, force: true });
			const target = BOOT_DATA_DIR;
			const original = Buffer.from("%PDF-1.7\noriginal retained in safety backup\n%%EOF");
			const filename = lockedKind === "cache" ? "test.pdf" : "notes.extracted.json";
			const id = writeAttachment(target, filename, original);
			const cachePath = `attachments/${id}/${id}.extracted.json`;
			const lockedPath = path.join(target, lockedKind === "cache" ? cachePath : `attachments/${id}/${filename}`);
			writeFileAt(target, cachePath, '{"pages":["derived text"]}');
			const source = makeTempDir("lh-v1-locked-cache-source-");
			const incoming = Buffer.from("%PDF-1.7\nincoming original\n%%EOF");
			const incomingId = writeAttachment(source, "incoming.pdf", incoming);
			const lock = spawn("powershell.exe", ["-NoProfile", "-Command", "$ErrorActionPreference='Stop'; $stream=[System.IO.File]::Open($env:LH_TEST_LOCK_PATH, 'Open', 'ReadWrite', 'None'); try { [Console]::WriteLine('locked'); [Console]::ReadLine() | Out-Null } finally { $stream.Dispose() }"], {
				env: { ...process.env, LH_TEST_LOCK_PATH: lockedPath }, windowsHide: true,
			});
			const exited = once(lock, "exit");
			try {
				const [ready] = await Promise.race([
					once(lock.stdout, "data"),
					exited.then(() => { throw new Error("File lock process exited before acquiring the lock"); }),
				]);
				assert.equal(ready.toString().trim(), "locked");
				assert.throws(() => fs.readFileSync(lockedPath), { code: "EBUSY" }, "fixture must deny reads");
				const run = () => importBackupArchive({
					archiveBytes: buildV1Archive([
						{ path: `attachments/${incomingId}/incoming.pdf`, bytes: incoming },
						{ path: `attachments/${incomingId}.meta.json`, bytes: fs.readFileSync(path.join(source, "attachments", `${incomingId}.meta.json`)) },
					]),
					dataDir: target, mode: "merge", dryRun: false,
				});
				if (lockedKind === "original") {
					assert.throws(run, { code: "EBUSY" });
					assert.equal(fs.existsSync(path.join(target, "attachments", incomingId)), false, "restore must not write before a successful safety backup");
					return;
				}
				const result = run();
				assert.equal(result.dryRun, false);
				assert.deepEqual(fs.readFileSync(path.join(target, "attachments", incomingId, "incoming.pdf")), incoming);
				const safetyFile = fs.readdirSync(path.join(target, ".backups")).find((f) => f.endsWith(".tar.gz"))!;
				const entries = unpackTarGz(fs.readFileSync(path.join(target, ".backups", safetyFile)));
				assert.deepEqual(entries.find((e) => e.path === `attachments/${id}/test.pdf`)?.bytes, original);
				assert.equal(entries.some((e) => e.path === cachePath), false);
			} finally {
				lock.stdin.end("\n");
				await exited;
			}
		});
	}
	for (const transport of ["json", "multipart", "sync"] as const) {
		for (const fixture of ["cache", "original"] as const) {
			it(`wired V1 ${transport} preserves ${fixture === "original" ? "canonical extracted-looking originals and safety copies" : "originals but omits actual extraction caches"}`, async () => {
				closeAppDb(BOOT_DATA_DIR);
fs.rmSync(BOOT_DATA_DIR, { recursive: true, force: true });
				const oldId = writeAttachment(BOOT_DATA_DIR, "notes.extracted.json", Buffer.from("old canonical original"));
				const source = makeTempDir("lh-v1-attachment-source-");
				const filename = fixture === "original" ? "notes.extracted.json" : "document.pdf";
				const bytes = Buffer.from("incoming canonical original");
				const id = writeAttachment(source, filename, bytes);
				const cachePath = `attachments/${id}/${id}.extracted.json`;
				const entries = [
					{ path: `attachments/${id}/${filename}`, bytes },
					{ path: cachePath, bytes: Buffer.from('{"pages":["derived text"]}') },
					// Put metadata last to ensure archive ordering cannot change the exception.
					{ path: `attachments/${id}.meta.json`, bytes: fs.readFileSync(path.join(source, "attachments", `${id}.meta.json`)) },
				];
				const archive = buildV1Archive(entries);
				if (transport === "sync") {
					importBackupArchive({ archiveBytes: archive, dataDir: BOOT_DATA_DIR, mode: "replace", dryRun: false });
				} else {
					const { POST } = await import("../app/api/backups/import/route.ts");
					let request: Request;
					if (transport === "json") {
						request = new Request("http://localhost/api/backups/import", {
							method: "POST", headers: { "content-type": "application/json" },
							body: JSON.stringify({ mode: "replace", dryRun: false, files: unpackTarGz(archive).map((e) => ({ path: e.path, contentBase64: e.bytes.toString("base64") })) }),
						});
					} else {
						const form = new FormData();
						form.set("file", new File([new Uint8Array(archive)], "attachments.tar.gz"));
						form.set("mode", "replace");
						form.set("dryRun", "false");
						request = new Request("http://localhost/api/backups/import", { method: "POST", body: form });
					}
					const response = await POST(request);
					assert.equal(response.status, 200, await response.text());
				}
				assert.deepEqual(fs.readFileSync(path.join(BOOT_DATA_DIR, "attachments", id, filename)), bytes);
				assert.equal(fs.existsSync(path.join(BOOT_DATA_DIR, cachePath)), false, "actual PDF extraction cache must be omitted");
				const safetyFile = fs.readdirSync(path.join(BOOT_DATA_DIR, ".backups")).find((f) => f.endsWith(".tar.gz"))!;
				const safetyEntries = unpackTarGz(fs.readFileSync(path.join(BOOT_DATA_DIR, ".backups", safetyFile)));
				assert.equal(safetyEntries.find((e) => e.path === `attachments/${oldId}/notes.extracted.json`)?.bytes.toString(), "old canonical original", "safety backup must retain original bytes");
			});
		}
	}
	for (const transport of ["json", "multipart", "sync"] as const) {
		for (const cachePath of ["search.db-extra", "core-plugin-data/search.db-extra"]) {
			it(`wired V1 ${transport} verifies and omits historical ${cachePath}`, async () => {
				const { POST } = await import("../app/api/backups/import/route.ts");
				for (const mode of ["merge", "replace"] as const) {
					for (const dryRun of [true, false]) {
						for (const corruption of ["none", "tampered-cache", "missing-cache", "tampered-data", "missing-data"]) {
							// The HTTP handler uses the isolated boot profile fixed before any imports.
							closeAppDb(BOOT_DATA_DIR);
fs.rmSync(BOOT_DATA_DIR, { recursive: true, force: true });
							writeFileAt(BOOT_DATA_DIR, "core-plugin-data/local.txt", "local");
							const before = fs.readdirSync(BOOT_DATA_DIR, { recursive: true });
							const entries = [
								{ path: "core-plugin-data/incoming.txt", bytes: Buffer.from("incoming") },
								{ path: cachePath, bytes: Buffer.from("historical cache") },
								...SECRET_AND_INDEX_PATHS.map((rel) => ({ path: rel, bytes: Buffer.from("excluded") })),
							];
							const affected = corruption.endsWith("cache") ? cachePath : "core-plugin-data/incoming.txt";
							const archive = buildV1Archive(
								entries.filter((e) => !corruption.startsWith("missing") || e.path !== affected),
								corruption.startsWith("tampered") ? { [affected]: "0".repeat(64) } : {},
								corruption.startsWith("missing") ? { [affected]: sha256Hex("missing bytes") } : {},
							);
							const label = `${mode}/${dryRun}/${corruption}`;
							if (transport === "sync") {
								const run = () => importBackupArchive({ archiveBytes: archive, dataDir: BOOT_DATA_DIR, mode, dryRun });
								if (corruption === "none") run();
								else assert.throws(run, /missing file|checksum mismatch/, label);
							} else {
								let request: Request;
								if (transport === "json") {
									request = new Request("http://localhost/api/backups/import", {
										method: "POST", headers: { "content-type": "application/json" },
										body: JSON.stringify({ mode, dryRun, files: unpackTarGz(archive).map((e) => ({ path: e.path, contentBase64: e.bytes.toString("base64") })) }),
									});
								} else {
									const form = new FormData();
									form.set("file", new File([new Uint8Array(archive)], "historical.tar.gz"));
									form.set("mode", mode);
									form.set("dryRun", String(dryRun));
									request = new Request("http://localhost/api/backups/import", { method: "POST", body: form });
								}
								const response = await POST(request);
								const body = await response.json();
								assert.equal(response.status, corruption === "none" ? 200 : 400, `${label}: ${JSON.stringify(body)}`);
								if (corruption !== "none") assert.match(body.error, /missing file|checksum mismatch/);
							}
							assert.equal(fs.existsSync(path.join(BOOT_DATA_DIR, cachePath)), false, label);
							for (const rel of SECRET_AND_INDEX_PATHS) assert.equal(fs.existsSync(path.join(BOOT_DATA_DIR, rel)), false, `${label}: ${rel}`);
							if (dryRun || corruption !== "none") {
								assert.deepEqual(fs.readdirSync(BOOT_DATA_DIR, { recursive: true }), before, label);
								assert.equal(fs.readFileSync(path.join(BOOT_DATA_DIR, "core-plugin-data/local.txt"), "utf8"), "local");
							} else {
								assert.equal(fs.readFileSync(path.join(BOOT_DATA_DIR, "core-plugin-data/incoming.txt"), "utf8"), "incoming");
								if (mode === "merge") assert.equal(fs.readFileSync(path.join(BOOT_DATA_DIR, "core-plugin-data/local.txt"), "utf8"), "local");
								assert.equal(fs.readdirSync(path.join(BOOT_DATA_DIR, ".backups")).some((f) => f.endsWith(".tar.gz")), true);
							}
						}
					}
				}
			});
		}
	}

	it("V2 export excludes every secret/index/extracted variant but keeps a canonical notes.extracted.json attachment", async () => {
		const dataDir = makeTempDir("lh-m0-3-11-server-export-");
		const attachmentId = seedExportProfile(dataDir);

		const meta = createBackupSnapshotV2({ dataDir, reason: "manual", includeLibrary: false });
		const archive = fs.readFileSync(path.join(dataDir, ".backups", `${meta.id}.tar.gz`));
		const paths = archivePaths(archive);

		for (const rel of SECRET_AND_INDEX_PATHS) {
			assert.equal(paths.includes(rel), false, `${rel} must not be exported in V2 archive`);
		}
		for (const rel of INCLUDED_PATHS) {
			assert.ok(paths.includes(rel), `${rel} must stay in V2 archive`);
		}
		assert.ok(paths.includes("learnharness.db"), "learnharness.db must be exported");
		assert.ok(paths.includes(`attachments/${attachmentId}/notes.extracted.json`), "canonical attachment must be exported");
		assert.ok(paths.includes(`attachments/${attachmentId}.meta.json`), "canonical attachment metadata must be exported");

		const targetDir = makeTempDir("lh-m0-3-11-server-restore-");
		await restoreFromArchiveSourceV2Async({
			source: archive,
			targetDir,
			mode: "replace",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		assert.equal(
			fs.readFileSync(path.join(targetDir, "attachments", attachmentId, "notes.extracted.json"), "utf8"),
			"%PDF canonical extracted attachment",
			"canonical attachment must restore cleanly",
		);
		assert.equal(fs.existsSync(path.join(targetDir, "prompts", "foo.extracted.json")), false);
		assert.equal(fs.existsSync(path.join(targetDir, "graph", "bar.extracted.json")), false);
		assert.equal(fs.existsSync(path.join(targetDir, "core-plugin-data", "baz.extracted.json")), false);
		closeAppDb(targetDir);
		closeAppDb(dataDir);
	});

	it("V2 restore skips injected disallowed entries without a manifest bypass and stays strict on genuinely missing files", async () => {
		const dataDir = makeTempDir("lh-m0-3-11-server-inject-src-");
		writeFileAt(dataDir, "settings.json", JSON.stringify({ version: 1 }));
		writeFileAt(dataDir, "prompts/keep.md", "keep\n");
		const meta = createBackupSnapshotV2({ dataDir, reason: "manual", includeLibrary: false });
		const archivePath = path.join(dataDir, ".backups", `${meta.id}.tar.gz`);
		const entries = unpackTarGz(fs.readFileSync(archivePath));

		const poisoned = [
			...entries,
			{ path: "prompts/injected.extracted.json", bytes: Buffer.from("injected cache") },
			{ path: "prompts/search.db-extra", bytes: Buffer.from("injected index") },
			{ path: "attachments/orphan.extracted.json", bytes: Buffer.from("injected orphan cache") },
		];
		const targetDir = makeTempDir("lh-m0-3-11-server-inject-dst-");
		const result = await restoreFromArchiveSourceV2Async({
			source: packTarGz(poisoned),
			targetDir,
			mode: "replace",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		for (const rel of ["prompts/injected.extracted.json", "prompts/search.db-extra", "attachments/orphan.extracted.json"]) {
			assert.ok(result.warnings.some((w) => w.includes(rel)), `${rel} must be reported as skipped`);
			assert.equal(fs.existsSync(path.join(targetDir, ...rel.split("/"))), false, `${rel} must not be written`);
		}
		assert.equal(fs.existsSync(path.join(targetDir, "prompts", "keep.md")), true);

		// V2 manifests stay strict: a missing normal file listed in fileChecksums must fail.
		const manifestEntry = entries.find((e) => e.path === "backup-manifest.json");
		assert.ok(manifestEntry);
		const manifest = JSON.parse(manifestEntry.bytes.toString("utf8")) as {
			formatVersion: number;
			fileChecksums: Record<string, string>;
		};
		assert.equal(manifest.formatVersion, BACKUP_ARCHIVE_FORMAT_VERSION_V2);
		manifest.fileChecksums["prompts/missing.md"] = sha256Hex("missing");
		const strictEntries = entries.map((e) =>
			e.path === "backup-manifest.json" ? { path: e.path, bytes: Buffer.from(JSON.stringify(manifest, null, "\t")) } : e,
		);
		const strictTarget = makeTempDir("lh-m0-3-11-server-v2-strict-");
		await assert.rejects(
			() =>
				restoreFromArchiveSourceV2Async({
					source: packTarGz(strictEntries),
					targetDir: strictTarget,
					mode: "replace",
					dryRun: false,
					safetyReason: "pre-restore",
				}),
			/missing file/i,
			"V2 restore must not tolerate a missing normal file listed in the manifest",
		);

		closeAppDb(targetDir);
		closeAppDb(strictTarget);
		closeAppDb(dataDir);
	});

	it("V2 restore tolerate-and-skips pre-exclusion plugin credential entries listed in the manifest, but stays strict on tampering and absence (N5)", async () => {
		const dataDir = makeTempDir("lh-m0-3-11-server-plugcred-src-");
		writeFileAt(dataDir, "settings.json", JSON.stringify({ version: 1 }));
		writeFileAt(dataDir, "prompts/keep.md", "keep\n");
		const meta = createBackupSnapshotV2({ dataDir, reason: "manual", includeLibrary: false });
		const baseEntries = unpackTarGz(fs.readFileSync(path.join(dataDir, ".backups", `${meta.id}.tar.gz`)));
		const manifestEntry = baseEntries.find((e) => e.path === "backup-manifest.json");
		assert.ok(manifestEntry);
		const baseManifest = JSON.parse(manifestEntry.bytes.toString("utf8")) as {
			formatVersion: number;
			fileChecksums: Record<string, string>;
		};
		assert.equal(baseManifest.formatVersion, BACKUP_ARCHIVE_FORMAT_VERSION_V2);

		const credPath = "core-plugin-data/demo-plugin/credentials.json";
		const credBytes = Buffer.from(JSON.stringify({ apiKey: "synthetic-placeholder" }));
		const withCredChecksum = (checksum: string, includeEntry: boolean) => {
			const manifest = { ...baseManifest, fileChecksums: { ...baseManifest.fileChecksums, [credPath]: checksum } };
			const entries = baseEntries
				.filter((e) => e.path !== "backup-manifest.json")
				.concat(includeEntry ? [{ path: credPath, bytes: credBytes }] : []);
			entries.push({ path: "backup-manifest.json", bytes: Buffer.from(JSON.stringify(manifest, null, "\t")) });
			return packTarGz(entries);
		};

		// Entry present with matching checksum: restore succeeds, skips the secret with a warning, never persists it.
		const targetDir = makeTempDir("lh-m0-3-11-server-plugcred-dst-");
		const result = await restoreFromArchiveSourceV2Async({
			source: withCredChecksum(sha256Hex(credBytes), true),
			targetDir,
			mode: "replace",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		assert.ok(result.warnings.some((w) => w.includes(credPath)), "plugin credential entry must be reported as skipped");
		assert.equal(fs.existsSync(path.join(targetDir, "core-plugin-data", "demo-plugin", "credentials.json")), false);
		assert.equal(fs.existsSync(path.join(targetDir, "prompts", "keep.md")), true);

		// Tampered checksum on the skipped entry must still fail.
		const tamperedTarget = makeTempDir("lh-m0-3-11-server-plugcred-tampered-");
		await assert.rejects(
			() =>
				restoreFromArchiveSourceV2Async({
					source: withCredChecksum(sha256Hex("tampered"), true),
					targetDir: tamperedTarget,
					mode: "replace",
					dryRun: false,
					safetyReason: "pre-restore",
				}),
			/checksum mismatch/i,
		);

		// Manifest-only entry (absent from the archive) must still fail: tolerance requires the staged entry.
		const absentTarget = makeTempDir("lh-m0-3-11-server-plugcred-absent-");
		await assert.rejects(
			() =>
				restoreFromArchiveSourceV2Async({
					source: withCredChecksum(sha256Hex(credBytes), false),
					targetDir: absentTarget,
					mode: "replace",
					dryRun: false,
					safetyReason: "pre-restore",
				}),
			/missing file/i,
		);

		closeAppDb(targetDir);
		closeAppDb(tamperedTarget);
		closeAppDb(absentTarget);
		closeAppDb(dataDir);
	});

	it("historical V1 archives import cleanly when manifest lists now-excluded derived paths, but still reject tampering and genuinely missing data", async () => {
		const v1Entries = [
			{ path: "settings.json", bytes: Buffer.from(JSON.stringify({ version: 1, marker: "v1" })) },
			{ path: "prompts/keep.md", bytes: Buffer.from("v1 keep\n") },
			{ path: "prompts/foo.extracted.json", bytes: Buffer.from('{"cached":"prompt"}') },
			{ path: "search.db-extra", bytes: Buffer.from("derived index variant") },
			{ path: "attachments/cache.extracted.json", bytes: Buffer.from('{"cached":"attachment"}') },
			{ path: "library/.meta/x.json", bytes: Buffer.from('{"cached":"library"}') },
			{ path: "core-plugin-data/demo-plugin/credentials.json", bytes: Buffer.from('{"apiKey":"synthetic-placeholder"}') },
		];
		const archive = buildV1Archive(v1Entries);

		for (const mode of ["replace", "merge"] as const) {
			const targetDir = makeTempDir(`lh-m0-3-11-server-v1-${mode}-`);
			await restoreFromArchiveSourceV2Async({
				source: archive,
				targetDir,
				mode,
				dryRun: false,
				safetyReason: "pre-restore",
			});
			assert.equal(
				JSON.parse(fs.readFileSync(path.join(targetDir, "settings.json"), "utf8")).marker,
				"v1",
				`${mode}: valid V1 data must restore`,
			);
			assert.equal(fs.readFileSync(path.join(targetDir, "prompts", "keep.md"), "utf8"), "v1 keep\n");
			for (const rel of ["prompts/foo.extracted.json", "search.db-extra", "attachments/cache.extracted.json", "library/.meta/x.json", "core-plugin-data/demo-plugin/credentials.json"]) {
				assert.equal(fs.existsSync(path.join(targetDir, ...rel.split("/"))), false, `${mode}: ${rel} must not be written`);
			}
			closeAppDb(targetDir);
		}

		// Tampering with a skipped V1 entry's checksum must still fail.
		const tamperedArchive = buildV1Archive(v1Entries, {
			"prompts/foo.extracted.json": sha256Hex("tampered content"),
		});
		const tamperedTarget = makeTempDir("lh-m0-3-11-server-v1-tampered-");
		await assert.rejects(
			() =>
				restoreFromArchiveSourceV2Async({
					source: tamperedArchive,
					targetDir: tamperedTarget,
					mode: "replace",
					dryRun: false,
					safetyReason: "pre-restore",
				}),
			/checksum mismatch/i,
			"V1 tolerance must still verify the checksum of a skipped disallowed entry",
		);

		// A genuinely missing normal V1 file must never be tolerated.
		const missingArchive = buildV1Archive(
			[{ path: "settings.json", bytes: Buffer.from(JSON.stringify({ version: 1 })) }],
			{},
			{ "prompts/missing.md": sha256Hex("missing") },
		);
		const missingTarget = makeTempDir("lh-m0-3-11-server-v1-missing-");
		await assert.rejects(
			() =>
				restoreFromArchiveSourceV2Async({
					source: missingArchive,
					targetDir: missingTarget,
					mode: "replace",
					dryRun: false,
					safetyReason: "pre-restore",
				}),
			/missing file/i,
			"V1 tolerance must never hide a missing normal data file",
		);

		// An absent excluded path listed in a V1 manifest (not present in archive at all) must also fail.
		const absentExcludedArchive = buildV1Archive(
			[{ path: "settings.json", bytes: Buffer.from(JSON.stringify({ version: 1 })) }],
			{},
			{ "prompts/ghost.extracted.json": sha256Hex("never in archive") },
		);
		const absentTarget = makeTempDir("lh-m0-3-11-server-v1-absent-");
		await assert.rejects(
			() =>
				restoreFromArchiveSourceV2Async({
					source: absentExcludedArchive,
					targetDir: absentTarget,
					mode: "replace",
					dryRun: false,
					safetyReason: "pre-restore",
				}),
			/missing file/i,
			"V1 tolerance must not silently accept absent entries missing from the archive",
		);

		closeAppDb(tamperedTarget);
		closeAppDb(missingTarget);
		closeAppDb(absentTarget);
	});

	it("Study Library export excludes search-index.* and *.extracted.json without mutating the source catalog", async () => {
		const dataDir = makeTempDir("lh-m0-3-11-library-export-");
		ensureProfileBootstrapped(dataDir);
		getAppDb(dataDir);
		const libFiles = path.join(dataDir, "library", "files");
		fs.mkdirSync(libFiles, { recursive: true });
		const keepBytes = Buffer.from("regular study note\n", "utf8");
		const extractedBytes = Buffer.from('{"text":"legacy"}\n', "utf8");
		const indexBytes = Buffer.from("search index junk\n", "utf8");
		const credBytes = Buffer.from("practice credentials\n", "utf8");
		fs.writeFileSync(path.join(libFiles, "chapter1.txt"), keepBytes);
		fs.writeFileSync(path.join(libFiles, "notes.extracted.json"), extractedBytes);
		fs.writeFileSync(path.join(libFiles, "search-index.db.txt"), indexBytes);
		fs.writeFileSync(path.join(libFiles, "practice-credentials.json2"), credBytes);

		const now = new Date(Date.now() + 60_000).toISOString();
		const initialCatalog = {
			version: 1,
			updatedAt: now,
			entries: [
				{
					id: "lib_f_keep12345678",
					kind: "file",
					name: "chapter1.txt",
					relPath: "chapter1.txt",
					parentId: null,
					mimeType: "text/plain",
					sizeBytes: keepBytes.length,
					sha256: sha256Hex(keepBytes),
					createdAt: now,
					updatedAt: now,
				},
				{
					id: "lib_f_extr12345678",
					kind: "file",
					name: "notes.extracted.json",
					relPath: "notes.extracted.json",
					parentId: null,
					mimeType: "application/json",
					sizeBytes: extractedBytes.length,
					sha256: sha256Hex(extractedBytes),
					createdAt: now,
					updatedAt: now,
				},
				{
					id: "lib_f_idx112345678",
					kind: "file",
					name: "search-index.db.txt",
					relPath: "search-index.db.txt",
					parentId: null,
					mimeType: "text/plain",
					sizeBytes: indexBytes.length,
					sha256: sha256Hex(indexBytes),
					createdAt: now,
					updatedAt: now,
				},
				{
					id: "lib_f_cred12345678",
					kind: "file",
					name: "practice-credentials.json2",
					relPath: "practice-credentials.json2",
					parentId: null,
					mimeType: "text/plain",
					sizeBytes: credBytes.length,
					sha256: sha256Hex(credBytes),
					createdAt: now,
					updatedAt: now,
				},
			],
		};
		const catalogPath = path.join(dataDir, "library", "catalog.json");
		const originalCatalogRaw = JSON.stringify(initialCatalog, null, "\t");
		fs.writeFileSync(catalogPath, originalCatalogRaw, "utf8");

		const exported = createBackupSnapshotV2({ dataDir, reason: "manual", includeLibrary: true });
		const archiveEntries = unpackTarGz(fs.readFileSync(path.join(dataDir, ".backups", `${exported.id}.tar.gz`)));
		const archivePaths = new Set(archiveEntries.map((e) => e.path));
		assert.equal(archivePaths.has("library/files/lib_f_keep12345678"), true, "regular library file must export");
		assert.equal(archivePaths.has("library/files/lib_f_extr12345678"), false, "notes.extracted.json must not export");
		assert.equal(archivePaths.has("library/files/lib_f_idx112345678"), false, "search-index.db.txt must not export");
		assert.equal(archivePaths.has("library/files/lib_f_cred12345678"), false, "practice-credentials.json2 must not export");

		// Source catalog on disk must remain byte-for-byte untouched with all legacy IDs intact.
		assert.equal(fs.readFileSync(catalogPath, "utf8"), originalCatalogRaw);

		// Normal Library listing and ID lookup on the same legacy profile must NOT drop legacy IDs.
		const listed = listLibrary({ dataDir });
		assert.ok(listed.entries.some((e) => e.id === "lib_f_extr12345678"), "listLibrary must keep legacy notes.extracted.json ID");
		assert.ok(listed.entries.some((e) => e.id === "lib_f_cred12345678"), "listLibrary must keep legacy practice-credentials.json2 ID");
		assert.equal(resolveLibraryEntryById("lib_f_extr12345678", dataDir)?.entry.name, "notes.extracted.json");
		assert.equal(resolveLibraryEntryById("lib_f_cred12345678", dataDir)?.entry.name, "practice-credentials.json2");
		closeAppDb(dataDir);
	});

	it("historical V1 archive with a mixed Study Library catalog restores only regular entries", async () => {
		const keepBytes = Buffer.from("regular chapter text\n", "utf8");
		const extractedBytes = Buffer.from('{"text":"legacy extracted"}\n', "utf8");
		const indexBytes = Buffer.from("legacy search index\n", "utf8");
		const now = "2026-04-01T00:00:00.000Z";
		const mixedCatalog = {
			version: 1,
			updatedAt: now,
			entries: [
				{
					id: "lib_f_keep12345678",
					kind: "file",
					name: "chapter1.txt",
					relPath: "chapter1.txt",
					parentId: null,
					mimeType: "text/plain",
					attachmentKind: "text",
					sizeBytes: keepBytes.length,
					sha256: sha256Hex(keepBytes),
					createdAt: now,
					updatedAt: now,
				},
				{
					id: "lib_f_extr12345678",
					kind: "file",
					name: "notes.extracted.json",
					relPath: "notes.extracted.json",
					parentId: null,
					mimeType: "application/json",
					attachmentKind: "text",
					sizeBytes: extractedBytes.length,
					sha256: sha256Hex(extractedBytes),
					createdAt: now,
					updatedAt: now,
				},
				{
					id: "lib_f_idx112345678",
					kind: "file",
					name: "search-index.db.txt",
					relPath: "search-index.db.txt",
					parentId: null,
					mimeType: "text/plain",
					attachmentKind: "text",
					sizeBytes: indexBytes.length,
					sha256: sha256Hex(indexBytes),
					createdAt: now,
					updatedAt: now,
				},
			],
		};
		const catalogBytes = Buffer.from(JSON.stringify(mixedCatalog), "utf8");
		const v1MixedArchive = buildV1Archive([
			{ path: "settings.json", bytes: Buffer.from(JSON.stringify({ version: 1, marker: "v1-lib" }), "utf8") },
			{ path: "library/catalog.json", bytes: catalogBytes },
			{ path: "library/files/lib_f_keep12345678", bytes: keepBytes },
			{ path: "library/files/lib_f_extr12345678", bytes: extractedBytes },
			{ path: "library/files/lib_f_idx112345678", bytes: indexBytes },
		]);

		// JSON/chunked and synchronous archive imports must apply the same filtered merge.
		for (const transport of ["json", "archive"] as const) {
			const targetDir = makeTempDir(`lh-m0-3-11-legacy-${transport}-`);
			writeFileAt(targetDir, "library/files/existing.txt", "existing library content");
			const files = unpackTarGz(v1MixedArchive).map((entry) => ({
				path: entry.path, contentBase64: entry.bytes.toString("base64"),
			}));
			for (const dryRun of [true, false]) {
				const result = transport === "json"
					? importChunkedProfile({ files, dataDir: targetDir, mode: "merge", dryRun })
					: importBackupArchive({ archiveBytes: v1MixedArchive, dataDir: targetDir, mode: "merge", dryRun });
				assert.equal(result.dryRun, dryRun);
				assert.equal(fs.readFileSync(path.join(targetDir, "library/files/existing.txt"), "utf8"), "existing library content");
				assert.equal(fs.existsSync(path.join(targetDir, "library/files/chapter1.txt")), !dryRun);
				assert.equal(fs.existsSync(path.join(targetDir, "library/files/notes.extracted.json")), false);
				assert.equal(fs.existsSync(path.join(targetDir, "library/files/search-index.db.txt")), false);
				if (dryRun) {
					assert.equal(fs.existsSync(path.join(targetDir, "library/catalog.json")), false);
					assert.equal(fs.existsSync(path.join(targetDir, ".backups")), false);
				} else {
					assert.deepEqual(listLibrary({ dataDir: targetDir }).entries.map((entry) => entry.name).sort(), ["chapter1.txt", "existing.txt"]);
				}
			}
		}

		for (const mode of ["replace", "merge"] as const) {
			const targetDir = makeTempDir(`lh-m0-3-11-v1-mixed-lib-${mode}-`);
			await restoreFromArchiveSourceV2Async({
				source: v1MixedArchive,
				targetDir,
				mode,
				dryRun: false,
				safetyReason: "pre-restore",
			});
			assert.equal(fs.existsSync(path.join(targetDir, "library", "files", "chapter1.txt")), true);
			assert.equal(fs.existsSync(path.join(targetDir, "library", "files", "notes.extracted.json")), false);
			assert.equal(fs.existsSync(path.join(targetDir, "library", "files", "search-index.db.txt")), false);
			const restoredCatalog = JSON.parse(fs.readFileSync(path.join(targetDir, "library", "catalog.json"), "utf8"));
			assert.deepEqual(
				restoredCatalog.entries.map((e: { name: string }) => e.name),
				["chapter1.txt"],
			);
			closeAppDb(targetDir);

			// Currently wired V1 import (src/server/backups.ts) must also restore only regular entries in both modes.
			const v1TargetDir = makeTempDir(`lh-m0-3-11-v1-live-import-${mode}-`);
			await restoreFromArchiveSourceAsync({
				source: v1MixedArchive,
				targetDir: v1TargetDir,
				mode,
				dryRun: false,
				safetyReason: "pre-restore",
			});
			assert.equal(fs.existsSync(path.join(v1TargetDir, "library", "files", "chapter1.txt")), true);
			assert.equal(fs.existsSync(path.join(v1TargetDir, "library", "files", "notes.extracted.json")), false);
			assert.equal(fs.existsSync(path.join(v1TargetDir, "library", "files", "search-index.db.txt")), false);
			const v1RestoredCatalog = JSON.parse(fs.readFileSync(path.join(v1TargetDir, "library", "catalog.json"), "utf8"));
			assert.deepEqual(
				v1RestoredCatalog.entries.map((e: { name: string }) => e.name),
				["chapter1.txt"],
			);
		}
	});
});
