/**
 * M3 6-Dimension Exam Preparation / Readiness Engine (Zone-3 pure, browser-safe).
 *
 * Explicitly avoids a deceptive single percentage. Surfaces six transparent dimensions
 * including Evidence Confidence so low-evidence coverage is always communicated honestly.
 */

import type { MockExamSimulation } from "../contracts/exam-sim.ts";
import type { ExamReadinessBreakdown, LearningGoal, ReadinessConfidence } from "../contracts/goals.ts";
import type { CompetencyDerivedState, DueState, EvidenceEntry, MasteryStatus, Watchpoint } from "../contracts/learner.ts";
import { isEvidenceExcluded } from "../contracts/learner.ts";
import { resolveCanonicalCompetencyId } from "../learner/status.ts";
import { nodeMasteryStatus, pickNextRoadmapNode } from "./dag.ts";

const DAY_MS = 86_400_000;

/** UTC is only a scale for subtracting civil dates, including 23/25-hour days. */
export function examDayKey(now = new Date(), offsetMinutes = now.getTimezoneOffset()): string {
	return new Date(now.getTime() - offsetMinutes * 60_000).toISOString().slice(0, 10);
}

export function daysUntilDate(isoDate: string | undefined, now: Date | string = new Date()): number | null {
	if (!isoDate) return null;
	const today = typeof now === "string" ? now : examDayKey(now);
	const days = (Date.parse(`${isoDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS;
	return Number.isFinite(days) ? days : null;
}

export function topicDueState(state: ReturnType<typeof nodeMasteryStatus>): DueState {
	return state.dueBlindRetest ? "blind_retest_due" : state.dueRefresh ? "refresh_due" : "none";
}

export function topicAction(mode: NonNullable<ExamReadinessBreakdown["nextRecommendedMode"]>, canResume = false) {
	const labels = {
		teach: canResume ? "Continue Learning" : "Learn Topic",
		practice: "Refresh Topic",
		blind_retest: "Check Without Hints",
		refresh_check: "Quick Review",
	};
	return { mode, label: labels[mode] };
}

export function recommendedActionForTopic(status: MasteryStatus, dueState: DueState, canResume = false) {
	if (dueState === "blind_retest_due") return topicAction("blind_retest");
	if (dueState === "refresh_due") return topicAction("refresh_check");
	if (status === "untested") return topicAction("teach", canResume);
	if (status === "consolidated") return topicAction("practice");
	return topicAction("blind_retest");
}

export function computeExamReadiness(params: {
	goal: LearningGoal;
	stateByCompetencyId: ReadonlyMap<string, CompetencyDerivedState>;
	watchpoints: readonly Watchpoint[];
	evidence: readonly EvidenceEntry[];
	examSims: readonly MockExamSimulation[];
	canonicalIdMap?: ReadonlyMap<string, string>;
	now?: Date | string;
}): ExamReadinessBreakdown {
	const { goal, stateByCompetencyId, watchpoints, evidence, examSims, canonicalIdMap } = params;
	const now = params.now ?? new Date();
	const requiredNodes = goal.nodes.filter((n) => !n.optional);
	const scopeNodes = requiredNodes.length > 0 ? requiredNodes : goal.nodes;

	const statusCounts: Record<MasteryStatus, number> = {
		untested: 0,
		watchpoint: 0,
		with_hints: 0,
		provisional_independent: 0,
		consolidated: 0,
	};

	const untestedTitles: string[] = [];
	let dueBlindRetests = 0;
	let dueRefreshChecks = 0;
	let upToDate = 0;

	const goalCompIds = new Set<string>();
	for (const node of scopeNodes) {
		for (const cid of node.competencyIds) goalCompIds.add(resolveCanonicalCompetencyId(cid, canonicalIdMap));
		const st = nodeMasteryStatus(node, stateByCompetencyId, canonicalIdMap);
		statusCounts[st.status]++;
		if (st.status === "untested") untestedTitles.push(node.title);
		if (st.dueBlindRetest) dueBlindRetests++;
		else if (st.dueRefresh) dueRefreshChecks++;
		else if (st.status === "provisional_independent" || st.status === "consolidated") upToDate++;
	}

	const tested = scopeNodes.length - statusCounts.untested;

	// Dimension 3: Active Watchpoints (Topics to Improve) — scoped strictly to THIS goal's competencies when linked
	const activeWps = watchpoints.filter(
		(w) =>
			w.status === "active" &&
			(goalCompIds.size > 0
				? w.competencyIds.some((id) => goalCompIds.has(resolveCanonicalCompetencyId(id, canonicalIdMap)))
				: goal.nodes.length === 0 && w.subject.toLowerCase() === goal.subject.toLowerCase()),
	);

	// Dimension 5: Exam Simulation Proof
	const completedSims = examSims
		.filter((s) => s.goalId === goal.id && s.status === "graded" && s.grading)
		.sort((a, b) => Date.parse(b.grading!.gradedAt) - Date.parse(a.grading!.gradedAt));
	const latestSim = completedSims[0];
	const latestNeedsReviewCount = latestSim?.grading?.needsReviewCount ?? 0;

	// Dimension 6: Evidence Confidence
	const activeGoalEvidence = evidence.filter(
		(e) =>
			!isEvidenceExcluded(e) &&
			(e.goalId === goal.id ||
				e.competencyIds.some((id) => goalCompIds.has(resolveCanonicalCompetencyId(id, canonicalIdMap)))),
	);
	let independentProofs = 0;
	for (const cid of goalCompIds) {
		independentProofs += stateByCompetencyId.get(cid)?.independentProofCount ?? 0;
	}

	const coverageRatio = scopeNodes.length > 0 ? tested / scopeNodes.length : 0;
	let confidenceLevel: ReadinessConfidence;
	let confidenceReason: string;
	if (scopeNodes.length === 0 || activeGoalEvidence.length < 3 || coverageRatio < 0.3) {
		confidenceLevel = "low";
		confidenceReason =
			scopeNodes.length === 0
				? "Create your study plan first so progress can be tracked."
				: `Only ${tested} of ${scopeNodes.length} core topics have been checked so far.`;
	} else if (coverageRatio < 0.75 || independentProofs < Math.max(2, Math.ceil(scopeNodes.length * 0.5))) {
		confidenceLevel = "moderate";
		confidenceReason = `${tested} of ${scopeNodes.length} topics checked; more unassisted practice will make this picture stronger.`;
	} else {
		confidenceLevel = "strong";
		confidenceReason = `Based on ${activeGoalEvidence.length} learning checks across ${tested} of ${scopeNodes.length} topics.`;
	}

	const nextPick = pickNextRoadmapNode(goal, stateByCompetencyId, canonicalIdMap);
	const nextNodeObj = nextPick.nodeId ? goal.nodes.find((n) => n.id === nextPick.nodeId) : null;
	const nextNodeState = nextNodeObj ? nodeMasteryStatus(nextNodeObj, stateByCompetencyId, canonicalIdMap) : null;
	const nextRecommendedMode = nextNodeState
		? recommendedActionForTopic(nextNodeState.status, topicDueState(nextNodeState)).mode
		: "teach";

	return {
		goalId: goal.id,
		daysRemaining: goal.kind === "exam" ? daysUntilDate(goal.examDate, now) : null,
		dimensions: {
			scopeCoverage: {
				tested,
				total: scopeNodes.length,
				untestedTitles: untestedTitles.slice(0, 6),
			},
			independentMastery: {
				consolidated: statusCounts.consolidated,
				provisional: statusCounts.provisional_independent,
				withHints: statusCounts.with_hints,
				watchpoint: statusCounts.watchpoint,
				untested: statusCounts.untested,
				total: scopeNodes.length,
			},
			activeWatchpoints: {
				count: activeWps.length,
				criticalTitles: activeWps.slice(0, 5).map((w) => w.title),
			},
			retentionHealth: {
				dueBlindRetests,
				dueRefreshChecks,
				upToDate,
			},
			examSimulationProof: {
				completedCount: completedSims.length,
				latestScoreRatio: latestSim?.grading ? latestSim.grading.provisionalRatio : null,
				lastSimAt: latestSim?.grading ? latestSim.grading.gradedAt : null,
				latestNeedsReviewCount,
			},
			evidenceConfidence: {
				level: confidenceLevel,
				totalEvidenceCount: activeGoalEvidence.length,
				independentProofs,
				reason: confidenceReason,
			},
		},
		statusCounts,
		dueCounts: {
			blindRetest: dueBlindRetests,
			refresh: dueRefreshChecks,
		},
		nextRecommendedNodeId: nextPick.nodeId,
		nextRecommendedReason: nextPick.reason,
		nextRecommendedMode,
	};
}
