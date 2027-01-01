import assert from "node:assert/strict";
import { it } from "node:test";
import {
	DEFAULT_TIME_BUDGET_MINUTES,
	DIRECT_TIME_BUDGETS,
	MAX_TIME_BUDGET_MINUTES,
	MORE_TIME_BUDGETS,
	parseTimeBudget,
	timeBudgetKey,
	type FlashcardsDueSummary,
} from "../src/core/contracts/activity.ts";
import type { GoalWithReadiness, LearningGoal } from "../src/core/contracts/goals.ts";
import type { CompetencyDerivedState, CompetencyRecord } from "../src/core/contracts/learner.ts";
import { computeExamReadiness } from "../src/core/goals/readiness.ts";
import {
	buildRecommendationSnapshot,
	buildRecommendationsByBudget,
	buildRecommendationsForBudget,
	type RecommendationInput,
} from "../src/core/learner/recommendations.ts";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const NO_FLASHCARDS: FlashcardsDueSummary = {
	available: false,
	enabled: false,
	dueNow: 0,
	overdueCount: 0,
	totalCards: 0,
	decks: [],
};

function goalWithReadiness(id: string, estimatedMinutes: number, examDate: string | null = null): GoalWithReadiness {
	const goal: LearningGoal = {
		id,
		kind: examDate ? "exam" : "learning_goal",
		title: `Goal ${id}`,
		subject: "Math",
		status: "active",
		...(examDate ? { examDate } : {}),
		materials: [],
		libraryRefs: [],
		scopeContract: { summary: "", includedTopics: [], excludedTopics: [], permittedAids: [], sourceAnchors: [] },
		modules: [{ id: `module_${id}`, title: "Module", order: 1 }],
		nodes: [{
			id: `node_${id}`,
			moduleId: `module_${id}`,
			title: `Topic ${id}`,
			description: "",
			operators: [],
			prerequisites: [],
			competencyIds: [`comp_${id}`],
			estimatedMinutes,
		}],
		architectRounds: [],
		advisoryPivots: [],
		linkedSessionIds: [],
		linkedExamSimIds: [],
		createdAt: "2026-11-20T10:00:00.000Z",
		updatedAt: "2026-11-25T10:00:00.000Z",
	};
	return {
		goal,
		readiness: computeExamReadiness({
			goal,
			stateByCompetencyId: new Map(),
			watchpoints: [],
			evidence: [],
			examSims: [],
			canonicalIdMap: new Map(),
			now: NOW,
		}),
	};
}

function dueCompetency(id: string, dueState: "blind_retest_due" | "refresh_due"): CompetencyRecord & { state: CompetencyDerivedState } {
	return {
		id,
		subject: "Math",
		topic: "Area",
		title: "Area",
		aliases: [],
		goalIds: [],
		roadmapNodeIds: [],
		createdAt: "2026-11-20T10:00:00.000Z",
		updatedAt: "2026-11-20T10:00:00.000Z",
		state: {
			competencyId: id,
			masteryStatus: "consolidated",
			dueState,
			independentProofCount: 1,
			totalEvidenceCount: 2,
			excludedEvidenceCount: 0,
			activeWatchpointCount: 0,
			explanation: "Synthetic due state for budget tests.",
		},
	};
}

function ids(actions: ReadonlyArray<{ id: string }>): string[] {
	return actions.map(action => action.id);
}

it("offers 10/25/45 directly, 60/90 under More, accepts custom durations and unlimited, and preselects 25", () => {
	assert.deepEqual([...DIRECT_TIME_BUDGETS], [10, 25, 45]);
	assert.deepEqual([...MORE_TIME_BUDGETS], [60, 90]);
	assert.equal(DEFAULT_TIME_BUDGET_MINUTES, 25);
	assert.equal(MAX_TIME_BUDGET_MINUTES, 1440);
	for (const [raw, expected] of [
		["10", 10], ["25", 25], ["45", 45], ["60", 60], ["90", 90], ["37", 37], ["1440", 1440], ["unlimited", "unlimited"],
	] as const) {
		assert.equal(parseTimeBudget(raw), expected);
	}
	for (const raw of ["", "0", "-5", "1.5", "1441", "999999", "none", "abc", null, undefined]) {
		assert.equal(parseTimeBudget(raw), undefined, `rejects ${String(raw)}`);
	}
	assert.equal(timeBudgetKey(37), "37");
	assert.equal(timeBudgetKey("unlimited"), "unlimited");
});

it("preserves existing priorities and computes 60, 90, custom and unlimited budgets", () => {
	const nearLong = goalWithReadiness("near", 50, "2026-12-02");
	const laterShort = goalWithReadiness("later", 20);
	const input: RecommendationInput = {
		competencies: [],
		watchpoints: [],
		goals: [nearLong, laterShort],
		flashcards: NO_FLASHCARDS,
	};
	const all = buildRecommendationsByBudget(input);
	assert.deepEqual(Object.keys(all), ["10", "25", "45", "60", "90", "unlimited"]);
	assert.deepEqual(ids(all["10"]), ["starter:practice", "roadmap_node:later:node_later", "roadmap_node:near:node_near"]);
	assert.deepEqual(ids(all["25"]), ["roadmap_node:later:node_later"]);
	assert.deepEqual(ids(all["45"]), ["roadmap_node:later:node_later"]);
	assert.equal(all["60"][0]?.id, "roadmap_node:near:node_near");
	assert.equal(all["90"][0]?.id, "roadmap_node:near:node_near");
	assert.equal(all["unlimited"][0]?.id, "roadmap_node:near:node_near");
	assert.equal(all["60"][0]?.estimatedMinutes, 50);
	// Without a time limit, pedagogical priority wins even when a shorter action fits.
	assert.ok(all["25"].every(action => action.estimatedMinutes <= 25));
	assert.equal(all["unlimited"][0]?.estimatedMinutes, 50);
	assert.deepEqual(ids(buildRecommendationsForBudget(input, "unlimited")), ids(all["unlimited"]));
});

it("evaluates the actual custom duration instead of rounding to a preset", () => {
	const input: RecommendationInput = {
		competencies: [],
		watchpoints: [],
		goals: [goalWithReadiness("g35", 35), goalWithReadiness("g40", 40)],
		flashcards: NO_FLASHCARDS,
	};
	const custom = buildRecommendationsByBudget(input, 37);
	assert.deepEqual(Object.keys(custom).sort(), ["10", "25", "37", "45", "60", "90", "unlimited"]);
	assert.deepEqual(ids(custom["37"]!), ["roadmap_node:g35:node_g35"]);
	assert.deepEqual(ids(custom["45"]), ["roadmap_node:g35:node_g35", "roadmap_node:g40:node_g40"]);
	assert.equal(custom["37"]![0]?.estimatedMinutes, 35);
	assert.deepEqual(ids(buildRecommendationsForBudget(input, 37)), ids(custom["37"]!));
	const viaInput = buildRecommendationSnapshot({ ...input, budget: 37 });
	assert.deepEqual(ids(viaInput.recommendations["37"]!), ids(custom["37"]!));
	const viaArgument = buildRecommendationSnapshot(input, 37);
	assert.deepEqual(ids(viaArgument.recommendations["37"]!), ids(custom["37"]!));
});

it("marks too-short budgets honestly and never invents a shorter duration", () => {
	const input: RecommendationInput = {
		competencies: [],
		watchpoints: [],
		goals: [goalWithReadiness("long", 50), goalWithReadiness("short", 20)],
		flashcards: NO_FLASHCARDS,
	};
	const impossible = buildRecommendationsForBudget(input, 5);
	assert.deepEqual(ids(impossible), ["roadmap_node:short:node_short", "roadmap_node:long:node_long"]);
	assert.deepEqual(impossible.map(action => action.estimatedMinutes), [20, 50]);
	assert.ok(impossible.every(action => action.estimatedMinutes > 5));
	assert.deepEqual(ids(buildRecommendationsByBudget(input, 5)["5"]!), ids(impossible));
	const withWarmup = buildRecommendationsForBudget(input, 15);
	assert.deepEqual(ids(withWarmup), [
		"starter:practice",
		"roadmap_node:short:node_short",
		"roadmap_node:long:node_long",
	]);
	assert.deepEqual(withWarmup.map(action => action.estimatedMinutes), [10, 20, 50]);
	// The offered estimates stay identical to those computed for unlimited time.
	const unlimited = new Map(buildRecommendationsForBudget(input, "unlimited").map(action => [action.id, action.estimatedMinutes]));
	for (const action of [...impossible, ...withWarmup]) {
		assert.equal(action.estimatedMinutes, action.id === "starter:practice" ? 10 : unlimited.get(action.id));
	}
});

it("keeps a due independent check ahead of solution-revealing flashcards on every budget", () => {
	for (const [dueState, expectedKind] of [
		["blind_retest_due", "blind_retest"],
		["refresh_due", "refresh_check"],
	] as const) {
		const comp = dueCompetency("comp_area", dueState);
		const input: RecommendationInput = {
			competencies: [comp],
			watchpoints: [],
			goals: [],
			flashcards: {
				available: true,
				enabled: true,
				dueNow: 8,
				overdueCount: 0,
				totalCards: 8,
				decks: [],
				solutionCompetencyIds: [comp.id],
			},
		};
		for (const budget of [10, 25, 45, 60, 90, "unlimited", 37] as const) {
			const actions = buildRecommendationsForBudget(input, budget);
			assert.equal(actions[0]?.kind, expectedKind, `budget ${budget} starts with the due check`);
			assert.ok(actions.some(action => action.kind === "flashcards"), `budget ${budget} still lists cards after the check`);
			assert.ok(actions.findIndex(action => action.kind === "flashcards") > 0);
		}
		// Budget 5 fits the 5-minute revealing card but not the 10-minute check.
		const short = buildRecommendationsForBudget(input, 5);
		assert.equal(short[0]?.kind, expectedKind);
		assert.equal(short[0]?.estimatedMinutes, 10);
		assert.equal(short[1]?.kind, "flashcards");
		assert.equal(short[1]?.estimatedMinutes, 5);
		assert.deepEqual(short.map(action => action.estimatedMinutes), [10, 5]);
		// Deferring the check keeps it hidden and does not resurrect it at another budget.
		const skippedCheck = new Set([`${expectedKind}:${comp.id}`]);
		for (const budget of [5, 25, 60, "unlimited", 37] as const) {
			const deferred = buildRecommendationsForBudget({ ...input, skippedIds: skippedCheck }, budget);
			assert.ok(deferred.every(action => action.kind !== expectedKind));
			assert.equal(deferred[0]?.kind, "flashcards");
		}
	}
});

it("does not show a deferred action again at another budget", () => {
	const input: RecommendationInput = {
		competencies: [],
		watchpoints: [],
		goals: [goalWithReadiness("g35", 35), goalWithReadiness("g40", 40)],
		flashcards: NO_FLASHCARDS,
		skippedIds: new Set(["roadmap_node:g35:node_g35"]),
	};
	for (const budget of [10, 25, 45, 60, 90, "unlimited", 37] as const) {
		const actions = buildRecommendationsForBudget(input, budget);
		assert.ok(!ids(actions).includes("roadmap_node:g35:node_g35"), `budget ${budget} hides the deferred action`);
	}
	assert.deepEqual(ids(buildRecommendationsForBudget(input, "unlimited")), ["roadmap_node:g40:node_g40"]);
	// A deferred fallback warm-up must not be injected again either.
	const longOnly: RecommendationInput = {
		competencies: [],
		watchpoints: [],
		goals: [goalWithReadiness("g50", 50)],
		flashcards: NO_FLASHCARDS,
	};
	assert.equal(buildRecommendationsForBudget(longOnly, 10)[0]?.id, "starter:practice");
	for (const budget of [10, 25, 45, 60, 90, "unlimited", 37] as const) {
		const actions = buildRecommendationsForBudget({
			...longOnly,
			skippedIds: new Set(["starter:practice"]),
		}, budget);
		assert.ok(!ids(actions).includes("starter:practice"), `budget ${budget} keeps the warm-up deferred`);
	}
});
