/**
 * M3 Roadmap DAG Validation, Prerequisite Gap Detection & Next-Node Engine (Zone-3 pure).
 */

import type { LearningGoal, RoadmapNode } from "../contracts/goals.ts";
import type { CompetencyDerivedState, MasteryStatus } from "../contracts/learner.ts";
import { resolveCanonicalCompetencyId } from "../learner/status.ts";

export interface DagValidationResult {
	valid: boolean;
	cycleNodeIds: string[];
	orderedNodeIds: string[];
	danglingPrerequisites: Array<{ nodeId: string; missingPrerequisiteId: string }>;
}

/** Validate a roadmap DAG using Kahn's topological sort, detecting cycles and dangling prerequisites. */
export function validateRoadmapDag(nodes: readonly RoadmapNode[]): DagValidationResult {
	const idSet = new Set(nodes.map((n) => n.id));
	const inDegree = new Map<string, number>();
	const dependents = new Map<string, string[]>();
	const danglingPrerequisites: Array<{ nodeId: string; missingPrerequisiteId: string }> = [];

	for (const node of nodes) {
		inDegree.set(node.id, 0);
		dependents.set(node.id, []);
	}

	for (const node of nodes) {
		const uniquePrereqs = new Set(node.prerequisites);
		for (const prereq of uniquePrereqs) {
			if (prereq === node.id) {
				inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
				continue;
			}
			if (!idSet.has(prereq)) {
				danglingPrerequisites.push({ nodeId: node.id, missingPrerequisiteId: prereq });
				continue;
			}
			dependents.get(prereq)!.push(node.id);
			inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
		}
	}

	const queue: string[] = [];
	for (const node of nodes) {
		if ((inDegree.get(node.id) ?? 0) === 0) queue.push(node.id);
	}

	const orderedNodeIds: string[] = [];
	while (queue.length > 0) {
		const current = queue.shift()!;
		orderedNodeIds.push(current);
		for (const dep of dependents.get(current) ?? []) {
			const nextDeg = (inDegree.get(dep) ?? 1) - 1;
			inDegree.set(dep, nextDeg);
			if (nextDeg === 0) queue.push(dep);
		}
	}

	const orderedSet = new Set(orderedNodeIds);
	const cycleNodeIds = nodes.filter((n) => !orderedSet.has(n.id)).map((n) => n.id);
	return {
		valid: cycleNodeIds.length === 0,
		cycleNodeIds,
		orderedNodeIds,
		danglingPrerequisites,
	};
}

/** Clean cycles and dangling references so generated roadmaps are always renderable acyclic DAGs. */
export function sanitizeRoadmapNodes(nodes: readonly RoadmapNode[]): RoadmapNode[] {
	const idSet = new Set(nodes.map((n) => n.id));
	const cleaned = nodes.map((n) => ({
		...n,
		prerequisites: [...new Set(n.prerequisites.filter((p) => p !== n.id && idSet.has(p)))],
	}));
	const validation = validateRoadmapDag(cleaned);
	if (validation.valid) return cleaned;

	// Break cycles deterministically by removing back-edges into cycle nodes
	const cycleSet = new Set(validation.cycleNodeIds);
	return cleaned.map((n) =>
		cycleSet.has(n.id)
			? { ...n, prerequisites: n.prerequisites.filter((p) => !cycleSet.has(p)) }
			: n,
	);
}

/** Aggregate worst-case mastery status across all competencies linked to a roadmap node. */
export function nodeMasteryStatus(
	node: RoadmapNode,
	stateByCompetencyId: ReadonlyMap<string, CompetencyDerivedState>,
	canonicalIdMap?: ReadonlyMap<string, string>,
): { status: MasteryStatus; dueBlindRetest: boolean; dueRefresh: boolean } {
	if (node.competencyIds.length === 0) {
		return { status: "untested", dueBlindRetest: false, dueRefresh: false };
	}
	const states = node.competencyIds
		.map((id) => stateByCompetencyId.get(resolveCanonicalCompetencyId(id, canonicalIdMap)))
		.filter((s): s is CompetencyDerivedState => s !== undefined);

	if (states.length === 0) {
		return { status: "untested", dueBlindRetest: false, dueRefresh: false };
	}

	const dueBlindRetest = states.some((s) => s.dueState === "blind_retest_due");
	const dueRefresh = states.some((s) => s.dueState === "refresh_due");

	if (states.some((s) => s.masteryStatus === "watchpoint")) {
		return { status: "watchpoint", dueBlindRetest, dueRefresh };
	}
	if (states.some((s) => s.masteryStatus === "with_hints")) {
		return { status: "with_hints", dueBlindRetest, dueRefresh };
	}
	if (states.some((s) => s.masteryStatus === "recall_only")) {
		return { status: "recall_only", dueBlindRetest, dueRefresh };
	}
	if (states.some((s) => s.masteryStatus === "untested")) {
		const hasAnyProgress = states.some((s) => s.masteryStatus !== "untested");
		return { status: hasAnyProgress ? "with_hints" : "untested", dueBlindRetest, dueRefresh };
	}
	if (states.some((s) => s.masteryStatus === "provisional_independent")) {
		return { status: "provisional_independent", dueBlindRetest, dueRefresh };
	}
	return { status: "consolidated", dueBlindRetest, dueRefresh };
}

export interface PrerequisiteGap {
	nodeId: string;
	nodeTitle: string;
	blockingPrerequisiteId: string;
	blockingPrerequisiteTitle: string;
	reason: string;
}

/** Identify nodes where a learner is struggling while an earlier prerequisite is still shaky or untested. */
export function detectPrerequisiteGaps(
	goal: LearningGoal,
	stateByCompetencyId: ReadonlyMap<string, CompetencyDerivedState>,
	canonicalIdMap?: ReadonlyMap<string, string>,
): PrerequisiteGap[] {
	const nodeById = new Map(goal.nodes.map((n) => [n.id, n]));
	const gaps: PrerequisiteGap[] = [];

	for (const node of goal.nodes) {
		const selfState = nodeMasteryStatus(node, stateByCompetencyId, canonicalIdMap);
		if (selfState.status !== "watchpoint" && selfState.status !== "with_hints" && selfState.status !== "recall_only") continue;
		for (const prereqId of node.prerequisites) {
			const prereq = nodeById.get(prereqId);
			if (!prereq) continue;
			const prereqState = nodeMasteryStatus(prereq, stateByCompetencyId, canonicalIdMap);
			if (prereqState.status === "watchpoint" || prereqState.status === "untested") {
				gaps.push({
					nodeId: node.id,
					nodeTitle: node.title,
					blockingPrerequisiteId: prereq.id,
					blockingPrerequisiteTitle: prereq.title,
					reason: `"${prereq.title}" builds the foundation for "${node.title}" and still needs practice.`,
				});
			}
		}
	}
	return gaps;
}

/** Deterministically pick the single best next node to study in a goal's roadmap with a student-friendly explanation. */
export function pickNextRoadmapNode(
	goal: LearningGoal,
	stateByCompetencyId: ReadonlyMap<string, CompetencyDerivedState>,
	canonicalIdMap?: ReadonlyMap<string, string>,
): { nodeId: string | null; reason: string } {
	if (goal.nodes.length === 0) {
		return { nodeId: null, reason: "Add topics to your study plan to get step-by-step recommendations." };
	}

	const validation = validateRoadmapDag(goal.nodes);
	const nodeById = new Map(goal.nodes.map((n) => [n.id, n]));
	const orderedNodes = (validation.orderedNodeIds.length > 0 ? validation.orderedNodeIds : goal.nodes.map((n) => n.id))
		.map((id) => nodeById.get(id))
		.filter((n): n is RoadmapNode => n !== undefined);

	const statusById = new Map(
		orderedNodes.map((n) => [n.id, nodeMasteryStatus(n, stateByCompetencyId, canonicalIdMap)]),
	);

	const prereqsSatisfied = (node: RoadmapNode): boolean =>
		node.prerequisites.every((pid) => {
			const st = statusById.get(pid)?.status;
			return st === "provisional_independent" || st === "consolidated";
		});

	// 1. Any required node with a watchpoint / blind retest due whose prerequisites are solid
	for (const node of orderedNodes) {
		if (node.optional) continue;
		const st = statusById.get(node.id)!;
		if ((st.status === "watchpoint" || st.dueBlindRetest) && prereqsSatisfied(node)) {
			return {
				nodeId: node.id,
				reason: st.status === "recall_only"
					? `Try applying what you recalled about "${node.title}" to a fresh problem.`
					: `"${node.title}" has an open area to improve — solve a fresh check without hints next.`,
			};
		}
	}

	// 2. Any required node due for refresh
	for (const node of orderedNodes) {
		if (node.optional) continue;
		const st = statusById.get(node.id)!;
		if (st.dueRefresh) {
			return {
				nodeId: node.id,
				reason: `"${node.title}" is due for a quick review to keep it fresh.`,
			};
		}
	}

	// 3. Any required node in progress ("with_hints") or ready to start ("untested") with prerequisites satisfied
	for (const node of orderedNodes) {
		if (node.optional) continue;
		const st = statusById.get(node.id)!;
		if ((st.status === "with_hints" || st.status === "untested") && prereqsSatisfied(node)) {
			return {
				nodeId: node.id,
				reason:
					st.status === "with_hints"
						? `You worked through "${node.title}" with hints — try solving it on your own next.`
						: `All prerequisites are ready — "${node.title}" is your next core topic.`,
			};
		}
	}

	// 4. Required node that is provisional_independent (needs 2nd spaced check to reach Confident)
	for (const node of orderedNodes) {
		if (node.optional) continue;
		const st = statusById.get(node.id)!;
		if (st.status === "provisional_independent") {
			return {
				nodeId: node.id,
				reason: `"${node.title}" is almost confident — try a fresh problem without help. Spaced checks build confidence over time.`,
			};
		}
	}

	// 5. Fallback: first non-consolidated node (including optional)
	const remaining = orderedNodes.find((n) => statusById.get(n.id)?.status !== "consolidated");
	if (remaining) {
		return {
			nodeId: remaining.id,
			reason: remaining.optional
				? `Core topics are solid — "${remaining.title}" is an optional stretch topic.`
				: `Continue working on "${remaining.title}".`,
		};
	}

	return {
		nodeId: orderedNodes.at(-1)?.id ?? null,
		reason: "Every topic in this study plan is currently Confident — consider a timed practice exam.",
	};
}
