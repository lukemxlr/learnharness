/**
 * M2 + M4 Deterministic Adaptive Recommendation & Time-Budget Scheduler (Zone-3 pure, browser-safe).
 *
 * Ranks concrete next study actions for the actual unit budget (10/25/45 directly,
 * 60/90, free custom minutes or without a time limit) using student-friendly copy
 * and spoiler-free SessionLearningContext launch payloads.
 */

import {
	SNAPSHOT_TIME_BUDGETS,
	timeBudgetKey,
	type FlashcardsDueSummary,
	type RecommendationsByBudget,
	type RecommendedAction,
	type TimeBudget,
} from "../contracts/activity.ts";
import type { GoalWithReadiness } from "../contracts/goals.ts";
import type {
	CompetencyDerivedState,
	CompetencyRecord,
	LearnerMemorySnapshot,
	Watchpoint,
} from "../contracts/learner.ts";
import { topicAction } from "../goals/readiness.ts";
import { buildSessionOpeningPrompt } from "../language.ts";

export const dueFlashcardsHref = "/plugins/flashcards/library?review=due";

export interface RecommendationInput {
	competencies: ReadonlyArray<CompetencyRecord & { state: CompetencyDerivedState }>;
	watchpoints: readonly Watchpoint[];
	goals: readonly GoalWithReadiness[];
	flashcards: FlashcardsDueSummary;
	canonicalCompetencyIds?: LearnerMemorySnapshot["canonicalCompetencyIds"];
	skippedIds?: ReadonlySet<string>;
	recentlyShown?: (id: string) => boolean;
	/** Actual selection for the current unit; adds its custom key to the snapshot map. */
	budget?: TimeBudget;
}

function examUrgencyBonus(daysRemaining: number | null | undefined): number {
	if (daysRemaining == null || daysRemaining < 0) return 0;
	if (daysRemaining <= 3) return 45;
	if (daysRemaining <= 7) return 30;
	if (daysRemaining <= 14) return 18;
	if (daysRemaining <= 30) return 8;
	return 2;
}

export function buildRecommendationsByBudget(
	input: RecommendationInput,
	requestedBudget?: TimeBudget,
): RecommendationsByBudget {
	return buildRecommendationSnapshot(input, requestedBudget).recommendations;
}

export function buildRecommendationsForBudget(
	input: RecommendationInput,
	budget: TimeBudget,
): RecommendedAction[] {
	return buildRecommendationSnapshot(input, budget).recommendations[timeBudgetKey(budget)] ?? [];
}

export function buildRecommendationSnapshot(input: RecommendationInput, requestedBudget?: TimeBudget) {
	const skipped = input.skippedIds ?? new Set<string>();
	const candidates: RecommendedAction[] = [];

	const canonical = (id: string) => input.canonicalCompetencyIds?.[id] ?? id;
	const activeGoalIds = new Set<string>();
	const archivedGoalIds = new Set<string>();
	const archivedSkills = new Set<string>();
	const examByComp = new Map<string, { goalId: string; nodeId: string; title: string; daysRemaining: number | null }>();
	for (const { goal, readiness } of input.goals) {
		if (goal.status === "archived") {
			archivedGoalIds.add(goal.id);
			for (const node of goal.nodes) for (const id of node.competencyIds) archivedSkills.add(canonical(id));
			continue;
		}
		if (goal.status !== "active") continue;
		activeGoalIds.add(goal.id);
		const days = readiness.daysRemaining != null && readiness.daysRemaining >= 0 ? readiness.daysRemaining : null;
		for (const node of goal.nodes) {
			for (const cid of node.competencyIds.map(canonical)) {
				const existing = examByComp.get(cid);
				if (!existing || (days !== null && (existing.daysRemaining === null || days < existing.daysRemaining))) {
					examByComp.set(cid, { goalId: goal.id, nodeId: node.id, title: goal.title, daysRemaining: days });
				}
			}
		}
	}

	const excluded = new Set([...archivedSkills].filter(id => !examByComp.has(id)));
	for (const comp of input.competencies) {
		if (comp.mergedIntoId) continue;
		if (comp.archived) excluded.add(comp.id);
		else if (examByComp.has(comp.id) || comp.goalIds.some(id => activeGoalIds.has(id))) excluded.delete(comp.id);
		else if (comp.goalIds.some(id => archivedGoalIds.has(id))) excluded.add(comp.id);
	}
	const competencies = input.competencies.filter(c => !c.mergedIntoId && !excluded.has(c.id));
	const watchpoints = input.watchpoints
		.filter(w => w.status === "active")
		.map(w => ({ ...w, competencyIds: w.competencyIds.map(canonical) }))
		.filter(w => !w.competencyIds.length || w.competencyIds.some(id => !excluded.has(id)));
	const coveredCompIds = new Set<string>();
	const practiceNotice = (comp: CompetencyRecord) => input.recentlyShown?.(comp.id) ? {
		title: `Practice: ${comp.title}`,
		reason: "You recently saw a solution on a card. You can practice now. The independent check stays open until you solve a fresh problem after the waiting period.",
	} : {};
	const revealing = new Set(input.flashcards.solutionCompetencyIds?.map(canonical));
	const revealingDueIds = new Set(competencies
		.filter(c => c.state.dueState !== "none" && revealing.has(c.id)
			&& !input.recentlyShown?.(c.id)
			&& !skipped.has(`${c.state.dueState === "refresh_due" ? "refresh_check" : "blind_retest"}:${c.id}`))
		.map(c => c.id));
	const checkFirst = revealingDueIds.size > 0;

	// 1. Check My Knowledge (Blind Retests) for competencies with dueState === "blind_retest_due"
	for (const comp of competencies) {
		if (comp.state.dueState !== "blind_retest_due") continue;
		const linkedExam = examByComp.get(comp.id);
		const activeGoalId = linkedExam?.goalId ?? comp.goalIds.find(id => activeGoalIds.has(id));
		const activeNodeId = linkedExam?.nodeId;
		const linkedWatchpoints = watchpoints
			.filter((w) => w.competencyIds.includes(comp.id))
			.map((w) => w.id);
		const id = `blind_retest:${comp.id}`;
		coveredCompIds.add(comp.id);
		if (skipped.has(id)) continue;

		candidates.push({
			id,
			kind: "blind_retest",
			title: `Check your knowledge: ${comp.title}`,
			reason: linkedExam?.daysRemaining != null
				? `Try solving this without hints ahead of ${linkedExam.title} (${linkedExam.daysRemaining}d left).`
				: comp.state.dueReason ?? "Solve a fresh problem without hints to lock in your understanding.",
			...practiceNotice(comp),
			estimatedMinutes: 10,
			subject: comp.subject,
			goalId: activeGoalId,
			...(activeNodeId ? { roadmapNodeId: activeNodeId } : {}),
			competencyIds: [comp.id],
			priorityScore: 100 + examUrgencyBonus(linkedExam?.daysRemaining),
			launch: {
				type: "create_session",
				kind: "practice",
				title: `Check: ${comp.title}`,
				openingPrompt: buildSessionOpeningPrompt({
					mode: "blind_retest",
					topicTitle: comp.title,
					subject: comp.subject,
					goalTitle: linkedExam?.title,
				}),
				learningContext: {
					...(activeGoalId ? { goalId: activeGoalId } : {}),
					...(activeNodeId ? { roadmapNodeId: activeNodeId } : {}),
					subject: comp.subject,
					topic: comp.topic,
					competencyIds: [comp.id],
					sessionIntent: "blind_retest",
					hiddenWatchpointIds: linkedWatchpoints,
				},
			},
		});
	}

	// 2. Practice Weak Spots (Contrast Drills) when discrimination watchpoints or >=2 active watchpoints in a subject exist
	const activeWpsBySubject = new Map<string, Watchpoint[]>();
	for (const wp of watchpoints) {
		// A mixed watchpoint still matters, but the drill would include its archived targets.
		if (wp.competencyIds.some(id => excluded.has(id) || coveredCompIds.has(id))) continue;
		const list = activeWpsBySubject.get(wp.subject) ?? [];
		list.push(wp);
		activeWpsBySubject.set(wp.subject, list);
	}
	for (const [subject, wps] of activeWpsBySubject) {
		const hasDiscrimination = wps.some((w) => w.missClass === "discrimination");
		if (!hasDiscrimination && wps.length < 2) continue;
		const compIds = [...new Set(wps.flatMap((w) => w.competencyIds))];
		const id = `contrast_drill:${subject.toLowerCase()}`;
		if (skipped.has(id)) continue;
		const nearestDays = compIds
			.map((cid) => examByComp.get(cid)?.daysRemaining)
			.filter((d): d is number => d !== null && d !== undefined)
			.sort((a, b) => a - b)[0] ?? null;

		candidates.push({
			id,
			kind: "contrast_drill",
			title: `Practice weak spots in ${subject}`,
			reason: `Mix ${wps.length} tricky areas so you can tell which approach fits each problem.`,
			estimatedMinutes: 18,
			subject,
			competencyIds: compIds,
			priorityScore: 92 + examUrgencyBonus(nearestDays),
			launch: {
				type: "create_session",
				kind: "practice",
				title: `Practice Weak Spots: ${subject}`,
				openingPrompt: buildSessionOpeningPrompt({
					mode: "contrast_drill",
					topicTitle: wps[0]?.topic ?? subject,
					subject,
					languageContext: wps.map((w) => w.title),
				}),
				learningContext: {
					subject,
					topic: wps[0]?.topic ?? subject,
					competencyIds: compIds,
					sessionIntent: "contrast_drill",
					hiddenWatchpointIds: wps.map((w) => w.id),
				},
			},
		});
	}

	// 3. Due for Review (Refresh Checks)
	for (const comp of competencies) {
		if (comp.state.dueState !== "refresh_due") continue;
		const linkedExam = examByComp.get(comp.id);
		const activeGoalId = linkedExam?.goalId ?? comp.goalIds.find(id => activeGoalIds.has(id));
		const activeNodeId = linkedExam?.nodeId;
		const id = `refresh_check:${comp.id}`;
		coveredCompIds.add(comp.id);
		if (skipped.has(id)) continue;

		candidates.push({
			id,
			kind: "refresh_check",
			title: `Quick review: ${comp.title}`,
			reason: comp.state.dueReason ?? "A quick review keeps this topic fresh before it fades.",
			...practiceNotice(comp),
			estimatedMinutes: 10,
			subject: comp.subject,
			goalId: activeGoalId,
			...(activeNodeId ? { roadmapNodeId: activeNodeId } : {}),
			competencyIds: [comp.id],
			priorityScore: 84 + examUrgencyBonus(linkedExam?.daysRemaining),
			launch: {
				type: "create_session",
				kind: "practice",
				title: `Review: ${comp.title}`,
				openingPrompt: buildSessionOpeningPrompt({
					mode: "refresh_check",
					topicTitle: comp.title,
					subject: comp.subject,
				}),
				learningContext: {
					...(activeGoalId ? { goalId: activeGoalId } : {}),
					...(activeNodeId ? { roadmapNodeId: activeNodeId } : {}),
					subject: comp.subject,
					topic: comp.topic,
					competencyIds: [comp.id],
					sessionIntent: "refresh_check",
				},
			},
		});
	}

	// 4. Flashcards due
	if (input.flashcards.enabled && input.flashcards.dueNow > 0 && !skipped.has("flashcards:due")) {
		candidates.push({
			id: "flashcards:due",
			kind: "flashcards",
			title: `Review ${input.flashcards.dueNow} due flashcard${input.flashcards.dueNow === 1 ? "" : "s"}`,
			reason: checkFirst ? "Try the independent check first. These cards may reveal a solution." :
				input.flashcards.overdueCount > 0
					? `${input.flashcards.overdueCount} cards are waiting for a quick recall pass.`
					: "Short spaced-repetition review to keep key facts sharp.",
			estimatedMinutes: Math.min(20, Math.max(5, Math.ceil(input.flashcards.dueNow * 0.6))),
			priorityScore: !checkFirst && input.flashcards.dueNow >= 15 ? 88 : 74,
			launch: {
				type: "navigate",
				href: dueFlashcardsHref,
			},
		});
	}

	// 5. Next Study Plan Topic (Roadmap Node) & Mock Exam per active Goal/Exam
	for (const { goal, readiness, resumableTopicIds } of input.goals) {
		if (goal.status !== "active") continue;
		const bonus = examUrgencyBonus(readiness.daysRemaining);

		if (readiness.nextRecommendedNodeId) {
			const node = goal.nodes.find((n) => n.id === readiness.nextRecommendedNodeId);
			const id = `roadmap_node:${goal.id}:${readiness.nextRecommendedNodeId}`;
			const alreadyCoveredByCompRec =
				node && node.competencyIds.length > 0 && node.competencyIds.some((cid) => coveredCompIds.has(canonical(cid)));
			if (node && !skipped.has(id) && !alreadyCoveredByCompRec) {
				const recMode = readiness.nextRecommendedMode ?? "teach";
				const isTeach = recMode === "teach";
				const canResume = isTeach && Boolean(resumableTopicIds?.includes(node.id));
				const titlePrefix = topicAction(recMode, canResume).label;
				const openingPrompt = buildSessionOpeningPrompt({
					mode: recMode,
					topicTitle: node.title,
					subject: goal.subject,
					goalTitle: goal.title,
					nodeDescription: node.description,
					operators: node.operators,
					excludedTopics: goal.scopeContract.excludedTopics,
				});
				candidates.push({
					id,
					kind: "roadmap_node",
					title: `${titlePrefix}: ${node.title}`,
					reason: readiness.nextRecommendedReason || `Next step in ${goal.title}.`,
					estimatedMinutes: node.estimatedMinutes > 0 ? node.estimatedMinutes : 25,
					subject: goal.subject,
					goalId: goal.id,
					roadmapNodeId: node.id,
					competencyIds: node.competencyIds.map(canonical),
					priorityScore: 76 + bonus,
					...(canResume ? { resumable: true } : {}),
					launch: {
						type: "create_session",
						kind: isTeach ? "teach" : "practice",
						title: `${goal.subject}: ${node.title}`,
						openingPrompt,
						learningContext: {
							goalId: goal.id,
							roadmapNodeId: node.id,
							subject: goal.subject,
							topic: node.title,
							competencyIds: node.competencyIds.map(canonical),
							sessionIntent: recMode,
						},
					},
				});
			}
		}

		// Suggest a timed mock exam when an exam is within 14 days and enough topics are tested
		const coverageRatio =
			readiness.dimensions.scopeCoverage.total > 0
				? readiness.dimensions.scopeCoverage.tested / readiness.dimensions.scopeCoverage.total
				: 0;
		const mockId = `mock_exam:${goal.id}`;
		if (
			goal.kind === "exam" &&
			readiness.daysRemaining !== null &&
			readiness.daysRemaining >= 0 &&
			readiness.daysRemaining <= 14 &&
			coverageRatio >= 0.4 &&
			readiness.dimensions.examSimulationProof.completedCount === 0 &&
			!skipped.has(mockId)
		) {
			candidates.push({
				id: mockId,
				kind: "mock_exam",
				title: `Take a practice exam for ${goal.title}`,
				reason: `${readiness.daysRemaining} days left — test yourself under real exam conditions without AI hints.`,
				estimatedMinutes: 45,
				subject: goal.subject,
				goalId: goal.id,
				priorityScore: 86 + bonus,
				launch: {
					type: "navigate",
					href: `/exams/${goal.id}?tab=practice-exams`,
				},
			});
		}
	}

	const warmup: RecommendedAction = {
		id: "starter:practice",
		kind: "start_session",
		title: "Quick 10-minute practice warm-up",
		reason: "Choose one familiar topic and try a short problem without hints.",
		estimatedMinutes: 10,
		priorityScore: 50,
		launch: { type: "navigate", href: "/chat/new?mode=practice" },
	};
	if (candidates.length === 0) {
		candidates.push(
			warmup,
			{
				id: "starter:exam",
				kind: "roadmap_node",
				title: "Create your first Exam or Learning Goal",
				reason: "Upload slides or list topics to get a structured study plan and practice exams.",
				estimatedMinutes: 15,
				priorityScore: 45,
				launch: { type: "navigate", href: "/exams" },
			},
			{
				id: "starter:teach",
				kind: "start_session",
				title: "Start a guided Teaching session",
				reason: "Explore a new topic interactively with explanations and check-in questions.",
				estimatedMinutes: 25,
				priorityScore: 40,
				launch: { type: "navigate", href: "/chat/new" },
			},
		);
	}

	candidates.sort((a, b) => b.priorityScore - a.priorityScore || a.id.localeCompare(b.id));

	const isDueCheck = (action: RecommendedAction) =>
		checkFirst && (action.kind === "blind_retest" || action.kind === "refresh_check")
		&& (action.competencyIds ?? []).some(id => revealingDueIds.has(id));
	const isRevealingRefresh = (action: RecommendedAction) =>
		checkFirst && action.kind === "flashcards" && action.id === "flashcards:due";

	const pickForBudget = (budget: TimeBudget): RecommendedAction[] => {
		const seen = new Set<string>();
		const available = candidates.filter(c => !skipped.has(c.id));
		let fitting: RecommendedAction[];
		if (budget === "unlimited") {
			// Without a time limit, pedagogical priority alone decides.
			fitting = [...available];
		} else {
			fitting = available.filter(c => c.estimatedMinutes <= budget);
			if (checkFirst && !fitting.some(isDueCheck)) {
				// A solution-revealing card refresh must not jump ahead of a due independent check.
				fitting = fitting.filter(c => !isRevealingRefresh(c));
			}
			if (!fitting.length && available.length) {
				if (!skipped.has(warmup.id) && warmup.estimatedMinutes <= budget) fitting.push(warmup);
				const fallback = [...available].sort((a, b) => {
					if (checkFirst) {
						const rank = (action: RecommendedAction) => isDueCheck(action) ? 0 : isRevealingRefresh(action) ? 2 : 1;
						const difference = rank(a) - rank(b);
						if (difference) return difference;
					}
					return a.estimatedMinutes - b.estimatedMinutes;
				});
				fitting.push(...fallback);
			}
		}
		return fitting.filter(action => {
			if (action.competencyIds?.some(id => seen.has(id))) return false;
			for (const id of action.competencyIds ?? []) seen.add(id);
			return true;
		}).slice(0, 3);
	};

	const budgets = new Set<TimeBudget>(SNAPSHOT_TIME_BUDGETS);
	const actualBudget = requestedBudget ?? input.budget;
	if (actualBudget !== undefined) budgets.add(actualBudget);
	const recommendations = {} as RecommendationsByBudget;
	for (const budget of budgets) recommendations[timeBudgetKey(budget)] = pickForBudget(budget);

	return {
		competencies,
		watchpoints,
		recommendations,
	};
}
