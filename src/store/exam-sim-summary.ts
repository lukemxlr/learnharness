/**
 * Shared Mock Exam Simulation summary projection (M5 / T10).
 *
 * The JSON adapter computes this projection on read; the SQLite adapter stores
 * it in `exam_simulations.summary_json` for O(1) listings. Both adapters MUST
 * use this module so the formula has exactly one home.
 *
 * `EXAM_SIM_SUMMARY_PROJECTION_VERSION` is persisted in SQLite `schema_meta`
 * under `EXAM_SIM_SUMMARY_PROJECTION_META_KEY`. A stored summary is only
 * trusted while that marker equals the current version; after a formula change
 * the SQLite reader rebuilds every summary from `payload_json` and persists it.
 */

import type { MockExamSimulation, MockExamSimulationSummary } from "../core/contracts/exam-sim.ts";
import { taskHasUnresolvedGoodNotesPages } from "../core/exams-sim/scoring.ts";

/** Bump whenever the projection below changes shape or semantics. */
export const EXAM_SIM_SUMMARY_PROJECTION_VERSION = 1;

/** `schema_meta` key holding the projection version last applied to stored rows. */
export const EXAM_SIM_SUMMARY_PROJECTION_META_KEY = "exam_sim_summary_projection_version";

export function effectiveNeedsReviewCount(sim: MockExamSimulation): number {
	if (!sim.grading) return 0;
	let count = 0;
	for (const task of sim.tasks) {
		const result = sim.grading.taskResults.find((tr) => tr.taskId === task.id);
		if (!result) continue;
		if (result.needsReview || (typeof result.overridePoints !== "number" && taskHasUnresolvedGoodNotesPages(sim, task.id))) {
			count++;
		}
	}
	return count;
}

export function toExamSimulationSummary(sim: MockExamSimulation): MockExamSimulationSummary {
	return {
		id: sim.id,
		title: sim.title,
		subject: sim.subject,
		...(sim.goalId ? { goalId: sim.goalId } : {}),
		status: sim.status,
		taskCount: sim.tasks.length,
		totalPoints: sim.tasks.reduce((sum, task) => sum + (task.maxPoints || 0), 0),
		durationMinutes: sim.durationMinutes,
		scoreRatio: sim.grading ? sim.grading.provisionalRatio : null,
		needsReviewCount: effectiveNeedsReviewCount(sim),
		committedToMemory: Boolean(sim.grading?.committedToMemoryAt),
		createdAt: sim.createdAt,
		updatedAt: sim.updatedAt,
		...(sim.submittedAt ? { submittedAt: sim.submittedAt } : {}),
	};
}
