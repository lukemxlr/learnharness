import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import {
	applyChatToActivityIndex,
	buildCanonicalCompetencyMap,
	buildRecommendationsByBudget,
	buildSessionPanelView,
	deriveAllCompetencyStates,
	rebuildActivityIndex,
	renderExamPaperHtml,
	renderMarkdownMathHtml,
	sanitizeExamSimulationForClient,
	type ChatRecord,
	type CompetencyRecord,
	type EvidenceEntry,
	type LearningGoal,
	type MockExamSimulation,
	type Watchpoint,
} from "../src/core/index.ts";

// Isolate LH_DATA_DIR BEFORE importing any server/store modules so repo/data and %APPDATA% are NEVER touched.
const isolatedDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-review-regression-"));
process.env.LH_DATA_DIR = isolatedDataDir;

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs, closeAppDb } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(isolatedDataDir);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed (${boot.code}): ${boot.error}`);

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(isolatedDataDir, { recursive: true, force: true });
});

function fakeVisionModel(id = "mock-vision-strong"): Model<any> {
	return {
		id,
		name: id,
		api: "openai-responses",
		provider: "mock",
		baseUrl: "http://mock.invalid",
		reasoning: false,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 4096,
	};
}

function scriptedToolEngine(
	calls: Array<{ name: string; arguments: Record<string, unknown> } | { throwError: string }>,
	onCall?: (callIndex: number, context: unknown) => void,
): PiEngine {
	let idx = 0;
	const model = fakeVisionModel();
	return {
		model,
		level: "off",
		streamFn: (_reqModel, context) => {
			const callIdx = idx++;
			onCall?.(callIdx, context);
			const step = calls[Math.min(callIdx, calls.length - 1)]!;
			if ("throwError" in step) {
				throw new Error(step.throwError);
			}
			const stream = createAssistantMessageEventStream();
			const message: AssistantMessage = {
				role: "assistant",
				content: [{ type: "toolCall", id: `tc_${callIdx + 1}`, name: step.name, arguments: step.arguments as any }],
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: {
					input: 100,
					output: 50,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 150,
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
}

function makeMinimalPdfBytes(label = "Task 1 Solution"): Buffer {
	const content = `BT /F1 12 Tf 72 720 Td (${label}) Tj ET`;
	const objs = [
		"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
		"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
		"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
		`4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`,
		"5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
	];
	let pdf = "%PDF-1.4\n";
	const offsets: number[] = [0];
	for (const obj of objs) {
		offsets.push(Buffer.byteLength(pdf, "utf8"));
		pdf += obj;
	}
	const xrefOffset = Buffer.byteLength(pdf, "utf8");
	pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
	for (let i = 1; i <= objs.length; i++) {
		pdf += `${String(offsets[i]!).padStart(10, "0")} 00000 n \n`;
	}
	pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
	return Buffer.from(pdf, "utf8");
}

describe("Review Fix Regression Suite — All P0/P1/P2 E2E Scenarios", () => {
	it("1. Teaching explain stays neutral (ungraded) and NEVER downgrades mastery; quiz & dontKnow flow into Memory & Recommendations", async () => {
		const { ensureCompetency, getLearnerMemorySnapshot, recordTurnEvidence } = await import(
			"../src/server/learner-memory.ts"
		);
		const { stores } = await import("../src/server/stores.ts");

		const comp = ensureCompetency({
			subject: "Physics",
			topic: "Newton's Second Law",
			title: "Newton's Second Law",
		});

		// Give the learner 2 spaced R0 independent proofs so the competency is Consolidated!
		const p1: EvidenceEntry = {
			id: "ev_r0_1",
			dedupeKey: "seed:r0:1",
			at: "2026-11-10T10:00:00Z",
			sourceKind: "practice",
			subject: "Physics",
			topic: "Newton's Second Law",
			competencyIds: [comp.id],
			promptSummary: "Compute net force on inclined plane",
			original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Solved cleanly.", gradingMethod: "ai_assessment" },
			adjustments: [],
		};
		const p2: EvidenceEntry = {
			id: "ev_r0_2",
			dedupeKey: "seed:r0:2",
			at: "2026-11-13T10:00:00Z",
			sourceKind: "practice",
			subject: "Physics",
			topic: "Newton's Second Law",
			competencyIds: [comp.id],
			promptSummary: "Two-block pulley acceleration",
			original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Solved cleanly.", gradingMethod: "ai_assessment" },
			adjustments: [],
		};
		stores.learnerStore.appendEvidence(p1);
		stores.learnerStore.appendEvidence(p2);

		let snap = getLearnerMemorySnapshot(new Date("2026-11-14T10:00:00Z"));
		assert.equal(snap.competencies.find((c) => c.id === comp.id)?.state.masteryStatus, "consolidated");

		// Now the student answers an open teaching `explain` question (ungraded free text!) — MUST NOT downgrade or create watchpoint!
		const explainChat: ChatRecord = {
			id: "chat_explain_p01",
			version: 1,
			title: "Newton's Second Law",
			kind: "teach",
			createdAt: "2026-11-14T11:00:00Z",
			updatedAt: "2026-11-14T11:05:00Z",
			learningContext: { subject: "Physics", topic: "Newton's Second Law", competencyIds: [comp.id] },
			messages: [
				{
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: "tc_explain_1",
							name: "explain",
							arguments: { question: "In your own words, how does net force relate to acceleration?" },
						},
					],
					timestamp: Date.parse("2026-11-14T11:01:00Z"),
				} as any,
				{
					role: "toolResult",
					toolCallId: "tc_explain_1",
					toolName: "explain",
					content: [{ type: "text", text: "Acceleration is proportional to net force and inversely proportional to mass." }],
					details: {
						kind: "explain",
						questionText: "In your own words, how does net force relate to acceleration?",
						text: "Acceleration is proportional to net force and inversely proportional to mass.",
						dontKnow: false,
						confidence: 80,
						confidenceTouched: true,
					},
					timestamp: Date.parse("2026-11-14T11:02:00Z"),
				} as any,
			],
		};

		const explainResult = await recordTurnEvidence(explainChat);
		assert.equal(explainResult.recordedCount, 1);

		snap = getLearnerMemorySnapshot(new Date("2026-11-14T12:00:00Z"));
		const explainEv = snap.evidence.find((e) => e.toolCallId === "tc_explain_1");
		assert.equal(explainEv?.original.outcome, "ungraded");
		assert.equal(
			snap.competencies.find((c) => c.id === comp.id)?.state.masteryStatus,
			"consolidated",
			"Ungraded explain answer MUST NEVER degrade consolidated mastery or create a watchpoint",
		);
		assert.equal(
			snap.watchpoints.filter((w) => w.status === "active" && w.competencyIds.includes(comp.id)).length,
			0,
		);

		// Now test a wrong `quiz` answer on a fresh topic → creates a deterministic watchpoint & surfaces in recommendations!
		const quizComp = ensureCompetency({
			subject: "Physics",
			topic: "Conservation of Momentum",
			title: "Conservation of Momentum",
		});
		const quizChat: ChatRecord = {
			id: "chat_quiz_p01",
			version: 1,
			title: "Conservation of Momentum",
			kind: "teach",
			createdAt: "2026-11-14T12:10:00Z",
			updatedAt: "2026-11-14T12:15:00Z",
			learningContext: { subject: "Physics", topic: "Conservation of Momentum", competencyIds: [quizComp.id] },
			messages: [
				{
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: "tc_quiz_wrong",
							name: "quiz",
							arguments: {
								question: "In an inelastic collision, what is conserved?",
								options: ["Kinetic energy only", "Total momentum"],
								correct: 1,
							},
						},
					],
					timestamp: Date.parse("2026-11-14T12:11:00Z"),
				} as any,
				{
					role: "toolResult",
					toolCallId: "tc_quiz_wrong",
					toolName: "quiz",
					content: [{ type: "text", text: "Selected option 0" }],
					details: {
						kind: "quiz",
						questionText: "In an inelastic collision, what is conserved?",
						answers: [{ label: "Kinetic energy only" }],
						correct: false,
						dontKnow: false,
					},
					timestamp: Date.parse("2026-11-14T12:12:00Z"),
				} as any,
			],
		};
		await recordTurnEvidence(quizChat);

		snap = getLearnerMemorySnapshot(new Date("2026-11-14T12:20:00Z"));
		assert.equal(snap.competencies.find((c) => c.id === quizComp.id)?.state.masteryStatus, "watchpoint");
		const recs = buildRecommendationsByBudget({
			competencies: snap.competencies,
			watchpoints: snap.watchpoints,
			goals: [],
			flashcards: { enabled: false, available: false, totalCards: 0, dueNow: 0, overdueCount: 0, decks: [] },
		});
		assert.ok(
			recs["10"].some((a) => a.title.includes("Conservation of Momentum")) ||
				recs["25"].some((a) => a.title.includes("Conservation of Momentum")),
			"Wrong quiz watchpoint should flow directly into Next Best Recommendations",
		);
	});

	it("2. Competency merge (including chained A -> B -> C) preserves ALL prior evidence in mastery & 6-dimension readiness", async t => {
		t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-06T10:00:00Z") });
		const { ensureCompetency, getLearnerMemorySnapshot, mergeCompetencies } = await import(
			"../src/server/learner-memory.ts"
		);
		const { createGoal, getGoalWithReadiness } = await import("../src/server/goals.ts");
		const { stores } = await import("../src/server/stores.ts");

		const compA = ensureCompetency({ subject: "Calculus", topic: "Chain Rule A", title: "Chain Rule A" });
		const compB = ensureCompetency({ subject: "Calculus", topic: "Chain Rule B", title: "Chain Rule B" });
		const compC = ensureCompetency({ subject: "Calculus", topic: "Chain Rule Canonical", title: "Chain Rule Canonical" });

		// Evidence #1 on compA (day 1), Evidence #2 on compB (day 4) — spaced > 24h apart!
		stores.learnerStore.appendEvidence({
			id: "ev_merge_a",
			dedupeKey: "merge:a:1",
			at: "2026-11-01T10:00:00Z",
			sourceKind: "practice",
			subject: "Calculus",
			topic: "Chain Rule A",
			competencyIds: [compA.id],
			promptSummary: "Differentiate sin(3x)",
			original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Solved", gradingMethod: "ai_assessment" },
			adjustments: [],
		});
		stores.learnerStore.appendEvidence({
			id: "ev_merge_b",
			dedupeKey: "merge:b:1",
			at: "2026-11-05T10:00:00Z",
			sourceKind: "practice",
			subject: "Calculus",
			topic: "Chain Rule B",
			competencyIds: [compB.id],
			promptSummary: "Differentiate e^(x^2)",
			original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Solved", gradingMethod: "ai_assessment" },
			adjustments: [],
		});

		// Create a goal whose roadmap node still points to compA (before merging)
		const goal = createGoal({
			kind: "exam",
			title: "Calculus Merge Test",
			subject: "Calculus",
			examDate: "2026-12-20",
			topics: ["Chain Rule A"],
		});
		goal.nodes[0]!.competencyIds = [compA.id];
		stores.goalsStore.saveGoal(goal);

		// Chained merge: A -> B, then B -> C
		await mergeCompetencies([compA.id], compB.id);
		await mergeCompetencies([compB.id], compC.id);

		// Raw evidence.jsonl MUST remain strictly immutable (still references compA.id & compB.id)
		const rawEvidence = stores.learnerStore.readEvidence();
		assert.deepEqual(rawEvidence.find((e) => e.id === "ev_merge_a")?.competencyIds, [compA.id]);
		assert.deepEqual(rawEvidence.find((e) => e.id === "ev_merge_b")?.competencyIds, [compB.id]);

		// Canonical state of compC MUST aggregate both spaced R0 proofs -> consolidated!
		const snap = getLearnerMemorySnapshot(new Date("2026-11-06T10:00:00Z"));
		const mergedState = snap.competencies.find((c) => c.id === compC.id)?.state;
		assert.ok(mergedState, "Canonical competency C should be active");
		assert.equal(mergedState!.independentProofCount, 2, "Chained merge A->B->C must preserve both R0 proofs");
		assert.equal(mergedState!.masteryStatus, "consolidated");

		// Goal 6-dimension readiness MUST also see the topic as Consolidated (resolving canonical map!)
		const withReadiness = getGoalWithReadiness(goal.id, new Date("2026-11-06T10:00:00Z"))!;
		assert.equal(withReadiness.readiness.dimensions.independentMastery.consolidated, 1);
		assert.equal(withReadiness.readiness.dimensions.scopeCoverage.tested, 1);

		// Pure canonical helper test
		const allComps = stores.learnerStore.listCompetencies();
		const cmap = buildCanonicalCompetencyMap(allComps);
		assert.equal(cmap.get(compA.id), compC.id);
		assert.equal(cmap.get(compB.id), compC.id);
		assert.equal(cmap.get(compC.id), compC.id);
	});

	it("3. Backup/Restore (Replace + Merge overlapping M1-M5 + activity-index invalidation) AND Profile Migration (with Goal & GoodNotes attachments)", async () => {
		const { createBackupSnapshotV2Async, restoreBackupSnapshotV2Async } = await import("../src/server/backups-v2.ts");
		const { createSqliteActivityIndexStore } = await import("../src/store/sqlite/activity-index.ts");
		const { createSqliteExamSimStore } = await import("../src/store/sqlite/exam-sim.ts");
		const { createSqliteGoalsStore } = await import("../src/store/sqlite/goals.ts");
		const { createSqliteLearnerStore } = await import("../src/store/sqlite/learner.ts");
		const { exportProfile, importProfile } = await import("../src/server/migration.ts");
		const { storeAttachment } = await import("../src/server/attachments.ts");

		// --- Part A: Backup Replace & Overlapping Merge (V2 SQLite engine) ---
		const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-p03-backup-"));
		const backupBoot = bootstrapProfileStorage(backupDir);
		try {
			assert.equal(backupBoot.ok, true, backupBoot.ok ? "" : `bootstrap failed (${backupBoot.code}): ${backupBoot.error}`);
			const learner = createSqliteLearnerStore(backupDir);
			const goals = createSqliteGoalsStore(backupDir);
			const examSims = createSqliteExamSimStore(backupDir);
			const activity = createSqliteActivityIndexStore(backupDir);

			const makeCompetency = (id: string, title: string, updatedAt: string): CompetencyRecord => ({
				id,
				subject: "Physics",
				topic: title,
				title,
				aliases: [],
				goalIds: [],
				roadmapNodeIds: [],
				createdAt: "2026-11-10T10:00:00Z",
				updatedAt,
			});
			const makeWatchpoint = (id: string, title: string, updatedAt: string): Watchpoint => ({
				id,
				subject: "Physics",
				topic: title,
				competencyIds: ["c1"],
				title,
				pattern: "Carry error",
				missClass: "execution",
				status: "active",
				evidenceIds: [],
				createdAt: "2026-11-10T10:00:00Z",
				updatedAt,
				source: "deterministic",
			});
			const makeGoal = (id: string, title: string, updatedAt: string): LearningGoal => ({
				id,
				kind: "learning_goal",
				title,
				subject: "Physics",
				status: "active",
				materials: [],
				scopeContract: { summary: "", includedTopics: [], excludedTopics: [], permittedAids: [], sourceAnchors: [] },
				modules: [],
				nodes: [],
				architectRounds: [],
				advisoryPivots: [],
				linkedSessionIds: [],
				linkedExamSimIds: [],
				createdAt: "2026-11-10T10:00:00Z",
				updatedAt,
			});
			const makeSimulation = (id: string, status: MockExamSimulation["status"], updatedAt: string): MockExamSimulation => ({
				id,
				title: `Sim ${id}`,
				subject: "Physics",
				sourceMode: "prompt",
				status,
				durationMinutes: 60,
				elapsedSeconds: 0,
				instructions: "Show the calculations.",
				permittedAids: [],
				tasks: [],
				answers: {},
				createdAt: "2026-11-10T10:00:00Z",
				updatedAt,
			});
			const staleActivity = {
				version: 1 as const,
				rebuiltAt: "2026-11-10T10:00:00Z",
				updatedAt: "2026-11-10T10:00:00Z",
				sessionWatermarks: {},
				examSimWatermarks: {},
				days: {},
				weekdayMinutes: [0, 0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number, number],
				hourMinutes: Array.from({ length: 24 }, () => 0),
			};

			// Snapshot state: c1/w1/o1, g1, s1 graded, stale activity index.
			learner.saveCompetencies([makeCompetency("c1", "Old Title", "2026-11-10T10:00:00Z")]);
			learner.saveWatchpoints([makeWatchpoint("w1", "From Backup", "2026-11-10T10:00:00Z")]);
			learner.saveObservations([
				{
					id: "o1",
					kind: "observed_pattern",
					scope: "general",
					competencyIds: ["c1"],
					statement: "Backup obs",
					falsificationCondition: "A clean independent solve contradicts this.",
					evidenceIds: [],
					status: "unconfirmed",
					createdAt: "2026-11-10T10:00:00Z",
					updatedAt: "2026-11-10T10:00:00Z",
				},
			]);
			goals.saveGoal(makeGoal("g1", "Goal From Backup", "2026-11-10T10:00:00Z"));
			examSims.saveSimulation(makeSimulation("s1", "graded", "2026-11-10T10:00:00Z"));
			activity.writeIndex(staleActivity);

			const snap = await createBackupSnapshotV2Async({ dataDir: backupDir, reason: "manual", label: "P0-3 overlap test" });

			// Now evolve local state with newer c1 + extra c2, extra w2, extra g2, lower-ranked s1 (in_progress) + stale index.
			learner.saveCompetencies([
				makeCompetency("c1", "Newer Local Title", "2026-11-20T10:00:00Z"),
				makeCompetency("c2", "Local Only", "2026-11-20T10:00:00Z"),
			]);
			learner.saveWatchpoints([makeWatchpoint("w2", "Local WP", "2026-11-20T10:00:00Z")]);
			goals.saveGoal(makeGoal("g2", "Local Goal 2", "2026-11-20T10:00:00Z"));
			examSims.saveSimulation(makeSimulation("s1", "in_progress", "2026-11-09T10:00:00Z"));
			activity.writeIndex(staleActivity);

			await restoreBackupSnapshotV2Async({ id: snap.id, mode: "merge", dryRun: false, dataDir: backupDir });

			const mergedComps = learner.listCompetencies();
			assert.equal(mergedComps.length, 2, "Merge restore must keep both local and backup competencies");
			assert.equal(mergedComps.find((c) => c.id === "c1")?.title, "Newer Local Title");

			const mergedWps = learner.listWatchpoints();
			assert.equal(mergedWps.length, 2, "Merge restore must union watchpoints (w1 + w2)");

			assert.notEqual(goals.getGoal("g1"), null);
			assert.notEqual(goals.getGoal("g2"), null);
			const mergedSim1 = examSims.getSimulation("s1");
			assert.equal(mergedSim1?.status, "graded", "Graded backup exam should win over older in_progress local exam");
			assert.equal(
				activity.readIndex(),
				null,
				"Merge restore must invalidate the stale activity index",
			);
		} finally {
			closeAppDb(backupDir);
			if (backupBoot.ok) backupBoot.lease.release();
			fs.rmSync(backupDir, { recursive: true, force: true });
		}

		// --- Part B: Profile Migration preserving learner/, goals/, exams-sim/, and Goal/GoodNotes PDFs ---
		const migRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-p04-mig-"));
		const srcDir = path.join(migRoot, "src");
		const bundleDir = path.join(migRoot, "bundle");
		const dstDir = path.join(migRoot, "dst");
		fs.mkdirSync(path.join(srcDir, "learner"), { recursive: true });
		fs.mkdirSync(path.join(srcDir, "goals"), { recursive: true });
		fs.mkdirSync(path.join(srcDir, "exams-sim"), { recursive: true });
		fs.mkdirSync(dstDir, { recursive: true });

		try {
			const goalPdf = storeAttachment({
				bytes: makeMinimalPdfBytes("Syllabus PDF"),
				filename: "syllabus.pdf",
				mimeType: "application/pdf",
				dataDir: srcDir,
			});
			const gnPdf = storeAttachment({
				bytes: makeMinimalPdfBytes("GoodNotes Solved"),
				filename: "goodnotes.pdf",
				mimeType: "application/pdf",
				dataDir: srcDir,
			});

			fs.writeFileSync(
				path.join(srcDir, "learner", "competencies.json"),
				JSON.stringify([{ id: "c_mig", title: "Matrices", updatedAt: "2026-11-20T10:00:00Z" }]),
			);
			fs.writeFileSync(
				path.join(srcDir, "learner", "evidence.jsonl"),
				`${JSON.stringify({ id: "e_mig", dedupeKey: "mig:1", at: "2026-11-20T10:00:00Z", competencyIds: ["c_mig"] })}\n`,
			);
			fs.writeFileSync(
				path.join(srcDir, "goals", "g_mig.json"),
				JSON.stringify({
					id: "g_mig",
					title: "Linear Algebra",
					updatedAt: "2026-11-20T10:00:00Z",
					materials: [{ attachmentId: goalPdf.ref.id, filename: "syllabus.pdf" }],
				}),
			);
			fs.writeFileSync(
				path.join(srcDir, "exams-sim", "s_mig.json"),
				JSON.stringify({
					id: "s_mig",
					title: "LA Mock",
					status: "graded",
					updatedAt: "2026-11-20T10:00:00Z",
					answers: {},
					goodNotesUpload: { attachmentId: gnPdf.ref.id, filename: "goodnotes.pdf", pages: [] },
				}),
			);
			fs.writeFileSync(path.join(dstDir, "activity-index.json"), JSON.stringify({ version: 1, stale: true }));

			const exp = exportProfile({ sourceDir: srcDir, bundleDir });
			assert.equal(exp.manifest.counts.competencies, 1);
			assert.equal(exp.manifest.counts.evidenceEntries, 1);
			assert.equal(exp.manifest.counts.goals, 1);
			assert.equal(exp.manifest.counts.examSims, 1);
			assert.equal(
				exp.manifest.counts.attachments,
				2,
				"Both Goal PDF and GoodNotes PDF must be exported, NOT dropped as orphans",
			);

			const imp = importProfile({ bundleDir, targetDir: dstDir, dryRun: false });
			assert.equal(imp.mode, "apply");
			assert.equal(imp.integrity.valid, true);
			assert.equal(fs.existsSync(path.join(dstDir, "learner", "competencies.json")), true);
			assert.equal(fs.existsSync(path.join(dstDir, "learner", "evidence.jsonl")), true);
			assert.equal(fs.existsSync(path.join(dstDir, "goals", "g_mig.json")), true);
			assert.equal(fs.existsSync(path.join(dstDir, "exams-sim", "s_mig.json")), true);
			assert.equal(fs.existsSync(path.join(dstDir, "attachments", goalPdf.ref.id)), true);
			assert.equal(fs.existsSync(path.join(dstDir, "attachments", gnPdf.ref.id)), true);
			assert.equal(
				fs.existsSync(path.join(dstDir, "activity-index.json")),
				false,
				"Profile import apply must invalidate stale activity-index.json",
			);
		} finally {
			fs.rmSync(migRoot, { recursive: true, force: true });
		}
	});

	it("4 & 5. Practice Exam lifecycle: KaTeX render, failed grading safe recovery (no lock/no rubric leak), criterion typo retry, watchpoint auto-resolution & post-commit sync", async () => {
		const {
			clarifyExamSimulationTask,
			commitExamSimulationToMemory,
			createMockExamSimulation,
			getExamSimulationForClient,
			getRawExamSimulation,
			overrideExamSimulationTaskScore,
			saveExamSimulationDraft,
			submitAndGradeExamSimulation,
		} = await import("../src/server/exam-sim.ts");
		const { ensureCompetency, getLearnerMemorySnapshot } = await import("../src/server/learner-memory.ts");
		const { stores } = await import("../src/server/stores.ts");

		// Seed an active watchpoint on a competency so we can prove exam R0 commit auto-resolves it!
		const comp = ensureCompetency({ subject: "Algebra", topic: "Quadratic Formula", title: "Quadratic Formula" });
		const wp: Watchpoint = {
			id: "wp_quad_1",
			subject: "Algebra",
			topic: "Quadratic Formula",
			title: "Quadratic Formula",
			pattern: "Sign slip under the discriminant sqrt(b^2 - 4ac)",
			missClass: "careless",
			competencyIds: [comp.id],
			evidenceIds: [],
			source: "curator",
			status: "active",
			createdAt: "2026-11-01T10:00:00Z",
			updatedAt: "2026-11-01T10:00:00Z",
		};
		stores.learnerStore.saveWatchpoints([...stores.learnerStore.listWatchpoints(), wp]);

		const sim = await createMockExamSimulation({
			title: "Quadratic Practice Exam",
			subject: "Algebra",
			durationMinutes: 30,
			templateOnly: true,
			topics: ["Solve $ax^2 + bx + c = 0$ via $$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$"],
		});

		// Link task 1 directly to comp.id
		const rawSim = getRawExamSimulation(sim.id)!;
		rawSim.tasks[0]!.competencyIds = [comp.id];
		stores.examSimStore.saveSimulation(rawSim);
		const t1 = rawSim.tasks[0]!;

		// Verify KaTeX renders cleanly in both MarkdownMath HTML and A4 Exam Paper HTML without leaking rubrics!
		const katexHtml = renderMarkdownMathHtml(t1.prompt);
		assert.ok(katexHtml.includes('class="katex"'), "LaTeX prompt must render through KaTeX");
		const paperHtml = renderExamPaperHtml(getExamSimulationForClient(sim.id)!, { gridStyle: "squared" });
		assert.ok(paperHtml.includes('class="katex"'), "A4 Exam Paper HTML must render KaTeX formulas");
		assert.ok(!paperHtml.includes(t1.modelSolution!), "A4 Exam Paper HTML must never leak modelSolution");

		// Verify sanitizeExamSimulationForClient strips hiddenRubric/modelSolution EVEN IF status is "submitted"
		const submittedView = sanitizeExamSimulationForClient({ ...rawSim, status: "submitted" });
		assert.equal(submittedView.tasks[0]!.hiddenRubric, undefined, "submitted status must NOT leak hiddenRubric");
		assert.equal(submittedView.tasks[0]!.modelSolution, undefined, "submitted status must NOT leak modelSolution");

		// Save draft answer
		saveExamSimulationDraft(sim.id, {
			elapsedSeconds: 300,
			answers: { [t1.id]: { text: "Discriminant is b^2 - 4ac, roots follow cleanly.", flagged: false } },
		});

		// Scenario 5: Simulate FAILED AI grading → exam MUST stay safely in `in_progress`, editable, with NO rubric leak!
		const failingEngine = scriptedToolEngine([{ throwError: "Simulated upstream 503 outage" }]);
		await assert.rejects(
			() => submitAndGradeExamSimulation(sim.id, { engine: failingEngine }),
			/Simulated upstream 503 outage/,
		);
		const afterFailClient = getExamSimulationForClient(sim.id)!;
		assert.equal(afterFailClient.status, "in_progress", "Failed grading must NOT lock exam in submitted state");
		assert.equal(afterFailClient.tasks[0]!.hiddenRubric, undefined, "Failed grading must NOT leak hiddenRubric");

		// Prove draft is still editable after failed grading
		const edited = saveExamSimulationDraft(sim.id, {
			elapsedSeconds: 360,
			answers: { [t1.id]: { text: "Updated answer after transient network failure.", flagged: false } },
		});
		assert.ok(edited?.answers[t1.id]?.text.includes("Updated answer"));

		// Scenario 4: Strict criterion validation! First grader call invents a bogus criterionId -> rejected & retried!
		let graderCalls = 0;
		const typoThenValidEngine = scriptedToolEngine(
			[
				{
					name: "submit_exam_grading",
					arguments: {
						overallFeedback: "Bad criterion id first attempt",
						taskResults: [
							{
								taskId: t1.id,
								awardedPoints: 6,
								errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 },
								recognizedWork: "Attempt 1",
								needsReview: false,
								missClass: null,
								criteria: [{ criterionId: "invented_typo_id", awardedPoints: 6, status: "full", feedback: "ok" }],
								summaryFeedback: "ok",
							},
						],
					},
				},
				{
					name: "submit_exam_grading",
					arguments: {
						overallFeedback: "Clean solution on retry!",
						taskResults: [
							{
								taskId: t1.id,
								awardedPoints: t1.maxPoints,
								errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 },
								recognizedWork: "Used quadratic formula with exact discriminant.",
								needsReview: false,
								missClass: null,
								criteria: (t1.hiddenRubric ?? []).map((c) => ({
									criterionId: c.id,
									awardedPoints: c.maxPoints,
									status: "full",
									feedback: "Full credit.",
								})),
								summaryFeedback: "Exact solution.",
							},
						],
					},
				},
			],
			() => {
				graderCalls++;
			},
		);

		const graded = await submitAndGradeExamSimulation(sim.id, { engine: typoThenValidEngine });
		assert.equal(graderCalls, 2, "Grader must reject unknown criterionId and retry cleanly instead of silently zeroing points");
		assert.equal(graded!.status, "graded");
		assert.equal(graded!.grading!.totalAwardedPoints, t1.maxPoints);

		// Commit to Memory → MUST auto-resolve active watchpoint wp_quad_1!
		await commitExamSimulationToMemory(sim.id);
		let snap = getLearnerMemorySnapshot();
		const wpAfterCommit = snap.watchpoints.find((w) => w.id === "wp_quad_1");
		assert.equal(wpAfterCommit?.status, "resolved", "R0 exam pass commit must auto-resolve active watchpoint");

		// Post-commit learner override down to 1 pt → MUST append immutable adjustment to evidence.jsonl & sync watchpoints!
		await overrideExamSimulationTaskScore(sim.id, t1.id, 1, "Actually missed the minus sign on review.");
		snap = getLearnerMemorySnapshot();
		const committedEv = snap.evidence.find((e) => e.examSimId === sim.id && e.examTaskId === t1.id)!;
		assert.equal(committedEv.adjustments.length, 1, "Post-commit override must sync adjustment to evidence.jsonl");
		assert.equal(committedEv.adjustments[0]!.isManualOverride, true);
		assert.equal(committedEv.adjustments[0]!.newAssessment?.outcome, "incorrect");

		// Post-commit AI clarify back up to full points → appends 2nd immutable adjustment!
		const clarifyEngine = scriptedToolEngine([
			{
				name: "submit_task_regrade",
				arguments: {
					taskResult: {
						taskId: t1.id,
						awardedPoints: t1.maxPoints,
						errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 },
						recognizedWork: "Re-checked margin sign: correct.",
						needsReview: false,
						missClass: null,
						criteria: (t1.hiddenRubric ?? []).map((c) => ({
							criterionId: c.id,
							awardedPoints: c.maxPoints,
							status: "full",
							feedback: "Confirmed.",
						})),
						summaryFeedback: "Confirmed full credit after clarification.",
					},
				},
			},
		]);
		await clarifyExamSimulationTask(sim.id, t1.id, "The minus sign is visible on the left margin.", {
			engine: clarifyEngine,
		});
		snap = getLearnerMemorySnapshot();
		const evAfterClarify = snap.evidence.find((e) => e.id === committedEv.id)!;
		assert.equal(evAfterClarify.adjustments.length, 2, "Post-commit clarify must append adjustment to evidence.jsonl");
		assert.equal(evAfterClarify.adjustments[1]!.actor, "ai_reevaluator");
		assert.equal(evAfterClarify.adjustments[1]!.newAssessment?.outcome, "solved");
	});

	it("6. Post-hoc evidence adjustments (exclude / override) reconcile both competency status AND watchpoints cleanly", async () => {
		const { adjustEvidenceEntry, ensureCompetency, getLearnerMemorySnapshot, recordTurnEvidence } = await import(
			"../src/server/learner-memory.ts"
		);
		const { stores } = await import("../src/server/stores.ts");

		const comp = ensureCompetency({ subject: "Chemistry", topic: "Stoichiometry", title: "Stoichiometry" });
		const struggleChat: ChatRecord = {
			id: "chat_adj_wp",
			version: 1,
			title: "Stoichiometry",
			kind: "practice",
			createdAt: "2026-11-15T10:00:00Z",
			updatedAt: "2026-11-15T10:05:00Z",
			learningContext: { subject: "Chemistry", topic: "Stoichiometry", competencyIds: [comp.id] },
			messages: [
				{
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: "tc_chem_prob1",
							name: "problem",
							arguments: { statement: "Find the limiting reagent in 2H2 + O2 -> 2H2O.", mode: "recall" },
						},
						{
							type: "toolCall",
							id: "tc_chem_conclude1",
							name: "conclude",
							arguments: {
								outcome: "surrendered",
								rung: "R3",
								missClass: "execution",
								verdict: "Could not convert grams to moles independently.",
							},
						},
					],
					timestamp: Date.parse("2026-11-15T10:02:00Z"),
				} as any,
				{ id: "tc_chem_prob1-ack", role: "toolResult", toolCallId: "tc_chem_prob1", toolName: "problem", isError: false, content: [], timestamp: Date.now() },
				{ id: "tc_chem_conclude1-ack", role: "toolResult", toolCallId: "tc_chem_conclude1", toolName: "conclude", isError: false, content: [], timestamp: Date.now() },
			],
		};
		await recordTurnEvidence(struggleChat);

		let snap = getLearnerMemorySnapshot();
		const struggleEv = snap.evidence.find((e) => e.toolCallId === "tc_chem_conclude1")!;
		assert.equal(snap.competencies.find((c) => c.id === comp.id)?.state.masteryStatus, "watchpoint");
		const createdWp = snap.watchpoints.find((w) => w.competencyIds.includes(comp.id) && w.status === "active");
		assert.ok(createdWp, "Practice surrender creates deterministic watchpoint");

		// Case A: Exclude the sole struggle entry -> deterministic watchpoint MUST auto-resolve and competency returns to untested!
		await adjustEvidenceEntry(struggleEv.id, { action: "exclude", reasonCategory: "typo" });
		snap = getLearnerMemorySnapshot();
		assert.equal(snap.watchpoints.find((w) => w.id === createdWp!.id)?.status, "resolved");
		assert.equal(snap.competencies.find((c) => c.id === comp.id)?.state.masteryStatus, "untested");

		// Case B: Watchpoint resolved by an R0 proof -> then learner excludes that R0 proof -> watchpoint MUST reopen!
		const comp2 = ensureCompetency({ subject: "Chemistry", topic: "Redox", title: "Redox" });
		const struggleEv2: EvidenceEntry = {
			id: "ev_redox_fail",
			dedupeKey: "redox:fail:1",
			at: "2026-11-15T09:00:00Z",
			sourceKind: "practice",
			subject: "Chemistry",
			topic: "Redox",
			competencyIds: [comp2.id],
			promptSummary: "Balance redox",
			original: { outcome: "incorrect", rung: "R1", missClass: "execution", verdict: "Missed electrons", gradingMethod: "ai_assessment" },
			adjustments: [],
		};
		const r0Proof: EvidenceEntry = {
			id: "ev_redox_r0",
			dedupeKey: "redox:r0:1",
			at: "2026-11-16T09:00:00Z",
			sourceKind: "practice",
			subject: "Chemistry",
			topic: "Redox",
			competencyIds: [comp2.id],
			promptSummary: "Balance redox independently",
			original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Clean R0", gradingMethod: "ai_assessment" },
			adjustments: [],
		};
		stores.learnerStore.appendEvidence(struggleEv2);
		stores.learnerStore.appendEvidence(r0Proof);
		stores.learnerStore.saveWatchpoints([
			...stores.learnerStore.listWatchpoints(),
			{
				id: "wp_redox_1",
				subject: "Chemistry",
				topic: "Redox",
				title: "Redox",
				pattern: "Half-reaction electron balance",
				missClass: "execution",
				competencyIds: [comp2.id],
				evidenceIds: [struggleEv2.id],
				source: "deterministic",
				status: "resolved",
				resolvedAt: r0Proof.at,
				resolvedByEvidenceId: r0Proof.id,
				createdAt: struggleEv2.at,
				updatedAt: r0Proof.at,
			},
		]);

		// Exclude the resolving R0 proof -> watchpoint MUST reopen!
		await adjustEvidenceEntry(r0Proof.id, { action: "exclude", reasonCategory: "unfair_grading" });
		snap = getLearnerMemorySnapshot();
		assert.equal(
			snap.watchpoints.find((w) => w.id === "wp_redox_1")?.status,
			"active",
			"Excluding the sole resolving R0 proof must reopen the watchpoint",
		);
		assert.equal(snap.competencies.find((c) => c.id === comp2.id)?.state.masteryStatus, "watchpoint");
	});

	it("7. Covers proxy matcher routes, Flashcards FSRS-6 new/archived filtering, Activity double-count fix & pre-problem blind_retest spoiler guard", async () => {
		const { config: proxyConfig } = await import("../proxy.ts");
		const { readFlashcardsDueSummary } = await import("../src/server/flashcards-summary.ts");

		// 7a. Proxy matcher covers every M1-M5 page route (via negative catch-all matcher)
		const { unstable_doesMiddlewareMatch: doesProxyMatch } = await import("next/experimental/testing/server");
		for (const required of ["/dashboard", "/graph", "/memory", "/activity", "/exams", "/exams/abc", "/future-route"]) {
			assert.equal(
				doesProxyMatch({ config: proxyConfig, nextConfig: {}, url: `http://localhost${required}` }),
				true,
				`proxy.ts matcher must cover ${required}`,
			);
		}

		// 7b. Flashcards FSRS-6 excludes archived cards and state === 0 (new) cards from dueNow/overdueCount
		const fcTmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-p22-fc-"));
		try {
			const fcDir = path.join(fcTmp, "core-plugin-data", "flashcards");
			fs.mkdirSync(fcDir, { recursive: true });
			const now = Date.parse("2026-11-24T12:00:00Z");
			fs.writeFileSync(
				path.join(fcTmp, "plugins-state.json"),
				JSON.stringify({ version: 1, enabled: { flashcards: true } }),
			);
			fs.writeFileSync(
				path.join(fcDir, "flashcards.json"),
				JSON.stringify({
					version: 1,
					decks: [{ id: "d1", name: "Math", propositionIds: ["p_new", "p_arch", "p_due", "p_future"] }],
					propositions: {
						p_new: { id: "p_new", origin: "manual", cues: [{ id: "c1" }], schedule: { due: now - 100_000, state: 0 } },
						p_arch: { id: "p_arch", origin: "manual", archived: true, cues: [{ id: "c2" }], schedule: { due: now - 100_000, state: 2 } },
						p_due: { id: "p_due", origin: "manual", cues: [{ id: "c3" }], schedule: { due: now - 100_000, state: 2 } },
						p_future: { id: "p_future", origin: "manual", cues: [{ id: "c4" }], schedule: { due: now + 86_400_000, state: 2 } },
					},
				}),
			);
			const summary = readFlashcardsDueSummary(fcTmp, now);
			assert.equal(summary.totalCards, 3, "Archived card excluded from totalCards");
			assert.equal(summary.dueNow, 1, "New (state===0) and archived cards must NOT inflate dueNow");
		} finally {
			fs.rmSync(fcTmp, { recursive: true, force: true });
		}

		// 7c. Activity Index avoids turn double-counting on incremental updates & filters weekday/hour by subject
		const chatA: ChatRecord = {
			id: "chat_act_1",
			version: 1,
			title: "Math Session",
			kind: "practice",
			createdAt: "2026-11-23T14:00:00Z",
			updatedAt: "2026-11-23T14:05:00Z",
			learningContext: { subject: "Math", topic: "Integrals" },
			messages: [
				{ role: "user", content: "hi", timestamp: Date.parse("2026-11-23T14:00:00Z") } as any,
				{ role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: Date.parse("2026-11-23T14:02:00Z") } as any,
			],
		};
		let idx = rebuildActivityIndex({ chats: [chatA] });
		const firstMinutes = Object.values(idx.days).reduce((s, d) => s + d.focusedMinutes, 0);
		// Calling applyChatToActivityIndex repeatedly with the same chat MUST NOT double-count!
		idx = applyChatToActivityIndex(idx, chatA);
		idx = applyChatToActivityIndex(idx, chatA);
		const afterRepeatMinutes = Object.values(idx.days).reduce((s, d) => s + d.focusedMinutes, 0);
		assert.equal(afterRepeatMinutes, firstMinutes, "Repeated incremental chat updates must NEVER double-count minutes");

		// 7d. Pre-problem blind_retest spoiler protection: active even BEFORE first problem tool call!
		const compDemo: CompetencyRecord = {
			id: "c_spoiler",
			subject: "Math",
			topic: "Taylor Series",
			title: "Taylor Series",
			aliases: [],
			goalIds: [],
			roadmapNodeIds: [],
			createdAt: "2026-11-01T00:00:00Z",
			updatedAt: "2026-11-01T00:00:00Z",
		};
		const stateMap = deriveAllCompetencyStates([compDemo], [], []);
		const panelBeforeProblem = buildSessionPanelView({
			chatId: "chat_spoiler_test",
			learningContext: { subject: "Math", topic: "Taylor Series", sessionIntent: "blind_retest", competencyIds: [compDemo.id] },
			activeProblem: false,
			hasConcludedProblem: false,
			competencies: [{ ...compDemo, state: stateMap.get(compDemo.id)! }],
			watchpoints: [
				{
					id: "wp_spoiler",
					subject: "Math",
					topic: "Taylor Series",
					title: "Factorial denominator",
					pattern: "Forgets 1/n! term in Taylor expansion",
					missClass: "execution",
					competencyIds: [compDemo.id],
					evidenceIds: [],
					source: "curator",
					status: "active",
					createdAt: "2026-11-01T00:00:00Z",
					updatedAt: "2026-11-01T00:00:00Z",
				},
			],
			evidence: [],
		});
		assert.equal(panelBeforeProblem.spoilerProtected, true, "blind_retest must hide watchpoint spoilers BEFORE first problem call");
		assert.equal(panelBeforeProblem.topicsToImprove.length, 0);
		assert.equal(panelBeforeProblem.hiddenImproveCount, 1);
	});

	it("8. Batches multi-page (>8) GoodNotes Vision pages cleanly without dropping later pages", async () => {
		const { gradeMockExamSubmission } = await import("../src/agent/subagents/exam-grader.ts");
		const { createMockExamSimulation, getRawExamSimulation } = await import("../src/server/exam-sim.ts");

		const sim = await createMockExamSimulation({
			title: "10-Page GoodNotes Batch Test",
			subject: "Physics",
			durationMinutes: 60,
			templateOnly: true,
			topics: ["Kinematics", "Thermodynamics"],
		});
		const raw = getRawExamSimulation(sim.id)!;
		const [t1, t2] = raw.tasks;
		assert.ok(t1 && t2);

		// 10 handwritten pages: pages 1..5 mapped to t1, pages 6..10 mapped to t2 (> MAX_VISION_PAGES_PER_BATCH=8)
		const fakePng = Buffer.from([137, 80, 78, 71]).toString("base64");
		const pages = Array.from({ length: 10 }, (_, idx) => ({
			page: idx + 1,
			taskIds: [idx < 5 ? t1.id : t2.id],
			pngBase64: fakePng,
			mimeType: "image/png",
		}));

		const batchImageCounts: number[] = [];
		const batchedEngine = scriptedToolEngine(
			[
				{
					name: "submit_exam_grading",
					arguments: {
						overallFeedback: "Batch 1 graded.",
						taskResults: [
							{
								taskId: t1.id,
								awardedPoints: t1.maxPoints,
								errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 },
								recognizedWork: "Pages 1-5 handwritten kinematics",
								needsReview: false,
								missClass: null,
								criteria: (t1.hiddenRubric ?? []).map((c) => ({
									criterionId: c.id,
									awardedPoints: c.maxPoints,
									status: "full",
									feedback: "Good",
								})),
								summaryFeedback: "Task 1 complete.",
							},
						],
					},
				},
				{
					name: "submit_exam_grading",
					arguments: {
						overallFeedback: "Batch 2 graded.",
						taskResults: [
							{
								taskId: t2.id,
								awardedPoints: t2.maxPoints,
								errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 },
								recognizedWork: "Pages 6-10 handwritten thermodynamics",
								needsReview: false,
								missClass: null,
								criteria: (t2.hiddenRubric ?? []).map((c) => ({
									criterionId: c.id,
									awardedPoints: c.maxPoints,
									status: "full",
									feedback: "Good",
								})),
								summaryFeedback: "Task 2 complete.",
							},
						],
					},
				},
			],
			(_idx, ctx) => {
				const messages = (ctx as { messages?: Array<{ content?: unknown }> })?.messages ?? [];
				let imgCount = 0;
				for (const m of messages) {
					if (Array.isArray(m.content)) {
						for (const part of m.content) {
							if (part && typeof part === "object" && (part as { type?: string }).type === "image") {
								imgCount++;
							}
						}
					}
				}
				batchImageCounts.push(imgCount);
			},
		);

		const result = await gradeMockExamSubmission({ sim: raw, pages, engine: batchedEngine });
		assert.equal(batchImageCounts.length, 2, "10 Vision pages across 2 tasks must split into 2 bounded Vision calls");
		assert.ok(batchImageCounts.every((n) => n <= 8 && n > 0), `Each Vision batch must stay <= 8 images, got ${batchImageCounts}`);
		assert.equal(batchImageCounts[0]! + batchImageCounts[1]!, 10, "All 10 GoodNotes pages must reach the grader");
		assert.equal(result.taskResults.length, 2);
		assert.equal(result.totalAwardedPoints, t1.maxPoints + t2.maxPoints);
	});

	it("9. Lazy Memory Curator uses idle debounce + min-evidence threshold, cancels on active turn, and never fires mid-session", async () => {
		const {
			cancelPendingLazyMemoryCurator,
			getLearnerMemorySnapshot,
			scheduleLazyMemoryCurator,
		} = await import("../src/server/learner-memory.ts");

		// Reset curator state so cooldown doesn't block this test
		const { stores } = await import("../src/server/stores.ts");
		stores.learnerStore.writeCuratorState({});

		let curatorCalls = 0;
		const curatorEngine = scriptedToolEngine(
			[
				{
					name: "submit_memory_diff",
					arguments: {
						summary: "Idle curation completed.",
						watchpointUpserts: [],
						watchpointResolutions: [],
						observationUpserts: [],
					},
				},
			],
			() => {
				curatorCalls++;
			},
		);

		// 1. High minEvidenceCount refuses to schedule when below threshold (simulating 1st quiz answer in fresh session)
		const activeCount = getLearnerMemorySnapshot().evidence.filter((e) => e.adjustments.at(-1)?.action !== "exclude").length;
		assert.equal(
			scheduleLazyMemoryCurator({ idleMs: 25, minEvidenceCount: activeCount + 1, engine: curatorEngine }),
			false,
			"Lazy curator must NOT schedule below minimum evidence threshold",
		);
		assert.equal(curatorCalls, 0);

		// 2. Above threshold: schedules asynchronously (does NOT run synchronously mid-turn), and cancels cleanly on new turn!
		assert.equal(
			scheduleLazyMemoryCurator({ idleMs: 40, minEvidenceCount: 1, engine: curatorEngine }),
			true,
		);
		assert.equal(curatorCalls, 0, "Lazy curator must NOT invoke the model synchronously during turn settlement");
		cancelPendingLazyMemoryCurator();
		await new Promise((r) => setTimeout(r, 70));
		assert.equal(curatorCalls, 0, "Cancelling pending lazy curator on an active turn must prevent mid-session run");

		// 3. When session actually stays idle past idleMs, curator executes once and persists state
		assert.equal(
			scheduleLazyMemoryCurator({ idleMs: 25, minEvidenceCount: 1, engine: curatorEngine }),
			true,
		);
		await new Promise((r) => setTimeout(r, 120));
		assert.equal(curatorCalls, 1, "Lazy curator should run once after idle quiet window elapses");
		assert.equal(stores.learnerStore.readCuratorState().lastStatus, "ok");

		// 4. Subsequent schedule within cooldown is skipped cleanly
		assert.equal(
			scheduleLazyMemoryCurator({ idleMs: 10, minEvidenceCount: 1, engine: curatorEngine }),
			false,
			"Lazy curator must respect cooldown after a completed run",
		);
	});

	it("10. Snapshot exposes canonicalCompetencyIds for NodeInspector merged evidence & overrideExamSimulationTaskScore awaits memory sync", async () => {
		const { ensureCompetency, getLearnerMemorySnapshot, mergeCompetencies } = await import(
			"../src/server/learner-memory.ts"
		);
		const {
			commitExamSimulationToMemory,
			createMockExamSimulation,
			getRawExamSimulation,
			overrideExamSimulationTaskScore,
			submitAndGradeExamSimulation,
		} = await import("../src/server/exam-sim.ts");
		const { resolveCanonicalCompetencyId } = await import("../src/core/index.ts");
		const { stores } = await import("../src/server/stores.ts");

		// Part A: NodeInspector canonical merged evidence resolution from LearnerMemorySnapshot
		const srcComp = ensureCompetency({ subject: "Geometry", topic: "Triangles Old", title: "Triangles Old" });
		const dstComp = ensureCompetency({ subject: "Geometry", topic: "Triangles Canonical", title: "Triangles Canonical" });
		stores.learnerStore.appendEvidence({
			id: "ev_node_insp_old",
			dedupeKey: "node_insp:old:1",
			at: "2026-11-18T10:00:00Z",
			sourceKind: "practice",
			subject: "Geometry",
			topic: "Triangles Old",
			competencyIds: [srcComp.id],
			promptSummary: "Pythagorean proof",
			original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Solved", gradingMethod: "ai_assessment" },
			adjustments: [],
		});
		await mergeCompetencies([srcComp.id], dstComp.id);

		const snap = getLearnerMemorySnapshot();
		assert.equal(snap.canonicalCompetencyIds?.[srcComp.id], dstComp.id, "Snapshot must expose merged->canonical map");
		const cmap = new Map(Object.entries(snap.canonicalCompetencyIds ?? {}));
		const nodeCanonSet = new Set([dstComp.id]);
		const matched = snap.evidence.filter((e) =>
			e.competencyIds.some((cid) => nodeCanonSet.has(resolveCanonicalCompetencyId(cid, cmap))),
		);
		assert.ok(
			matched.some((e) => e.id === "ev_node_insp_old"),
			"NodeInspector canonical filter must include historical evidence from merged source competencies",
		);

		// Part B: overrideExamSimulationTaskScore awaits syncCommittedExamTaskToMemory & propagates sync errors
		const sim = await createMockExamSimulation({
			title: "Sync Await Check",
			subject: "Geometry",
			durationMinutes: 20,
			templateOnly: true,
			topics: ["Triangles Canonical"],
		});
		const raw = getRawExamSimulation(sim.id)!;
		const t1 = raw.tasks[0]!;
		t1.competencyIds = [dstComp.id];
		stores.examSimStore.saveSimulation(raw);

		const gradeEngine = scriptedToolEngine([
			{
				name: "submit_exam_grading",
				arguments: {
					overallFeedback: "Good work.",
					taskResults: [
						{
							taskId: t1.id,
							awardedPoints: 3,
							errorSplit: { conceptual: 0, execution: 3, careless: 0, omitted: 0 },
							recognizedWork: "Partial proof",
							needsReview: false,
							missClass: "execution",
							criteria: (t1.hiddenRubric ?? []).map((c, idx) => ({
								criterionId: c.id,
								awardedPoints: idx === 0 ? c.maxPoints : 0,
								status: idx === 0 ? "full" : "missing",
								feedback: "Partial",
							})),
							summaryFeedback: "Partial.",
						},
					],
				},
			},
		]);
		await submitAndGradeExamSimulation(sim.id, { engine: gradeEngine });
		await commitExamSimulationToMemory(sim.id);

		// Immediately after `await overrideExamSimulationTaskScore(...)`, the adjustment MUST already be persisted!
		await overrideExamSimulationTaskScore(sim.id, t1.id, t1.maxPoints, "Full proof verified on review.");
		const evAfterAwait = stores.learnerStore
			.readEvidence()
			.find((e) => e.examSimId === sim.id && e.examTaskId === t1.id);
		assert.equal(evAfterAwait?.adjustments.length, 1, "Awaited override must finish persisting memory adjustment before resolving");

		// The score and retry snapshot are durable before the independent ledger write.
		const origAppendAdj = stores.learnerStore.appendEvidenceAdjustment;
		stores.learnerStore.appendEvidenceAdjustment = () => {
			throw new Error("Simulated ledger write failure");
		};
		try {
			const updated = await overrideExamSimulationTaskScore(sim.id, t1.id, 1, "Reviewed score");
			assert.ok(updated);
			assert.equal(updated.grading?.memorySyncPending, true);
			const persisted = getRawExamSimulation(sim.id)?.grading;
			assert.equal(persisted?.taskResults.find((task) => task.taskId === t1.id)?.overridePoints, 1);
			assert.equal(persisted?.pendingMemorySyncs?.length, 1);
			assert.equal(persisted?.pendingMemorySyncs?.[0]?.awardedPoints, 1);
			assert.equal(stores.learnerStore.readEvidence().find((e) => e.id === evAfterAwait?.id)?.adjustments.length, 1);
		} finally {
			stores.learnerStore.appendEvidenceAdjustment = origAppendAdj;
		}
		const retried = await commitExamSimulationToMemory(sim.id);
		assert.equal(Boolean(retried?.sim.grading?.memorySyncPending), false);
		assert.equal(retried?.sim.grading?.pendingMemorySyncs, undefined);
		await commitExamSimulationToMemory(sim.id);
		assert.equal(stores.learnerStore.readEvidence().find((e) => e.id === evAfterAwait?.id)?.adjustments.length, 2);
	});
});
