/**
 * M4 Dashboard Snapshot Service — aggregates exams, goals, compact 12-week heatmap,
 * read-only Flashcards summary, recent sessions, and budget-filtered recommendations.
 */

import { activeProblemOf, buildRecommendationSnapshot, danglingQuestionOf, parseTimeBudget, pendingPluginQuestionOf, projectActivityEffort, type DashboardSnapshot, type TimeBudget } from "../core/index.ts";
import { getOrBuildActivityIndex } from "./activity-index.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { recentCardSolutions } from "./flashcard-evidence.ts";
import { readFlashcardsDueSummary } from "./flashcards-summary.ts";
import { listGoalsWithReadiness } from "./goals.ts";
import { getLearnerMemorySnapshot } from "./learner-memory.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { errorRecovery, resolveLearnerSettings } from "../core/learner/status.ts";
import type { ReviewPool, ReviewTopic } from "../core/learner/mixed-review.ts";
import { listErrorNotes } from "./error-notes.ts";
import { toDateKey } from "../core/activity/index-model.ts";
import { applyModeToRecommendations, resolveEffectiveStudyMode } from "../core/learner/study-modes.ts";
import { getStudyModesOverview, getStudyModesState } from "./study-modes.ts";
import { getStudyStreakOverview } from "./study-streak.ts";
import { getUnreadPeriodReviewForDashboard } from "./journal-reviews.ts";

export function skippedRecommendationIds(req: Request) {
	const raw = new URL(req.url).searchParams.get("skip") ?? "";
	return new Set(raw.split(",").map(id => id.trim()).filter(Boolean));
}

export function requestedTimeBudget(req: Request): TimeBudget | undefined {
	return parseTimeBudget(new URL(req.url).searchParams.get("budget"));
}

export function getStudyRecommendations(now: Date, skippedIds?: ReadonlySet<string>, budget?: TimeBudget) {
	const memory = getLearnerMemorySnapshot(now);
	const goals = listGoalsWithReadiness(now, memory);
	const flashcards = readFlashcardsDueSummary(undefined, now.getTime(), true);
	const recentlyShown = recentCardSolutions(new Map(Object.entries(memory.canonicalCompetencyIds ?? {})));
	const active = buildRecommendationSnapshot({ ...memory, goals, flashcards, skippedIds,
		recentlyShown: id => recentlyShown(id, now.getTime()) }, budget);
	const effectiveMode = resolveEffectiveStudyMode(getStudyModesState(), toDateKey(now));
	return {
		memory,
		goals,
		flashcards,
		...active,
		recommendations: applyModeToRecommendations(active.recommendations, effectiveMode),
	};
}

export function mixedReviewPool(study:ReturnType<typeof getStudyRecommendations>):ReviewPool {
	const {memory,competencies,goals,flashcards}=study;
	const active=goals.filter(g=>g.goal.status==="active");
	const canonical=new Map(Object.entries(memory.canonicalCompetencyIds ?? {}));
	const gap=resolveLearnerSettings(effectiveSettings().learner).consolidationMinGapHours;
	const errors=new Set<string>();
	const origins=new Set(listErrorNotes().map(n=>n.evidenceId));
	for(const source of [...memory.watchpoints.filter(w=>w.status!=="dismissed"),...memory.evidence.filter(e=>origins.has(e.id))]) {
		const recovery=errorRecovery(source,memory.evidence,gap,canonical);
		if(recovery && recovery.proofs.length<2) for(const id of source.competencyIds) errors.add(canonical.get(id)??id);
	}
	const ranked:{topic:ReviewTopic;priority:number;last:number}[]=[];
	for(const c of competencies) {
		const error=errors.has(c.id);
		if(!error && !c.state.totalEvidenceCount && c.state.dueState==="none") continue;
		const links=memory.goalLinksByCompetencyId?.[c.id] ?? [];
		const hiddenWatchpointIds=study.watchpoints.filter(w=>w.competencyIds.includes(c.id)).map(w=>w.id);
		for(const link of links.length ? links : [undefined]) {
			const goal=link && active.find(g=>g.goal.id===link.goalId);
			if(link && !goal) continue;
			const days=goal?.readiness.daysRemaining;
			const near=days!=null && days>=0 && days<=14;
			const reason=error ? "An earlier difficulty still needs confirmation." :
				c.state.dueReason || (c.state.lastEvidenceAt ? "Last practised "+c.state.lastEvidenceAt.slice(0,10) : "Review this topic.");
			ranked.push({priority:(near ? 15-days : 0)+(error?12:0)+(c.state.dueState!=="none"?8:0),
				last:Date.parse(c.state.lastEvidenceAt ?? c.createdAt),topic:{
					title:link?.nodeTitle ?? c.topic,subject:goal?.goal.subject ?? c.subject,goalId:link?.goalId,
					goalTitle:link?.goalTitle,nodeId:link?.nodeId,competencyIds:[c.id],hiddenWatchpointIds,error,
					reason:near ? goal?.goal.title+" in "+days+" days. "+reason : reason,
				}});
		}
	}
	const cards=flashcards.enabled && flashcards.available ? flashcards.dueIds ?? [] : [];
	const due=new Set(cards);
	const checks=new Set(competencies.filter(c=>c.state.dueState!=="none" || errors.has(c.id)).map(c=>c.id));
	const checksByCard=Object.fromEntries(Object.entries(flashcards.solutionsByCard ?? {}).map(([id,skills])=>
		[id,skills.map(skill=>canonical.get(skill)??skill).filter(skill=>checks.has(skill))]));
	const cardGoals=active.map(({goal})=>({id:goal.id,title:goal.title,subject:goal.subject,
		ids:(goal.linkedCardIds ?? []).filter(id=>due.has(id))})).filter(g=>g.ids.length);
	return {topics:ranked.sort((a,b)=>b.priority-a.priority||a.last-b.last).map(r=>r.topic),cards,cardGoals,checksByCard};
}

export function getDashboardSnapshot(now = new Date(), skippedIds?: ReadonlySet<string>, budget?: TimeBudget): DashboardSnapshot {
	const study = getStudyRecommendations(now, skippedIds, budget);
	const { memory, goals, flashcards, recommendations, competencies, watchpoints } = study;
	const allGoals = goals.filter((g) => g.goal.status === "active");
	const exams = allGoals.filter((g) => g.goal.kind === "exam");
	const learningGoals = allGoals.filter((g) => g.goal.kind === "learning_goal");

	const activity = projectActivityEffort({
		index: getOrBuildActivityIndex(), evidence: memory.evidence, competencies: memory.competencies, rangeDays: 84, now,
	});
	// Summary flags omit plugin questions. Read only messages (never base64
	// image snapshots) for the six visible records, using the same saved
	// question authority as the session dock.
	const recentSessions = stores.chatStore.listChats().slice(0, 6).map(summary => {
		const rawMessages = summary.messageCount
			? (stores.chatStore.getChatMessages
				? stores.chatStore.getChatMessages(summary.id)
				: stores.chatStore.getChat(summary.id)?.messages ?? null)
			: null;
		const messages = rawMessages ? projectNativePoseMessages({ id: summary.id, messages: rawMessages }) : [];
		return {
			...summary, busy: false, compacting: false,
			pendingQuestion: !!(danglingQuestionOf(messages) || pendingPluginQuestionOf(messages)),
			pendingProblem: !!activeProblemOf(messages),
		};
	});
	const achievements = competencies.flatMap(({ id, title, subject, state }) => {
		const { lastIndependentProofAt: at, independentProofCount: proofCount, masteryStatus } = state;
		if (!at || !proofCount || (masteryStatus !== "consolidated" && masteryStatus !== "provisional_independent")) return [];
		return [{ id, title, subject, at, proofCount }];
	}).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 4);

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

	const reviewPool = mixedReviewPool(study);
	const studyModes = getStudyModesOverview(now, { goals, competencies, recentSessions, reviewPool });
	const studyStreak = getStudyStreakOverview(now);
	const unreadPeriodReview = getUnreadPeriodReviewForDashboard(now);

	return {
		isColdStart,
		exams,
		learningGoals,
		heatmap12Weeks: activity.heatmapDays,
		flashcards,
		recentSessions,
		achievements,
		recommendationsByBudget: recommendations,
		reviewPool,
		studyModes,
		studyStreak,
		unreadPeriodReview,
		memorySummary: {
			totalCompetencies: competencies.length,
			consolidated,
			provisional,
			recallOnly: competencies.filter((c) => c.state.masteryStatus === "recall_only").length,
			withHints,
			needsPractice,
			activeWatchpoints,
			dueBlindRetests,
			dueRefreshChecks,
		},
	};
}
