import { parseMilestones } from "../core/goals/milestones.ts";
import { evidenceGroups } from "../core/goals/source-rules.ts";
import { assertCurrentSources, goalSources, guardGoalEngine, sourceBrief } from "./goal-source-rules.ts";
import { defaultPractice } from "../core/practice-config.ts";
import { readFlashcardCatalog } from "./flashcards-summary.ts";
/**
 * M3 Exams, Free Learning Goals, Study Plan Architect & Direct Session Launch Service (Zone-4 server layer).
 */

import { randomUUID } from "node:crypto";
import {
	attachmentExtensionOf,
	isDocumentAttachmentMime,
	isTextAttachmentMime,
} from "../core/contracts/attachments.ts";
import {
	isGoalTopicTeachingChat,
	type GoalAdoptedProfile,
	type GoalKind,
	type GoalStatus,
	type GoalWithReadiness,
	type LearningGoal,
	type MaterialCoverageEntry,
	type RoadmapModule,
	type RoadmapNode,
	type ScopeCoachDraftPlan,
	type ScopeCoachMessage,
	type ScopeContract,
	type ScopeMaterialCoverage,
} from "../core/contracts/goals.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { DailyGoalEntry } from "../core/contracts/daily-goal.ts";
import { readWeek, saveWeek } from "../store/sqlite/weekly-plan.ts";
import type { LearnerMemorySnapshot, LearnerObservation, SessionIntent, SessionLearningContext } from "../core/contracts/learner.ts";
import { withAppTransaction, emitAppDbEvent } from "../store/sqlite/db.ts";
import { validateRoadmapDag } from "../core/goals/dag.ts";
import { computeExamReadiness } from "../core/goals/readiness.ts";
import { buildSessionOpeningPrompt } from "../core/language.ts";
import { buildCanonicalCompetencyMap, deriveAllCompetencyStates } from "../core/learner/status.ts";
import type { PiEngine, ResolvedModelSpec } from "../agent/models.ts";
import {
	buildManualStudyPlan,
	coachStudyPlanTurn,
	generateStudyPlan,
	proposeArchitectQuestions,
	type ArchitectMaterialImage,
} from "../agent/subagents/scope-architect.ts";
import { enqueueSqliteGoalWork } from "../store/sqlite/goals.ts";
import { withLongRunningProfileOperation } from "../store/sqlite/profile-lock.ts";
import { readAttachmentBytes } from "./attachments.ts";
import { extractDocumentFromBytes } from "./document-extract.ts";
import { buildExamDaysByCompetency, ensureCompetency } from "./learner-memory.ts";
import { createGoalMaterialTools, createOnDemandCoverageTracker } from "./goal-material-tools.ts";
import { assembleMaterialBundle, type AssembledMaterialBundle, type MaterialBundleSource } from "./material-bundle.ts";
import { expandLibraryRefsToMaterialSources, expandSessionLibraryAccessToMaterialSources } from "./library.ts";
import { isValidLibraryEntryId, syncGoalLibraryAccess, type GoalLibrarySyncMeta, type LibraryRef, type SessionLibraryAccess } from "../core/contracts/library.ts";
import { inspectPdfBytes } from "./pdf-page-inspector.ts";
import { resolveConfiguredRoleEngine } from "./role-engine.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { assertGoalNotArchived, assertValidGoalLinkIds } from "./goal-links.ts";
import { parseGoalAdoptedProfileSnapshot } from "../core/goals/creation.ts";

function deriveStateMap(now: Date, memory?: LearnerMemorySnapshot) {
	if (memory) {
		return {
			stateMap: new Map(memory.competencies.map(c => [c.id, c.state])),
			canonicalIdMap: new Map(Object.entries(memory.canonicalCompetencyIds ?? {})),
			evidence: memory.evidence,
			watchpoints: memory.watchpoints,
		};
	}
	const competencies = stores.learnerStore.listCompetencies();
	const evidence = stores.learnerStore.readEvidence();
	const watchpoints = stores.learnerStore.listWatchpoints();
	const settings = effectiveSettings().learner;
	const examDays = buildExamDaysByCompetency(now);
	return {
		competencies,
		canonicalIdMap: buildCanonicalCompetencyMap(competencies),
		evidence,
		watchpoints,
		stateMap: deriveAllCompetencyStates(competencies, evidence, watchpoints, settings, {
			now,
			examDaysByCompetencyId: examDays,
			allCompetencies: competencies,
		}),
	};
}

export function listGoalsWithReadiness(now = new Date(), memory?: LearnerMemorySnapshot): GoalWithReadiness[] {
	const goals = stores.goalsStore.listGoals();
	const { stateMap, canonicalIdMap, watchpoints, evidence } = deriveStateMap(now, memory);
	const examSims = stores.examSimStore.listFullSimulations();
	return goals.map((goal) => ({
		goal,
		resumableTopicIds: [...topicTeachingChats(goal).keys()],
		readiness: computeExamReadiness({
			goal,
			stateByCompetencyId: stateMap,
			watchpoints,
			evidence,
			examSims,
			canonicalIdMap,
			now,
		}),
	}));
}

export function getGoalWithReadiness(id: string, now = new Date(), memory?: LearnerMemorySnapshot): GoalWithReadiness | null {
	const stored = stores.goalsStore.getGoal(id);
	if (!stored) return null;
	const goal = stored;
	const linkedCards = new Set(goal.linkedCardIds);
	const cardRecall = linkedCards.size ? readFlashcardCatalog().cards
		.filter(card => linkedCards.has(card.id))
		.flatMap(card => card.recall ?? [])
		.sort((a, b) => b.at.localeCompare(a.at)) : [];
	const { stateMap, canonicalIdMap, watchpoints, evidence } = deriveStateMap(now, memory);
	const examSims = stores.examSimStore.listFullSimulations();
	return {
		goal,
		...(cardRecall.length ? { cardRecall } : {}),
		resumableTopicIds: [...topicTeachingChats(goal).keys()],
		readiness: computeExamReadiness({
			goal,
			stateByCompetencyId: stateMap,
			watchpoints,
			evidence,
			examSims,
			canonicalIdMap,
			now,
		}),
	};
}

function localTodayKey(now: Date = new Date()): string {
	const y = now.getFullYear();
	const m = String(now.getMonth() + 1).padStart(2, "0");
	const d = String(now.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

export function isPastExamDate(dateKey: string | undefined | null, now: Date = new Date()): boolean {
	if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return false;
	return dateKey < localTodayKey(now);
}

function dedupeIds(values: readonly string[] | undefined): string[] {
	return [...new Set((values ?? []).map((value) => value.trim()))];
}

export function createGoal(input: {
	kind: GoalKind;
	title: string;
	subject: string;
	description?: string;
	examDate?: string;
	topics?: string[];
	excludedTopics?: string[];
	permittedAids?: string[];
	modules?: RoadmapModule[];
	nodes?: RoadmapNode[];
	libraryRefs?: LibraryRef[];
	linkedSessionIds?: string[];
	linkedExamSimIds?: string[];
	linkedCardIds?: string[];
	adoptedProfile?: GoalAdoptedProfile;
}): LearningGoal {
	if (input.kind === "exam" && input.examDate && isPastExamDate(input.examDate)) {
		throw new Error("Exam date cannot be in the past.");
	}
	const nowIso = new Date().toISOString();
	const id = `goal_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`;
	const title = input.title.trim() || (input.kind === "exam" ? "Upcoming Exam" : "Learning Goal");
	const subject = input.subject.trim() || "General";

	const linkedSessionIds = dedupeIds(input.linkedSessionIds);
	const linkedExamSimIds = dedupeIds(input.linkedExamSimIds);
	const linkedCardIds = dedupeIds(input.linkedCardIds);
	assertValidGoalLinkIds({ linkedSessionIds, linkedExamSimIds, linkedCardIds });
	let adoptedProfile = input.adoptedProfile;
	if (adoptedProfile !== undefined) {
		const parsedProfile = parseGoalAdoptedProfileSnapshot(adoptedProfile);
		if (!parsedProfile.ok) throw new Error(parsedProfile.error);
		adoptedProfile = parsedProfile.adoptedProfile;
	}

	const manual = input.topics?.length
		? buildManualStudyPlan({
				title,
				topics: input.topics,
				excludedTopics: input.excludedTopics,
				permittedAids: input.permittedAids,
			})
		: null;
	if (input.nodes) assertValidRoadmap(input.nodes);
	if (input.modules) assertUniqueChapters(input.modules);
	const modules = input.modules !== undefined ? input.modules : (manual?.modules ?? []);
	const nodes = input.nodes ?? manual?.nodes ?? [];

	const goal: LearningGoal = {
		id,
		kind: input.kind,
		title,
		subject,
		...(input.description?.trim() ? { description: input.description.trim() } : {}),
		...(input.kind === "exam" && input.examDate ? { examDate: input.examDate } : {}),
		status: "active",
		materials: [],
		...(input.libraryRefs?.length ? { libraryRefs: input.libraryRefs } : {}),
		scopeContract: manual?.scopeContract ?? {
			summary: input.description?.trim() || "",
			includedTopics: nodes.map((node) => node.title),
			excludedTopics: input.excludedTopics ?? [],
			permittedAids: input.permittedAids ?? [],
			sourceAnchors: [],
		},
		modules,
		nodes,
		architectRounds: [],
		advisoryPivots: [],
		linkedSessionIds,
		linkedExamSimIds,
		linkedCardIds,
		...(adoptedProfile ? { adoptedProfile } : {}),
		createdAt: nowIso,
		updatedAt: nowIso,
	};

	// Auto-create & link M1 competencies for any initial manual nodes
	if (goal.nodes.length > 0) {
		goal.nodes = linkCompetenciesForNodes(goal, goal.nodes);
	}

	stores.goalsStore.saveGoal(goal);
	emitAppDbEvent("goals-changed", { goalId: goal.id });
	return goal;
}

function normalizeTopicKey(title: string): string {
	return title.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Reconcile incoming study-plan nodes against existing saved nodes so revising a
 * plan with the Coach preserves existing node IDs, linked competencies, and
 * session progress instead of orphaning them.
 */
export function reconcileNodesPreservingProgress(
	existingNodes: readonly RoadmapNode[],
	incomingNodes: readonly RoadmapNode[],
	positionalIds = false,
): RoadmapNode[] {
	assertValidRoadmap(incomingNodes);
	const byId = new Map(existingNodes.map((n) => [n.id, n]));
	const byTitle = new Map<string, RoadmapNode>();
	for (const node of existingNodes) {
		const key = normalizeTopicKey(node.title);
		if (key && !byTitle.has(key)) byTitle.set(key, node);
	}
	const claimedExistingIds = new Set<string>();
	const idRemap = new Map<string, string>();

	const merged = incomingNodes.map((incoming) => {
		let match: RoadmapNode | undefined;
		// Plans can reuse the manual builder's node_1, node_2, ... after a deletion.
		// Only stable IDs identify a renamed topic independently of its title.
		const idMatch = positionalIds || /^node_[1-9]\d*$/.test(incoming.id) ? undefined : byId.get(incoming.id);
		if (idMatch && !claimedExistingIds.has(idMatch.id)) {
			match = idMatch;
		} else {
			const titleMatch = byTitle.get(normalizeTopicKey(incoming.title));
			if (titleMatch && !claimedExistingIds.has(titleMatch.id)) {
				match = titleMatch;
			}
		}
		if (!match) {
			if (!byId.has(incoming.id)) return incoming;
			// A positional ID or a title match already occupies this saved identity.
			const id = `node_${randomUUID()}`;
			idRemap.set(incoming.id, id);
			return { ...incoming, id };
		}
		claimedExistingIds.add(match.id);
		if (incoming.id !== match.id) {
			idRemap.set(incoming.id, match.id);
		}
		const mergedCompetencyIds = Array.from(
			new Set([...match.competencyIds, ...incoming.competencyIds]),
		);
		return {
			...incoming,
			id: match.id,
			competencyIds: mergedCompetencyIds,
		};
	});

	const result = merged.map(node => ({
		...node,
		prerequisites: node.prerequisites.map(id => idRemap.get(id) ?? id),
	}));
	assertValidRoadmap(result);
	return result;
}

function linkCompetenciesForNodes(goal: LearningGoal, nodes: RoadmapNode[]): RoadmapNode[] {
	// A removed topic can still own requirements, assessments and historical proofs.
	// Do not give that identity to a new topic, even after an empty plan was saved.
	const reserved = new Set([
		...(goal.milestones ?? []).map(row=>row.nodeId),
		...(goal.milestoneHistory ?? []).flatMap(revision=>revision.criteria.map(row=>row.nodeId)),
		...(goal.selfAssessments ?? []).map(row=>row.nodeId),
	]);
	const current = new Set(goal.nodes.map(node=>node.id));
	if (nodes.some(node=>!current.has(node.id))) {
		for (const entry of stores.learnerStore.readEvidence()) {
			if (entry.goalId === goal.id && entry.roadmapNodeId) reserved.add(entry.roadmapNodeId);
		}
		const remap = new Map<string,string>();
		for (const node of nodes) {
			if (!current.has(node.id) && reserved.has(node.id)) remap.set(node.id,`node_${randomUUID()}`);
		}
		if (remap.size) nodes = nodes.map(node=>({...node,id:remap.get(node.id) ?? node.id,
			prerequisites:node.prerequisites.map(id=>remap.get(id) ?? id)}));
	}
	return nodes.map((node) => {
		if (node.competencyIds.length > 0) return node;
		const comp = ensureCompetency({
			subject: goal.subject,
			topic: node.title,
			title: node.title,
			goalId: goal.id,
			roadmapNodeId: node.id,
		});
		return { ...node, competencyIds: [comp.id] };
	});
}

/**
 * Before a goal's libraryRefs change, secure the PREVIOUS refs as the synced
 * baseline on linked legacy sessions that have none yet. Later syncs can then
 * tell revoked goal grants (in baseline, no longer in goal) apart from manual
 * extras added AFTER a baseline existed. Grants already allowed but outside
 * the previous refs have no provenance (manual pin or pre-baseline revocation
 * are indistinguishable), so seeding must park them in ambiguousIds and drop
 * them from effective access — a baseline derived from current state alone
 * must never promote them to manual extras on the next sync.
 */
function seedLegacyGoalSyncBaseline(goal: LearningGoal, previousGoalIds: string[]) {
	const previousSet = new Set(previousGoalIds);
	for (const summary of stores.chatStore.listChats()) {
		// D01: only sessions whose PRIMARY goal is this goal carry its library grants.
		// Sessions merely linked in as existing content from another goal must keep
		// their original settings and access untouched.
		if (summary.learningContext?.goalId !== goal.id) continue;
		const settings = summary.settings;
		if (!settings) continue;
		const access = settings.libraryAccess;
		if (!access || access.mode !== "selected") continue;
		if (Array.isArray(settings.goalLibrarySync?.syncedIds)) continue;
		const keptIds = access.allowedIds.filter((id) => previousSet.has(id));
		const parkedIds = access.allowedIds.filter((id) => !previousSet.has(id));
		const ambiguousIds = Array.from(
			new Set([
				...(settings.goalLibrarySync?.ambiguousIds ?? []).filter((id) => isValidLibraryEntryId(id)),
				...parkedIds,
			]),
		).filter((id) => !previousSet.has(id));
		stores.chatStore.saveSettings(summary.id, {
			...settings,
			libraryAccess: { mode: "selected", allowedIds: keptIds },
			goalLibrarySync: {
				...settings.goalLibrarySync,
				syncedIds: previousGoalIds,
				...(ambiguousIds.length > 0 ? { ambiguousIds } : {}),
			},
		});
	}
}

function assertUniqueChapters(modules: RoadmapModule[]) {
	if (new Set(modules.map(m => m.id)).size !== modules.length) throw new Error("Duplicate chapter ID.");
}

function assertValidRoadmap(nodes: readonly RoadmapNode[]) {
	const dag = validateRoadmapDag(nodes);
	if (new Set(nodes.map(n => n.id)).size !== nodes.length) throw new Error("Duplicate topic ID.");
	if (!dag.valid) throw new Error("These prerequisites would create a cycle.");
	if (dag.danglingPrerequisites.length) throw new Error("A prerequisite is missing from this plan.");
}

export function updateGoal(
	id: string,
	patch: Partial<{
		milestones: unknown;
		selfAssessment: { nodeId: string; level: "new" | "unsure" | "confident" | null };
		title: string;
		subject: string;
		description: string;
		examDate: string | null;
		status: GoalStatus;
		scopeContract: ScopeContract;
		modules: RoadmapModule[];
		nodes: RoadmapNode[];
		libraryRefs: LibraryRef[];
		sourceRules: NonNullable<LearningGoal["sourceRules"]>;
		linkedSessionIds: string[];
		linkedExamSimIds: string[];
		linkedCardIds: string[];
		adoptedProfile: GoalAdoptedProfile | null;
	}>,
): LearningGoal | null {
	const existing = stores.goalsStore.getGoal(id);
	if (!existing) return null;

	if (existing.status === "archived" && (patch.status !== "active" || Object.keys(patch).length !== 1)) {
		throw new Error("Restore this archived plan before making changes.");
	}
	if (patch.modules) assertUniqueChapters(patch.modules);

	const linkedSessionIds = patch.linkedSessionIds !== undefined ? dedupeIds(patch.linkedSessionIds) : undefined;
	const linkedExamSimIds = patch.linkedExamSimIds !== undefined ? dedupeIds(patch.linkedExamSimIds) : undefined;
	const linkedCardIds = patch.linkedCardIds !== undefined ? dedupeIds(patch.linkedCardIds) : undefined;
	assertValidGoalLinkIds({
		...(linkedSessionIds !== undefined ? { linkedSessionIds } : {}),
		...(linkedExamSimIds !== undefined ? { linkedExamSimIds } : {}),
		...(linkedCardIds !== undefined ? { linkedCardIds } : {}),
	});
	let adoptedProfile: GoalAdoptedProfile | null | undefined;
	if (patch.adoptedProfile !== undefined) {
		if (patch.adoptedProfile === null) {
			adoptedProfile = null;
		} else {
			const parsedProfile = parseGoalAdoptedProfileSnapshot(patch.adoptedProfile);
			if (!parsedProfile.ok) throw new Error(parsedProfile.error);
			adoptedProfile = parsedProfile.adoptedProfile;
		}
	}

	const next: LearningGoal = {
		...existing,
		...(patch.title !== undefined ? { title: patch.title.trim() || existing.title } : {}),
		...(patch.subject !== undefined ? { subject: patch.subject.trim() || existing.subject } : {}),
		...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
		...(patch.status !== undefined ? { status: patch.status } : {}),
		...(patch.scopeContract !== undefined ? { scopeContract: patch.scopeContract } : {}),
		...(patch.modules !== undefined ? { modules: patch.modules } : {}),
		...(patch.sourceRules !== undefined ? { sourceRules: patch.sourceRules } : {}),
		...(patch.libraryRefs !== undefined ? { libraryRefs: patch.libraryRefs, latestMaterialCoverage: undefined } : {}),
		...(linkedSessionIds !== undefined ? { linkedSessionIds } : {}),
		...(linkedExamSimIds !== undefined ? { linkedExamSimIds } : {}),
		...(linkedCardIds !== undefined ? { linkedCardIds } : {}),
		...(adoptedProfile !== undefined ? { adoptedProfile: adoptedProfile ?? undefined } : {}),
		updatedAt: new Date().toISOString(),
	};
	if (adoptedProfile === null) delete next.adoptedProfile;
	delete next.coachUndo;

	if (patch.examDate === null) {
		delete next.examDate;
	} else if (typeof patch.examDate === "string" && next.kind === "exam") {
		if (patch.examDate !== existing.examDate && isPastExamDate(patch.examDate)) {
			throw new Error("Exam date cannot be in the past.");
		}
		next.examDate = patch.examDate;
	}

	if (patch.nodes !== undefined) {
		assertValidRoadmap(patch.nodes);
		next.nodes = linkCompetenciesForNodes(next, patch.nodes);
		if (next.selfAssessments) next.selfAssessments = next.selfAssessments.filter(a => next.nodes.some(n => n.id === a.nodeId));
	}
	if (patch.milestones !== undefined) {
		const criteria = parseMilestones(next, patch.milestones);
		if (existing.milestones && JSON.stringify(existing.milestones) !== JSON.stringify(criteria)) {
			next.milestoneHistory = [...(existing.milestoneHistory ?? []), {at: next.updatedAt, criteria: existing.milestones}];
		}
		next.milestones = criteria;
	}
	if (patch.selfAssessment) {
		const { nodeId, level } = patch.selfAssessment;
		if (!next.nodes.some(n => n.id === nodeId)) throw new Error("Unknown topic");
		next.selfAssessments = (next.selfAssessments ?? []).filter(a => a.nodeId !== nodeId);
		if (level) next.selfAssessments.push({ nodeId, level, at: new Date().toISOString() });
	}

	if (patch.libraryRefs !== undefined) {
		const previousIds = existing.libraryRefs?.map((ref) => ref.id) ?? [];
		const nextIds = patch.libraryRefs.map((ref) => ref.id);
		if (JSON.stringify(previousIds) !== JSON.stringify(nextIds)) {
			seedLegacyGoalSyncBaseline(existing, previousIds);
			const removed = previousIds.filter(id => !nextIds.includes(id));
			if (removed.length || existing.revokedSourceIds?.length) {
				const active = new Set([...nextIds, ...goalSources(next).map(s => s.id)]);
				const revoked = new Set([...(existing.revokedSourceIds ?? []), ...removed]);
				if (removed.length) {
					next.sourceRevokedAt = Date.now();
					for (const source of goalSources(existing)) if (!active.has(source.id)) revoked.add(source.id);
					const rules = structuredClone(existing.sourceRules);
					next.sourceRules = rules?.filter(rule => active.has(rule.id));
					for (const { entries, conflict } of evidenceGroups(rules ?? [])) {
						if (conflict && entries.some(e => e.item.chosen && !active.has(e.rule.id))) {
							for (const { item } of entries) item.pending = true;
						}
					}
				}
				next.revokedSourceIds = [...revoked].filter(id => !active.has(id));
			}
		}
	}

	stores.goalsStore.saveGoal(next);
	emitAppDbEvent("goals-changed", { goalId: next.id });
	return next;
}

function buildGoalOrNodeWhere(
	goalId: string,
	exclusivelyDeletedNodeIds: ReadonlySet<string>,
): { whereSql: string; params: string[] } {
	const conditions = ["goal_id = ?"];
	const params: string[] = [goalId];
	if (exclusivelyDeletedNodeIds.size > 0) {
		const nodeIds = [...exclusivelyDeletedNodeIds];
		conditions.push(`(goal_id IS NULL AND roadmap_node_id IN (${nodeIds.map(() => "?").join(", ")}))`);
		params.push(...nodeIds);
	}
	return { whereSql: conditions.join(" OR "), params };
}

export function deleteGoal(id: string): boolean {
	return withAppTransaction((db) => {
		const existing = stores.goalsStore.getGoal(id);
		if (!stores.goalsStore.deleteGoal(id)) return false;
		const week = readWeek(db);
		if (week && (week.units.some(u => u.goalId === id) || week.settings.deadlines.some(d => d.goalId === id))) {
			week.units = week.units.filter(u => u.goalId !== id);
			week.settings.deadlines = week.settings.deadlines.filter(d => d.goalId !== id);
			saveWeek(db, week, week.updatedAt);
		}

		const deletedNodeIds = new Set((existing?.nodes ?? []).map((node) => node.id));
		// Roadmap node ids (node_1, node_2, ...) are only per-goal unique:
		// scope-architect.ts restarts numbering for every goal. A node may only
		// be scrubbed from competencies/chats/observations/evidence when NO
		// surviving goal still owns it.
		const remainingGoals = stores.goalsStore.listGoals();
		const survivingNodeIds = new Set(remainingGoals.flatMap((goal) => goal.nodes.map((node) => node.id)));
		const exclusivelyDeletedNodeIds = new Set(
			[...deletedNodeIds].filter((nodeId) => !survivingNodeIds.has(nodeId)),
		);
		const nowIso = new Date().toISOString();
		let learnerDirty = false;
		let simsDirty = false;
		let chatsDirty = false;
		let dailyGoalDirty = false;

		// Cascade 1: scrub the deleted goalId and exclusively-deleted roadmap
		// node ids from competencies so recommendations never point at dead goals.
		const comps = stores.learnerStore.listCompetencies();
		let compsDirty = false;
		const nextComps = comps.map((competency) => {
			const remainingGoalIds = competency.goalIds.filter((goalId) => goalId !== id);
			const stillOwnedNodeIds = new Set(
				remainingGoals
					.filter((goal) => remainingGoalIds.includes(goal.id))
					.flatMap((goal) => goal.nodes.map((node) => node.id)),
			);
			const nextNodeIds = competency.roadmapNodeIds.filter(
				(nodeId) => !deletedNodeIds.has(nodeId) || stillOwnedNodeIds.has(nodeId),
			);
			if (
				remainingGoalIds.length === competency.goalIds.length &&
				nextNodeIds.length === competency.roadmapNodeIds.length
			) {
				return competency;
			}
			compsDirty = true;
			return {
				...competency,
				goalIds: remainingGoalIds,
				roadmapNodeIds: nextNodeIds,
				updatedAt: nowIso,
			};
		});
		if (compsDirty) {
			stores.learnerStore.saveCompetencies(nextComps);
			learnerDirty = true;
		}

		// Cascade 2: detach the deleted goalId from linked mock exam simulations.
		for (const summary of stores.examSimStore.listSimulations()) {
			if (summary.goalId !== id) continue;
			const sim = stores.examSimStore.getSimulation(summary.id);
			if (!sim || sim.goalId !== id) continue;
			const { goalId: _droppedGoalId, ...rest } = sim;
			stores.examSimStore.saveSimulation({ ...rest, updatedAt: nowIso });
			simsDirty = true;
		}

		// Cascade 3: clear the goal link (column + learningContext JSON) on every
		// session that belonged to the deleted goal, and stale node-only links
		// whose node no surviving goal owns. Chats with another surviving goal
		// are never touched.
		// Before unlinking, persist the grants effective against the LAST valid
		// goal (sync is pure/idempotent): after decoupling the turn path reads
		// raw settings, so revoked/parked grants must already be excluded there.
		const deletedGoalIds = existing?.libraryRefs?.map((ref) => ref.id) ?? [];
		for (const summary of stores.chatStore.listChats()) {
			const context = summary.learningContext;
			if (!context) continue;
			if (context.goalId === id) {
				const synced = syncGoalLibraryAccess(
					summary.settings?.libraryAccess,
					summary.settings?.goalLibrarySync,
					deletedGoalIds,
				);
				stores.chatStore.saveSettings(summary.id, {
					...summary.settings,
					libraryAccess: synced.libraryAccess,
					goalLibrarySync: synced.goalLibrarySync,
				});
				const nextContext: SessionLearningContext = { ...context };
				delete nextContext.goalId;
				delete nextContext.roadmapNodeId;
				stores.chatStore.saveLearningContext?.(summary.id, nextContext);
				chatsDirty = true;
			} else if (
				!context.goalId &&
				context.roadmapNodeId &&
				exclusivelyDeletedNodeIds.has(context.roadmapNodeId)
			) {
				const nextContext: SessionLearningContext = { ...context };
				delete nextContext.roadmapNodeId;
				stores.chatStore.saveLearningContext?.(summary.id, nextContext);
				chatsDirty = true;
			}
		}
		// Chats whose SQL columns still reference the goal/node (either because
		// learning_context_json is NULL or because columns drifted from JSON)
		// are reconciled via saveLearningContext so columns and JSON stay aligned.
		// Never synthesize or overwrite settings_json on drifted/corrupt rows.
		const chatFilter = buildGoalOrNodeWhere(id, exclusivelyDeletedNodeIds);
		const staleChatRows = db
			.prepare(`SELECT id, learning_context_json FROM chats WHERE ${chatFilter.whereSql}`)
			.all(...chatFilter.params) as Array<{ id: string; learning_context_json: string | null }>;
		for (const row of staleChatRows) {
			let nextContext: SessionLearningContext = {};
			if (row.learning_context_json) {
				try {
					const parsed = JSON.parse(row.learning_context_json) as unknown;
					if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
						nextContext = { ...(parsed as SessionLearningContext) };
						if (nextContext.goalId === id) {
							delete nextContext.goalId;
							delete nextContext.roadmapNodeId;
						} else if (
							!nextContext.goalId &&
							nextContext.roadmapNodeId &&
							exclusivelyDeletedNodeIds.has(nextContext.roadmapNodeId)
						) {
							delete nextContext.roadmapNodeId;
						}
					}
				} catch {
					/* fall back to empty context to clear stale columns */
				}
			}
			stores.chatStore.saveLearningContext?.(row.id, nextContext);
			chatsDirty = true;
		}

		// Cascade 4: scrub goalId / deleted-node references from observations
		// (their payload JSON is the only carrier — the table has no columns).
		type ContextObservation = LearnerObservation & { goalId?: string; roadmapNodeId?: string };
		const observations = stores.learnerStore.listObservations() as ContextObservation[];
		let observationsDirty = false;
		const nextObservations = observations.map((observation) => {
			if (observation.goalId === id) {
				const next: ContextObservation = { ...observation };
				delete next.goalId;
				delete next.roadmapNodeId;
				next.updatedAt = nowIso;
				observationsDirty = true;
				return next;
			}
			if (
				!observation.goalId &&
				observation.roadmapNodeId &&
				exclusivelyDeletedNodeIds.has(observation.roadmapNodeId)
			) {
				const next: ContextObservation = { ...observation };
				delete next.roadmapNodeId;
				next.updatedAt = nowIso;
				observationsDirty = true;
				return next;
			}
			return observation;
		});
		if (observationsDirty) {
			stores.learnerStore.saveObservations(nextObservations);
			learnerDirty = true;
		}

		// Cascade 5: scrub the foreign-key COLUMNS and the mirrored payload JSON
		// of evidence rows in one transaction.
		const evidenceFilter = buildGoalOrNodeWhere(id, exclusivelyDeletedNodeIds);
		const evidenceRows = db
			.prepare(
				`SELECT id, goal_id, roadmap_node_id, payload_json FROM evidence WHERE ${evidenceFilter.whereSql}`,
			)
			.all(...evidenceFilter.params) as Array<{
			id: string;
			goal_id: string | null;
			roadmap_node_id: string | null;
			payload_json: string;
		}>;
		const updateEvidenceFull = db.prepare(
			"UPDATE evidence SET goal_id = ?, roadmap_node_id = ?, payload_json = ? WHERE id = ?",
		);
		const updateEvidenceColsOnly = db.prepare(
			"UPDATE evidence SET goal_id = ?, roadmap_node_id = ? WHERE id = ?",
		);
		for (const row of evidenceRows) {
			let payload: Record<string, unknown> | null = null;
			try {
				const parsed = JSON.parse(row.payload_json) as unknown;
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					payload = parsed as Record<string, unknown>;
				}
			} catch {
				/* unreadable payload: still clear the SQL FK columns without corrupting payload_json */
			}
			const payloadGoalId = payload && typeof payload.goalId === "string" ? payload.goalId : undefined;
			const payloadNodeId = payload && typeof payload.roadmapNodeId === "string" ? payload.roadmapNodeId : undefined;
			let nextGoalId = row.goal_id;
			let nextNodeId = row.roadmap_node_id;
			if (payloadGoalId === id || row.goal_id === id) {
				if (payload) {
					delete payload.goalId;
					delete payload.roadmapNodeId;
				}
				nextGoalId = null;
				nextNodeId = null;
			} else if (
				!payloadGoalId &&
				!row.goal_id &&
				((payloadNodeId && exclusivelyDeletedNodeIds.has(payloadNodeId)) ||
					(row.roadmap_node_id && exclusivelyDeletedNodeIds.has(row.roadmap_node_id)))
			) {
				if (payload) {
					delete payload.roadmapNodeId;
				}
				nextNodeId = null;
			} else {
				continue;
			}
			if (payload) {
				updateEvidenceFull.run(nextGoalId, nextNodeId, JSON.stringify(payload), row.id);
			} else {
				updateEvidenceColsOnly.run(nextGoalId, nextNodeId, row.id);
			}
			learnerDirty = true;
		}

		// Cascade 6: detach the deleted goalId from daily-goal time entries and the active timer.
		const dailyState = stores.dailyGoalStore.readState();
		if (dailyState) {
			const dailyEntries = dailyState.entries.map((entry): DailyGoalEntry => {
				if (entry.goalId !== id) return entry;
				const { goalId: _droppedGoalId, ...rest } = entry;
				dailyGoalDirty = true;
				return { ...rest, updatedAt: nowIso };
			});
			let dailyTimer = dailyState.timer;
			if (dailyTimer.goalId === id) {
				const { goalId: _droppedGoalId, ...rest } = dailyTimer;
				dailyTimer = rest;
				dailyGoalDirty = true;
			}
			if (dailyGoalDirty) {
				stores.dailyGoalStore.writeState({ ...dailyState, updatedAt: nowIso, timer: dailyTimer, entries: dailyEntries });
			}
		}

		// Events are queued and flushed only after COMMIT; a rollback emits none.
		if (learnerDirty) emitAppDbEvent("learner-memory-changed", {});
		if (simsDirty) emitAppDbEvent("exam-sim-changed", {});
		if (chatsDirty) emitAppDbEvent("chats-changed", {});
		if (dailyGoalDirty) emitAppDbEvent("daily-goal-changed", {});
		emitAppDbEvent("goals-changed", { goalId: id });
		return true;
	});
}

/** Attach an uploaded study file (PDF, image, text/Markdown/LaTeX/code, HTML, notebook, Office/EPUB) and inspect it for transparent coverage. */
export async function attachMaterialToGoal(goalId: string, attachmentId: string): Promise<{
	goal: LearningGoal;
	coverage: ScopeMaterialCoverage;
} | null> {
	return withLongRunningProfileOperation("goal-attach-material", async () => {
	const goal = stores.goalsStore.getGoal(goalId);
	if (!goal) return null;
	assertGoalNotArchived(goal);
	const loaded = readAttachmentBytes(attachmentId);
	if (!loaded) throw new Error("Uploaded file could not be found.");

	const nowIso = new Date().toISOString();
	let coverage: ScopeMaterialCoverage;

	if (loaded.meta.mimeType === "application/pdf") {
		const inspected = await inspectPdfBytes(new Uint8Array(loaded.bytes), {
			renderVision: false,
		});
		const visualTotal = inspected.summary.scannedPages + inspected.summary.annotatedPages;
		coverage = {
			attachmentId,
			filename: loaded.meta.filename,
			addedAt: nowIso,
			pageCount: inspected.pageCount,
			textPages: inspected.summary.textPages,
			scannedPages: inspected.summary.scannedPages,
			annotatedPages: inspected.summary.annotatedPages,
			emptyPages: inspected.summary.emptyPages,
			unreadablePages: inspected.summary.unreadablePages,
			warnings: inspected.warnings,
			pages: inspected.pages,
			format: "pdf",
			status: inspected.pageCount === 0 ? "unreadable" : "full",
			unitKind: "pages",
			unitsTotal: inspected.pageCount,
			unitsIncluded: inspected.pageCount,
			charsTotal: inspected.combinedMarkdown.length,
			charsIncluded: inspected.combinedMarkdown.length,
			visualAssetsTotal: visualTotal,
			visualAssetsInspected: 0,
		};
	} else if (loaded.meta.mimeType.startsWith("image/")) {
		coverage = {
			attachmentId,
			filename: loaded.meta.filename,
			addedAt: nowIso,
			pageCount: 1,
			textPages: 0,
			scannedPages: 1,
			annotatedPages: 0,
			emptyPages: 0,
			unreadablePages: 0,
			warnings: [],
			format: attachmentExtensionOf(loaded.meta.filename) || "image",
			status: "full",
			unitKind: "images",
			unitsTotal: 1,
			unitsIncluded: 1,
			charsTotal: 0,
			charsIncluded: 0,
			visualAssetsTotal: 1,
			visualAssetsInspected: 0,
		};
	} else if (isTextAttachmentMime(loaded.meta.mimeType) || isDocumentAttachmentMime(loaded.meta.mimeType)) {
		const extracted = await extractDocumentFromBytes(loaded.bytes, loaded.meta.mimeType, loaded.meta.filename);
		const unreadable = extracted.charsTotal === 0 && extracted.visualAssets.length === 0 && extracted.warnings.length > 0;
		coverage = {
			attachmentId,
			filename: loaded.meta.filename,
			addedAt: nowIso,
			pageCount: Math.max(1, extracted.unitKind === "pages" || extracted.unitKind === "slides" ? extracted.unitsTotal : 1),
			textPages: unreadable ? 0 : 1,
			scannedPages: 0,
			annotatedPages: 0,
			emptyPages: extracted.charsTotal === 0 && extracted.visualAssets.length === 0 ? 1 : 0,
			unreadablePages: unreadable ? 1 : 0,
			warnings: extracted.warnings,
			format: extracted.format,
			status: unreadable ? "unreadable" : "full",
			unitKind: extracted.unitKind,
			unitsTotal: extracted.unitsTotal,
			unitsIncluded: unreadable ? 0 : extracted.unitsTotal,
			charsTotal: extracted.charsTotal,
			charsIncluded: extracted.charsTotal,
			visualAssetsTotal: extracted.visualAssets.length + extracted.unsupportedVisualCount,
			visualAssetsInspected: 0,
		};
	} else {
		throw new Error(`Unsupported study material format: ${loaded.meta.mimeType}`);
	}

	return enqueueSqliteGoalWork(() => {
		const fresh = stores.goalsStore.getGoal(goalId);
		if (!fresh) return null;
		assertGoalNotArchived(fresh);
		const materials = [
			...fresh.materials.filter((m) => m.attachmentId !== attachmentId),
			coverage,
		];
		const updated: LearningGoal = { ...fresh, materials, updatedAt: new Date().toISOString() };
		stores.goalsStore.saveGoal(updated);
		emitAppDbEvent("goals-changed", { goalId });
		return { goal: updated, coverage };
	});
	});
}

async function gatherGoalMaterials(
	goal: LearningGoal,
	allowVision: boolean,
	includeToolGuidance = false,
): Promise<{
	sources: MaterialBundleSource[];
	text: string;
	images: ArchitectMaterialImage[];
	coverage: MaterialCoverageEntry[];
	warnings: string[];
	caches?: AssembledMaterialBundle["caches"];
}> {
	const attachmentSources: MaterialBundleSource[] = goal.materials.map((mat) => ({
		sourceKind: "attachment",
		sourceId: mat.attachmentId,
		displayName: mat.filename,
	}));
	const allSources = [...attachmentSources, ...expandLibraryRefsToMaterialSources(goal.libraryRefs)];
	const bundle = await assembleMaterialBundle(allSources, {
		maxTextChars: 48_000,
		maxImages: 10,
		supportsVision: allowVision,
		includeToolGuidance,
	});
	return {
		sources: allSources,
		text: [sourceBrief(goal, allSources), bundle.text].filter(Boolean).join("\n\n"),
		images: bundle.images,
		coverage: bundle.coverage,
		warnings: bundle.warnings,
		caches: bundle.caches,
	};
}

type GoalArchitectAction =
	| { type: "ask_questions"; extraContext?: string; engine?: PiEngine }
	| { type: "submit_answers"; round: number; answers: Record<string, { text?: string; selectedOptions?: string[] }> }
	| { type: "generate_plan"; extraContext?: string; engine?: PiEngine }
	| { type: "generate_manual"; topics: string[]; excludedTopics?: string[]; permittedAids?: string[] }
	| {
		type: "coach_chat";
		message: string;
		forceDraft?: boolean;
		attachments?: string[];
		sendId?: string;
		model?: ResolvedModelSpec;
		engine?: PiEngine;
	}
	| { type: "coach_preferences"; preferences: NonNullable<LearningGoal["coachPreferences"]> }
	| { type: "undo_draft"; revision: string }
	| { type: "discard_draft"; revision: string }
	| { type: "apply_draft"; draft?: ScopeCoachDraftPlan; revision?: string };

type GoalArchitectResult = {
	goal: LearningGoal;
	readyToGenerate?: boolean;
	rationale?: string;
	warnings?: string[];
	coachMessage?: ScopeCoachMessage;
};

const GOAL_ACTIVE_COACH_SENDS_KEY = "__lhGoalActiveCoachSends_v1";

function activeCoachSends(): Map<string, Promise<GoalArchitectResult>> {
	const g = globalThis as Record<string, unknown>;
	return (g[GOAL_ACTIVE_COACH_SENDS_KEY] ??= new Map<string, Promise<GoalArchitectResult>>()) as Map<
		string,
		Promise<GoalArchitectResult>
	>;
}

export function runGoalArchitect(goalId: string, action: GoalArchitectAction): Promise<GoalArchitectResult> {
	if (action.type !== "coach_chat" || !action.sendId) return runGoalArchitectAction(goalId, action);
	const key = JSON.stringify([goalId, action.sendId]);
	const sends = activeCoachSends();
	const active = sends.get(key);
	if (active) return active;
	const pending = runGoalArchitectAction(goalId, action).finally(() => { sends.delete(key); });
	sends.set(key, pending);
	return pending;
}

function editableGoal(goalId: string): LearningGoal {
	const goal = stores.goalsStore.getGoal(goalId);
	if (!goal) throw new Error("Goal not found.");
	assertGoalNotArchived(goal);
	return goal;
}

async function runGoalArchitectAction(goalId: string, action: GoalArchitectAction): Promise<GoalArchitectResult> {
	const goal = editableGoal(goalId);
	const nowIso = new Date().toISOString();

	if (action.type === "coach_preferences" || action.type === "undo_draft" || action.type === "discard_draft") {
		return enqueueSqliteGoalWork(() => {
			const fresh = editableGoal(goalId);
			const updatedAt = new Date(Math.max(Date.now(), Date.parse(fresh.updatedAt) + 1)).toISOString();
			let updated: LearningGoal;
			if (action.type === "coach_preferences") {
				updated = { ...fresh, coachPreferences: action.preferences, updatedAt };
			} else {
				if (fresh.updatedAt !== action.revision) throw new Error("Plan changed. Reload before continuing.");
				if (action.type === "undo_draft") {
					if (fresh.coachUndo?.appliedAt !== fresh.updatedAt) throw new Error("Plan changed. Reload before continuing.");
					updated = { ...fresh, ...fresh.coachUndo.previous, coachUndo: undefined, updatedAt };
				} else {
					updated = { ...fresh, draftPlan: undefined, updatedAt };
				}
			}
			stores.goalsStore.saveGoal(updated);
			emitAppDbEvent("goals-changed", { goalId });
			return { goal: updated };
		});
	}

	if (action.type === "apply_draft") {
		return enqueueSqliteGoalWork(() => {
			const fresh = editableGoal(goalId);
			if (action.revision !== undefined && action.revision !== fresh.updatedAt) throw new Error("Plan changed. Reload before continuing.");
			const appliedAt = new Date(Math.max(Date.now(), Date.parse(fresh.updatedAt) + 1)).toISOString();
			const draft = action.draft ?? fresh.draftPlan;
			if (!draft || draft.nodes.length === 0) {
				throw new Error("No study plan draft to save yet.");
			}
			assertUniqueChapters(draft.modules);
			const reconciledNodes = reconcileNodesPreservingProgress(fresh.nodes, draft.nodes);
			const linkedNodes = linkCompetenciesForNodes(fresh, reconciledNodes);
			const updated: LearningGoal = {
				...fresh,
				scopeContract: { ...draft.scopeContract, confirmedAt: nowIso },
				modules: draft.modules,
				nodes: linkedNodes,
				draftPlan: undefined,
				coachUndo: { appliedAt, previous: { modules: fresh.modules, nodes: fresh.nodes, scopeContract: fresh.scopeContract } },
				updatedAt: appliedAt,
			};
			stores.goalsStore.saveGoal(updated);
			emitAppDbEvent("goals-changed", { goalId });
			emitAppDbEvent("learner-memory-changed", {});
			return { goal: updated, readyToGenerate: true, rationale: "Study plan saved!" };
		});
	}

	if (action.type === "submit_answers") {
		return enqueueSqliteGoalWork(() => {
			const fresh = editableGoal(goalId);
			const rounds = fresh.architectRounds.map((r) => {
				if (r.round !== action.round) return r;
				return {
					...r,
					answeredAt: nowIso,
					questions: r.questions.map((q) => {
						const ans = action.answers[q.id];
						return ans
							? {
									...q,
									...(ans.text !== undefined ? { answerText: ans.text } : {}),
									...(ans.selectedOptions !== undefined ? { selectedOptions: ans.selectedOptions } : {}),
								}
							: q;
					}),
				};
			});
			const updated: LearningGoal = { ...fresh, architectRounds: rounds, updatedAt: nowIso };
			stores.goalsStore.saveGoal(updated);
			emitAppDbEvent("goals-changed", { goalId });
			return { goal: updated };
		});
	}

	if (action.type === "generate_manual") {
		return enqueueSqliteGoalWork(() => {
			const fresh = editableGoal(goalId);
			const plan = buildManualStudyPlan({
				title: fresh.title,
				topics: action.topics,
				excludedTopics: action.excludedTopics,
				permittedAids: action.permittedAids,
			});
			const reconciledNodes = reconcileNodesPreservingProgress(fresh.nodes, plan.nodes, true);
			const linkedNodes = linkCompetenciesForNodes(fresh, reconciledNodes);
			const updated: LearningGoal = {
				...fresh,
				scopeContract: { ...plan.scopeContract, confirmedAt: nowIso },
				modules: plan.modules,
				nodes: linkedNodes,
				updatedAt: nowIso,
			};
			stores.goalsStore.saveGoal(updated);
			emitAppDbEvent("goals-changed", { goalId });
			emitAppDbEvent("learner-memory-changed", {});
			return { goal: updated, readyToGenerate: true, rationale: "Study plan created from your topics." };
		});
	}

	// Class A: every remaining branch calls an LLM/provider (coach chat,
	// architect questions, full plan generation) before its final store write.
	return withLongRunningProfileOperation(`goal-architect:${action.type}`, async () => {
	const coachReplyId = action.type === "coach_chat" && action.sendId ? `reply_${action.sendId}` : undefined;
	if (coachReplyId) {
		const savedReply = goal.coachMessages?.find((message) => message.id === coachReplyId && message.role === "assistant");
		if (savedReply) return { goal, coachMessage: savedReply, readyToGenerate: Boolean(savedReply.proposedPlan) };
	}
	const engine = guardGoalEngine(goal, action.engine ?? resolveConfiguredRoleEngine("scopeArchitect", {
		background: false,
		...(action.type === "coach_chat" ? { model: action.model } : {}),
	}));
	const supportsVision = engine.model.input?.includes("image") ?? false;
	const gathered = await gatherGoalMaterials(goal, supportsVision, action.type === "coach_chat");

	if (action.type === "coach_chat") {
		const existingCompetencies = stores.learnerStore.listCompetencies();
		const trimmedUserText = action.message.trim();
		const userMsg: ScopeCoachMessage | null = trimmedUserText
			? {
					id: action.sendId ? `user_${action.sendId}` : `cm_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`,
					role: "user",
					content: trimmedUserText,
					at: nowIso,
					...(action.attachments?.length ? { attachments: action.attachments } : {}),
				}
			: null;
		const priorHistory = (goal.coachMessages ?? []).filter(m => !goal.sourceRevokedAt || Date.parse(m.at) > goal.sourceRevokedAt);
		const coverageTracker = createOnDemandCoverageTracker();
		const materialTools =
			gathered.sources.length > 0
				? createGoalMaterialTools(gathered.sources, {
						supportsVision,
						imageResizeOptions: engine.model.inputLimits?.images?.resize,
						initialCaches: gathered.caches,
						onMaterialInspected: coverageTracker.onMaterialInspected,
					})
				: undefined;
		const turn = await coachStudyPlanTurn({
			engine,
			goal: goal.sourceRevokedAt ? { ...goal, draftPlan: undefined } : goal,
			history: priorHistory,
			userMessage:
				trimmedUserText ||
				`Draft a complete study plan for ${goal.title} based on our conversation and attached materials, matching the student's language.`,
			materialsText: gathered.text,
			materialImages: gathered.images,
			materialTools,
			existingCompetencies,
			forceDraft: action.forceDraft,
		});
		const finalCoverage = coverageTracker.applyToCoverage(gathered.coverage);
		const assistantMsg: ScopeCoachMessage = {
			id: coachReplyId ?? `cm_${(Date.now() + 1).toString(36)}_${randomUUID().slice(0, 6)}`,
			role: "assistant",
			content: turn.reply,
			at: new Date().toISOString(),
			...(turn.suggestedReplies.length > 0 ? { suggestedReplies: turn.suggestedReplies } : {}),
			...(turn.proposedPlan
				? {
						proposedPlan: {
							...turn.proposedPlan,
							...(gathered.warnings.length > 0 ? { warnings: gathered.warnings } : {}),
						},
					}
				: {}),
		};
		return enqueueSqliteGoalWork(() => {
			const fresh = editableGoal(goalId);
			assertCurrentSources(goal);
			const nextMessages = [
				...(fresh.coachMessages ?? []),
				...(userMsg ? [userMsg] : []),
				assistantMsg,
			];
			const updated: LearningGoal = {
				...fresh,
				coachMessages: nextMessages,
				...(finalCoverage.length > 0 ? { latestMaterialCoverage: finalCoverage } : {}),
				...(assistantMsg.proposedPlan ? { draftPlan: assistantMsg.proposedPlan } : {}),
				updatedAt: assistantMsg.at,
			};
			stores.goalsStore.saveGoal(updated);
			emitAppDbEvent("goals-changed", { goalId });
			return {
				goal: updated,
				coachMessage: assistantMsg,
				readyToGenerate: Boolean(assistantMsg.proposedPlan),
				...(gathered.warnings.length > 0 ? { warnings: gathered.warnings } : {}),
			};
		});
	}

	const materialsText = [gathered.text, action.extraContext?.trim() ?? ""].filter(Boolean).join("\n\n");
	const existingCompetencies = stores.learnerStore.listCompetencies();

	const cutoff = goal.sourceRevokedAt;
	const planningGoal = cutoff ? { ...goal, architectRounds: goal.architectRounds.filter(round => Date.parse(round.createdAt) > cutoff) } : goal;
	if (action.type === "ask_questions") {
		const res = await proposeArchitectQuestions({
			engine,
			goal: planningGoal,
			materialsText,
			materialImages: gathered.images,
			existingCompetencies,
		});
		if (!res.readyToGenerate && res.questions.length > 0) {
			return enqueueSqliteGoalWork(() => {
				const fresh = editableGoal(goalId);
				assertCurrentSources(goal);
				const nextRound = fresh.architectRounds.length + 1;
				const updated: LearningGoal = {
					...fresh,
					architectRounds: [
						...fresh.architectRounds,
						{ round: nextRound, questions: res.questions, createdAt: nowIso },
					],
					updatedAt: nowIso,
				};
				stores.goalsStore.saveGoal(updated);
				emitAppDbEvent("goals-changed", { goalId });
				return {
					goal: updated,
					readyToGenerate: false,
					rationale: res.rationale,
					...(gathered.warnings.length > 0 ? { warnings: gathered.warnings } : {}),
				};
			});
		}
		return {
			goal,
			readyToGenerate: true,
			rationale: res.rationale,
			...(gathered.warnings.length > 0 ? { warnings: gathered.warnings } : {}),
		};
	}

	// action.type === "generate_plan" — LLM runs outside serial queue, save runs atomically inside.
	const plan = await generateStudyPlan({
		engine,
		goal: planningGoal,
		materialsText,
		materialImages: gathered.images,
		existingCompetencies,
	});
	return enqueueSqliteGoalWork(() => {
		const fresh = editableGoal(goalId);
		assertCurrentSources(goal);
		const reconciledNodes = reconcileNodesPreservingProgress(fresh.nodes, plan.nodes);
		const linkedNodes = linkCompetenciesForNodes(fresh, reconciledNodes);
		const updated: LearningGoal = {
			...fresh,
			scopeContract: plan.scopeContract,
			modules: plan.modules,
			nodes: linkedNodes,
			...(gathered.coverage.length > 0 ? { latestMaterialCoverage: gathered.coverage } : {}),
			updatedAt: nowIso,
		};
		stores.goalsStore.saveGoal(updated);
		emitAppDbEvent("goals-changed", { goalId });
		emitAppDbEvent("learner-memory-changed", {});
		return {
			goal: updated,
			readyToGenerate: true,
			...(gathered.warnings.length > 0 ? { warnings: gathered.warnings } : {}),
		};
	});
	});
}

function topicTeachingChats(goal: LearningGoal) {
	const chats = new Map<string, { id: string; title: string; hasMessages: boolean }>();
	const nodeIds = new Set(goal.nodes.map((node) => node.id));
	for (const id of goal.linkedSessionIds ?? []) {
		const chat = stores.chatStore.getChat(id);
		const nodeId = isGoalTopicTeachingChat(chat, goal.id, nodeIds);
		if (!chat || !nodeId) continue;
		const existing = chats.get(nodeId);
		const hasMessages = chat.messages.length > 0;
		if (!existing || (!existing.hasMessages && hasMessages)) chats.set(nodeId, { id: chat.id, title: chat.title, hasMessages });
	}
	return chats;
}

function sameLibrarySync(
	aAccess: SessionLibraryAccess | undefined,
	aSync: GoalLibrarySyncMeta | undefined,
	bAccess: SessionLibraryAccess,
	bSync: GoalLibrarySyncMeta,
): boolean {
	if (!aAccess || !aSync) return false;
	return (
		aAccess.mode === bAccess.mode &&
		JSON.stringify(aAccess.allowedIds) === JSON.stringify(bAccess.allowedIds) &&
		Boolean(aSync.userRestricted) === Boolean(bSync.userRestricted) &&
		JSON.stringify(aSync.syncedIds) === JSON.stringify(bSync.syncedIds) &&
		JSON.stringify(aSync.ambiguousIds ?? []) === JSON.stringify(bSync.ambiguousIds ?? [])
	);
}

/**
 * Synchronizes a goal-linked chat's Study Library access with its parent goal's current
 * `libraryRefs` without widening explicit learner restrictions (`mode === "off"` or
 * `userRestricted: true`). Persists the updated settings if changed.
 */
export function syncChatLibraryAccessWithGoal(chat: ChatRecord): SessionLibraryAccess | undefined {
	const goalId = chat.learningContext?.goalId;
	if (!goalId) return chat.settings?.libraryAccess;
	const goal = stores.goalsStore.getGoal(goalId);
	if (!goal) return chat.settings?.libraryAccess;
	const goalAllowedIds = goal.libraryRefs?.map((ref) => ref.id) ?? [];
	const synced = syncGoalLibraryAccess(chat.settings?.libraryAccess, chat.settings?.goalLibrarySync, goalAllowedIds);
	if (!sameLibrarySync(chat.settings?.libraryAccess, chat.settings?.goalLibrarySync, synced.libraryAccess, synced.goalLibrarySync)) {
		stores.chatStore.saveSettings(chat.id, {
			...chat.settings,
			libraryAccess: synced.libraryAccess,
			goalLibrarySync: synced.goalLibrarySync,
		});
	}
	// Subtract revoked files even when a wider session grant covers them.
	// Keep the learner's saved selection intact for future turns.
	if (goal.revokedSourceIds?.length && synced.libraryAccess.mode !== "off") {
		const revoked = new Set(goal.revokedSourceIds);
		// Explicit file re-grants survive sync as manual extras.
		if (synced.libraryAccess.mode === "selected") {
			for (const id of synced.libraryAccess.allowedIds) revoked.delete(id);
		}
		const files = expandSessionLibraryAccessToMaterialSources(synced.libraryAccess);
		if (files.some(file => revoked.has(file.sourceId))) {
			return { mode: "selected", allowedIds: files.map(file => file.sourceId).filter(id => !revoked.has(id)) };
		}
	}
	return synced.libraryAccess;
}

/** Direct core session launch for a goal / roadmap node (replaces private sessionStorage hacks). */
export function launchGoalSession(
	goalId: string,
	options: {
		nodeId?: string;
		mode: "teach" | "practice" | "blind_retest" | "contrast_drill" | "refresh_check";
		fresh?: boolean;
		priorKnowledgeCheck?: boolean;
		title?: string;
		openingPrompt?: string;
		competencyIds?: string[];
		hiddenWatchpointIds?: string[];
	},
): { chatId: string; title: string; openingPrompt: string; resumed?: true } {
	return withAppTransaction(() => {
		const goal = editableGoal(goalId);
		const node = options.nodeId ? goal.nodes.find((n) => n.id === options.nodeId) : undefined;
		if (options.priorKnowledgeCheck && (!node || options.mode !== "blind_retest")) throw new Error("Invalid topic check");
		const kind = options.mode === "teach" ? undefined : ("practice" as const);
		const intent: SessionIntent = options.mode;

		const topicTitle = node?.title ?? goal.title;
		const titlePrefix =
			options.mode === "blind_retest"
				? "Check"
				: options.mode === "contrast_drill"
					? "Weak Spots"
					: options.mode === "refresh_check"
						? "Review"
						: options.mode === "practice"
							? "Practice"
							: goal.subject;
		const title = options.title?.trim() || `${titlePrefix}: ${topicTitle}`;

		const compIds = options.competencyIds?.length ? options.competencyIds : (node?.competencyIds ?? []);
		const hiddenWatchpointIds =
			options.hiddenWatchpointIds?.length
				? options.hiddenWatchpointIds
				: options.mode === "blind_retest" || options.mode === "contrast_drill"
					? stores.learnerStore
							.listWatchpoints()
							.filter(
								(w) =>
									w.status === "active" &&
									(w.competencyIds.some((id) => compIds.includes(id)) ||
										w.subject.toLowerCase() === goal.subject.toLowerCase()),
							)
							.map((w) => w.id)
					: undefined;

		const learningContext: SessionLearningContext = {
			...(options.priorKnowledgeCheck ? { priorKnowledgeCheck: true } : {}),
			goalId: goal.id,
			...(node ? { roadmapNodeId: node.id } : {}),
			subject: goal.subject,
			...(node ? { topic: node.title } : {}),
			competencyIds: compIds,
			sessionIntent: intent,
			...(hiddenWatchpointIds?.length ? { hiddenWatchpointIds } : {}),
		};

		const materialNames = (goal.materials ?? []).map((m) => m.filename).filter(Boolean).slice(0, 6);
		const visibleMaterialNames = materialNames.length > 0 && !(goal.libraryRefs?.length) ? materialNames : undefined;

		const openingPrompt =
			options.openingPrompt?.trim() ||
			buildSessionOpeningPrompt({
				priorKnowledgeCheck: options.priorKnowledgeCheck,
				mode: options.mode,
				topicTitle,
				subject: goal.subject,
				goalTitle: goal.title,
				nodeDescription: node?.description,
				operators: node?.operators,
				excludedTopics: goal.scopeContract.excludedTopics,
				materialNames: visibleMaterialNames,
				languageContext: [
					...goal.scopeContract.includedTopics,
					...goal.scopeContract.permittedAids,
				],
			});

		const allowedIds = goal.libraryRefs?.map((ref) => ref.id) ?? [];

		// E2-A: Auto-resume the matching teaching lesson for the same goal + node regardless of
		// openingPrompt, unless the learner explicitly requested a fresh start (`fresh: true`).
		// Independent checks and practice modes always start fresh without prior solutions.
		const existing =
			node && options.mode === "teach" && !options.fresh
				? topicTeachingChats(goal).get(node.id)
				: undefined;
		if (existing && node) {
			const existingChat = stores.chatStore.getChat(existing.id);
			if (existingChat) {
				const prevCtx = existingChat.learningContext ?? {};
				const syncedContext: SessionLearningContext = {
					...prevCtx,
					goalId: goal.id,
					roadmapNodeId: node.id,
					subject: goal.subject,
					topic: node.title,
					competencyIds: node.competencyIds.length > 0 ? node.competencyIds : (prevCtx.competencyIds ?? compIds),
					sessionIntent: "teach",
				};
				if (JSON.stringify(prevCtx) !== JSON.stringify(syncedContext)) {
					stores.chatStore.saveLearningContext?.(existingChat.id, syncedContext);
				}
				const synced = syncGoalLibraryAccess(existingChat.settings?.libraryAccess, existingChat.settings?.goalLibrarySync, allowedIds);
				if (!sameLibrarySync(existingChat.settings?.libraryAccess, existingChat.settings?.goalLibrarySync, synced.libraryAccess, synced.goalLibrarySync)) {
					stores.chatStore.saveSettings(existingChat.id, {
						...existingChat.settings,
						libraryAccess: synced.libraryAccess,
						goalLibrarySync: synced.goalLibrarySync,
					});
				}
			}
			return {
				chatId: existing.id,
				title: existing.title,
				openingPrompt: existing.hasMessages ? "" : openingPrompt,
				resumed: true,
			};
		}

		const preferences = stores.settingsStore.readSettings();
		const defaults = preferences?.general?.practiceDefaults ?? defaultPractice;
		const hasMaterial = options.mode === "practice" && allowedIds.length > 0 && expandLibraryRefsToMaterialSources(goal.libraryRefs).length > 0;
		const chat = stores.chatStore.createChat(title, kind, learningContext, true);
		const strong = preferences?.models?.strong;
		stores.chatStore.saveSettings(chat.id, {
			...(strong?.model ? { model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel } : {}),
			...(options.priorKnowledgeCheck ? { practice: { ...defaultPractice, count: 1 } } : {}),
			...(options.mode === "practice" ? { practice: { ...defaults,
				formats: hasMaterial ? defaults.formats : defaults.formats.filter(f => f !== "Material-based"),
				source: hasMaterial ? "Similar" as const : "Mixed" as const } } : {}),
			libraryAccess: { mode: "selected", allowedIds },
			goalLibrarySync: { syncedIds: allowedIds },
		});

		const updatedGoal: LearningGoal = {
			...goal,
			linkedSessionIds: [chat.id, ...(goal.linkedSessionIds ?? []).filter((id) => id !== chat.id)],
			updatedAt: new Date().toISOString(),
		};
		stores.goalsStore.saveGoal(updatedGoal);
		emitAppDbEvent("goals-changed", { goalId: goal.id });

		return { chatId: chat.id, title: chat.title, openingPrompt };
	});
}
