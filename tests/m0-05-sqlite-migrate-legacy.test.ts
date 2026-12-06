import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { CURRENT_CHAT_VERSION, type ChatRecord, type ExtractionRunUsage, type PlanTree, type SideChatThread, type TurnUsage } from "../src/core/contracts.ts";
import type { ActivityIndex } from "../src/core/contracts/activity.ts";
import type { MockExamSimulation } from "../src/core/contracts/exam-sim.ts";
import type { LearningGoal } from "../src/core/contracts/goals.ts";
import type { CompetencyRecord, EvidenceEntry, LearnerObservation, Watchpoint } from "../src/core/contracts/learner.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

// Isolate LH_DATA_DIR BEFORE dynamically importing config / JSON stores so real profiles are never touched.
const SYNTHETIC_PROFILE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-05-profile-"));
process.env.LH_DATA_DIR = SYNTHETIC_PROFILE_DIR;

const { ACTIVITY_INDEX_FILE, PATHS } = await import("../config.ts");
const { chatStore: jsonChatStore } = await import("../src/store/chats.ts");
const { jobStore: jsonJobStore } = await import("../src/store/jobs.ts");
const { createLearnerStore } = await import("../src/store/learner.ts");
const { createActivityIndexStore } = await import("../src/store/activity-index.ts");
const { createGoalsStore } = await import("../src/store/goals.ts");
const { createExamSimStore } = await import("../src/store/exam-sim.ts");

const { closeAllAppDbs, closeAppDb, getAppDb, openAppDbWithToken, resolveAppDbPath, verifyDbIntegrity } = await import("../src/store/sqlite/db.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { createSqliteJobStore } = await import("../src/store/sqlite/jobs.ts");
const { createSqliteLearnerStore } = await import("../src/store/sqlite/learner.ts");
const { createSqliteActivityIndexStore } = await import("../src/store/sqlite/activity-index.ts");
const { createSqliteGoalsStore } = await import("../src/store/sqlite/goals.ts");
const { createSqliteExamSimStore } = await import("../src/store/sqlite/exam-sim.ts");
const {
	LegacyMigrationError,
	hasLegacyJsonData,
	importLegacyJsonToSqlite,
	migrateLegacyProfileToSqlite,
} = await import("../src/store/sqlite/migrate-legacy.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks, withExclusiveProfileLockSync } = await import("../src/store/sqlite/profile-lock.ts");

const createdDirs: string[] = [SYNTHETIC_PROFILE_DIR];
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

function sleepSync(ms: number): void {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		/* deterministic timestamp spacing */
	}
}

function snapshotLegacyFileHashes(rootDir: string): Record<string, string> {
	const out: Record<string, string> = {};
	const legacySubdirs = ["chats", "jobs", "learner", "goals", "exams-sim"];
	for (const sub of legacySubdirs) {
		const dir = path.join(rootDir, sub);
		if (!fs.existsSync(dir)) continue;
		for (const name of fs.readdirSync(dir).sort()) {
			const full = path.join(dir, name);
			if (!fs.statSync(full).isFile()) continue;
			const digest = createHash("sha256").update(fs.readFileSync(full)).digest("hex");
			out[`${sub}/${name}`] = digest;
		}
	}
	const activityFile = path.join(rootDir, "activity-index.json");
	if (fs.existsSync(activityFile)) {
		out["activity-index.json"] = createHash("sha256").update(fs.readFileSync(activityFile)).digest("hex");
	}
	return out;
}

function stripLeakedSummaryVersion<T extends Record<string, unknown>>(summaries: T[]): Omit<T, "version">[] {
	return summaries.map((s) => {
		const { version: _ignored, ...rest } = s;
		return rest;
	});
}

function makeProbeDoneAndQuizMessages(): LhMessage[] {
	const now = Date.now();
	return [
		{
			id: "m_1",
			role: "assistant",
			content: [{ type: "toolCall", id: "tc_probe_done", name: "probe_done", arguments: { summary: "ready" } }],
			api: "openai-responses",
			provider: "openai",
			model: "test",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: now,
		},
		{
			id: "m_2",
			role: "toolResult",
			toolCallId: "tc_probe_done",
			toolName: "probe_done",
			content: [{ type: "text", text: "ok" }],
			isError: false,
			timestamp: now + 1,
		},
		{
			id: "m_3",
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id: "tc_quiz_1",
					name: "quiz",
					arguments: {
						nodeId: "n1",
						question: "What is det(I)?",
						options: [{ label: "0" }, { label: "1" }],
						correctAnswer: "1",
						explanation: "Determinant of identity matrix is 1.",
					},
				},
			],
			api: "openai-responses",
			provider: "openai",
			model: "test",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: now + 2,
		},
	] as unknown as LhMessage[];
}

function makeActiveProblemMessages(): LhMessage[] {
	const now = Date.now();
	return [
		{
			id: "mp_1",
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id: "tc_prob_1",
					name: "problem",
					arguments: { prompt: "Find eigenvalues of [[2,0],[0,3]]", modelSolution: "2 and 3", mode: "recall" },
				},
			],
			api: "openai-responses",
			provider: "openai",
			model: "test",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: now,
		},
		{
			id: "mp_2",
			role: "toolResult",
			toolCallId: "tc_prob_1",
			toolName: "problem",
			content: [{ type: "text", text: "posed" }],
			isError: false,
			timestamp: now + 1,
		},
	] as unknown as LhMessage[];
}

// Build ONE comprehensive synthetic v0.8.2 profile using the real JSON stores!
interface SyntheticProfileRefs {
	teachChatId: string;
	practiceChatId: string;
	snapshotId: string;
	researchJobId: string;
	pluginJobId: string;
	examGoalAId: string;
	examGoalBId: string;
	freeGoalId: string;
	gradedSimId: string;
	draftSimId: string;
	evChatId: string;
	evSimId: string;
}

function buildSyntheticV082Profile(): SyntheticProfileRefs {
	const learnerStore = createLearnerStore(PATHS.learner);
	const activityStore = createActivityIndexStore(ACTIVITY_INDEX_FILE);
	const goalsStore = createGoalsStore(PATHS.goals);
	const examSimStore = createExamSimStore(PATHS.examsSim);

	const examGoalAId = "goal_exam_a";
	const examGoalBId = "goal_exam_b";
	const freeGoalId = "goal_free";
	const gradedSimId = "sim_graded_1";
	const draftSimId = "sim_draft_1";

	// 1. Chats via real jsonChatStore
	const teachChat = jsonChatStore.createChat(
		"Linear Algebra — Eigenvalues",
		undefined,
		{
			goalId: examGoalAId,
			roadmapNodeId: "node_eigen",
			subject: "Mathematics",
			topic: "Eigenvalues",
			sessionIntent: "teach",
		},
		true,
	);
	jsonChatStore.saveMessages(teachChat.id, makeProbeDoneAndQuizMessages());

	const pngBytes = Buffer.from("synthetic-png-payload-for-m0-05", "utf8");
	const pngBase64 = pngBytes.toString("base64");
	const snapshotId = createHash("sha256").update(pngBytes).digest("hex");
	jsonChatStore.saveImageSnapshot(teachChat.id, snapshotId, {
		mimeType: "image/png",
		data: pngBase64,
		width: 640,
		height: 480,
	});

	const tree: PlanTree = {
		version: 1,
		nodes: [
			{
				id: "n1",
				title: "Characteristic Polynomial",
				summary: "Derive det(A - λI) = 0",
			},
		],
		edges: [],
	};
	jsonChatStore.saveTree(teachChat.id, tree);
	jsonChatStore.saveSettings(teachChat.id, {
		model: { provider: "openai", id: "gpt-4.1" },
		thinkingLevel: "medium",
	});
	const turnUsage: TurnUsage = {
		id: "turn_1",
		messageId: "m_3",
		at: "2026-05-01T10:01:00.000Z",
		model: "openai:gpt-4.1",
		steps: [
			{
				inputTokens: 120,
				outputTokens: 60,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				reasoningTokens: 10,
			},
		],
	};
	jsonChatStore.appendTurnUsage(teachChat.id, turnUsage);
	const extractionUsage: ExtractionRunUsage = {
		startedAt: 1746093600000,
		at: "2026-05-01T10:02:00.000Z",
		durationMs: 420,
		stages: {
			extractor: { model: "openai:gpt-4.1-mini", steps: [] },
			auditor: { model: "openai:gpt-4.1-mini", steps: [] },
		},
	};
	jsonChatStore.appendExtractionUsage(teachChat.id, extractionUsage);
	const sideThread: SideChatThread = {
		id: "side_1",
		anchor: { messageId: "m_3", partId: "m_3-t0", blockIndex: 0, blockText: "det(A - λI) = 0" },
		open: true,
		createdAt: "2026-05-01T10:03:00.000Z",
		messages: [{ id: "sm_1", role: "user", text: "Why subtract λI?", at: "2026-05-01T10:03:00.000Z" }],
	};
	jsonChatStore.updateSideChats(teachChat.id, () => [sideThread]);
	jsonChatStore.renameChat(teachChat.id, "Eigenvalues Deep Dive");

	sleepSync(15);

	const practiceChat = jsonChatStore.createChat("Eigenvalue Drill", "practice", {
		goalId: freeGoalId,
		subject: "Mathematics",
		topic: "Eigenvalues",
		sessionIntent: "practice",
	});
	jsonChatStore.saveMessages(practiceChat.id, makeActiveProblemMessages());

	// 2. Jobs via real jsonJobStore
	const researchJob = jsonJobStore.createJob({
		kind: "research",
		chatId: teachChat.id,
		toolCallId: "tc_res_1",
		activity: "searching",
		input: { question: "Spectral theorem applications" },
	});
	jsonJobStore.updateJob(researchJob.id, {
		status: "done",
		activity: "finished",
		result: { brief: "Spectral theorem applies to symmetric matrices.", sources: [] },
		delivery: { kind: "result", status: "delivered" },
		updatedAt: "2026-05-01T10:05:00.000Z",
	});

	const pluginJob = jsonJobStore.createJob({
		kind: "plugin",
		chatId: practiceChat.id,
		toolCallId: "tc_plug_1",
		plugin: { pluginId: "flashcards", toolName: "sync", workerId: "w1", requestId: "req1" },
	});
	jsonJobStore.updateJob(pluginJob.id, {
		status: "error",
		error: "timeout",
		updatedAt: "2026-05-01T10:06:00.000Z",
	});

	// 3. Goals via real createGoalsStore (including equal examDate + undated goal)
	const examGoalA: LearningGoal = {
		id: examGoalAId,
		kind: "exam",
		title: "Linear Algebra Midterm",
		subject: "Mathematics",
		examDate: "2026-06-15",
		status: "active",
		materials: [],
		scopeContract: {
			summary: "Eigenvalues and diagonalization",
			includedTopics: ["Eigenvalues", "Diagonalization"],
			excludedTopics: ["Jordan normal form"],
			permittedAids: [],
			sourceAnchors: [],
		},
		modules: [{ id: "mod_1", title: "Spectral Theory", order: 1 }],
		nodes: [
			{
				id: "node_eigen",
				moduleId: "mod_1",
				title: "Eigenvalues",
				description: "Compute eigenvalues and eigenvectors",
				operators: ["compute", "prove"],
				prerequisites: [],
				competencyIds: ["comp_eigen"],
				estimatedMinutes: 30,
			},
		],
		architectRounds: [],
		advisoryPivots: [],
		linkedSessionIds: [teachChat.id],
		linkedExamSimIds: [gradedSimId],
		createdAt: "2026-05-01T08:00:00.000Z",
		updatedAt: "2026-05-01T09:00:00.000Z",
	};
	const examGoalB: LearningGoal = {
		...examGoalA,
		id: examGoalBId,
		title: "Physics Midterm (Same Day)",
		subject: "Physics",
		examDate: "2026-06-15",
		modules: [],
		nodes: [],
		linkedSessionIds: [],
		linkedExamSimIds: [],
		updatedAt: "2026-05-02T09:00:00.000Z",
	};
	const freeGoal: LearningGoal = {
		...examGoalA,
		id: freeGoalId,
		kind: "learning_goal",
		title: "Self-paced Proof Writing",
		examDate: undefined,
		modules: [],
		nodes: [],
		linkedSessionIds: [practiceChat.id],
		linkedExamSimIds: [],
		updatedAt: "2026-05-03T09:00:00.000Z",
	};
	goalsStore.saveGoal(freeGoal);
	goalsStore.saveGoal(examGoalB);
	goalsStore.saveGoal(examGoalA);

	// 4. Exam simulations via real createExamSimStore
	const gradedSim: MockExamSimulation = {
		id: gradedSimId,
		title: "Linear Algebra Mock #1",
		subject: "Mathematics",
		goalId: examGoalAId,
		sourceMode: "goal_scope",
		status: "graded",
		durationMinutes: 60,
		permittedAids: [],
		instructions: "Show all derivations.",
		tasks: [
			{
				id: "t1",
				number: 1,
				title: "Characteristic Polynomial",
				prompt: "Find det(A - λI).",
				maxPoints: 10,
				estimatedMinutes: 20,
				operators: ["compute"],
				competencyIds: ["comp_eigen"],
				roadmapNodeId: "node_eigen",
				hiddenRubric: [{ id: "r1", description: "Correct polynomial", maxPoints: 10 }],
				modelSolution: "(2-λ)(3-λ) = 0",
			},
			{
				id: "t2",
				number: 2,
				title: "Eigenvectors",
				prompt: "Compute basis for each eigenspace.",
				maxPoints: 10,
				estimatedMinutes: 20,
				operators: ["compute"],
				competencyIds: ["comp_eigen"],
			},
			{
				id: "t3",
				number: 3,
				title: "Diagonalization Check",
				prompt: "Explain why A is diagonalizable.",
				maxPoints: 10,
				estimatedMinutes: 20,
				operators: ["explain"],
				competencyIds: ["comp_diag"],
			},
		],
		answers: {
			t1: { taskId: "t1", text: "(2-λ)(3-λ)=0", attachmentIds: [], flagged: false, updatedAt: "2026-05-02T10:30:00.000Z" },
		},
		goodNotesUpload: {
			attachmentId: "att_gn_legacy",
			filename: "handwritten.pdf",
			uploadedAt: "2026-05-02T10:40:00.000Z",
			pageCount: 3,
			warnings: [],
			pages: [
				{ page: 1, taskIds: ["t1"], classification: "annotated_handwriting" },
				{ page: 2, taskIds: ["t2"], classification: "empty" },
				{ page: 3, taskIds: ["t3"], classification: "annotated_handwriting" },
			],
		},
		submittedAt: "2026-05-02T11:00:00.000Z",
		elapsedSeconds: 3200,
		grading: {
			gradedAt: "2026-05-02T11:05:00.000Z",
			model: "openai:gpt-4.1",
			totalMaxPoints: 30,
			totalAwardedPoints: 22,
			provisionalRatio: 0.733,
			needsReviewCount: 1, // effectiveNeedsReviewCount MUST be 3!
			overallFeedback: "Solid start; review flagged pages.",
			gradedTaskPageStates: {
				t1: { 1: "included" },
				t2: { 2: "excluded_blank" },
				t3: { 3: "raster_failed" },
			},
			taskResults: [
				{
					taskId: "t1",
					maxPoints: 10,
					awardedPoints: 8,
					errorSplit: { conceptual: 0, execution: 2, careless: 0, omitted: 0 },
					needsReview: true,
					criteria: [],
					summaryFeedback: "Check sign on λ.",
					clarifications: [],
				},
				{
					taskId: "t2",
					maxPoints: 10,
					awardedPoints: 7,
					errorSplit: { conceptual: 0, execution: 3, careless: 0, omitted: 0 },
					needsReview: false,
					criteria: [],
					summaryFeedback: "Good basis.",
					clarifications: [],
				},
				{
					taskId: "t3",
					maxPoints: 10,
					awardedPoints: 7,
					errorSplit: { conceptual: 3, execution: 0, careless: 0, omitted: 0 },
					needsReview: false,
					criteria: [],
					summaryFeedback: "Mention algebraic vs geometric multiplicity.",
					clarifications: [],
				},
			],
		},
		createdAt: "2026-05-02T09:00:00.000Z",
		updatedAt: "2026-05-02T11:05:00.000Z",
	};
	const draftSim: MockExamSimulation = {
		...gradedSim,
		id: draftSimId,
		title: "Untimed Draft",
		goalId: undefined,
		status: "draft",
		durationMinutes: null,
		goodNotesUpload: undefined,
		submittedAt: undefined,
		grading: undefined,
		createdAt: "2026-05-01T08:00:00.000Z",
		updatedAt: "2026-05-01T08:30:00.000Z",
	};
	examSimStore.saveSimulation(draftSim);
	examSimStore.saveSimulation(gradedSim);

	// 5. Learner memory via real createLearnerStore
	const compEigen: CompetencyRecord = {
		id: "comp_eigen",
		subject: "Mathematics",
		topic: "Eigenvalues",
		title: "Compute eigenvalues from characteristic polynomial",
		aliases: ["characteristic-polynomial"],
		goalIds: [examGoalAId],
		roadmapNodeIds: ["node_eigen"],
		createdAt: "2026-05-01T09:00:00.000Z",
		updatedAt: "2026-05-02T11:10:00.000Z",
	};
	const compDiag: CompetencyRecord = {
		id: "comp_diag",
		subject: "Mathematics",
		topic: "Diagonalization",
		title: "Verify diagonalizability via multiplicity",
		aliases: [],
		goalIds: [examGoalAId],
		roadmapNodeIds: [],
		createdAt: "2026-05-01T09:00:00.000Z",
		updatedAt: "2026-05-02T11:10:00.000Z",
	};
	learnerStore.saveCompetencies([compEigen, compDiag]);

	const evChat: EvidenceEntry = {
		id: "ev_chat_1",
		dedupeKey: `chat:${teachChat.id}:m_3`,
		at: "2026-05-01T10:04:00.000Z",
		sourceKind: "quiz",
		chatId: teachChat.id,
		goalId: examGoalAId,
		roadmapNodeId: "node_eigen",
		subject: "Mathematics",
		topic: "Eigenvalues",
		competencyIds: ["comp_eigen"],
		questionMode: "multiple_choice",
		promptSummary: "What is det(I)?",
		original: {
			outcome: "partial",
			rung: "R1",
			missClass: "execution",
			score: 0.6,
			verdict: "Minor sign slip.",
			gradingMethod: "ai_assessment",
		},
		adjustments: [],
	};
	const evSim: EvidenceEntry = {
		id: "ev_sim_1",
		dedupeKey: `exam-sim:${gradedSimId}:t1`,
		at: "2026-05-02T11:06:00.000Z",
		sourceKind: "exam_sim",
		examSimId: gradedSimId,
		examTaskId: "t1",
		goalId: examGoalAId,
		roadmapNodeId: "node_eigen",
		subject: "Mathematics",
		topic: "Eigenvalues",
		competencyIds: ["comp_eigen", "comp_diag"],
		questionMode: "exam_task",
		promptSummary: "Find det(A - λI).",
		original: {
			outcome: "solved",
			rung: "R0",
			missClass: null,
			score: 0.9,
			verdict: "Clean derivation.",
			gradingMethod: "exam_rubric",
		},
		adjustments: [],
	};
	learnerStore.appendEvidence(evChat);
	learnerStore.appendEvidence(evSim);
	learnerStore.appendEvidenceAdjustment(evChat.id, {
		id: "adj_1",
		at: "2026-05-01T10:10:00.000Z",
		action: "re_evaluate",
		reasonCategory: "misinterpreted",
		note: "Sign was correct in second line.",
		actor: "ai_reevaluator",
		isManualOverride: false,
		newAssessment: {
			outcome: "solved",
			rung: "R0",
			missClass: null,
			score: 1,
			verdict: "Fully correct after re-read.",
			gradingMethod: "ai_assessment",
		},
	});

	const wp: Watchpoint = {
		id: "wp_1",
		subject: "Mathematics",
		topic: "Eigenvalues",
		title: "Zero eigenvalue edge case",
		pattern: "Forgets to check λ = 0 case",
		missClass: "execution",
		competencyIds: ["comp_eigen"],
		evidenceIds: [evChat.id],
		status: "active",
		source: "deterministic",
		createdAt: "2026-05-01T10:04:00.000Z",
		updatedAt: "2026-05-01T10:04:00.000Z",
	};
	learnerStore.saveWatchpoints([wp]);

	const obs: LearnerObservation = {
		id: "obs_1",
		kind: "effective_scaffold",
		scope: "subject",
		subject: "Mathematics",
		competencyIds: ["comp_eigen"],
		statement: "Concrete 2x2 examples precede successful abstract proofs.",
		falsificationCondition: "Completes abstract proof accurately without needing a 2x2 example.",
		evidenceIds: [evChat.id],
		status: "confirmed",
		userConfirmed: true,
		createdAt: "2026-05-01T10:05:00.000Z",
		updatedAt: "2026-05-01T10:05:00.000Z",
	};
	learnerStore.saveObservations([obs]);

	learnerStore.writeCuratorState({
		lastRunAt: "2026-05-02T12:00:00.000Z",
		lastStatus: "ok",
		lastContentFingerprint: "fp_m0_05",
		legacyRepairV080At: "2026-05-01T09:00:00.000Z",
	});

	// 6. Activity index via real createActivityIndexStore
	const activityIndex: ActivityIndex = {
		version: 1,
		rebuiltAt: "2026-05-02T12:00:00.000Z",
		updatedAt: "2026-05-02T12:00:00.000Z",
		sessionWatermarks: {
			[teachChat.id]: {
				updatedAt: "2026-05-01T10:04:00.000Z",
				messageCount: 3,
				subject: "Mathematics",
				dayContributions: {
					"2026-05-01": {
						focusedMinutes: 25,
						turns: 3,
						practiceSolved: 1,
						practiceAttempts: 1,
						hours: { "10": 25 },
					},
				},
			},
		},
		examSimWatermarks: {
			[gradedSimId]: {
				updatedAt: "2026-05-02T11:05:00.000Z",
				date: "2026-05-02",
				minutes: 53,
				subject: "Mathematics",
			},
		},
		days: {
			"2026-05-01": {
				date: "2026-05-01",
				focusedMinutes: 25,
				turns: 3,
				practiceSolved: 1,
				practiceAttempts: 1,
				flashcardReviews: 0,
				examSimMinutes: 0,
				bySubjectMinutes: { Mathematics: 25 },
				sessionIds: [teachChat.id],
			},
		},
		weekdayMinutes: [0, 0, 0, 0, 25, 53, 0],
		hourMinutes: Array.from({ length: 24 }, (_, h) => (h === 10 ? 25 : 0)),
	};
	activityStore.writeIndex(activityIndex);

	return {
		teachChatId: teachChat.id,
		practiceChatId: practiceChat.id,
		snapshotId,
		researchJobId: researchJob.id,
		pluginJobId: pluginJob.id,
		examGoalAId,
		examGoalBId,
		freeGoalId,
		gradedSimId,
		draftSimId,
		evChatId: evChat.id,
		evSimId: evSim.id,
	};
}

const PROFILE_REFS = buildSyntheticV082Profile();

function cloneProfileToTempDir(prefix: string): string {
	const dir = makeTempDir(prefix);
	fs.cpSync(SYNTHETIC_PROFILE_DIR, dir, { recursive: true });
	return dir;
}

describe("M0-05: crash-safe v0.8.2 JSON -> SQLite migration", () => {
	it("migrates full contents & cross-references identically via Store APIs, preserves JSON byte-for-byte, and verifies integrity/closed/no-WAL before activation", () => {
		const workDir = cloneProfileToTempDir("lh-m0-05-full-");
		const hashesBefore = snapshotLegacyFileHashes(workDir);
		assert.ok(Object.keys(hashesBefore).length >= 12, "synthetic profile should contain all 6 legacy domains");
		assert.equal(hasLegacyJsonData(workDir), true);

		let preActivateVerified = false;
		const result = migrateLegacyProfileToSqlite(workDir, {
			beforeActivate({ stagingDbPath, targetDbPath }) {
				// Target DB must NOT exist yet before atomic rename
				assert.equal(fs.existsSync(targetDbPath), false);
				assert.equal(fs.existsSync(stagingDbPath), true);
				// NO WAL or SHM files may remain beside the closed staging DB
				assert.equal(fs.existsSync(`${stagingDbPath}-wal`), false);
				assert.equal(fs.existsSync(`${stagingDbPath}-shm`), false);
				// Standalone integrity check must pass on the closed file
				const integrity = verifyDbIntegrity(stagingDbPath);
				assert.equal(integrity.ok, true, `staging integrity failed: ${integrity.details.join("; ")}`);
				// Probing stagingDbPath read-only with no WAL proves all data is flushed into the single file and handle is closed
				const probe = new DatabaseSync(stagingDbPath, { readOnly: true });
				try {
					const chatCount = (probe.prepare("SELECT COUNT(*) AS c FROM chats").get() as { c: number }).c;
					const evCount = (probe.prepare("SELECT COUNT(*) AS c FROM evidence").get() as { c: number }).c;
					assert.equal(Number(chatCount), 2);
					assert.equal(Number(evCount), 2);
				} finally {
					probe.close();
				}
				preActivateVerified = true;
			},
		});

		assert.equal(preActivateVerified, true);
		assert.equal(result.status, "migrated");
		assert.ok(result.report !== null);
		const targetDbPath = resolveAppDbPath(workDir);
		assert.equal(fs.existsSync(targetDbPath), true);
		assert.equal(fs.existsSync(`${targetDbPath}.migrating`), false);
		assert.equal(fs.existsSync(`${targetDbPath}-wal`), false);
		assert.equal(fs.existsSync(`${targetDbPath}-shm`), false);

		// Verify standalone activated DB has all data even BEFORE getAppDb() re-enables WAL
		assert.equal(verifyDbIntegrity(targetDbPath).ok, true);

		// Verify EVERY legacy JSON source file is byte-for-byte unchanged
		assert.deepEqual(snapshotLegacyFileHashes(workDir), hashesBefore);

		// Compare migrated contents & cross-references through the Store APIs (JSON vs SQLite)
		ensureProfileBootstrapped(workDir);
		const jsonLearner = createLearnerStore(path.join(workDir, "learner"));
		const jsonActivity = createActivityIndexStore(path.join(workDir, "activity-index.json"));
		const jsonGoals = createGoalsStore(path.join(workDir, "goals"));
		const jsonExamSim = createExamSimStore(path.join(workDir, "exams-sim"));

		const sqliteChats = createSqliteChatStore(workDir);
		const sqliteJobs = createSqliteJobStore(workDir);
		const sqliteLearner = createSqliteLearnerStore(workDir);
		const sqliteActivity = createSqliteActivityIndexStore(workDir);
		const sqliteGoals = createSqliteGoalsStore(workDir);
		const sqliteExamSim = createSqliteExamSimStore(workDir);

		// 1. Chats: summaries, full records, messages, imageSnapshots, tree, turns, extractions, settings, learningContext, sideChats
		const migratedChatSummaries = sqliteChats.listChats();
		assert.deepEqual(
			migratedChatSummaries,
			stripLeakedSummaryVersion(jsonChatStore.listChats() as unknown as Record<string, unknown>[]),
		);
		const teachSummary = migratedChatSummaries.find((c) => c.id === PROFILE_REFS.teachChatId);
		const practiceSummary = migratedChatSummaries.find((c) => c.id === PROFILE_REFS.practiceChatId);
		assert.equal(teachSummary?.phase, "teach");
		assert.equal(teachSummary?.pendingQuestion, true);
		assert.equal(practiceSummary?.kind, "practice");
		assert.equal(practiceSummary?.pendingProblem, true);
		for (const chatId of [PROFILE_REFS.teachChatId, PROFILE_REFS.practiceChatId]) {
			const jsonRecord = jsonChatStore.getChat(chatId);
			const sqliteRecord = sqliteChats.getChat(chatId);
			// T9/3.12: the SQLite adapter now exposes the same observable modifiedAt as JSON.
			assert.deepEqual(sqliteRecord, jsonRecord);
		}
		const migratedTeach = sqliteChats.getChat(PROFILE_REFS.teachChatId);
		assert.ok(migratedTeach?.imageSnapshots?.[PROFILE_REFS.snapshotId]);
		assert.equal(migratedTeach?.imageSnapshots?.[PROFILE_REFS.snapshotId]?.width, 640);

		// Verify modified_at column matches the legacy JSON modifiedAt exactly
		const rawTeachJson = JSON.parse(
			fs.readFileSync(path.join(workDir, "chats", `${PROFILE_REFS.teachChatId}.json`), "utf8"),
		) as { modifiedAt?: string };
		const db = getAppDb(workDir);
		const modRow = db.prepare("SELECT modified_at FROM chats WHERE id = ?").get(PROFILE_REFS.teachChatId) as {
			modified_at: string;
		};
		assert.equal(modRow.modified_at, rawTeachJson.modifiedAt);

		// 2. Jobs: listJobs, getJob, findJobByToolCallId
		for (const chatId of [PROFILE_REFS.teachChatId, PROFILE_REFS.practiceChatId]) {
			assert.deepEqual(sqliteJobs.listJobs(chatId), jsonJobStore.listJobs(chatId));
		}
		assert.deepEqual(sqliteJobs.getJob(PROFILE_REFS.researchJobId), jsonJobStore.getJob(PROFILE_REFS.researchJobId));
		assert.deepEqual(sqliteJobs.getJob(PROFILE_REFS.pluginJobId), jsonJobStore.getJob(PROFILE_REFS.pluginJobId));
		assert.deepEqual(
			sqliteJobs.findJobByToolCallId(PROFILE_REFS.teachChatId, "tc_res_1"),
			jsonJobStore.findJobByToolCallId(PROFILE_REFS.teachChatId, "tc_res_1"),
		);

		// 3. Learner: competencies, evidence (including immutable original + adjustments), watchpoints, observations, curator state, evidence_competencies
		assert.deepEqual(sqliteLearner.listCompetencies(), jsonLearner.listCompetencies());
		assert.deepEqual(sqliteLearner.readEvidence(), jsonLearner.readEvidence());
		assert.deepEqual(sqliteLearner.listWatchpoints(), jsonLearner.listWatchpoints());
		assert.deepEqual(sqliteLearner.listObservations(), jsonLearner.listObservations());
		assert.deepEqual(sqliteLearner.readCuratorState(), jsonLearner.readCuratorState());

		const evLinks = (
			db
				.prepare("SELECT evidence_id, competency_id FROM evidence_competencies ORDER BY evidence_id, competency_id")
				.all() as Array<{ evidence_id: string; competency_id: string }>
		).map((r) => [r.evidence_id, r.competency_id]);
		assert.deepEqual(evLinks, [
			[PROFILE_REFS.evChatId, "comp_eigen"],
			[PROFILE_REFS.evSimId, "comp_diag"],
			[PROFILE_REFS.evSimId, "comp_eigen"],
		]);

		// 4. Activity Index
		assert.deepEqual(sqliteActivity.readIndex(), jsonActivity.readIndex());

		// 5. Goals (exact contents AND sorting with equal & missing examDate)
		assert.deepEqual(sqliteGoals.listGoals(), jsonGoals.listGoals());
		assert.deepEqual(
			sqliteGoals.listGoals().map((g) => g.id),
			[PROFILE_REFS.examGoalAId, PROFILE_REFS.examGoalBId, PROFILE_REFS.freeGoalId],
		);

		// 6. Exam Simulations (precomputed summaries incl. effectiveNeedsReviewCount=3 AND full payloads)
		assert.deepEqual(sqliteExamSim.listSimulations(), jsonExamSim.listSimulations());
		assert.deepEqual(sqliteExamSim.listFullSimulations(), jsonExamSim.listFullSimulations());
		const gradedSummary = sqliteExamSim.listSimulations().find((s) => s.id === PROFILE_REFS.gradedSimId);
		assert.equal(gradedSummary?.needsReviewCount, 3);

		// 7. Cross-store reference integrity through Store APIs
		const linkedGoal = sqliteGoals.getGoal(migratedTeach!.learningContext!.goalId!);
		assert.ok(linkedGoal);
		assert.ok(linkedGoal.nodes.some((n) => n.id === migratedTeach!.learningContext!.roadmapNodeId));
		assert.ok(linkedGoal.linkedSessionIds.includes(PROFILE_REFS.teachChatId));
		assert.ok(linkedGoal.linkedExamSimIds.includes(PROFILE_REFS.gradedSimId));

		const migratedSim = sqliteExamSim.getSimulation(PROFILE_REFS.gradedSimId);
		assert.equal(migratedSim?.goalId, linkedGoal.id);

		const migratedEvChat = sqliteLearner.getEvidence(PROFILE_REFS.evChatId);
		assert.ok(migratedEvChat);
		assert.ok(sqliteChats.getChat(migratedEvChat.chatId!));
		assert.ok(sqliteGoals.getGoal(migratedEvChat.goalId!));
		assert.equal(migratedEvChat.original.outcome, "partial");
		assert.equal(migratedEvChat.adjustments.length, 1);
		assert.equal(migratedEvChat.adjustments[0]?.newAssessment?.outcome, "solved");

		const migratedEvSim = sqliteLearner.getEvidence(PROFILE_REFS.evSimId);
		assert.ok(migratedEvSim);
		assert.ok(sqliteExamSim.getSimulation(migratedEvSim.examSimId!));
		for (const cid of migratedEvSim.competencyIds) {
			assert.ok(sqliteLearner.getCompetency(cid));
		}

		closeAppDb(workDir);
	});

	it("recovers cleanly from an abort before final rename and orphaned .migrating/WAL files without creating duplicates", () => {
		const workDir = cloneProfileToTempDir("lh-m0-05-crash-");
		const hashesBefore = snapshotLegacyFileHashes(workDir);
		const targetDbPath = resolveAppDbPath(workDir);
		const captured: { bytes: Buffer | null } = { bytes: null };

		// 1. Abort right before final rename
		assert.throws(
			() =>
				migrateLegacyProfileToSqlite(workDir, {
					beforeActivate({ stagingDbPath }) {
						captured.bytes = fs.readFileSync(stagingDbPath);
						throw new Error("simulated crash before final rename");
					},
				}),
			/simulated crash before final rename/,
		);
		assert.equal(fs.existsSync(targetDbPath), false);
		assert.deepEqual(snapshotLegacyFileHashes(workDir), hashesBefore);
		assert.ok(captured.bytes !== null && captured.bytes.length > 0);

		// 2. Simulate orphaned .migrating + .migrating-wal + .migrating-shm left by a hard kill
		const stagingDbPath = `${targetDbPath}.migrating`;
		fs.writeFileSync(stagingDbPath, captured.bytes);
		fs.writeFileSync(`${stagingDbPath}-wal`, Buffer.from("stale-wal-bytes"));
		fs.writeFileSync(`${stagingDbPath}-shm`, Buffer.from("stale-shm-bytes"));

		// 3. Restart migration cleanly -> succeeds with zero duplicates
		const retryResult = migrateLegacyProfileToSqlite(workDir);
		assert.equal(retryResult.status, "migrated");
		assert.equal(fs.existsSync(targetDbPath), true);
		assert.equal(fs.existsSync(stagingDbPath), false);
		assert.equal(fs.existsSync(`${stagingDbPath}-wal`), false);
		assert.equal(fs.existsSync(`${stagingDbPath}-shm`), false);
		assert.deepEqual(snapshotLegacyFileHashes(workDir), hashesBefore);

		ensureProfileBootstrapped(workDir);
		const sqliteChats = createSqliteChatStore(workDir);
		const sqliteJobs = createSqliteJobStore(workDir);
		const sqliteLearner = createSqliteLearnerStore(workDir);
		const sqliteGoals = createSqliteGoalsStore(workDir);
		const sqliteExamSim = createSqliteExamSimStore(workDir);

		assert.equal(sqliteChats.listChats().length, 2);
		assert.equal(sqliteJobs.listJobs(PROFILE_REFS.teachChatId).length, 1);
		assert.equal(sqliteJobs.listJobs(PROFILE_REFS.practiceChatId).length, 1);
		assert.equal(sqliteLearner.listCompetencies().length, 2);
		assert.equal(sqliteLearner.readEvidence().length, 2);
		assert.equal(sqliteLearner.listWatchpoints().length, 1);
		assert.equal(sqliteLearner.listObservations().length, 1);
		assert.equal(sqliteGoals.listGoals().length, 3);
		assert.equal(sqliteExamSim.listSimulations().length, 2);

		// 4. Direct importLegacyJsonToSqlite called a second time on the same DB is also idempotent (0 duplicates)
		const db = getAppDb(workDir);
		const secondImport = importLegacyJsonToSqlite(workDir, db);
		assert.equal(secondImport.counts.chats, 2);
		assert.equal(secondImport.counts.evidence, 2);
		assert.equal(sqliteChats.listChats().length, 2);
		assert.equal(sqliteLearner.readEvidence().length, 2);
		assert.equal(sqliteGoals.listGoals().length, 3);
		assert.equal(sqliteExamSim.listSimulations().length, 2);

		closeAppDb(workDir);
	});

	it("never overwrites or mutates an already existing learnharness.db", () => {
		const workDir = cloneProfileToTempDir("lh-m0-05-existing-db-");
		const hashesBefore = snapshotLegacyFileHashes(workDir);

		// Create an existing target DB with a sentinel value and close it cleanly.
		// Use the controlled token opener so no legacy migration runs before the sentinel exists.
		withExclusiveProfileLockSync(workDir, "test-existing-db", (token) => {
			const db = openAppDbWithToken(workDir, token);
			db.prepare("INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)").run(
				"existing_sentinel",
				"2026-05-01T00:00:00.000Z",
				JSON.stringify({ preserveMe: true }),
			);
			db.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;");
		});
		closeAppDb(workDir);

		const targetDbPath = resolveAppDbPath(workDir);
		const dbHashBefore = createHash("sha256").update(fs.readFileSync(targetDbPath)).digest("hex");

		const result = migrateLegacyProfileToSqlite(workDir);
		assert.equal(result.status, "skipped_target_exists");
		assert.equal(result.report, null);

		const dbHashAfter = createHash("sha256").update(fs.readFileSync(targetDbPath)).digest("hex");
		assert.equal(dbHashAfter, dbHashBefore);
		assert.deepEqual(snapshotLegacyFileHashes(workDir), hashesBefore);

		// Sentinel is still intact and legacy chats were NOT merged into it
		ensureProfileBootstrapped(workDir);
		const reopen = getAppDb(workDir);
		const sentinel = reopen.prepare("SELECT payload_json FROM kv_state WHERE key = ?").get("existing_sentinel") as {
			payload_json: string;
		};
		assert.deepEqual(JSON.parse(sentinel.payload_json), { preserveMe: true });
		const chatCount = (reopen.prepare("SELECT COUNT(*) AS c FROM chats").get() as { c: number }).c;
		assert.equal(Number(chatCount), 0);
		closeAppDb(workDir);
	});

	it("reports corrupt JSON, corrupt JSONL lines, and unsupported schema versions clearly and refuses to activate", () => {
		// Case A: Corrupt chat JSON file
		{
			const dir = cloneProfileToTempDir("lh-m0-05-corrupt-chat-");
			fs.writeFileSync(path.join(dir, "chats", "chat_corrupt.json"), "{ not valid json", "utf8");
			const hashesBefore = snapshotLegacyFileHashes(dir);

			assert.throws(
				() => migrateLegacyProfileToSqlite(dir),
				(err: unknown) => {
					assert.ok(err instanceof LegacyMigrationError);
					assert.ok(
						err.issues.some((i) => i.domain === "chats" && i.filePath.endsWith("chat_corrupt.json") && i.code === "corrupt_json"),
					);
					return true;
				},
			);
			assert.equal(fs.existsSync(resolveAppDbPath(dir)), false);
			assert.equal(fs.existsSync(`${resolveAppDbPath(dir)}.migrating`), false);
			assert.deepEqual(snapshotLegacyFileHashes(dir), hashesBefore);
		}

		// Case B: Unsupported future schema versions (chat version > CURRENT_CHAT_VERSION AND activity-index version !== 1)
		{
			const dir = cloneProfileToTempDir("lh-m0-05-future-ver-");
			fs.writeFileSync(
				path.join(dir, "chats", "chat_future.json"),
				JSON.stringify({
					id: "chat_future",
					title: "Future Chat",
					version: CURRENT_CHAT_VERSION + 1,
					createdAt: "2026-05-01T00:00:00.000Z",
					updatedAt: "2026-05-01T00:00:00.000Z",
					messages: [],
				}),
				"utf8",
			);
			fs.writeFileSync(
				path.join(dir, "activity-index.json"),
				JSON.stringify({ version: 2, updatedAt: "2026-05-01T00:00:00.000Z", days: {}, sessionWatermarks: {} }),
				"utf8",
			);

			assert.throws(
				() => migrateLegacyProfileToSqlite(dir),
				(err: unknown) => {
					assert.ok(err instanceof LegacyMigrationError);
					assert.ok(
						err.issues.some((i) => i.domain === "chats" && i.code === "unsupported_version" && i.filePath.endsWith("chat_future.json")),
					);
					assert.ok(
						err.issues.some(
							(i) => i.domain === "activity-index" && i.code === "unsupported_version" && i.filePath.endsWith("activity-index.json"),
						),
					);
					return true;
				},
			);
			assert.equal(fs.existsSync(resolveAppDbPath(dir)), false);
		}

		// Case C: Corrupt JSONL line in learner/evidence.jsonl (must NEVER be silently skipped!)
		{
			const dir = cloneProfileToTempDir("lh-m0-05-corrupt-jsonl-");
			const evFile = path.join(dir, "learner", "evidence.jsonl");
			fs.appendFileSync(evFile, '{"id":"ev_truncated"\n', "utf8");

			assert.throws(
				() => migrateLegacyProfileToSqlite(dir),
				(err: unknown) => {
					assert.ok(err instanceof LegacyMigrationError);
					assert.ok(
						err.issues.some(
							(i) =>
								i.domain === "learner" &&
								i.filePath.endsWith("evidence.jsonl") &&
								i.line === 3 &&
								i.code === "corrupt_json",
						),
					);
					return true;
				},
			);
			assert.equal(fs.existsSync(resolveAppDbPath(dir)), false);
		}

		// Case D: Invalid shapes across learner, goals, exam-sim + direct importLegacyJsonToSqlite writes 0 partial rows
		{
			const dir = cloneProfileToTempDir("lh-m0-05-corrupt-multi-");
			fs.writeFileSync(path.join(dir, "learner", "competencies.json"), JSON.stringify({ not: "an array" }), "utf8");
			fs.writeFileSync(path.join(dir, "goals", "goal_bad.json"), JSON.stringify({ id: "wrong_id" }), "utf8");
			fs.writeFileSync(path.join(dir, "exams-sim", "sim_bad.json"), "[]", "utf8");

			const freshDbDir = makeTempDir("lh-m0-05-direct-fail-db-");
			ensureProfileBootstrapped(freshDbDir);
			const db = getAppDb(freshDbDir);
			assert.throws(
				() => importLegacyJsonToSqlite(dir, db),
				(err: unknown) => {
					assert.ok(err instanceof LegacyMigrationError);
					assert.ok(err.issues.some((i) => i.domain === "learner" && i.filePath.endsWith("competencies.json")));
					assert.ok(err.issues.some((i) => i.domain === "goals" && i.filePath.endsWith("goal_bad.json")));
					assert.ok(err.issues.some((i) => i.domain === "exam-sim" && i.filePath.endsWith("sim_bad.json")));
					return true;
				},
			);
			// Zero partial rows may have been written to the open DB
			assert.equal(Number((db.prepare("SELECT COUNT(*) AS c FROM chats").get() as { c: number }).c), 0);
			assert.equal(Number((db.prepare("SELECT COUNT(*) AS c FROM evidence").get() as { c: number }).c), 0);
			assert.equal(Number((db.prepare("SELECT COUNT(*) AS c FROM goals").get() as { c: number }).c), 0);
			assert.equal(Number((db.prepare("SELECT COUNT(*) AS c FROM exam_simulations").get() as { c: number }).c), 0);
			closeAppDb(freshDbDir);
		}
	});

	it("skips cleanly without creating learnharness.db when a profile has no legacy JSON data", () => {
		const emptyDir = makeTempDir("lh-m0-05-empty-");
		fs.mkdirSync(path.join(emptyDir, "chats"), { recursive: true });
		assert.equal(hasLegacyJsonData(emptyDir), false);

		const res = migrateLegacyProfileToSqlite(emptyDir);
		assert.equal(res.status, "skipped_no_legacy_data");
		assert.equal(res.report, null);
		assert.equal(fs.existsSync(resolveAppDbPath(emptyDir)), false);
	});
});

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of createdDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
