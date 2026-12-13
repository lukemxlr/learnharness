/**
 * M2 + M4 Deterministic Adaptive Recommendation & Time-Budget Scheduler (Zone-3 pure, browser-safe).
 *
 * Ranks concrete next study actions for 10m, 25m, and 45m budgets using student-friendly copy
 * and spoiler-free SessionLearningContext launch payloads.
 */

import type {
	FlashcardsDueSummary,
	RecommendedAction,
	TimeBudgetMinutes,
} from "../contracts/activity.ts";
import type { GoalWithReadiness } from "../contracts/goals.ts";
import type {
	CompetencyDerivedState,
	CompetencyRecord,
	Watchpoint,
} from "../contracts/learner.ts";

export interface RecommendationInput {
	competencies: ReadonlyArray<CompetencyRecord & { state: CompetencyDerivedState }>;
	watchpoints: readonly Watchpoint[];
	goals: readonly GoalWithReadiness[];
	flashcards: FlashcardsDueSummary;
	skippedIds?: ReadonlySet<string>;
}

function examUrgencyBonus(daysRemaining: number | null | undefined): number {
	if (daysRemaining === null || daysRemaining === undefined) return 0;
	if (daysRemaining <= 3) return 45;
	if (daysRemaining <= 7) return 30;
	if (daysRemaining <= 14) return 18;
	if (daysRemaining <= 30) return 8;
	return 2;
}

export function buildRecommendationsByBudget(
	input: RecommendationInput,
): Record<"10" | "25" | "45", RecommendedAction[]> {
	const skipped = input.skippedIds ?? new Set<string>();
	const candidates: RecommendedAction[] = [];

	// Index nearest exam days per competency and active goal IDs (never fall back to deleted/archived goalIds)
	const activeGoalIds = new Set<string>();
	const examByComp = new Map<string, { goalId: string; title: string; daysRemaining: number | null }>();
	for (const { goal, readiness } of input.goals) {
		if (goal.status !== "active") continue;
		activeGoalIds.add(goal.id);
		for (const node of goal.nodes) {
			for (const cid of node.competencyIds) {
				const existing = examByComp.get(cid);
				const days = readiness.daysRemaining;
				if (
					!existing ||
					(days !== null && (existing.daysRemaining === null || days < existing.daysRemaining))
				) {
					examByComp.set(cid, { goalId: goal.id, title: goal.title, daysRemaining: days });
				}
			}
		}
	}
	const resolveActiveGoalId = (comp: CompetencyRecord, linkedGoalId?: string): string | undefined =>
		linkedGoalId ?? comp.goalIds.find((id) => activeGoalIds.has(id));

	const activeGoalById = new Map(
		input.goals.filter((g) => g.goal.status === "active").map((g) => [g.goal.id, g.goal]),
	);
	const resolveGoalNodeId = (goalId: string | undefined, comp: CompetencyRecord): string | undefined => {
		if (!goalId) return undefined;
		const goal = activeGoalById.get(goalId);
		if (!goal) return undefined;
		return (
			goal.nodes.find((n) => n.competencyIds.includes(comp.id))?.id ??
			comp.roadmapNodeIds.find((nid) => goal.nodes.some((n) => n.id === nid))
		);
	};

	const coveredCompIds = new Set<string>();

	// 1. Check My Knowledge (Blind Retests) for competencies with dueState === "blind_retest_due"
	for (const comp of input.competencies) {
		if (comp.archived || comp.mergedIntoId) continue;
		if (comp.state.dueState !== "blind_retest_due") continue;
		const linkedExam = examByComp.get(comp.id);
		const activeGoalId = resolveActiveGoalId(comp, linkedExam?.goalId);
		const activeNodeId = resolveGoalNodeId(activeGoalId, comp);
		const linkedWatchpoints = input.watchpoints
			.filter((w) => w.status === "active" && w.competencyIds.includes(comp.id))
			.map((w) => w.id);
		const id = `blind_retest:${comp.id}`;
		if (skipped.has(id)) continue;
		coveredCompIds.add(comp.id);

		candidates.push({
			id,
			kind: "blind_retest",
			title: `Check your knowledge: ${comp.title}`,
			reason: linkedExam?.daysRemaining != null
				? `Try solving this without hints ahead of ${linkedExam.title} (${linkedExam.daysRemaining}d left).`
				: comp.state.dueReason ?? "Solve a fresh problem without hints to lock in your understanding.",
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
				openingPrompt: `Let's do a quick knowledge check on ${comp.title} (${comp.subject}). Give me one fresh problem to solve on my own without hints first.`,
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
	for (const wp of input.watchpoints) {
		if (wp.status !== "active") continue;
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
				openingPrompt: `Give me mixed practice problems in ${subject} where I have to decide which method to use on my own.`,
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
	for (const comp of input.competencies) {
		if (comp.archived || comp.mergedIntoId) continue;
		if (comp.state.dueState !== "refresh_due") continue;
		const linkedExam = examByComp.get(comp.id);
		const activeGoalId = resolveActiveGoalId(comp, linkedExam?.goalId);
		const activeNodeId = resolveGoalNodeId(activeGoalId, comp);
		const id = `refresh_check:${comp.id}`;
		if (skipped.has(id)) continue;
		coveredCompIds.add(comp.id);

		candidates.push({
			id,
			kind: "refresh_check",
			title: `Quick review: ${comp.title}`,
			reason: comp.state.dueReason ?? "A quick review keeps this topic fresh before it fades.",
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
				openingPrompt: `Let's do a quick review check on ${comp.title} (${comp.subject}). Pose one unassisted problem to make sure it's still fresh.`,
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
			reason:
				input.flashcards.overdueCount > 0
					? `${input.flashcards.overdueCount} cards are waiting for a quick recall pass.`
					: "Short spaced-repetition review to keep key facts sharp.",
			estimatedMinutes: Math.min(20, Math.max(5, Math.ceil(input.flashcards.dueNow * 0.6))),
			priorityScore: input.flashcards.dueNow >= 15 ? 88 : 74,
			launch: {
				type: "navigate",
				href: "/plugins/flashcards/library",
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
				node && node.competencyIds.length > 0 && node.competencyIds.every((cid) => coveredCompIds.has(cid));
			if (node && !skipped.has(id) && !alreadyCoveredByCompRec) {
				const recMode = readiness.nextRecommendedMode ?? "teach";
				const isTeach = recMode === "teach";
				const canResume = isTeach && Boolean(resumableTopicIds?.includes(node.id));
				const titlePrefix =
					recMode === "blind_retest"
						? "Check next"
						: recMode === "practice"
							? "Practice next"
							: canResume
								? "Continue"
								: "Study next";
				const openingPrompt =
					recMode === "blind_retest"
						? `Let's do a quick knowledge check on "${node.title}" for ${goal.title} (${goal.subject}). Give me one fresh problem to solve without hints first.`
						: recMode === "practice"
							? `Let's practice "${node.title}" for ${goal.title} (${goal.subject}).${node.description ? ` Focus: ${node.description}` : ""}`
							: `Help me learn "${node.title}" for ${goal.title} (${goal.subject}).${node.description ? ` Focus: ${node.description}` : ""}`;
				candidates.push({
					id,
					kind: "roadmap_node",
					title: `${titlePrefix}: ${node.title}`,
					reason: readiness.nextRecommendedReason || `Next step in ${goal.title}.`,
					estimatedMinutes: Math.max(15, Math.min(45, node.estimatedMinutes || 25)),
					subject: goal.subject,
					goalId: goal.id,
					roadmapNodeId: node.id,
					competencyIds: node.competencyIds,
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
							competencyIds: node.competencyIds,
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

	if (candidates.length === 0) {
		candidates.push(
			{
				id: "starter:practice",
				kind: "start_session",
				title: "Quick 10-minute practice warm-up",
				reason: "Start practicing a topic to begin tracking what you can solve independently.",
				estimatedMinutes: 10,
				priorityScore: 50,
				launch: { type: "navigate", href: "/chat/new?mode=practice" },
			},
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

	const pickForBudget = (budget: TimeBudgetMinutes): RecommendedAction[] => {
		const fitting = candidates.filter((c) => c.estimatedMinutes <= budget);
		if (fitting.length > 0) return fitting.slice(0, 3);
		// If nothing fits strictly within the requested budget, surface the shortest options cleanly
		// so the UI can explicitly disclose that they exceed the selected slot.
		return [...candidates]
			.sort((a, b) => a.estimatedMinutes - b.estimatedMinutes || b.priorityScore - a.priorityScore || a.id.localeCompare(b.id))
			.slice(0, 3);
	};

	return {
		"10": pickForBudget(10),
		"25": pickForBudget(25),
		"45": pickForBudget(45),
	};
}
