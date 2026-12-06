import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { MockExamSimulation, MockExamSimulationSummary } from "../src/core/contracts/exam-sim.ts";
import type { LearningGoal } from "../src/core/contracts/goals.ts";
import type { ExamSimStore, GoalsStore } from "../src/core/ports.ts";

// Isolate LH_DATA_DIR BEFORE dynamically importing config / store modules so real profiles are never touched.
const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-04-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;

const { createGoalsStore } = await import("../src/store/goals.ts");
const { createExamSimStore } = await import("../src/store/exam-sim.ts");
const { closeAllAppDbs, getAppDb } = await import("../src/store/sqlite/db.ts");
const { enqueueNamedSerialWork } = await import("../src/store/sqlite/queues.ts");
const { createSqliteGoalsStore, enqueueSqliteGoalWork } = await import("../src/store/sqlite/goals.ts");
const { createSqliteExamSimStore, enqueueSqliteExamSimWork } = await import("../src/store/sqlite/exam-sim.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");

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
			summary: "Linear algebra scope",
			includedTopics: ["Eigenvalues"],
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

function makeBaseSimulation(overrides: Partial<MockExamSimulation> & { id: string }): MockExamSimulation {
	return {
		id: overrides.id,
		title: overrides.title ?? `Mock Exam ${overrides.id}`,
		subject: overrides.subject ?? "Physics",
		...(overrides.goalId !== undefined ? { goalId: overrides.goalId } : {}),
		sourceMode: overrides.sourceMode ?? "goal_scope",
		status: overrides.status ?? "draft",
		durationMinutes: overrides.durationMinutes !== undefined ? overrides.durationMinutes : 60,
		permittedAids: overrides.permittedAids ?? ["Non-programmable calculator"],
		instructions: overrides.instructions ?? "Show all steps clearly.",
		tasks: overrides.tasks ?? [
			{
				id: "t1",
				number: 1,
				title: "Kinematics",
				prompt: "Derive velocity as a function of time.",
				maxPoints: 10,
				estimatedMinutes: 15,
				operators: ["derive"],
				competencyIds: ["comp_kin"],
				hiddenRubric: [{ id: "c1", description: "Correct integral", maxPoints: 10 }],
				modelSolution: "v(t) = v0 + a*t",
			},
			{
				id: "t2",
				number: 2,
				title: "Forces",
				prompt: "Draw the free-body diagram and solve for tension.",
				maxPoints: 8,
				estimatedMinutes: 20,
				operators: ["calculate"],
				competencyIds: ["comp_forces"],
			},
			{
				id: "t3",
				number: 3,
				title: "Energy Conservation",
				prompt: "Compute final kinetic energy at the bottom of the ramp.",
				maxPoints: 12,
				estimatedMinutes: 25,
				operators: ["compute"],
				competencyIds: ["comp_energy"],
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

function makeGradedSimulationWithGoodNotes(id: string): MockExamSimulation {
	return makeBaseSimulation({
		id,
		goalId: "goal_phys",
		status: "graded",
		submittedAt: "2026-05-02T11:00:00.000Z",
		updatedAt: "2026-05-02T11:05:00.000Z",
		goodNotesUpload: {
			attachmentId: "att_gn_1",
			filename: "exam-pages.pdf",
			uploadedAt: "2026-05-02T10:55:00.000Z",
			pageCount: 4,
			warnings: [],
			pages: [
				{ page: 1, taskIds: ["t1"], classification: "annotated_handwriting" },
				// Page 2 is empty and NOT confirmed blank or content -> unresolved exclusion for t2
				{ page: 2, taskIds: ["t2"], classification: "empty" },
				// Page 3 is raster_failed in gradedTaskPageStates for t3 -> unresolved for t3
				{ page: 3, taskIds: ["t3"], classification: "annotated_handwriting" },
				// Page 4 is blank but already explicitly confirmed blank for t3 -> NOT unresolved
				{ page: 4, taskIds: ["t3"], classification: "empty", userConfirmedBlankTaskIds: ["t3"] },
			],
		},
		grading: {
			gradedAt: "2026-05-02T11:05:00.000Z",
			model: "test-model",
			totalMaxPoints: 30,
			totalAwardedPoints: 21,
			provisionalRatio: 0.7,
			// Stored static needsReviewCount is ONLY 1 (t1), while effectiveNeedsReviewCount MUST be 3 (t1 + t2 + t3)!
			needsReviewCount: 1,
			overallFeedback: "Review uncertain tasks before committing.",
			gradedTaskPageStates: {
				t1: { 1: "included" },
				t2: { 2: "excluded_blank" },
				t3: { 3: "raster_failed", 4: "confirmed_blank" },
			},
			taskResults: [
				{
					taskId: "t1",
					maxPoints: 10,
					awardedPoints: 7,
					errorSplit: { conceptual: 2, execution: 1, careless: 0, omitted: 0 },
					needsReview: true,
					uncertaintyReason: "Ambiguous handwriting in step 2.",
					criteria: [],
					summaryFeedback: "Needs quick check.",
					clarifications: [],
				},
				{
					taskId: "t2",
					maxPoints: 8,
					awardedPoints: 6,
					errorSplit: { conceptual: 0, execution: 2, careless: 0, omitted: 0 },
					needsReview: false,
					criteria: [],
					summaryFeedback: "Good free-body diagram.",
					clarifications: [],
				},
				{
					taskId: "t3",
					maxPoints: 12,
					awardedPoints: 8,
					errorSplit: { conceptual: 0, execution: 4, careless: 0, omitted: 0 },
					needsReview: false,
					criteria: [],
					summaryFeedback: "Missing friction loss term.",
					clarifications: [],
				},
			],
		},
	});
}

function runGoalsContractSuite(backendName: string, makeStore: () => GoalsStore) {
	describe(`M0-04 GoalsStore parity (${backendName})`, () => {
		it("handles CRUD, overwrites, missing IDs, and invalid ID rejection identically", () => {
			const store = makeStore();

			assert.deepEqual(store.listGoals(), []);
			assert.equal(store.getGoal("missing"), null);
			assert.equal(store.getGoal("../escape"), null);
			assert.equal(store.getGoal("bad/id"), null);
			assert.equal(store.deleteGoal("missing"), false);
			assert.equal(store.deleteGoal("../escape"), false);

			assert.throws(() => store.saveGoal(makeGoal({ id: "../escape" })), /Invalid goal id/);
			assert.throws(() => store.saveGoal(makeGoal({ id: "has space" })), /Invalid goal id/);

			const g1 = makeGoal({
				id: "goal_alpha",
				title: "Linear Algebra Midterm",
				examDate: "2026-06-10",
				updatedAt: "2026-05-01T10:00:00.000Z",
				linkedSessionIds: ["chat_1"],
				linkedExamSimIds: ["sim_1"],
			});
			const saved = store.saveGoal(g1);
			assert.deepEqual(saved, g1);
			assert.deepEqual(store.getGoal("goal_alpha"), g1);

			const updated: LearningGoal = {
				...g1,
				title: "Linear Algebra Final",
				status: "completed",
				updatedAt: "2026-05-03T12:00:00.000Z",
			};
			store.saveGoal(updated);
			assert.deepEqual(store.getGoal("goal_alpha"), updated);
			assert.equal(store.listGoals().length, 1);

			assert.equal(store.deleteGoal("goal_alpha"), true);
			assert.equal(store.deleteGoal("goal_alpha"), false);
			assert.equal(store.getGoal("goal_alpha"), null);
			assert.deepEqual(store.listGoals(), []);
		});

		it("preserves exact sorting for distinct, equal, and missing/empty exam dates", () => {
			const store = makeStore();

			// Deliberately save out of sorted order, with inverted updatedAt on equal examDates
			const goals: LearningGoal[] = [
				makeGoal({
					id: "goal_nodate_old",
					examDate: undefined,
					updatedAt: "2026-05-02T10:00:00.000Z",
				}),
				makeGoal({
					id: "goal_later",
					examDate: "2026-07-01",
					updatedAt: "2026-05-10T10:00:00.000Z",
				}),
				makeGoal({
					id: "goal_tie_b",
					examDate: "2026-06-15",
					updatedAt: "2026-05-09T10:00:00.000Z", // newer updatedAt than goal_tie_a!
				}),
				makeGoal({
					id: "goal_emptydate_mid",
					examDate: "",
					updatedAt: "2026-05-05T10:00:00.000Z", // empty string = missing examDate
				}),
				makeGoal({
					id: "goal_earliest",
					examDate: "2026-05-20",
					updatedAt: "2026-04-01T10:00:00.000Z",
				}),
				makeGoal({
					id: "goal_nodate_new",
					examDate: undefined,
					updatedAt: "2026-05-08T10:00:00.000Z",
				}),
				makeGoal({
					id: "goal_tie_a",
					examDate: "2026-06-15",
					updatedAt: "2026-05-01T10:00:00.000Z", // older updatedAt, earlier id
				}),
			];

			for (const g of goals) {
				store.saveGoal(g);
			}

			assert.deepEqual(
				store.listGoals().map((g) => g.id),
				[
					"goal_earliest",
					"goal_tie_a",
					"goal_tie_b",
					"goal_later",
					"goal_nodate_new",
					"goal_emptydate_mid",
					"goal_nodate_old",
				],
			);

			// Mutate: give goal_nodate_old an early examDate -> moves to front
			store.saveGoal({
				...goals[0]!,
				examDate: "2026-05-10",
				updatedAt: "2026-05-02T10:00:00.000Z",
			});
			// Mutate: remove examDate from goal_earliest with newest updatedAt -> moves to top of undated section
			const { examDate: _removed, ...withoutDate } = goals[4]!;
			store.saveGoal({
				...withoutDate,
				updatedAt: "2026-05-11T10:00:00.000Z",
			});

			assert.deepEqual(
				store.listGoals().map((g) => g.id),
				[
					"goal_nodate_old",
					"goal_tie_a",
					"goal_tie_b",
					"goal_later",
					"goal_earliest",
					"goal_nodate_new",
					"goal_emptydate_mid",
				],
			);
		});
	});
}

function runExamSimContractSuite(backendName: string, makeStore: () => ExamSimStore) {
	describe(`M0-04 ExamSimStore parity (${backendName})`, () => {
		it("handles CRUD, invalid IDs, listFullSimulations order, and optional summary fields", () => {
			const store = makeStore();

			assert.deepEqual(store.listSimulations(), []);
			assert.deepEqual(store.listFullSimulations(), []);
			assert.equal(store.getSimulation("missing"), null);
			assert.equal(store.getSimulation("../escape"), null);
			assert.equal(store.deleteSimulation("missing"), false);
			assert.equal(store.deleteSimulation("../escape"), false);
			assert.throws(() => store.saveSimulation(makeBaseSimulation({ id: "../escape" })), /Invalid exam simulation id/);

			const older = makeBaseSimulation({
				id: "sim_older",
				durationMinutes: null,
				createdAt: "2026-05-01T09:00:00.000Z",
				updatedAt: "2026-05-01T09:30:00.000Z",
			});
			const newer = makeBaseSimulation({
				id: "sim_newer",
				goalId: "goal_1",
				status: "submitted",
				submittedAt: "2026-05-02T10:00:00.000Z",
				createdAt: "2026-05-02T08:00:00.000Z",
				updatedAt: "2026-05-02T10:00:00.000Z",
			});

			store.saveSimulation(older);
			store.saveSimulation(newer);

			assert.deepEqual(store.getSimulation("sim_older"), older);
			assert.deepEqual(
				store.listFullSimulations().map((s) => s.id),
				["sim_newer", "sim_older"],
			);

			const summaries = store.listSimulations();
			assert.deepEqual(summaries, [
				{
					id: "sim_newer",
					title: "Mock Exam sim_newer",
					subject: "Physics",
					goalId: "goal_1",
					status: "submitted",
					taskCount: 3,
					totalPoints: 30,
					durationMinutes: 60,
					scoreRatio: null,
					needsReviewCount: 0,
					committedToMemory: false,
					createdAt: "2026-05-02T08:00:00.000Z",
					updatedAt: "2026-05-02T10:00:00.000Z",
					submittedAt: "2026-05-02T10:00:00.000Z",
				},
				{
					id: "sim_older",
					title: "Mock Exam sim_older",
					subject: "Physics",
					status: "draft",
					taskCount: 3,
					totalPoints: 30,
					durationMinutes: null,
					scoreRatio: null,
					needsReviewCount: 0,
					committedToMemory: false,
					createdAt: "2026-05-01T09:00:00.000Z",
					updatedAt: "2026-05-01T09:30:00.000Z",
				},
			]);
			assert.equal("goalId" in summaries[1]!, false);
			assert.equal("submittedAt" in summaries[1]!, false);

			assert.equal(store.deleteSimulation("sim_older"), true);
			assert.equal(store.deleteSimulation("sim_older"), false);
			assert.deepEqual(
				store.listSimulations().map((s) => s.id),
				["sim_newer"],
			);
		});

		it("computes effectiveNeedsReviewCount accurately and refreshes summary across all relevant mutations", () => {
			const store = makeStore();
			const sim = makeGradedSimulationWithGoodNotes("sim_gn");
			store.saveSimulation(sim);

			// Initial graded state: t1.needsReview + t2 unresolved empty page + t3 raster_failed page = 3
			let [summary] = store.listSimulations();
			assert.equal(summary?.needsReviewCount, 3);
			assert.equal(summary?.scoreRatio, 0.7);
			assert.equal(summary?.committedToMemory, false);
			assert.equal(summary?.taskCount, 3);
			assert.equal(summary?.totalPoints, 30);

			// Mutation 1: manual overridePoints on t2 resolves t2's effective review need despite unresolved page 2
			const m1: MockExamSimulation = {
				...sim,
				updatedAt: "2026-05-02T11:10:00.000Z",
				grading: {
					...sim.grading!,
					provisionalRatio: 0.767,
					taskResults: sim.grading!.taskResults.map((tr) =>
						tr.taskId === "t2" ? { ...tr, overridePoints: 8 } : tr,
					),
				},
			};
			store.saveSimulation(m1);
			[summary] = store.listSimulations();
			assert.equal(summary?.needsReviewCount, 2);
			assert.equal(summary?.scoreRatio, 0.767);
			assert.equal(summary?.updatedAt, "2026-05-02T11:10:00.000Z");

			// Mutation 2: replacing t3's failed GoodNotes page resolves t3's effective review need
			const m2: MockExamSimulation = {
				...m1,
				updatedAt: "2026-05-02T11:15:00.000Z",
				grading: {
					...m1.grading!,
					gradedTaskPageStates: {
						...m1.grading!.gradedTaskPageStates,
						t3: { 3: "replaced", 4: "confirmed_blank" },
					},
				},
			};
			store.saveSimulation(m2);
			[summary] = store.listSimulations();
			assert.equal(summary?.needsReviewCount, 1);

			// Mutation 3: removing overridePoints on t2 but confirming blank page 2 for t2 keeps t2 resolved
			const m3: MockExamSimulation = {
				...m2,
				updatedAt: "2026-05-02T11:18:00.000Z",
				goodNotesUpload: {
					...m2.goodNotesUpload!,
					pages: m2.goodNotesUpload!.pages.map((p) =>
						p.page === 2 ? { ...p, userConfirmedBlankTaskIds: ["t2"] } : p,
					),
				},
				grading: {
					...m2.grading!,
					taskResults: m2.grading!.taskResults.map((tr) =>
						tr.taskId === "t2" ? { ...tr, overridePoints: undefined } : tr,
					),
				},
			};
			store.saveSimulation(m3);
			[summary] = store.listSimulations();
			assert.equal(summary?.needsReviewCount, 1);

			// Mutation 4: resolve t1.needsReview, commit to memory, rename title, and add a 4th task
			const m4: MockExamSimulation = {
				...m3,
				title: "Physics Mock Exam (Finalized)",
				updatedAt: "2026-05-02T11:25:00.000Z",
				tasks: [
					...m3.tasks,
					{
						id: "t4",
						number: 4,
						title: "Momentum",
						prompt: "Compute impulse.",
						maxPoints: 5,
						estimatedMinutes: 10,
						operators: ["compute"],
						competencyIds: ["comp_mom"],
					},
				],
				grading: {
					...m3.grading!,
					provisionalRatio: 0.85,
					committedToMemoryAt: "2026-05-02T11:25:00.000Z",
					taskResults: m3.grading!.taskResults.map((tr) =>
						tr.taskId === "t1" ? { ...tr, needsReview: false } : tr,
					),
				},
			};
			store.saveSimulation(m4);
			[summary] = store.listSimulations();
			assert.equal(summary?.title, "Physics Mock Exam (Finalized)");
			assert.equal(summary?.needsReviewCount, 0);
			assert.equal(summary?.scoreRatio, 0.85);
			assert.equal(summary?.committedToMemory, true);
			assert.equal(summary?.taskCount, 4);
			assert.equal(summary?.totalPoints, 35);
		});
	});
}

runGoalsContractSuite("json", () => createGoalsStore(path.join(makeTempDir("lh-m0-04-goals-json-"), "goals")));
runGoalsContractSuite("sqlite", () => {
	const dir = makeTempDir("lh-m0-04-goals-sqlite-");
	ensureProfileBootstrapped(dir);
	return createSqliteGoalsStore(dir);
});

runExamSimContractSuite("json", () => createExamSimStore(path.join(makeTempDir("lh-m0-04-sim-json-"), "exams-sim")));
runExamSimContractSuite("sqlite", () => {
	const dir = makeTempDir("lh-m0-04-sim-sqlite-");
	ensureProfileBootstrapped(dir);
	return createSqliteExamSimStore(dir);
});

describe("M0-04 SQLite-specific summary isolation & JSON/SQLite cross-check", () => {
	it("listSimulations() reads ONLY precomputed summary_json without loading/parsing payload_json", () => {
		const dataDir = makeTempDir("lh-m0-04-lazy-summary-");
		ensureProfileBootstrapped(dataDir);
		const jsonStore = createExamSimStore(path.join(makeTempDir("lh-m0-04-cross-json-"), "exams-sim"));
		const sqliteStore = createSqliteExamSimStore(dataDir);

		const sim = makeGradedSimulationWithGoodNotes("sim_lazy");
		jsonStore.saveSimulation(sim);
		sqliteStore.saveSimulation(sim);

		const expectedSummaries: MockExamSimulationSummary[] = jsonStore.listSimulations();
		assert.deepEqual(sqliteStore.listSimulations(), expectedSummaries);
		assert.equal(expectedSummaries[0]?.needsReviewCount, 3);

		// Corrupt payload_json directly in SQLite while leaving summary_json intact.
		// If listSimulations() touches payload_json, it will fail to parse; reading summary_json succeeds.
		const db = getAppDb(dataDir);
		db.prepare("UPDATE exam_simulations SET payload_json = ? WHERE id = ?").run("{not-valid-json", "sim_lazy");

		const summariesAfterCorruption = sqliteStore.listSimulations();
		assert.deepEqual(summariesAfterCorruption, expectedSummaries);

		// Confirm payload_json truly was corrupted by verifying getSimulation() fails when reading it.
		assert.throws(() => sqliteStore.getSimulation("sim_lazy"));
	});
});

describe("M0-04 queue integration (reusing M0-03 globalThis serial queues)", () => {
	it("serializes enqueueSqliteGoalWork and enqueueSqliteExamSimWork in FIFO order and recovers from failures", async () => {
		const goalLog: string[] = [];
		const g1 = enqueueSqliteGoalWork(async () => {
			goalLog.push("g1:start");
			await new Promise((r) => setTimeout(r, 25));
			goalLog.push("g1:end");
			return "g1";
		});
		const g2 = enqueueSqliteGoalWork(async () => {
			goalLog.push("g2:start");
			throw new Error("goal boom");
		});
		const g3 = enqueueNamedSerialWork("goals", () => {
			goalLog.push("g3:sync-throw");
			throw new Error("sync goal boom");
		});
		const g4 = enqueueSqliteGoalWork(async () => {
			goalLog.push("g4:start");
			await new Promise((r) => setTimeout(r, 5));
			goalLog.push("g4:end");
			return "g4";
		});

		assert.equal(await g1, "g1");
		await assert.rejects(g2, /goal boom/);
		await assert.rejects(g3, /sync goal boom/);
		assert.equal(await g4, "g4");
		assert.deepEqual(goalLog, ["g1:start", "g1:end", "g2:start", "g3:sync-throw", "g4:start", "g4:end"]);

		const simLog: string[] = [];
		const s1 = enqueueSqliteExamSimWork(async () => {
			simLog.push("s1:start");
			await new Promise((r) => setTimeout(r, 20));
			simLog.push("s1:end");
			return "s1";
		});
		const s2 = enqueueNamedSerialWork("exam-sim", async () => {
			simLog.push("s2:fail");
			throw new Error("sim boom");
		});
		const s3 = enqueueSqliteExamSimWork(() => {
			simLog.push("s3:ok");
			return "s3";
		});

		assert.equal(await s1, "s1");
		await assert.rejects(s2, /sim boom/);
		assert.equal(await s3, "s3");
		assert.deepEqual(simLog, ["s1:start", "s1:end", "s2:fail", "s3:ok"]);
	});

	it("keeps goals and exam-sim queues independent so one does not block the other", async () => {
		let releaseGoal!: () => void;
		const goalGate = new Promise<void>((resolve) => {
			releaseGoal = resolve;
		});

		const goalJob = enqueueSqliteGoalWork(async () => {
			await goalGate;
			return "goal-done";
		});

		// While goals queue is blocked on goalGate, exam-sim queue must complete immediately.
		const simResult = await enqueueSqliteExamSimWork(() => "sim-immediate");
		assert.equal(simResult, "sim-immediate");

		releaseGoal();
		assert.equal(await goalJob, "goal-done");
	});
});

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of createdDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
