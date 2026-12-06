import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

// Isolate LH_DATA_DIR BEFORE dynamic config/store imports so real profiles are never touched.
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-t6-graph-chat-"));
process.env.LH_DATA_DIR = path.join(ROOT, "boot");

const { createBackupSnapshotV2Async, restoreFromArchiveSourceV2Async } = await import(
	"../src/server/backups-v2.ts"
);
const { exportProfile, importProfile } = await import("../src/server/migration.ts");
const { closeAllAppDbs, getAppDb } = await import("../src/store/sqlite/db.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");

const CREATED_DIRS: string[] = [ROOT];
const bootstrappedDirs = new Set<string>();

function ensureProfileBootstrapped(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) result.lease.release();
	bootstrappedDirs.add(dir);
}

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of CREATED_DIRS.reverse()) {
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			/* best-effort cleanup */
		}
	}
});

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(ROOT, prefix));
	CREATED_DIRS.push(dir);
	return dir;
}

function writeJson(filePath: string, value: unknown): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, `${JSON.stringify(value, null, "\t")}\n`, "utf8");
}

function readJson(filePath: string): unknown {
	return JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
}

function readBytes(filePath: string): string {
	return fs.readFileSync(filePath, "utf8");
}

interface GraphProfile {
	sources: Record<string, unknown>;
	organization: unknown;
	positions: unknown;
}

function writeGraphProfile(dataDir: string, profile: GraphProfile): void {
	writeJson(path.join(dataDir, "graph", "sources.json"), profile.sources);
	writeJson(path.join(dataDir, "graph", "source-organization.json"), profile.organization);
	writeJson(path.join(dataDir, "graph", "positions.json"), profile.positions);
}

function graphFiles(dataDir: string): string[] {
	return [
		path.join(dataDir, "graph", "sources.json"),
		path.join(dataDir, "graph", "source-organization.json"),
		path.join(dataDir, "graph", "positions.json"),
	];
}

function graphSnapshot(dataDir: string): Record<string, string> {
	return Object.fromEntries(graphFiles(dataDir).map((file) => [path.basename(file), readBytes(file)]));
}

async function snapshotProfile(incomingDir: string): Promise<string> {
	const snap = await createBackupSnapshotV2Async({ dataDir: incomingDir, reason: "manual", includeLibrary: false });
	return path.join(incomingDir, ".backups", `${snap.id}.tar.gz`);
}

const TARGET_IMPORTED = "2026-03-01T00:00:00.000Z";
const OLD_IMPORTED = "2026-01-01T00:00:00.000Z";
const INCOMING_IMPORTED = "2026-02-01T00:00:00.000Z";
const POSITIONS_UPDATED_AT = "2026-04-01T00:00:00.000Z";

function extraction(startedAt: string, model: string, status: string) {
	return { startedAt, finishedAt: startedAt, status, model };
}

describe("T6 — V2 graph merge matches the legacy importer", () => {
	it("recovers corrupt target sources like the legacy importer while preview leaves the target unchanged", async () => {
		const root = makeTempDir("corrupt-sources-");
		const incomingDir = path.join(root, "incoming");
		const targetLegacy = path.join(root, "legacy");
		const targetV2 = path.join(root, "v2");
		const bundleDir = path.join(root, "bundle");
		const sources = { src_new: { id: "src_new", filePath: "/notes/new.md", importedAt: INCOMING_IMPORTED } };
		writeJson(path.join(incomingDir, "graph", "sources.json"), sources);
		for (const target of [targetLegacy, targetV2]) {
			fs.mkdirSync(path.join(target, "graph"), { recursive: true });
			fs.writeFileSync(path.join(target, "graph", "sources.json"), "{broken-json");
		}
		exportProfile({ sourceDir: incomingDir, bundleDir });
		importProfile({ bundleDir, targetDir: targetLegacy, dryRun: false });
		assert.deepEqual(readJson(path.join(targetLegacy, "graph", "sources.json")), sources);
		const archivePath = await snapshotProfile(incomingDir);
		const sourcePath = path.join(targetV2, "graph", "sources.json");
		await restoreFromArchiveSourceV2Async({ source: archivePath, targetDir: targetV2, mode: "merge", dryRun: true, safetyReason: "pre-restore" });
		assert.equal(readBytes(sourcePath), "{broken-json");
		for (const round of [1, 2]) {
			await restoreFromArchiveSourceV2Async({ source: archivePath, targetDir: targetV2, mode: "merge", dryRun: false, safetyReason: "pre-restore" });
			assert.deepEqual(readJson(sourcePath), sources, `merge ${round} must match legacy recovery`);
		}
	});

	it("merges sources, extraction history, source organization and positions like importProfile()", async () => {
		const root = makeTempDir("graph-");
		const targetDir = path.join(root, "target");
		const incomingDir = path.join(root, "incoming");
		const targetLegacy = path.join(root, "target-legacy");
		const targetV2 = path.join(root, "target-v2");
		const bundleDir = path.join(root, "bundle");

		const targetProfile: GraphProfile = {
			sources: {
				src_shared: {
					id: "src_shared",
					filePath: "/notes/shared.md",
					importedAt: TARGET_IMPORTED,
					extractions: [extraction("2026-02-01T00:00:00.000Z", "target-model", "failed")],
				},
				src_updated: {
					id: "src_updated",
					filePath: "/notes/updated.md",
					importedAt: OLD_IMPORTED,
					extractions: [extraction("2026-01-02T00:00:00.000Z", "target-old-model", "failed")],
				},
				src_target_only: {
					id: "src_target_only",
					filePath: "/notes/target-only.md",
					importedAt: TARGET_IMPORTED,
				},
			},
			organization: {
				version: 1,
				folders: [{ id: "fold_target", name: "Target", parentId: null, createdAt: TARGET_IMPORTED }],
				placements: { src_shared: { folderId: "fold_target" } },
			},
			positions: {
				positions: {
					n_shared: { x: 1, y: 1 },
					n_target_only: { x: 2, y: 2 },
				},
				updatedAt: POSITIONS_UPDATED_AT,
			},
		};
		writeGraphProfile(targetDir, targetProfile);

		const incomingSources = {
			src_shared: {
				id: "src_shared",
				filePath: "/notes/shared-older.md",
				importedAt: INCOMING_IMPORTED,
				extractions: [
					extraction("2026-02-01T00:00:00.000Z", "incoming-should-not-replace", "done"),
					extraction("2026-02-15T00:00:00.000Z", "incoming-new", "done"),
				],
			},
			src_updated: {
				id: "src_updated",
				filePath: "/notes/updated-new.md",
				importedAt: INCOMING_IMPORTED,
				extractions: [extraction("2026-01-20T00:00:00.000Z", "incoming-newer-head", "done")],
			},
			src_incoming_only: {
				id: "src_incoming_only",
				filePath: "/notes/incoming-only.md",
				importedAt: INCOMING_IMPORTED,
			},
		};
		Object.defineProperty(incomingSources, "__proto__", {
			value: { id: "__proto__", filePath: "/notes/proto.md", importedAt: INCOMING_IMPORTED },
			enumerable: true,
			writable: true,
			configurable: true,
		});
		Object.defineProperty(incomingSources, "constructor", {
			value: { id: "constructor", filePath: "/notes/constructor.md", importedAt: INCOMING_IMPORTED },
			enumerable: true,
			writable: true,
			configurable: true,
		});

		const incomingPlacements = {
			src_shared: { folderId: "fold_new" },
			src_incoming_only: { folderId: "fold_new" },
		};
		Object.defineProperty(incomingPlacements, "__proto__", {
			value: { folderId: "fold_new" },
			enumerable: true,
			writable: true,
			configurable: true,
		});

		const incomingPositions = {
			n_shared: { x: 9, y: 9 },
			n_incoming_only: { x: 3, y: 3 },
		};
		Object.defineProperty(incomingPositions, "__proto__", {
			value: { x: 7, y: 7 },
			enumerable: true,
			writable: true,
			configurable: true,
		});

		const incomingProfile: GraphProfile = {
			sources: incomingSources,
			organization: {
				version: 1,
				folders: [
					{ id: "fold_target", name: "Incoming Rename", parentId: null, createdAt: INCOMING_IMPORTED },
					{ id: "fold_new", name: "New Folder", parentId: null, createdAt: INCOMING_IMPORTED },
				],
				placements: incomingPlacements,
			},
			positions: { positions: incomingPositions, updatedAt: POSITIONS_UPDATED_AT },
		};
		writeGraphProfile(incomingDir, incomingProfile);

		// Direct legacy importer on an untouched copy of the same target.
		fs.cpSync(targetDir, targetLegacy, { recursive: true });
		exportProfile({ sourceDir: incomingDir, bundleDir });
		importProfile({ bundleDir, targetDir: targetLegacy, dryRun: false });

		// V2 merge on an untouched copy of the same target.
		fs.cpSync(targetDir, targetV2, { recursive: true });
		const archivePath = await snapshotProfile(incomingDir);

		const beforeDryRun = graphSnapshot(targetV2);
		await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir: targetV2,
			mode: "merge",
			dryRun: true,
			safetyReason: "pre-restore",
		});
		assert.deepEqual(graphSnapshot(targetV2), beforeDryRun, "dry-run must not change the live graph files");

		await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir: targetV2,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});

		const legacy = {
			sources: readJson(path.join(targetLegacy, "graph", "sources.json")),
			organization: readJson(path.join(targetLegacy, "graph", "source-organization.json")),
			positions: readJson(path.join(targetLegacy, "graph", "positions.json")),
		};
		const merged = {
			sources: readJson(path.join(targetV2, "graph", "sources.json")),
			organization: readJson(path.join(targetV2, "graph", "source-organization.json")),
			positions: readJson(path.join(targetV2, "graph", "positions.json")),
		};
		assert.deepEqual(merged, legacy, "V2 graph merge must match importProfile() exactly");

		const sources = merged.sources as Record<string, {
			filePath: string;
			extractions?: Array<{ startedAt: string; status: string }>;
		}>;
		assert.equal(sources.src_shared!.filePath, "/notes/shared.md", "older incoming head must not replace target head");
		assert.deepEqual(
			sources.src_shared!.extractions?.map((e) => e.startedAt),
			["2026-02-01T00:00:00.000Z", "2026-02-15T00:00:00.000Z"],
		);
		assert.equal(sources.src_shared!.extractions?.[0]!.status, "failed", "equal startedAt keeps target extraction");
		assert.equal(sources.src_updated!.filePath, "/notes/updated-new.md", "strictly newer incoming head wins");
		assert.deepEqual(
			sources.src_updated!.extractions?.map((e) => e.startedAt),
			["2026-01-02T00:00:00.000Z", "2026-01-20T00:00:00.000Z"],
			"target extraction order survives a newer incoming head",
		);
		assert.ok(Object.hasOwn(sources, "__proto__"));
		assert.ok(Object.hasOwn(sources, "constructor"));
		assert.equal(({} as Record<string, unknown>).polluted, undefined, "no prototype pollution");

		const organization = merged.organization as {
			folders: Array<{ id: string; name: string }>;
			placements: Record<string, { folderId: string | null }>;
		};
		assert.deepEqual(organization.folders.map((f) => f.id), ["fold_target", "fold_new"]);
		assert.equal(organization.folders[0]!.name, "Target", "target folder metadata stays authoritative");
		assert.equal(organization.placements.src_shared!.folderId, "fold_target", "target placement wins");
		assert.equal(organization.placements.src_incoming_only!.folderId, "fold_new", "missing placement is added");
		assert.ok(Object.hasOwn(organization.placements, "__proto__"));

		const positions = merged.positions as {
			positions: Record<string, { x: number; y: number }>;
			updatedAt: string;
		};
		assert.deepEqual(positions.positions.n_shared, { x: 1, y: 1 }, "equal updatedAt prefers target position");
		assert.deepEqual(positions.positions.n_incoming_only, { x: 3, y: 3 });
		assert.deepEqual(positions.positions.n_target_only, { x: 2, y: 2 });
		assert.ok(Object.hasOwn(positions.positions, "__proto__"));
		assert.equal(positions.updatedAt, POSITIONS_UPDATED_AT);

		const afterFirst = graphSnapshot(targetV2);
		await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir: targetV2,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		assert.deepEqual(graphSnapshot(targetV2), afterFirst, "repeating the same merge must be idempotent");
	});
});

interface RawChatSeed {
	id: string;
	title: string;
	modifiedAt: string;
	updatedAt: string;
	sideChats?: unknown[];
}

function insertChat(dataDir: string, seed: RawChatSeed): void {
	ensureProfileBootstrapped(dataDir);
	const db = getAppDb(dataDir);
	db.prepare(
		`INSERT OR REPLACE INTO chats (
			id, version, title, kind, auto_title_pending,
			created_at, updated_at, modified_at,
			message_count, phase, pending_question, pending_problem,
			turns_json, extractions_json, side_chats_json
		) VALUES (?, 2, ?, 'teach', 0, '2026-01-01T00:00:00.000Z', ?, ?, 0, 'probe', 0, 0, '[]', '[]', ?)`,
	).run(seed.id, seed.title, seed.updatedAt, seed.modifiedAt, JSON.stringify(seed.sideChats ?? []));
	db.prepare("INSERT OR REPLACE INTO chat_messages (chat_id, messages_json) VALUES (?, '[]')").run(seed.id);
}

function readChat(dataDir: string, id: string): {
	title: string;
	updated_at: string;
	modified_at: string;
	side_chats_json: string;
} {
	const row = getAppDb(dataDir)
		.prepare("SELECT title, updated_at, modified_at, side_chats_json FROM chats WHERE id = ?")
		.get(id) as { title: string; updated_at: string; modified_at: string; side_chats_json: string } | undefined;
	assert.ok(row, `chat ${id} must exist`);
	return row;
}

describe("T6 — V2 chat conflicts use nested activity timestamps", () => {
	it("keeps a legacy chat whose newer side-chat message sits behind an older head timestamp", async () => {
		const root = makeTempDir("chat-");
		const targetDir = path.join(root, "target");
		const incomingDir = path.join(root, "incoming");

		insertChat(targetDir, {
			id: "chat_shared",
			title: "TARGET HEAD",
			modifiedAt: "2026-05-10T00:00:00.000Z",
			updatedAt: "2026-05-10T00:00:00.000Z",
			sideChats: [],
		});
		insertChat(incomingDir, {
			id: "chat_shared",
			title: "INCOMING SIDE CHAT NEWER",
			modifiedAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-01T00:00:00.000Z",
			sideChats: [
				{
					id: "sc_1",
					createdAt: "2026-05-02T00:00:00.000Z",
					messages: [
						{ id: "scm_1", role: "user", at: "2026-06-01T00:00:00.000Z", content: "new side chat message" },
					],
				},
			],
		});

		const archivePath = await snapshotProfile(incomingDir);
		const beforeDryRun = readChat(targetDir, "chat_shared");
		await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir,
			mode: "merge",
			dryRun: true,
			safetyReason: "pre-restore",
		});
		assert.deepEqual(readChat(targetDir, "chat_shared"), beforeDryRun, "dry-run must not change the live chat");

		await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});

		const merged = readChat(targetDir, "chat_shared");
		assert.equal(merged.title, "INCOMING SIDE CHAT NEWER");
		assert.match(merged.side_chats_json, /new side chat message/);

		const second = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		assert.equal(second.chatsUpdated, 0);
		assert.equal(second.chatsSkipped, 1);
		assert.deepEqual(readChat(targetDir, "chat_shared"), merged, "repeating the same merge must be idempotent");
	});
});
