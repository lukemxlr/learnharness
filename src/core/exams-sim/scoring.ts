/**
 * M5 Exam Mode Pure Scoring & Evidence Projection (Zone-3 pure, browser-safe).
 */

import {
	isGoodNotesPageConfirmedBlankForTask,
	isGoodNotesPageUnresolvedExclusion,
	type CriterionGradeResult,
	type ExamGradingResult,
	type ExamTask,
	type ExamTaskGradeResult,
	type GradedGoodNotesPageStatus,
	type MockExamSimulation,
	type PendingMemorySyncItem,
	type UnrecoverableMemorySyncError,
} from "../contracts/exam-sim.ts";
import type { EvidenceEntry, EvidenceOutcome, MissClass } from "../contracts/learner.ts";
import { detectContentLanguage } from "../language.ts";
import { randomUuid } from "../uuid.ts";

export function clampPoints(value: number, maxPoints: number): number {
	if (!Number.isFinite(value)) return 0;
	const rounded = Math.round(value * 2) / 2; // half-point granularity
	return Math.max(0, Math.min(maxPoints, rounded));
}

export function effectiveTaskPoints(taskResult: ExamTaskGradeResult): number {
	const raw = typeof taskResult.overridePoints === "number" ? taskResult.overridePoints : taskResult.awardedPoints;
	return clampPoints(raw, taskResult.maxPoints);
}

/** Recomputes totals & provisional ratio after grading, clarification, or score adjustment. */
export function recalculateExamGrading(
	tasks: readonly ExamTask[],
	taskResults: readonly ExamTaskGradeResult[],
	meta: {
		gradedAt: string;
		model: string;
		overallFeedback: string;
		committedToMemoryAt?: string;
		committedEvidenceIds?: string[];
		memorySyncPending?: boolean;
		pendingMemorySyncs?: PendingMemorySyncItem[];
		unrecoverableMemorySyncErrors?: UnrecoverableMemorySyncError[];
		syncSequence?: number;
		lastSyncedSequenceByTask?: Record<string, number>;
		gradedPageStates?: Record<number, GradedGoodNotesPageStatus>;
		gradedTaskPageStates?: Record<string, Record<number, GradedGoodNotesPageStatus>>;
		replacedGoodNotesPages?: Record<string, Record<number, string>>;
	},
): ExamGradingResult {
	const byTask = new Map(taskResults.map((r) => [r.taskId, r]));
	const normalized: ExamTaskGradeResult[] = tasks.map((task) => {
		const existing = byTask.get(task.id);
		if (!existing) {
			return {
				taskId: task.id,
				maxPoints: task.maxPoints,
				awardedPoints: 0,
				errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: task.maxPoints },
				needsReview: true,
				uncertaintyReason: "No grading output returned for this task.",
				criteria: (task.hiddenRubric ?? []).map((c): CriterionGradeResult => ({
					criterionId: c.id,
					description: c.description,
					maxPoints: c.maxPoints,
					awardedPoints: 0,
					status: "missing",
					feedback: "Not graded yet.",
				})),
				summaryFeedback: "This task needs manual review.",
				missClass: "structural",
				clarifications: [],
			};
		}
		const criteria = existing.criteria.map((c) => ({
			...c,
			awardedPoints: clampPoints(c.awardedPoints, c.maxPoints),
		}));
		const criteriaSum = criteria.reduce((sum, c) => sum + c.awardedPoints, 0);
		const awarded =
			criteria.length > 0
				? clampPoints(criteriaSum, task.maxPoints)
				: clampPoints(existing.awardedPoints, task.maxPoints);
		return {
			...existing,
			maxPoints: task.maxPoints,
			awardedPoints: awarded,
			criteria,
			overridePoints:
				typeof existing.overridePoints === "number"
					? clampPoints(existing.overridePoints, task.maxPoints)
					: undefined,
		};
	});

	const totalMaxPoints = normalized.reduce((sum, r) => sum + r.maxPoints, 0);
	const totalAwardedPoints = normalized.reduce((sum, r) => sum + effectiveTaskPoints(r), 0);
	const provisionalRatio = totalMaxPoints > 0 ? Math.round((totalAwardedPoints / totalMaxPoints) * 1000) / 1000 : 0;
	const needsReviewCount = normalized.filter((r) => r.needsReview).length;

	const hasPendingQueue = Boolean(meta.pendingMemorySyncs && meta.pendingMemorySyncs.length > 0);
	const hasUnrecoverableErrors = Boolean(
		meta.unrecoverableMemorySyncErrors && meta.unrecoverableMemorySyncErrors.length > 0,
	);
	return {
		gradedAt: meta.gradedAt,
		model: meta.model,
		totalMaxPoints,
		totalAwardedPoints,
		provisionalRatio,
		needsReviewCount,
		taskResults: normalized,
		overallFeedback: meta.overallFeedback,
		...(meta.committedToMemoryAt ? { committedToMemoryAt: meta.committedToMemoryAt } : {}),
		...(meta.committedEvidenceIds ? { committedEvidenceIds: meta.committedEvidenceIds } : {}),
		...(meta.memorySyncPending || hasPendingQueue || hasUnrecoverableErrors ? { memorySyncPending: true } : {}),
		...(hasPendingQueue ? { pendingMemorySyncs: meta.pendingMemorySyncs } : {}),
		...(hasUnrecoverableErrors ? { unrecoverableMemorySyncErrors: meta.unrecoverableMemorySyncErrors } : {}),
		...(typeof meta.syncSequence === "number" ? { syncSequence: meta.syncSequence } : {}),
		...(meta.lastSyncedSequenceByTask && Object.keys(meta.lastSyncedSequenceByTask).length > 0
			? { lastSyncedSequenceByTask: meta.lastSyncedSequenceByTask }
			: {}),
		...(meta.gradedPageStates && Object.keys(meta.gradedPageStates).length > 0
			? { gradedPageStates: meta.gradedPageStates }
			: {}),
		...(meta.gradedTaskPageStates && Object.keys(meta.gradedTaskPageStates).length > 0
			? { gradedTaskPageStates: meta.gradedTaskPageStates }
			: {}),
		...(meta.replacedGoodNotesPages && Object.keys(meta.replacedGoodNotesPages).length > 0
			? { replacedGoodNotesPages: meta.replacedGoodNotesPages }
			: {}),
	};
}

/**
 * Generates an accurate overall summary derived directly from current task results
 * after a clarification re-grade or manual score adjustment so resolved tasks are
 * never still warned about in the hero summary.
 */
export function buildUpdatedExamOverallFeedback(
	tasks: readonly ExamTask[],
	taskResults: readonly ExamTaskGradeResult[],
	contextTexts?: readonly (string | undefined | null)[],
): string {
	const lang = detectContentLanguage([
		...(contextTexts ?? []),
		...tasks.map((t) => t.title),
		...taskResults.map((r) => r.summaryFeedback),
	]);
	const byId = new Map(taskResults.map((r) => [r.taskId, r]));
	const strong: string[] = [];
	const review: string[] = [];
	const missed: string[] = [];
	const taskWord = lang === "de" ? "Aufgabe" : "Task";
	for (const task of tasks) {
		const res = byId.get(task.id);
		if (!res) continue;
		const pts = effectiveTaskPoints(res);
		const ratio = task.maxPoints > 0 ? pts / task.maxPoints : 0;
		if (res.needsReview) {
			review.push(`${taskWord} ${task.number} (${task.title})`);
		} else if (ratio >= 0.85) {
			strong.push(`**${task.title}**`);
		} else {
			missed.push(`${taskWord} ${task.number} (${task.title})`);
		}
	}
	const parts: string[] = [];
	if (lang === "de") {
		if (strong.length > 0) {
			parts.push(`Sicher beherrscht: ${strong.join(", ")}.`);
		}
		if (review.length > 0) {
			parts.push(
				`${review.join(", ")} ${review.length === 1 ? "braucht" : "brauchen"} vor dem Abschluss noch eine kurze Prüfung.`,
			);
		}
		if (missed.length > 0) {
			parts.push(`Gezielte Nacharbeit empfohlen für ${missed.join(", ")}.`);
		}
		if (parts.length === 0) {
			return "Alle Klausuraufgaben wurden geprüft und bewertet.";
		}
		return parts.join(" ");
	}
	if (strong.length > 0) {
		parts.push(`Strong command of ${strong.join(", ")}.`);
	}
	if (review.length > 0) {
		parts.push(`${review.join(", ")} still ${review.length === 1 ? "needs" : "need"} a quick check before finalizing.`);
	}
	if (missed.length > 0) {
		parts.push(`Focus follow-up practice on ${missed.join(", ")}.`);
	}
	if (parts.length === 0) {
		return "All exam tasks have been reviewed and scored.";
	}
	return parts.join(" ");
}

/**
 * Shared predicate for whether a graded exam task is verified and below the 85% solved threshold.
 * Used identically by ExamResultsView and server-side exam follow-up launches.
 */
export function isExamTaskMissed(
	sim: MockExamSimulation,
	task: ExamTask,
	result: ExamTaskGradeResult,
): boolean {
	const hasUnresolvedPdf =
		typeof result.overridePoints !== "number" && taskHasUnresolvedGoodNotesPages(sim, task.id);
	if (result.needsReview || hasUnresolvedPdf) return false;
	if (task.maxPoints <= 0) return false;
	return effectiveTaskPoints(result) / task.maxPoints < 0.85;
}

/**
 * True when a task still has any linked GoodNotes page that was missing, failed to render,
 * exceeded the 24-page cap, or was excluded as blank/unreadable without explicit learner confirmation.
 */
export function taskHasUnresolvedGoodNotesPages(sim: MockExamSimulation, taskId: string): boolean {
	const gn = sim.goodNotesUpload;
	if (!gn) return false;
	const taskStates = sim.grading?.gradedTaskPageStates?.[taskId];
	const globalStates = sim.grading?.gradedPageStates;
	for (const p of gn.pages) {
		if (!p.taskIds.includes(taskId)) continue;
		if (isGoodNotesPageConfirmedBlankForTask(p, taskId)) continue;
		const st = taskStates?.[p.page] ?? globalStates?.[p.page];
		if (st === "replaced" || st === "confirmed_blank" || st === "included") continue;
		if (
			st === "missing_file" ||
			st === "raster_failed" ||
			st === "excluded_limit" ||
			st === "excluded_blank" ||
			isGoodNotesPageUnresolvedExclusion(p, taskId)
		) {
			return true;
		}
	}
	return false;
}

/**
 * Converts a graded exam simulation into immutable M1 EvidenceEntry records
 * ONLY when explicitly confirmed by the learner.
 * Every exam task is unassisted (R0); manual learner overrides are stamped with
 * `isManualOverride: true` so they NEVER count toward spaced R0 consolidation proofs.
 */
export function buildEvidenceEntriesFromExamSim(
	sim: MockExamSimulation,
	competencyTitleMap: ReadonlyMap<string, string>,
	nowIso = new Date().toISOString(),
): EvidenceEntry[] {
	if (!sim.grading) return [];
	const entries: EvidenceEntry[] = [];

	for (const task of sim.tasks) {
		const res = sim.grading.taskResults.find((r) => r.taskId === task.id);
		if (!res) continue;
		// Keep flagged / unresolved tasks (or tasks with unresolved excluded/missing GoodNotes pages)
		// OUT of mastery evidence & watchpoints until the student clarifies, confirms blank, or manually adjusts them.
		if (res.needsReview || (typeof res.overridePoints !== "number" && taskHasUnresolvedGoodNotesPages(sim, task.id))) {
			continue;
		}

		const pts = effectiveTaskPoints(res);
		const ratio = task.maxPoints > 0 ? pts / task.maxPoints : 0;
		const outcome: EvidenceOutcome =
			ratio >= 0.85 ? "solved" : ratio >= 0.4 ? "partial" : "incorrect";

		const competencyIds = task.competencyIds.length > 0 ? [...task.competencyIds] : [];
		const hasManualOverride = typeof res.overridePoints === "number";
		const missClass: MissClass | null =
			outcome === "solved"
				? null
				: res.missClass ??
					(res.errorSplit.conceptual >= res.errorSplit.execution &&
					res.errorSplit.conceptual >= res.errorSplit.careless
						? "structural"
						: res.errorSplit.careless > res.errorSplit.execution
							? "careless"
							: "execution");

		const topicLabel =
			competencyIds.length > 0
				? competencyTitleMap.get(competencyIds[0]!) ?? task.title
				: task.title;

		const originalAssessment = {
			outcome:
				(task.maxPoints > 0 ? res.awardedPoints / task.maxPoints : 0) >= 0.85
					? ("solved" as const)
					: (task.maxPoints > 0 ? res.awardedPoints / task.maxPoints : 0) >= 0.4
						? ("partial" as const)
						: ("incorrect" as const),
			rung: "R0" as const,
			missClass,
			score: task.maxPoints > 0 ? Math.round((res.awardedPoints / task.maxPoints) * 1000) / 1000 : 0,
			verdict: res.summaryFeedback,
			gradingMethod: "exam_rubric" as const,
		};

		const entry: EvidenceEntry = {
			id: randomUuid(),
			dedupeKey: `exam-sim:${sim.id}:${task.id}`,
			at: sim.submittedAt ?? nowIso,
			sourceKind: "exam_sim",
			examSimId: sim.id,
			examTaskId: task.id,
			goalId: sim.goalId,
			roadmapNodeId: task.roadmapNodeId,
			subject: sim.subject,
			topic: topicLabel,
			competencyIds,
			questionMode: "exam_task",
			promptSummary: `${task.title}: ${task.prompt.slice(0, 180)}`,
			learnerAnswerSummary: (res.recognizedWork ?? sim.answers[task.id]?.text ?? "").slice(0, 240) || undefined,
			original: originalAssessment,
			adjustments: hasManualOverride
				? [
						{
							id: randomUuid(),
							at: nowIso,
							action: "override",
							reasonCategory: "unfair_grading",
							note: "Score adjusted by learner during Practice Exam review before saving.",
							actor: "learner",
							isManualOverride: true,
							newAssessment: {
								outcome,
								rung: "R0",
								missClass,
								score: Math.round(ratio * 1000) / 1000,
								verdict: `${res.summaryFeedback} (Adjusted to ${pts}/${task.maxPoints} pts)`,
								gradingMethod: "manual",
							},
						},
					]
				: [],
		};
		entries.push(entry);
	}

	return entries;
}
