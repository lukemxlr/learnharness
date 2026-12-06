import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";

const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-audit-4-4-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;

import type { MockExamSimulation, MockExamSimulationSummary } from "../src/core/contracts/exam-sim.ts";
import type { LearningGoal } from "../src/core/contracts/goals.ts";
import type { JobRecord } from "../src/core/contracts.ts";

const { PATHS } = await import("../config.ts");
const { createGoalsStore } = await import("../src/store/goals.ts");
const { createExamSimStore } = await import("../src/store/exam-sim.ts");
const { jobStore: jsonJobStore } = await import("../src/store/jobs.ts");
const { closeAllAppDbs, getAppDb, withAppTransaction } = await import("../src/store/sqlite/db.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { createSqliteGoalsStore } = await import("../src/store/sqlite/goals.ts");
const { createSqliteJobStore } = await import("../src/store/sqlite/jobs.ts");
const { createSqliteExamSimStore } = await import("../src/store/sqlite/exam-sim.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");

const tempDirs: string[] = [BOOT_DATA_DIR];
const bootstrappedDirs = new Set<string>();

function ensureProfileBootstrapped(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) result.lease.release();
	bootstrappedDirs.add(dir);
}

function makeSqliteTempDir(prefix: string): string {
	const dir = makeTempDir(prefix);
	ensureProfileBootstrapped(dir);
	return dir;
}

function makeTempDir(prefix = "lh-m0-audit-4-4-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function makeGoal(overrides: Partial<LearningGoal> & { id: string }): LearningGoal {
	const hasExamDate = Object.prototype.hasOwnProperty.call(overrides, "examDate");
	return {
		id: overrides.id,
		kind: overrides.kind ?? (hasExamDate && overrides.examDate ? "exam" : "learning_goal"),
		title: overrides.title ?? `Goal ${overrides.id}`,
		subject: overrides.subject ?? "Mathematics",
		...(hasExamDate ? { examDate: overrides.examDate } : {}),
		status: overrides.status ?? "active",
		materials: overrides.materials ?? [],
		scopeContract: overrides.scopeContract ?? {
			summary: "Scope",
			includedTopics: [],
			excludedTopics: [],
			permittedAids: [],
			sourceAnchors: [],
		},
		modules: overrides.modules ?? [],
		nodes: overrides.nodes ?? [],
		architectRounds: overrides.architectRounds ?? [],
		advisoryPivots: overrides.advisoryPivots ?? [],
		linkedSessionIds: overrides.linkedSessionIds ?? [],
		linkedExamSimIds: overrides.linkedExamSimIds ?? [],
		createdAt: overrides.createdAt ?? "2026-05-01T08:00:00.000Z",
		updatedAt: overrides.updatedAt ?? "2026-05-01T08:00:00.000Z",
	};
}

function makeSim(overrides: Partial<MockExamSimulation> & { id: string }): MockExamSimulation {
	return {
		id: overrides.id,
		title: overrides.title ?? `Sim ${overrides.id}`,
		subject: overrides.subject ?? "Physics",
		...(overrides.goalId !== undefined ? { goalId: overrides.goalId } : {}),
		sourceMode: overrides.sourceMode ?? "goal_scope",
		status: overrides.status ?? "draft",
		durationMinutes: overrides.durationMinutes !== undefined ? overrides.durationMinutes : 60,
		permittedAids: overrides.permittedAids ?? [],
		instructions: overrides.instructions ?? "Instructions",
		tasks: overrides.tasks ?? [
			{
				id: "t1",
				number: 1,
				title: "Task",
				prompt: "Prompt",
				maxPoints: 10,
				estimatedMinutes: 10,
				operators: [],
				competencyIds: [],
			},
		],
		answers: overrides.answers ?? {},
		...(overrides.goodNotesUpload !== undefined ? { goodNotesUpload: overrides.goodNotesUpload } : {}),
		...(overrides.startedAt !== undefined ? { startedAt: overrides.startedAt } : {}),
		...(overrides.submittedAt !== undefined ? { submittedAt: overrides.submittedAt } : {}),
		elapsedSeconds: overrides.elapsedSeconds ?? 0,
		...(overrides.grading !== undefined ? { grading: overrides.grading } : {}),
		createdAt: overrides.createdAt ?? "2026-05-01T09:00:00.000Z",
		updatedAt: overrides.updatedAt ?? "2026-05-01T09:00:00.000Z",
	};
}

function resetJsonJobs(): void {
	fs.rmSync(path.join(PATHS.data, "jobs"), { recursive: true, force: true });
}

function writeJsonJob(dir: string, record: JobRecord): void {
	const jobsDir = path.join(dir, "jobs");
	fs.mkdirSync(jobsDir, { recursive: true });
	fs.writeFileSync(path.join(jobsDir, `${record.id}.json`), JSON.stringify(record, null, "\t"), "utf8");
}

function makeJob(id: string, overrides: Partial<JobRecord> = {}): JobRecord {
	return {
		id,
		kind: "pdf",
		chatId: "chat_ties",
		toolCallId: "tc_ties",
		status: "running",
		activity: "starting",
		createdAt: "2026-05-01T10:00:00.000Z",
		updatedAt: "2026-05-01T12:00:00.000Z",
		...overrides,
	};
}

/**
 * Simulate a filesystem whose directory enumeration order contradicts the
 * deterministic id tie-break. The JSON adapters must still produce the same
 * documented order as SQLite rather than leaking readdir order.
 */
function withReversedDirectoryOrder<T>(fn: () => T): T {
	const cjsFs = createRequire(import.meta.url)("node:fs") as typeof fs;
	const original = cjsFs.readdirSync;
	(cjsFs as unknown as { readdirSync: (dir: fs.PathLike) => string[] }).readdirSync = (dir: fs.PathLike) => {
		const entries = original(dir) as string[];
		return entries.reverse();
	};
	syncBuiltinESMExports();
	try {
		return fn();
	} finally {
		(cjsFs as unknown as { readdirSync: typeof original }).readdirSync = original;
		syncBuiltinESMExports();
	}
}

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of tempDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("T10/4.4 goals tie-break parity", () => {
	const goals: LearningGoal[] = [
		makeGoal({ id: "goal_dated_b", examDate: "2026-06-15", updatedAt: "2026-05-09T10:00:00.000Z" }),
		makeGoal({ id: "goal_dated_a", examDate: "2026-06-15", updatedAt: "2026-05-01T10:00:00.000Z" }),
		makeGoal({ id: "goal_undated_b", updatedAt: "2026-05-05T10:00:00.000Z" }),
		makeGoal({ id: "goal_undated_a", updatedAt: "2026-05-05T10:00:00.000Z" }),
		makeGoal({ id: "goal_tie_Beta", updatedAt: "2026-05-05T10:00:00.000Z" }),
		makeGoal({ id: "goal_tie_alpha", updatedAt: "2026-05-05T10:00:00.000Z" }),
		makeGoal({ id: "goal_empty_date", examDate: "", updatedAt: "2026-05-05T10:00:00.000Z" }),
		makeGoal({ id: "goal_undated_new", updatedAt: "2026-05-09T10:00:00.000Z" }),
		makeGoal({ id: "goal_undated_old", updatedAt: "2026-05-01T10:00:00.000Z" }),
	];
	const expectedIds = [
		"goal_dated_a",
		"goal_dated_b",
		"goal_undated_new",
		"goal_empty_date",
		"goal_tie_Beta",
		"goal_tie_alpha",
		"goal_undated_a",
		"goal_undated_b",
		"goal_undated_old",
	];

	it("orders equal exam dates and missing/empty examDate deterministically regardless of directory or insert order", () => {
		const jsonA = createGoalsStore(path.join(makeTempDir("lh-t10-goals-json-a-"), "goals"));
		const jsonB = createGoalsStore(path.join(makeTempDir("lh-t10-goals-json-b-"), "goals"));
		for (const goal of goals) jsonA.saveGoal(goal);
		for (const goal of [...goals].reverse()) jsonB.saveGoal(goal);

		assert.deepEqual(withReversedDirectoryOrder(() => jsonA.listGoals()).map((g) => g.id), expectedIds);
		assert.deepEqual(withReversedDirectoryOrder(() => jsonB.listGoals()).map((g) => g.id), expectedIds);

		const sqliteA = createSqliteGoalsStore(makeSqliteTempDir("lh-t10-goals-sqlite-a-"));
		const sqliteB = createSqliteGoalsStore(makeSqliteTempDir("lh-t10-goals-sqlite-b-"));
		for (const goal of goals) sqliteA.saveGoal(goal);
		for (const goal of [...goals].reverse()) sqliteB.saveGoal(goal);

		assert.deepEqual(sqliteA.listGoals().map((g) => g.id), expectedIds);
		assert.deepEqual(sqliteB.listGoals().map((g) => g.id), expectedIds);
		assert.deepEqual(
			sqliteA.listGoals(),
			jsonA.listGoals(),
			"SQLite and JSON goal ordering must be identical for ties and missing examDate",
		);
	});
});

describe("T10/4.4 jobs/exam-sim tie-break parity", () => {
	it("orders jobs with identical updatedAt by id and finds the same deterministic dedup row", () => {
		resetJsonJobs();
		const tied = [makeJob("job_tie_b"), makeJob("job_tie_a"), makeJob("job_tie_c", { toolCallId: "tc_other" })];
		for (const job of [...tied].reverse()) writeJsonJob(PATHS.data, job);

		const jsonJobs = withReversedDirectoryOrder(() => jsonJobStore.listJobs("chat_ties"));
		assert.deepEqual(jsonJobs.map((j) => j.id), ["job_tie_a", "job_tie_b", "job_tie_c"]);
		assert.equal(
			withReversedDirectoryOrder(() => jsonJobStore.findJobByToolCallId("chat_ties", "tc_ties"))?.id,
			"job_tie_a",
		);

		const sqliteDir = makeSqliteTempDir("lh-t10-jobs-sqlite-");
		const sqliteJobs = createSqliteJobStore(sqliteDir);
		const db = getAppDb(sqliteDir);
		withAppTransaction((tx) => {
			const insert = tx.prepare(
				`INSERT INTO jobs (id, chat_id, tool_call_id, kind, status, created_at, updated_at, payload_json)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			);
			// Insertion order deliberately contradicts the expected id tie-break.
			for (const job of [tied[1]!, tied[0]!, tied[2]!]) {
				insert.run(job.id, job.chatId, job.toolCallId, job.kind, job.status, job.createdAt, job.updatedAt, JSON.stringify(job));
			}
		}, sqliteDir);
		const sqliteTied = sqliteJobs.listJobs("chat_ties");
		assert.deepEqual(sqliteTied.map((j) => j.id), ["job_tie_a", "job_tie_b", "job_tie_c"]);
		assert.equal(sqliteJobs.findJobByToolCallId("chat_ties", "tc_ties")?.id, "job_tie_a");
	});

	it("orders exam simulations with identical updatedAt by id regardless of directory or insert order", () => {
		const sims = [
			makeSim({ id: "sim_tie_b", updatedAt: "2026-05-02T10:00:00.000Z" }),
			makeSim({ id: "sim_tie_a", updatedAt: "2026-05-02T10:00:00.000Z" }),
			makeSim({ id: "sim_newer", updatedAt: "2026-05-03T10:00:00.000Z" }),
		];
		const jsonA = createExamSimStore(path.join(makeTempDir("lh-t10-sim-json-a-"), "exams-sim"));
		const jsonB = createExamSimStore(path.join(makeTempDir("lh-t10-sim-json-b-"), "exams-sim"));
		for (const sim of sims) jsonA.saveSimulation(sim);
		for (const sim of [...sims].reverse()) jsonB.saveSimulation(sim);

		const expected = ["sim_newer", "sim_tie_a", "sim_tie_b"];
		assert.deepEqual(withReversedDirectoryOrder(() => jsonA.listFullSimulations()).map((s) => s.id), expected);
		assert.deepEqual(withReversedDirectoryOrder(() => jsonB.listFullSimulations()).map((s) => s.id), expected);
		assert.deepEqual(withReversedDirectoryOrder(() => jsonA.listSimulations()).map((s) => s.id), expected);
		assert.deepEqual(withReversedDirectoryOrder(() => jsonB.listSimulations()).map((s) => s.id), expected);

		const sqliteA = createSqliteExamSimStore(makeSqliteTempDir("lh-t10-sim-sqlite-a-"));
		const sqliteB = createSqliteExamSimStore(makeSqliteTempDir("lh-t10-sim-sqlite-b-"));
		for (const sim of sims) sqliteA.saveSimulation(sim);
		for (const sim of [...sims].reverse()) sqliteB.saveSimulation(sim);

		assert.deepEqual(sqliteA.listFullSimulations().map((s) => s.id), expected);
		assert.deepEqual(sqliteA.listSimulations().map((s) => s.id), expected);
		assert.deepEqual(sqliteB.listSimulations().map((s) => s.id), expected);
		assert.deepEqual(sqliteA.listSimulations(), jsonA.listSimulations());
	});
});

describe("T10/4.4 shared versioned ExamSim summary projection", () => {
	it("recomputes and persists stale summaries from payload when the projection version changes", async () => {
		const projection = await import("../src/store/exam-sim-summary.ts");
		const dir = makeSqliteTempDir("lh-t10-summary-");
		const sqlite = createSqliteExamSimStore(dir);
		const json = createExamSimStore(path.join(makeTempDir("lh-t10-summary-json-"), "exams-sim"));
		const sim = makeSim({
			id: "sim_projection",
			status: "graded",
			updatedAt: "2026-05-02T11:05:00.000Z",
			grading: {
				gradedAt: "2026-05-02T11:05:00.000Z",
				model: "test",
				totalMaxPoints: 10,
				totalAwardedPoints: 5,
				provisionalRatio: 0.5,
				needsReviewCount: 0,
				overallFeedback: "Check",
				taskResults: [
					{
						taskId: "t1",
						maxPoints: 10,
						awardedPoints: 5,
						errorSplit: { conceptual: 1, execution: 0, careless: 0, omitted: 0 },
						needsReview: true,
						criteria: [],
						summaryFeedback: "Needs review",
						clarifications: [],
					},
				],
			},
		});

		sqlite.saveSimulation(sim);
		json.saveSimulation(sim);
		const expected = json.listSimulations()[0] as MockExamSimulationSummary;
		assert.equal(expected.needsReviewCount, 1);

		const db = getAppDb(dir);
		db.prepare("UPDATE exam_simulations SET summary_json = ? WHERE id = ?").run(
			JSON.stringify({ ...expected, title: "STALE", needsReviewCount: 999 }),
			sim.id,
		);
		db.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
			projection.EXAM_SIM_SUMMARY_PROJECTION_META_KEY,
			String(projection.EXAM_SIM_SUMMARY_PROJECTION_VERSION - 1),
		);

		const recalculated = sqlite.listSimulations()[0] as MockExamSimulationSummary;
		assert.deepEqual(recalculated, expected, "stale projection must be rebuilt from the stored payload");
		assert.equal(recalculated.needsReviewCount, 1);

		const stored = JSON.parse(
			(db.prepare("SELECT summary_json FROM exam_simulations WHERE id = ?").get(sim.id) as { summary_json: string })
				.summary_json,
		) as MockExamSimulationSummary;
		assert.deepEqual(stored, expected, "the rebuilt summary must be persisted, not only returned");
		assert.equal(
			Number(
				(db.prepare("SELECT value FROM schema_meta WHERE key = ?").get(projection.EXAM_SIM_SUMMARY_PROJECTION_META_KEY) as {
					value: string;
				}).value,
			),
			projection.EXAM_SIM_SUMMARY_PROJECTION_VERSION,
		);
	});
});

describe("T10/4.4 getChat multi-connection read consistency", () => {
	it("reads header, messages, and images from one snapshot even when a second connection deletes the chat mid-read", () => {
		const dir = makeSqliteTempDir("lh-t10-getchat-");
		const chats = createSqliteChatStore(dir);
		const created = chats.createChat("Read transaction");
		chats.saveMessages(created.id, [
			{
				id: "m_1",
				role: "assistant",
				content: [{ type: "text", text: "hello" }],
				api: "openai-responses",
				provider: "openai",
				model: "test",
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "stop",
				timestamp: 1,
			},
		] as never);
		const png = Buffer.from("read-tx-image");
		const sha = createHash("sha256").update(png).digest("hex");
		chats.saveImageSnapshot(created.id, sha, {
			mimeType: "image/png",
			data: png.toString("base64"),
			width: 4,
			height: 4,
		});
		const expected = chats.getChat(created.id);

		const db = getAppDb(dir);
		const dbPath = path.join(dir, "learnharness.db");
		const second = new DatabaseSync(dbPath);
		second.exec("PRAGMA busy_timeout = 5000;");
		second.exec("PRAGMA foreign_keys = ON;");
		const originalPrepare = db.prepare.bind(db);
		let injected = false;
		(db as unknown as { prepare: typeof db.prepare }).prepare = ((sql: string) => {
			const stmt = originalPrepare(sql);
			if (!injected && /FROM chat_messages WHERE chat_id = \?/.test(sql)) {
				injected = true;
				second.prepare("DELETE FROM chats WHERE id = ?").run(created.id);
			}
			return stmt;
		}) as typeof db.prepare;

		try {
			const during = chats.getChat(created.id);
			assert.equal(injected, true, "test hook must run between the header and message reads");
			assert.deepEqual(during, expected, "getChat must never mix an old header with new/missing messages or images");
			assert.equal(during?.messages.length, 1);
			assert.equal(Object.keys(during?.imageSnapshots ?? {}).length, 1);
		} finally {
			(db as unknown as { prepare: typeof db.prepare }).prepare = originalPrepare;
			second.close();
		}

		assert.equal(chats.getChat(created.id), null, "the committed delete is visible after the read transaction ends");
	});
});
