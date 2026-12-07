import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import type { MockExamSimulation } from "../src/core/contracts/exam-sim.ts";
import type { LearningGoal } from "../src/core/contracts/goals.ts";
import type { CompetencyRecord, EvidenceEntry } from "../src/core/contracts/learner.ts";
import { packTarGz, unpackTarGz } from "../src/server/backup-archive.ts";

// Isolate LH_DATA_DIR BEFORE dynamically importing config / stores so real profiles are never touched.
const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-06a-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;

const { BackupConflictError, createBackupSnapshot: createLegacyV1BackupSnapshot } = await import(
	"../src/server/backups.ts"
);
const { reconcileLibraryCatalog } = await import("../src/server/library.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");

const { closeAllAppDbs, closeAppDb, getAppDb, resolveAppDbPath, verifyDbIntegrity, withAppTransaction } = await import(
	"../src/store/sqlite/db.ts"
);
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { createSqliteJobStore } = await import("../src/store/sqlite/jobs.ts");
const { createSqliteLearnerStore, enqueueSqliteLearnerWork } = await import("../src/store/sqlite/learner.ts");
const { createSqliteActivityIndexStore } = await import("../src/store/sqlite/activity-index.ts");
const { createSqliteGoalsStore, enqueueSqliteGoalWork } = await import("../src/store/sqlite/goals.ts");
const { createSqliteExamSimStore } = await import("../src/store/sqlite/exam-sim.ts");
const { LegacyMigrationError } = await import("../src/store/sqlite/migrate-legacy.ts");

const {
	BACKUP_ARCHIVE_FORMAT_VERSION_V2,
	createBackupSnapshotV2Async,
	recoverInterruptedBackupRestoreV2,
	restoreBackupSnapshotV2Async,
	restoreFromArchiveSourceV2Async,
} = await import("../src/server/backups-v2.ts");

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

function writeAttachment(dataDir: string, filename: string, content: Buffer, mimeType = "application/pdf"): { id: string; relPath: string } {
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
	return { id, relPath: `attachments/${id}/${filename}` };
}

function makeGoalFixture(id: string, title: string, attachmentId: string, libraryFileId?: string): LearningGoal {
	return {
		id,
		kind: "exam",
		title,
		subject: "Physics",
		examDate: "2026-07-10",
		status: "active",
		materials: [
			{
				attachmentId,
				filename: `${id}.pdf`,
				addedAt: "2026-05-01T10:00:00.000Z",
				pageCount: 2,
				textPages: 2,
				scannedPages: 0,
				annotatedPages: 0,
				emptyPages: 0,
				unreadablePages: 0,
				warnings: [],
			},
		],
		...(libraryFileId
			? { libraryRefs: [{ kind: "file" as const, id: libraryFileId, labelSnapshot: "ch1.txt" }] }
			: {}),
		scopeContract: {
			summary: `Scope for ${title}`,
			includedTopics: ["Mechanics"],
			excludedTopics: [],
			permittedAids: [],
			sourceAnchors: [{ topic: "Mechanics", attachmentId, filename: `${id}.pdf` }],
		},
		modules: [{ id: "m1", title: "Module 1", order: 1 }],
		nodes: [
			{
				id: "node_1",
				moduleId: "m1",
				title: "Newton Laws",
				description: "Apply F=ma",
				operators: ["derive"],
				prerequisites: [],
				competencyIds: ["comp_1"],
				estimatedMinutes: 20,
			},
		],
		architectRounds: [],
		advisoryPivots: [],
		linkedSessionIds: [],
		linkedExamSimIds: [],
		createdAt: "2026-05-01T10:00:00.000Z",
		updatedAt: "2026-05-01T10:00:00.000Z",
	};
}

function makeExamSimFixture(id: string, goalId: string, gnAttachmentId: string, title: string): MockExamSimulation {
	return {
		id,
		title,
		subject: "Physics",
		goalId,
		sourceMode: "goal_scope",
		status: "graded",
		durationMinutes: 60,
		permittedAids: [],
		instructions: "Show work.",
		tasks: [
			{
				id: "t1",
				number: 1,
				title: "Kinematics",
				prompt: "Find acceleration.",
				maxPoints: 10,
				estimatedMinutes: 30,
				operators: ["compute"],
				competencyIds: ["comp_1"],
			},
		],
		answers: {},
		goodNotesUpload: {
			attachmentId: gnAttachmentId,
			filename: "gn.pdf",
			uploadedAt: "2026-05-01T10:30:00.000Z",
			pageCount: 1,
			warnings: [],
			pages: [{ page: 1, taskIds: ["t1"], classification: "empty" }],
		},
		submittedAt: "2026-05-01T11:00:00.000Z",
		elapsedSeconds: 1500,
		grading: {
			gradedAt: "2026-05-01T11:05:00.000Z",
			model: "openai:gpt-4.1",
			totalMaxPoints: 10,
			totalAwardedPoints: 8,
			provisionalRatio: 0.8,
			needsReviewCount: 0, // effectiveNeedsReviewCount MUST be 1 due to unresolved empty GoodNotes page!
			overallFeedback: "Good.",
			taskResults: [
				{
					taskId: "t1",
					maxPoints: 10,
					awardedPoints: 8,
					errorSplit: { conceptual: 0, execution: 2, careless: 0, omitted: 0 },
					needsReview: false,
					criteria: [],
					summaryFeedback: "Solid.",
					clarifications: [],
				},
			],
		},
		createdAt: "2026-05-01T10:00:00.000Z",
		updatedAt: "2026-05-01T11:05:00.000Z",
	};
}

interface SeededV2Profile {
	chatId: string;
	jobId: string;
	goalId: string;
	simId: string;
	goalAttachmentId: string;
	gnAttachmentId: string;
	libraryFileId: string;
	snapshotId: string;
}

function seedSqliteProfile(dataDir: string, marker: string): SeededV2Profile {
	fs.mkdirSync(dataDir, { recursive: true });
	ensureProfileBootstrapped(dataDir);

	// File-based managed domains
	fs.writeFileSync(
		path.join(dataDir, "settings.json"),
		JSON.stringify({ version: 1, general: { startPage: "dashboard" }, appearance: { accent: marker } }, null, "\t"),
		"utf8",
	);
	fs.writeFileSync(path.join(dataDir, "plugins-state.json"), JSON.stringify({ flashcards: { enabled: true } }), "utf8");
	fs.mkdirSync(path.join(dataDir, "graph"), { recursive: true });
	fs.writeFileSync(path.join(dataDir, "graph", "nodes.jsonl"), `${JSON.stringify({ id: `n_${marker}`, label: marker })}\n`, "utf8");
	fs.writeFileSync(path.join(dataDir, "graph", "chains.jsonl"), `${JSON.stringify({ id: `c_${marker}`, nodes: [`n_${marker}`] })}\n`, "utf8");
	fs.mkdirSync(path.join(dataDir, "prompts"), { recursive: true });
	fs.writeFileSync(path.join(dataDir, "prompts", "system-prompt.md"), `# Prompt ${marker}\n`, "utf8");
	fs.mkdirSync(path.join(dataDir, "themes"), { recursive: true });
	fs.writeFileSync(path.join(dataDir, "themes", "custom.json"), JSON.stringify({ name: `Theme ${marker}` }), "utf8");
	fs.mkdirSync(path.join(dataDir, "core-plugin-data", "flashcards"), { recursive: true });
	fs.writeFileSync(
		path.join(dataDir, "core-plugin-data", "flashcards", "flashcards.json"),
		JSON.stringify({ version: 1, decks: [{ id: "d1", propositionIds: ["p1"] }], propositions: { p1: { cues: [{ id: "q1" }] } } }),
		"utf8",
	);

	// Content-addressed attachments + Study Library
	const goalAtt = writeAttachment(dataDir, `goal-${marker}.pdf`, Buffer.from(`%PDF-1.4 goal-${marker}`, "utf8"));
	const gnAtt = writeAttachment(dataDir, `gn-${marker}.pdf`, Buffer.from(`%PDF-1.4 gn-${marker}`, "utf8"));

	const libFilesDir = path.join(dataDir, "library", "files", "notes");
	fs.mkdirSync(libFilesDir, { recursive: true });
	fs.writeFileSync(path.join(libFilesDir, "ch1.txt"), `Library content ${marker}`, "utf8");
	const catalog = reconcileLibraryCatalog(dataDir);
	const libFile = catalog.entries.find((e) => e.kind === "file" && e.relPath === "notes/ch1.txt");
	assert.ok(libFile, "library file entry must exist after reconcile");

	// SQLite domains
	const chatStore = createSqliteChatStore(dataDir);
	const jobStore = createSqliteJobStore(dataDir);
	const learnerStore = createSqliteLearnerStore(dataDir);
	const activityStore = createSqliteActivityIndexStore(dataDir);
	const goalsStore = createSqliteGoalsStore(dataDir);
	const examSimStore = createSqliteExamSimStore(dataDir);

	const goalId = `goal_${marker}`;
	const simId = `sim_${marker}`;

	const chat = chatStore.createChat(`Session ${marker}`, undefined, {
		goalId,
		roadmapNodeId: "node_1",
		subject: "Physics",
		topic: "Kinematics",
	});
	const snapBytes = Buffer.from(`png-bytes-${marker}`, "utf8");
	const snapshotId = sha256Hex(snapBytes);
	chatStore.saveImageSnapshot(chat.id, snapshotId, {
		mimeType: "image/png",
		data: snapBytes.toString("base64"),
		width: 320,
		height: 200,
	});

	const job = jobStore.createJob({
		kind: "research",
		chatId: chat.id,
		toolCallId: `tc_${marker}`,
		activity: `done-${marker}`,
	});
	jobStore.updateJob(job.id, { status: "done", activity: `finished-${marker}` });

	const comp: CompetencyRecord = {
		id: "comp_1",
		subject: "Physics",
		topic: "Kinematics",
		title: `Kinematics ${marker}`,
		aliases: [],
		goalIds: [goalId],
		roadmapNodeIds: ["node_1"],
		createdAt: "2026-05-01T10:00:00.000Z",
		updatedAt: "2026-05-01T10:00:00.000Z",
	};
	learnerStore.upsertCompetency(comp);

	const ev: EvidenceEntry = {
		id: `ev_${marker}`,
		dedupeKey: `chat:${chat.id}:m1`,
		at: "2026-05-01T10:05:00.000Z",
		sourceKind: "quiz",
		chatId: chat.id,
		goalId,
		roadmapNodeId: "node_1",
		subject: "Physics",
		topic: "Kinematics",
		competencyIds: ["comp_1"],
		promptSummary: `Prompt ${marker}`,
		original: {
			outcome: "solved",
			rung: "R0",
			missClass: null,
			score: 1,
			verdict: `Correct ${marker}`,
			gradingMethod: "ai_assessment",
		},
		adjustments: [],
	};
	learnerStore.appendEvidence(ev);
	learnerStore.writeCuratorState({ lastRunAt: "2026-05-01T12:00:00.000Z", lastStatus: "ok" });

	activityStore.writeIndex({
		version: 1,
		rebuiltAt: "2026-05-01T12:00:00.000Z",
		updatedAt: "2026-05-01T12:00:00.000Z",
		sessionWatermarks: {},
		examSimWatermarks: {},
		days: {
			"2026-05-01": {
				date: "2026-05-01",
				focusedMinutes: 30,
				turns: 4,
				practiceSolved: 2,
				practiceAttempts: 2,
				flashcardReviews: 1,
				examSimMinutes: 0,
				bySubjectMinutes: { Physics: 30 },
				sessionIds: [chat.id],
			},
		},
		weekdayMinutes: [0, 0, 0, 0, 30, 0, 0],
		hourMinutes: Array.from({ length: 24 }, () => 0),
	});

	const goal = makeGoalFixture(goalId, `Goal ${marker}`, goalAtt.id, libFile.id);
	goal.linkedSessionIds = [chat.id];
	goal.linkedExamSimIds = [simId];
	goalsStore.saveGoal(goal);

	examSimStore.saveSimulation(makeExamSimFixture(simId, goalId, gnAtt.id, `Sim ${marker}`));

	return {
		chatId: chat.id,
		jobId: job.id,
		goalId,
		simId,
		goalAttachmentId: goalAtt.id,
		gnAttachmentId: gnAtt.id,
		libraryFileId: libFile.id,
		snapshotId,
	};
}

describe("M0-06a: v2 SQLite backup export, streaming replace-restore, v0.8 import, and crash recovery", () => {
	it("round-trips DB and referenced files consistently even under concurrent cross-process & queued writes during export", async () => {
		const sourceDir = makeTempDir("lh-m0-06a-concurrent-src-");
		const targetDir = makeTempDir("lh-m0-06a-concurrent-dst-");
		const seeded = seedSqliteProfile(sourceDir, "base");

		// Spawn a real concurrent writer process hammering learnharness.db + attachments/
		// Each iteration writes an immutable attachment FIRST, then atomically commits a paired
		// Chat + Evidence + evidence_competencies + Goal referencing that attachment.
		const writerCode = `
			import fs from "node:fs";
			import path from "node:path";
			import { createHash } from "node:crypto";
			import { DatabaseSync } from "node:sqlite";

			const dir = process.env.TARGET_DIR;
			const db = new DatabaseSync(path.join(dir, "learnharness.db"));
			db.exec("PRAGMA busy_timeout = 5000;");
			db.exec("PRAGMA foreign_keys = ON;");

			for (let i = 0; i < 40; i++) {
				const body = Buffer.from("concurrent-attachment-" + i, "utf8");
				const attId = createHash("sha256").update(body).digest("hex");
				const attRoot = path.join(dir, "attachments");
				const attDir = path.join(attRoot, attId);
				fs.mkdirSync(attDir, { recursive: true });
				const filename = "cw_" + i + ".pdf";
				const tmpBin = path.join(attDir, filename + ".tmp-" + i);
				fs.writeFileSync(tmpBin, body);
				fs.renameSync(tmpBin, path.join(attDir, filename));
				const tmpMeta = path.join(attRoot, attId + ".meta.json.tmp-" + i);
				fs.writeFileSync(tmpMeta, JSON.stringify({
					id: attId, filename, mimeType: "application/pdf", sizeBytes: body.length, createdAt: "2026-05-02T00:00:00.000Z"
				}));
				fs.renameSync(tmpMeta, path.join(attRoot, attId + ".meta.json"));

				const chatId = "chat_cw_" + i;
				const evId = "ev_cw_" + i;
				const goalId = "goal_cw_" + i;
				const now = "2026-05-02T00:00:" + String(i).padStart(2, "0") + ".000Z";

				db.exec("BEGIN IMMEDIATE;");
				try {
					db.prepare(
						"INSERT INTO chats (id, version, title, kind, auto_title_pending, created_at, updated_at, modified_at, message_count, phase, pending_question, pending_problem, goal_id) VALUES (?, 2, ?, 'teach', 0, ?, ?, ?, 0, 'probe', 0, 0, ?)"
					).run(chatId, "CW Chat " + i, now, now, now, goalId);
					db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, '[]')").run(chatId);
					const evPayload = {
						id: evId, dedupeKey: "cw:" + i, at: now, sourceKind: "quiz", chatId, goalId,
						subject: "Physics", topic: "CW", competencyIds: ["comp_1"], promptSummary: "CW " + i,
						original: { outcome: "solved", rung: "R0", missClass: null, score: 1, verdict: "ok", gradingMethod: "ai_assessment" },
						adjustments: []
					};
					db.prepare(
						"INSERT INTO evidence (id, dedupe_key, at, source_kind, chat_id, goal_id, subject, payload_json) VALUES (?, ?, ?, 'quiz', ?, ?, 'Physics', ?)"
					).run(evId, "cw:" + i, now, chatId, goalId, JSON.stringify(evPayload));
					db.prepare("INSERT INTO evidence_competencies (evidence_id, competency_id) VALUES (?, 'comp_1')").run(evId);
					const goalPayload = {
						id: goalId, kind: "learning_goal", title: "CW Goal " + i, subject: "Physics", status: "active",
						materials: [{ attachmentId: attId, filename, addedAt: now, pageCount: 1, textPages: 1, scannedPages: 0, annotatedPages: 0, emptyPages: 0, unreadablePages: 0, warnings: [] }],
						scopeContract: { summary: "cw", includedTopics: [], excludedTopics: [], permittedAids: [], sourceAnchors: [] },
						modules: [], nodes: [], architectRounds: [], advisoryPivots: [], linkedSessionIds: [chatId], linkedExamSimIds: [],
						createdAt: now, updatedAt: now
					};
					db.prepare(
						"INSERT INTO goals (id, kind, status, subject, exam_date, updated_at, payload_json) VALUES (?, 'learning_goal', 'active', 'Physics', NULL, ?, ?)"
					).run(goalId, now, JSON.stringify(goalPayload));
					db.exec("COMMIT;");
				} catch (err) {
					db.exec("ROLLBACK;");
					throw err;
				}
				if (i === 5) process.stdout.write("READY\\n");
				await new Promise((r) => setTimeout(r, 8));
			}
			db.close();
		`;

		const child = spawn(process.execPath, ["--input-type=module", "-e", writerCode], {
			env: { ...process.env, TARGET_DIR: sourceDir },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let childStderr = "";
		child.stderr.on("data", (d) => {
			childStderr += d.toString();
		});

		await new Promise<void>((resolve, reject) => {
			child.stdout.on("data", (d) => {
				if (d.toString().includes("READY")) resolve();
			});
			child.on("error", reject);
			child.on("exit", (code) => {
				if (code !== 0) reject(new Error(`Writer exited early with ${code}: ${childStderr}`));
			});
		});

		// Also fire in-process queued writes concurrently while exporting!
		const learnerStore = createSqliteLearnerStore(sourceDir);
		const goalsStore = createSqliteGoalsStore(sourceDir);
		const queuedWrite1 = enqueueSqliteLearnerWork(async () => {
			await new Promise((r) => setTimeout(r, 15));
			learnerStore.upsertCompetency({
				id: "comp_queued",
				subject: "Physics",
				topic: "Queued",
				title: "Queued Competency",
				aliases: [],
				goalIds: [],
				roadmapNodeIds: [],
				createdAt: "2026-05-02T01:00:00.000Z",
				updatedAt: "2026-05-02T01:00:00.000Z",
			});
		});
		const queuedWrite2 = enqueueSqliteGoalWork(async () => {
			await new Promise((r) => setTimeout(r, 10));
			goalsStore.saveGoal(makeGoalFixture("goal_queued", "Queued Goal", seeded.goalAttachmentId));
		});

		const [meta] = await Promise.all([
			createBackupSnapshotV2Async({ dataDir: sourceDir, reason: "manual", label: "concurrent-test", includeLibrary: true }),
			queuedWrite1,
			queuedWrite2,
		]);

		const childExitCode = await new Promise<number | null>((resolve) => child.on("exit", resolve));
		assert.equal(childExitCode, 0, `Concurrent writer failed: ${childStderr}`);

		// Restore the v2 archive into an isolated fresh targetDir
		const archivePath = path.join(sourceDir, ".backups", `${meta.id}.tar.gz`);
		const preview = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir,
			mode: "replace",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		assert.equal(preview.dryRun, false);
		assert.equal(preview.mode, "replace");

		// Verify DB integrity + foreign keys
		const targetDbPath = resolveAppDbPath(targetDir);
		assert.equal(verifyDbIntegrity(targetDbPath).ok, true);
		ensureProfileBootstrapped(targetDir);
		const db = getAppDb(targetDir);
		assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);

		// Verify baseline records + referenced files survived 100% intact
		const dstChats = createSqliteChatStore(targetDir);
		const dstJobs = createSqliteJobStore(targetDir);
		const dstLearner = createSqliteLearnerStore(targetDir);
		const dstActivity = createSqliteActivityIndexStore(targetDir);
		const dstGoals = createSqliteGoalsStore(targetDir);
		const dstExamSim = createSqliteExamSimStore(targetDir);

		const restoredBaseChat = dstChats.getChat(seeded.chatId);
		assert.ok(restoredBaseChat);
		assert.equal(restoredBaseChat.title, "Session base");
		assert.ok(restoredBaseChat.imageSnapshots?.[seeded.snapshotId]);
		assert.equal(dstJobs.getJob(seeded.jobId)?.status, "done");
		assert.equal(dstLearner.getCompetency("comp_1")?.title, "Kinematics base");
		assert.equal(dstLearner.getEvidence("ev_base")?.original.outcome, "solved");
		assert.equal(dstActivity.readIndex()?.days["2026-05-01"]?.focusedMinutes, 30);
		assert.equal(dstExamSim.listSimulations()[0]?.needsReviewCount, 1);

		// Referenced files intact
		assert.equal(
			fs.readFileSync(path.join(targetDir, "attachments", seeded.goalAttachmentId, "goal-base.pdf"), "utf8"),
			"%PDF-1.4 goal-base",
		);
		assert.equal(
			fs.readFileSync(path.join(targetDir, "attachments", seeded.gnAttachmentId, "gn-base.pdf"), "utf8"),
			"%PDF-1.4 gn-base",
		);
		assert.equal(fs.readFileSync(path.join(targetDir, "library", "files", "notes", "ch1.txt"), "utf8"), "Library content base");
		assert.equal(fs.readFileSync(path.join(targetDir, "prompts", "system-prompt.md"), "utf8"), "# Prompt base\n");
		assert.ok(fs.existsSync(path.join(targetDir, "core-plugin-data", "flashcards", "flashcards.json")));

		// Verify EVERY concurrently-written batch present in the snapshot is 100% atomic (Chat + Evidence + Goal + Attachment file!)
		const cwChats = dstChats.listChats().filter((c) => c.id.startsWith("chat_cw_"));
		assert.ok(cwChats.length >= 5, `Expected at least 5 concurrent batches in snapshot, got ${cwChats.length}`);
		for (const c of cwChats) {
			const idx = c.id.slice("chat_cw_".length);
			const ev = dstLearner.getEvidence(`ev_cw_${idx}`);
			const goal = dstGoals.getGoal(`goal_cw_${idx}`);
			assert.ok(ev, `Missing paired evidence for ${c.id} -> torn transaction!`);
			assert.ok(goal, `Missing paired goal for ${c.id} -> torn transaction!`);
			const attId = goal.materials[0]?.attachmentId;
			assert.ok(attId);
			const attPath = path.join(targetDir, "attachments", attId, `cw_${idx}.pdf`);
			assert.ok(fs.existsSync(attPath), `Dangling attachment reference ${attId} for ${goal.id}!`);
			assert.equal(sha256Hex(fs.readFileSync(attPath)), attId);
		}
		// Reverse check: no cw goal exists without its paired cw chat
		for (const g of dstGoals.listGoals().filter((x) => x.id.startsWith("goal_cw_"))) {
			const idx = g.id.slice("goal_cw_".length);
			assert.ok(dstChats.getChat(`chat_cw_${idx}`), `Goal ${g.id} missing paired chat -> torn transaction!`);
		}

		closeAppDb(sourceDir);
		closeAppDb(targetDir);
	});

	it("excludes all secrets, WAL/SHM/journal sidecars, derived search indexes, and legacy JSON dirs from v2 archives", async () => {
		const dir = makeTempDir("lh-m0-06a-exclusions-");
		const seeded = seedSqliteProfile(dir, "clean");

		// Keep learnharness.db open with fresh WAL writes so -wal and -shm exist on disk right now!
		const chatStore = createSqliteChatStore(dir);
		const walChat = chatStore.createChat("Fresh WAL Write");
		assert.ok(fs.existsSync(`${resolveAppDbPath(dir)}-wal`), "WAL file should exist while DB is open in WAL mode");

		// Plant secrets, SQLite sidecars/temp files, derived search indexes, caches, and stale legacy JSON dirs
		fs.writeFileSync(path.join(dir, "auth.json"), '{"OPENAI_API_KEY":"sk-secret"}');
		fs.writeFileSync(path.join(dir, "user-auth.json"), '{"token":"secret"}');
		fs.writeFileSync(path.join(dir, "user-auth.json.bak"), '{"token":"secret2"}');
		fs.writeFileSync(path.join(dir, "google-credentials.json"), '{"private_key":"secret3"}');
		fs.writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
		fs.writeFileSync(path.join(dir, ".env.local"), "SECRET=2\n");
		fs.writeFileSync(path.join(dir, "learnharness.db.migrating"), "temp-db");
		fs.writeFileSync(path.join(dir, "search.db"), "derived-fts");
		fs.writeFileSync(path.join(dir, "search.db-wal"), "derived-fts-wal");
		fs.writeFileSync(path.join(dir, "search.db-shm"), "derived-fts-shm");
		fs.writeFileSync(path.join(dir, "library-search.db"), "derived-lib-fts");
		fs.mkdirSync(path.join(dir, "library", ".meta"), { recursive: true });
		fs.writeFileSync(path.join(dir, "library", ".meta", "extracted.json"), '{"cached":true}');
		fs.writeFileSync(path.join(dir, "library", "search.db"), "derived-lib-search");
		fs.writeFileSync(
			path.join(dir, "attachments", seeded.goalAttachmentId, "goal-clean.pdf.extracted.json"),
			'{"cachedText":"skip me"}',
		);
		fs.mkdirSync(path.join(dir, "debug"), { recursive: true });
		fs.writeFileSync(path.join(dir, "debug", "events.jsonl"), '{"debug":true}\n');
		// Stale legacy v0.8 directories left over from earlier migration
		fs.mkdirSync(path.join(dir, "chats"), { recursive: true });
		fs.writeFileSync(path.join(dir, "chats", "stale-v08.json"), '{"id":"stale-v08"}');
		fs.mkdirSync(path.join(dir, "learner"), { recursive: true });
		fs.writeFileSync(path.join(dir, "learner", "evidence.jsonl"), '{"stale":true}\n');
		fs.writeFileSync(path.join(dir, "activity-index.json"), '{"version":1,"stale":true}');

		const meta = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual", includeLibrary: true });
		const archiveBytes = fs.readFileSync(path.join(dir, ".backups", `${meta.id}.tar.gz`));
		const entries = unpackTarGz(archiveBytes);
		const paths = entries.map((e) => e.path);

		const manifestEntry = entries.find((e) => e.path === "backup-manifest.json");
		assert.ok(manifestEntry);
		const manifest = JSON.parse(manifestEntry.bytes.toString("utf8")) as { formatVersion: number };
		assert.equal(manifest.formatVersion, BACKUP_ARCHIVE_FORMAT_VERSION_V2);

		assert.ok(paths.includes("learnharness.db"), "learnharness.db must be in v2 archive");
		assert.ok(paths.includes("settings.json"));
		assert.ok(paths.includes("library/catalog.json"));

		// Verify NONE of the forbidden files entered the archive
		for (const p of paths) {
			assert.equal(/(^|\/)(auth\.json|user-auth\.json.*|.*-credentials\.json.*|\.env(\..*)?)$/i.test(p), false, `Secret leaked: ${p}`);
			assert.equal(/(-wal|-shm|-journal|\.migrating)$/i.test(p), false, `SQLite sidecar leaked: ${p}`);
			assert.equal(/(^|\/)(search\.db|library-search\.db|.*-search\.db|.*\.fts\.db|search-index\..*)$/i.test(p), false, `Derived search index leaked: ${p}`);
			assert.equal(p.startsWith("library/.meta/"), false, `Library cache leaked: ${p}`);
			assert.equal(p.endsWith(".extracted.json"), false, `Extracted cache leaked: ${p}`);
			assert.equal(p.startsWith("debug/"), false, `Debug file leaked: ${p}`);
			assert.equal(/^(chats|jobs|learner|goals|exams-sim)\//.test(p), false, `Stale legacy JSON dir leaked into v2 archive: ${p}`);
			assert.notEqual(p, "activity-index.json", "Stale legacy activity-index.json leaked into v2 archive");
		}

		// Verify the snapshotted learnharness.db inside the archive actually captured the uncheckpointed WAL write!
		const checkDir = makeTempDir("lh-m0-06a-walcheck-");
		const extractedDbPath = path.join(checkDir, "learnharness.db");
		const dbEntry = entries.find((e) => e.path === "learnharness.db")!;
		fs.writeFileSync(extractedDbPath, dbEntry.bytes);
		assert.equal(verifyDbIntegrity(extractedDbPath).ok, true);
		const probe = new DatabaseSync(extractedDbPath, { readOnly: true });
		try {
			const row = probe.prepare("SELECT title FROM chats WHERE id = ?").get(walChat.id) as { title?: string } | undefined;
			assert.equal(row?.title, "Fresh WAL Write");
		} finally {
			probe.close();
		}

		// Also verify restore refuses/skips injected secrets, WAL sidecars, and derived search.db from an untrusted archive
		const poisonedEntries = [
			...entries.filter((e) => e.path !== "backup-manifest.json"),
			{ path: "auth.json", bytes: Buffer.from('{"injected":true}') },
			{ path: "learnharness.db-wal", bytes: Buffer.from("corrupt-wal") },
			{ path: "search.db", bytes: Buffer.from("injected-search-index") },
		];
		const poisonedArchive = packTarGz(poisonedEntries);
		const cleanTarget = makeTempDir("lh-m0-06a-poison-dst-");
		const res = await restoreFromArchiveSourceV2Async({
			source: poisonedArchive,
			targetDir: cleanTarget,
			mode: "replace",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		assert.ok(res.warnings.some((w) => w.includes("auth.json")));
		assert.ok(res.warnings.some((w) => w.includes("learnharness.db-wal")));
		assert.ok(res.warnings.some((w) => w.includes("search.db")));
		assert.equal(fs.existsSync(path.join(cleanTarget, "auth.json")), false);
		assert.equal(fs.existsSync(path.join(cleanTarget, "learnharness.db-wal")), false);
		assert.equal(fs.existsSync(path.join(cleanTarget, "search.db")), false);
		assert.equal(verifyDbIntegrity(resolveAppDbPath(cleanTarget)).ok, true);

		closeAppDb(dir);
		closeAppDb(cleanTarget);
	});

	it("imports a real v0.8 (v1) backup archive via Replace-Restore using the M0-05 importer and rejects corrupt v0.8 archives safely", async () => {
		// 1. Build a real v0.8 legacy JSON profile and pack it with the existing v1 createBackupSnapshot
		const legacyDir = makeTempDir("lh-m0-06a-v08-src-");
		fs.mkdirSync(path.join(legacyDir, "chats"), { recursive: true });
		fs.writeFileSync(
			path.join(legacyDir, "chats", "chat_v08_1.json"),
			JSON.stringify({
				id: "chat_v08_1",
				version: 2,
				title: "Legacy v0.8 Chat",
				createdAt: "2026-04-01T10:00:00.000Z",
				updatedAt: "2026-04-01T10:15:00.000Z",
				modifiedAt: "2026-04-01T10:15:00.000Z",
				messages: [],
				learningContext: { goalId: "goal_v08_1", subject: "Chemistry", topic: "Bonds" },
			}),
		);
		fs.mkdirSync(path.join(legacyDir, "jobs"), { recursive: true });
		fs.writeFileSync(
			path.join(legacyDir, "jobs", "job_v08_1.json"),
			JSON.stringify({
				id: "job_v08_1",
				kind: "research",
				chatId: "chat_v08_1",
				toolCallId: "tc_v08",
				status: "done",
				activity: "complete",
				createdAt: "2026-04-01T10:05:00.000Z",
				updatedAt: "2026-04-01T10:06:00.000Z",
			}),
		);
		fs.mkdirSync(path.join(legacyDir, "learner"), { recursive: true });
		fs.writeFileSync(
			path.join(legacyDir, "learner", "competencies.json"),
			JSON.stringify([
				{
					id: "comp_chem",
					subject: "Chemistry",
					topic: "Bonds",
					title: "Covalent vs Ionic",
					aliases: [],
					goalIds: ["goal_v08_1"],
					roadmapNodeIds: [],
					createdAt: "2026-04-01T10:00:00.000Z",
					updatedAt: "2026-04-01T10:00:00.000Z",
				},
			]),
		);
		fs.writeFileSync(
			path.join(legacyDir, "learner", "evidence.jsonl"),
			`${JSON.stringify({
				id: "ev_v08_1",
				dedupeKey: "v08:chat_v08_1:1",
				at: "2026-04-01T10:10:00.000Z",
				sourceKind: "quiz",
				chatId: "chat_v08_1",
				goalId: "goal_v08_1",
				subject: "Chemistry",
				topic: "Bonds",
				competencyIds: ["comp_chem"],
				promptSummary: "Explain ionic bonds",
				original: { outcome: "solved", rung: "R0", missClass: null, score: 1, verdict: "Clear", gradingMethod: "ai_assessment" },
				adjustments: [],
			})}\n`,
		);
		const v08Att = writeAttachment(legacyDir, "chem.pdf", Buffer.from("%PDF-1.4 chem", "utf8"));
		fs.mkdirSync(path.join(legacyDir, "goals"), { recursive: true });
		fs.writeFileSync(
			path.join(legacyDir, "goals", "goal_v08_1.json"),
			JSON.stringify(makeGoalFixture("goal_v08_1", "Chemistry Final", v08Att.id)),
		);
		fs.mkdirSync(path.join(legacyDir, "exams-sim"), { recursive: true });
		fs.writeFileSync(
			path.join(legacyDir, "exams-sim", "sim_v08_1.json"),
			JSON.stringify(makeExamSimFixture("sim_v08_1", "goal_v08_1", v08Att.id, "Chem Mock")),
		);
		fs.writeFileSync(
			path.join(legacyDir, "settings.json"),
			JSON.stringify({ version: 1, general: { startPage: "dashboard" } }),
		);

		const v1Meta = createLegacyV1BackupSnapshot({ dataDir: legacyDir, reason: "manual", includeLibrary: false });
		const v1ArchivePath = path.join(legacyDir, ".backups", `${v1Meta.id}.tar.gz`);

		// 2. Seed an active v0.9 SQLite target profile that will be replaced
		const liveDir = makeTempDir("lh-m0-06a-v09-live-");
		const liveSeeded = seedSqliteProfile(liveDir, "existing_v09");

		// 3. Dry-run preview must NOT modify liveDir
		const dryPreview = await restoreFromArchiveSourceV2Async({
			source: v1ArchivePath,
			targetDir: liveDir,
			mode: "replace",
			dryRun: true,
			safetyReason: "pre-restore",
		});
		assert.equal(dryPreview.dryRun, true);
		assert.equal(dryPreview.counts.chats, 1);
		assert.equal(dryPreview.counts.goals, 1);
		assert.equal(dryPreview.counts.examSims, 1);
		assert.equal(createSqliteChatStore(liveDir).getChat(liveSeeded.chatId)?.title, "Session existing_v09");

		// 4. Actual Replace-Restore converts v0.8 JSON -> SQLite cleanly & saves pre-restore safety backup
		const applied = await restoreFromArchiveSourceV2Async({
			source: v1ArchivePath,
			targetDir: liveDir,
			mode: "replace",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		assert.equal(applied.dryRun, false);
		assert.ok(applied.safetyBackup, "Pre-restore safety backup must be created");
		assert.equal(verifyDbIntegrity(resolveAppDbPath(liveDir)).ok, true);

		// Old v0.9 chat is gone; migrated v0.8 data is live via SQLite Store APIs!
		assert.equal(createSqliteChatStore(liveDir).getChat(liveSeeded.chatId), null);
		assert.equal(createSqliteChatStore(liveDir).getChat("chat_v08_1")?.title, "Legacy v0.8 Chat");
		assert.equal(createSqliteJobStore(liveDir).getJob("job_v08_1")?.status, "done");
		assert.equal(createSqliteLearnerStore(liveDir).getCompetency("comp_chem")?.title, "Covalent vs Ionic");
		assert.equal(createSqliteLearnerStore(liveDir).getEvidence("ev_v08_1")?.subject, "Chemistry");
		assert.equal(createSqliteGoalsStore(liveDir).getGoal("goal_v08_1")?.title, "Chemistry Final");
		assert.equal(createSqliteExamSimStore(liveDir).listSimulations()[0]?.needsReviewCount, 1);
		assert.equal(fs.readFileSync(path.join(liveDir, "attachments", v08Att.id, "chem.pdf"), "utf8"), "%PDF-1.4 chem");
		// Legacy JSON folders must NOT be left behind in the live v0.9 directory
		assert.equal(fs.existsSync(path.join(liveDir, "chats")), false);
		assert.equal(fs.existsSync(path.join(liveDir, "learner")), false);
		assert.equal(fs.existsSync(path.join(liveDir, "goals")), false);

		// 5. Corrupt v0.8 archive (corrupt JSONL line) MUST fail during staging and keep liveDir untouched!
		const corruptV1Archive = packTarGz([
			{ path: "learner/evidence.jsonl", bytes: Buffer.from('{"id":"ev_bad"\n', "utf8") },
			{ path: "settings.json", bytes: Buffer.from('{"version":1}', "utf8") },
		]);
		await assert.rejects(
			() =>
				restoreFromArchiveSourceV2Async({
					source: corruptV1Archive,
					targetDir: liveDir,
					mode: "replace",
					dryRun: false,
					safetyReason: "pre-restore",
				}),
			(err: unknown) => err instanceof LegacyMigrationError,
		);
		// Live profile is still completely intact!
		assert.equal(createSqliteChatStore(liveDir).getChat("chat_v08_1")?.title, "Legacy v0.8 Chat");

		closeAppDb(liveDir);
	});

	it("recovers a 100% consistent profile after a REAL process crash right between DB swap and file swap (no old/new mix)", () => {
		const root = makeTempDir("lh-m0-06a-proc-crash-");
		const dir = path.join(root, "data");
		const env = { ...process.env, LH_DATA_DIR: dir, LH_AUTH_FILE: path.join(root, "auth.json") };

		const runNode = (code: string) =>
			spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
				env,
				encoding: "utf8",
				timeout: 180_000,
			});

		// Process 1: Seed STATE_A -> export v2 backup -> mutate live profile to STATE_B ->
		// start Replace-Restore of STATE_A -> process.exit(42) RIGHT AFTER learnharness.db is swapped and BEFORE files are swapped!
		const crashed = runNode(`
			import fs from "node:fs";
			import path from "node:path";
			import { createHash } from "node:crypto";
			import { createSqliteChatStore } from "./src/store/sqlite/chats.ts";
			import { createSqliteGoalsStore } from "./src/store/sqlite/goals.ts";
			import { reconcileLibraryCatalog } from "./src/server/library.ts";
			import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";
			import { createBackupSnapshotV2Async, restoreBackupSnapshotV2Async } from "./src/server/backups-v2.ts";

			const dir = process.env.LH_DATA_DIR;
			fs.mkdirSync(dir, { recursive: true });
			const boot = bootstrapProfileStorage(dir);
			if (!boot.ok) {
				console.error("bootstrap failed: " + boot.code + " " + boot.error);
				process.exit(1);
			}

			function writeAtt(name, text) {
				const buf = Buffer.from(text, "utf8");
				const id = createHash("sha256").update(buf).digest("hex");
				const attRoot = path.join(dir, "attachments");
				const d = path.join(attRoot, id);
				fs.mkdirSync(d, { recursive: true });
				fs.writeFileSync(path.join(d, name), buf);
				fs.writeFileSync(path.join(attRoot, id + ".meta.json"), JSON.stringify({ id, filename: name, mimeType: "text/plain", sizeBytes: buf.length, createdAt: "2026-05-01T00:00:00.000Z" }));
				return id;
			}

			// STATE_A
			const attA = writeAtt("a.txt", "ATTACHMENT_A");
			fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ version: 1, marker: "STATE_A" }));
			fs.mkdirSync(path.join(dir, "library", "files"), { recursive: true });
			fs.writeFileSync(path.join(dir, "library", "files", "doc.txt"), "LIBRARY_A");
			reconcileLibraryCatalog(dir);
			const chats = createSqliteChatStore(dir);
			const goals = createSqliteGoalsStore(dir);
			const chatA = chats.createChat("Chat STATE_A");
			goals.saveGoal({
				id: "goal_state_a", kind: "learning_goal", title: "Goal STATE_A", subject: "Math", status: "active",
				materials: [{ attachmentId: attA, filename: "a.txt", addedAt: "2026-05-01T00:00:00.000Z", pageCount: 1, textPages: 1, scannedPages: 0, annotatedPages: 0, emptyPages: 0, unreadablePages: 0, warnings: [] }],
				scopeContract: { summary: "A", includedTopics: [], excludedTopics: [], permittedAids: [], sourceAnchors: [] },
				modules: [], nodes: [], architectRounds: [], advisoryPivots: [], linkedSessionIds: [chatA.id], linkedExamSimIds: [],
				createdAt: "2026-05-01T00:00:00.000Z", updatedAt: "2026-05-01T00:00:00.000Z"
			});

			const snapA = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual", includeLibrary: true });
			fs.writeFileSync(path.join(dir, ".test-snap-id"), snapA.id);

			// Mutate live profile completely to STATE_B
			chats.deleteChat(chatA.id);
			goals.deleteGoal("goal_state_a");
			fs.rmSync(path.join(dir, "attachments"), { recursive: true, force: true });
			const attB = writeAtt("b.txt", "ATTACHMENT_B");
			fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ version: 1, marker: "STATE_B" }));
			fs.writeFileSync(path.join(dir, "library", "files", "doc.txt"), "LIBRARY_B");
			reconcileLibraryCatalog(dir);
			const chatB = chats.createChat("Chat STATE_B");
			goals.saveGoal({
				id: "goal_state_b", kind: "learning_goal", title: "Goal STATE_B", subject: "Math", status: "active",
				materials: [{ attachmentId: attB, filename: "b.txt", addedAt: "2026-05-02T00:00:00.000Z", pageCount: 1, textPages: 1, scannedPages: 0, annotatedPages: 0, emptyPages: 0, unreadablePages: 0, warnings: [] }],
				scopeContract: { summary: "B", includedTopics: [], excludedTopics: [], permittedAids: [], sourceAnchors: [] },
				modules: [], nodes: [], architectRounds: [], advisoryPivots: [], linkedSessionIds: [chatB.id], linkedExamSimIds: [],
				createdAt: "2026-05-02T00:00:00.000Z", updatedAt: "2026-05-02T00:00:00.000Z"
			});

			await restoreBackupSnapshotV2Async({
				id: snapA.id,
				dataDir: dir,
				mode: "replace",
				dryRun: false,
				onAfterDbSwapForTest: () => process.exit(42),
			});
		`);

		assert.ifError(crashed.error);
		assert.equal(crashed.status, 42, `Expected hard exit 42, got ${crashed.status}\n${crashed.stderr}`);

		// Verify the crash ACTUALLY landed between DB swap and file swap!
		const dbAtCrash = new DatabaseSync(path.join(dir, "learnharness.db"), { readOnly: true });
		try {
			const titles = (dbAtCrash.prepare("SELECT title FROM chats").all() as Array<{ title: string }>).map((r) => r.title);
			assert.deepEqual(titles, ["Chat STATE_A"], "DB should already be STATE_A at crash point");
		} finally {
			dbAtCrash.close();
		}
		assert.equal(fs.existsSync(path.join(dir, "settings.json")), false, "Files should NOT yet be swapped at crash point");
		assert.ok(
			fs.readdirSync(dir).some((n) => n.startsWith(".restore-rollback-")),
			"Rollback dir with journal must exist after crash",
		);

		// Process 2: Restart and run recovery BEFORE opening DB -> must restore 100% consistent STATE_B (zero mix!)
		const recovered = runNode(`
			import assert from "node:assert/strict";
			import fs from "node:fs";
			import path from "node:path";
			import { verifyDbIntegrity, resolveAppDbPath, closeAppDb } from "./src/store/sqlite/db.ts";
			import { createSqliteChatStore } from "./src/store/sqlite/chats.ts";
			import { createSqliteGoalsStore } from "./src/store/sqlite/goals.ts";
			import { bootstrapProfileStorage } from "./src/server/profile-bootstrap.ts";
			import { recoverInterruptedBackupRestoreV2, restoreBackupSnapshotV2Async } from "./src/server/backups-v2.ts";

			const dir = process.env.LH_DATA_DIR;
			recoverInterruptedBackupRestoreV2(dir);
			const boot = bootstrapProfileStorage(dir);
			if (!boot.ok) {
				console.error("bootstrap failed: " + boot.code + " " + boot.error);
				process.exit(1);
			}

			// Must be 100% consistent STATE_B across DB + settings + attachments + library!
			assert.equal(verifyDbIntegrity(resolveAppDbPath(dir)).ok, true);
			const chats = createSqliteChatStore(dir).listChats();
			assert.deepEqual(chats.map((c) => c.title), ["Chat STATE_B"]);
			const goals = createSqliteGoalsStore(dir).listGoals();
			assert.deepEqual(goals.map((g) => g.id), ["goal_state_b"]);
			const attBId = goals[0].materials[0].attachmentId;
			assert.equal(fs.readFileSync(path.join(dir, "attachments", attBId, "b.txt"), "utf8"), "ATTACHMENT_B");
			assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).marker, "STATE_B");
			assert.equal(fs.readFileSync(path.join(dir, "library", "files", "doc.txt"), "utf8"), "LIBRARY_B");
			assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith(".restore-")), []);

			// Retrying restore cleanly afterward must succeed and produce 100% consistent STATE_A
			const snapAId = fs.readFileSync(path.join(dir, ".test-snap-id"), "utf8").trim();
			await restoreBackupSnapshotV2Async({ id: snapAId, dataDir: dir, mode: "replace", dryRun: false });
			assert.deepEqual(createSqliteChatStore(dir).listChats().map((c) => c.title), ["Chat STATE_A"]);
			const goalsA = createSqliteGoalsStore(dir).listGoals();
			assert.deepEqual(goalsA.map((g) => g.id), ["goal_state_a"]);
			const attAId = goalsA[0].materials[0].attachmentId;
			assert.equal(fs.readFileSync(path.join(dir, "attachments", attAId, "a.txt"), "utf8"), "ATTACHMENT_A");
			assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).marker, "STATE_A");
			assert.equal(fs.readFileSync(path.join(dir, "library", "files", "doc.txt"), "utf8"), "LIBRARY_A");
			closeAppDb(dir);
		`);

		assert.ifError(recovered.error);
		assert.equal(recovered.status, 0, `Recovery/retry failed:\n${recovered.stderr}`);
	});

	it("preserves the 2-GiB streaming memory budget and byte integrity on a ~120 MiB Study Library + SQLite replace-restore", async () => {
		const dir = makeTempDir("lh-m0-06a-large-stream-");
		const seeded = seedSqliteProfile(dir, "large");

		// Seed 30 x 4 MiB = 120 MiB Study Library files with deterministic verifiable hashes
		const libFilesDir = path.join(dir, "library", "files");
		const chunk = Buffer.alloc(1024 * 1024, 0x42);
		const expectedHashes = new Map<string, string>();
		for (let i = 0; i < 30; i++) {
			const name = `large-${i}.txt`;
			const abs = path.join(libFilesDir, name);
			const hash = createHash("sha256");
			const fd = fs.openSync(abs, "w");
			try {
				for (let m = 0; m < 4; m++) {
					chunk[0] = 0x41 + ((i * 5 + m) % 26);
					fs.writeSync(fd, chunk);
					hash.update(chunk);
				}
			} finally {
				fs.closeSync(fd);
			}
			expectedHashes.set(name, hash.digest("hex"));
		}
		reconcileLibraryCatalog(dir);

		const snap = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual", includeLibrary: true });
		assert.equal(snap.includesLibrary, true);
		assert.ok((snap.counts.libraryBytes ?? 0) >= 120 * 1024 * 1024, `Expected >=120 MiB libraryBytes, got ${snap.counts.libraryBytes}`);

		// Mutate live DB & one library file
		createSqliteChatStore(dir).renameChat(seeded.chatId, "Mutated Before Restore");
		fs.writeFileSync(path.join(libFilesDir, "large-0.txt"), "corrupted-live");

		const memBefore = process.memoryUsage();
		const restored = await restoreBackupSnapshotV2Async({
			id: snap.id,
			dataDir: dir,
			mode: "replace",
			dryRun: false,
		});
		const memAfter = process.memoryUsage();
		const rssDeltaMiB = (memAfter.rss - memBefore.rss) / (1024 * 1024);
		const heapDeltaMiB = (memAfter.heapUsed - memBefore.heapUsed) / (1024 * 1024);

		assert.equal(restored.dryRun, false);
		assert.equal(restored.mode, "replace");
		assert.ok(restored.bytesWritten >= 120 * 1024 * 1024);
		assert.equal(verifyDbIntegrity(resolveAppDbPath(dir)).ok, true);
		assert.equal(createSqliteChatStore(dir).getChat(seeded.chatId)?.title, "Session large");

		for (const [name, expectedHash] of expectedHashes) {
			const abs = path.join(libFilesDir, name);
			assert.equal(fs.statSync(abs).size, 4 * 1024 * 1024);
			assert.equal(sha256Hex(fs.readFileSync(abs)), expectedHash, `Hash mismatch on restored ${name}`);
		}

		// Must stay far below full archive double-buffering (strictly bounded streaming memory budget)
		assert.ok(
			rssDeltaMiB < 180,
			`Expected bounded RSS delta during 120 MiB streaming replace-restore, got ${rssDeltaMiB.toFixed(1)} MiB (heap delta ${heapDeltaMiB.toFixed(1)} MiB)`,
		);

		// Also verify tampered checksum on learnharness.db is rejected BEFORE touching live profile
		const coreOnlySnap = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual", includeLibrary: false });
		const rawEntries = unpackTarGz(fs.readFileSync(path.join(dir, ".backups", `${coreOnlySnap.id}.tar.gz`)));
		const tampered = rawEntries.map((e) =>
			e.path === "learnharness.db"
				? { ...e, bytes: Buffer.concat([e.bytes.subarray(0, e.bytes.length - 1), Buffer.from([e.bytes[e.bytes.length - 1]! ^ 0xff])]) }
				: e,
		);
		await assert.rejects(
			() =>
				restoreFromArchiveSourceV2Async({
					source: packTarGz(tampered),
					targetDir: dir,
					mode: "replace",
					dryRun: false,
					safetyReason: "pre-restore",
				}),
			/checksum mismatch for learnharness\.db/i,
		);
		assert.equal(createSqliteChatStore(dir).getChat(seeded.chatId)?.title, "Session large");

		// Verify streaming maxTotalBytes cap rejects oversized archive cleanly without touching live profile
		await assert.rejects(
			() =>
				restoreFromArchiveSourceV2Async({
					source: path.join(dir, ".backups", `${snap.id}.tar.gz`),
					targetDir: dir,
					mode: "replace",
					dryRun: false,
					safetyReason: "pre-restore",
					maxTotalBytes: 16 * 1024 * 1024,
				}),
			/exceeds maximum uncompressed size/i,
		);
		assert.equal(createSqliteChatStore(dir).getChat(seeded.chatId)?.title, "Session large");

		closeAppDb(dir);
	});

	it("rejects replace-restore and merge-restore when active learning work is running", async () => {
		const dir = makeTempDir("lh-m0-06a-guards-");
		seedSqliteProfile(dir, "guards");
		const snap = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual", includeLibrary: false });

		const bootDefault = bootstrapProfileStorage(BOOT_DATA_DIR);
		assert.equal(bootDefault.ok, true);
		beginTurn("active-turn-m0-06a");
		try {
			await assert.rejects(
				() => restoreBackupSnapshotV2Async({ id: snap.id, dataDir: dir, mode: "replace", dryRun: false }),
				(err: unknown) => err instanceof BackupConflictError && err.status === 409,
			);
			await assert.rejects(
				() => restoreBackupSnapshotV2Async({ id: snap.id, dataDir: dir, mode: "merge", dryRun: false }),
				(err: unknown) => err instanceof BackupConflictError && err.status === 409,
			);
		} finally {
			endTurn("active-turn-m0-06a");
			closeAppDb(BOOT_DATA_DIR);
			if (bootDefault.ok) bootDefault.lease.release();
		}

		closeAppDb(dir);
	});

	it("fails cleanly without publishing an incomplete backup if a DB-referenced attachment is deleted or replaced before packing", async () => {
		// Case 1: DB snapshot references an attachment that is DELETED before packing
		{
			const dir = makeTempDir("lh-m0-06a-export-del-");
			const seeded = seedSqliteProfile(dir, "expdel");
			// Also write canonical attachments/<sha256>.meta.json sidecar layout
			const sidecarBytes = Buffer.from("%PDF-1.4 sidecar-test", "utf8");
			const sidecarId = sha256Hex(sidecarBytes);
			fs.mkdirSync(path.join(dir, "attachments", sidecarId), { recursive: true });
			fs.writeFileSync(path.join(dir, "attachments", sidecarId, "canonical.pdf"), sidecarBytes);
			fs.writeFileSync(
				path.join(dir, "attachments", `${sidecarId}.meta.json`),
				JSON.stringify({
					id: sidecarId,
					filename: "canonical.pdf",
					mimeType: "application/pdf",
					sizeBytes: sidecarBytes.length,
					createdAt: "2026-05-01T10:00:00.000Z",
				}),
			);
			const goals = createSqliteGoalsStore(dir);
			const g = goals.getGoal(seeded.goalId)!;
			goals.saveGoal({
				...g,
				materials: [
					...g.materials,
					{
						attachmentId: sidecarId,
						filename: "canonical.pdf",
						addedAt: "2026-05-01T10:00:00.000Z",
						pageCount: 1,
						textPages: 1,
						scannedPages: 0,
						annotatedPages: 0,
						emptyPages: 0,
						unreadablePages: 0,
						warnings: [],
					},
				],
			});

			// Baseline export with canonical sidecar succeeds cleanly
			const okSnap = await createBackupSnapshotV2Async({ dataDir: dir, reason: "manual", includeLibrary: false });
			assert.equal(okSnap.counts.attachments, 3);

			// Now delete the referenced attachment right AFTER DB snapshot and BEFORE packing
			const backupsBefore = fs.readdirSync(path.join(dir, ".backups")).sort();
			await assert.rejects(
				() =>
					createBackupSnapshotV2Async({
						dataDir: dir,
						reason: "manual",
						includeLibrary: false,
						onAfterDbSnapshotForTest: () => {
							fs.rmSync(path.join(dir, "attachments", sidecarId), { recursive: true, force: true });
							fs.rmSync(path.join(dir, "attachments", `${sidecarId}.meta.json`), { force: true });
						},
					}),
				/Backup consistency error.*missing or deleted before packing/i,
			);
			// No incomplete backup or leftover temp file may have been published!
			assert.deepEqual(fs.readdirSync(path.join(dir, ".backups")).sort(), backupsBefore);
			closeAppDb(dir);
		}

		// Case 2: DB snapshot references an attachment whose bytes are REPLACED before packing
		{
			const dir = makeTempDir("lh-m0-06a-export-repl-");
			const seeded = seedSqliteProfile(dir, "exprepl");

			await assert.rejects(
				() =>
					createBackupSnapshotV2Async({
						dataDir: dir,
						reason: "manual",
						includeLibrary: false,
						onAfterDbSnapshotForTest: () => {
							fs.writeFileSync(
								path.join(dir, "attachments", seeded.goalAttachmentId, "goal-exprepl.pdf"),
								Buffer.from("%PDF-1.4 REPLACED-CONTENT", "utf8"),
							);
						},
					}),
				/Backup consistency error.*replaced or does not match its SHA-256/i,
			);
			const backupsDir = path.join(dir, ".backups");
			assert.deepEqual(fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir) : [], []);
			closeAppDb(dir);
		}
	});
});

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of createdDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
