import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, beforeEach, describe, it } from "node:test";
import { unpackTarGz } from "../src/server/backup-archive.ts";

const require = createRequire(import.meta.url);
const localMigrateV2 = require("../electron/local-migrate-v2.cjs") as {
	inspectLocalDataDir: (dataDir: string) => {
		hasData: boolean;
		storageFormat: "sqlite" | "legacy_json" | "empty";
		counts: Record<string, number>;
	};
	createLocalSafetyCopy: (dataDir: string, userDataDir: string) => string;
	migrateLocalDataToServer: (opts: {
		dataDir: string;
		userDataDir: string;
		serverOrigin: string;
		dryRun?: boolean;
		fetchImpl: typeof fetch;
	}) => Promise<{ ok: boolean; dryRun?: boolean; error?: string }>;
};

const createdDirs: string[] = [];
const attachmentUploadAttempts: string[] = [];

beforeEach(() => {
	attachmentUploadAttempts.length = 0;
});

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	createdDirs.push(dir);
	return dir;
}

after(() => {
	for (const dir of createdDirs.reverse()) {
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			/* ignore */
		}
	}
});

function writeFile(dataDir: string, rel: string, content: string): void {
	const abs = path.join(dataDir, ...rel.split("/"));
	fs.mkdirSync(path.dirname(abs), { recursive: true });
	fs.writeFileSync(abs, content, "utf8");
}

function sha256Hex(content: Buffer | string): string {
	return createHash("sha256").update(content).digest("hex");
}

function writeAttachment(dataDir: string, filename: string, content: Buffer): string {
	const id = sha256Hex(content);
	const attachmentDir = path.join(dataDir, "attachments", id);
	fs.mkdirSync(attachmentDir, { recursive: true });
	fs.writeFileSync(path.join(attachmentDir, filename), content);
	fs.writeFileSync(
		path.join(dataDir, "attachments", `${id}.meta.json`),
		JSON.stringify({ id, filename, mimeType: "application/pdf", sizeBytes: content.length }),
		"utf8",
	);
	return id;
}

function createEmptySqliteProfile(dataDir: string): void {
	fs.mkdirSync(dataDir, { recursive: true });
	const db = new DatabaseSync(path.join(dataDir, "learnharness.db"));
	try {
		db.exec("CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, payload_json TEXT)");
		db.prepare("INSERT INTO chats (id, payload_json) VALUES ('chat_1', '{}')").run();
	} finally {
		db.close();
	}
}

function createPreviewFetch(captured: Array<{ files: Array<{ path: string }> }>): typeof fetch {
	const parts = new Map<number, Buffer>();
	return (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(String(input));
		const method = init?.method ?? "GET";
		if (url.pathname === "/api/auth/session") {
			return new Response(JSON.stringify({ authRequired: false, authenticated: true }), { status: 200 });
		}
		if (url.pathname === "/api/attachments") {
			attachmentUploadAttempts.push(url.pathname);
			return new Response(JSON.stringify({ error: "Pre-uploaded attachments are forbidden." }), { status: 400 });
		}
		if (url.pathname === "/api/backups/import/library") {
			if (method === "PUT") {
				const form = init?.body as FormData;
				const fileId = String(form.get("fileId"));
				const file = form.get("file") as Blob;
				parts.set(Number(fileId.slice("part_".length)), Buffer.from(await file.arrayBuffer()));
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			if (method === "DELETE") {
				parts.clear();
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
		}
		if (url.pathname === "/api/backups/import" && method === "POST") {
			const payload = JSON.parse(String(init?.body)) as {
				partCount: number;
				archiveSha256: string;
				dryRun: boolean;
				mode: string;
			};
			const archiveBytes = Buffer.concat(
				[...parts.entries()].sort((a, b) => a[0] - b[0]).map(([, bytes]) => bytes),
			);
			parts.clear();
			assert.equal(sha256Hex(archiveBytes), payload.archiveSha256);
			const entries = unpackTarGz(archiveBytes);
			captured.push({ files: entries.map((entry) => ({ path: entry.path })) });
			return new Response(JSON.stringify({ dryRun: payload.dryRun, mode: payload.mode }), { status: 200 });
		}
		return new Response("Not Found", { status: 404 });
	}) as unknown as typeof fetch;
}

const SECRET_AND_INDEX_PATHS = [
	// .env* prefix variants across allowed directories
	"prompts/.env",
	"prompts/.env.local",
	"graph/.envlocal",
	"themes/.env-bak",
	"core-plugin-data/.ENV2",
	"prompts/nested/.env.backup",
	// user-auth.json* variants
	"prompts/user-auth.json",
	"graph/user-auth.json.bak",
	"themes/user-auth.json-bak",
	"core-plugin-data/user-auth.json2",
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
	"attachments/orphan.extracted.json",
	// plugin credential files at plugin data locations (issue #30, N1)
	"core-plugin-data/demo-plugin/credentials.json",
	"core-plugin-data/demo-plugin/.credentials.json-0b5c1e8a-3f2d-4c6b-9a1e-7d4f2b8c6e10.tmp",
	"plugins/demo-plugin/data/credentials.json",
	"plugins/demo-plugin/data/.credentials.json-0b5c1e8a-3f2d-4c6b-9a1e-7d4f2b8c6e10.tmp",
];

const LEGACY_ONLY_EXCLUDED_PATHS = ["chats/c.extracted.json", "jobs/j.extracted.json"];

const INCLUDED_PATHS = [
	"settings.json",
	"prompts/keep.md",
	"graph/nodes.jsonl",
	"themes/theme.json",
	"core-plugin-data/flashcards/flashcards.json",
	// look-alikes that stay included: nested or non-credential plugin data (issue #30, N1)
	"core-plugin-data/flashcards/cache/credentials.json",
	"core-plugin-data/demo-plugin/settings.json",
];

function seedProfile(dataDir: string, storageFormat: "sqlite" | "legacy_json"): string {
	if (storageFormat === "sqlite") createEmptySqliteProfile(dataDir);
	for (const rel of [...SECRET_AND_INDEX_PATHS, ...(storageFormat === "legacy_json" ? LEGACY_ONLY_EXCLUDED_PATHS : [])]) {
		writeFile(dataDir, rel, `excluded ${rel}`);
	}
	for (const rel of INCLUDED_PATHS) {
		writeFile(dataDir, rel, `included ${rel}`);
	}
	if (storageFormat === "legacy_json") writeFile(dataDir, "chats/chat_1.json", JSON.stringify({ id: "chat_1" }));
	const attachmentContent = Buffer.from("%PDF canonical extraction cache attachment", "utf8");
	return writeAttachment(dataDir, "notes.extracted.json", attachmentContent);
}

describe("M0 audit 3.11 (Desktop): strict exclusion filters in electron/local-migrate-v2.cjs", () => {
	for (const storageFormat of ["sqlite", "legacy_json"] as const) {
		it(`excludes all secret/index/extracted variants but keeps a canonical notes.extracted.json attachment (${storageFormat})`, async () => {
			const dataDir = makeTempDir(`lh-m0-3-11-${storageFormat}-`);
			const userDataDir = makeTempDir(`lh-m0-3-11-${storageFormat}-user-`);
			const attachmentId = seedProfile(dataDir, storageFormat);

			const summary = localMigrateV2.inspectLocalDataDir(dataDir);
			assert.equal(summary.hasData, true);
			assert.equal(summary.storageFormat, storageFormat);
			assert.equal(summary.counts.attachments, 1, "only the canonical attachment is counted");

			const backupRoot = localMigrateV2.createLocalSafetyCopy(dataDir, userDataDir);
			const excluded = [
				...SECRET_AND_INDEX_PATHS,
				...(storageFormat === "legacy_json" ? LEGACY_ONLY_EXCLUDED_PATHS : []),
			];
			for (const rel of excluded) {
				assert.equal(
					fs.existsSync(path.join(backupRoot, ...rel.split("/"))),
					false,
					`${rel} must not be copied to the safety backup`,
				);
			}
			for (const rel of INCLUDED_PATHS) {
				assert.equal(
					fs.existsSync(path.join(backupRoot, ...rel.split("/"))),
					true,
					`${rel} must stay in the safety backup`,
				);
			}
			if (storageFormat === "legacy_json") {
				assert.equal(fs.existsSync(path.join(backupRoot, "chats", "chat_1.json")), true);
			}
			assert.equal(
				fs.existsSync(path.join(backupRoot, "attachments", attachmentId, "notes.extracted.json")),
				true,
				"canonical attachment named notes.extracted.json must be preserved",
			);
			assert.equal(fs.existsSync(path.join(backupRoot, "attachments", `${attachmentId}.meta.json`)), true);

			const captured: Array<{ files: Array<{ path: string }> }> = [];
			const preview = await localMigrateV2.migrateLocalDataToServer({
				dataDir,
				userDataDir,
				serverOrigin: "https://server.example.test",
				dryRun: true,
				fetchImpl: createPreviewFetch(captured),
			});
			assert.equal(preview.ok, true, preview.error);
			assert.equal(captured.length, 1);
			const payloadPaths = captured[0]!.files.map((file) => file.path);
			assert.deepEqual(attachmentUploadAttempts, [], "migration must never POST to /api/attachments");
			assert.equal(payloadPaths.at(-1), "backup-manifest.json");
			assert.equal(payloadPaths.includes("learnharness.db"), storageFormat === "sqlite");
			assert.ok(
				payloadPaths.includes(`attachments/${attachmentId}/notes.extracted.json`),
				"canonical attachment binary must be packed in the archive",
			);
			assert.ok(
				payloadPaths.includes(`attachments/${attachmentId}.meta.json`),
				"canonical attachment metadata must be packed in the archive",
			);
			for (const rel of excluded) {
				if (rel.startsWith("attachments/")) continue;
				assert.equal(payloadPaths.includes(rel), false, `${rel} must not be in the dry-run import payload`);
			}
			assert.ok(payloadPaths.includes("prompts/keep.md"), "regular metadata must stay in the payload");
			assert.equal(payloadPaths.includes("prompts/foo.extracted.json"), false);
			assert.equal(payloadPaths.includes("settings.json"), true);
		});
	}

	it("skips excluded Study Library entries cleanly without aborting inspection or mutating source catalog.json", async () => {
		const dataDir = makeTempDir("lh-m0-3-11-desktop-lib-");
		const userDataDir = makeTempDir("lh-m0-3-11-desktop-lib-ud-");
		const libFiles = path.join(dataDir, "library", "files");
		fs.mkdirSync(libFiles, { recursive: true });
		const keepBytes = Buffer.from("regular note\n", "utf8");
		const extractedBytes = Buffer.from('{"text":"legacy"}\n', "utf8");
		const indexBytes = Buffer.from("search index\n", "utf8");
		fs.writeFileSync(path.join(libFiles, "chapter1.txt"), keepBytes);
		fs.writeFileSync(path.join(libFiles, "notes.extracted.json"), extractedBytes);
		fs.writeFileSync(path.join(libFiles, "search-index.db.txt"), indexBytes);
		const now = "2026-04-01T00:00:00.000Z";
		const catalogRaw = JSON.stringify(
			{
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
						sha256: "a".repeat(64),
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
						sha256: "b".repeat(64),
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
						sha256: "c".repeat(64),
						createdAt: now,
						updatedAt: now,
					},
				],
			},
			null,
			"\t",
		);
		const catalogPath = path.join(dataDir, "library", "catalog.json");
		fs.writeFileSync(catalogPath, catalogRaw, "utf8");

		const inspected = localMigrateV2.inspectLocalDataDir(dataDir);
		assert.equal(inspected.hasData, true);
		assert.equal(fs.readFileSync(catalogPath, "utf8"), catalogRaw, "inspection must not mutate source catalog.json");

		const backupRoot = localMigrateV2.createLocalSafetyCopy(dataDir, userDataDir);
		assert.equal(fs.existsSync(path.join(backupRoot, "library", "files", "chapter1.txt")), true);
		assert.equal(fs.existsSync(path.join(backupRoot, "library", "files", "notes.extracted.json")), false);
		assert.equal(fs.existsSync(path.join(backupRoot, "library", "files", "search-index.db.txt")), false);
		const copiedCatalog = JSON.parse(fs.readFileSync(path.join(backupRoot, "library", "catalog.json"), "utf8"));
		assert.deepEqual(
			copiedCatalog.entries.map((e: { id: string }) => e.id),
			["lib_f_keep12345678"],
		);
	});
});
