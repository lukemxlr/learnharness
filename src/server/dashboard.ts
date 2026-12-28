/**
 * M4 Dashboard Snapshot Service — aggregates exams, goals, compact 12-week heatmap,
 * read-only Flashcards summary, recent sessions, and budget-filtered recommendations.
 */

import { buildRecommendationSnapshot, examDayKey, projectActivityEffort, type DashboardSnapshot } from "../core/index.ts";
import { getOrBuildActivityIndex } from "./activity-index.ts";
import { recentCardSolutions } from "./flashcard-evidence.ts";
import { readFlashcardsDueSummary } from "./flashcards-summary.ts";
import { listGoalsWithReadiness } from "./goals.ts";
import { getLearnerMemorySnapshot } from "./learner-memory.ts";
import { stores } from "./stores.ts";

export function skippedRecommendationIds(req: Request) {
	const raw = new URL(req.url).searchParams.get("skip") ?? "";
	return new Set(raw.split(",").map(id => id.trim()).filter(Boolean));
}

export function getStudyRecommendations(now: Date, skippedIds?: ReadonlySet<string>, examDay?: string) {
	const memory = getLearnerMemorySnapshot(now, examDay);
	const goals = listGoalsWithReadiness(now, memory, examDay);
	const flashcards = readFlashcardsDueSummary(undefined, now.getTime());
	const recentlyShown = recentCardSolutions(new Map(Object.entries(memory.canonicalCompetencyIds ?? {})));
	const active = buildRecommendationSnapshot({ ...memory, goals, flashcards, skippedIds,
		recentlyShown: id => recentlyShown(id, now.getTime()) });
	return { memory, goals, flashcards, ...active };
}

export function getDashboardSnapshot(now = new Date(), skippedIds?: ReadonlySet<string>, examDay = examDayKey(now)): DashboardSnapshot {
	const { memory, goals, flashcards, recommendations, competencies, watchpoints } = getStudyRecommendations(now, skippedIds, examDay);
	const allGoals = goals.filter((g) => g.goal.status === "active");
	const exams = allGoals.filter((g) => g.goal.kind === "exam");
	const learningGoals = allGoals.filter((g) => g.goal.kind === "learning_goal");

	const activity = projectActivityEffort({
		index: getOrBuildActivityIndex(), evidence: memory.evidence, competencies: memory.competencies, rangeDays: 84, now,
	});
	const recentSessions = stores.chatStore
		.listChats()
		.slice(0, 6)
		.map((c) => ({ ...c, busy: false, compacting: false }));

	const activeWatchpoints = watchpoints.length;
	const consolidated = competencies.filter((c) => c.state.masteryStatus === "consolidated").length;
	const provisional = competencies.filter((c) => c.state.masteryStatus === "provisional_independent").length;
	const withHints = competencies.filter((c) => c.state.masteryStatus === "with_hints").length;
	const needsPractice = competencies.filter((c) => c.state.masteryStatus === "watchpoint").length;
	const dueBlindRetests = competencies.filter((c) => c.state.dueState === "blind_retest_due").length;
	const dueRefreshChecks = competencies.filter((c) => c.state.dueState === "refresh_due").length;

	const isColdStart =
		exams.length === 0 &&
		learningGoals.length === 0 &&
		recentSessions.length === 0 &&
		memory.competencies.length === 0 &&
		flashcards.totalCards === 0;

	return {
		examDay,
		isColdStart,
		exams,
		learningGoals,
		heatmap12Weeks: activity.heatmapDays,
		flashcards,
		recentSessions,
		recommendationsByBudget: recommendations,
		memorySummary: {
			totalCompetencies: competencies.length,
			consolidated,
			provisional,
			withHints,
			needsPractice,
			activeWatchpoints,
			dueBlindRetests,
			dueRefreshChecks,
		},
	};
}
