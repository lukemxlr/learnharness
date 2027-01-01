import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
	buildRecommendationsByBudget,
	projectActivityInsights,
	rebuildActivityIndex,
	type CompetencyDerivedState,
	type CompetencyRecord,
	type GoalWithReadiness,
	type LearningGoal,
	type MockExamSimulation,
} from "../src/core/index.ts";

const isolatedDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ws4-"));
process.env.LH_DATA_DIR = isolatedDataDir;
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(isolatedDataDir);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed (${boot.code}): ${boot.error}`);
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(isolatedDataDir, { recursive: true, force: true });
});

describe("WS-4 Cross-Feature Coherence & Referential Cascades", () => {
	it("cascades deleteGoal to competencies and mock exams, archiveCompetency to watchpoints and goal nodes, and chat deletion to goal.linkedSessionIds", async () => {
		const { stores } = await import("../src/server/stores.ts");
		const { createGoal, deleteGoal, launchGoalSession, updateGoal } = await import("../src/server/goals.ts");
		const { archiveCompetency, ensureCompetency } = await import("../src/server/learner-memory.ts");
		const { deleteChatSession } = await import("../src/server/chats.ts");

		// Create goal with a roadmap node and uploaded material
		const goal = createGoal({
			kind: "exam",
			title: "Chemistry Midterm",
			subject: "Chemistry",
			examDate: "2027-05-15",
		});
		updateGoal(goal.id, {
			nodes: [
				{
					id: "node_redox",
					moduleId: "mod_1",
					title: "Redox Balancing",
					description: "Half-reactions",
					estimatedMinutes: 25,
					operators: ["balance"],
					prerequisites: [],
					competencyIds: [],
				},
			],
		});
		const savedGoal = stores.goalsStore.getGoal(goal.id)!;
		assert.ok(savedGoal.nodes[0]!.competencyIds.length >= 1);
		const compId = savedGoal.nodes[0]!.competencyIds[0]!;

		// Attach a material & test launchGoalSession with refresh_check
		stores.goalsStore.saveGoal({
			...savedGoal,
			materials: [
				{
					attachmentId: "att_1",
					filename: "redox-syllabus.pdf",
					addedAt: new Date().toISOString(),
					pageCount: 2,
					textPages: 2,
					scannedPages: 0,
					annotatedPages: 0,
					emptyPages: 0,
					unreadablePages: 0,
					warnings: [],
				},
			],
		});

		const launched = launchGoalSession(goal.id, { nodeId: "node_redox", mode: "refresh_check" });
		assert.ok(launched.chatId);
		assert.ok(stores.goalsStore.getGoal(goal.id)!.linkedSessionIds.includes(launched.chatId));

		const teachLaunched = launchGoalSession(goal.id, { nodeId: "node_redox", mode: "teach" });
		assert.ok(teachLaunched.openingPrompt.includes("redox-syllabus.pdf"), "goal.materials should be surfaced when libraryRefs is empty");

		// Delete chat -> must prune from goal.linkedSessionIds
		const delChat = await deleteChatSession(launched.chatId, "preserve-graph");
		assert.equal(delChat.ok, true);
		assert.equal(stores.goalsStore.getGoal(goal.id)!.linkedSessionIds.includes(launched.chatId), false);

		// Create active watchpoint on compId -> archiveCompetency must dismiss watchpoint and scrub goal node
		const compExtra = ensureCompetency({ subject: "Chemistry", topic: "Titration", title: "Titration" });
		const gBeforeArchive = stores.goalsStore.getGoal(goal.id)!;
		stores.goalsStore.saveGoal({
			...gBeforeArchive,
			nodes: gBeforeArchive.nodes.map((n) => ({ ...n, competencyIds: [...n.competencyIds, compExtra.id] })),
		});
		stores.learnerStore.saveWatchpoints([
			...stores.learnerStore.listWatchpoints(),
			{
				id: "wp_titration",
				subject: "Chemistry",
				topic: "Titration",
				competencyIds: [compExtra.id],
				title: "Titration endpoint",
				pattern: "Wrong indicator",
				missClass: "cue",
				status: "active",
				evidenceIds: [],
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
				source: "deterministic",
			},
		]);
		await archiveCompetency(compExtra.id);
		assert.equal(stores.learnerStore.listWatchpoints().find((w) => w.id === "wp_titration")?.status, "dismissed");
		assert.equal(stores.goalsStore.getGoal(goal.id)!.nodes[0]!.competencyIds.includes(compExtra.id), false);

		// Link a MockExamSimulation -> deleteGoal must detach sim.goalId and scrub comp.goalIds/roadmapNodeIds
		const sim: MockExamSimulation = {
			id: "sim_cascade_1",
			goalId: goal.id,
			title: "Chem Mock 1",
			subject: "Chemistry",
			sourceMode: "goal_scope",
			status: "draft",
			durationMinutes: 60,
			elapsedSeconds: 0,
			instructions: "Show the calculations.",
			permittedAids: [],
			tasks: [],
			answers: {},
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		};
		stores.examSimStore.saveSimulation(sim);

		assert.equal(deleteGoal(goal.id), true);
		const compAfterDelete = stores.learnerStore.getCompetency(compId)!;
		assert.equal(compAfterDelete.goalIds.includes(goal.id), false, "deleteGoal must scrub goalId from competencies");
		assert.equal(compAfterDelete.roadmapNodeIds.includes("node_redox"), false, "deleteGoal must scrub roadmapNodeId from competencies");
		const simAfterDelete = stores.examSimStore.getSimulation("sim_cascade_1")!;
		assert.equal(simAfterDelete.goalId, undefined, "deleteGoal must detach goalId from linked simulations");
		assert.equal(simAfterDelete.instructions, sim.instructions);
		assert.deepEqual(simAfterDelete.answers, sim.answers);
		assert.deepEqual(simAfterDelete.tasks, sim.tasks);
		assert.equal(simAfterDelete.sourceMode, sim.sourceMode);
	});

	it("honors nextRecommendedMode, deduplicates overlapping roadmap/competency recommendations, and ignores deleted goalIds", () => {
		const compUntested: CompetencyRecord & { state: CompetencyDerivedState } = {
			id: "comp_rec_1",
			subject: "Math",
			topic: "Integrals",
			title: "Integrals",
			aliases: [],
			goalIds: ["goal_deleted_999"],
			roadmapNodeIds: ["n1"],
			createdAt: "2026-11-01T10:00:00Z",
			updatedAt: "2026-11-01T10:00:00Z",
			state: {
				competencyId: "comp_rec_1",
				masteryStatus: "with_hints",
				dueState: "blind_retest_due",
				independentProofCount: 0,
				totalEvidenceCount: 1,
				excludedEvidenceCount: 0,
				activeWatchpointCount: 0,
				explanation: "Solved with hints",
			},
		};
		const compPractice: CompetencyRecord & { state: CompetencyDerivedState } = {
			id: "comp_rec_2",
			subject: "Math",
			topic: "Limits",
			title: "Limits",
			aliases: [],
			goalIds: ["goal_active_1"],
			roadmapNodeIds: ["n2"],
			createdAt: "2026-11-01T10:00:00Z",
			updatedAt: "2026-11-01T10:00:00Z",
			state: {
				competencyId: "comp_rec_2",
				masteryStatus: "provisional_independent",
				dueState: "none",
				independentProofCount: 1,
				totalEvidenceCount: 1,
				excludedEvidenceCount: 0,
				activeWatchpointCount: 0,
				explanation: "1/2",
			},
		};
		const goal: LearningGoal = {
			id: "goal_active_1",
			kind: "exam",
			title: "Calc Exam",
			subject: "Math",
			status: "active",
			modules: [],
			nodes: [
				{ id: "n2", moduleId: "m1", title: "Limits", description: "", estimatedMinutes: 20, operators: [], prerequisites: [], competencyIds: ["comp_rec_2"] },
			],
			materials: [],
			scopeContract: { summary: "", includedTopics: [], excludedTopics: [], permittedAids: [], sourceAnchors: [] },
			architectRounds: [],
			advisoryPivots: [],
			linkedSessionIds: [],
			linkedExamSimIds: [],
			createdAt: "2026-11-01T10:00:00Z",
			updatedAt: "2026-11-01T10:00:00Z",
		};
		const gwr: GoalWithReadiness = {
			goal,
			readiness: {
				goalId: goal.id,
				daysRemaining: 5,
				nextRecommendedNodeId: "n2",
				nextRecommendedMode: "practice",
				nextRecommendedReason: "Build unassisted fluency on Limits",
				dimensions: {
					scopeCoverage: { tested: 1, total: 1, untestedTitles: [] },
					independentMastery: { consolidated: 0, provisional: 1, total: 1, withHints: 0, watchpoint: 0, untested: 0 },
					activeWatchpoints: { count: 0, criticalTitles: [] },
					retentionHealth: { dueBlindRetests: 0, dueRefreshChecks: 0, upToDate: 1 },
					examSimulationProof: { completedCount: 0, latestScoreRatio: null, lastSimAt: null },
					evidenceConfidence: { level: "low", totalEvidenceCount: 1, independentProofs: 1, reason: "One proof" },
				},
				statusCounts: { recall_only: 0, untested: 0, with_hints: 0, provisional_independent: 1, consolidated: 0, watchpoint: 0 },
				dueCounts: { blindRetest: 0, refresh: 0 },
			},
		};

		const recs = buildRecommendationsByBudget({
			competencies: [compUntested, compPractice],
			watchpoints: [],
			goals: [gwr],
			flashcards: { enabled: false, available: false, totalCards: 0, dueNow: 0, overdueCount: 0, decks: [] },
		});

		const all = [...recs["10"], ...recs["25"], ...recs["45"]];
		const blindRec = all.find((r) => r.id === "blind_retest:comp_rec_1");
		assert.ok(blindRec);
		assert.equal(blindRec!.goalId, undefined, "Must never fall back to deleted/inactive comp.goalIds[0]");

		const nodeRec = all.find((r) => r.id === "roadmap_node:goal_active_1:n2");
		assert.ok(nodeRec);
		assert.equal(nodeRec!.launch.type, "create_session");
		if (nodeRec!.launch.type === "create_session") {
			assert.equal(nodeRec!.launch.kind, "practice", "Must honor readiness.nextRecommendedMode='practice' instead of hardcoding 'teach'");
			assert.equal(nodeRec!.launch.learningContext?.sessionIntent, "practice");
		}
	});

	it("filters deleted graph-origin flashcards from due summary and normalizes activity subjects case-insensitively with exam hourMinutes", async () => {
		const { readFlashcardsDueSummary } = await import("../src/server/flashcards-summary.ts");
		const fcDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ws4-fc-"));
		try {
			fs.mkdirSync(path.join(fcDir, "core-plugin-data", "flashcards"), { recursive: true });
			fs.mkdirSync(path.join(fcDir, "graph"), { recursive: true });
			fs.writeFileSync(path.join(fcDir, "plugins-state.json"), JSON.stringify({ version: 1, enabled: { flashcards: true } }));
			// Only node_live exists in graph/nodes.jsonl; node_deleted was deleted
			fs.writeFileSync(
				path.join(fcDir, "graph", "nodes.jsonl"),
				`${JSON.stringify({ id: "node_live", name: "Live Prop", statement: "Live", aliases: [], provenance: [], createdAt: new Date().toISOString() })}\n${JSON.stringify({ id: "node_arch", name: "Archived", archived: true })}\n`,
			);
			const now = Date.parse("2026-11-25T14:00:00Z");
			fs.writeFileSync(
				path.join(fcDir, "core-plugin-data", "flashcards", "flashcards.json"),
				JSON.stringify({
					version: 1,
					decks: [{ id: "d", propositionIds: ["node_live", "node_deleted", "node_arch", "manual_card"] }],
					propositions: {
						node_live: { id: "node_live", origin: "graph", cues: [{ id: "c1" }], schedule: { state: 2, due: now - 10_000 } },
						node_deleted: { id: "node_deleted", origin: "graph", cues: [{ id: "c2" }], schedule: { state: 2, due: now - 10_000 } },
						node_arch: { id: "node_arch", origin: "graph", cues: [{ id: "c3" }], schedule: { state: 2, due: now - 10_000 } },
						manual_card: { id: "manual_card", origin: "manual", cues: [{ id: "c4" }], schedule: { state: 2, due: now - 10_000 } },
					},
				}),
			);
			const summary = readFlashcardsDueSummary(fcDir, now);
			assert.equal(summary.totalCards, 2, "Only node_live + manual_card should count");
			assert.equal(summary.dueNow, 2);
		} finally {
			fs.rmSync(fcDir, { recursive: true, force: true });
		}

		// Case-insensitive Activity subjects + examSim hourMinutes
		const sim: MockExamSimulation = {
			id: "sim_hr_1",
			title: "Math Exam",
			subject: "math",
			sourceMode: "prompt",
			status: "graded",
			durationMinutes: 60,
			instructions: "Show the calculations.",
			elapsedSeconds: 1800,
			permittedAids: [],
			tasks: [],
			answers: {},
			createdAt: "2026-11-25T15:00:00Z",
			submittedAt: "2026-11-25T15:30:00Z",
			updatedAt: "2026-11-25T15:30:00Z",
		};
		const idx = rebuildActivityIndex({
			chats: [
				{
					id: "c_math",
					title: "Calculus",
					createdAt: "2026-11-25T10:00:00Z",
					updatedAt: "2026-11-25T10:15:00Z",
					learningContext: { subject: "Math", topic: "Calc" },
					messages: [{ role: "user", content: "hi", timestamp: Date.parse("2026-11-25T10:05:00Z") } as any],
				},
			],
			examSims: [sim],
			nowIso: "2026-11-25T16:00:00Z",
		});
		const examHour = new Date("2026-11-25T15:30:00Z").getHours();
		assert.ok(idx.hourMinutes[examHour]! >= 30, "Exam simulation minutes must populate hourMinutes");

		const insights = projectActivityInsights({
			index: idx,
			evidence: [],
			competencies: [],
			subjectFilter: "Math",
			rangeDays: 14,
			now: new Date("2026-11-25T18:00:00Z"),
		});
		assert.equal(insights.subjects.length, 1, "'Math' and 'math' must deduplicate into one subject option");
		assert.ok(insights.summary.totalMinutes >= 32, "Case-insensitive subject filter must include both 'Math' chat and 'math' exam");
	});
});
