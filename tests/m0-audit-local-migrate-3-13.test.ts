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
	}) => Promise<{
		ok: boolean;
		dryRun?: boolean;
		error?: string;
		preview?: Record<string, unknown>;
	}>;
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

function sha256Hex(bytes: Buffer | string): string {
	return createHash("sha256").update(bytes).digest("hex");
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
			createdAt: "2026-05-01T10:00:00.000Z",
		}),
		"utf8",
	);
	return id;
}

function createSqliteProfile(dataDir: string): DatabaseSync {
	fs.mkdirSync(dataDir, { recursive: true });
	return new DatabaseSync(path.join(dataDir, "learnharness.db"));
}

function createEmptySqliteProfile(dataDir: string): void {
	const db = createSqliteProfile(dataDir);
	try {
		db.exec("CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, payload_json TEXT)");
	} finally {
		db.close();
	}
}

function insertSqliteJob(dataDir: string, id: string): void {
	const db = createSqliteProfile(dataDir);
	try {
		db.exec(`CREATE TABLE IF NOT EXISTS jobs (
			id TEXT PRIMARY KEY,
			chat_id TEXT NOT NULL,
			tool_call_id TEXT,
			kind TEXT NOT NULL,
			status TEXT NOT NULL,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			payload_json TEXT NOT NULL
		)`);
		db.prepare(
			`INSERT INTO jobs (id, chat_id, tool_call_id, kind, status, created_at, updated_at, payload_json)
			VALUES (?, 'chat_1', 'tc_1', 'research', 'done', ?, ?, ?)`,
		).run(
			id,
			"2026-05-01T00:00:00.000Z",
			"2026-05-01T00:00:00.000Z",
			JSON.stringify({ id, kind: "research", status: "done" }),
		);
	} finally {
		db.close();
	}
}

function insertSqliteWatchpoints(dataDir: string, ids: string[]): void {
	const db = createSqliteProfile(dataDir);
	try {
		db.exec(`CREATE TABLE IF NOT EXISTS watchpoints (
			id TEXT PRIMARY KEY,
			subject TEXT NOT NULL,
			status TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			payload_json TEXT NOT NULL
		)`);
		const insert = db.prepare(
			"INSERT INTO watchpoints (id, subject, status, updated_at, payload_json) VALUES (?, 'Math', 'active', ?, ?)",
		);
		for (const id of ids) {
			insert.run(id, "2026-05-01T00:00:00.000Z", JSON.stringify({ id, subject: "Math", status: "active" }));
		}
	} finally {
		db.close();
	}
}

function insertSqliteChat(dataDir: string, id: string): void {
	const db = createSqliteProfile(dataDir);
	try {
		db.exec("CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, payload_json TEXT)");
		db.prepare("INSERT INTO chats (id, payload_json) VALUES (?, ?)").run(id, JSON.stringify({ id }));
	} finally {
		db.close();
	}
}

function writeGraphChains(dataDir: string, chainIds: string[]): void {
	const graphDir = path.join(dataDir, "graph");
	fs.mkdirSync(graphDir, { recursive: true });
	fs.writeFileSync(
		path.join(graphDir, "chains.jsonl"),
		`${chainIds.map((id) => JSON.stringify({ id, premises: [], conclusion: id })).join("\n")}\n`,
		"utf8",
	);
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

function findAttachmentId(dataDir: string): string {
	const root = path.join(dataDir, "attachments");
	const metaName = fs.readdirSync(root).find((name) => name.endsWith(".meta.json"));
	assert.ok(metaName, "expected an attachment metadata file");
	return metaName!.slice(0, -".meta.json".length);
}

interface SmallProfileCase {
	name: string;
	storageFormat: "sqlite" | "legacy_json";
	expectedCounts: Record<string, number>;
	expectedPreviewPath?: string;
	expectedCopyRel: string;
	seed: (dataDir: string) => void;
}

function makeSmallProfileCases(): SmallProfileCase[] {
	return [
		{
			name: "jobs",
			storageFormat: "legacy_json",
			expectedCounts: { jobs: 1 },
			expectedPreviewPath: "jobs/job_legacy.json",
			expectedCopyRel: "jobs/job_legacy.json",
			seed: (dataDir) => {
				fs.mkdirSync(path.join(dataDir, "jobs"), { recursive: true });
				fs.writeFileSync(
					path.join(dataDir, "jobs", "job_legacy.json"),
					JSON.stringify({ id: "job_legacy", kind: "research", status: "done" }),
					"utf8",
				);
			},
		},
		{
			name: "jobs",
			storageFormat: "sqlite",
			expectedCounts: { jobs: 1 },
			expectedPreviewPath: "learnharness.db",
			expectedCopyRel: "learnharness.db",
			seed: (dataDir) => insertSqliteJob(dataDir, "job_sqlite"),
		},
		{
			name: "attachments",
			storageFormat: "legacy_json",
			expectedCounts: { attachments: 1 },
			expectedCopyRel: "attachments",
			seed: (dataDir) => {
				writeAttachment(dataDir, "legacy.pdf", Buffer.from("%PDF legacy attachment", "utf8"));
			},
		},
		{
			name: "attachments",
			storageFormat: "sqlite",
			expectedCounts: { attachments: 1 },
			expectedCopyRel: "attachments",
			seed: (dataDir) => {
				createEmptySqliteProfile(dataDir);
				writeAttachment(dataDir, "sqlite.pdf", Buffer.from("%PDF sqlite attachment", "utf8"));
			},
		},
		{
			name: "watchpoints",
			storageFormat: "legacy_json",
			expectedCounts: { watchpoints: 2 },
			expectedPreviewPath: "learner/watchpoints.json",
			expectedCopyRel: "learner/watchpoints.json",
			seed: (dataDir) => {
				fs.mkdirSync(path.join(dataDir, "learner"), { recursive: true });
				fs.writeFileSync(
					path.join(dataDir, "learner", "watchpoints.json"),
					JSON.stringify([
						{ id: "wp_legacy_1", subject: "Math", status: "active" },
						{ id: "wp_legacy_2", subject: "Math", status: "resolved" },
					]),
					"utf8",
				);
			},
		},
		{
			name: "watchpoints",
			storageFormat: "sqlite",
			expectedCounts: { watchpoints: 2 },
			expectedPreviewPath: "learnharness.db",
			expectedCopyRel: "learnharness.db",
			seed: (dataDir) => insertSqliteWatchpoints(dataDir, ["wp_sqlite_1", "wp_sqlite_2"]),
		},
		{
			name: "settings/plugins-state",
			storageFormat: "legacy_json",
			expectedCounts: {},
			expectedPreviewPath: "settings.json",
			expectedCopyRel: "settings.json",
			seed: (dataDir) => {
				fs.writeFileSync(
					path.join(dataDir, "settings.json"),
					JSON.stringify({ version: 1, general: { startPage: "dashboard" } }),
					"utf8",
				);
			},
		},
		{
			name: "settings/plugins-state",
			storageFormat: "sqlite",
			expectedCounts: {},
			expectedPreviewPath: "plugins-state.json",
			expectedCopyRel: "plugins-state.json",
			seed: (dataDir) => {
				createEmptySqliteProfile(dataDir);
				fs.writeFileSync(path.join(dataDir, "plugins-state.json"), JSON.stringify({ version: 1, enabled: [] }), "utf8");
			},
		},
		{
			name: "graphChains",
			storageFormat: "legacy_json",
			expectedCounts: { graphChains: 2 },
			expectedPreviewPath: "graph/chains.jsonl",
			expectedCopyRel: "graph/chains.jsonl",
			seed: (dataDir) => writeGraphChains(dataDir, ["chain_legacy_1", "chain_legacy_2"]),
		},
		{
			name: "graphChains",
			storageFormat: "sqlite",
			expectedCounts: { graphChains: 2 },
			expectedPreviewPath: "graph/chains.jsonl",
			expectedCopyRel: "graph/chains.jsonl",
			seed: (dataDir) => {
				createEmptySqliteProfile(dataDir);
				writeGraphChains(dataDir, ["chain_sqlite_1", "chain_sqlite_2"]);
			},
		},
	];
}

describe("M0 audit 3.13: small-profile detection and legacy activity-index preservation", () => {
	for (const profile of makeSmallProfileCases()) {
		it(`detects a ${profile.storageFormat} profile containing only ${profile.name}`, async () => {
			const dataDir = makeTempDir(`lh-m0-3-13-${profile.storageFormat}-`);
			const userDataDir = makeTempDir("lh-m0-3-13-user-");
			profile.seed(dataDir);

			const summary = localMigrateV2.inspectLocalDataDir(dataDir);
			assert.equal(summary.hasData, true);
			assert.equal(summary.storageFormat, profile.storageFormat);
			for (const [key, value] of Object.entries(profile.expectedCounts)) {
				assert.equal(summary.counts[key], value, `counts.${key}`);
			}

			const captured: Array<{ files: Array<{ path: string }> }> = [];
			const preview = await localMigrateV2.migrateLocalDataToServer({
				dataDir,
				userDataDir,
				serverOrigin: "https://server.example.test",
				dryRun: true,
				fetchImpl: createPreviewFetch(captured),
			});
			assert.equal(preview.ok, true, preview.error);
			assert.equal(preview.dryRun, true);
			assert.equal(captured.length, 1);
			assert.deepEqual(attachmentUploadAttempts, [], "migration must never POST to /api/attachments");
			const payloadPaths = captured[0]!.files.map((file) => file.path);
			assert.equal(payloadPaths.at(-1), "backup-manifest.json");
			assert.equal(payloadPaths.includes("learnharness.db"), profile.storageFormat === "sqlite");
			if (profile.expectedPreviewPath) {
				assert.ok(
					payloadPaths.includes(profile.expectedPreviewPath),
					`preview payload should include ${profile.expectedPreviewPath}`,
				);
			}
			if (profile.name === "attachments") {
				const attachmentId = findAttachmentId(dataDir);
				const attachmentMeta = JSON.parse(
					fs.readFileSync(path.join(dataDir, "attachments", `${attachmentId}.meta.json`), "utf8"),
				) as { filename: string };
				assert.ok(payloadPaths.includes(`attachments/${attachmentId}/${attachmentMeta.filename}`));
				assert.ok(payloadPaths.includes(`attachments/${attachmentId}.meta.json`));
			}

			const backupRoot = localMigrateV2.createLocalSafetyCopy(dataDir, userDataDir);
			if (profile.expectedCopyRel === "attachments") {
				assert.equal(
					fs.readdirSync(path.join(backupRoot, "attachments")).filter((name) => !name.endsWith(".meta.json")).length,
					1,
				);
			} else {
				assert.equal(fs.existsSync(path.join(backupRoot, ...profile.expectedCopyRel.split("/"))), true);
			}
		});
	}

	it("preserves a v0.8 activity-index.json byte-for-byte in createLocalSafetyCopy and the dry-run plan", async () => {
		const dataDir = makeTempDir("lh-m0-3-13-activity-v08-");
		const userDataDir = makeTempDir("lh-m0-3-13-activity-v08-user-");
		const original = Buffer.from(
			`{"version":1,"rebuiltAt":"2026-05-01T10:00:00.000Z","days":{"2026-05-01":{"minutes":42}},"sessionWatermarks":{}}\n`,
			"utf8",
		);
		fs.writeFileSync(path.join(dataDir, "activity-index.json"), original);

		const summary = localMigrateV2.inspectLocalDataDir(dataDir);
		assert.equal(summary.hasData, true);
		assert.equal(summary.storageFormat, "legacy_json");

		const captured: Array<{ files: Array<{ path: string }> }> = [];
		const preview = await localMigrateV2.migrateLocalDataToServer({
			dataDir,
			userDataDir,
			serverOrigin: "https://server.example.test",
			dryRun: true,
			fetchImpl: createPreviewFetch(captured),
		});
		assert.equal(preview.ok, true, preview.error);
		assert.ok(captured[0]!.files.some((file) => file.path === "activity-index.json"));
		assert.equal(captured[0]!.files.at(-1)?.path, "backup-manifest.json");
		assert.equal(captured[0]!.files.some((file) => file.path === "learnharness.db"), false);
		assert.deepEqual(attachmentUploadAttempts, [], "migration must never POST to /api/attachments");

		const backupRoot = localMigrateV2.createLocalSafetyCopy(dataDir, userDataDir);
		assert.deepEqual(fs.readFileSync(path.join(backupRoot, "activity-index.json")), original);
	});

	it("does not copy or plan activity-index.json for a v0.9 SQLite profile", async () => {
		const dataDir = makeTempDir("lh-m0-3-13-activity-v09-");
		const userDataDir = makeTempDir("lh-m0-3-13-activity-v09-user-");
		insertSqliteChat(dataDir, "chat_v09");
		fs.writeFileSync(
			path.join(dataDir, "activity-index.json"),
			JSON.stringify({ version: 1, days: {}, sessionWatermarks: {} }),
			"utf8",
		);

		const summary = localMigrateV2.inspectLocalDataDir(dataDir);
		assert.equal(summary.hasData, true);
		assert.equal(summary.storageFormat, "sqlite");
		assert.equal(summary.counts.chats, 1);

		const captured: Array<{ files: Array<{ path: string }> }> = [];
		const preview = await localMigrateV2.migrateLocalDataToServer({
			dataDir,
			userDataDir,
			serverOrigin: "https://server.example.test",
			dryRun: true,
			fetchImpl: createPreviewFetch(captured),
		});
		assert.equal(preview.ok, true, preview.error);
		assert.equal(captured[0]!.files.some((file) => file.path === "activity-index.json"), false);
		assert.equal(captured[0]!.files.some((file) => file.path === "learnharness.db"), true);
		assert.equal(captured[0]!.files.at(-1)?.path, "backup-manifest.json");

		const backupRoot = localMigrateV2.createLocalSafetyCopy(dataDir, userDataDir);
		assert.equal(fs.existsSync(path.join(backupRoot, "activity-index.json")), false);
		assert.equal(fs.existsSync(path.join(backupRoot, "learnharness.db")), true);
	});

	for (const storageFormat of ["legacy_json", "sqlite"] as const) {
		for (const filename of ["notes.extracted.json", "meta.json"]) {
			it(`treats ${filename} as a regular attachment in a ${storageFormat} profile`, async () => {
				const dataDir = makeTempDir(`lh-m0-3-13-special-att-${storageFormat}-`);
				const userDataDir = makeTempDir("lh-m0-3-13-special-att-user-");
				if (storageFormat === "sqlite") createEmptySqliteProfile(dataDir);
				const content = Buffer.from(`%PDF regular ${storageFormat} ${filename}`, "utf8");
				const id = writeAttachment(dataDir, filename, content);
				const canonicalMetaPath = path.join(dataDir, "attachments", `${id}.meta.json`);
				const canonicalMeta = fs.readFileSync(canonicalMetaPath);

				const summary = localMigrateV2.inspectLocalDataDir(dataDir);
				assert.equal(summary.hasData, true);
				assert.equal(summary.storageFormat, storageFormat);
				assert.equal(summary.counts.attachments, 1);

				const captured: Array<{ files: Array<{ path: string }> }> = [];
				const preview = await localMigrateV2.migrateLocalDataToServer({
					dataDir,
					userDataDir,
					serverOrigin: "https://server.example.test",
					dryRun: true,
					fetchImpl: createPreviewFetch(captured),
				});
				assert.equal(preview.ok, true, preview.error);
				assert.equal(preview.dryRun, true);
				assert.equal(captured.length, 1);
				const payloadPaths = captured[0]!.files.map((file) => file.path);
				assert.deepEqual(attachmentUploadAttempts, [], "migration must never POST to /api/attachments");
				assert.equal(payloadPaths.at(-1), "backup-manifest.json");
				assert.ok(payloadPaths.includes(`attachments/${id}/${filename}`));
				assert.ok(payloadPaths.includes(`attachments/${id}.meta.json`));

				const backupRoot = localMigrateV2.createLocalSafetyCopy(dataDir, userDataDir);
				assert.deepEqual(
					fs.readFileSync(path.join(backupRoot, "attachments", `${id}.meta.json`)),
					canonicalMeta,
				);
				assert.deepEqual(
					fs.readFileSync(path.join(backupRoot, "attachments", id, filename)),
					content,
				);
			});
		}

		it(`keeps a real PDF extraction cache excluded for a ${storageFormat} profile`, async () => {
			const dataDir = makeTempDir(`lh-m0-3-13-cache-${storageFormat}-`);
			const userDataDir = makeTempDir("lh-m0-3-13-cache-user-");
			if (storageFormat === "sqlite") createEmptySqliteProfile(dataDir);
			const content = Buffer.from(`%PDF cached ${storageFormat}`, "utf8");
			const id = writeAttachment(dataDir, "source.pdf", content);
			const cachePath = path.join(dataDir, "attachments", id, `${id}.extracted.json`);
			fs.writeFileSync(cachePath, JSON.stringify({ version: 1, id, kind: "text", pageCount: 1 }), "utf8");

			const summary = localMigrateV2.inspectLocalDataDir(dataDir);
			assert.equal(summary.hasData, true);
			assert.equal(summary.storageFormat, storageFormat);
			assert.equal(summary.counts.attachments, 1);

			const backupRoot = localMigrateV2.createLocalSafetyCopy(dataDir, userDataDir);
			assert.equal(fs.existsSync(path.join(backupRoot, "attachments", id, `${id}.extracted.json`)), false);
			assert.deepEqual(fs.readFileSync(path.join(backupRoot, "attachments", id, "source.pdf")), content);
			assert.equal(fs.existsSync(path.join(backupRoot, "attachments", `${id}.meta.json`)), true);
		});
	}
});
