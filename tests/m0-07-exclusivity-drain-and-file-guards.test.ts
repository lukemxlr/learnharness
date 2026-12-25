import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

// Isolate LH_DATA_DIR BEFORE importing any config/store/server module so real profiles are never touched.
const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-07-t3-"));
const DATA_DIR = path.join(TEST_ROOT, "profile");
fs.mkdirSync(DATA_DIR, { recursive: true });
process.env.LH_DATA_DIR = DATA_DIR;
(process.env as Record<string, string | undefined>).NODE_ENV = "test";

const { writeBytesAtomicSync, writeFileAtomicSync, renameRetryingSync } = await import("../src/store/atomic-write.ts");
const { closeAppDb } = await import("../src/store/sqlite/db.ts");
const {
	beginLongRunningProfileOperation,
	endLongRunningProfileOperation,
	getMaintenancePhase,
	hasActiveLongRunningOperations,
	ProfileExclusiveLockError,
	ProfileNotBootstrappedError,
	ProfileQuarantinedError,
	quarantineProfile,
	releaseAllProfileLocks,
	resetProfileLifecycleForTest,
	setMaintenancePhase,
	withExclusiveProfileLock,
	withExclusiveProfileLockSync,
	withLongRunningProfileOperation,
} = await import("../src/store/sqlite/profile-lock.ts");
const { enqueueNamedSerialWork } = await import("../src/store/sqlite/queues.ts");
const { enqueueSqliteGoalWork } = await import("../src/store/sqlite/goals.ts");
const { enqueueSqliteLearnerWork } = await import("../src/store/sqlite/learner.ts");
const { enqueueSqliteExamSimWork } = await import("../src/store/sqlite/exam-sim.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { assertNoActiveLearningWork, BackupConflictError } = await import("../src/server/backup-guards.ts");
const { createBackupSnapshotV2, restoreFromArchiveSourceV2Async } = await import("../src/server/backups-v2.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { ensureCompacted, hasAnyCompactionInFlight, kickCompaction } = await import("../src/server/compaction.ts");
const { fireJobAbort, registerJobAbort, unregisterJobAbort } = await import("../src/agent/subagents/aborts.ts");
const { createExtractionPipeline } = await import("../src/agent/subagents/extraction.ts");
const { registerPluginWorkerActivity } = await import("../src/server/plugin-worker-activity.ts");
const { createPluginHost, hasActivePluginCalls, PluginHostError } = await import("../src/server/plugin-host.ts");
const { createPluginTransport } = await import("../src/server/plugin-transport.ts");
const { themeStore } = await import("../src/store/themes.ts");
const { promptOverrides } = await import("../src/store/prompt-overrides.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { storeAttachment } = await import("../src/server/attachments.ts");
const {
	createLibraryFolder,
	deleteLibraryEntry,
	enqueueLibraryWork,
	moveOrRenameLibraryEntry,
	reconcileLibraryCatalog,
	uploadToLibrary,
} = await import("../src/server/library.ts");
const { getOrBuildActivityIndex } = await import("../src/server/activity-index.ts");
const { stores } = await import("../src/server/stores.ts");
const {
	clarifyExamSimulationTask,
	commitExamSimulationToMemory,
	submitAndGradeExamSimulation,
} = await import("../src/server/exam-sim.ts");
const { adjustEvidenceEntry, ensureCompetency, runMemoryCuratorNow } = await import("../src/server/learner-memory.ts");

function createBarrier() {
	let release!: () => void;
	const promise = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { promise, release };
}

function makeMinimalValidPng(): Buffer {
	return Buffer.from([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
		0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
		0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
		0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
		0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
		0x42, 0x60, 0x82,
	]);
}

function createTestPluginPackage(pluginsDir: string, id: string, backendCode: string): void {
	const distDir = path.join(pluginsDir, id, "dist");
	fs.mkdirSync(distDir, { recursive: true });
	fs.writeFileSync(
		path.join(distDir, "manifest.json"),
		JSON.stringify({
			id,
			name: `Test Plugin ${id}`,
			version: "1.0.0",
			apiVersion: 1,
			minAppVersion: "0.3.0",
			backend: "backend.cjs",
		}),
		"utf8",
	);
	fs.writeFileSync(path.join(distDir, "backend.cjs"), backendCode, "utf8");
}

function makeSyntheticExamSim(id: string) {
	const now = new Date().toISOString();
	return {
		id,
		goalId: "goal_t3_1",
		subject: "Probability",
		title: "T3 Drain Mock Exam",
		status: "graded" as const,
		createdAt: now,
		updatedAt: now,
		startedAt: now,
		submittedAt: now,
		gradedAt: now,
		durationMinutes: 60,
		permittedAids: [],
		tasks: [
			{
				id: "task_1",
				index: 1,
				title: "Derive Bayes rule",
				prompt: "State and prove Bayes theorem.",
				maxPoints: 10,
				competencyIds: ["comp_t3_1"],
				nodeIds: ["node_1"],
				type: "short_answer" as const,
				expectedSolution: "P(A|B) = P(B|A)P(A)/P(B)",
				gradingRubric: "Full credit for derivation",
			},
		],
		answers: { task_1: { text: "P(A|B) = P(B|A)P(A)/P(B)" } },
		grades: {
			task_1: {
				score: 9,
				maxPoints: 10,
				feedback: "Solid derivation.",
				misconceptions: [],
				competencyVerdicts: [{ competencyId: "comp_t3_1", outcome: "pass" as const, note: "Correct" }],
			},
		},
		totalScore: 9,
		maxScore: 10,
		percentage: 90,
		committedToMemoryAt: undefined,
	};
}

let bootLease: { release(): void } | null = null;
let baselineArchive: Buffer;
let baselineChatId = "";

before(() => {
	const boot = bootstrapProfileStorage(DATA_DIR);
	assert.equal(boot.ok, true, `Expected bootstrap to succeed: ${boot.ok ? "" : boot.error}`);
	if (boot.ok) bootLease = boot.lease;

	const created = stores.chatStore.createChat("Baseline Session");
	baselineChatId = created.id;
	const snap = createBackupSnapshotV2({ dataDir: DATA_DIR, reason: "manual", label: "t3-baseline" });
	baselineArchive = fs.readFileSync(path.join(DATA_DIR, ".backups", `${snap.id}.tar.gz`));
});

after(() => {
	setMaintenancePhase(DATA_DIR, "idle");
	closeAppDb(DATA_DIR);
	bootLease?.release();
	releaseAllProfileLocks();
	resetProfileLifecycleForTest(DATA_DIR);
	fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

describe("M0-07-T3 AC1: immediate 409 conflict on Class-A operations", () => {
	it("rejects restore immediately with 409 while a Class-A long-running op is paused at a barrier, and rejects new Class-A starts during draining/exclusive", async () => {
		const started = createBarrier();
		const unblock = createBarrier();

		const opPromise = withLongRunningProfileOperation(
			"exam-grading-barrier",
			async () => {
				started.release();
				await unblock.promise;
				return "done";
			},
			DATA_DIR,
		);
		await started.promise;
		assert.equal(hasActiveLongRunningOperations(DATA_DIR), true);

		// Restore must fail IMMEDIATELY with 409 BackupConflictError without waiting on `unblock`.
		const t0 = Date.now();
		await assert.rejects(
			() =>
				restoreFromArchiveSourceV2Async({
					source: baselineArchive,
					mode: "replace",
					dryRun: false,
					targetDir: DATA_DIR,
					safetyReason: "pre-restore",
				}),
			(err: unknown) => err instanceof BackupConflictError && err.status === 409,
		);
		assert.ok(Date.now() - t0 < 2000, "restore must fail immediately instead of waiting on Class-A barrier");

		unblock.release();
		assert.equal(await opPromise, "done");
		assert.equal(hasActiveLongRunningOperations(DATA_DIR), false);
	});

	it("rejects restore immediately for active turns, subagent jobs, compaction, plugin workers, and active plugin host.call()", async () => {
		// 1. Active turn
		assert.equal(beginTurn("chat_turn_a"), true);
		try {
			assert.throws(() => assertNoActiveLearningWork(DATA_DIR), BackupConflictError);
		} finally {
			endTurn("chat_turn_a");
		}

		// 2. Active subagent job (via globalThis bridge, 0 store/server imports in src/agent)
		// Also verify fireJobAbort keeps Class-A active until unregisterJobAbort runs in finally.
		const ac = new AbortController();
		registerJobAbort("job_a", ac);
		try {
			assert.throws(() => assertNoActiveLearningWork(DATA_DIR), BackupConflictError);
			assert.equal(fireJobAbort("job_a"), true);
			assert.equal(ac.signal.aborted, true);
			assert.equal(hasActiveLongRunningOperations(DATA_DIR), true, "Class-A op must stay held until unregisterJobAbort");
			assert.throws(() => assertNoActiveLearningWork(DATA_DIR), BackupConflictError);
		} finally {
			unregisterJobAbort("job_a");
		}
		assert.equal(hasActiveLongRunningOperations(DATA_DIR), false);

		// 3. Active compaction paused at a barrier
		const compStarted = createBarrier();
		const compRelease = createBarrier();
		const longMsg = "x".repeat(12_000);
		const fakeChat = {
			id: "chat_comp_a",
			title: "Compaction Chat",
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
			tree: undefined,
			messages: Array.from({ length: 24 }, (_, i) => ({
				id: `m_${i}`,
				role: i % 2 === 0 ? "user" : "assistant",
				content: i % 2 === 0 ? `${longMsg} ${i}` : [{ type: "text", text: `${longMsg} ${i}` }],
				timestamp: Date.now() + i,
			})),
		};
		const fakeChatStore = {
			getChat: () => fakeChat,
			saveMessages: () => {},
			appendTurnUsage: () => {},
		};
		const compRun = ensureCompacted(
			{
				chatStore: fakeChatStore as never,
				engine: { model: { provider: "test" } } as never,
				modelId: "test:model",
				kind: "teach",
				thresholdTokens: 10,
				systemPromptTokens: 10,
				summarize: async () => {
					compStarted.release();
					await compRelease.promise;
					return {
						summary: "",
						usage: {
							input: 1,
							output: 1,
							cacheRead: 0,
							cacheWrite: 0,
							totalTokens: 2,
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
						},
					};
				},
			},
			"chat_comp_a",
		);
		await Promise.race([
			compStarted.promise,
			compRun.then(() => {
				throw new Error("ensureCompacted exited without invoking summarize");
			}),
		]);
		assert.equal(hasAnyCompactionInFlight(), true);
		assert.throws(() => assertNoActiveLearningWork(DATA_DIR), BackupConflictError);
		compRelease.release();
		await compRun;
		assert.equal(hasAnyCompactionInFlight(), false);

		// 4. Active plugin worker
		const workerAc = new AbortController();
		const reportWorker = registerPluginWorkerActivity({
			pluginId: "test-worker-plugin",
			pluginName: "Test Worker",
			signal: workerAc.signal,
			cancel: () => {},
		});
		reportWorker({
			id: "task-1",
			definitionId: "def-1",
			status: "running",
			createdAt: Date.now(),
			updatedAt: Date.now(),
		} as never);
		try {
			assert.throws(() => assertNoActiveLearningWork(DATA_DIR), BackupConflictError);
		} finally {
			workerAc.abort();
		}

		// 5. Active plugin host.call() paused at a barrier
		const pluginsDir = path.join(DATA_DIR, "plugins");
		fs.mkdirSync(pluginsDir, { recursive: true });
		const callStarted = createBarrier();
		const callRelease = createBarrier();
		(globalThis as Record<string, unknown>).__t3PluginBarrier = { callStarted, callRelease };
		createTestPluginPackage(
			pluginsDir,
			"t3-barrier-plugin",
			`exports.activate = (ctx) => {
				ctx.handle("wait", async () => {
					const b = globalThis.__t3PluginBarrier;
					b.callStarted.release();
					await b.callRelease.promise;
					return { ok: true };
				});
			};\n`,
		);
		const host = createPluginHost({
			directory: pluginsDir,
			appVersion: "0.9.0",
			createServices: () => ({
				learning: {} as never,
				inference: {} as never,
				agents: { dispose() {} } as never,
				workers: { dispose() {} } as never,
				createBackgroundTool: () => ({}) as never,
			}),
		});
		await host.initialize();
		await host.setEnabled("t3-barrier-plugin", true);
		const callPromise = host.call("t3-barrier-plugin", "wait", {});
		await callStarted.promise;
		assert.equal(hasActivePluginCalls(), true);
		assert.throws(() => assertNoActiveLearningWork(DATA_DIR), BackupConflictError);
		callRelease.release();
		assert.deepEqual(await callPromise, { ok: true });
		assert.equal(hasActivePluginCalls(), false);
		await host.dispose();
		delete (globalThis as Record<string, unknown>).__t3PluginBarrier;
	});

	it("rejects new Class-A starts synchronously during draining/exclusive/reloading (turns, jobs, extraction, exam-sim, curator, compaction)", async () => {
		for (const phase of ["draining", "exclusive", "reloading"] as const) {
			setMaintenancePhase(DATA_DIR, phase);
			try {
				assert.throws(
					() => beginLongRunningProfileOperation(DATA_DIR, `test-${phase}`),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				assert.throws(
					() => beginTurn(`chat_${phase}`),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				assert.throws(
					() => registerJobAbort(`job_${phase}`, new AbortController()),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				const pipeline = createExtractionPipeline({
					chatStore: stores.chatStore,
					graphStore,
				});
				await assert.rejects(
					() => pipeline.runExtraction("chat_baseline"),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				await assert.rejects(
					() => submitAndGradeExamSimulation("nonexistent_sim"),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				await assert.rejects(
					() => clarifyExamSimulationTask("nonexistent_sim", "task_1", "Question?"),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				await assert.rejects(
					() => runMemoryCuratorNow({ force: true }),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				await assert.rejects(
					() =>
						adjustEvidenceEntry("ev_nonexistent", {
							action: "re_evaluate",
							reasonCategory: "other",
						}),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				// Fire-and-forget kickCompaction silently skips during maintenance (never throws or starts).
				let built = false;
				kickCompaction(() => {
					built = true;
					return null;
				}, "chat_baseline");
				assert.equal(built, false, `kickCompaction must not start during ${phase}`);
			} finally {
				setMaintenancePhase(DATA_DIR, "idle");
			}
		}
	});
});

describe("M0-07-T3 AC2: deadlock-free Class-B drain (Learner -> ExamSim)", () => {
	it("drains an already-admitted Learner -> ExamSim continuation without deadlock while rejecting new Class-A & Class-B roots with 409", async () => {
		const events: string[] = [];
		const learnerPaused = createBarrier();
		const resumeLearner = createBarrier();

		// Seed competency & graded simulation so real `commitExamSimulationToMemory` can also be verified.
		const comp = ensureCompetency({ subject: "Probability", topic: "Bayes Theorem" });
		const sim = makeSyntheticExamSim("sim_drain_1");
		sim.tasks[0]!.competencyIds = [comp.id];
		sim.grades.task_1.competencyVerdicts[0]!.competencyId = comp.id;
		stores.examSimStore.saveSimulation(sim as never);

		// Start an already-admitted Class-B Learner work item that nests into ExamSim queue.
		const admittedLearnerJob = enqueueSqliteLearnerWork(async () => {
			events.push("learner-started");
			learnerPaused.release();
			await resumeLearner.promise;
			// Must be allowed to enter nested exam-sim queue EVEN WHILE maintenancePhase === "draining"!
			const nestedResult = await enqueueSqliteExamSimWork(() => {
				events.push("nested-exam-sim-entered");
				const loaded = stores.examSimStore.getSimulation(sim.id);
				assert.ok(loaded, "nested exam-sim work must read live DB before exclusive starts");
				events.push("nested-exam-sim-finished");
				return loaded.id;
			});
			assert.equal(nestedResult, sim.id);
			events.push("learner-finished");
		});

		await learnerPaused.promise;

		// Start live restore: 0 Class-A ops active -> synchronously transitions to `draining` without 409!
		const restorePromise = restoreFromArchiveSourceV2Async({
			source: baselineArchive,
			mode: "replace",
			dryRun: false,
			targetDir: DATA_DIR,
			safetyReason: "pre-restore",
			onAfterJournalWriteForTest: () => {
				events.push("restore-exclusive-entered");
				assert.equal(getMaintenancePhase(DATA_DIR), "exclusive");
			},
		});

		// Synchronously after initiating restore, maintenancePhase must already be `draining`.
		assert.equal(getMaintenancePhase(DATA_DIR), "draining");
		events.push("restore-draining");

		// While draining, NEW root Class-A AND Class-B operations must be rejected immediately with 409.
		assert.throws(
			() => beginLongRunningProfileOperation(DATA_DIR, "new-class-a-during-drain"),
			(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
		);
		await assert.rejects(
			() => enqueueSqliteGoalWork(() => "should-not-run"),
			(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
		);
		await assert.rejects(
			() => enqueueSqliteLearnerWork(() => "should-not-run"),
			(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
		);
		await assert.rejects(
			() => enqueueSqliteExamSimWork(() => "should-not-run"),
			(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
		);
		await assert.rejects(
			() => enqueueLibraryWork(() => "should-not-run"),
			(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
		);
		await assert.rejects(
			() => commitExamSimulationToMemory(sim.id),
			(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
		);
		events.push("new-roots-rejected-409");

		// Release the paused Class-B learner job -> its nested exam-sim continuation finishes, THEN restore enters exclusive.
		resumeLearner.release();
		await admittedLearnerJob;
		const restoreResult = await restorePromise;
		events.push("restore-finished");

		assert.equal(restoreResult.dryRun, false);
		assert.equal(getMaintenancePhase(DATA_DIR), "idle");
		assert.deepEqual(events, [
			"learner-started",
			"restore-draining",
			"new-roots-rejected-409",
			"nested-exam-sim-entered",
			"nested-exam-sim-finished",
			"learner-finished",
			"restore-exclusive-entered",
			"restore-finished",
		]);
	});
});

describe("M0-07-T3 AC3: complete file-writer guards under exclusive (409) and quarantined (503)", () => {
	it("blocks every file writer, reconcileLibraryCatalog(dir, true), getOrBuildActivityIndex, and plugin host.call() BEFORE any FS side effect", async () => {
		// Prepare live files to verify byte-for-byte preservation.
		const sampleFile = path.join(DATA_DIR, "guard-sample.txt");
		const originalSampleBytes = Buffer.from("immutable-live-content\n", "utf8");
		writeFileAtomicSync(sampleFile, originalSampleBytes.toString("utf8"));

		themeStore.writeTheme("custom-guard", {
			name: "Custom Guard",
			mode: "dark",
			colors: { bg: "#111111", fg: "#eeeeee", accent: "#3366ff" } as never,
		});
		const themeFile = path.join(DATA_DIR, "themes", "custom-guard.json");
		const originalThemeBytes = fs.readFileSync(themeFile);

		promptOverrides.writeOverride("system-prompt.md", "original override\n");
		const overrideFile = path.join(DATA_DIR, "prompts", "system-prompt.md");
		const originalOverrideBytes = fs.readFileSync(overrideFile);

		const libFolder = await createLibraryFolder({ name: "GuardFolder", dataDir: DATA_DIR });
		const libCatalogPath = path.join(DATA_DIR, "library", "catalog.json");
		const originalCatalogBytes = fs.readFileSync(libCatalogPath);

		// Set up a live plugin host to test writeState (setEnabled) and late host.call().
		const pluginsDir = path.join(DATA_DIR, "plugins");
		fs.mkdirSync(pluginsDir, { recursive: true });
		let latePluginHandlerRan = false;
		(globalThis as Record<string, unknown>).__t3MarkLateHandler = () => {
			latePluginHandlerRan = true;
		};
		createTestPluginPackage(
			pluginsDir,
			"t3-guard-plugin",
			`exports.activate = (ctx) => {
				ctx.handle("mutate", async () => {
					globalThis.__t3MarkLateHandler();
					return { mutated: true };
				});
			};\n`,
		);
		const host = createPluginHost({
			directory: pluginsDir,
			appVersion: "0.9.0",
			createServices: () => ({
				learning: {} as never,
				inference: {} as never,
				agents: { dispose() {} } as never,
				workers: { dispose() {} } as never,
				createBackgroundTool: () => ({}) as never,
			}),
		});
		await host.initialize();
		await host.setEnabled("t3-guard-plugin", true);
		const transport = createPluginTransport({ getHost: async () => host, directory: pluginsDir });
		const pluginStateFile = path.join(DATA_DIR, "plugins-state.json");
		const originalPluginStateBytes = fs.readFileSync(pluginStateFile);

		// Part A: Under active exclusive lock (409)
		await withExclusiveProfileLock(DATA_DIR, "t3-file-guard-test", async () => {
			setMaintenancePhase(DATA_DIR, "exclusive");
			try {
				assert.throws(
					() => writeFileAtomicSync(sampleFile, "corrupted"),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				assert.throws(
					() => writeBytesAtomicSync(sampleFile, Buffer.from("corrupted")),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				assert.throws(
					() => themeStore.deleteTheme("custom-guard"),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				assert.throws(
					() => promptOverrides.deleteOverride("system-prompt.md"),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				assert.throws(
					() =>
						graphStore.appendNode({
							id: "n_blocked",
							name: "Blocked",
							statement: "Must not append",
							aliases: [],
							createdAt: new Date().toISOString(),
							provenance: [{ chatId: "chat_baseline", messageId: "m1" }],
						}),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				assert.throws(
					() =>
						storeAttachment({
							bytes: makeMinimalValidPng(),
							filename: "blocked.png",
							mimeType: "image/png",
							dataDir: DATA_DIR,
						}),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				assert.throws(
					() => reconcileLibraryCatalog(DATA_DIR, true),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				// Read-only reconcileLibraryCatalog(dir, false) must stay allowed without touching disk.
				const readOnlyCatalog = reconcileLibraryCatalog(DATA_DIR, false);
				assert.ok(Array.isArray(readOnlyCatalog.entries));

				await assert.rejects(
					() => moveOrRenameLibraryEntry(libFolder.id, { name: "Renamed", dataDir: DATA_DIR }),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				await assert.rejects(
					() => deleteLibraryEntry(libFolder.id, { dataDir: DATA_DIR }),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				await assert.rejects(
					() =>
						uploadToLibrary({
							files: [{ relativePath: "blocked.txt", bytes: Buffer.from("nope"), declaredMimeType: "text/plain" }],
							dataDir: DATA_DIR,
						}),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				assert.throws(
					() => getOrBuildActivityIndex(),
					(err: unknown) => err instanceof ProfileExclusiveLockError && err.status === 409,
				);
				await assert.rejects(
					() => host.setEnabled("t3-guard-plugin", false),
					(err: unknown) =>
						(err instanceof ProfileExclusiveLockError || err instanceof PluginHostError) && err.status === 409,
				);
				await assert.rejects(
					() => host.call("t3-guard-plugin", "mutate", {}),
					(err: unknown) =>
						(err instanceof ProfileExclusiveLockError || err instanceof PluginHostError) && err.status === 409,
				);
				const httpCallRes = await transport.call(
					"t3-guard-plugin",
					new Request("http://localhost/api/plugins/t3-guard-plugin/call", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ operation: "mutate", input: {} }),
					}),
				);
				assert.equal(httpCallRes.status, 409);
			} finally {
				setMaintenancePhase(DATA_DIR, "idle");
			}
		});

		assert.equal(latePluginHandlerRan, false, "late plugin handler must never execute under exclusive");
		assert.deepEqual(fs.readFileSync(sampleFile), originalSampleBytes);
		assert.deepEqual(fs.readFileSync(themeFile), originalThemeBytes);
		assert.deepEqual(fs.readFileSync(overrideFile), originalOverrideBytes);
		assert.deepEqual(fs.readFileSync(libCatalogPath), originalCatalogBytes);
		assert.deepEqual(fs.readFileSync(pluginStateFile), originalPluginStateBytes);
		assert.equal(fs.existsSync(path.join(DATA_DIR, "graph", "nodes.jsonl")), false);

		// Part B: Under quarantined profile (503) — tested on a separate isolated profile dir so main test profile stays ready.
		const quarantinedDir = path.join(TEST_ROOT, "quarantined-profile");
		fs.mkdirSync(quarantinedDir, { recursive: true });
		const qBoot = bootstrapProfileStorage(quarantinedDir);
		assert.equal(qBoot.ok, true);
		const qSample = path.join(quarantinedDir, "q-sample.txt");
		writeFileAtomicSync(qSample, "quarantine-intact\n");
		const qPluginsDir = path.join(quarantinedDir, "plugins");
		fs.mkdirSync(qPluginsDir, { recursive: true });
		createTestPluginPackage(
			qPluginsDir,
			"q-plugin",
			`exports.activate = (ctx) => { ctx.handle("ping", () => "pong"); };\n`,
		);
		const qHost = createPluginHost({
			directory: qPluginsDir,
			appVersion: "0.9.0",
			createServices: () => ({
				learning: {} as never,
				inference: {} as never,
				agents: { dispose() {} } as never,
				workers: { dispose() {} } as never,
				createBackgroundTool: () => ({}) as never,
			}),
		});
		await qHost.initialize();
		await qHost.setEnabled("q-plugin", true);
		const qTransport = createPluginTransport({ getHost: async () => qHost, directory: qPluginsDir });

		quarantineProfile(quarantinedDir, new Error("simulated rollback handle lock"));
		try {
			assert.throws(
				() => writeFileAtomicSync(qSample, "should-fail"),
				(err: unknown) => err instanceof ProfileQuarantinedError && err.status === 503,
			);
			assert.throws(
				() => writeBytesAtomicSync(qSample, Buffer.from("should-fail")),
				(err: unknown) => err instanceof ProfileQuarantinedError && err.status === 503,
			);
			assert.throws(
				() =>
					storeAttachment({
						bytes: makeMinimalValidPng(),
						filename: "q.png",
						mimeType: "image/png",
						dataDir: quarantinedDir,
					}),
				(err: unknown) => err instanceof ProfileQuarantinedError && err.status === 503,
			);
			assert.throws(
				() => reconcileLibraryCatalog(quarantinedDir, true),
				(err: unknown) => err instanceof ProfileQuarantinedError && err.status === 503,
			);
			await assert.rejects(
				() => qHost.call("q-plugin", "ping", {}),
				(err: unknown) =>
					(err instanceof ProfileQuarantinedError || err instanceof PluginHostError) && err.status === 503,
			);
			const qHttpRes = await qTransport.call(
				"q-plugin",
				new Request("http://localhost/api/plugins/q-plugin/call", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ operation: "ping", input: {} }),
				}),
			);
			assert.equal(qHttpRes.status, 503);
			assert.equal(fs.readFileSync(qSample, "utf8"), "quarantine-intact\n");
		} finally {
			await qHost.dispose();
			closeAppDb(quarantinedDir);
			if (qBoot.ok) qBoot.lease.release();
			resetProfileLifecycleForTest(quarantinedDir);
		}

		await host.dispose();
		delete (globalThis as Record<string, unknown>).__t3MarkLateHandler;
	});
});

describe("M0-07-T3 AC4: restore-internal writes with valid exclusiveToken succeed", () => {
	it("permits writeFileAtomicSync, writeBytesAtomicSync, and renameRetryingSync with the matching token and rejects mismatched tokens", () => {
		const targetFile = path.join(DATA_DIR, "token-write.txt");
		const binaryFile = path.join(DATA_DIR, "token-bin.bin");
		const renamedSrc = path.join(DATA_DIR, "token-src.txt");
		const renamedDst = path.join(DATA_DIR, "token-dst.txt");

		withExclusiveProfileLockSync(DATA_DIR, "t3-token-test", (token) => {
			setMaintenancePhase(DATA_DIR, "exclusive");
			try {
				const wrongToken = Symbol("wrong-token");
				assert.throws(
					() => writeFileAtomicSync(targetFile, "wrong", { exclusiveToken: wrongToken }),
					ProfileExclusiveLockError,
				);
				assert.throws(
					() => writeBytesAtomicSync(binaryFile, Buffer.from([1, 2, 3]), { exclusiveToken: wrongToken }),
					ProfileExclusiveLockError,
				);

				// Valid token succeeds
				writeFileAtomicSync(targetFile, "valid-token-text", { exclusiveToken: token });
				writeBytesAtomicSync(binaryFile, Buffer.from([7, 8, 9]), { exclusiveToken: token });
				writeFileAtomicSync(renamedSrc, "move-me", { exclusiveToken: token });
				assert.equal(renameRetryingSync(renamedSrc, renamedDst, false, token), true);
			} finally {
				setMaintenancePhase(DATA_DIR, "idle");
			}
		});

		assert.equal(fs.readFileSync(targetFile, "utf8"), "valid-token-text");
		assert.deepEqual(fs.readFileSync(binaryFile), Buffer.from([7, 8, 9]));
		assert.equal(fs.readFileSync(renamedDst, "utf8"), "move-me");
	});

	it("completes full live V2 merge-restore end-to-end with exclusiveToken threading", async () => {
		const res = await restoreFromArchiveSourceV2Async({
			source: baselineArchive,
			mode: "merge",
			dryRun: false,
			targetDir: DATA_DIR,
			safetyReason: "pre-restore",
		});
		assert.equal(res.dryRun, false);
		assert.equal(res.mode, "merge");
		assert.equal(getMaintenancePhase(DATA_DIR), "idle");
		assert.ok(stores.chatStore.getChat(baselineChatId));
	});
});

// Keep ProfileNotBootstrappedError and enqueueNamedSerialWork referenced cleanly for unbootstrapped guard verification.
describe("M0-07-T3 pre-boot Class-A admission sanity", () => {
	it("rejects Class-A operation on an unbootstrapped profile dir with 503 ProfileNotBootstrappedError", () => {
		const unbootDir = path.join(TEST_ROOT, "unbootstrapped");
		fs.mkdirSync(unbootDir, { recursive: true });
		assert.throws(
			() => beginLongRunningProfileOperation(unbootDir, "should-fail-unboot"),
			(err: unknown) => err instanceof ProfileNotBootstrappedError && err.status === 503,
		);
		assert.equal(typeof enqueueNamedSerialWork, "function");
		assert.equal(typeof endLongRunningProfileOperation, "function");
	});
});

describe("M0-07 Final Review Blockers 1, 2, 3 & 5 (TDD regressions)", () => {
	function deferred() {
		let release!: () => void;
		const promise = new Promise<void>((resolve) => {
			release = resolve;
		});
		return { promise, release };
	}

	async function waitUntil(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
		const deadline = Date.now() + timeoutMs;
		while (!predicate()) {
			if (Date.now() >= deadline) throw new Error("waitUntil timed out");
			await new Promise((r) => setTimeout(r, 10));
		}
	}

	it("Blocker 1: paused sideChats.ask() stream is tracked as Class A and blocks live restore with 409", async () => {
		const { createSideChatService } = await import("../src/server/side-chat.ts");
		const { createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");

		const chat = stores.chatStore.createChat("Side Chat Blocker 1");
		const segId = "msg_teacher_seg_1";
		stores.chatStore.saveMessages(chat.id, [
			{ id: "msg_u1", role: "user", content: "Explain Eigenvalues", timestamp: 1_765_000_000_000 },
			{
				id: segId,
				role: "assistant",
				content: [{ type: "text", text: "An eigenvalue satisfies Av = lambda v." }],
				api: "openai-responses",
				provider: "openai",
				model: "gpt-5",
				usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "stop",
				timestamp: 1_765_000_001_000,
			},
		]);

		const streamStarted = deferred();
		const releaseStream = deferred();
		const fakeModel = {
			id: "test-side",
			name: "Test Side",
			api: "openai-responses",
			provider: "openai",
			baseUrl: "http://127.0.0.1:0",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128_000,
			maxTokens: 4_096,
		} as never;

		const service = createSideChatService({
			chatStore: stores.chatStore,
			instructions: () => "Helpful side tutor",
			engineFor: async () => ({
				model: fakeModel,
				streamFn: () => {
					const s = createAssistantMessageEventStream();
					streamStarted.release();
					void releaseStream.promise.then(() => {
						const msg = {
							role: "assistant",
							content: [{ type: "text", text: "Late side answer" }],
							api: "openai-responses",
							provider: "openai",
							model: "test-side",
							usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
							stopReason: "stop",
							timestamp: Date.now(),
						} as never;
						s.push({ type: "done", reason: "stop", message: msg });
					});
					return s;
				},
			}),
		});

		const askRes = await service.ask(chat.id, {
			anchor: { messageId: segId, partId: `${segId}-t0`, blockIndex: 0, blockText: "An eigenvalue satisfies Av = lambda v." },
			text: "What is v here?",
			quotes: [],
		});
		assert.equal(askRes.status, 200);
		await streamStarted.promise;

		// While the side-chat provider stream is paused, a live replace restore MUST reject with 409!
		await assert.rejects(
			() =>
				restoreFromArchiveSourceV2Async({
					source: baselineArchive,
					mode: "replace",
					dryRun: false,
					targetDir: DATA_DIR,
					safetyReason: "pre-restore",
				}),
			(err: unknown) => err instanceof BackupConflictError && err.status === 409,
		);

		// Release stream and ensure settled cleanly before continuing
		releaseStream.release();
		const listed = service.list(chat.id);
		assert.ok(listed && listed.threads.length === 1);
		await service.settled(chat.id, listed.threads[0]!.id);
		assert.equal(getMaintenancePhase(DATA_DIR), "idle");
	});

	it("Blocker 2: blocks POST /api/chats and POST /api/attachments in both draining and reloading phases while permitting internal reload", async () => {
		const { POST: postChat } = await import("../app/api/chats/route.ts");
		const { POST: postAttachment } = await import("../app/api/attachments/route.ts");

		const makeAttachmentReq = (label: string) => {
			const form = new FormData();
			form.set("file", new File([Buffer.from(`payload-${label}`, "utf8")], `${label}.txt`, { type: "text/plain" }));
			return new Request("http://127.0.0.1/api/attachments", { method: "POST", body: form });
		};
		const makeChatReq = (title: string) =>
			new Request("http://127.0.0.1/api/chats", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ title }),
			});

		const chatsBefore = stores.chatStore.listChats().length;
		const attDir = path.join(DATA_DIR, "attachments");
		const attsBefore = fs.existsSync(attDir) ? fs.readdirSync(attDir).sort() : [];

		// (a) During `draining` (a paused Class-B learner job holds the queue while restore waits in draining)
		const learnerEntered = deferred();
		const releaseLearner = deferred();
		const pausedLearner = enqueueSqliteLearnerWork(async () => {
			learnerEntered.release();
			await releaseLearner.promise;
			// Already-admitted continuation must STILL be allowed to write to SQLite during draining
			stores.learnerStore.upsertCompetency({
				id: "comp_b2_admitted",
				subject: "Math",
				topic: "Drain",
				title: "Admitted Drain Write",
				aliases: [],
				goalIds: [],
				roadmapNodeIds: [],
				createdAt: "2026-12-07T00:00:00.000Z",
				updatedAt: "2026-12-07T00:00:00.000Z",
			});
		});
		await learnerEntered.promise;

		const reloadEntered = deferred();
		const releaseReload = deferred();
		let internalReloadWriteOk = false;
		const { subscribe } = await import("../src/core/events.ts");
		const notifications: string[] = [];
		const unsubscribe = subscribe(({ type }) => {
			if (type === "plugins-changed" || type === "chats-changed" || type === "sources-changed") {
				notifications.push(type + "/" + getMaintenancePhase(DATA_DIR));
			}
		});

		const restorePromise = restoreFromArchiveSourceV2Async({
			source: baselineArchive,
			mode: "merge",
			dryRun: false,
			targetDir: DATA_DIR,
			safetyReason: "pre-restore",
			postCommitReload: async () => {
				reloadEntered.release();
				await releaseReload.promise;
				// Internal reload scope MUST still be allowed to read/write profile paths
				const probeFile = path.join(DATA_DIR, "plugins", ".reload-probe.tmp");
				fs.mkdirSync(path.dirname(probeFile), { recursive: true });
				writeFileAtomicSync(probeFile, "ok");
				fs.rmSync(probeFile, { force: true });
				stores.chatStore.listChats();
				internalReloadWriteOk = true;
			},
		});

		await waitUntil(() => getMaintenancePhase(DATA_DIR) === "draining");

		const drainChatRes = await postChat(makeChatReq("Must Fail During Draining"));
		assert.equal(drainChatRes.status, 409, `expected 409 during draining, got ${drainChatRes.status}`);
		const drainAttRes = await postAttachment(makeAttachmentReq("draining-blocked"));
		assert.equal(drainAttRes.status, 409, `expected 409 during draining, got ${drainAttRes.status}`);

		// Let admitted learner finish -> restore commits -> enters `reloading`
		releaseLearner.release();
		await pausedLearner;
		await reloadEntered.promise;
		assert.equal(getMaintenancePhase(DATA_DIR), "reloading");

		const reloadChatRes = await postChat(makeChatReq("Must Fail During Reloading"));
		assert.equal(reloadChatRes.status, 409, `expected 409 during reloading, got ${reloadChatRes.status}`);
		const reloadAttRes = await postAttachment(makeAttachmentReq("reloading-blocked"));
		assert.equal(reloadAttRes.status, 409, `expected 409 during reloading, got ${reloadAttRes.status}`);

		releaseReload.release();
		await restorePromise.finally(unsubscribe);
		assert.deepEqual(notifications.sort(), ["chats-changed/idle", "plugins-changed/idle", "sources-changed/idle"]);

		assert.equal(internalReloadWriteOk, true, "internal postCommitReload scope must succeed during reloading");
		assert.equal(getMaintenancePhase(DATA_DIR), "idle");
		assert.equal(stores.chatStore.listChats().length, chatsBefore, "no chats may be created during draining or reloading");
		const attsAfter = fs.existsSync(attDir) ? fs.readdirSync(attDir).sort() : [];
		assert.deepEqual(attsAfter, attsBefore, "no attachments may be created during draining or reloading");
	});

	it("Blocker 3a: GET /api/plugins fails closed (503) and creates no plugins/ dir when boot failed with PROFILE_LOCKED", async () => {
		const { spawnSync } = await import("node:child_process");
		const { pathToFileURL } = await import("node:url");
		const lockedDir = path.join(TEST_ROOT, "b3a-locked-profile");
		fs.mkdirSync(lockedDir, { recursive: true });
		// Simulate an active foreign lock held by this process (PID alive)
		fs.writeFileSync(
			path.join(lockedDir, ".profile.lock"),
			JSON.stringify({ pid: process.pid, ownerToken: "foreign-owner-b3a", acquiredAt: new Date().toISOString() }),
			"utf8",
		);
		const script = `
			import path from "node:path";
			import { pathToFileURL } from "node:url";
			const repo = process.env.LH_REPO_ROOT;
			const target = process.env.LH_DATA_DIR;
			const mod = (rel) => pathToFileURL(path.join(repo, rel)).href;
			const { bootstrapProfileStorage } = await import(mod("src/server/profile-bootstrap.ts"));
			const { GET: healthGet } = await import(mod("app/api/health/route.ts"));
			const { GET: pluginsGet } = await import(mod("app/api/plugins/route.ts"));
			const boot = bootstrapProfileStorage(target);
			const healthRes = healthGet();
			const pluginsRes = await pluginsGet();
			console.log("RESULT:" + JSON.stringify({
				bootOk: boot.ok,
				bootCode: boot.ok ? null : boot.code,
				healthStatus: healthRes.status,
				pluginsStatus: pluginsRes.status,
			}));
		`;
		const repoRoot = path.resolve(import.meta.dirname, "..");
		const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
			cwd: repoRoot,
			env: { ...process.env, LH_DATA_DIR: lockedDir, LH_AUTH_FILE: path.join(TEST_ROOT, "b3a-auth.json"), LH_REPO_ROOT: repoRoot },
			encoding: "utf8",
			timeout: 60_000,
			windowsHide: true,
		});
		assert.equal(child.status, 0, `child failed: ${child.stderr}`);
		const line = (child.stdout ?? "").split(/\r?\n/).reverse().find((l) => l.startsWith("RESULT:"));
		assert.ok(line, `missing RESULT line: ${child.stdout}\n${child.stderr}`);
		const res = JSON.parse(line.slice("RESULT:".length)) as {
			bootOk: boolean;
			bootCode: string | null;
			healthStatus: number;
			pluginsStatus: number;
		};
		assert.equal(res.bootOk, false);
		assert.equal(res.bootCode, "PROFILE_LOCKED");
		assert.equal(res.healthStatus, 503);
		assert.equal(res.pluginsStatus, 503, "GET /api/plugins must return 503 on a locked profile");
		assert.equal(fs.existsSync(path.join(lockedDir, "plugins")), false, "GET /api/plugins must NOT create plugins/ dir in a locked profile");
		assert.equal(typeof pathToFileURL, "function");
	});

	it("Blocker 3b: paused plugin setEnabled() activation is tracked as Class A and blocks live restore with 409", async () => {
		const pluginsDir = path.join(DATA_DIR, "plugins");
		fs.mkdirSync(pluginsDir, { recursive: true });
		const activateEntered = deferred();
		const releaseActivate = deferred();
		(globalThis as Record<string, unknown>).__b3bActivateHook = async () => {
			activateEntered.release();
			await releaseActivate.promise;
		};
		createTestPluginPackage(
			pluginsDir,
			"b3b-slow-activate",
			`exports.activate = async () => {
				await globalThis.__b3bActivateHook();
			};\n`,
		);
		const host = createPluginHost({
			directory: pluginsDir,
			appVersion: "0.9.0",
			createServices: () => ({
				learning: {} as never,
				inference: {} as never,
				agents: { dispose() {} } as never,
				workers: { dispose() {} } as never,
				createBackgroundTool: () => ({}) as never,
			}),
		});
		try {
			await host.initialize();
			const enablePromise = host.setEnabled("b3b-slow-activate", true);
			await activateEntered.promise;

			// While async plugin activation is paused, restore MUST reject immediately with 409!
			await assert.rejects(
				() =>
					restoreFromArchiveSourceV2Async({
						source: baselineArchive,
						mode: "replace",
						dryRun: false,
						targetDir: DATA_DIR,
						safetyReason: "pre-restore",
					}),
				(err: unknown) => err instanceof BackupConflictError && err.status === 409,
			);

			releaseActivate.release();
			await enablePromise;
			assert.equal(getMaintenancePhase(DATA_DIR), "idle");
		} finally {
			releaseActivate.release();
			await host.dispose();
			delete (globalThis as Record<string, unknown>).__b3bActivateHook;
			fs.rmSync(path.join(pluginsDir, "b3b-slow-activate"), { recursive: true, force: true });
		}
	});

	it("Blocker 5: graceful shutdown via lh:shutdown IPC waits for already-admitted local queue work before closing SQLite and releasing .profile.lock", async () => {
		const { spawn } = await import("node:child_process");
		const { DatabaseSync } = await import("node:sqlite");
		const shutdownDir = path.join(TEST_ROOT, "b5-shutdown-drain");
		fs.mkdirSync(shutdownDir, { recursive: true });
		const lockPath = path.join(shutdownDir, ".profile.lock");
		const repoRoot = path.resolve(import.meta.dirname, "..");

		const childScript = `
			import path from "node:path";
			import { pathToFileURL } from "node:url";
			const repo = process.env.LH_REPO_ROOT;
			const target = process.env.LH_DATA_DIR;
			const mod = (rel) => pathToFileURL(path.join(repo, rel)).href;
			const { bootstrapProfileStorage } = await import(mod("src/server/profile-bootstrap.ts"));
			const { enqueueSqliteLearnerWork } = await import(mod("src/store/sqlite/learner.ts"));
			const { stores } = await import(mod("src/server/stores.ts"));
			const boot = bootstrapProfileStorage(target);
			if (!boot.ok) process.exit(2);

			let releaseBarrier;
			const barrier = new Promise((resolve) => { releaseBarrier = resolve; });
			process.on("message", (msg) => {
				if (msg && msg.type === "test:release-barrier") {
					releaseBarrier();
				}
			});

			const work = enqueueSqliteLearnerWork(async () => {
				process.send({ type: "test:learner-paused" });
				await barrier;
				stores.learnerStore.upsertCompetency({
					id: "comp_b5_persisted",
					subject: "Systems",
					topic: "Shutdown",
					title: "Committed Before Shutdown Release",
					aliases: [],
					goalIds: [],
					roadmapNodeIds: [],
					createdAt: "2026-12-07T00:00:00.000Z",
					updatedAt: "2026-12-07T00:00:00.000Z",
				});
				process.send({ type: "test:learner-committed" });
			});
			work.catch((err) => {
				process.send({ type: "test:learner-error", message: err && err.message ? err.message : String(err) });
			});
		`;

		const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", childScript], {
			cwd: repoRoot,
			env: { ...process.env, LH_DATA_DIR: shutdownDir, LH_AUTH_FILE: path.join(TEST_ROOT, "b5-auth.json"), LH_REPO_ROOT: repoRoot },
			stdio: ["ignore", "pipe", "pipe", "ipc"],
			windowsHide: true,
		});

		const messages: Array<Record<string, unknown>> = [];
		const paused = deferred();
		const shutdownComplete = deferred();
		let stderr = "";
		child.stderr?.on("data", (d) => { stderr += d.toString("utf8"); });
		child.on("message", (msg: unknown) => {
			if (!msg || typeof msg !== "object") return;
			const rec = msg as Record<string, unknown>;
			messages.push(rec);
			if (rec.type === "test:learner-paused") paused.release();
			if (rec.type === "lh:shutdown-complete") shutdownComplete.release();
		});
		const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));

		try {
			await paused.promise;
			assert.equal(fs.existsSync(lockPath), true, ".profile.lock must exist while learner work is paused");

			// Trigger real graceful shutdown IPC while the already-admitted learner job is still paused
			child.send({ type: "lh:shutdown" });
			await new Promise((r) => setTimeout(r, 300));

			// Shutdown MUST NOT release .profile.lock or exit while the admitted learner work is still running!
			assert.equal(child.exitCode, null, "child must wait for admitted local queue work before exiting");
			assert.equal(fs.existsSync(lockPath), true, ".profile.lock must stay held until admitted queue work finishes");

			// Release barrier -> admitted learner work finishes its SQLite write -> shutdown closes DB & releases lock
			child.send({ type: "test:release-barrier" });
			await shutdownComplete.promise;
			const exitCode = await exited;
			assert.equal(exitCode, 0, `expected clean exit 0, got ${String(exitCode)}; stderr=${stderr}`);
			assert.equal(fs.existsSync(lockPath), false, ".profile.lock must be deleted after graceful shutdown");
			assert.ok(
				messages.some((m) => m.type === "test:learner-committed"),
				`expected learner work to commit cleanly, got messages=${JSON.stringify(messages)}`,
			);
			assert.ok(
				!messages.some((m) => m.type === "test:learner-error"),
				`unexpected learner error during shutdown: ${JSON.stringify(messages)}`,
			);

			const verifyDb = new DatabaseSync(path.join(shutdownDir, "learnharness.db"), { readOnly: true });
			try {
				const row = verifyDb.prepare("SELECT title FROM competencies WHERE id = ?").get("comp_b5_persisted") as
					| { title: string }
					| undefined;
				assert.equal(row?.title, "Committed Before Shutdown Release");
			} finally {
				verifyDb.close();
			}
		} finally {
			if (child.exitCode === null) {
				try { child.kill("SIGKILL"); } catch { /* ignore */ }
			}
		}
	});

	it("Blocker 3c (residual): cold GET /api/plugins during draining returns 409 without mutating running plugin task records", async () => {
		const { spawnSync } = await import("node:child_process");
		const coldDir = path.join(TEST_ROOT, "b3c-cold-plugins-draining");
		const tasksDir = path.join(coldDir, "plugins", "b3c-task-plugin", "data", "tasks");
		fs.mkdirSync(tasksDir, { recursive: true });
		const taskFile = path.join(tasksDir, "task_running_1.json");
		const initialTask = {
			version: 1,
			id: "task_running_1",
			definitionId: "def_bg",
			requestId: "req_b3c_1",
			createdAt: "2026-12-07T00:00:00.000Z",
			updatedAt: "2026-12-07T00:00:00.000Z",
			prompt: "Background task",
			input: {},
			turns: 0,
			purpose: "background",
			model: { provider: "openai", id: "gpt-5" },
			status: "running",
			messages: [{ role: "user", content: "hi", timestamp: 1700000000000 }],
		};
		const initialRaw = `${JSON.stringify(initialTask, null, "\t")}\n`;
		fs.writeFileSync(taskFile, initialRaw, "utf8");

		const script = `
			import path from "node:path";
			import { pathToFileURL } from "node:url";
			const repo = process.env.LH_REPO_ROOT;
			const target = process.env.LH_DATA_DIR;
			const mod = (rel) => pathToFileURL(path.join(repo, rel)).href;
			const { bootstrapProfileStorage } = await import(mod("src/server/profile-bootstrap.ts"));
			const { setMaintenancePhase, releaseAllProfileLocks } = await import(mod("src/store/sqlite/profile-lock.ts"));
			const { closeAllAppDbs } = await import(mod("src/store/sqlite/db.ts"));
			const { GET: pluginsGet } = await import(mod("app/api/plugins/route.ts"));
			const boot = bootstrapProfileStorage(target);
			if (!boot.ok) process.exit(2);
			try {
				setMaintenancePhase(target, "draining");
				const res = await pluginsGet();
				console.log("RESULT:" + JSON.stringify({ status: res.status }));
			} finally {
				setMaintenancePhase(target, "idle");
				closeAllAppDbs();
				releaseAllProfileLocks();
			}
		`;
		const repoRoot = path.resolve(import.meta.dirname, "..");
		const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
			cwd: repoRoot,
			env: { ...process.env, LH_DATA_DIR: coldDir, LH_AUTH_FILE: path.join(TEST_ROOT, "b3c-auth.json"), LH_REPO_ROOT: repoRoot },
			encoding: "utf8",
			timeout: 60_000,
			windowsHide: true,
		});
		assert.equal(child.status, 0, `child failed: ${child.stderr}`);
		const line = (child.stdout ?? "").split(/\r?\n/).reverse().find((l) => l.startsWith("RESULT:"));
		assert.ok(line, `missing RESULT line: ${child.stdout}\n${child.stderr}`);
		const res = JSON.parse(line.slice("RESULT:".length)) as { status: number };
		assert.equal(res.status, 409, "cold GET /api/plugins during draining must return 409");
		const afterRaw = fs.readFileSync(taskFile, "utf8");
		const afterTask = JSON.parse(afterRaw) as { status: string };
		assert.equal(afterTask.status, "running", "cold GET /api/plugins during draining must NOT mutate running task records to interrupted");
		assert.equal(afterRaw, initialRaw, "task record file must remain byte-identical");
	});

	it("Blocker 5b (residual): external deleteBackupSnapshotV2 after beginProcessShutdown rejects immediately with 503 without queuing or incrementing activeLocalWorkCount", async () => {
		const { spawnSync } = await import("node:child_process");
		const shutdownBackupDir = path.join(TEST_ROOT, "b5b-backup-shutdown");
		fs.mkdirSync(shutdownBackupDir, { recursive: true });
		const script = `
			import path from "node:path";
			import { pathToFileURL } from "node:url";
			const repo = process.env.LH_REPO_ROOT;
			const target = process.env.LH_DATA_DIR;
			const mod = (rel) => pathToFileURL(path.join(repo, rel)).href;
			const { bootstrapProfileStorage } = await import(mod("src/server/profile-bootstrap.ts"));
			const {
				beginProcessShutdown,
				hasAnyActiveLocalWork,
				ProfileQuarantinedError,
				releaseAllProfileLocks,
			} = await import(mod("src/store/sqlite/profile-lock.ts"));
			const { enqueueNamedSerialWork } = await import(mod("src/store/sqlite/queues.ts"));
			const { deleteBackupSnapshotV2 } = await import(mod("src/server/backups-v2.ts"));
			const { closeAllAppDbs } = await import(mod("src/store/sqlite/db.ts"));

			const boot = bootstrapProfileStorage(target);
			if (!boot.ok) process.exit(2);

			let enteredResolve;
			const entered = new Promise((r) => { enteredResolve = r; });
			let releaseResolve;
			const barrier = new Promise((r) => { releaseResolve = r; });

			const busyBackupJob = enqueueNamedSerialWork("backup", async () => {
				enteredResolve();
				await barrier;
				return "done";
			}, target);
			await entered;

			const readCount = () => Number(globalThis.__lhActiveLocalWorkCount_v1 ?? 0);
			beginProcessShutdown();
			const activeBefore = readCount();
			const deletePromise = deleteBackupSnapshotV2("20261207-000000-00000000", target);
			const activeDuring = readCount();

			const outcome = await Promise.race([
				deletePromise.then(
					(val) => ({ settled: "resolved", val }),
					(err) => ({
						settled: "rejected",
						isQuarantined: err instanceof ProfileQuarantinedError,
						status: err?.status ?? null,
						code: err?.code ?? null,
						message: err?.message ?? String(err),
					}),
				),
				new Promise((r) => setTimeout(() => r({ settled: "timeout" }), 500)),
			]);

			releaseResolve();
			await busyBackupJob;
			await deletePromise.catch(() => {});
			const activeAfter = readCount();
			const anyAfter = hasAnyActiveLocalWork();
			closeAllAppDbs();
			releaseAllProfileLocks();
			console.log("RESULT:" + JSON.stringify({ activeBefore, activeDuring, activeAfter, anyAfter, outcome }));
		`;
		const repoRoot = path.resolve(import.meta.dirname, "..");
		const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
			cwd: repoRoot,
			env: { ...process.env, LH_DATA_DIR: shutdownBackupDir, LH_AUTH_FILE: path.join(TEST_ROOT, "b5b-auth.json"), LH_REPO_ROOT: repoRoot },
			encoding: "utf8",
			timeout: 60_000,
			windowsHide: true,
		});
		assert.equal(child.status, 0, `child failed: ${child.stderr}`);
		const line = (child.stdout ?? "").split(/\r?\n/).reverse().find((l) => l.startsWith("RESULT:"));
		assert.ok(line, `missing RESULT line: ${child.stdout}\n${child.stderr}`);
		const res = JSON.parse(line.slice("RESULT:".length)) as {
			activeBefore: number;
			activeDuring: number;
			activeAfter: number;
			outcome: { settled: string; isQuarantined?: boolean; status?: number | null; code?: string | null; message?: string };
		};
		assert.equal(res.activeBefore, 1, "paused backup job should hold 1 active local work item");
		assert.equal(res.activeDuring, 1, "post-shutdown deleteBackupSnapshotV2 must NOT increment activeLocalWorkCount");
		assert.equal(res.outcome.settled, "rejected", `deleteBackupSnapshotV2 must reject immediately while backup queue is busy, got ${JSON.stringify(res.outcome)}`);
		assert.equal(res.outcome.isQuarantined, true, "must reject with ProfileQuarantinedError");
		assert.equal(res.outcome.status, 503);
		assert.equal(res.outcome.code, "PROFILE_QUARANTINED");
		assert.equal(res.activeAfter, 0);
	});
});
