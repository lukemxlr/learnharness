import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import {
	applyChatToActivityIndex,
	buildRecommendationsByBudget,
	buildSessionPanelView,
	buildTutorMemoryBrief,
	newUserMessage,
	computeExamReadiness,
	computeUserAdjustmentStats,
	deriveCompetencyState,
	projectActivityInsights,
	rebuildActivityIndex,
	sanitizeRoadmapNodes,
	validateRoadmapDag,
	type ChatRecord,
	type CompetencyRecord,
	type EvidenceEntry,
	type LearningGoal,
	type Watchpoint,
} from "../src/core/index.ts";

// Isolate LH_DATA_DIR BEFORE loading any config/agent/server/store modules so repo/data is never touched.
const isolatedDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-wave1-test-"));
process.env.LH_DATA_DIR = isolatedDataDir;

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(isolatedDataDir);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed (${boot.code}): ${boot.error}`);

const { hasForbiddenPsychologizing, runEvidenceReevaluator, runMemoryCurator } = await import("../src/agent/subagents/memory-curator.ts");
const { generateStudyPlan, proposeArchitectQuestions } = await import("../src/agent/subagents/scope-architect.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(isolatedDataDir, { recursive: true, force: true });
});

function fakeModel(id = "mock-strong"): Model<any> {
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

function scriptedToolEngine(calls: Array<{ name: string; arguments: Record<string, unknown> }>, beforeReply?: () => Promise<void>): PiEngine {
	let idx = 0;
	const model = fakeModel();
	return {
		model,
		level: "off",
		streamFn: () => {
			const stream = createAssistantMessageEventStream();
			const call = calls[Math.min(idx++, calls.length - 1)]!;
			const message: AssistantMessage = {
				role: "assistant",
				content: [{ type: "toolCall", id: `tc_${idx}`, name: call.name, arguments: call.arguments as any }],
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: Date.now(),
			};
			queueMicrotask(async () => {
				await beforeReply?.();
				stream.push({ type: "done", reason: "toolUse", message });
				stream.end(message);
			});
			return stream;
		},
	};
}


it("resumes the same topic lesson without replaying its opening prompt", async () => {
	const { createGoal, getGoalWithReadiness, launchGoalSession, runGoalArchitect } = await import("../src/server/goals.ts");
	const { stores } = await import("../src/server/stores.ts");
	const goal = createGoal({ kind: "learning_goal", title: "Audit lesson", subject: "Physics" });
	const plan = await runGoalArchitect(goal.id, { type: "generate_manual", topics: ["Velocity"] });
	const nodeId = plan.goal.nodes[0]!.id;
	const first = launchGoalSession(goal.id, { nodeId, mode: "teach" });
	assert.ok(first.openingPrompt);
	assert.equal(stores.chatStore.getChat(first.chatId)?.learningContext?.topic, "Velocity");
	const unscoped = launchGoalSession(goal.id, { mode: "teach" });
	assert.equal(stores.chatStore.getChat(unscoped.chatId)?.learningContext?.subject, "Physics");
	assert.equal(stores.chatStore.getChat(unscoped.chatId)?.learningContext?.topic, undefined);
	assert.equal(stores.chatStore.getChat(unscoped.chatId)?.autoTitlePending, true);
	stores.chatStore.renameChat(unscoped.chatId, "My physics session");
	assert.equal(stores.chatStore.getChat(unscoped.chatId)?.autoTitlePending, undefined);
	const interrupted = launchGoalSession(goal.id, { nodeId, mode: "teach" });
	assert.equal(interrupted.chatId, first.chatId);
	assert.equal(interrupted.resumed, true);
	assert.equal(interrupted.openingPrompt, first.openingPrompt);
	const messages = [newUserMessage("Let's start with average velocity.")];
	stores.chatStore.saveMessages(first.chatId, messages);
	const original = stores.chatStore.getChat(first.chatId)!;
	const duplicate = stores.chatStore.createChat(original.title, undefined, original.learningContext);
	const savedGoal = stores.goalsStore.getGoal(goal.id)!;
	stores.goalsStore.saveGoal({ ...savedGoal, linkedSessionIds: [duplicate.id, ...savedGoal.linkedSessionIds] });
	const resumed = launchGoalSession(goal.id, { nodeId, mode: "teach" });
	assert.equal(resumed.chatId, first.chatId);
	assert.equal(resumed.openingPrompt, "");
	assert.deepEqual(stores.chatStore.getChat(first.chatId)?.messages, messages);
	assert.deepEqual(getGoalWithReadiness(goal.id)?.resumableTopicIds, [nodeId]);
	assert.notEqual(launchGoalSession(goal.id, { nodeId, mode: "practice" }).chatId, first.chatId);
	assert.ok(stores.chatStore.deleteChat(first.chatId));
	assert.equal(launchGoalSession(goal.id, { nodeId, mode: "teach" }).chatId, duplicate.id);
	assert.ok(stores.chatStore.deleteChat(duplicate.id));
	assert.deepEqual(getGoalWithReadiness(goal.id)?.resumableTopicIds, []);
	assert.notEqual(launchGoalSession(goal.id, { nodeId, mode: "teach" }).chatId, first.chatId);
});

it("persists distinct identities and edges when a title match claims another draft ID", async () => {
	const { createGoal, getGoalWithReadiness, runGoalArchitect } = await import("../src/server/goals.ts");
	for (const type of ["apply_draft", "generate_plan"] as const) {
		const goal = createGoal({kind: "learning_goal", title: type, subject: type, topics: ["Prior"]});
		const prior = goal.nodes[0]!;
		const draft = {
			modules: goal.modules, scopeContract: goal.scopeContract,
			nodes: [
				{...prior, title: "  PRIOR  ", id: "replacement", competencyIds: []},
				{...prior, title: "New", prerequisites: ["replacement"], competencyIds: []},
				{...prior, title: "Last", id: "last", prerequisites: [prior.id], competencyIds: []},
			],
		};
		await runGoalArchitect(goal.id, type === "apply_draft" ? {type, draft} : {
			type, engine: scriptedToolEngine([{name: "submit_study_plan", arguments: draft}]),
		});
		const nodes = getGoalWithReadiness(goal.id)!.goal.nodes;
		assert.equal(new Set(nodes.map(n => n.id)).size, 3);
		assert.equal(nodes[0]!.id, prior.id);
		assert.deepEqual(nodes[0]!.competencyIds, prior.competencyIds);
		assert.equal(new Set(nodes.flatMap(n => n.competencyIds)).size, 3);
		assert.deepEqual(nodes.map(n => n.prerequisites), [[], [prior.id], [nodes[1]!.id]]);
		assert.equal(validateRoadmapDag(nodes).valid, true);
	}
});

for (const type of ["apply_draft", "generate_plan"] as const) {
	it(type + " does not transfer C's progress to E when a plan reuses positional IDs", async () => {
		const { createGoal, updateGoal, getGoalWithReadiness, runGoalArchitect, getLearnerMemorySnapshot } = await import("../src/server/index.ts");
		const goal = createGoal({kind: "learning_goal", title: type, subject: "Shift " + type, topics: ["A", "B", "C"]});
		const [, b, c] = goal.nodes;
		assert(b && c);
		await updateGoal(goal.id, { nodes: [{ ...b, prerequisites: [] }, c] });
		const draft = {
			modules: goal.modules, scopeContract: goal.scopeContract,
			nodes: goal.nodes.map((node, i) => ({ ...node, title: ["B", "D", "E"][i]!, competencyIds: [] })),
		};
		await runGoalArchitect(goal.id, type === "apply_draft" ? {type, draft} : {
			type, engine: scriptedToolEngine([{name: "submit_study_plan", arguments: draft}]),
		});
		const nodes = getGoalWithReadiness(goal.id)!.goal.nodes;
		assert.equal(nodes[0]!.id, b.id);
		assert.deepEqual(nodes[0]!.competencyIds, b.competencyIds);
		assert.ok(!nodes.some(n => n.id === c.id));
		assert.deepEqual(nodes.map(n => n.prerequisites), [[], [b.id], [nodes[1]!.id]]);
		const { competencies } = getLearnerMemorySnapshot();
		for (const node of nodes) {
			assert.equal(node.competencyIds.length, 1);
			const comp = competencies.find(x => x.id === node.competencyIds[0]);
			assert.equal(comp?.topic, node.title);
			assert.ok(comp?.roadmapNodeIds.includes(node.id));
		}
	});
}

it("does not recreate a plan deleted during a coach reply", async () => {
	const { createGoal, deleteGoal, getGoalWithReadiness, runGoalArchitect } = await import("../src/server/goals.ts");
	const goal = createGoal({ kind: "learning_goal", title: "Coach race", subject: "Physics" });
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const engine = scriptedToolEngine(
		[{ name: "submit_coach_reply", arguments: { reply: "What should we cover first?" } }],
		() => { started.resolve(); return release.promise; },
	);
	const turn = runGoalArchitect(goal.id, { type: "coach_chat", message: "Plan my review", engine });
	await Promise.race([started.promise, turn]);
	assert.ok(deleteGoal(goal.id));
	release.resolve();
	await assert.rejects(turn, /Goal not found/);
	assert.equal(getGoalWithReadiness(goal.id), null);
});

it("saves an early model-generated title and focus, and accounts for the metadata call", async () => {
	const { inferSessionMetadata } = await import("../src/server/session-metadata.ts");
	const { stores } = await import("../src/server/stores.ts");
	const chat = stores.chatStore.createChat("Please help me with oxidation numbers", undefined, undefined, true);
	const opening = newUserMessage("Ich möchte Oxidationszahlen verstehen.");
	const model = scriptedToolEngine([{ name: "submit_session_metadata", arguments: { title: "Oxidationszahlen bestimmen", topic: "Oxidationszahlen" } }]);
	stores.chatStore.saveMessages(chat.id, [opening]);
	await inferSessionMetadata(stores.chatStore, stores.chatStore.getChat(chat.id)!, () => model, { id: "metadata:first", messageId: opening.id });
	const updated = stores.chatStore.getChat(chat.id)!;
	assert.equal(updated.title, "Oxidationszahlen bestimmen");
	assert.equal(updated.autoTitlePending, undefined);
	assert.equal(updated.learningContext?.topic, "Oxidationszahlen");
	assert.equal(updated.turns?.find((entry) => entry.id === "metadata:first")?.steps[0]?.inputTokens, 100);
});

it("coalesces a pending coach retry and reuses a saved reply after completion", async () => {
	const { createGoal, runGoalArchitect } = await import("../src/server/goals.ts");
	const goal = createGoal({ kind: "exam", title: "Physics exam", subject: "Physics" });
	const release = Promise.withResolvers<void>();
	const engine = scriptedToolEngine([{ name: "submit_coach_reply", arguments: { reply: "Let's start with velocity." } }], () => release.promise);
	const action = { type: "coach_chat", message: "Help me prepare.", sendId: "one-send", engine } as const;
	const original = runGoalArchitect(goal.id, action);
	const retry = runGoalArchitect(goal.id, action);
	assert.equal(retry, original);
	release.resolve();
	const saved = await original;
	assert.equal(saved.goal.coachMessages?.length, 2);
	const recovered = await runGoalArchitect(goal.id, { ...action, engine: undefined });
	assert.equal(recovered.coachMessage?.id, saved.coachMessage?.id);
	assert.equal(recovered.goal.coachMessages?.length, 2);
});

it("asks the coach to use the student's language for replies and plan contents", async () => {
	const { createGoal, runGoalArchitect } = await import("../src/server/goals.ts");
	const goal = createGoal({ kind: "learning_goal", title: "Netzwerke", subject: "Informatik" });
	const fixture = scriptedToolEngine([{ name: "submit_coach_reply", arguments: { reply: "Gern!" } }]);
	const result = await runGoalArchitect(goal.id, {
		type: "coach_chat",
		message: "Ich möchte TCP und UDP wiederholen.",
		engine: {
			...fixture,
			streamFn: (model, context, options) => {
				const instructions = context.messages.find((message) => message.role === "system")?.content;
				assert.equal(typeof instructions, "string");
				assert.match(instructions as string, /Use the language of the student's latest message .*suggested replies and all learner-facing draft plan text/);
				assert.doesNotMatch(instructions as string, /encouraging English/);
				return fixture.streamFn(model, context, options);
			},
		},
	});
	assert.equal(result.goal.coachMessages?.at(-1)?.content, "Gern!");
});

function makeComp(id: string, title = "Integration by Parts", subject = "Calculus"): CompetencyRecord {
	return {
		id,
		subject,
		topic: title,
		title,
		aliases: [],
		goalIds: [],
		roadmapNodeIds: [],
		createdAt: "2026-11-01T10:00:00Z",
		updatedAt: "2026-11-01T10:00:00Z",
	};
}

function makeEvidence(overrides: Partial<EvidenceEntry> & { id: string; at: string; competencyIds: string[] }): EvidenceEntry {
	return {
		dedupeKey: `k:${overrides.id}`,
		sourceKind: "practice",
		subject: "Calculus",
		topic: "Integration by Parts",
		promptSummary: "Integrate x e^x",
		original: {
			outcome: "solved",
			rung: "R0",
			missClass: null,
			verdict: "Clean independent solution.",
			gradingMethod: "ai_assessment",
		},
		adjustments: [],
		...overrides,
	};
}

describe("Wave 1 — M1 Competency State Derivation & Orthogonal Due Rules (Masterplan v1.1)", () => {
	it("enforces R3 + 1 R0 blind retest = provisional_independent (1/2), NEVER consolidated", () => {
		const comp = makeComp("c1");
		const ev1 = makeEvidence({
			id: "e1",
			at: "2026-11-10T10:00:00Z",
			competencyIds: ["c1"],
			original: { outcome: "solved_with_hints", rung: "R3", missClass: "cue", verdict: "Needed hints", gradingMethod: "ai_assessment" },
		});
		const ev2 = makeEvidence({
			id: "e2",
			at: "2026-11-12T10:00:00Z",
			competencyIds: ["c1"],
			isBlindRetest: true,
			original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Solved alone", gradingMethod: "ai_assessment" },
		});

		const st = deriveCompetencyState(comp, [ev1, ev2], [], undefined, { now: new Date("2026-11-12T12:00:00Z") });
		assert.equal(st.masteryStatus, "provisional_independent");
		assert.equal(st.independentProofCount, 1);
		assert.equal(st.dueState, "none");

		// A second R0 proof only 2 hours later does NOT reach Consolidated (default gap = 24h)
		const ev3TooSoon = makeEvidence({ id: "e3", at: "2026-11-12T12:00:00Z", competencyIds: ["c1"] });
		const stTooSoon = deriveCompetencyState(comp, [ev1, ev2, ev3TooSoon], [], undefined, { now: new Date("2026-11-12T13:00:00Z") });
		assert.equal(stTooSoon.masteryStatus, "provisional_independent");
		assert.equal(stTooSoon.independentProofCount, 1);

		// A second R0 proof >= 24h later DOES reach Consolidated
		const ev3Spaced = makeEvidence({ id: "e4", at: "2026-11-13T11:00:00Z", competencyIds: ["c1"] });
		const stConsolidated = deriveCompetencyState(comp, [ev1, ev2, ev3Spaced], [], undefined, { now: new Date("2026-11-14T10:00:00Z") });
		assert.equal(stConsolidated.masteryStatus, "consolidated");
		assert.equal(stConsolidated.independentProofCount, 2);
		assert.equal(stConsolidated.dueState, "none");

		// Orthogonal dueState: after 15 days, it stays Consolidated AND becomes refresh_due!
		const stRefresh = deriveCompetencyState(comp, [ev1, ev2, ev3Spaced], [], undefined, { now: new Date("2026-11-28T12:00:00Z") });
		assert.equal(stRefresh.masteryStatus, "consolidated");
		assert.equal(stRefresh.dueState, "refresh_due");

		// Exam sprint tightening: 6 days after proof with exam in 2 days -> refresh_due (5d sprint cap)
		const stSprint = deriveCompetencyState(comp, [ev1, ev2, ev3Spaced], [], undefined, {
			now: new Date("2026-11-19T12:00:00Z"),
			nearestExamDays: 2,
		});
		assert.equal(stSprint.masteryStatus, "consolidated");
		assert.equal(stSprint.dueState, "refresh_due");
	});

	it("never lets multiple-choice-only or manual learner overrides count as independent spaced R0 proofs", () => {
		const comp = makeComp("c2");
		const mc1 = makeEvidence({ id: "mc1", at: "2026-11-01T10:00:00Z", competencyIds: ["c2"], sourceKind: "quiz", questionMode: "multiple_choice" });
		const mc2 = makeEvidence({ id: "mc2", at: "2026-11-05T10:00:00Z", competencyIds: ["c2"], sourceKind: "quiz", questionMode: "multiple_choice" });
		const stMc = deriveCompetencyState(comp, [mc1, mc2], [], undefined, { now: new Date("2026-11-06T10:00:00Z") });
		assert.equal(stMc.masteryStatus, "with_hints");
		assert.equal(stMc.independentProofCount, 0);

		const manualOverride = makeEvidence({
			id: "ov1",
			at: "2026-11-08T10:00:00Z",
			competencyIds: ["c2"],
			original: { outcome: "incorrect", rung: "R3", missClass: "execution", verdict: "Missed sign", gradingMethod: "ai_assessment" },
			adjustments: [
				{
					id: "a1",
					at: "2026-11-08T10:05:00Z",
					action: "override",
					reasonCategory: "unfair_grading",
					actor: "learner",
					isManualOverride: true,
					newAssessment: { outcome: "solved", rung: "R0", missClass: null, verdict: "Actually correct", gradingMethod: "manual" },
				},
			],
		});
		const stOverride = deriveCompetencyState(comp, [manualOverride], [], undefined, { now: new Date("2026-11-09T10:00:00Z") });
		assert.equal(stOverride.independentProofCount, 0);
		assert.notEqual(stOverride.masteryStatus, "consolidated");
		assert.notEqual(stOverride.masteryStatus, "provisional_independent");
	});

	it("enforces spoiler protection in Session Side Panel while a problem is active", () => {
		const comp = makeComp("c3");
		const state = deriveCompetencyState(comp, [], []);
		const wp: Watchpoint = {
			id: "wp1",
			subject: "Calculus",
			topic: "Integration by Parts",
			competencyIds: ["c3"],
			title: "Forgets sign flip in uv - integral v du",
			pattern: "Drops minus sign on second term.",
			missClass: "execution",
			status: "active",
			evidenceIds: ["e1"],
			createdAt: "2026-11-10T10:00:00Z",
			updatedAt: "2026-11-10T10:00:00Z",
			source: "deterministic",
		};

		const duringActive = buildSessionPanelView({
			chatId: "chat1",
			learningContext: { subject: "Calculus", competencyIds: ["c3"], hiddenWatchpointIds: ["wp1"], sessionIntent: "blind_retest" },
			activeProblem: true,
			competencies: [{ ...comp, state }],
			watchpoints: [wp],
			evidence: [],
		});
		assert.equal(duringActive.spoilerProtected, true);
		assert.equal(duringActive.topicsToImprove.length, 0);
		assert.equal(duringActive.hiddenImproveCount, 1);

		const afterConclude = buildSessionPanelView({
			chatId: "chat1",
			learningContext: { subject: "Calculus", competencyIds: ["c3"], hiddenWatchpointIds: ["wp1"], sessionIntent: "blind_retest" },
			activeProblem: false,
			competencies: [{ ...comp, state }],
			watchpoints: [wp],
			evidence: [],
		});
		assert.equal(afterConclude.spoilerProtected, false);
		assert.equal(afterConclude.topicsToImprove.length, 1);

		// Fresh Practice mode suppresses tutor memory brief completely
		const suppressed = buildTutorMemoryBrief({
			competencies: [{ ...comp, state }],
			watchpoints: [wp],
			observations: [],
			learningContext: { subject: "Calculus", memoryDisabled: true },
		});
		assert.equal(suppressed, null);
	});

	it("blocks psychologizing observations and retries cleanly via Memory Curator mock provider", async () => {
		assert.equal(hasForbiddenPsychologizing("Student is a visual learner"), true);
		assert.equal(hasForbiddenPsychologizing("Showing a worked counterexample clarifies the sign flip"), false);

		const comp = makeComp("c4");
		const ev = makeEvidence({ id: "ev_cur_1", at: "2026-11-20T10:00:00Z", competencyIds: ["c4"] });
		// First call proposes forbidden psychologizing label -> validator rejects -> second call fixes it!
		const engine = scriptedToolEngine([
			{
				name: "submit_memory_diff",
				arguments: {
					summary: "Draft",
					watchpointUpserts: [],
					watchpointResolutions: [],
					observationUpserts: [
						{
							kind: "observed_pattern",
							scope: "subject",
							subject: "Calculus",
							competencyIds: ["c4"],
							statement: "Student is a visual learner who gets anxious",
							falsificationCondition: "None",
							evidenceIds: ["ev_cur_1"],
						},
					],
				},
			},
			{
				name: "submit_memory_diff",
				arguments: {
					summary: "Noted effective scaffold for Integration by Parts.",
					watchpointUpserts: [],
					watchpointResolutions: [],
					observationUpserts: [
						{
							kind: "effective_scaffold",
							scope: "topic",
							subject: "Calculus",
							topic: "Integration by Parts",
							competencyIds: ["c4"],
							statement: "Writing u and dv explicitly in a two-column table prevents sign mistakes.",
							falsificationCondition: "Sign errors still occur even when the two-column table is written out.",
							evidenceIds: ["ev_cur_1"],
						},
					],
				},
			},
		]);

		const diff = await runMemoryCurator({
			engine,
			competencies: [comp],
			evidence: [ev],
			watchpoints: [],
			observations: [],
		});
		assert.equal(diff.observationUpserts.length, 1);
		assert.equal(diff.observationUpserts[0]!.kind, "effective_scaffold");

		// Re-evaluator mock provider
		const reevalEngine = scriptedToolEngine([
			{
				name: "submit_reevaluation",
				arguments: {
					outcome: "solved",
					rung: "R0",
					missClass: null,
					verdict: "Equivalent algebraic form is fully correct.",
				},
			},
		]);
		const reeval = await runEvidenceReevaluator({
			engine: reevalEngine,
			entry: ev,
			learnerNote: "I factored e^x differently",
			reasonCategory: "unfair_grading",
		});
		assert.equal(reeval.outcome, "solved");
		assert.equal(reeval.gradingMethod, "ai_assessment");
	});
});

describe("Wave 1 — M1 Idempotent Turn Capture, M2 500-Session Benchmark & M3 Scope Architect", () => {
	it("captures practice evidence idempotently without duplicates and computes User Adjustment Rate", async () => {
		const { recordTurnEvidence, adjustEvidenceEntry, getLearnerMemorySnapshot } = await import("../src/server/learner-memory.ts");
		const { stores } = await import("../src/server/stores.ts");

		const chat = stores.chatStore.createChat("Integrals Practice", "practice", {
			subject: "Calculus",
			topic: "Integration by Parts",
			sessionIntent: "practice",
		});
		stores.chatStore.saveMessages(chat.id, [
			{
				id: "m1",
				role: "assistant",
				api: "openai-responses",
				provider: "mock",
				model: "mock",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: Date.parse("2026-11-22T10:00:00Z"),
				content: [
					{
						type: "toolCall",
						id: "pose_1",
						name: "problem",
						arguments: { statement: "Compute integral of x ln(x) dx", mode: "recall", modelSolution: "..." },
					},
				],
			},
			{ id: "pose_1-ack", role: "toolResult", toolCallId: "pose_1", toolName: "problem", isError: false, content: [], timestamp: Date.now() },
			{
				id: "m2",
				role: "assistant",
				api: "openai-responses",
				provider: "mock",
				model: "mock",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "stop",
				timestamp: Date.parse("2026-11-22T10:05:00Z"),
				content: [
					{
						type: "toolCall",
						id: "conc_1",
						name: "conclude",
						arguments: { outcome: "solvedWithHints", verdict: "Forgot u = ln(x) choice", rung: "R3", missClass: "discrimination", retest: true },
					},
				],
			},
			{ id: "conc_1-ack", role: "toolResult", toolCallId: "conc_1", toolName: "conclude", isError: false, content: [], timestamp: Date.now() },
		] as any);

		const saved = stores.chatStore.getChat(chat.id)!;
		const first = recordTurnEvidence(saved);
		const second = recordTurnEvidence(saved);
		assert.equal(first.recordedCount, 1);
		assert.equal(second.recordedCount, 0, "replay must be strictly idempotent");

		const snap = getLearnerMemorySnapshot();
		assert.equal(snap.evidence.length, 1);
		assert.equal(snap.watchpoints.filter((w) => w.status === "active").length, 1);

		const evId = snap.evidence[0]!.id;
		await adjustEvidenceEntry(evId, { action: "exclude", reasonCategory: "typo", note: "Accidentally submitted early" });
		const stats = computeUserAdjustmentStats(getLearnerMemorySnapshot().evidence);
		assert.equal(stats.excludedCount, 1);
		assert.equal(stats.userAdjustmentRate, 1);
	});

	it("maintains exact incremental vs. full-rebuild Activity Index parity and passes 500-session benchmark", () => {
		const chats: ChatRecord[] = [];
		const baseTs = Date.parse("2026-10-01T09:00:00Z");
		for (let i = 0; i < 500; i++) {
			const dayOffset = (i % 60) * 86_400_000;
			const t0 = baseTs + dayOffset;
			const t1 = t0 + 8 * 60_000; // within 15m idle gap -> same burst (~10m)
			const t2 = t1 + 40 * 60_000; // > 15m idle gap -> separate burst (~2m)
			chats.push({
				id: `bench_chat_${i}`,
				title: `Session ${i}`,
				createdAt: new Date(t0).toISOString(),
				updatedAt: new Date(t2).toISOString(),
				learningContext: { subject: i % 2 === 0 ? "Calculus" : "Linear Algebra" },
				messages: [
					{ id: `u1_${i}`, role: "user", content: "hi", timestamp: t0 } as any,
					{ id: `u2_${i}`, role: "user", content: "next", timestamp: t1 } as any,
					{ id: `u3_${i}`, role: "user", content: "later", timestamp: t2 } as any,
				],
			});
		}

		const tStartRebuild = performance.now();
		const fullIndex = rebuildActivityIndex({ chats, nowIso: "2026-11-24T12:00:00Z" });
		const rebuildMs = performance.now() - tStartRebuild;

		// Incremental update of 1 new session must match full rebuild byte-for-byte on day totals
		const extraChat: ChatRecord = {
			id: "bench_chat_500",
			title: "Extra Session",
			createdAt: "2026-11-23T14:00:00Z",
			updatedAt: "2026-11-23T14:10:00Z",
			learningContext: { subject: "Physics" },
			messages: [
				{ id: "ex1", role: "user", content: "q1", timestamp: Date.parse("2026-11-23T14:00:00Z") } as any,
				{ id: "ex2", role: "user", content: "q2", timestamp: Date.parse("2026-11-23T14:10:00Z") } as any,
			],
		};

		const tStartInc = performance.now();
		const incremental = applyChatToActivityIndex(fullIndex, extraChat, "2026-11-24T12:00:00Z");
		const incrementalMs = performance.now() - tStartInc;
		const fullWithExtra = rebuildActivityIndex({ chats: [...chats, extraChat], nowIso: "2026-11-24T12:00:00Z" });

		assert.deepEqual(incremental.days, fullWithExtra.days);
		assert.deepEqual(incremental.weekdayMinutes, fullWithExtra.weekdayMinutes);
		assert.ok(rebuildMs < 1500, `500-session full rebuild too slow: ${rebuildMs.toFixed(1)}ms`);
		assert.ok(incrementalMs < 100, `incremental update too slow: ${incrementalMs.toFixed(1)}ms`);

		// Subject filter MUST isolate per-day sessionIds, examSimIds, and examSimMinutes (never leak foreign subjects!)
		const mixedIndex = rebuildActivityIndex({
			chats: [
				{
					id: "chat_bio_only",
					title: "Mitosis",
					createdAt: "2026-11-23T10:00:00Z",
					updatedAt: "2026-11-23T10:20:00Z",
					learningContext: { subject: "Biology" },
					messages: [
						{ id: "m1", role: "user", content: "q1", timestamp: Date.parse("2026-11-23T10:00:00Z") } as any,
						{
							id: "m1a",
							role: "assistant",
							content: [{ type: "toolCall", name: "conclude", arguments: { outcome: "solved" } }],
							timestamp: Date.parse("2026-11-23T10:05:00Z"),
						} as any,
						{ id: "m2", role: "user", content: "q2", timestamp: Date.parse("2026-11-23T10:20:00Z") } as any,
					],
				},
				{
					id: "chat_math_only",
					title: "Integrals",
					createdAt: "2026-11-23T12:00:00Z",
					updatedAt: "2026-11-23T12:15:00Z",
					learningContext: { subject: "Mathematics" },
					messages: [
						{ id: "m3", role: "user", content: "q3", timestamp: Date.parse("2026-11-23T12:00:00Z") } as any,
						{ id: "m4", role: "user", content: "q4", timestamp: Date.parse("2026-11-23T12:15:00Z") } as any,
					],
				},
			],
			examSims: [
				{
					id: "sim_math_foreign",
					title: "Calc Exam",
					subject: "Mathematics",
					sourceMode: "prompt",
					status: "graded",
					durationMinutes: 45,
					permittedAids: [],
					instructions: "",
					tasks: [],
					answers: {},
					elapsedSeconds: 24 * 60,
					createdAt: "2026-11-23T14:00:00Z",
					updatedAt: "2026-11-23T14:24:00Z",
					submittedAt: "2026-11-23T14:24:00Z",
				},
			],
			nowIso: "2026-11-24T12:00:00Z",
		});
		const mathEffort = projectActivityInsights({
			index: mixedIndex, evidence: [], competencies: [], rangeDays: 14,
			subjectFilter: " mathematics ", now: new Date("2026-11-24T12:00:00Z"),
		});
		assert.equal(mathEffort.summary.sessionsTouched, 1);
		assert.equal(mathEffort.hourMinutes[new Date("2026-11-23T14:24:00Z").getHours()], 24);
		assert.equal(mathEffort.hourMinutes.reduce((a, b) => a + b), mathEffort.summary.totalMinutes);
		const bioInsights = projectActivityInsights({
			index: mixedIndex,
			evidence: [],
			competencies: [],
			rangeDays: 14,
			subjectFilter: "Biology",
			now: new Date("2026-11-24T12:00:00Z"),
		});
		const bioDay = bioInsights.heatmapDays.find((d) => d.date === "2026-11-23")!;
		assert.deepEqual(bioDay.sessionIds, ["chat_bio_only"], "Biology filter must exclude Mathematics chat IDs");
		assert.deepEqual(bioDay.examSimIds ?? [], [], "Biology filter must exclude Mathematics examSimIds");
		assert.equal(bioDay.examSimMinutes, 0, "Biology filter must exclude Mathematics examSimMinutes");
		assert.equal(bioDay.practiceSolved, 1, "Biology day practiceSolved must count solved practice attempts without evidence rows");
		assert.equal(
			bioInsights.summary.practiceSolved,
			bioDay.practiceSolved,
			"Range summary practiceSolved must match summed day practiceSolved under subject filter",
		);

		// Additive practice chat + separately committed exam evidence on same day = 2; excluded practice evidence = 0!
		const mathChatIndex = rebuildActivityIndex({
			chats: [
				{
					id: "chat_math_solve",
					title: "Integration Drill",
					createdAt: "2026-11-23T09:00:00Z",
					updatedAt: "2026-11-23T09:15:00Z",
					learningContext: { subject: "Mathematics" },
					messages: [
						{ id: "ms1", role: "user", content: "solve", timestamp: Date.parse("2026-11-23T09:00:00Z") } as any,
						{
							id: "ms2",
							role: "assistant",
							content: [{ type: "toolCall", name: "conclude", arguments: { outcome: "solved" } }],
							timestamp: Date.parse("2026-11-23T09:05:00Z"),
						} as any,
					],
				},
			],
			nowIso: "2026-11-24T12:00:00Z",
		});
		const examEvidence = {
			id: "ev_exam_math_1",
			dedupeKey: "exam-sim:sim_1:t1",
			at: "2026-11-23T14:00:00Z",
			sourceKind: "exam_sim" as const,
			examSimId: "sim_1",
			examTaskId: "t1",
			subject: "Mathematics",
			topic: "Integrals",
			competencyIds: [],
			promptSummary: "Evaluate integral",
			original: { outcome: "solved" as const, rung: "R0" as const, missClass: null, verdict: "Correct", gradingMethod: "exam_rubric" as const },
			adjustments: [],
		};
		const additiveMath = projectActivityInsights({
			index: mathChatIndex,
			evidence: [examEvidence],
			competencies: [],
			rangeDays: 14,
			subjectFilter: "Mathematics",
			now: new Date("2026-11-24T12:00:00Z"),
		});
		assert.equal(
			additiveMath.heatmapDays.find((d) => d.date === "2026-11-23")?.practiceSolved,
			2,
			"Unsynced practice solve + separate exam_sim solved evidence on same day must total 2",
		);
		assert.equal(additiveMath.summary.practiceSolved, 2);

		const excludedPracticeEvidence = {
			id: "ev_prac_excluded",
			dedupeKey: "practice:chat_math_solve:1",
			at: "2026-11-23T09:05:00Z",
			sourceKind: "practice" as const,
			chatId: "chat_math_solve",
			subject: "Mathematics",
			topic: "Integrals",
			competencyIds: [],
			promptSummary: "Practice integral",
			original: { outcome: "solved" as const, rung: "R0" as const, missClass: null, verdict: "Solved", gradingMethod: "ai_assessment" as const },
			adjustments: [
				{
					id: "adj_excl_1",
					at: "2026-11-23T09:10:00Z",
					action: "exclude" as const,
					reasonCategory: "off_topic" as const,
					actor: "learner" as const,
					isManualOverride: true,
				},
			],
		};
		const excludedMath = projectActivityInsights({
			index: mathChatIndex,
			evidence: [excludedPracticeEvidence],
			competencies: [],
			rangeDays: 14,
			subjectFilter: "Mathematics",
			now: new Date("2026-11-24T12:00:00Z"),
		});
		assert.equal(
			excludedMath.heatmapDays.find((d) => d.date === "2026-11-23")?.practiceSolved,
			0,
			"Excluded practice evidence must drop the chat's solved count to 0",
		);
		assert.equal(excludedMath.summary.practiceSolved, 0);

		// Partial capture within the SAME chat on the SAME day (2 solved turns, evidence for only 1):
		// non-excluded => 2, excluded => 1 (both subject-filtered and unfiltered!)
		const twoSolveChatIndex = rebuildActivityIndex({
			chats: [
				{
					id: "chat_math_two",
					title: "Two Problems",
					createdAt: "2026-11-23T09:00:00Z",
					updatedAt: "2026-11-23T09:20:00Z",
					learningContext: { subject: "Mathematics" },
					messages: [
						{ id: "t1", role: "user", content: "p1", timestamp: Date.parse("2026-11-23T09:00:00Z") } as any,
						{
							id: "t1a",
							role: "assistant",
							content: [{ type: "toolCall", name: "conclude", arguments: { outcome: "solved" } }],
							timestamp: Date.parse("2026-11-23T09:05:00Z"),
						} as any,
						{ id: "t2", role: "user", content: "p2", timestamp: Date.parse("2026-11-23T09:10:00Z") } as any,
						{
							id: "t2a",
							role: "assistant",
							content: [{ type: "toolCall", name: "conclude", arguments: { outcome: "solved" } }],
							timestamp: Date.parse("2026-11-23T09:15:00Z"),
						} as any,
					],
				},
			],
			nowIso: "2026-11-24T12:00:00Z",
		});
		const oneIncludedEv = {
			...excludedPracticeEvidence,
			id: "ev_two_inc",
			chatId: "chat_math_two",
			adjustments: [],
		};
		const oneExcludedEv = {
			...excludedPracticeEvidence,
			id: "ev_two_exc",
			chatId: "chat_math_two",
		};
		for (const filter of ["Mathematics", null] as const) {
			const partialInc = projectActivityInsights({
				index: twoSolveChatIndex,
				evidence: [oneIncludedEv],
				competencies: [],
				rangeDays: 14,
				subjectFilter: filter,
				now: new Date("2026-11-24T12:00:00Z"),
			});
			assert.equal(partialInc.heatmapDays.find((d) => d.date === "2026-11-23")?.practiceSolved, 2);
			assert.equal(partialInc.summary.practiceSolved, 2);

			const partialExc = projectActivityInsights({
				index: twoSolveChatIndex,
				evidence: [oneExcludedEv],
				competencies: [],
				rangeDays: 14,
				subjectFilter: filter,
				now: new Date("2026-11-24T12:00:00Z"),
			});
			assert.equal(partialExc.heatmapDays.find((d) => d.date === "2026-11-23")?.practiceSolved, 1);
			assert.equal(partialExc.summary.practiceSolved, 1);
		}

		// Mixed chat: 1 uncaptured "solved" turn + 1 captured "solvedWithHints" turn on the same day!
		// Watermark only counts "solved" (1), so "solved_with_hints" evidence MUST NOT be subtracted from it:
		// non-excluded => 2, excluded => 1 (both subject-filtered and unfiltered!)
		const mixedHintChatIndex = rebuildActivityIndex({
			chats: [
				{
					id: "chat_math_hint_mix",
					title: "Solved + Hints Mix",
					createdAt: "2026-11-23T09:00:00Z",
					updatedAt: "2026-11-23T09:20:00Z",
					learningContext: { subject: "Mathematics" },
					messages: [
						{ id: "hm1", role: "user", content: "p1", timestamp: Date.parse("2026-11-23T09:00:00Z") } as any,
						{
							id: "hm1a",
							role: "assistant",
							content: [{ type: "toolCall", name: "conclude", arguments: { outcome: "solved" } }],
							timestamp: Date.parse("2026-11-23T09:05:00Z"),
						} as any,
						{ id: "hm2", role: "user", content: "p2", timestamp: Date.parse("2026-11-23T09:10:00Z") } as any,
						{
							id: "hm2a",
							role: "assistant",
							content: [{ type: "toolCall", name: "conclude", arguments: { outcome: "solvedWithHints" } }],
							timestamp: Date.parse("2026-11-23T09:15:00Z"),
						} as any,
					],
				},
			],
			nowIso: "2026-11-24T12:00:00Z",
		});
		const hintIncEv = {
			...excludedPracticeEvidence,
			id: "ev_hint_inc",
			chatId: "chat_math_hint_mix",
			original: { ...excludedPracticeEvidence.original, outcome: "solved_with_hints" as const, rung: "R2" as const },
			adjustments: [],
		};
		const hintExcEv = {
			...hintIncEv,
			id: "ev_hint_exc",
			adjustments: excludedPracticeEvidence.adjustments,
		};
		for (const filter of ["Mathematics", null] as const) {
			const mixInc = projectActivityInsights({
				index: mixedHintChatIndex,
				evidence: [hintIncEv],
				competencies: [],
				rangeDays: 14,
				subjectFilter: filter,
				now: new Date("2026-11-24T12:00:00Z"),
			});
			assert.equal(mixInc.heatmapDays.find((d) => d.date === "2026-11-23")?.practiceSolved, 2);
			assert.equal(mixInc.summary.practiceSolved, 2);

			const mixExc = projectActivityInsights({
				index: mixedHintChatIndex,
				evidence: [hintExcEv],
				competencies: [],
				rangeDays: 14,
				subjectFilter: filter,
				now: new Date("2026-11-24T12:00:00Z"),
			});
			assert.equal(mixExc.heatmapDays.find((d) => d.date === "2026-11-23")?.practiceSolved, 1);
			assert.equal(mixExc.summary.practiceSolved, 1);
		}
	});

	it("validates & sanitizes cyclic roadmaps, computes 6-dimension readiness, and runs Scope Architect mock", async () => {
		const cyclicNodes = [
			{ id: "n1", moduleId: "m1", title: "Limits", description: "", operators: [], prerequisites: ["n2"], competencyIds: ["c1"], estimatedMinutes: 20 },
			{ id: "n2", moduleId: "m1", title: "Derivatives", description: "", operators: [], prerequisites: ["n1"], competencyIds: ["c2"], estimatedMinutes: 25 },
		];
		assert.equal(validateRoadmapDag(cyclicNodes).valid, false);
		const sanitized = sanitizeRoadmapNodes(cyclicNodes);
		assert.equal(validateRoadmapDag(sanitized).valid, true);

		const goal: LearningGoal = {
			id: "g_calc",
			kind: "exam",
			title: "Calculus I Midterm",
			subject: "Calculus",
			examDate: "2026-12-01",
			status: "active",
			materials: [],
			scopeContract: { summary: "", includedTopics: ["Limits", "Derivatives"], excludedTopics: [], permittedAids: [], sourceAnchors: [] },
			modules: [{ id: "m1", title: "Foundations", order: 1 }],
			nodes: sanitized,
			architectRounds: [],
			advisoryPivots: [],
			linkedSessionIds: [],
			linkedExamSimIds: [],
			createdAt: "2026-11-20T10:00:00Z",
			updatedAt: "2026-11-20T10:00:00Z",
		};

		const readiness = computeExamReadiness({
			goal,
			stateByCompetencyId: new Map(),
			watchpoints: [],
			evidence: [],
			examSims: [],
			now: new Date("2026-11-24T12:00:00Z"),
		});
		assert.equal(readiness.dimensions.evidenceConfidence.level, "low");
		assert.equal(readiness.dimensions.scopeCoverage.tested, 0);
		assert.equal(readiness.dimensions.scopeCoverage.total, 2);
		assert.ok(readiness.nextRecommendedNodeId !== null);

		const recs = buildRecommendationsByBudget({
			competencies: [],
			watchpoints: [],
			goals: [{ goal, readiness }],
			flashcards: { available: true, enabled: true, totalCards: 20, dueNow: 12, overdueCount: 3, decks: [] },
		});
		assert.ok(recs["10"].some((r) => r.kind === "flashcards"));
		assert.ok(recs["25"].some((r) => r.kind === "roadmap_node"));

		// Scope Architect mock provider Q&A + Study Plan generation
		const qaEngine = scriptedToolEngine([
			{
				name: "submit_clarifying_questions",
				arguments: {
					readyToGenerate: false,
					rationale: "Need to know if series are excluded.",
					questions: [{ id: "q1", prompt: "Are infinite series included?", options: ["Yes", "No"] }],
				},
			},
		]);
		const qaRes = await proposeArchitectQuestions({
			engine: qaEngine,
			goal,
			materialsText: "Syllabus: Limits, Derivatives, Integrals",
			existingCompetencies: [],
		});
		assert.equal(qaRes.readyToGenerate, false);
		assert.equal(qaRes.questions.length, 1);

		const planEngine = scriptedToolEngine([
			{
				name: "submit_study_plan",
				arguments: {
					scopeContract: {
						summary: "Core Calculus I midterm topics",
						includedTopics: ["Limits", "Derivatives"],
						excludedTopics: ["Infinite Series"],
						permittedAids: ["Non-programmable calculator"],
					},
					modules: [{ id: "m1", title: "Differential Calculus", order: 1 }],
					nodes: [
						{ id: "n1", moduleId: "m1", title: "Limit Laws & Continuity", description: "Evaluate limits", operators: ["calculate"], prerequisites: [], estimatedMinutes: 20 },
						{ id: "n2", moduleId: "m1", title: "Chain & Product Rule", description: "Differentiate composite functions", operators: ["derive"], prerequisites: ["n1"], estimatedMinutes: 25 },
					],
				},
			},
		]);
		const generated = await generateStudyPlan({
			engine: planEngine,
			goal,
			materialsText: "Syllabus: Limits, Derivatives",
			existingCompetencies: [],
		});
		assert.equal(generated.nodes.length, 2);
		assert.equal(validateRoadmapDag(generated.nodes).valid, true);
	});
});

it("uses confirmed quiz selections for evidence and rechecks even with a legacy thinking summary", async () => {
	const { deleteChatSession } = await import("../src/server/chats.ts");
	const { buildAnswer } = await import("../src/core/question-core.ts");
	const { newAnswerResult } = await import("../src/core/native-messages.ts");
	const { adjustEvidenceEntry, recordTurnEvidence } = await import("../src/server/learner-memory.ts");
	const { stores } = await import("../src/server/stores.ts");
	for (const values of [["a"], ["b", "a"]]) {
		const chat = stores.chatStore.createChat("Selections");
		const answer = buildAnswer({
			id: "q", kind: "quiz", question: "Pick", createdAt: new Date().toISOString(),
			mode: values.length === 1 ? "single-select" : "multi-select",
			options: [{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }, { label: "Gamma", value: "c" }],
			correctIndices: values.length === 1 ? [1] : [1, 2],
		}, { values, thinking: "Draft Gamma" }, "quiz");
		const messages = [
			{ id: "pose", role: "assistant", timestamp: Date.now(), content: [
				{ type: "toolCall", id: "q", name: "quiz", arguments: { question: "Pick" } },
			] },
			newAnswerResult("q", "quiz", answer),
		] as ChatRecord["messages"];
		stores.chatStore.saveMessages(chat.id, messages);
		recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
		const entry = stores.learnerStore.readEvidence().find(e => e.chatId === chat.id)!;
		const expected = values.length === 1 ? "Alpha" : "Alpha, Beta";
		assert.equal(entry.learnerAnswerSummary, expected);
		const legacy = stores.chatStore.createChat("Legacy");
		stores.chatStore.saveMessages(legacy.id, messages);
		const { entry: old } = stores.learnerStore.appendEvidence({
			...entry, id: "old-" + entry.id, chatId: legacy.id, dedupeKey: `chat:${legacy.id}:question:q`, learnerAnswerSummary: "Draft Gamma",
		});
		const engine = scriptedToolEngine([{ name: "submit_reevaluation", arguments: {
			outcome: "solved", rung: "R0", missClass: null, verdict: "Correct",
		} }]);
		let prompt = "";
		const stream = engine.streamFn!;
		engine.streamFn = (...args) => { prompt = JSON.stringify(args[1].messages); return stream(...args); };
		await adjustEvidenceEntry(old.id, { action: "re_evaluate", reasonCategory: "other", engine });
		assert.ok(prompt.includes(expected));
		assert.doesNotMatch(prompt, /Gamma/);
		assert.equal(stores.learnerStore.getEvidence(old.id)?.adjustments.length, 1);

		assert.ok((await deleteChatSession(legacy.id, "preserve-graph")).ok);
		const retained = stores.learnerStore.getEvidence(old.id)!;
		assert.equal(retained.chatId, undefined);
		assert.equal(retained.adjustments.length, 1);
		prompt = "";
		await assert.rejects(adjustEvidenceEntry(old.id, { action: "re_evaluate", reasonCategory: "other", engine }), /cannot reconstruct/i);
		assert.equal(prompt, "");
		assert.deepEqual(stores.learnerStore.getEvidence(old.id), retained);

		stores.chatStore.saveMessages(chat.id, [messages[0]!, newAnswerResult("q", "quiz", { ...answer, answers: [] })]);
		await assert.rejects(adjustEvidenceEntry(entry.id, { action: "re_evaluate", reasonCategory: "other", engine }), /cannot reconstruct/i);
		assert.equal(prompt, "");
		assert.deepEqual(stores.learnerStore.getEvidence(entry.id), entry);
	}
});

it("re-evaluation uses the original explain key and cannot upgrade assisted work", async () => {
	const { adjustEvidenceEntry } = await import("../src/server/learner-memory.ts");
	const { stores } = await import("../src/server/stores.ts");
	const { recordTurnEvidence } = await import("../src/server/learner-memory.ts");
	const { effectiveAssessmentOf } = await import("../src/core/contracts/learner.ts");
	const chat = stores.chatStore.createChat("Ions", "practice");
	const snapshot = {
		protocolVersion: 1, problemId: "plugin-id", pluginId: "fixture", typeId: "code", label: "Code", contractVersion: 1,
		input: { statement: "Implement f", mode: "composition", modelSolution: "Plugin key", payload: {} },
		problemSchema: { type: "object", properties: {} }, submissionSchema: { type: "string" },
		requiresSubmissionRefinement: false, requiresProcessing: false,
	};
	const solved = { outcome:"solved", rung:"R0", verdict:"Correct" };
	let tick = Date.parse("2026-01-01T10:00:00Z");
	const call = (id:string,name:string,args:object) => ({ id,role:"assistant",timestamp:tick+=100,content:[{type:"toolCall",id,name,arguments:args}] });
	const result = (id:string,details:object,toolName="explain") => ({id:id+"ack",role:"toolResult",toolCallId:id,toolName,details,timestamp:tick+=100,content:[]});
	const occurrence = { messageId: "teach", contentIndex: 0, toolCallId: "teach", toolName: "coding_question" };
	const identity = { pluginId: "fixture", typeId: "code", questionId: "double", contractVersion: 1 };
	const question = { question: "Double n", payload: { modelSolution: "return n + n" }, type: "check", nodeId: "node" };
	stores.chatStore.saveMessages(chat.id,[
		call("q","explain",{question:"Why?", correctAnswer:"Committed ionic explanation"}),
		result("q",{kind:"explain",text:"Learner explanation"}),
		{ ...call("teach","coding_question",{...question,question:"Raw prompt",payload:{modelSolution:"Raw key"}}), lhQuestions: { "0": {
			...identity, occurrence, protocolVersion: 2, variant: "teach", label: "Code", input: question,
			questionSchema: { type: "object" }, answerSchema: { type: "object" },
			showThinking: true, requiresAnswerRefinement: false, requiresGrading: true,
		} } },
		{ ...result("teach",{...identity,kind:"plugin-question",answeredAt:new Date(tick).toISOString(),
			thinking:"Wrong draft",answer:{code:"return 2*n"},grading:{result:{status:"passed"}}},"coding_question"), lhQuestionOccurrence: occurrence },
		call("p","problem",{statement:"Ion?",modelSolution:"Na+"}),result("p",{},"problem"),
		{id:"hint",role:"assistant",content:[{type:"text",text:"Look at the colour"}]},
		{id:"response",role:"custom",customType:"practice-thinking",details:{problemCallId:"p",text:"Sodium ion"}},
		call("assisted","conclude",{...solved,rung:"R3"}),
		result("assisted",{},"conclude"),
		{ ...call("p","python_task",{}), id:"plugin", content:[{type:"text",text:"Next"}, {type:"toolCall",id:"p",name:"python_task",arguments:{}}] },
		{ ...result("p",{pluginProblem:snapshot},"python_task"), id:"plugin-ack" },
		{id:"sub",role:"custom",customType:"plugin-problem-submission",details:{
			kind:"plugin-problem-submission",problemId:"plugin-id",pluginId:"fixture",typeId:"code",contractVersion:1,
			submission:"Confirmed answer",thinking:"Draft",submittedAt:new Date().toISOString(),
		}},
		{id:"tip",role:"assistant",content:[{type:"text",text:"Consider recursion"}]},
		call("files","read",{}), result("files",{},"read"),
		call("failed","other_task",{}), { ...result("failed",{},"other_task"), isError:true },
		call("code-end","conclude",{...solved,rung:"R2"}),
		result("code-end",{},"conclude"),
	] as unknown as ChatRecord["messages"]);
	stores.chatStore.updateSideChats(chat.id,()=>[{
		id:"thread",open:true,createdAt:new Date(tick).toISOString(),
		anchor:{messageId:"q",partId:"q-t0",blockIndex:0,blockText:"Question"},
		messages:["Earlier","Recall clue","Try addition","Practice clue"].map((text,i)=>({
			id:String(i),role:"assistant",text,at:new Date(Date.parse("2026-01-01T10:00:00Z")+[0,150,350,950][i]!).toISOString(),
		})),
	}]);
	recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
	const find = (id:string) => stores.learnerStore.readEvidence().find(e=>e.chatId===chat.id && e.toolCallId===id)!;
	const exp = find("q"), helped = find("assisted");
	assert.equal(helped.promptSummary, "Ion?");
	assert.equal(find("code-end").promptSummary, "Implement f");
	assert.equal(find("code-end").learnerAnswerSummary, JSON.stringify("Confirmed answer"));
	const engine = scriptedToolEngine([{name:"submit_reevaluation",arguments:{...solved,missClass:null}}]);
	let prompt = "";
	const stream = engine.streamFn!;
	engine.streamFn = (...args) => { prompt = JSON.stringify(args[1]); return stream(...args); };
	const recheck = (id:string) => adjustEvidenceEntry(id,{action:"re_evaluate",reasonCategory:"other",engine});
	const recall = await recheck(exp!.id);
	assert.notEqual(effectiveAssessmentOf(recall!).assessment.rung,"R0");
	assert.match(prompt,/Recall clue/);
	assert.doesNotMatch(prompt,/Earlier|Try addition/);
	assert.match(prompt,/Committed ionic explanation/);
	assert.match(prompt,/Learner explanation/);
	assert.equal(find("teach").promptSummary, "Double n");
	assert.equal(find("teach").learnerAnswerSummary, JSON.stringify({code:"return 2*n"}));
	const coding = await recheck(find("teach").id);
	assert.doesNotMatch(prompt,/Wrong draft|Raw prompt|Raw key/);
	assert.notEqual(effectiveAssessmentOf(coding!).assessment.rung,"R0");
	assert.match(prompt,/return n [+] n/);
	assert.match(prompt,/return 2[*]n/);
	assert.match(prompt,/Try addition/);
	assert.doesNotMatch(prompt,/Recall clue|Practice clue/);
	const updated = await recheck(helped!.id);
	assert.match(prompt,/Sodium ion/);
	assert.match(prompt,/Na[+]/);
	assert.match(prompt,/Look at the colour/);
	assert.equal(effectiveAssessmentOf(updated!).assessment.outcome,"solved_with_hints");
	await recheck(find("code-end").id);
	assert.match(prompt,/Practice clue/);
	assert.match(prompt,/Plugin key/);
	assert.match(prompt,/Confirmed answer/);
	assert.match(prompt,/Consider recursion/);
	assert.doesNotMatch(prompt,/Look at the colour|Draft|Na[+]/);
	assert.match(prompt,/Implement f/);

	const previous = find("code-end");
	stores.chatStore.saveMessages(chat.id, [
		...stores.chatStore.getChat(chat.id)!.messages,
		call("next","problem",{statement:"Next task",modelSolution:"Other key"}), result("next",{},"problem"),
		{ ...call("code-end","conclude",solved), id:"another-end" },
		{ ...result("code-end",{},"conclude"), id:"another-ack" },
	] as unknown as ChatRecord["messages"]);
	prompt = "";
	await assert.rejects(recheck(previous.id), /cannot reconstruct/i);
	assert.equal(prompt, "");
	assert.deepEqual(stores.learnerStore.getEvidence(previous.id), previous);
});

it("rejects re-evaluation without borrowing a previous solution or answer when the coding snapshot is missing or invalid", async () => {
	const { adjustEvidenceEntry, recordTurnEvidence } = await import("../src/server/learner-memory.ts");
	const { stores } = await import("../src/server/stores.ts");
	for (const [tool, codeId, details, late] of [
		["coding_problem", "code", {}], ["coding_problem", "code", { pluginProblem: { problemId: "broken" } }],
		["coding_problem", "old", {}], ["coding_problem", "old", { pluginProblem: { problemId: "broken" } }],
		["python_task", "code", {}], ["python_task", "old", {}],
		["python_task", "code", {}, true], ["python_task", "old", {}, true],
		["python_task", "code", { pluginProblem: {} }, true], ["python_task", "old", { pluginProblem: {} }, true],
	] as const) {
		const chat = stores.chatStore.createChat("Coding", "practice");
		const messages = [
			["old", "problem", { statement: "Old task", modelSolution: "Old key" }, {}],
			["code", tool, {}, details],
			["end", "conclude", { outcome: "solved", rung: "R0", verdict: "Correct" }, {}],
		] as const;
		stores.chatStore.saveMessages(chat.id, messages.flatMap(([messageId, name, args, data]) => {
			const id = messageId === "code" ? codeId : messageId;
			return [
				{ id: messageId, role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] },
				...(late && messageId === "code" ? [{ id: "gap", role: "assistant", content: [{ type: "text", text: "Wait" }] }] : []),
				{ id: messageId+"-ack", role: "toolResult", toolCallId: id, toolName: name, details: data, content: [], isError: false },
				...(messageId === "old" ? [{ id: "draft", role: "custom", customType: "practice-thinking", details: { problemCallId: id, text: "Old answer" } }] : []),
			];
		}).map((m, i) => ({ ...m, timestamp: Date.now() + i })) as unknown as ChatRecord["messages"]);
		recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
		const entry = stores.learnerStore.readEvidence().find(e => e.chatId === chat.id && e.toolCallId === "end")!;
		assert.equal(entry.promptSummary, "Coding");
		assert.equal(entry.learnerAnswerSummary, undefined);
		assert.deepEqual(entry.competencyIds, []);
		const engine = scriptedToolEngine([{ name: "submit_reevaluation", arguments: {
			outcome: "solved", rung: "R0", missClass: null, verdict: "Correct",
		} }]);
		let prompt = "";
		const stream = engine.streamFn!;
		engine.streamFn = (...args) => { prompt = JSON.stringify(args[1]); return stream(...args); };
		await assert.rejects(adjustEvidenceEntry(entry.id, { action: "re_evaluate", reasonCategory: "other", engine }), /cannot reconstruct/i);
		assert.equal(prompt, "");
		assert.deepEqual(stores.learnerStore.getEvidence(entry.id), entry);
	}
});

it("keeps answers and hints within confirmed attempts across ambiguity, dismissal and repeated IDs", async () => {
	const { adjustEvidenceEntry, recordTurnEvidence } = await import("../src/server/learner-memory.ts");
	const { stores } = await import("../src/server/stores.ts");
	const chat = stores.chatStore.createChat("Attempts", "practice");
	const solved = { outcome: "solved", rung: "R0", verdict: "Correct" };
	const pair = (id: string, name: string, args: object, isError = false) => [
		{ role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] },
		{ role: "toolResult", toolCallId: id, toolName: name, details: {}, content: [], isError },
	];
	const pose = (label: string) => [
		...pair("p", "problem", { statement: "Task " + label, modelSolution: "Key " + label }),
		{ role: "custom", customType: "practice-thinking", details: { problemCallId: "p", text: "Answer " + label } },
		{ role: "assistant", content: [{ type: "text", text: "Hint " + label }] },
	];
	const finish = (id: string) => pair(id, "conclude", solved);
	const duplicate = pair("x", "python_task", {});
	const messages = [
		...pose("A"), ...pair("p", "python_task", {}, true), ...finish("first"),
		...finish("closed"), ...pose("B"), { role: "custom", customType: "problem-dismissed", details: {} },
		...finish("dismissed"), ...pose("C"), ...duplicate, duplicate[1], ...finish("duplicate"),
		...pose("D"), { role: "toolResult", toolCallId: "orphan", toolName: "custom_task", details: {} },
		...finish("orphaned"), ...pose("E"), ...pair("unknown", "custom_task", {}),
		...pose("F"), ...finish("fresh"),
	];
	stores.chatStore.saveMessages(chat.id, messages.map((m, i) => ({ ...m, id: String(i), timestamp: Date.now() + i })) as unknown as ChatRecord["messages"]);
	recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
	const find = (id: string) => stores.learnerStore.readEvidence().find(e => e.chatId === chat.id && e.toolCallId === id)!;
	const engine = scriptedToolEngine([{ name: "submit_reevaluation", arguments: { ...solved, missClass: null } }]);
	const stream = engine.streamFn!;
	let prompt = "";
	engine.streamFn = (...args) => { prompt = JSON.stringify(args[1]); return stream(...args); };
	const recheck = (id: string) => adjustEvidenceEntry(id, { action: "re_evaluate", reasonCategory: "other", engine });
	for (const id of ["closed", "dismissed", "duplicate", "orphaned"]) {
		const entry = find(id);
		assert.equal(entry.learnerAnswerSummary, undefined);
		await assert.rejects(recheck(entry.id), /cannot reconstruct/i);
		assert.equal(prompt, "");
		assert.deepEqual(stores.learnerStore.getEvidence(entry.id), entry);
	}
	for (const [id, label] of [["first", "A"], ["fresh", "F"]] as const) {
		const entry = find(id);
		assert.equal(entry.promptSummary, "Task " + label);
		assert.equal(entry.learnerAnswerSummary, "Answer " + label);
		await recheck(entry.id);
		for (const field of ["Task", "Key", "Answer", "Hint"]) assert.ok(prompt.includes(field + " " + label));
		assert.doesNotMatch(prompt, /(?:Task|Key|Answer|Hint) [BCDE]\b/);
		assert.ok(!prompt.includes("Hint " + (label === "A" ? "F" : "A")));
	}
});

it("retains help on rejected closes and separates sequential close and pose results", async () => {
	const { adjustEvidenceEntry, recordTurnEvidence } = await import("../src/server/learner-memory.ts");
	const { effectiveAssessmentOf } = await import("../src/core/contracts/learner.ts");
	const { stores } = await import("../src/server/stores.ts");
	const solved = { outcome: "solved", rung: "R0", verdict: "Correct" };
	const call = (id: string, name: string, args: object) => ({ type: "toolCall", id, name, arguments: args });
	const assistant = (...content: object[]) => ({ role: "assistant", content });
	const ack = (toolCallId: string, toolName: string, isError = false) => ({ role: "toolResult", toolCallId, toolName, isError, content: [], details: {} });
	const pose = (id: string) => call(id, "problem", { statement: "Task " + id, modelSolution: "Key " + id });
	const answer = (id: string) => ({ role: "custom", customType: "practice-thinking", details: { problemCallId: id, text: "Answer " + id } });
	for (const variant of ["rejected", "missing", "sequential", "reversed", "rejected-next", "missing-next", "double-next"]) {
		const chat = stores.chatStore.createChat("Attempts", "practice");
		const help = variant === "rejected" || variant === "missing";
		const close = ack("first", "conclude"), next = ack("B", "problem", variant === "rejected-next");
		const messages = [
			assistant(pose("A")), ack("A", "problem"),
			...(help ? [assistant({ type: "text", text: "Key A" }, call("bad", "conclude", { outcome: "dismissed" })),
				...(variant === "rejected" ? [ack("bad", "conclude", true)] : [])] : []),
			answer("A"),
			assistant(call("first", "conclude", solved), ...(help ? [] : [pose("B")]), ...(variant === "double-next" ? [pose("C")] : [])),
			...(help || variant === "missing-next" ? [close] : variant === "reversed" ? [next, close] : [close, next]),
			...(variant === "double-next" ? [ack("C", "problem")] : []),
			answer("B"), assistant(call("second", "conclude", solved)), ack("second", "conclude"),
		];
		stores.chatStore.saveMessages(chat.id, messages.map((m, i) => ({ ...m, id: String(i), timestamp: Date.now() + i })) as unknown as ChatRecord["messages"]);
		recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
		for (const [id, label] of [["first", "A"], ["second", "B"]] as const) {
			const entry = stores.learnerStore.readEvidence().find(e => e.chatId === chat.id && e.toolCallId === id)!;
			const engine = scriptedToolEngine([{ name: "submit_reevaluation", arguments: { ...solved, missClass: null } }]);
			const stream = engine.streamFn!;
			let prompt = "";
			engine.streamFn = (...args) => { prompt = JSON.stringify(args[1]); return stream(...args); };
			const recheck = () => adjustEvidenceEntry(entry.id, { action: "re_evaluate", reasonCategory: "other", engine });
			if (variant === "reversed" || (label === "B" && variant !== "sequential")) {
				assert.equal(entry.learnerAnswerSummary, undefined);
				await assert.rejects(recheck(), /cannot reconstruct/i);
				assert.equal(prompt, "");
				assert.deepEqual(stores.learnerStore.getEvidence(entry.id), entry);
				continue;
			}
			assert.equal(entry.promptSummary, "Task " + label, variant);
			assert.equal(entry.learnerAnswerSummary, "Answer " + label);
			assert.equal(entry.original.rung, help ? "R5" : "R0", variant);
			const updated = await recheck();
			for (const field of ["Task", "Key", "Answer"]) {
				assert.ok(prompt.includes(field + " " + label));
				assert.ok(!prompt.includes(field + (label === "A" ? " B" : " A")));
			}
			if (help) {
				assert.match(prompt, /originalHintHistory/);
				assert.equal(effectiveAssessmentOf(updated!).assessment.rung, "R5");
			}
		}
	}
});

it("rejects ambiguous plugin questions and results outside their own batch before grading", async () => {
	const { adjustEvidenceEntry, recordTurnEvidence } = await import("../src/server/learner-memory.ts");
	const { stores } = await import("../src/server/stores.ts");
	const question = (id: string) => ({ id, role: "assistant", content: [
		{ type: "toolCall", id: "q", name: "coding_question", arguments: { question: id, payload: { modelSolution: "key " + id } } },
	] });
	const answer = (id: string) => ({ id, role: "toolResult", toolCallId: "q", toolName: "coding_question",
		details: { kind: "plugin-question", answer: "answer " + id }, content: [], isError: false });
	for (const messages of [
		[question("A"), { ...answer("a"), details: { ...answer("a").details, questionId: "foreign", pluginId: "fixture",
			typeId: "code", contractVersion: 1, answeredAt: new Date().toISOString(), grading: { result: { status: "passed" } } } }],
		[question("A"), answer("a"), question("B"), answer("b")],
		[question("A"), answer("a"), answer("b")],
		[question("A"), answer("a"), { id: "other", role: "assistant", content: [] }, answer("b")],
		[question("A"), { id: "other", role: "assistant", content: [] }, answer("b")],
		[question("A"), { ...answer("a"), toolName: "other" }],
		[question("A"), { ...answer("a"), lhQuestionOccurrence: { messageId: "B", contentIndex: 0, toolCallId: "q", toolName: "coding_question" } }],
	]) {
		const chat = stores.chatStore.createChat("Coding");
		stores.chatStore.saveMessages(chat.id, messages.map((m, i) => ({ ...m, timestamp: Date.now() + i })) as unknown as ChatRecord["messages"]);
		recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
		const entry = stores.learnerStore.readEvidence().find(e => e.chatId === chat.id)!;
		assert.deepEqual(entry.competencyIds, []);
		assert.equal(entry.original.outcome, "ungraded");
		assert.equal(entry.learnerAnswerSummary, undefined);
		const engine = scriptedToolEngine([]);
		let called = false;
		engine.streamFn = () => { called = true; throw new Error("unexpected model call"); };
		await assert.rejects(adjustEvidenceEntry(entry.id, { action: "re_evaluate", reasonCategory: "other", engine }), /cannot reconstruct/i);
		assert.equal(called, false);
		assert.deepEqual(stores.learnerStore.getEvidence(entry.id), entry);
	}
});

it("keeps a newer learner correction when a slow model finishes", async () => {
	const { adjustEvidenceEntry, recordTurnEvidence } = await import("../src/server/learner-memory.ts");
	const { stores } = await import("../src/server/stores.ts");
	const chat = stores.chatStore.createChat("Late grade");
	stores.chatStore.saveMessages(chat.id, [
		{ id: "pose", role: "assistant", timestamp: Date.now(), content: [
			{ type: "toolCall", id: "question", name: "explain", arguments: { question: "Why?" } },
		] },
		{ id: "answer", role: "toolResult", toolCallId: "question", toolName: "explain", timestamp: Date.now(),
			content: [], isError: false, details: { kind: "explain", text: "A" } },
	] as ChatRecord["messages"]);
	recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
	const entry = stores.learnerStore.readEvidence().find(e => e.chatId === chat.id)!;
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const engine = scriptedToolEngine([{name:"submit_reevaluation", arguments:{
		outcome:"solved", rung:"R0", missClass:null, verdict:"Too late",
	}}], () => { started.resolve(); return release.promise; });
	const late = adjustEvidenceEntry(entry.id,{action:"re_evaluate",reasonCategory:"other",engine});
	await Promise.race([started.promise,late]);
	try {
		await adjustEvidenceEntry(entry.id,{action:"exclude",reasonCategory:"typo"});
	} finally { release.resolve(); }
	await assert.rejects(late,/changed during re-evaluation/);
	assert.deepEqual(stores.learnerStore.getEvidence(entry.id)!.adjustments.map(a=>a.action),["exclude"]);
});

it("rolls inferred chat, evidence and watchpoint back together, then retries once", async () => {
	const { inferSessionMetadata } = await import("../src/server/session-metadata.ts");
	const { recordTurnEvidence } = await import("../src/server/learner-memory.ts");
	const { stores } = await import("../src/server/stores.ts");
	const chat = stores.chatStore.createChat("Untitled session","practice",undefined,true);
	const opening = newUserMessage("Help me balance equations.");
	stores.chatStore.saveMessages(chat.id,[opening,{
		id:"reaction",role:"assistant",timestamp:Date.now(),api:"openai-responses",provider:"mock",model:"fixture",stopReason:"toolUse",
		usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},
		content:[
			{type:"toolCall",id:"p",name:"problem",arguments:{statement:"Balance H2 + O2"}},
			{type:"toolCall",id:"c",name:"conclude",arguments:{outcome:"surrendered",rung:"R2"}},
		],
	}, ...["problem","conclude"].map((toolName,i) => ({
		id: toolName+"-ack", role: "toolResult" as const, toolName, toolCallId: i ? "c" : "p", isError: false, content: [], timestamp: Date.now(),
	}))]);
	const read = () => stores.chatStore.getChat(chat.id)!;
	recordTurnEvidence(read());
	const ev = () => stores.learnerStore.readEvidence().find(e=>e.chatId===chat.id)!;
	const wp = () => stores.learnerStore.listWatchpoints().find(w=>w.evidenceIds.includes(ev().id))!;
	const original = ev();
	const run = () => inferSessionMetadata(stores.chatStore,read(),()=>scriptedToolEngine([
		{name:"submit_session_metadata",arguments:{title:"Balancing equations",topic:"Chemical equations"}},
	]),{id:"rebind:"+chat.id,messageId:opening.id});
	const save = stores.learnerStore.saveWatchpoints;
	stores.learnerStore.saveWatchpoints = () => {throw Error("interrupt rebind");};
	try { await assert.rejects(run,/interrupt rebind/); }
	finally { stores.learnerStore.saveWatchpoints = save; }
	closeAllAppDbs();
	assert.equal(read().title,chat.title);
	assert.equal(read().learningContext?.topic,undefined);
	assert.deepEqual(ev(),original);
	assert.deepEqual(wp().competencyIds,original.competencyIds);
	await run();
	closeAllAppDbs();
	assert.equal(read().learningContext?.topic,"Chemical equations");
	assert.equal(ev().topic,"Chemical equations");
	assert.deepEqual(wp().competencyIds,ev().competencyIds);
	assert.equal(wp().status,"active");
});

it("preserves independent skill B when re-evaluating an answer with card help only for A", async () => {
	const { ensureCompetency, recordTurnEvidence, adjustEvidenceEntry, getLearnerMemorySnapshot } = await import("../src/server/learner-memory.ts");
	const { stores } = await import("../src/server/stores.ts");
	const { openStore } = await import("../plugins/flashcards/src/store.cjs");
	const ids = ["Salt", "Water"].map(topic => ensureCompetency({ subject: "Mixed", topic, title: topic }).id);
	const now = Date.now(), at = new Date(now - 1000).toISOString();
	openStore(path.join(isolatedDataDir, "core-plugin-data/flashcards")).change((s: {solutionReveals: unknown[]}) => {
		s.solutionReveals = [{ competencyId: ids[0], at: now - 1 }];
	});
	const points: Watchpoint[] = ids.map(id => ({ id: "wp_" + id, subject: "Mixed", topic: "Chemistry",
		competencyIds: [id], title: "Check", pattern: "Mistake", status: "active", missClass: "execution",
		source: "manual", evidenceIds: [], createdAt: at, updatedAt: at }));
	stores.learnerStore.saveWatchpoints([...stores.learnerStore.listWatchpoints(), ...points]);
	const chat = stores.chatStore.createChat("Mixed", "practice", { subject: "Mixed", competencyIds: ids });
	const solved = { outcome: "solved", rung: "R0", verdict: "Correct", missClass: null };
	stores.chatStore.saveMessages(chat.id, [
		{ role: "assistant", id: "pose", content: [{ type: "toolCall", id: "p", name: "problem", arguments: { statement: "Dissolve?", target: ids, modelSolution: "Yes" } }] },
		{ role: "toolResult", id: "ack", toolName: "problem", toolCallId: "p", details: {}, content: [] },
		{ role: "custom", id: "a", customType: "practice-thinking", details: { problemCallId: "p", text: "Yes" } },
		{ role: "assistant", id: "end", content: [{ type: "toolCall", id: "c", name: "conclude", arguments: solved }] },
		{ role: "toolResult", id: "ack2", toolName: "conclude", toolCallId: "c", details: {}, content: [] },
	].map(m => ({ ...m, timestamp: now })) as ChatRecord["messages"]);
	recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
	const entry = stores.learnerStore.readEvidence().find(e => e.chatId === chat.id)!;
	assert.deepEqual(entry.cardAssistedCompetencyIds, [ids[0]]);
	await adjustEvidenceEntry(entry.id, { action: "re_evaluate", reasonCategory: "other",
		engine: scriptedToolEngine([{ name: "submit_reevaluation", arguments: solved }]) });
	closeAllAppDbs();
	const memory = getLearnerMemorySnapshot();
	assert.deepEqual(ids.map(id => memory.competencies.find(c => c.id === id)?.state.independentProofCount), [0,1]);
	assert.deepEqual(points.map(p => stores.learnerStore.listWatchpoints().find(w => w.id === p.id)?.status), ["active","resolved"]);
});
