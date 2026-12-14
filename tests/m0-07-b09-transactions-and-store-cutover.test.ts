import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";

/**
 * M0-07-T2 acceptance tests: live SQLite store cutover, globalThis serial
 * queues, and the complete B-09 cross-store transaction cascades.
 *
 * Every profile lives below a fresh os.tmpdir() root. LH_DATA_DIR is redirected
 * BEFORE importing config / stores / routes so real profiles are never touched.
 */

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-07-t2-"));
const DATA_DIR = path.join(TEST_ROOT, "profile");
fs.mkdirSync(DATA_DIR, { recursive: true });
process.env.LH_DATA_DIR = DATA_DIR;
process.env.LH_AUTH_FILE = path.join(TEST_ROOT, "auth.json");

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

import type { ServerEvent } from "../src/core/events.ts";
import type { LearningGoal, RoadmapNode } from "../src/core/contracts/goals.ts";
import type {
	CompetencyRecord,
	EvidenceEntry,
	LearnerObservation,
	Watchpoint,
} from "../src/core/contracts/learner.ts";
import type { MockExamSimulation } from "../src/core/contracts/exam-sim.ts";
import type { ActivityIndex } from "../src/core/contracts/activity.ts";

const { PATHS } = await import("../config.ts");
const { GET: healthGet } = await import("../app/api/health/route.ts");
const { PATCH: memoryPatch } = await import("../app/api/learner/memory/route.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const {
	getProfileBootState,
	getProfileHealth,
	markProfileServiceReady,
	quarantineProfile,
	releaseAllProfileLocks,
	resetProcessShutdownForTest,
	resetProfileLifecycleForTest,
} = await import("../src/store/sqlite/profile-lock.ts");
const { closeAllAppDbs, getAppDb, hasOpenAppDb, resolveAppDbPath } = await import(
	"../src/store/sqlite/db.ts"
);
const { enqueueNamedSerialWork, withAllProfileWorkQueues } = await import(
	"../src/store/sqlite/queues.ts"
);
const { subscribe } = await import("../src/core/events.ts");
const storesModule = await import("../src/server/stores.ts");
const { stores, initializeRuntimeServices } = storesModule;
const { deleteGoal } = await import("../src/server/goals.ts");
const {
	archiveCompetency,
	getSessionMemoryPanel,
	runMemoryCuratorNow,
	updateSessionLearningContext,
} = await import("../src/server/learner-memory.ts");
const { deleteChatSession, deleteIdleChatRecord } = await import("../src/server/chats.ts");
const { rebuildActivityIndexNow } = await import("../src/server/activity-index.ts");
const { activityFeed } = await import("../src/server/observability.ts");
const { enqueueLibraryWork } = await import("../src/server/library.ts");
const { rememberTurnFailure, turnFailure } = await import("../src/server/turn-runs.ts");
const { sideChats } = await import("../src/server/side-chat.ts");

const NOW = "2026-12-06T10:00:00.000Z";

// ── fixtures ────────────────────────────────────────────────────────────────

function makeNode(id: string, competencyIds: string[] = []): RoadmapNode {
	return {
		id,
		moduleId: "mod_1",
		title: `Node ${id}`,
		description: `Study ${id}`,
		operators: [],
		prerequisites: [],
		competencyIds,
		estimatedMinutes: 30,
	};
}

function makeGoal(id: string, nodeIds: string[] = [], linkedSessionIds: string[] = []): LearningGoal {
	return {
		id,
		kind: "learning_goal",
		title: `Goal ${id}`,
		subject: "Mathematics",
		status: "active",
		materials: [],
		scopeContract: {
			summary: "",
			includedTopics: [],
			excludedTopics: [],
			permittedAids: [],
			sourceAnchors: [],
		},
		modules: [],
		nodes: nodeIds.map((nodeId) => makeNode(nodeId)),
		architectRounds: [],
		advisoryPivots: [],
		linkedSessionIds,
		linkedExamSimIds: [],
		createdAt: NOW,
		updatedAt: NOW,
	};
}

function makeCompetency(
	id: string,
	goalIds: string[],
	roadmapNodeIds: string[],
	subject = "Mathematics",
	topic = "Algebra",
): CompetencyRecord {
	return {
		id,
		subject,
		topic,
		title: `${topic} (${id})`,
		aliases: [],
		goalIds,
		roadmapNodeIds,
		createdAt: NOW,
		updatedAt: NOW,
	};
}

function makeEvidence(
	id: string,
	refs: { goalId?: string; roadmapNodeId?: string; chatId?: string } = {},
): EvidenceEntry {
	return {
		id,
		dedupeKey: `dedupe_${id}`,
		at: NOW,
		sourceKind: "practice",
		...(refs.chatId ? { chatId: refs.chatId } : {}),
		...(refs.goalId ? { goalId: refs.goalId } : {}),
		...(refs.roadmapNodeId ? { roadmapNodeId: refs.roadmapNodeId } : {}),
		subject: "Mathematics",
		topic: "Algebra",
		competencyIds: ["comp_del"],
		promptSummary: `Solve ${id}`,
		original: {
			outcome: "solved",
			rung: "R0",
			missClass: null,
			verdict: "Solved independently",
			gradingMethod: "ai_assessment",
		},
		adjustments: [],
	};
}

type ContextObservation = LearnerObservation & { goalId?: string; roadmapNodeId?: string };

function makeObservation(
	id: string,
	refs: { goalId?: string; roadmapNodeId?: string },
	competencyIds: string[] = [],
): ContextObservation {
	return {
		id,
		kind: "observed_pattern",
		scope: "topic",
		subject: "Mathematics",
		topic: "Algebra",
		competencyIds,
		statement: `Observed ${id}`,
		falsificationCondition: `A later task contradicts ${id}`,
		evidenceIds: [],
		status: "unconfirmed",
		createdAt: NOW,
		updatedAt: NOW,
		...(refs.goalId ? { goalId: refs.goalId } : {}),
		...(refs.roadmapNodeId ? { roadmapNodeId: refs.roadmapNodeId } : {}),
	};
}

function makeWatchpoint(id: string, competencyIds: string[]): Watchpoint {
	return {
		id,
		subject: "Mathematics",
		topic: "Algebra",
		competencyIds,
		title: `Watchpoint ${id}`,
		pattern: "Sign slips",
		missClass: "careless",
		status: "active",
		evidenceIds: [],
		createdAt: NOW,
		updatedAt: NOW,
		source: "deterministic",
	};
}

function makeSimulation(id: string, goalId?: string): MockExamSimulation {
	return {
		id,
		title: `Mock ${id}`,
		subject: "Mathematics",
		...(goalId ? { goalId } : {}),
		sourceMode: "prompt",
		status: "draft",
		durationMinutes: 30,
		permittedAids: [],
		instructions: "Show your work.",
		tasks: [],
		answers: {},
		elapsedSeconds: 0,
		createdAt: NOW,
		updatedAt: NOW,
	};
}

function emptyActivityIndex(): ActivityIndex {
	return {
		version: 1,
		rebuiltAt: NOW,
		updatedAt: NOW,
		sessionWatermarks: {},
		examSimWatermarks: {},
		days: {},
		weekdayMinutes: [0, 0, 0, 0, 0, 0, 0],
		hourMinutes: Array.from({ length: 24 }, () => 0),
	};
}

// ── profile helpers ────────────────────────────────────────────────────────

function clearAllTables(): void {
	const db = getAppDb(DATA_DIR);
	db.exec(`
		DELETE FROM evidence_competencies;
		DELETE FROM evidence;
		DELETE FROM observations;
		DELETE FROM watchpoints;
		DELETE FROM competencies;
		DELETE FROM exam_simulations;
		DELETE FROM goals;
		DELETE FROM jobs;
		DELETE FROM chat_messages;
		DELETE FROM chat_image_snapshots;
		DELETE FROM chats;
		DELETE FROM kv_state;
	`);
}

function dbSnapshot(): string {
	const db = getAppDb(DATA_DIR);
	const tables = [
		"goals",
		"competencies",
		"exam_simulations",
		"chats",
		"chat_messages",
		"observations",
		"watchpoints",
		"evidence",
		"evidence_competencies",
		"jobs",
		"kv_state",
		"schema_meta",
	];
	const snapshot: Record<string, unknown[]> = {};
	for (const table of tables) {
		const order = table === "chats" ? "id" : table === "evidence" ? "id" : table === "jobs" ? "id" : "rowid";
		snapshot[table] = db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all();
	}
	return JSON.stringify(snapshot);
}

async function captureEvents<T>(fn: () => T | Promise<T>): Promise<{ result: T; events: ServerEvent[] }> {
	const events: ServerEvent[] = [];
	const unsubscribe = subscribe((event) => events.push(event));
	try {
		const result = await fn();
		return { result, events };
	} finally {
		unsubscribe();
	}
}

async function captureEventsExpectThrow(
	fn: () => unknown,
): Promise<{ error: unknown; events: ServerEvent[] }> {
	const events: ServerEvent[] = [];
	const unsubscribe = subscribe((event) => events.push(event));
	try {
		await fn();
		assert.fail("expected operation to throw");
	} catch (error) {
		return { error, events };
	} finally {
		unsubscribe();
	}
}

function countEvents(events: ServerEvent[], type: ServerEvent["type"]): number {
	return events.filter((event) => event.type === type).length;
}

function assertNoLegacyStoreFiles(): void {
	for (const dir of ["chats", "jobs", "learner", "goals", "exams-sim"]) {
		assert.equal(
			fs.existsSync(path.join(DATA_DIR, dir)),
			false,
			`legacy store directory ${dir}/ must not be created`,
		);
	}
	assert.equal(fs.existsSync(path.join(DATA_DIR, "activity-index.json")), false);
}

function injectPrepareFailure(predicate: (sql: string) => boolean): () => void {
	const original = DatabaseSync.prototype.prepare;
	DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string) {
		if (predicate(sql)) throw new Error("injected SQL failure");
		return original.call(this, sql);
	};
	return () => {
		DatabaseSync.prototype.prepare = original;
	};
}

interface WakeQueueEntry {
	steer: unknown;
	promise: Promise<void>;
	resolve: () => void;
	reject: (reason: Error) => void;
}

function seedWakeDeliveries(chatId: string): { resolved: number } {
	const tracker = { resolved: 0 };
	const g = globalThis as typeof globalThis & { __lhWakePipeline?: Record<string, unknown> };
	g.__lhWakePipeline = {
		queues: new Map<string, WakeQueueEntry[]>([
			[
				chatId,
				[
					{
						steer: { id: `steer_${chatId}` },
						promise: Promise.resolve(),
						resolve: () => {
							tracker.resolved++;
						},
						reject: () => {},
					},
				],
			],
		]),
		liveAgents: new Map(),
		userSteers: new Map([[chatId, []]]),
		pumping: new Set(),
		lastSweepAt: 0,
		automaticDeferred: new WeakSet(),
	};
	return tracker;
}

function wakeQueueHas(chatId: string): boolean {
	const g = globalThis as typeof globalThis & {
		__lhWakePipeline?: { queues?: Map<string, WakeQueueEntry[]> };
	};
	return Boolean(g.__lhWakePipeline?.queues?.has(chatId));
}

function spawnChild(script: string, env: Record<string, string>): { status: number | null; stdout: string; stderr: string } {
	const child = spawnSync(
		process.execPath,
		["--import", "tsx", "--input-type=module", "-e", script],
		{
			cwd: REPO_ROOT,
			env: { ...process.env, ...env },
			encoding: "utf8",
			timeout: 120_000,
		},
	);
	return { status: child.status, stdout: child.stdout, stderr: child.stderr };
}

after(() => {
	try {
		closeAllAppDbs();
	} finally {
		releaseAllProfileLocks();
		resetProcessShutdownForTest();
		resetProfileLifecycleForTest(DATA_DIR);
		fs.rmSync(TEST_ROOT, { recursive: true, force: true });
	}
});

// ── AC1: store / observability / boot cutover ─────────────────────────────

describe("AC1 live store cutover, side-effect-free imports and boot gate", () => {
	it("importing stores.ts has zero side effects and opens zero DB/disk files", () => {
		const dir = path.join(TEST_ROOT, "import-side-effects");
		fs.mkdirSync(dir, { recursive: true });
		const script = `
			const fs = await import("node:fs");
			const dir = ${JSON.stringify(dir)};
			const poolSymbol = Symbol.for("lh.worker-request-admission.pool.v1");
			const before = fs.readdirSync(dir).sort();
			const poolBefore = (globalThis)[poolSymbol] !== undefined;
			const storesModule = await import("./src/server/stores.ts");
			const dbModule = await import("./src/store/sqlite/db.ts");
			const after = fs.readdirSync(dir).sort();
			process.stdout.write("CHILD " + JSON.stringify({
				before,
				after,
				poolBefore,
				poolAfter: (globalThis)[poolSymbol] !== undefined,
				dbCreated: fs.existsSync(dbModule.resolveAppDbPath(dir)),
				openDb: dbModule.hasOpenAppDb(dir),
				hasInitializeRuntimeServices: typeof storesModule.initializeRuntimeServices === "function",
				storeNames: Object.keys(storesModule.stores).sort(),
			}) + "\\n");
			process.exit(0);
		`;
		const child = spawnChild(script, { LH_DATA_DIR: dir, NEXT_RUNTIME: "nodejs", NEXT_PHASE: "" });
		assert.equal(child.status, 0, child.stderr);
		const line = child.stdout.split(/\r?\n/).find((entry) => entry.startsWith("CHILD "));
		assert.ok(line, `missing CHILD result: ${child.stdout}`);
		const result = JSON.parse(line.slice("CHILD ".length)) as Record<string, unknown>;
		assert.deepEqual(result.before, []);
		assert.deepEqual(result.after, []);
		assert.equal(result.poolBefore, false);
		assert.equal(result.poolAfter, false, "importing stores.ts must not configure admission");
		assert.equal(result.dbCreated, false);
		assert.equal(result.openDb, false);
		assert.equal(result.hasInitializeRuntimeServices, true);
		assert.deepEqual(result.storeNames, [
			"activityIndexStore",
			"chatStore",
			"examSimStore",
			"goalsStore",
			"graphStore",
			"jobStore",
			"learnerStore",
			"settingsStore",
			"sourceOrganizationStore",
			"studyCalendarStore",
			"themeStore",
		]);
	});

	it("health gate is retryable until storage bootstrap and initializeRuntimeServices succeed", async () => {
		const before = await healthGet();
		assert.equal(before.status, 503);
		const beforeBody = (await before.json()) as Record<string, unknown>;
		assert.equal(beforeBody.ok, false);
		assert.equal(beforeBody.retryable, true);
		assert.equal(beforeBody.code, "BOOT_IN_PROGRESS");

		const boot = bootstrapProfileStorage(DATA_DIR);
		assert.equal(boot.ok, true, boot.ok ? "" : `${boot.code}: ${boot.error}`);
		if (boot.ok) boot.lease.release();

		const booted = await healthGet();
		assert.equal(booted.status, 503);
		const bootedBody = (await booted.json()) as Record<string, unknown>;
		assert.equal(bootedBody.retryable, true);
		assert.equal(bootedBody.code, "BOOT_IN_PROGRESS");

		initializeRuntimeServices();
		const runtimeReady = await healthGet();
		assert.equal(runtimeReady.status, 503, "serviceReady stays false until markProfileServiceReady");

		markProfileServiceReady(DATA_DIR);
		const ready = await healthGet();
		assert.equal(ready.status, 200);
		assert.deepEqual(await ready.json(), { ok: true });
	});

	it("instrumentation.register() bootstraps, runs initializeRuntimeServices and reaches 200", () => {
		const dir = path.join(TEST_ROOT, "instrumentation-ready");
		fs.mkdirSync(dir, { recursive: true });
		const script = `
			import { register } from "./instrumentation.ts";
			await register();
			const { GET } = await import("./app/api/health/route.ts");
			const res = await GET();
			const body = await res.json();
			const pool = (globalThis)[Symbol.for("lh.worker-request-admission.pool.v1")];
			process.stdout.write("CHILD " + JSON.stringify({
				status: res.status,
				body,
				admissionPool: pool !== undefined,
				catalog: (globalThis)[Symbol.for("lh.remote-model-catalog")] !== undefined,
			}) + "\\n");
			process.exit(0);
		`;
		const child = spawnChild(script, { LH_DATA_DIR: dir, NEXT_RUNTIME: "nodejs", NEXT_PHASE: "" });
		assert.equal(child.status, 0, child.stderr);
		const line = child.stdout.split(/\r?\n/).find((entry) => entry.startsWith("CHILD "));
		assert.ok(line, `missing CHILD result: ${child.stdout}`);
		const result = JSON.parse(line.slice("CHILD ".length)) as {
			status: number;
			body: Record<string, unknown>;
			admissionPool: boolean;
			catalog: boolean;
		};
		assert.equal(result.status, 200);
		assert.deepEqual(result.body, { ok: true });
		assert.equal(result.admissionPool, true, "initializeRuntimeServices must configure admission");
		assert.equal(result.catalog, true);
	});

	it("core-runtime init failure in register() quarantines BOOT_FAILED, skips plugins/catalog and stays 503", async () => {
		const dir = path.join(TEST_ROOT, "instrumentation-failed");
		fs.mkdirSync(dir, { recursive: true });
		const script = `
			import fs from "node:fs";
			const { stores } = await import("./src/server/stores.ts");
			const { register } = await import("./instrumentation.ts");
			const { getProfileBootState } = await import("./src/store/sqlite/profile-lock.ts");
			const { GET } = await import("./app/api/health/route.ts");
			const dir = process.env.LH_DATA_DIR;
			const pre = await GET();
			const preBody = await pre.json();
			// Inject a real failure inside initializeRuntimeServices() -> effectiveSettings() -> settingsStore.readSettings().
			stores.settingsStore.readSettings = () => {
				throw new Error("injected initializeRuntimeServices failure");
			};
			await register();
			const res = await GET();
			const body = await res.json();
			process.stdout.write("CHILD " + JSON.stringify({
				preStatus: pre.status,
				preBody,
				status: res.status,
				body,
				bootState: getProfileBootState(dir),
				admissionPool: (globalThis)[Symbol.for("lh.worker-request-admission.pool.v1")] !== undefined,
				catalog: (globalThis)[Symbol.for("lh.remote-model-catalog")] !== undefined,
				plugins: (globalThis).__lhPlugins !== undefined,
				dbCreated: fs.existsSync((await import("./src/store/sqlite/db.ts")).resolveAppDbPath(dir)),
			}) + "\\n");
			process.exit(0);
		`;
		const child = spawnChild(script, { LH_DATA_DIR: dir, NEXT_RUNTIME: "nodejs", NEXT_PHASE: "" });
		assert.equal(child.status, 0, child.stderr);
		const line = child.stdout.split(/\r?\n/).find((entry) => entry.startsWith("CHILD "));
		assert.ok(line, `missing CHILD result: ${child.stdout}`);
		const result = JSON.parse(line.slice("CHILD ".length)) as {
			preStatus: number;
			preBody: Record<string, unknown>;
			status: number;
			body: Record<string, unknown>;
			bootState: string;
			admissionPool: boolean;
			catalog: boolean;
			plugins: boolean;
		};
		assert.equal(result.preStatus, 503);
		assert.equal(result.preBody.retryable, true);
		assert.equal(result.status, 503);
		assert.equal(result.body.ok, false);
		assert.equal(result.body.retryable, false);
		assert.equal(result.body.code, "BOOT_FAILED");
		assert.match(String(result.body.error ?? ""), /injected initializeRuntimeServices failure/);
		assert.equal(result.bootState, "failed");
		assert.equal(result.admissionPool, false);
		assert.equal(result.catalog, false);
		assert.equal(result.plugins, false);
	});

	it("instrumentation.ts orders initializeRuntimeServices before catalog/plugins/service-ready", () => {
		const source = fs.readFileSync(path.join(REPO_ROOT, "instrumentation.ts"), "utf8");
		const runtime = source.indexOf("initializeRuntimeServices()");
		const catalog = source.indexOf("initializeModelCatalog()");
		const plugins = source.indexOf("initializePlugins()");
		const ready = source.indexOf("markProfileServiceReady(PATHS.data)");
		assert.ok(runtime >= 0, "initializeRuntimeServices call missing");
		assert.ok(catalog >= 0);
		assert.ok(plugins >= 0);
		assert.ok(ready >= 0);
		assert.ok(runtime < catalog, "initializeRuntimeServices must run before the model catalog");
		assert.ok(catalog < plugins, "catalog init must stay inside the guarded core-runtime try");
		assert.ok(plugins < ready, "service-ready must be marked only after plugins");
		assert.match(source, /quarantineProfile\(PATHS\.data, error, "BOOT_FAILED"\)/);
	});

	it("all 6 wired stores plus activityFeed() use only learnharness.db", async () => {
		clearAllTables();
		assert.equal(fs.existsSync(resolveAppDbPath(DATA_DIR)), true);

		const { registerJobAbort, unregisterJobAbort } = await import("../src/agent/subagents/aborts.ts");
		const chat = stores.chatStore.createChat("Cutover chat");
		const job = stores.jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "tc_cutover" });
		registerJobAbort(job.id, new AbortController());
		try {
			stores.learnerStore.upsertCompetency(makeCompetency("comp_cutover", [], []));
			stores.goalsStore.saveGoal(makeGoal("goal_cutover", ["node_cutover"]));
			stores.examSimStore.saveSimulation(makeSimulation("sim_cutover", "goal_cutover"));
			const index = rebuildActivityIndexNow();
			stores.activityIndexStore.writeIndex(index);

			assert.equal(stores.chatStore.getChat(chat.id)?.title, "Cutover chat");
			assert.equal(stores.jobStore.findJobByToolCallId(chat.id, "tc_cutover")?.kind, "research");
			assert.equal(stores.learnerStore.getCompetency("comp_cutover")?.subject, "Mathematics");
			assert.equal(stores.goalsStore.getGoal("goal_cutover")?.id, "goal_cutover");
			assert.equal(stores.examSimStore.getSimulation("sim_cutover")?.goalId, "goal_cutover");
			assert.ok(stores.activityIndexStore.readIndex());

			const feed = activityFeed();
			assert.equal(feed.jobs.length, 1);
			assert.equal(feed.jobs[0]?.title, "Cutover chat");
			assert.ok(fs.existsSync(resolveAppDbPath(DATA_DIR)));
			assertNoLegacyStoreFiles();
			assert.equal(hasOpenAppDb(DATA_DIR), true);
		} finally {
			unregisterJobAbort(job.id);
		}
	});
});

// ── AC2: deleteGoal cascade ────────────────────────────────────────────────

interface DeleteGoalFixture {
	chatWithGoal: string;
	chatNodeOnly: string;
	chatSurvivor: string;
	chatSqlOnly: string;
}

function seedDeleteGoalFixture(): DeleteGoalFixture {
	clearAllTables();
	stores.goalsStore.saveGoal(makeGoal("goal_del", ["node_1", "node_2"]));
	stores.goalsStore.saveGoal(makeGoal("goal_keep", ["node_1"]));
	stores.learnerStore.upsertCompetency(
		makeCompetency("comp_shared", ["goal_del", "goal_keep"], ["node_1", "node_2"]),
	);
	stores.learnerStore.upsertCompetency(makeCompetency("comp_only", ["goal_del"], ["node_2"]));
	stores.examSimStore.saveSimulation(makeSimulation("sim_del", "goal_del"));
	stores.examSimStore.saveSimulation(makeSimulation("sim_keep", "goal_keep"));

	const chatWithGoal = stores.chatStore.createChat("With goal", undefined, {
		goalId: "goal_del",
		roadmapNodeId: "node_2",
		subject: "Mathematics",
		topic: "Algebra",
		competencyIds: ["comp_only"],
	}).id;
	const chatNodeOnly = stores.chatStore.createChat("Node only", undefined, {
		roadmapNodeId: "node_1",
		subject: "Mathematics",
		topic: "Algebra",
	}).id;
	const chatSurvivor = stores.chatStore.createChat("Survivor", undefined, {
		goalId: "goal_keep",
		roadmapNodeId: "node_1",
		subject: "Mathematics",
		topic: "Algebra",
	}).id;
	const chatSqlOnly = stores.chatStore.createChat("SQL only").id;
	getAppDb(DATA_DIR)
		.prepare(
			"UPDATE chats SET goal_id = ?, roadmap_node_id = ?, learning_context_json = NULL WHERE id = ?",
		)
		.run("goal_del", "node_2", chatSqlOnly);

	stores.learnerStore.saveObservations([
		makeObservation("obs_goal", { goalId: "goal_del", roadmapNodeId: "node_2" }),
		makeObservation("obs_shared_node", { roadmapNodeId: "node_1" }),
		makeObservation("obs_deleted_node", { roadmapNodeId: "node_2" }),
	]);
	stores.learnerStore.appendEvidenceBatch!([
		makeEvidence("ev_goal", { goalId: "goal_del", roadmapNodeId: "node_2" }),
		makeEvidence("ev_node", { roadmapNodeId: "node_2" }),
		makeEvidence("ev_survivor", { goalId: "goal_keep", roadmapNodeId: "node_1" }),
		makeEvidence("ev_shared_node", { roadmapNodeId: "node_1" }),
	]);

	return { chatWithGoal, chatNodeOnly, chatSurvivor, chatSqlOnly };
}

describe("AC2 deleteGoal cross-store transaction", () => {
	it("success cleans goals, competencies, exam sims, chats, observations and evidence (columns + JSON)", async () => {
		const fixture = seedDeleteGoalFixture();
		const { result, events } = await captureEvents(() => deleteGoal("goal_del"));
		assert.equal(result, true);

		assert.deepEqual(stores.goalsStore.listGoals().map((goal) => goal.id), ["goal_keep"]);

		const shared = stores.learnerStore.getCompetency("comp_shared");
		assert.deepEqual(shared?.goalIds, ["goal_keep"]);
		assert.deepEqual(shared?.roadmapNodeIds, ["node_1"], "node_1 survives through goal_keep");
		const only = stores.learnerStore.getCompetency("comp_only");
		assert.deepEqual(only?.goalIds, []);
		assert.deepEqual(only?.roadmapNodeIds, []);

		assert.equal(stores.examSimStore.getSimulation("sim_del")?.goalId, undefined);
		assert.equal(stores.examSimStore.getSimulation("sim_keep")?.goalId, "goal_keep");

		const withGoal = stores.chatStore.getChat(fixture.chatWithGoal);
		assert.equal(withGoal?.learningContext?.goalId, undefined);
		assert.equal(withGoal?.learningContext?.roadmapNodeId, undefined);
		const nodeOnly = stores.chatStore.getChat(fixture.chatNodeOnly);
		assert.equal(nodeOnly?.learningContext?.roadmapNodeId, "node_1", "shared node stays on unrelated chat");
		const survivor = stores.chatStore.getChat(fixture.chatSurvivor);
		assert.equal(survivor?.learningContext?.goalId, "goal_keep");
		assert.equal(survivor?.learningContext?.roadmapNodeId, "node_1");

		const sqlRow = getAppDb(DATA_DIR)
			.prepare("SELECT goal_id, roadmap_node_id, learning_context_json FROM chats WHERE id = ?")
			.get(fixture.chatSqlOnly) as {
			goal_id: string | null;
			roadmap_node_id: string | null;
			learning_context_json: string | null;
		};
		assert.equal(sqlRow.goal_id, null);
		assert.equal(sqlRow.roadmap_node_id, null);
		assert.deepEqual(JSON.parse(sqlRow.learning_context_json ?? "{}"), {});

		const observations = stores.learnerStore.listObservations() as ContextObservation[];
		const byId = new Map(observations.map((observation) => [observation.id, observation]));
		assert.equal("goalId" in (byId.get("obs_goal") ?? {}), false);
		assert.equal("roadmapNodeId" in (byId.get("obs_goal") ?? {}), false);
		assert.notEqual(byId.get("obs_goal")?.updatedAt, NOW, "touched observations bump updatedAt");
		assert.equal(byId.get("obs_shared_node")?.roadmapNodeId, "node_1");
		assert.equal(byId.get("obs_shared_node")?.updatedAt, NOW);
		assert.equal("roadmapNodeId" in (byId.get("obs_deleted_node") ?? {}), false);
		assert.notEqual(byId.get("obs_deleted_node")?.updatedAt, NOW);

		const evidence = getAppDb(DATA_DIR)
			.prepare("SELECT id, goal_id, roadmap_node_id, payload_json FROM evidence ORDER BY id")
			.all() as Array<{
			id: string;
			goal_id: string | null;
			roadmap_node_id: string | null;
			payload_json: string;
		}>;
		const evidenceById = new Map(evidence.map((row) => [row.id, row]));
		const evGoal = evidenceById.get("ev_goal");
		assert.equal(evGoal?.goal_id, null);
		assert.equal(evGoal?.roadmap_node_id, null);
		const evGoalPayload = JSON.parse(evGoal?.payload_json ?? "{}") as Record<string, unknown>;
		assert.equal("goalId" in evGoalPayload, false);
		assert.equal("roadmapNodeId" in evGoalPayload, false);
		const evNode = evidenceById.get("ev_node");
		assert.equal(evNode?.roadmap_node_id, null);
		assert.equal("roadmapNodeId" in (JSON.parse(evNode?.payload_json ?? "{}") as Record<string, unknown>), false);
		const evSurvivor = evidenceById.get("ev_survivor");
		assert.equal(evSurvivor?.goal_id, "goal_keep");
		assert.equal(evSurvivor?.roadmap_node_id, "node_1");
		const evShared = evidenceById.get("ev_shared_node");
		assert.equal(evShared?.roadmap_node_id, "node_1");

		assert.equal(countEvents(events, "learner-memory-changed"), 1);
		assert.equal(countEvents(events, "exam-sim-changed"), 1);
		assert.equal(countEvents(events, "chats-changed"), 1);
		assert.equal(countEvents(events, "goals-changed"), 1);
		assert.equal(events.length, 4);
	});

	const boundaries: Array<{ name: string; inject: () => () => void }> = [
		{
			name: "competencies",
			inject: () => {
				const original = stores.learnerStore.saveCompetencies;
				stores.learnerStore.saveCompetencies = () => {
					throw new Error("injected competencies failure");
				};
				return () => {
					stores.learnerStore.saveCompetencies = original;
				};
			},
		},
		{
			name: "exam_simulations",
			inject: () => {
				const original = stores.examSimStore.saveSimulation;
				stores.examSimStore.saveSimulation = () => {
					throw new Error("injected exam sim failure");
				};
				return () => {
					stores.examSimStore.saveSimulation = original;
				};
			},
		},
		{
			name: "chats",
			inject: () => {
				const original = stores.chatStore.saveLearningContext;
				stores.chatStore.saveLearningContext = () => {
					throw new Error("injected chat context failure");
				};
				return () => {
					stores.chatStore.saveLearningContext = original;
				};
			},
		},
		{
			name: "observations",
			inject: () => {
				const original = stores.learnerStore.saveObservations;
				stores.learnerStore.saveObservations = () => {
					throw new Error("injected observations failure");
				};
				return () => {
					stores.learnerStore.saveObservations = original;
				};
			},
		},
		{
			name: "evidence",
			inject: () => {
				const restore = injectPrepareFailure((sql) => /UPDATE\s+evidence/i.test(sql));
				return restore;
			},
		},
	];

	for (const boundary of boundaries) {
		it(`fault at ${boundary.name} rolls back every table and emits 0 events`, async () => {
			seedDeleteGoalFixture();
			const before = dbSnapshot();
			const restore = boundary.inject();
			let outcome: { error: unknown; events: ServerEvent[] };
			try {
				outcome = await captureEventsExpectThrow(() => deleteGoal("goal_del"));
			} finally {
				restore();
			}
			assert.match((outcome.error as Error).message, /injected|injected SQL|failure/i);
			assert.equal(outcome.events.length, 0, "rollback must emit 0 events");
			assert.equal(dbSnapshot(), before, "every cascade table must roll back completely");
		});
	}
});

// ── AC2: archiveCompetency cascade ────────────────────────────────────────

function seedArchiveFixture(): { competencyId: string } {
	clearAllTables();
	const competency = makeCompetency("comp_archive", ["goal_archive"], ["node_archive"]);
	stores.learnerStore.upsertCompetency(competency);
	stores.learnerStore.saveWatchpoints([
		makeWatchpoint("wp_only", ["comp_archive"]),
		makeWatchpoint("wp_shared", ["comp_archive", "comp_other"]),
	]);
	stores.learnerStore.saveObservations([
		makeObservation("obs_archive", {}, ["comp_archive"]),
		makeObservation("obs_keep", {}, ["comp_other"]),
	]);
	stores.goalsStore.saveGoal(makeGoal("goal_archive", ["node_archive"]));
	const goal = stores.goalsStore.getGoal("goal_archive");
	if (goal) {
		goal.nodes = goal.nodes.map((node) => ({ ...node, competencyIds: ["comp_archive", "comp_other"] }));
		stores.goalsStore.saveGoal(goal);
	}
	return { competencyId: "comp_archive" };
}

describe("AC2 archiveCompetency cross-store transaction", () => {
	it("success archives and cleans watchpoints, observations and goals", async () => {
		const { competencyId } = seedArchiveFixture();
		const { result, events } = await captureEvents(() => archiveCompetency(competencyId));
		assert.equal(result?.id, competencyId);
		assert.equal(result?.archived, true);

		const watchpoints = stores.learnerStore.listWatchpoints();
		const wpOnly = watchpoints.find((entry) => entry.id === "wp_only");
		assert.deepEqual(wpOnly?.competencyIds, []);
		assert.equal(wpOnly?.status, "dismissed");
		const wpShared = watchpoints.find((entry) => entry.id === "wp_shared");
		assert.deepEqual(wpShared?.competencyIds, ["comp_other"]);
		assert.equal(wpShared?.status, "active");

		const observations = stores.learnerStore.listObservations();
		assert.deepEqual(observations.find((entry) => entry.id === "obs_archive")?.competencyIds, []);
		assert.deepEqual(observations.find((entry) => entry.id === "obs_keep")?.competencyIds, ["comp_other"]);

		const goal = stores.goalsStore.getGoal("goal_archive");
		assert.deepEqual(goal?.nodes[0]?.competencyIds, ["comp_other"]);

		assert.equal(countEvents(events, "goals-changed"), 1);
		assert.equal(countEvents(events, "learner-memory-changed"), 1);
		assert.equal(events.length, 2);
	});

	const boundaries: Array<{ name: string; inject: () => () => void }> = [
		{
			name: "watchpoints",
			inject: () => {
				const original = stores.learnerStore.saveWatchpoints;
				stores.learnerStore.saveWatchpoints = () => {
					throw new Error("injected watchpoints failure");
				};
				return () => {
					stores.learnerStore.saveWatchpoints = original;
				};
			},
		},
		{
			name: "observations",
			inject: () => {
				const original = stores.learnerStore.saveObservations;
				stores.learnerStore.saveObservations = () => {
					throw new Error("injected observations failure");
				};
				return () => {
					stores.learnerStore.saveObservations = original;
				};
			},
		},
		{
			name: "goals",
			inject: () => {
				const original = stores.goalsStore.saveGoal;
				stores.goalsStore.saveGoal = () => {
					throw new Error("injected goals failure");
				};
				return () => {
					stores.goalsStore.saveGoal = original;
				};
			},
		},
	];

	for (const boundary of boundaries) {
		it(`fault at ${boundary.name} rolls back atomically and emits 0 events`, async () => {
			const { competencyId } = seedArchiveFixture();
			const before = dbSnapshot();
			const restore = boundary.inject();
			let outcome: { error: unknown; events: ServerEvent[] };
			try {
				outcome = await captureEventsExpectThrow(() => archiveCompetency(competencyId));
			} finally {
				restore();
			}
			assert.match((outcome.error as Error).message, /injected/i);
			assert.equal(outcome.events.length, 0, "rollback must emit 0 events");
			assert.equal(dbSnapshot(), before);
		});
	}
});

// ── AC2: finishChatRecordDeletion cascade ────────────────────────────────

function seedChatDeletionFixture(): {
	chatId: string;
	wake: { resolved: number };
	stopAllCalls: () => number;
	restoreStopAll: () => void;
} {
	clearAllTables();
	const actualChatId = stores.chatStore.createChat("Delete me").id;

	const job1 = stores.jobStore.createJob({ kind: "research", chatId: actualChatId, toolCallId: "tc_delete_1" });
	const job2 = stores.jobStore.createJob({ kind: "research", chatId: actualChatId, toolCallId: "tc_delete_2" });
	stores.jobStore.updateJob(job1.id, { status: "done" });
	stores.jobStore.updateJob(job2.id, { status: "done" });
	stores.learnerStore.appendEvidenceBatch!([
		makeEvidence("ev_chat", { chatId: actualChatId }),
		makeEvidence("ev_other", { chatId: "chat_other" }),
	]);
	stores.goalsStore.saveGoal(makeGoal("goal_chat", [], [actualChatId, "chat_other"]));

	const index = emptyActivityIndex();
	index.sessionWatermarks[actualChatId] = {
		updatedAt: NOW,
		messageCount: 1,
		subject: "Mathematics",
		dayContributions: {},
	};
	stores.activityIndexStore.writeIndex(index);

	rememberTurnFailure(actualChatId, "previous failure notice");
	const wake = seedWakeDeliveries(actualChatId);

	const originalStopAll = sideChats.stopAll;
	let stopAllCalls = 0;
	sideChats.stopAll = () => {
		stopAllCalls++;
	};

	return {
		chatId: actualChatId,
		wake,
		stopAllCalls: () => stopAllCalls,
		restoreStopAll: () => {
			sideChats.stopAll = originalStopAll;
		},
	};
}

describe("AC2 finishChatRecordDeletion cross-store transaction", () => {
	it("success cleans jobs, chat, evidence, activity index, goals and only then runs in-memory cleanup", async () => {
		const fixture = seedChatDeletionFixture();
		const { result, events } = await captureEvents(() => deleteIdleChatRecord(fixture.chatId));
		fixture.restoreStopAll();
		assert.deepEqual(result, { ok: true });
		assert.equal(stores.chatStore.getChat(fixture.chatId), null);
		assert.equal(stores.jobStore.listJobs(fixture.chatId).length, 0);

		const evidence = stores.learnerStore.readEvidence();
		const evChat = evidence.find((entry) => entry.id === "ev_chat");
		assert.equal(evChat?.chatId, undefined);
		const evOther = evidence.find((entry) => entry.id === "ev_other");
		assert.equal(evOther?.chatId, "chat_other");

		assert.equal(stores.activityIndexStore.readIndex()?.sessionWatermarks[fixture.chatId], undefined);
		const goal = stores.goalsStore.getGoal("goal_chat");
		assert.deepEqual(goal?.linkedSessionIds, ["chat_other"]);

		assert.equal(turnFailure(fixture.chatId), undefined, "clearTurnFailure runs after commit");
		assert.equal(wakeQueueHas(fixture.chatId), false, "discardChatDeliveries runs after commit");
		assert.equal(fixture.wake.resolved, 1);
		assert.equal(fixture.stopAllCalls(), 1, "sideChats.stopAll runs after commit");

		assert.equal(countEvents(events, "jobs-changed"), 1);
		assert.equal(countEvents(events, "chats-changed"), 1);
		assert.equal(countEvents(events, "learner-memory-changed"), 1);
		assert.equal(countEvents(events, "activity-index-changed"), 1);
		assert.equal(countEvents(events, "goals-changed"), 1);
	});

	it("deleteChatSession runs the same cascade and graph-ledger choreography", async () => {
		const fixture = seedChatDeletionFixture();
		const { result } = await captureEvents(() => deleteChatSession(fixture.chatId, "preserve-graph"));
		fixture.restoreStopAll();
		assert.equal(result.ok, true);
		assert.equal(stores.chatStore.getChat(fixture.chatId), null);
		assert.equal(stores.jobStore.listJobs(fixture.chatId).length, 0);
		assert.equal(stores.learnerStore.readEvidence().find((entry) => entry.id === "ev_chat")?.chatId, undefined);
		assert.equal(stores.activityIndexStore.readIndex()?.sessionWatermarks[fixture.chatId], undefined);
		assert.equal(turnFailure(fixture.chatId), undefined);
		assert.equal(wakeQueueHas(fixture.chatId), false);
		assert.equal(fixture.stopAllCalls(), 1);
	});

	const boundaries: Array<{ name: string; inject: () => () => void }> = [
		{
			name: "chat delete",
			inject: () => {
				const original = stores.chatStore.deleteChat;
				stores.chatStore.deleteChat = () => {
					throw new Error("injected chat delete failure");
				};
				return () => {
					stores.chatStore.deleteChat = original;
				};
			},
		},
		{
			name: "evidence update",
			inject: () => injectPrepareFailure((sql) => /UPDATE\s+evidence/i.test(sql)),
		},
		{
			name: "activity index update",
			inject: () => {
				const original = stores.activityIndexStore.writeIndex;
				stores.activityIndexStore.writeIndex = () => {
					throw new Error("injected activity index failure");
				};
				return () => {
					stores.activityIndexStore.writeIndex = original;
				};
			},
		},
		{
			name: "goals update",
			inject: () => {
				const original = stores.goalsStore.saveGoal;
				stores.goalsStore.saveGoal = () => {
					throw new Error("injected goals failure");
				};
				return () => {
					stores.goalsStore.saveGoal = original;
				};
			},
		},
	];

	for (const boundary of boundaries) {
		it(`fault at ${boundary.name} rolls back atomically, emits 0 events and skips in-memory cleanup`, async () => {
			const fixture = seedChatDeletionFixture();
			const before = dbSnapshot();
			const restore = boundary.inject();
			let outcome: { error: unknown; events: ServerEvent[] };
			try {
				outcome = await captureEventsExpectThrow(() => deleteIdleChatRecord(fixture.chatId));
			} finally {
				restore();
				fixture.restoreStopAll();
			}
			assert.match((outcome.error as Error).message, /injected/i);
			assert.equal(outcome.events.length, 0, "rollback must emit 0 events");
			assert.equal(dbSnapshot(), before, "jobs + chat + evidence + activity + goals must roll back");
			assert.equal(turnFailure(fixture.chatId), "previous failure notice");
			assert.equal(wakeQueueHas(fixture.chatId), true);
			assert.equal(fixture.wake.resolved, 0);
			assert.equal(fixture.stopAllCalls(), 0);
		});
	}
});

// ── AC2: updateSessionLearningContext transaction + PATCH route ───────────

function seedSessionContextFixture(): string {
	clearAllTables();
	const chatId = stores.chatStore.createChat("Context chat", undefined, {
		subject: "Mathematics",
		topic: "Algebra",
		competencyIds: [],
	}).id;
	stores.activityIndexStore.writeIndex(emptyActivityIndex());
	return chatId;
}

describe("AC2 updateSessionLearningContext transaction", () => {
	it("success commits competency + context + activity index and emits activity-index-changed exactly once", async () => {
		const chatId = seedSessionContextFixture();
		const { result, events } = await captureEvents(() =>
			updateSessionLearningContext(chatId, { subject: "Physics", topic: "Mechanics" }),
		);
		assert.ok(result);
		assert.equal(result?.subject, "Physics");
		assert.equal(result?.topic, "Mechanics");

		const chat = stores.chatStore.getChat(chatId);
		assert.equal(chat?.learningContext?.subject, "Physics");
		assert.equal(chat?.learningContext?.topic, "Mechanics");
		assert.equal(chat?.learningContext?.topicSource, "manual");
		const competencyId = chat?.learningContext?.competencyIds?.[0];
		assert.ok(competencyId);
		assert.equal(stores.learnerStore.getCompetency(competencyId)?.subject, "Physics");
		assert.ok(stores.activityIndexStore.readIndex()?.sessionWatermarks[chatId]);
		assert.equal(countEvents(events, "activity-index-changed"), 1, "no duplicate manual emission");
		assert.equal(countEvents(events, "learner-memory-changed"), 1);
	});

	it("returns null for an unknown chat", () => {
		assert.equal(updateSessionLearningContext("chat_unknown", { subject: "Physics" }), null);
	});

	const boundaries: Array<{ name: string; inject: () => () => void }> = [
		{
			name: "saveLearningContext",
			inject: () => {
				const original = stores.chatStore.saveLearningContext;
				stores.chatStore.saveLearningContext = () => {
					throw new Error("injected saveLearningContext failure");
				};
				return () => {
					stores.chatStore.saveLearningContext = original;
				};
			},
		},
		{
			name: "updateActivityIndexForChat",
			inject: () => {
				const original = stores.activityIndexStore.writeIndex;
				stores.activityIndexStore.writeIndex = () => {
					throw new Error("injected activity index failure");
				};
				return () => {
					stores.activityIndexStore.writeIndex = original;
				};
			},
		},
	];

	for (const boundary of boundaries) {
		it(`fault at ${boundary.name} rolls back competency, chat context and activity index with 0 events`, async () => {
			const chatId = seedSessionContextFixture();
			const before = dbSnapshot();
			const restore = boundary.inject();
			let outcome: { error: unknown; events: ServerEvent[] };
			try {
				outcome = await captureEventsExpectThrow(() =>
					updateSessionLearningContext(chatId, { subject: "Physics", topic: "Mechanics" }),
				);
			} finally {
				restore();
			}
			assert.match((outcome.error as Error).message, /injected/i);
			assert.equal(outcome.events.length, 0);
			assert.equal(dbSnapshot(), before);
		});
	}

	it("PATCH /api/learner/memory (session_context) emits activity-index-changed exactly once", async () => {
		const chatId = seedSessionContextFixture();
		const request = new Request("http://localhost/api/learner/memory", {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "session_context",
				chatId,
				subject: "Chemistry",
				topic: "Bonds",
			}),
		});
		const { result: response, events } = await captureEvents(() => memoryPatch(request));
		assert.equal(response.status, 200);
		const body = (await response.json()) as { panel?: { subject?: string; topic?: string } };
		assert.equal(body.panel?.subject, "Chemistry");
		assert.equal(body.panel?.topic, "Bonds");
		assert.equal(countEvents(events, "activity-index-changed"), 1, "route must not duplicate the index emission");
		assert.equal(countEvents(events, "learner-memory-changed"), 1);
	});
});

// ── AC3: legacyRepairV080At survives a successful curator run ─────────────

describe("AC3 legacyRepairV080At curator-state merge", () => {
	it("keeps legacyRepairV080At and clears a stale lastError after success", async () => {
		clearAllTables();
		stores.learnerStore.upsertCompetency(makeCompetency("comp_curator", [], []));
		stores.learnerStore.appendEvidence(makeEvidence("ev_curator"));
		stores.learnerStore.writeCuratorState({
			legacyRepairV080At: "2026-10-01T00:00:00.000Z",
			lastRunAt: "2026-10-02T00:00:00.000Z",
			lastStatus: "error",
			lastError: "stale failure",
			lastSummary: "old",
		});

		const model: import("@earendil-works/pi-ai").Model<any> = {
			id: "curator-mock",
			name: "curator-mock",
			api: "openai-responses",
			provider: "mock",
			baseUrl: "http://mock.invalid",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128_000,
			maxTokens: 4096,
		};
		const { createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");
		const engine: import("../src/agent/models.ts").PiEngine = {
			model,
			level: "off",
			streamFn: () => {
				const stream = createAssistantMessageEventStream();
				const message: import("@earendil-works/pi-ai").AssistantMessage = {
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: "curator_call_1",
							name: "submit_memory_diff",
							arguments: {
								summary: "Reviewed recent learning history.",
								watchpointUpserts: [],
								watchpointResolutions: [],
								observationUpserts: [],
							},
						},
					],
					api: model.api,
					provider: model.provider,
					model: model.id,
					usage: {
						input: 10,
						output: 5,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 15,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "toolUse",
					timestamp: Date.now(),
				};
				queueMicrotask(() => {
					stream.push({ type: "done", reason: "toolUse", message });
					stream.end(message);
				});
				return stream;
			},
		};

		const result = await runMemoryCuratorNow({ force: true, engine });
		assert.equal(result.status, "ok", JSON.stringify(result));
		const state = stores.learnerStore.readCuratorState();
		assert.equal(state.legacyRepairV080At, "2026-10-01T00:00:00.000Z");
		assert.equal(state.lastError, undefined);
		assert.equal(state.lastStatus, "ok");
		assert.equal(state.lastSummary, "Reviewed recent learning history.");
	});
});

// ── AC4: static import guard + globalThis library queue ───────────────────

function listSourceFiles(root: string): string[] {
	const out: string[] = [];
	for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
		const full = path.join(root, entry.name);
		if (entry.isDirectory()) {
			out.push(...listSourceFiles(full));
		} else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
			out.push(full);
		}
	}
	return out;
}

describe("AC4 static import guard and library queue cutover", () => {
	it("no live src/server or app file imports the legacy JSON stores", () => {
		const legacy = /(?:^|\/)store\/(chats|jobs|learner|goals|exam-sim|activity-index)\.ts$/;
		const files = [...listSourceFiles(path.join(REPO_ROOT, "src", "server")), ...listSourceFiles(path.join(REPO_ROOT, "app"))];
		assert.ok(files.length > 0);
		const violations: string[] = [];
		for (const file of files) {
			const relative = path.relative(REPO_ROOT, file).replace(/\\/g, "/");
			if (relative === "src/server/backups.ts" || relative === "src/server/migration.ts") continue;
			const source = fs.readFileSync(file, "utf8");
			const importSpecifiers = [
				...source.matchAll(/from\s+["']([^"']+)["']/g),
				...source.matchAll(/import\s*\(\s*["']([^"']+)["']/g),
			].map((match) => match[1] ?? "");
			for (const specifier of importSpecifiers) {
				const normalized = specifier.replace(/\\/g, "/");
				if (legacy.test(normalized)) violations.push(`${relative} -> ${specifier}`);
			}
		}
		assert.deepEqual(violations, [], `legacy JSON store imports remain:\n${violations.join("\n")}`);
		assert.equal(
			legacy.test("../store/exam-sim-summary.ts"),
			false,
			"guard must not falsely flag exam-sim-summary.ts",
		);
	});

	it("enqueueLibraryWork shares the globalThis 'library' queue with enqueueNamedSerialWork", async () => {
		const order: string[] = [];
		await Promise.all([
			enqueueLibraryWork(async () => {
				await new Promise((resolve) => setTimeout(resolve, 20));
				order.push("library");
			}),
			enqueueNamedSerialWork("library", () => {
				order.push("named");
			}),
		]);
		assert.deepEqual(order, ["library", "named"], "both entrypoints must serialize on the same globalThis queue");

		const second: string[] = [];
		const all = withAllProfileWorkQueues(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
			second.push("all-queues");
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		const library = enqueueLibraryWork(() => {
			second.push("library");
		});
		await Promise.all([all, library]);
		assert.deepEqual(second, ["all-queues", "library"], "withAllProfileWorkQueues must hold the same library lock");

		const source = fs.readFileSync(path.join(REPO_ROOT, "src", "server", "library.ts"), "utf8");
		assert.match(source, /enqueueNamedSerialWork\(\s*["']library["']/);
		assert.doesNotMatch(source, /let\s+libraryQueue/);
	});

	it("activity-index service functions stay strictly synchronous", () => {
		const source = fs.readFileSync(path.join(REPO_ROOT, "src", "server", "activity-index.ts"), "utf8");
		assert.doesNotMatch(source, /\bawait\b/);
		assert.doesNotMatch(source, /from\s+["']\.\.\/core\/events\.ts["']/);
		assert.match(source, /emitAppDbEvent/);
	});
});
