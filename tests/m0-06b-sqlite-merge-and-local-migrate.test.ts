import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { CURRENT_CHAT_VERSION } from "../src/core/contracts.ts";
import type { MockExamSimulation } from "../src/core/contracts/exam-sim.ts";
import type { LearningGoal } from "../src/core/contracts/goals.ts";
import type { CompetencyRecord, EvidenceEntry, LearnerObservation, Watchpoint } from "../src/core/contracts/learner.ts";
import { unpackTarGz } from "../src/server/backup-archive.ts";
import { createBackupSnapshot as createLegacyV1BackupSnapshot } from "../src/server/backups.ts";
import {
	clearLibraryTransfer,
	reconcileLibraryCatalog,
	stageLibraryTransferFile,
} from "../src/server/library.ts";

// Isolate LH_DATA_DIR BEFORE dynamic store imports so real profiles are never touched.
const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-06b-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;

const { closeAllAppDbs, closeAppDb, getAppDb, resolveAppDbPath, verifyDbIntegrity } = await import(
	"../src/store/sqlite/db.ts"
);
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { createSqliteJobStore } = await import("../src/store/sqlite/jobs.ts");
const { createSqliteLearnerStore } = await import("../src/store/sqlite/learner.ts");
const { createSqliteActivityIndexStore } = await import("../src/store/sqlite/activity-index.ts");
const { createSqliteGoalsStore } = await import("../src/store/sqlite/goals.ts");
const { createSqliteExamSimStore } = await import("../src/store/sqlite/exam-sim.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");

const {
	createBackupSnapshotV2Async,
	importArchiveTransferV2Async,
	recoverInterruptedBackupRestoreV2,
	restoreFromArchiveSourceV2Async,
} = await import("../src/server/backups-v2.ts");

const require = createRequire(import.meta.url);
const localMigrateV2 = require("../electron/local-migrate-v2.cjs") as {
	inspectLocalDataDir: (dataDir: string) => {
		hasData: boolean;
		storageFormat: "sqlite" | "legacy_json" | "empty";
		counts: {
			chats: number;
			jobs: number;
			attachments: number;
			flashcards: number;
			graphNodes: number;
			graphChains: number;
			competencies?: number;
			evidenceEntries?: number;
			goals?: number;
			examSims?: number;
			libraryFiles?: number;
			libraryFolders?: number;
			libraryBytes?: number;
		};
	};
	createLocalSafetyCopy: (dataDir: string, userDataDir: string) => string;
	confirmLocalMigrationWithDialog: (opts: {
		dialog: { showMessageBox: (win: unknown, options: Record<string, unknown>) => Promise<{ response: number }> };
		win?: unknown;
		serverOrigin: string;
		preview: { counts?: Record<string, number> };
	}) => Promise<{ confirmed: boolean; response: number }>;
	migrateLocalDataToServer: (opts: {
		dataDir: string;
		userDataDir: string;
		serverOrigin: string;
		dryRun?: boolean;
		partSizeBytes?: number;
		fetchImpl: typeof fetch;
		dialog?: { showMessageBox: (win: unknown, options: Record<string, unknown>) => Promise<{ response: number }> };
		win?: unknown;
	}) => Promise<{
		ok: boolean;
		cancelled?: boolean;
		dryRun?: boolean;
		storageFormat?: string;
		localBackupPath?: string;
		uploadedAttachments?: number;
		skippedAttachments?: number;
		preview?: {
			dryRun: boolean;
			mode: string;
			chatsCreated: number;
			chatsUpdated: number;
			chatsSkipped: number;
			flashcardsRestored: number;
			graphNodesAdded: number;
		};
		error?: string;
	}>;
};

const createdDirs: string[] = [BOOT_DATA_DIR];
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

function sha256Hex(bytes: Buffer | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function writeCanonicalAttachment(dataDir: string, filename: string, content: Buffer, mimeType = "application/pdf"): string {
	const id = sha256Hex(content);
	const attRoot = path.join(dataDir, "attachments");
	const attDir = path.join(attRoot, id);
	fs.mkdirSync(attDir, { recursive: true });
	fs.writeFileSync(path.join(attDir, filename), content);
	fs.writeFileSync(
		path.join(attRoot, `${id}.meta.json`),
		JSON.stringify({
			id,
			filename,
			mimeType,
			sizeBytes: content.length,
			createdAt: "2026-05-01T10:00:00.000Z",
		}),
		"utf8",
	);
	return id;
}

function insertRawChat(
	dataDir: string,
	opts: { id: string; title: string; modifiedAt: string; updatedAt?: string; version?: number; snapshotText?: string },
): string | null {
	ensureProfileBootstrapped(dataDir);
	const db = getAppDb(dataDir);
	const updatedAt = opts.updatedAt ?? opts.modifiedAt;
	db.prepare(
		`INSERT OR REPLACE INTO chats (
			id, version, title, kind, auto_title_pending,
			created_at, updated_at, modified_at,
			message_count, phase, pending_question, pending_problem
		) VALUES (?, ?, ?, 'teach', 0, '2026-05-01T00:00:00.000Z', ?, ?, 0, 'probe', 0, 0)`,
	).run(opts.id, opts.version ?? CURRENT_CHAT_VERSION, opts.title, updatedAt, opts.modifiedAt);
	db.prepare("INSERT OR REPLACE INTO chat_messages (chat_id, messages_json) VALUES (?, '[]')").run(opts.id);
	if (opts.snapshotText) {
		const buf = Buffer.from(opts.snapshotText, "utf8");
		const snapId = sha256Hex(buf);
		db.prepare(
			"INSERT OR REPLACE INTO chat_image_snapshots (chat_id, snapshot_id, mime_type, data, width, height) VALUES (?, ?, 'image/png', ?, 100, 100)",
		).run(opts.id, snapId, buf.toString("base64"));
		return snapId;
	}
	return null;
}

function insertRawJob(dataDir: string, opts: { id: string; chatId: string; updatedAt: string; activity: string }): void {
	ensureProfileBootstrapped(dataDir);
	const db = getAppDb(dataDir);
	const record = {
		id: opts.id,
		kind: "research",
		chatId: opts.chatId,
		toolCallId: `tc_${opts.id}`,
		status: "done",
		activity: opts.activity,
		createdAt: "2026-05-01T00:00:00.000Z",
		updatedAt: opts.updatedAt,
	};
	db.prepare(
		`INSERT OR REPLACE INTO jobs (id, chat_id, tool_call_id, kind, status, created_at, updated_at, payload_json)
		VALUES (?, ?, ?, 'research', 'done', ?, ?, ?)`,
	).run(record.id, record.chatId, record.toolCallId, record.createdAt, record.updatedAt, JSON.stringify(record));
}

function makeGoal(id: string, title: string, updatedAt: string, attachmentId?: string): LearningGoal {
	return {
		id,
		kind: "exam",
		title,
		subject: "Mathematics",
		examDate: "2026-07-15",
		status: "active",
		materials: attachmentId
			? [
					{
						attachmentId,
						filename: `${id}.pdf`,
						addedAt: updatedAt,
						pageCount: 1,
						textPages: 1,
						scannedPages: 0,
						annotatedPages: 0,
						emptyPages: 0,
						unreadablePages: 0,
						warnings: [],
					},
				]
			: [],
		scopeContract: {
			summary: title,
			includedTopics: ["Algebra"],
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
		createdAt: "2026-05-01T00:00:00.000Z",
		updatedAt,
	};
}

function makeExamSim(
	id: string,
	status: MockExamSimulation["status"],
	updatedAt: string,
	title: string,
	needsReview = false,
): MockExamSimulation {
	return {
		id,
		title,
		subject: "Mathematics",
		sourceMode: "prompt",
		status,
		durationMinutes: 60,
		permittedAids: [],
		instructions: "Solve all tasks.",
		tasks: [
			{
				id: "t1",
				number: 1,
				title: "Task 1",
				prompt: "Prove theorem.",
				maxPoints: 10,
				estimatedMinutes: 30,
				operators: ["prove"],
				competencyIds: ["comp_shared"],
			},
		],
		answers: {},
		elapsedSeconds: 600,
		...(status === "graded"
			? {
					submittedAt: updatedAt,
					grading: {
						gradedAt: updatedAt,
						model: "openai:gpt-4.1",
						totalMaxPoints: 10,
						totalAwardedPoints: 8,
						provisionalRatio: 0.8,
						needsReviewCount: needsReview ? 1 : 0,
						overallFeedback: title,
						taskResults: [
							{
								taskId: "t1",
								maxPoints: 10,
								awardedPoints: 8,
								errorSplit: { conceptual: 0, execution: 2, careless: 0, omitted: 0 },
								needsReview,
								criteria: [],
								summaryFeedback: title,
								clarifications: [],
							},
						],
					},
				}
			: {}),
		createdAt: "2026-05-01T00:00:00.000Z",
		updatedAt,
	};
}

function makeFlashcardsFixture(opts: {
	revision: number;
	decks: Array<{ id: string; name: string; propositionIds: string[] }>;
	propositions: Record<string, { id: string; version: number; cues: Array<{ id: string; question: string; answer: string }> }>;
	reviews?: Array<{ id: string; at: string; propositionId: string; cueId: string }>;
}) {
	return {
		version: 1,
		revision: opts.revision,
		settings: { retention: 0.9 },
		decks: opts.decks,
		propositions: opts.propositions,
		reviews: opts.reviews ?? [],
		batches: [],
	};
}

function writeGraphFiles(
	dir: string,
	nodes: Array<{ id: string; name: string; statement: string; aliases: string[]; provenance: Array<{ chatId: string; messageId: string }> }>,
	chains: Array<{ id: string; premises: string[]; conclusion: string; provenance: Array<{ chatId: string; messageId: string }> }>,
) {
	const graphDir = path.join(dir, "graph");
	fs.mkdirSync(graphDir, { recursive: true });
	fs.writeFileSync(path.join(graphDir, "format.json"), JSON.stringify({ version: 1 }));
	fs.writeFileSync(
		path.join(graphDir, "nodes.jsonl"),
		`${nodes.map((n) => JSON.stringify({ ...n, createdAt: "2026-05-01T00:00:00.000Z" })).join("\n")}\n`,
	);
	fs.writeFileSync(
		path.join(graphDir, "chains.jsonl"),
		`${chains.map((c) => JSON.stringify({ ...c, createdAt: "2026-05-01T00:00:00.000Z" })).join("\n")}\n`,
	);
}

describe("M0-06b: transactional SQLite merge-restore & Desktop->Server migration", () => {
	it("supports idempotent repeated merges with zero duplicates across all SQLite and file-based domains", async () => {
		const serverDir = makeTempDir("lh-m0-06b-idem-srv-");
		const incomingDir = makeTempDir("lh-m0-06b-idem-inc-");

		// Seed server profile
		const srvAttId = writeCanonicalAttachment(serverDir, "server.pdf", Buffer.from("%PDF server", "utf8"));
		insertRawChat(serverDir, { id: "chat_srv", title: "Server Only", modifiedAt: "2026-05-01T10:00:00.000Z" });
		insertRawJob(serverDir, { id: "job_srv", chatId: "chat_srv", updatedAt: "2026-05-01T10:00:00.000Z", activity: "srv" });
		createSqliteLearnerStore(serverDir).upsertCompetency({
			id: "comp_srv",
			subject: "Math",
			topic: "Sets",
			title: "Server Comp",
			aliases: [],
			goalIds: [],
			roadmapNodeIds: [],
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-01T10:00:00.000Z",
		});
		createSqliteLearnerStore(serverDir).appendEvidence({
			id: "ev_srv",
			dedupeKey: "srv:1",
			at: "2026-05-01T10:00:00.000Z",
			sourceKind: "quiz",
			chatId: "chat_srv",
			subject: "Math",
			topic: "Sets",
			competencyIds: ["comp_srv"],
			promptSummary: "Server Q",
			original: { outcome: "solved", rung: "R0", missClass: null, score: 1, verdict: "ok", gradingMethod: "ai_assessment" },
			adjustments: [],
		});
		createSqliteActivityIndexStore(serverDir).writeIndex({
			version: 1,
			rebuiltAt: "2026-05-01T10:00:00.000Z",
			updatedAt: "2026-05-01T10:00:00.000Z",
			sessionWatermarks: {},
			examSimWatermarks: {},
			days: {},
			weekdayMinutes: [0, 0, 0, 0, 0, 0, 0],
			hourMinutes: Array.from({ length: 24 }, () => 0),
		});
		createSqliteGoalsStore(serverDir).saveGoal(makeGoal("goal_srv", "Server Goal", "2026-05-01T10:00:00.000Z", srvAttId));
		createSqliteExamSimStore(serverDir).saveSimulation(makeExamSim("sim_srv", "graded", "2026-05-01T10:00:00.000Z", "Server Sim"));
		fs.writeFileSync(path.join(serverDir, "settings.json"), JSON.stringify({ version: 1, general: { startPage: "dashboard" } }));
		writeGraphFiles(
			serverDir,
			[{ id: "gn_srv", name: "Set", statement: "A set is a collection.", aliases: [], provenance: [{ chatId: "chat_srv", messageId: "m1" }] }],
			[{ id: "gc_srv", premises: ["gn_srv"], conclusion: "gn_srv", provenance: [{ chatId: "chat_srv", messageId: "m1" }] }],
		);
		fs.mkdirSync(path.join(serverDir, "core-plugin-data", "flashcards"), { recursive: true });
		fs.writeFileSync(
			path.join(serverDir, "core-plugin-data", "flashcards", "flashcards.json"),
			JSON.stringify(
				makeFlashcardsFixture({
					revision: 1,
					decks: [{ id: "d_srv", name: "Server Deck", propositionIds: ["p_srv"] }],
					propositions: { p_srv: { id: "p_srv", version: 1, cues: [{ id: "c_srv", question: "Q srv", answer: "A srv" }] } },
					reviews: [{ id: "r_srv", at: "2026-05-01T10:00:00.000Z", propositionId: "p_srv", cueId: "c_srv" }],
				}),
			),
		);
		fs.mkdirSync(path.join(serverDir, "library", "files"), { recursive: true });
		fs.writeFileSync(path.join(serverDir, "library", "files", "server.txt"), "server lib");
		reconcileLibraryCatalog(serverDir);

		// Seed incoming profile
		const incAttId = writeCanonicalAttachment(incomingDir, "incoming.pdf", Buffer.from("%PDF incoming", "utf8"));
		insertRawChat(incomingDir, {
			id: "chat_inc",
			title: "Incoming Only",
			modifiedAt: "2026-05-02T10:00:00.000Z",
			snapshotText: "incoming-img",
		});
		insertRawJob(incomingDir, { id: "job_inc", chatId: "chat_inc", updatedAt: "2026-05-02T10:00:00.000Z", activity: "inc" });
		createSqliteLearnerStore(incomingDir).upsertCompetency({
			id: "comp_inc",
			subject: "Math",
			topic: "Groups",
			title: "Incoming Comp",
			aliases: ["grp"],
			goalIds: ["goal_inc"],
			roadmapNodeIds: [],
			createdAt: "2026-05-02T00:00:00.000Z",
			updatedAt: "2026-05-02T10:00:00.000Z",
		});
		createSqliteLearnerStore(incomingDir).appendEvidence({
			id: "ev_inc",
			dedupeKey: "inc:1",
			at: "2026-05-02T10:00:00.000Z",
			sourceKind: "quiz",
			chatId: "chat_inc",
			subject: "Math",
			topic: "Groups",
			competencyIds: ["comp_inc"],
			promptSummary: "Incoming Q",
			original: { outcome: "partial", rung: "R1", missClass: "execution", score: 0.5, verdict: "ok", gradingMethod: "ai_assessment" },
			adjustments: [
				{
					id: "adj_inc_1",
					at: "2026-05-02T10:05:00.000Z",
					action: "re_evaluate",
					reasonCategory: "misinterpreted",
					actor: "ai_reevaluator",
					isManualOverride: false,
					newAssessment: { outcome: "solved", rung: "R0", missClass: null, score: 1, verdict: "fixed", gradingMethod: "ai_assessment" },
				},
			],
		});
		createSqliteGoalsStore(incomingDir).saveGoal(makeGoal("goal_inc", "Incoming Goal", "2026-05-02T10:00:00.000Z", incAttId));
		createSqliteExamSimStore(incomingDir).saveSimulation(makeExamSim("sim_inc", "graded", "2026-05-02T10:00:00.000Z", "Incoming Sim"));
		writeGraphFiles(
			incomingDir,
			[{ id: "gn_inc", name: "Group", statement: "A group has closure.", aliases: [], provenance: [{ chatId: "chat_inc", messageId: "m1" }] }],
			[{ id: "gc_inc", premises: ["gn_inc"], conclusion: "gn_inc", provenance: [{ chatId: "chat_inc", messageId: "m1" }] }],
		);
		fs.mkdirSync(path.join(incomingDir, "core-plugin-data", "flashcards"), { recursive: true });
		fs.writeFileSync(
			path.join(incomingDir, "core-plugin-data", "flashcards", "flashcards.json"),
			JSON.stringify(
				makeFlashcardsFixture({
					revision: 1,
					decks: [{ id: "d_inc", name: "Incoming Deck", propositionIds: ["p_inc"] }],
					propositions: { p_inc: { id: "p_inc", version: 1, cues: [{ id: "c_inc", question: "Q inc", answer: "A inc" }] } },
					reviews: [{ id: "r_inc", at: "2026-05-02T10:00:00.000Z", propositionId: "p_inc", cueId: "c_inc" }],
				}),
			),
		);
		fs.mkdirSync(path.join(incomingDir, "library", "files"), { recursive: true });
		fs.writeFileSync(path.join(incomingDir, "library", "files", "incoming.txt"), "incoming lib");
		reconcileLibraryCatalog(incomingDir);

		const snap = await createBackupSnapshotV2Async({ dataDir: incomingDir, reason: "manual", includeLibrary: true });
		const archivePath = path.join(incomingDir, ".backups", `${snap.id}.tar.gz`);

		// Dry-run must leave serverDir completely untouched
		const dry = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir: serverDir,
			mode: "merge",
			dryRun: true,
			safetyReason: "pre-restore",
		});
		assert.equal(dry.dryRun, true);
		assert.equal(dry.mode, "merge");
		assert.equal(dry.chatsCreated, 1);
		assert.equal(dry.bytesWritten, 0);
		assert.equal(createSqliteChatStore(serverDir).listChats().length, 1);

		// Merge #1
		const m1 = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir: serverDir,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		assert.equal(m1.chatsCreated, 1);
		assert.equal(m1.chatsUpdated, 0);
		assert.equal(m1.chatsSkipped, 0);
		assert.equal(m1.attachmentsIngested, 1);
		assert.equal(m1.graphNodesAdded, 1);
		assert.equal(m1.graphChainsAdded, 1);
		assert.equal(m1.flashcardsRestored, 1);
		assert.ok(m1.safetyBackup, "Pre-merge safety backup must be created");

		// Activity index must be invalidated on merge so /activity rebuilds cleanly
		assert.equal(createSqliteActivityIndexStore(serverDir).readIndex(), null);
		assert.equal(createSqliteChatStore(serverDir).listChats().length, 2);
		assert.equal(createSqliteLearnerStore(serverDir).readEvidence().length, 2);
		assert.equal(createSqliteGoalsStore(serverDir).listGoals().length, 2);
		assert.equal(createSqliteExamSimStore(serverDir).listSimulations().length, 2);
		assert.equal(fs.readFileSync(path.join(serverDir, "library", "files", "server.txt"), "utf8"), "server lib");
		assert.equal(fs.readFileSync(path.join(serverDir, "library", "files", "incoming.txt"), "utf8"), "incoming lib");

		// Merge #2 (exact same archive repeated!) -> ZERO duplicates across every domain
		const m2 = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir: serverDir,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		assert.equal(m2.chatsCreated, 0);
		assert.equal(m2.chatsUpdated, 0);
		assert.equal(m2.chatsSkipped, 1);
		assert.equal(m2.attachmentsIngested, 0);
		assert.equal(m2.graphNodesAdded, 0);
		assert.equal(m2.graphChainsAdded, 0);
		assert.equal(m2.flashcardsRestored, 0);

		assert.equal(verifyDbIntegrity(resolveAppDbPath(serverDir)).ok, true);
		assert.equal(createSqliteChatStore(serverDir).listChats().length, 2);
		assert.equal(createSqliteJobStore(serverDir).listJobs("chat_inc").length, 1);
		assert.equal(createSqliteLearnerStore(serverDir).listCompetencies().length, 2);
		assert.equal(createSqliteLearnerStore(serverDir).readEvidence().length, 2);
		assert.equal(createSqliteLearnerStore(serverDir).getEvidence("ev_inc")?.adjustments.length, 1);
		assert.equal(createSqliteGoalsStore(serverDir).listGoals().length, 2);
		assert.equal(createSqliteExamSimStore(serverDir).listSimulations().length, 2);

		const mergedFc = JSON.parse(
			fs.readFileSync(path.join(serverDir, "core-plugin-data", "flashcards", "flashcards.json"), "utf8"),
		) as { decks: unknown[]; reviews: unknown[]; propositions: Record<string, unknown> };
		assert.equal(mergedFc.decks.length, 2);
		assert.equal(mergedFc.reviews.length, 2);
		assert.equal(Object.keys(mergedFc.propositions).length, 2);

		const nodeLines = fs
			.readFileSync(path.join(serverDir, "graph", "nodes.jsonl"), "utf8")
			.trim()
			.split(/\r?\n/);
		assert.equal(nodeLines.length, 2);

		closeAppDb(serverDir);
		closeAppDb(incomingDir);
	});

	it("resolves same-ID conflicts per entity type and preserves every evidence entry and adjustment without loss", async () => {
		const serverDir = makeTempDir("lh-m0-06b-conflict-srv-");
		const incomingDir = makeTempDir("lh-m0-06b-conflict-inc-");

		// --- CHATS conflicts ---
		insertRawChat(serverDir, { id: "chat_srv_newer", title: "Server Newer", modifiedAt: "2026-05-05T10:00:00.000Z" });
		insertRawChat(incomingDir, { id: "chat_srv_newer", title: "Incoming Older", modifiedAt: "2026-05-01T10:00:00.000Z" });

		insertRawChat(serverDir, { id: "chat_inc_newer", title: "Server Older", modifiedAt: "2026-05-01T10:00:00.000Z" });
		const incSnapId = insertRawChat(incomingDir, {
			id: "chat_inc_newer",
			title: "Incoming Newer",
			modifiedAt: "2026-05-06T10:00:00.000Z",
			snapshotText: "newer-snap",
		});

		insertRawChat(serverDir, { id: "chat_tie", title: "Server Tie Wins", modifiedAt: "2026-05-03T10:00:00.000Z" });
		insertRawChat(incomingDir, { id: "chat_tie", title: "Incoming Tie Loses", modifiedAt: "2026-05-03T10:00:00.000Z" });

		insertRawChat(serverDir, {
			id: "chat_future",
			title: "Server Future Schema",
			modifiedAt: "2026-05-01T10:00:00.000Z",
			version: CURRENT_CHAT_VERSION + 1,
		});
		insertRawChat(incomingDir, {
			id: "chat_future",
			title: "Incoming Cannot Downgrade",
			modifiedAt: "2026-05-09T10:00:00.000Z",
		});

		// --- JOBS conflicts ---
		insertRawJob(serverDir, { id: "job_srv_newer", chatId: "chat_srv_newer", updatedAt: "2026-05-05T10:00:00.000Z", activity: "srv-new" });
		insertRawJob(incomingDir, { id: "job_srv_newer", chatId: "chat_srv_newer", updatedAt: "2026-05-01T10:00:00.000Z", activity: "inc-old" });
		insertRawJob(serverDir, { id: "job_inc_newer", chatId: "chat_inc_newer", updatedAt: "2026-05-01T10:00:00.000Z", activity: "srv-old" });
		insertRawJob(incomingDir, { id: "job_inc_newer", chatId: "chat_inc_newer", updatedAt: "2026-05-06T10:00:00.000Z", activity: "inc-new" });

		// --- COMPETENCIES conflicts (updatedAt + union of aliases, goalIds, roadmapNodeIds) ---
		const srvLearner = createSqliteLearnerStore(serverDir);
		const incLearner = createSqliteLearnerStore(incomingDir);
		const compSrv: CompetencyRecord = {
			id: "comp_shared",
			subject: "Math",
			topic: "Algebra",
			title: "Server Older Title",
			aliases: ["alias_srv"],
			goalIds: ["goal_srv"],
			roadmapNodeIds: ["node_srv"],
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-02T00:00:00.000Z",
		};
		const compInc: CompetencyRecord = {
			id: "comp_shared",
			subject: "Math",
			topic: "Algebra",
			title: "Incoming Newer Title",
			aliases: ["alias_inc"],
			goalIds: ["goal_inc"],
			roadmapNodeIds: ["node_inc"],
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-05T00:00:00.000Z",
		};
		srvLearner.upsertCompetency(compSrv);
		incLearner.upsertCompetency(compInc);

		// --- EVIDENCE + ADJUSTMENTS union (CRITICAL: BOTH sides have 1 distinct adjustment on SAME dedupeKey!) ---
		const baseEvidence: EvidenceEntry = {
			id: "ev_shared",
			dedupeKey: "shared:dedupe:1",
			at: "2026-05-01T10:00:00.000Z",
			sourceKind: "quiz",
			subject: "Math",
			topic: "Algebra",
			competencyIds: ["comp_shared"],
			promptSummary: "Solve x^2 = 4",
			original: { outcome: "partial", rung: "R1", missClass: "execution", score: 0.5, verdict: "Forgot -2", gradingMethod: "ai_assessment" },
			adjustments: [],
		};
		srvLearner.appendEvidence({
			...baseEvidence,
			competencyIds: ["comp_shared", "comp_srv_only"],
			adjustments: [
				{
					id: "adj_server",
					at: "2026-05-01T11:00:00.000Z",
					action: "re_evaluate",
					reasonCategory: "misinterpreted",
					note: "Server re-evaluation",
					actor: "ai_reevaluator",
					isManualOverride: false,
					newAssessment: { outcome: "partial", rung: "R0", missClass: "careless", score: 0.75, verdict: "Server adj", gradingMethod: "ai_assessment" },
				},
			],
		});
		incLearner.appendEvidence({
			...baseEvidence,
			competencyIds: ["comp_shared", "comp_inc_only"],
			adjustments: [
				{
					id: "adj_incoming",
					at: "2026-05-01T12:00:00.000Z",
					action: "override",
					reasonCategory: "unfair_grading",
					note: "Learner adjustment from desktop",
					actor: "learner",
					isManualOverride: true,
					newAssessment: { outcome: "solved", rung: "R0", missClass: null, score: 1, verdict: "Desktop adj", gradingMethod: "manual" },
				},
			],
		});

		// --- WATCHPOINTS & OBSERVATIONS (updatedAt + union of competencyIds, evidenceIds) ---
		const wpBase: Watchpoint = {
			id: "wp_shared",
			subject: "Math",
			topic: "Algebra",
			title: "Sign errors",
			pattern: "Drops negative root",
			missClass: "execution",
			status: "active",
			competencyIds: ["comp_shared"],
			evidenceIds: ["ev_s"],
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-04T00:00:00.000Z",
			source: "deterministic",
		};
		srvLearner.saveWatchpoints([wpBase]);
		incLearner.saveWatchpoints([
			{ ...wpBase, status: "resolved", competencyIds: ["comp_inc_only"], evidenceIds: ["ev_i"], updatedAt: "2026-05-02T00:00:00.000Z" },
		]);

		const obsBase: LearnerObservation = {
			id: "obs_shared",
			kind: "effective_scaffold",
			scope: "subject",
			subject: "Math",
			competencyIds: ["comp_shared"],
			statement: "Old statement",
			falsificationCondition: "Works without scaffold",
			evidenceIds: ["ev_s"],
			status: "unconfirmed",
			createdAt: "2026-05-01T00:00:00.000Z",
			updatedAt: "2026-05-01T00:00:00.000Z",
		};
		srvLearner.saveObservations([obsBase]);
		incLearner.saveObservations([
			{ ...obsBase, statement: "Newer statement", status: "confirmed", evidenceIds: ["ev_i"], updatedAt: "2026-05-05T00:00:00.000Z" },
		]);

		// --- CURATOR STATE (preserve legacyRepairV080At!) ---
		srvLearner.writeCuratorState({ lastRunAt: "2026-05-01T00:00:00.000Z", legacyRepairV080At: "2026-04-20T00:00:00.000Z" });
		incLearner.writeCuratorState({ lastRunAt: "2026-05-05T00:00:00.000Z", lastStatus: "ok" });

		// --- GOALS conflicts (updatedAt) ---
		createSqliteGoalsStore(serverDir).saveGoal(makeGoal("goal_srv_newer", "Server Goal Wins", "2026-05-05T00:00:00.000Z"));
		createSqliteGoalsStore(incomingDir).saveGoal(makeGoal("goal_srv_newer", "Incoming Goal Loses", "2026-05-01T00:00:00.000Z"));
		createSqliteGoalsStore(serverDir).saveGoal(makeGoal("goal_inc_newer", "Server Goal Loses", "2026-05-01T00:00:00.000Z"));
		createSqliteGoalsStore(incomingDir).saveGoal(makeGoal("goal_inc_newer", "Incoming Goal Wins", "2026-05-06T00:00:00.000Z"));

		// --- EXAM SIMULATIONS conflicts (STATUS RANK beats updatedAt!) ---
		const srvSim = createSqliteExamSimStore(serverDir);
		const incSim = createSqliteExamSimStore(incomingDir);
		// Server is in_progress (rank 1) with NEWER updatedAt; incoming is graded (rank 3) with OLDER updatedAt -> incoming graded MUST win!
		srvSim.saveSimulation(makeExamSim("sim_status_wins", "in_progress", "2026-05-09T00:00:00.000Z", "In Progress Newer"));
		incSim.saveSimulation(makeExamSim("sim_status_wins", "graded", "2026-05-02T00:00:00.000Z", "Graded Older Wins", true));
		// Server is graded (rank 3, older); incoming is submitted (rank 2, newer) -> server graded MUST be preserved!
		srvSim.saveSimulation(makeExamSim("sim_srv_higher_rank", "graded", "2026-05-02T00:00:00.000Z", "Server Graded Wins"));
		incSim.saveSimulation(makeExamSim("sim_srv_higher_rank", "submitted", "2026-05-09T00:00:00.000Z", "Incoming Submitted Loses"));

		// --- FLASHCARDS conflicts (higher version wins + union of cues/decks/reviews) ---
		fs.mkdirSync(path.join(serverDir, "core-plugin-data", "flashcards"), { recursive: true });
		fs.writeFileSync(
			path.join(serverDir, "core-plugin-data", "flashcards", "flashcards.json"),
			JSON.stringify(
				makeFlashcardsFixture({
					revision: 2,
					decks: [{ id: "d1", name: "Math", propositionIds: ["p1"] }],
					propositions: { p1: { id: "p1", version: 2, cues: [{ id: "cue_srv", question: "Q srv", answer: "A" }] } },
				}),
			),
		);
		fs.mkdirSync(path.join(incomingDir, "core-plugin-data", "flashcards"), { recursive: true });
		fs.writeFileSync(
			path.join(incomingDir, "core-plugin-data", "flashcards", "flashcards.json"),
			JSON.stringify(
				makeFlashcardsFixture({
					revision: 1,
					decks: [{ id: "d1", name: "Math", propositionIds: ["p1", "p2"] }],
					propositions: {
						p1: { id: "p1", version: 1, cues: [{ id: "cue_inc", question: "Q inc", answer: "B" }] },
						p2: { id: "p2", version: 1, cues: [{ id: "cue_2", question: "Q2", answer: "C" }] },
					},
				}),
			),
		);

		const snap = await createBackupSnapshotV2Async({ dataDir: incomingDir, reason: "manual", includeLibrary: false });
		const merged = await restoreFromArchiveSourceV2Async({
			source: path.join(incomingDir, ".backups", `${snap.id}.tar.gz`),
			targetDir: serverDir,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});

		assert.equal(merged.chatsCreated, 0);
		assert.equal(merged.chatsUpdated, 1); // chat_inc_newer
		assert.equal(merged.chatsSkipped, 3); // chat_srv_newer + chat_tie + chat_future

		const dstChats = createSqliteChatStore(serverDir);
		assert.equal(dstChats.getChat("chat_srv_newer")?.title, "Server Newer");
		assert.equal(dstChats.getChat("chat_inc_newer")?.title, "Incoming Newer");
		assert.ok(dstChats.getChat("chat_inc_newer")?.imageSnapshots?.[incSnapId!]);
		assert.equal(dstChats.getChat("chat_tie")?.title, "Server Tie Wins");
		const futureRow = getAppDb(serverDir)
			.prepare("SELECT version, title FROM chats WHERE id = 'chat_future'")
			.get() as { version: number; title: string };
		assert.equal(futureRow.version, CURRENT_CHAT_VERSION + 1);
		assert.equal(futureRow.title, "Server Future Schema");

		const dstJobs = createSqliteJobStore(serverDir);
		assert.equal(dstJobs.getJob("job_srv_newer")?.activity, "srv-new");
		assert.equal(dstJobs.getJob("job_inc_newer")?.activity, "inc-new");

		const dstLearner = createSqliteLearnerStore(serverDir);
		const mergedComp = dstLearner.getCompetency("comp_shared");
		assert.equal(mergedComp?.title, "Incoming Newer Title");
		assert.deepEqual(mergedComp?.aliases, ["alias_srv", "alias_inc"]);
		assert.deepEqual(mergedComp?.goalIds, ["goal_srv", "goal_inc"]);
		assert.deepEqual(mergedComp?.roadmapNodeIds, ["node_srv", "node_inc"]);

		// CRITICAL: evidence original untouched + BOTH adjustments preserved + competencyIds & join table unioned!
		const allEv = dstLearner.readEvidence();
		assert.equal(allEv.length, 1);
		assert.equal(allEv[0]?.original.outcome, "partial");
		assert.deepEqual(
			allEv[0]?.adjustments.map((a) => a.id),
			["adj_server", "adj_incoming"],
		);
		assert.deepEqual(allEv[0]?.competencyIds, ["comp_shared", "comp_srv_only", "comp_inc_only"]);
		const joinRows = (
			getAppDb(serverDir)
				.prepare("SELECT competency_id FROM evidence_competencies WHERE evidence_id = ? ORDER BY competency_id")
				.all(allEv[0]!.id) as Array<{ competency_id: string }>
		).map((r) => r.competency_id);
		assert.deepEqual(joinRows, ["comp_inc_only", "comp_shared", "comp_srv_only"]);

		const mergedWp = dstLearner.listWatchpoints().find((w) => w.id === "wp_shared");
		assert.equal(mergedWp?.status, "active"); // server was newer
		assert.deepEqual(mergedWp?.competencyIds, ["comp_shared", "comp_inc_only"]);
		assert.deepEqual(mergedWp?.evidenceIds, ["ev_s", "ev_i"]);

		const mergedObs = dstLearner.listObservations().find((o) => o.id === "obs_shared");
		assert.equal(mergedObs?.statement, "Newer statement"); // incoming was newer
		assert.deepEqual(mergedObs?.evidenceIds, ["ev_s", "ev_i"]);

		const curator = dstLearner.readCuratorState();
		assert.equal(curator.lastRunAt, "2026-05-05T00:00:00.000Z");
		assert.equal(curator.legacyRepairV080At, "2026-04-20T00:00:00.000Z");

		const dstGoals = createSqliteGoalsStore(serverDir);
		assert.equal(dstGoals.getGoal("goal_srv_newer")?.title, "Server Goal Wins");
		assert.equal(dstGoals.getGoal("goal_inc_newer")?.title, "Incoming Goal Wins");

		const dstSim = createSqliteExamSimStore(serverDir);
		assert.equal(dstSim.getSimulation("sim_status_wins")?.status, "graded");
		assert.equal(dstSim.getSimulation("sim_status_wins")?.title, "Graded Older Wins");
		assert.equal(
			dstSim.listSimulations().find((s) => s.id === "sim_status_wins")?.needsReviewCount,
			1,
		);
		assert.equal(dstSim.getSimulation("sim_srv_higher_rank")?.status, "graded");
		assert.equal(dstSim.getSimulation("sim_srv_higher_rank")?.title, "Server Graded Wins");

		const mergedFc = JSON.parse(
			fs.readFileSync(path.join(serverDir, "core-plugin-data", "flashcards", "flashcards.json"), "utf8"),
		) as { propositions: { p1: { cues: Array<{ id: string }> }; p2?: unknown } };
		assert.deepEqual(
			mergedFc.propositions.p1.cues.map((c) => c.id),
			["cue_srv", "cue_inc"],
		);
		assert.ok(mergedFc.propositions.p2);

		closeAppDb(serverDir);
		closeAppDb(incomingDir);
	});

	it("recovers cleanly after a REAL process crash mid-merge so neither DB nor files remain half-imported", () => {
		const root = makeTempDir("lh-m0-06b-merge-crash-");
		const serverDir = path.join(root, "server");
		const incomingDir = path.join(root, "incoming");
		const env = { ...process.env, LH_DATA_DIR: serverDir, LH_AUTH_FILE: path.join(root, "auth.json") };

		const runNode = (code: string) =>
			spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
				env,
				encoding: "utf8",
				timeout: 180_000,
			});

		const crashed = runNode(`
			import fs from "node:fs";
			import path from "node:path";
			import { createHash } from "node:crypto";
			import { createSqliteChatStore } from "./src/store/sqlite/chats.ts";
			import { createSqliteLearnerStore } from "./src/store/sqlite/learner.ts";
			import { reconcileLibraryCatalog } from "./src/server/library.ts";
			import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";
			import { createBackupSnapshotV2Async, restoreFromArchiveSourceV2Async } from "./src/server/backups-v2.ts";

			const serverDir = ${JSON.stringify(serverDir)};
			const incomingDir = ${JSON.stringify(incomingDir)};
			fs.mkdirSync(serverDir, { recursive: true });
			fs.mkdirSync(incomingDir, { recursive: true });

			function seed(dir, tag) {
				const boot = bootstrapProfileStorage(dir);
				if (!boot.ok) {
					console.error("bootstrap failed: " + boot.code + " " + boot.error);
					process.exit(1);
				}
				const buf = Buffer.from("att-" + tag, "utf8");
				const id = createHash("sha256").update(buf).digest("hex");
				fs.mkdirSync(path.join(dir, "attachments", id), { recursive: true });
				fs.writeFileSync(path.join(dir, "attachments", id, tag + ".txt"), buf);
				fs.writeFileSync(path.join(dir, "attachments", id + ".meta.json"), JSON.stringify({ id, filename: tag + ".txt", mimeType: "text/plain", sizeBytes: buf.length, createdAt: "2026-05-01T00:00:00.000Z" }));
				fs.mkdirSync(path.join(dir, "graph"), { recursive: true });
				fs.writeFileSync(path.join(dir, "graph", "nodes.jsonl"), JSON.stringify({ id: "node_" + tag, name: tag, statement: tag, aliases: [], createdAt: "2026-05-01T00:00:00.000Z", provenance: [] }) + "\\n");
				fs.mkdirSync(path.join(dir, "library", "files"), { recursive: true });
				fs.writeFileSync(path.join(dir, "library", "files", tag + ".txt"), "lib-" + tag);
				reconcileLibraryCatalog(dir);
				createSqliteChatStore(dir).createChat("Chat " + tag);
				createSqliteLearnerStore(dir).appendEvidence({
					id: "ev_" + tag, dedupeKey: "k:" + tag, at: "2026-05-01T00:00:00.000Z", sourceKind: "quiz",
					subject: "Math", topic: tag, competencyIds: [], promptSummary: tag,
					original: { outcome: "solved", rung: "R0", missClass: null, score: 1, verdict: "ok", gradingMethod: "ai_assessment" },
					adjustments: []
				});
				return id;
			}

			const attSrv = seed(serverDir, "server");
			const attInc = seed(incomingDir, "incoming");
			fs.writeFileSync(path.join(serverDir, ".test-meta.json"), JSON.stringify({ attSrv, attInc }));

			const snap = await createBackupSnapshotV2Async({ dataDir: incomingDir, reason: "manual", includeLibrary: true });
			const archivePath = path.join(incomingDir, ".backups", snap.id + ".tar.gz");
			fs.writeFileSync(path.join(serverDir, ".test-archive-path"), archivePath);

			await restoreFromArchiveSourceV2Async({
				source: archivePath,
				targetDir: serverDir,
				mode: "merge",
				dryRun: false,
				safetyReason: "pre-restore",
				onAfterDbSwapForTest: () => process.exit(42),
			});
		`);

		assert.ifError(crashed.error);
		assert.equal(crashed.status, 42, `Expected exit 42, got ${crashed.status}\n${crashed.stderr}`);

		// Verify the crash landed right after merged DB swap and BEFORE merged files swap!
		const dbAtCrash = new DatabaseSync(path.join(serverDir, "learnharness.db"), { readOnly: true });
		try {
			const titles = (dbAtCrash.prepare("SELECT title FROM chats ORDER BY title").all() as Array<{ title: string }>).map((r) => r.title);
			assert.deepEqual(titles, ["Chat incoming", "Chat server"], "Merged DB was already swapped at crash point");
		} finally {
			dbAtCrash.close();
		}
		assert.equal(fs.existsSync(path.join(serverDir, "library", "files", "incoming.txt")), false, "Merged files were NOT swapped yet");

		// Process 2: Recover BEFORE opening DB -> MUST revert BOTH DB AND files cleanly to 100% pure pre-merge server state!
		const recovered = runNode(`
			import assert from "node:assert/strict";
			import fs from "node:fs";
			import path from "node:path";
			import { verifyDbIntegrity, resolveAppDbPath, closeAppDb } from "./src/store/sqlite/db.ts";
			import { createSqliteChatStore } from "./src/store/sqlite/chats.ts";
			import { createSqliteLearnerStore } from "./src/store/sqlite/learner.ts";
			import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";
			import { recoverInterruptedBackupRestoreV2, restoreFromArchiveSourceV2Async } from "./src/server/backups-v2.ts";

			const serverDir = ${JSON.stringify(serverDir)};
			const { attSrv, attInc } = JSON.parse(fs.readFileSync(path.join(serverDir, ".test-meta.json"), "utf8"));

			recoverInterruptedBackupRestoreV2(serverDir);
			const boot = bootstrapProfileStorage(serverDir);
			if (!boot.ok) {
				console.error("bootstrap failed: " + boot.code + " " + boot.error);
				process.exit(1);
			}

			// ZERO half-imported DB rows AND ZERO half-imported files!
			assert.equal(verifyDbIntegrity(resolveAppDbPath(serverDir)).ok, true);
			assert.deepEqual(createSqliteChatStore(serverDir).listChats().map((c) => c.title), ["Chat server"]);
			assert.deepEqual(createSqliteLearnerStore(serverDir).readEvidence().map((e) => e.id), ["ev_server"]);
			assert.equal(fs.existsSync(path.join(serverDir, "attachments", attSrv, "server.txt")), true);
			assert.equal(fs.existsSync(path.join(serverDir, "attachments", attInc)), false);
			assert.equal(fs.existsSync(path.join(serverDir, "library", "files", "server.txt")), true);
			assert.equal(fs.existsSync(path.join(serverDir, "library", "files", "incoming.txt")), false);
			assert.equal(fs.readFileSync(path.join(serverDir, "graph", "nodes.jsonl"), "utf8").includes("node_incoming"), false);
			assert.deepEqual(fs.readdirSync(serverDir).filter((n) => n.startsWith(".restore-")), []);

			// Retrying merge cleanly after recovery succeeds completely!
			const archivePath = fs.readFileSync(path.join(serverDir, ".test-archive-path"), "utf8").trim();
			await restoreFromArchiveSourceV2Async({
				source: archivePath,
				targetDir: serverDir,
				mode: "merge",
				dryRun: false,
				safetyReason: "pre-restore",
			});
			assert.deepEqual(
				createSqliteChatStore(serverDir).listChats().map((c) => c.title).sort(),
				["Chat incoming", "Chat server"],
			);
			assert.equal(fs.existsSync(path.join(serverDir, "attachments", attInc, "incoming.txt")), true);
			assert.equal(fs.existsSync(path.join(serverDir, "library", "files", "incoming.txt")), true);
			assert.equal(fs.readFileSync(path.join(serverDir, "graph", "nodes.jsonl"), "utf8").includes("node_incoming"), true);
			closeAppDb(serverDir);
		`);

		assert.ifError(recovered.error);
		assert.equal(recovered.status, 0, `Merge crash recovery failed:\n${recovered.stderr}`);
	});

	it("migrates Desktop->Server for both v0.8 JSON and v0.9 SQLite profiles while honoring the confirmation dialog", async () => {
		// Helper building an in-process fake remote server backed by the real multi-part archive transfer contract
		function createRemoteServerMock(remoteDataDir: string) {
			const calls: Array<{
				method: string;
				url: string;
				fileId?: string;
				partBytes?: number;
				partCount?: number;
				archiveSha256?: string;
			}> = [];
			const parts = new Map<number, Buffer>();
			let attachmentCalls = 0;
			let archivePaths: string[] = [];
			let archiveEntries: Array<{ path: string; bytes: Buffer }> = [];
			let archiveManifest: { formatVersion?: number; includesLibrary?: boolean } = {};
			const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
				const url = new URL(String(input));
				const method = init?.method ?? "GET";
				if (url.pathname === "/api/auth/session") {
					calls.push({ method, url: url.pathname });
					return new Response(JSON.stringify({ authRequired: true, authenticated: true, username: "Student" }), { status: 200 });
				}
				if (url.pathname === "/api/attachments") {
					attachmentCalls++;
					calls.push({ method, url: url.pathname });
					return new Response(JSON.stringify({ error: "Pre-uploaded attachments are forbidden." }), { status: 400 });
				}
				if (url.pathname === "/api/backups/import/library") {
					const transferId = url.searchParams.get("id")!;
					if (method === "PUT") {
						const form = init?.body as FormData;
						const fileId = String(form.get("fileId"));
						const file = form.get("file") as Blob;
						const buf = Buffer.from(await file.arrayBuffer());
						parts.set(Number(fileId.slice("part_".length)), buf);
						stageLibraryTransferFile(transferId, fileId, buf, remoteDataDir);
						calls.push({ method, url: url.pathname, fileId, partBytes: buf.length });
						return new Response(JSON.stringify({ ok: true }), { status: 200 });
					}
					if (method === "DELETE") {
						clearLibraryTransfer(transferId, remoteDataDir);
						parts.clear();
						calls.push({ method, url: url.pathname });
						return new Response(JSON.stringify({ ok: true }), { status: 200 });
					}
				}
				if (url.pathname === "/api/backups/import" && method === "POST") {
					const payload = JSON.parse(String(init?.body)) as {
						archiveTransferId: string;
						partCount: number;
						archiveSha256: string;
						mode: "merge" | "replace";
						dryRun: boolean;
					};
					calls.push({
						method,
						url: url.pathname,
						partCount: payload.partCount,
						archiveSha256: payload.archiveSha256,
					});
					const archiveBytes = Buffer.concat(
						[...parts.entries()].sort((a, b) => a[0] - b[0]).map(([, bytes]) => bytes),
					);
					parts.clear();
					assert.equal(sha256Hex(archiveBytes), payload.archiveSha256, "archive SHA-256 must match uploaded parts");
					const entries = unpackTarGz(archiveBytes);
					const manifestEntry = entries.find((entry) => entry.path === "backup-manifest.json");
					assert.ok(manifestEntry, "archive must include backup-manifest.json");
					archiveManifest = JSON.parse(manifestEntry!.bytes.toString("utf8")) as {
						formatVersion?: number;
						includesLibrary?: boolean;
					};
					archivePaths = entries.map((entry) => entry.path);
					archiveEntries = entries.map((entry) => ({ path: entry.path, bytes: entry.bytes }));
					const preview = await importArchiveTransferV2Async({
						archiveTransferId: payload.archiveTransferId,
						partCount: payload.partCount,
						expectedArchiveSha256: payload.archiveSha256,
						mode: payload.mode,
						dryRun: payload.dryRun,
						dataDir: remoteDataDir,
					});
					return new Response(JSON.stringify(preview), { status: 200 });
				}
				return new Response("Not Found", { status: 404 });
			}) as unknown as typeof fetch;
			return {
				calls,
				fetchImpl,
				attachmentCalls: () => attachmentCalls,
				archivePaths: () => archivePaths,
				archiveEntries: () => archiveEntries,
				archiveManifest: () => archiveManifest,
			};
		}

		// --- PART A: v0.8 JSON Desktop Profile -> v0.9 SQLite Remote Server + Confirmation Dialog (Cancel + Confirm) ---
		{
			const desktopUserData = makeTempDir("lh-m0-06b-desk-v08-");
			const desktopData = path.join(desktopUserData, "data");
			const remoteDir = makeTempDir("lh-m0-06b-srv-v08-");

			// Seed v0.8 desktop JSON profile (plus secrets that MUST NEVER be uploaded!)
			fs.mkdirSync(path.join(desktopData, "chats"), { recursive: true });
			fs.writeFileSync(
				path.join(desktopData, "chats", "chat_desk_v08.json"),
				JSON.stringify({
					id: "chat_desk_v08",
					version: CURRENT_CHAT_VERSION,
					title: "Desktop v0.8 Session",
					createdAt: "2026-05-01T10:00:00.000Z",
					updatedAt: "2026-05-01T10:05:00.000Z",
					modifiedAt: "2026-05-01T10:05:00.000Z",
					messages: [],
				}),
			);
			fs.mkdirSync(path.join(desktopData, "learner"), { recursive: true });
			fs.writeFileSync(
				path.join(desktopData, "learner", "evidence.jsonl"),
				`${JSON.stringify({
					id: "ev_desk_v08",
					dedupeKey: "desk-v08:1",
					at: "2026-05-01T10:05:00.000Z",
					sourceKind: "quiz",
					chatId: "chat_desk_v08",
					subject: "Biology",
					topic: "Cells",
					competencyIds: [],
					promptSummary: "What is ATP?",
					original: { outcome: "solved", rung: "R0", missClass: null, score: 1, verdict: "ok", gradingMethod: "ai_assessment" },
					adjustments: [],
				})}\n`,
			);
			const deskAttId = writeCanonicalAttachment(desktopData, "cell.pdf", Buffer.from("%PDF-1.4 cell", "utf8"));
			fs.mkdirSync(path.join(desktopData, "library", "files"), { recursive: true });
			fs.writeFileSync(path.join(desktopData, "library", "files", "bio.txt"), "cell notes");
			reconcileLibraryCatalog(desktopData);
			const deskLibId = (
				JSON.parse(fs.readFileSync(path.join(desktopData, "library", "catalog.json"), "utf8")) as {
					entries: Array<{ id: string; kind: string }>;
				}
			).entries.find((entry) => entry.kind === "file")!.id;
			fs.writeFileSync(path.join(desktopData, "auth.json"), '{"OPENAI_API_KEY":"sk-never-upload"}');
			fs.writeFileSync(path.join(desktopData, ".env.local"), "SECRET=never\n");

			// Seed existing server data
			insertRawChat(remoteDir, { id: "chat_remote_existing", title: "Remote Existing", modifiedAt: "2026-05-01T09:00:00.000Z" });

			const summary = localMigrateV2.inspectLocalDataDir(desktopData);
			assert.equal(summary.hasData, true);
			assert.equal(summary.storageFormat, "legacy_json");
			assert.equal(summary.counts.chats, 1);
			assert.equal(summary.counts.attachments, 1);
			assert.equal(summary.counts.libraryFiles, 1);

			// 1. Confirmation dialog CANCEL -> zero network calls, zero local backup created
			const dialogCalls: Array<Record<string, unknown>> = [];
			const cancelDialog = {
				showMessageBox: async (_win: unknown, opts: Record<string, unknown>) => {
					dialogCalls.push(opts);
					return { response: 0 };
				},
			};
			const remote = createRemoteServerMock(remoteDir);
			const cancelled = await localMigrateV2.migrateLocalDataToServer({
				dataDir: desktopData,
				userDataDir: desktopUserData,
				serverOrigin: "https://server.example.test",
				dryRun: false,
				fetchImpl: remote.fetchImpl,
				dialog: cancelDialog,
			});
			assert.equal(cancelled.ok, false);
			assert.equal(cancelled.cancelled, true);
			assert.equal(remote.calls.length, 0);
			assert.equal(dialogCalls.length, 1);
			assert.equal(dialogCalls[0]?.type, "warning");
			assert.deepEqual(dialogCalls[0]?.buttons, ["Cancel", "Migrate Local Data"]);
			assert.equal(dialogCalls[0]?.title, "Confirm Local Data Migration");
			assert.ok(String(dialogCalls[0]?.detail).includes("https://server.example.test"));
			assert.ok(String(dialogCalls[0]?.detail).includes("Secrets (API keys and credentials) are never uploaded"));

			// 2. Dry-run skips confirmation dialog and leaves remote server unchanged
			const dryRes = await localMigrateV2.migrateLocalDataToServer({
				dataDir: desktopData,
				userDataDir: desktopUserData,
				serverOrigin: "https://server.example.test",
				dryRun: true,
				fetchImpl: remote.fetchImpl,
				dialog: cancelDialog, // would cancel if invoked!
			});
			assert.equal(dryRes.ok, true);
			assert.equal(dryRes.dryRun, true);
			assert.equal(dryRes.preview?.chatsCreated, 1);
			assert.equal(dryRes.localBackupPath, undefined, "dry-run must not create a local safety backup");
			assert.equal(dryRes.uploadedAttachments, 0);
			assert.equal(dryRes.skippedAttachments, 0);
			assert.equal(remote.attachmentCalls(), 0, "migration must never pre-upload to /api/attachments");
			const dryArchivePaths = remote.archivePaths();
			assert.ok(dryArchivePaths.includes("chats/chat_desk_v08.json"));
			assert.ok(dryArchivePaths.includes(`attachments/${deskAttId}/cell.pdf`));
			assert.ok(dryArchivePaths.includes(`attachments/${deskAttId}.meta.json`));
			assert.ok(dryArchivePaths.includes("library/catalog.json"));
			assert.ok(dryArchivePaths.includes(`library/files/${deskLibId}`));
			assert.equal(dryArchivePaths.at(-1), "backup-manifest.json");
			assert.equal(remote.archiveManifest().formatVersion, 1);
			assert.equal(remote.archiveManifest().includesLibrary, true);
			assert.equal(createSqliteChatStore(remoteDir).getChat("chat_desk_v08"), null);

			// 3. Confirmed dialog -> full merge into remote SQLite server + local safety backup
			const callsBeforeLive = remote.calls.length;
			const confirmDialog = {
				showMessageBox: async (_win: unknown, opts: Record<string, unknown>) => {
					dialogCalls.push(opts);
					return { response: 1 };
				},
			};
			const res = await localMigrateV2.migrateLocalDataToServer({
				dataDir: desktopData,
				userDataDir: desktopUserData,
				serverOrigin: "https://server.example.test",
				dryRun: false,
				fetchImpl: remote.fetchImpl,
				dialog: confirmDialog,
			});
			assert.equal(res.ok, true, res.error);
			assert.equal(res.uploadedAttachments, 1);
			assert.equal(res.skippedAttachments, 0);
			assert.equal(remote.attachmentCalls(), 0, "migration must never pre-upload to /api/attachments");
			assert.ok(res.localBackupPath && fs.existsSync(path.join(res.localBackupPath, "chats", "chat_desk_v08.json")));
			assert.equal(fs.existsSync(path.join(res.localBackupPath!, "auth.json")), false);
			const liveArchivePaths = remote.archivePaths();
			assert.ok(liveArchivePaths.includes("chats/chat_desk_v08.json"));
			assert.ok(liveArchivePaths.includes(`attachments/${deskAttId}/cell.pdf`));
			assert.ok(liveArchivePaths.includes(`attachments/${deskAttId}.meta.json`));
			assert.ok(liveArchivePaths.includes("library/catalog.json"));
			assert.ok(liveArchivePaths.includes(`library/files/${deskLibId}`));
			assert.equal(liveArchivePaths.at(-1), "backup-manifest.json");
			assert.equal(remote.archiveManifest().formatVersion, 1);
			assert.equal(remote.archiveManifest().includesLibrary, true);
			const liveCalls = remote.calls.slice(callsBeforeLive);
			const importCall = liveCalls.find((call) => call.url === "/api/backups/import");
			assert.ok(importCall);
			assert.equal(importCall?.partCount, 1);
			assert.match(importCall?.archiveSha256 ?? "", /^[a-f0-9]{64}$/);
			const partCalls = liveCalls.filter((call) => call.url === "/api/backups/import/library" && call.method === "PUT");
			assert.deepEqual(partCalls.map((call) => call.fileId), ["part_000000"]);
			assert.equal(liveCalls.some((call) => call.url === "/api/attachments"), false);

			assert.equal(createSqliteChatStore(remoteDir).getChat("chat_remote_existing")?.title, "Remote Existing");
			assert.equal(createSqliteChatStore(remoteDir).getChat("chat_desk_v08")?.title, "Desktop v0.8 Session");
			assert.equal(createSqliteLearnerStore(remoteDir).getEvidence("ev_desk_v08")?.subject, "Biology");
			assert.equal(fs.readFileSync(path.join(remoteDir, "attachments", deskAttId, "cell.pdf"), "utf8"), "%PDF-1.4 cell");
			assert.equal(fs.readFileSync(path.join(remoteDir, "library", "files", "bio.txt"), "utf8"), "cell notes");
			assert.equal(fs.existsSync(path.join(remoteDir, "auth.json")), false);
			closeAppDb(remoteDir);
		}

		// --- PART B: v0.9 SQLite Desktop Profile (with active WAL writes!) -> v0.9 SQLite Remote Server ---
		{
			const desktopUserData = makeTempDir("lh-m0-06b-desk-v09-");
			const desktopData = path.join(desktopUserData, "data");
			const remoteDir = makeTempDir("lh-m0-06b-srv-v09-");

			// Seed v0.9 SQLite desktop profile (keep DB open in WAL mode with live WAL write!)
			insertRawChat(desktopData, { id: "chat_v09_desk", title: "Desktop v0.9 WAL Chat", modifiedAt: "2026-05-04T10:00:00.000Z" });
			insertRawChat(desktopData, { id: "chat_shared", title: "Desktop Older Shared", modifiedAt: "2026-05-01T10:00:00.000Z" });
			createSqliteLearnerStore(desktopData).appendEvidence({
				id: "ev_shared_v09",
				dedupeKey: "shared-v09:1",
				at: "2026-05-01T10:00:00.000Z",
				sourceKind: "quiz",
				subject: "Physics",
				topic: "Optics",
				competencyIds: [],
				promptSummary: "Snell's law",
				original: { outcome: "partial", rung: "R1", missClass: "execution", score: 0.5, verdict: "ok", gradingMethod: "ai_assessment" },
				adjustments: [
					{
						id: "adj_desk_v09",
						at: "2026-05-02T10:00:00.000Z",
						action: "re_evaluate",
						reasonCategory: "misinterpreted",
						actor: "ai_reevaluator",
						isManualOverride: false,
						newAssessment: { outcome: "solved", rung: "R0", missClass: null, score: 1, verdict: "fixed", gradingMethod: "ai_assessment" },
					},
				],
			});
			const attV09 = writeCanonicalAttachment(desktopData, "optics.pdf", Buffer.from("%PDF-1.4 optics", "utf8"));
			fs.mkdirSync(path.join(desktopData, "library", "files"), { recursive: true });
			fs.writeFileSync(path.join(desktopData, "library", "files", "optics.txt"), "optics notes");
			reconcileLibraryCatalog(desktopData);
			// Plant secrets + derived search index that MUST NEVER be uploaded or copied!
			fs.writeFileSync(path.join(desktopData, "auth.json"), '{"secret":true}');
			fs.writeFileSync(path.join(desktopData, "search.db"), "derived-fts");
			assert.ok(fs.existsSync(`${resolveAppDbPath(desktopData)}-wal`), "Desktop DB should have active WAL during migration");
			// M0-07-T5 strictly rejects any `.profile.lock` on the migration source; simulate an offline
			// profile with uncheckpointed WAL frames (lock already released, WAL still present).
			fs.rmSync(path.join(desktopData, ".profile.lock"), { force: true });

			// Seed remote v0.9 server profile with newer shared chat & distinct adjustment on shared evidence!
			insertRawChat(remoteDir, { id: "chat_shared", title: "Server Newer Shared", modifiedAt: "2026-05-08T10:00:00.000Z" });
			createSqliteLearnerStore(remoteDir).appendEvidence({
				id: "ev_shared_v09",
				dedupeKey: "shared-v09:1",
				at: "2026-05-01T10:00:00.000Z",
				sourceKind: "quiz",
				subject: "Physics",
				topic: "Optics",
				competencyIds: [],
				promptSummary: "Snell's law",
				original: { outcome: "partial", rung: "R1", missClass: "execution", score: 0.5, verdict: "ok", gradingMethod: "ai_assessment" },
				adjustments: [
					{
						id: "adj_srv_v09",
						at: "2026-05-01T11:00:00.000Z",
						action: "override",
						reasonCategory: "typo",
						actor: "learner",
						isManualOverride: true,
						newAssessment: { outcome: "partial", rung: "R0", missClass: "careless", score: 0.8, verdict: "srv", gradingMethod: "manual" },
					},
				],
			});

			const summary = localMigrateV2.inspectLocalDataDir(desktopData);
			assert.equal(summary.hasData, true);
			assert.equal(summary.storageFormat, "sqlite");
			assert.equal(summary.counts.chats, 2);
			assert.equal(summary.counts.evidenceEntries, 1);
			assert.equal(summary.counts.attachments, 1);
			assert.equal(summary.counts.libraryFiles, 1);

			const remote = createRemoteServerMock(remoteDir);
			let dialogDetail = "";
			const confirmDialog = {
				showMessageBox: async (_win: unknown, opts: Record<string, unknown>) => {
					dialogDetail = String(opts.detail ?? "");
					return { response: 1 };
				},
			};

			const res = await localMigrateV2.migrateLocalDataToServer({
				dataDir: desktopData,
				userDataDir: desktopUserData,
				serverOrigin: "https://server.example.test",
				dryRun: false,
				partSizeBytes: 4096,
				fetchImpl: remote.fetchImpl,
				dialog: confirmDialog,
			});
			assert.equal(res.ok, true, res.error);
			assert.equal(res.storageFormat, "sqlite");
			assert.ok(dialogDetail.includes("Local chats: 2"));
			assert.equal(res.uploadedAttachments, 1);
			assert.equal(res.skippedAttachments, 0);
			assert.equal(remote.attachmentCalls(), 0, "migration must never pre-upload to /api/attachments");

			// Local safety copy contains verified single-file learnharness.db (no WAL, no secrets, no search.db)
			assert.ok(res.localBackupPath);
			assert.equal(verifyDbIntegrity(path.join(res.localBackupPath!, "learnharness.db")).ok, true);
			assert.equal(fs.existsSync(path.join(res.localBackupPath!, "learnharness.db-wal")), false);
			assert.equal(fs.existsSync(path.join(res.localBackupPath!, "auth.json")), false);
			assert.equal(fs.existsSync(path.join(res.localBackupPath!, "search.db")), false);

			// Multi-part archive carried learnharness.db + attachments + library and ZERO secrets/WAL/search.db
			const importCall = remote.calls.find((c) => c.url === "/api/backups/import");
			const putCalls = remote.calls.filter((c) => c.url === "/api/backups/import/library" && c.method === "PUT");
			assert.ok(putCalls.length > 1, "small partSizeBytes must produce a multi-part upload");
			assert.deepEqual(
				putCalls.map((c) => c.fileId),
				putCalls.map((_, index) => `part_${String(index).padStart(6, "0")}`),
			);
			assert.ok(putCalls.every((c) => (c.partBytes ?? 0) > 0 && (c.partBytes ?? 0) <= 4096));
			assert.equal(importCall?.partCount, putCalls.length);
			assert.match(importCall?.archiveSha256 ?? "", /^[a-f0-9]{64}$/);
			const archivePaths = remote.archivePaths();
			assert.ok(archivePaths.includes("learnharness.db"));
			assert.ok(archivePaths.includes(`attachments/${attV09}/optics.pdf`));
			assert.ok(archivePaths.includes(`attachments/${attV09}.meta.json`));
			assert.ok(archivePaths.includes("library/catalog.json"));
			assert.equal(archivePaths.at(-1), "backup-manifest.json");
			assert.equal(remote.archiveManifest().formatVersion, 2);
			assert.equal(remote.archiveManifest().includesLibrary, true);
			assert.equal(
				archivePaths.some(
					(p) => p.includes("auth.json") || p.endsWith("-wal") || p.endsWith("-shm") || p.includes("search.db"),
				),
				false,
			);
			const archivedDb = remote.archiveEntries().find((entry) => entry.path === "learnharness.db");
			assert.ok(archivedDb);
			assert.deepEqual(
				archivedDb!.bytes,
				fs.readFileSync(path.join(res.localBackupPath!, "learnharness.db")),
				"archive must stream the frozen local safety snapshot",
			);
			assert.equal(remote.calls.some((c) => c.url === "/api/attachments"), false);

			// Remote SQLite server merged cleanly with conflict rules & full adjustment preservation!
			const remoteChats = createSqliteChatStore(remoteDir);
			assert.equal(remoteChats.getChat("chat_v09_desk")?.title, "Desktop v0.9 WAL Chat");
			assert.equal(remoteChats.getChat("chat_shared")?.title, "Server Newer Shared");
			const mergedEv = createSqliteLearnerStore(remoteDir).getEvidence("ev_shared_v09");
			assert.deepEqual(
				mergedEv?.adjustments.map((a) => a.id),
				["adj_srv_v09", "adj_desk_v09"],
			);
			assert.equal(fs.readFileSync(path.join(remoteDir, "attachments", attV09, "optics.pdf"), "utf8"), "%PDF-1.4 optics");
			assert.equal(fs.readFileSync(path.join(remoteDir, "library", "files", "optics.txt"), "utf8"), "optics notes");
			assert.equal(fs.existsSync(path.join(remoteDir, "search.db")), false);

			closeAppDb(desktopData);
			closeAppDb(remoteDir);
		}
	});

	it("aborts on attachment integrity failure without pre-uploading or committing the archive transfer", async () => {
		const userDataDir = makeTempDir("lh-m0-06b-badatt-");
		const dataDir = path.join(userDataDir, "data");
		const attachmentId = "a".repeat(64);
		const bytes = Buffer.from("%PDF corrupt attachment", "utf8");
		fs.mkdirSync(path.join(dataDir, "attachments", attachmentId), { recursive: true });
		fs.writeFileSync(path.join(dataDir, "attachments", attachmentId, "corrupt.pdf"), bytes);
		fs.writeFileSync(
			path.join(dataDir, "attachments", `${attachmentId}.meta.json`),
			JSON.stringify({
				id: attachmentId,
				filename: "corrupt.pdf",
				mimeType: "application/pdf",
				sizeBytes: bytes.length,
				createdAt: "2026-05-01T10:00:00.000Z",
			}),
			"utf8",
		);

		const calls: Array<{ method: string; url: string }> = [];
		const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			calls.push({ method: init?.method ?? "GET", url: url.pathname });
			if (url.pathname === "/api/auth/session") {
				return new Response(JSON.stringify({ authRequired: false, authenticated: true }), { status: 200 });
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		}) as unknown as typeof fetch;

		const res = await localMigrateV2.migrateLocalDataToServer({
			dataDir,
			userDataDir,
			serverOrigin: "https://server.example.test",
			dryRun: true,
			fetchImpl,
		});
		assert.equal(res.ok, false);
		assert.match(res.error ?? "", /attachment integrity/i);
		assert.equal(calls.some((call) => call.url === "/api/attachments"), false);
		assert.equal(calls.some((call) => call.url === "/api/backups/import"), false);
	});

	it("aborts on a Cloudflare Access redirect during archive part upload and cleans up the transfer", async () => {
		const userDataDir = makeTempDir("lh-m0-06b-cf-redirect-");
		const dataDir = path.join(userDataDir, "data");
		fs.mkdirSync(dataDir, { recursive: true });
		fs.writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ version: 1 }), "utf8");

		const calls: Array<{ method: string; url: string }> = [];
		const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			const method = init?.method ?? "GET";
			calls.push({ method, url: url.pathname });
			if (url.pathname === "/api/auth/session") {
				return new Response(JSON.stringify({ authRequired: false, authenticated: true }), { status: 200 });
			}
			if (url.pathname === "/api/backups/import/library" && method === "PUT") {
				return {
					ok: false,
					status: 302,
					url: "https://team.cloudflareaccess.com/cdn-cgi/access/login",
					json: async () => ({}),
				} as unknown as Response;
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		}) as unknown as typeof fetch;

		const res = await localMigrateV2.migrateLocalDataToServer({
			dataDir,
			userDataDir,
			serverOrigin: "https://server.example.test",
			dryRun: true,
			fetchImpl,
		});
		assert.equal(res.ok, false);
		assert.match(res.error ?? "", /Cloudflare Access/i);
		assert.equal(calls.some((call) => call.url === "/api/backups/import"), false);
		assert.ok(calls.some((call) => call.method === "DELETE"), "aborted upload must clean up the transfer");
	});

	it("returns a hard error when the server rejects the committed archive", async () => {
		const userDataDir = makeTempDir("lh-m0-06b-import-reject-");
		const dataDir = path.join(userDataDir, "data");
		fs.mkdirSync(dataDir, { recursive: true });
		fs.writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ version: 1 }), "utf8");

		const calls: Array<{ method: string; url: string }> = [];
		const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			const method = init?.method ?? "GET";
			calls.push({ method, url: url.pathname });
			if (url.pathname === "/api/auth/session") {
				return new Response(JSON.stringify({ authRequired: false, authenticated: true }), { status: 200 });
			}
			if (url.pathname === "/api/backups/import" && method === "POST") {
				return new Response(JSON.stringify({ error: "Backup attachment integrity check failed: missing file." }), {
					status: 400,
				});
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		}) as unknown as typeof fetch;

		const res = await localMigrateV2.migrateLocalDataToServer({
			dataDir,
			userDataDir,
			serverOrigin: "https://server.example.test",
			dryRun: true,
			fetchImpl,
		});
		assert.equal(res.ok, false);
		assert.match(res.error ?? "", /Backup attachment integrity check failed/);
		assert.equal(calls.some((call) => call.url === "/api/attachments"), false);
		assert.ok(calls.some((call) => call.method === "DELETE"), "failed import must clean up the transfer");
	});

	it("rejects invalid partSizeBytes before any network call", async () => {
		const userDataDir = makeTempDir("lh-m0-06b-part-size-");
		const dataDir = path.join(userDataDir, "data");
		fs.mkdirSync(dataDir, { recursive: true });
		fs.writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ version: 1 }), "utf8");
		const calls: Array<{ method: string; url: string }> = [];
		const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
			calls.push({ method: init?.method ?? "GET", url: new URL(String(input)).pathname });
			return new Response(JSON.stringify({ authRequired: false, authenticated: true }), { status: 200 });
		}) as unknown as typeof fetch;

		for (const partSizeBytes of [0, 25 * 1024 * 1024 + 1, 1.5]) {
			const res = await localMigrateV2.migrateLocalDataToServer({
				dataDir,
				userDataDir,
				serverOrigin: "https://server.example.test",
				dryRun: true,
				partSizeBytes,
				fetchImpl,
			});
			assert.equal(res.ok, false);
			assert.match(res.error ?? "", /part size/i);
		}
		assert.equal(calls.length, 0);
	});
});

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of createdDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
