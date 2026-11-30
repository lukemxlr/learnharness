/**
 * M4 Dashboard Snapshot Service — aggregates exams, goals, compact 12-week heatmap,
 * read-only Flashcards summary, recent sessions, and budget-filtered recommendations.
 */

import { buildRecommendationsByBudget, type DashboardSnapshot } from "../core/index.ts";
import { getActivityInsights } from "./activity-index.ts";
import { readFlashcardsDueSummary } from "./flashcards-summary.ts";
import { listGoalsWithReadiness } from "./goals.ts";
import { getLearnerMemorySnapshot } from "./learner-memory.ts";
import { stores } from "./stores.ts";

export function getDashboardSnapshot(now = new Date()): DashboardSnapshot {
	const allGoals = listGoalsWithReadiness(now).filter((g) => g.goal.status === "active");
	const exams = allGoals.filter((g) => g.goal.kind === "exam");
	const learningGoals = allGoals.filter((g) => g.goal.kind === "learning_goal");

	const activity = getActivityInsights({ rangeDays: 84, now });
	const flashcards = readFlashcardsDueSummary(undefined, now.getTime());
	const recentSessions = stores.chatStore
		.listChats()
		.slice(0, 6)
		.map((c) => ({ ...c, busy: false, compacting: false }));
	const memory = getLearnerMemorySnapshot();

	const recommendationsByBudget = buildRecommendationsByBudget({
		competencies: memory.competencies,
		watchpoints: memory.watchpoints,
		goals: allGoals,
		flashcards,
	});

	const activeWatchpoints = memory.watchpoints.filter((w) => w.status === "active").length;
	const consolidated = memory.competencies.filter((c) => c.state.masteryStatus === "consolidated").length;
	const provisional = memory.competencies.filter((c) => c.state.masteryStatus === "provisional_independent").length;
	const withHints = memory.competencies.filter((c) => c.state.masteryStatus === "with_hints").length;
	const needsPractice = memory.competencies.filter((c) => c.state.masteryStatus === "watchpoint").length;
	const dueBlindRetests = memory.competencies.filter((c) => c.state.dueState === "blind_retest_due").length;
	const dueRefreshChecks = memory.competencies.filter((c) => c.state.dueState === "refresh_due").length;

	const isColdStart =
		exams.length === 0 &&
		learningGoals.length === 0 &&
		recentSessions.length === 0 &&
		memory.competencies.length === 0 &&
		flashcards.totalCards === 0;

	return {
		isColdStart,
		exams,
		learningGoals,
		heatmap12Weeks: activity.heatmapDays,
		flashcards,
		recentSessions,
		recommendationsByBudget,
		memorySummary: {
			totalCompetencies: memory.competencies.length,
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
