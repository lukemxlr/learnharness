/**
 * M3 Exams, Free Learning Goals, Study Plan Architect & Direct Session Launch Service (Zone-4 server layer).
 */

import { randomUUID } from "node:crypto";
import { PATHS } from "../../config.ts";
import {
	attachmentExtensionOf,
	isDocumentAttachmentMime,
	isTextAttachmentMime,
} from "../core/contracts/attachments.ts";
import {
	isGoalTopicTeachingChat,
	type GoalKind,
	type GoalStatus,
	type GoalWithReadiness,
	type LearningGoal,
	type MaterialCoverageEntry,
	type MaterialWorth,
	type MaterialWorthOverride,
	MATERIAL_OVERRIDE_NOTE_MAX,
	MATERIAL_OVERRIDES_MAX,
	type RoadmapModule,
	type RoadmapNode,
	type ScopeCoachDraftPlan,
	type ScopeCoachMessage,
	type ScopeContract,
	type ScopeMaterialCoverage,
} from "../core/contracts/goals.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type {
	CompetencyDerivedState, CompetencyRecord, LearnerMemorySnapshot, LearnerObservation, PlannedSession, PlannedSessionSource,
	PlannedSourceDrop, SessionIntent, SessionLearningContext, Watchpoint,
} from "../core/contracts/learner.ts";
import { withAppTransaction, emitAppDbEvent } from "../store/sqlite/db.ts";
import { applyExamOverlaps, examAnalysisDocuments, inspectStudySources, matchCourseReadings, rateMaterials, studyDigest, suggestSources, type IndexedDocument } from "./study-index.ts";
import { courseLanguage, isMockTopic, type StudyCourse, type StudyTopic, type TopicReview } from "../core/goals/study-planner.ts";
import { sessionBudgetNote, type StudyBudget } from "../core/goals/study-now.ts";
import { analyzeExams, summarizeExamAnalysis } from "../core/goals/exam-analysis.ts";
import { nodeMasteryStatus, sanitizeRoadmapNodes } from "../core/goals/dag.ts";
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
import { expandLibraryRefsToMaterialSources, expandSessionLibraryAccessToMaterialSources, reconcileLibraryCatalog } from "./library.ts";
import { isValidLibraryEntryId, syncGoalLibraryAccess, type GoalLibrarySyncMeta, type LibraryCatalog, type LibraryRef, type SessionLibraryAccess } from "../core/contracts/library.ts";
import { inspectPdfBytes } from "./pdf-page-inspector.ts";
import { resolveConfiguredRoleEngine } from "./role-engine.ts";
import { effectiveSettings, stores } from "./stores.ts";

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
	const goal = stores.goalsStore.getGoal(id);
	if (!goal) return null;
	const { stateMap, canonicalIdMap, watchpoints, evidence } = deriveStateMap(now, memory);
	const examSims = stores.examSimStore.listFullSimulations();
	return {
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

export function createGoal(input: {
	kind: GoalKind;
	title: string;
	subject: string;
	description?: string;
	examDate?: string;
	topics?: string[];
	excludedTopics?: string[];
	permittedAids?: string[];
}): LearningGoal {
	if (input.kind === "exam" && input.examDate && isPastExamDate(input.examDate)) {
		throw new Error("Exam date cannot be in the past.");
	}
	const nowIso = new Date().toISOString();
	const id = `goal_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`;
	const title = input.title.trim() || (input.kind === "exam" ? "Upcoming Exam" : "Learning Goal");
	const subject = input.subject.trim() || "General";

	const manual = input.topics?.length
		? buildManualStudyPlan({
				title,
				topics: input.topics,
				excludedTopics: input.excludedTopics,
				permittedAids: input.permittedAids,
			})
		: null;

	const goal: LearningGoal = {
		id,
		kind: input.kind,
		title,
		subject,
		...(input.description?.trim() ? { description: input.description.trim() } : {}),
		...(input.kind === "exam" && input.examDate ? { examDate: input.examDate } : {}),
		status: "active",
		materials: [],
		scopeContract: manual?.scopeContract ?? {
			summary: input.description?.trim() || "",
			includedTopics: [],
			excludedTopics: input.excludedTopics ?? [],
			permittedAids: input.permittedAids ?? [],
			sourceAnchors: [],
		},
		modules: manual?.modules ?? [],
		nodes: manual?.nodes ?? [],
		architectRounds: [],
		advisoryPivots: [],
		linkedSessionIds: [],
		linkedExamSimIds: [],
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
): RoadmapNode[] {
	if (existingNodes.length === 0) return [...incomingNodes];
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
		const idMatch = byId.get(incoming.id);
		if (idMatch && !claimedExistingIds.has(idMatch.id)) {
			match = idMatch;
		} else {
			const titleMatch = byTitle.get(normalizeTopicKey(incoming.title));
			if (titleMatch && !claimedExistingIds.has(titleMatch.id)) {
				match = titleMatch;
			}
		}
		if (!match) return incoming;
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

	if (idRemap.size === 0) return merged;
	return merged.map((node) => ({
		...node,
		prerequisites: Array.from(
			new Set(
				node.prerequisites
					.map((prereq) => idRemap.get(prereq) ?? prereq)
					.filter((prereq) => prereq !== node.id),
			),
		),
	}));
}

function linkCompetenciesForNodes(goal: LearningGoal, nodes: RoadmapNode[]): RoadmapNode[] {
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
	const linked = new Set(goal.linkedSessionIds);
	const previousSet = new Set(previousGoalIds);
	for (const summary of stores.chatStore.listChats()) {
		if (!linked.has(summary.id) && summary.learningContext?.goalId !== goal.id) continue;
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

export function updateGoal(
	id: string,
	patch: Partial<{
		title: string;
		subject: string;
		description: string;
		examDate: string | null;
		status: GoalStatus;
		scopeContract: ScopeContract;
		modules: RoadmapModule[];
		nodes: RoadmapNode[];
		libraryRefs: LibraryRef[];
	}>,
): LearningGoal | null {
	const existing = stores.goalsStore.getGoal(id);
	if (!existing) return null;

	const next: LearningGoal = {
		...existing,
		...(patch.title !== undefined ? { title: patch.title.trim() || existing.title } : {}),
		...(patch.subject !== undefined ? { subject: patch.subject.trim() || existing.subject } : {}),
		...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
		...(patch.status !== undefined ? { status: patch.status } : {}),
		...(patch.scopeContract !== undefined ? { scopeContract: patch.scopeContract } : {}),
		...(patch.modules !== undefined ? { modules: patch.modules } : {}),
		...(patch.libraryRefs !== undefined ? { libraryRefs: patch.libraryRefs, latestMaterialCoverage: undefined } : {}),
		updatedAt: new Date().toISOString(),
	};

	if (patch.examDate === null) {
		delete next.examDate;
	} else if (typeof patch.examDate === "string" && next.kind === "exam") {
		if (patch.examDate !== existing.examDate && isPastExamDate(patch.examDate)) {
			throw new Error("Exam date cannot be in the past.");
		}
		next.examDate = patch.examDate;
	}

	if (patch.nodes !== undefined) {
		next.nodes = linkCompetenciesForNodes(next, sanitizeRoadmapNodes(patch.nodes));
	}

	if (patch.libraryRefs !== undefined) {
		const previousIds = existing.libraryRefs?.map((ref) => ref.id) ?? [];
		const nextIds = patch.libraryRefs.map((ref) => ref.id);
		if (JSON.stringify(previousIds) !== JSON.stringify(nextIds)) {
			seedLegacyGoalSyncBaseline(existing, previousIds);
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

		// Events are queued and flushed only after COMMIT; a rollback emits none.
		if (learnerDirty) emitAppDbEvent("learner-memory-changed", {});
		if (simsDirty) emitAppDbEvent("exam-sim-changed", {});
		if (chatsDirty) emitAppDbEvent("chats-changed", {});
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

/** A planned session as sent by a client, before validation. */
export type PlannedSessionInput = {
	objective: string;
	passCriterion: string;
	priorReview: string[];
	/** Which priorReview items are about another topic (node id only; competencies come from the goal). */
	priorReviewTargets?: Array<{ item: string; nodeId: string }>;
	sources: Array<{ sourceId: string; role: PlannedSessionSource["role"]; pages?: number[]; exercises?: string[] }>;
	/** The study calendar task the session is launched for (see parseCalendarTaskRef). */
	calendarTaskId?: string;
};

const MAX_PLANNED_SOURCES = 6;
const planText = (value: unknown, max: number) =>
	typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";

/** Shape-checks an untrusted planned session. Returns undefined when it carries nothing usable. */
export function parsePlannedSessionInput(raw: unknown): PlannedSessionInput | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const body = raw as Record<string, unknown>;
	const sources: PlannedSessionInput["sources"] = [];
	for (const item of Array.isArray(body.sources) ? body.sources : []) {
		if (!item || typeof item !== "object") continue;
		const src = item as Record<string, unknown>;
		const sourceId = planText(src.sourceId, 200);
		if (!sourceId || sources.some(s => s.sourceId === sourceId)) continue;
		const pages = Array.isArray(src.pages)
			? [...new Set(src.pages.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= 100_000))].slice(0, 20) : [];
		const exercises = Array.isArray(src.exercises)
			? src.exercises.map(e => planText(e, 60)).filter(Boolean).slice(0, 10) : [];
		sources.push({ sourceId, role: src.role === "exercise" ? "exercise" : "read",
			...(pages.length ? { pages } : {}), ...(exercises.length ? { exercises } : {}) });
		if (sources.length >= MAX_PLANNED_SOURCES) break;
	}
	const objective = planText(body.objective, 400);
	const passCriterion = planText(body.passCriterion, 400);
	const priorReview = Array.isArray(body.priorReview) ? body.priorReview.map(r => planText(r, 200)).filter(Boolean).slice(0, 6) : [];
	if (!objective && !passCriterion && !sources.length) return undefined;
	const priorReviewTargets = (Array.isArray(body.priorReviewTargets) ? body.priorReviewTargets : [])
		.map(t => t && typeof t === "object" ? { item: planText((t as Record<string, unknown>).item, 200), nodeId: planText((t as Record<string, unknown>).nodeId, 100) } : undefined)
		.filter((t): t is { item: string; nodeId: string } => !!t?.nodeId && priorReview.includes(t.item)).slice(0, 6);
	return { objective, passCriterion, priorReview, ...(priorReviewTargets.length ? { priorReviewTargets } : {}), sources };
}

/**
 * Keeps only planned sources that are part of the goal's material AND already permitted
 * by the session's Library access. Everything else is dropped and reported; nothing is granted.
 */
export function validatePlannedSession(
	goal: LearningGoal, access: SessionLibraryAccess | undefined, input: PlannedSessionInput,
): PlannedSession {
	const catalog = access?.mode === "off" ? undefined : reconcileLibraryCatalog();
	const material = new Map(planSources(goal, catalog).filter(s => s.sourceKind === "attachment" || s.mimeType)
		.map(s => [s.sourceId, s.displayName]));
	const permitted = new Set(access?.mode === "off" ? [] : [
		...goal.materials.map(m => m.attachmentId),
		...expandSessionLibraryAccessToMaterialSources(access, undefined, catalog).map(s => s.sourceId),
	]);
	const sources: PlannedSessionSource[] = [];
	const dropped: PlannedSourceDrop[] = [];
	for (const src of input.sources) {
		const path = material.get(src.sourceId);
		if (path === undefined) dropped.push({ sourceId: src.sourceId, reason: "not_in_goal_material" });
		else if (!permitted.has(src.sourceId)) dropped.push({ sourceId: src.sourceId, reason: "not_permitted" });
		else sources.push({ ...src, path });
	}
	return {
		id: randomUUID(),
		objective: input.objective,
		passCriterion: input.passCriterion,
		priorReview: input.priorReview,
		...priorReviewTargetsOf(goal, input),
		sources,
		...(dropped.length ? { dropped } : {}),
		readStatus: sources.map(s => ({ sourceId: s.sourceId, state: "pending" as const, updatedAt: new Date().toISOString() })),
		...(input.calendarTaskId ? { calendarTaskId: input.calendarTaskId } : {}),
	};
}

/** Review targets on topics of this goal only, with that topic's competencies taken from the goal, never from the client. */
function priorReviewTargetsOf(goal: LearningGoal, input: PlannedSessionInput): Pick<PlannedSession, "priorReviewTargets"> {
	const nodes = new Map(goal.nodes.map(n => [n.id, n]));
	const targets = (input.priorReviewTargets ?? []).filter(t => input.priorReview.includes(t.item) && nodes.has(t.nodeId))
		.map(t => ({ item: t.item, nodeId: t.nodeId, competencyIds: [...nodes.get(t.nodeId)!.competencyIds] }));
	return targets.length ? { priorReviewTargets: targets } : {};
}

function planSources(goal: LearningGoal, catalog?: LibraryCatalog): MaterialBundleSource[] {
	return [
		...goal.materials.map(m => ({ sourceKind: "attachment" as const, sourceId: m.attachmentId, displayName: m.filename })),
		...expandLibraryRefsToMaterialSources(goal.libraryRefs, undefined, catalog),
	];
}

/**
 * Sets or clears (`override === null`) the learner's worth rating for one plan source.
 * The file itself is never touched. Returns null when the goal does not exist and
 * throws for a source that is not part of the goal's plan.
 */
export function setMaterialOverride(
	goalId: string, sourceId: string, override: { worth: MaterialWorth; note?: string } | null,
): LearningGoal | null {
	const existing = stores.goalsStore.getGoal(goalId);
	if (!existing) return null;
	const known = new Set(planSources(existing).map(s => s.sourceId));
	const stale = !!existing.materialOverrides && Object.hasOwn(existing.materialOverrides, sourceId);
	if (!known.has(sourceId) && (override || !stale)) {
		throw new Error("This file is not part of the goal's materials.");
	}
	// Drop ratings of files that left the plan so the record stays bounded.
	const overrides: Record<string, MaterialWorthOverride> = {};
	for (const [key, value] of Object.entries(existing.materialOverrides ?? {})) {
		if (known.has(key) && key !== sourceId) overrides[key] = value;
	}
	if (override) {
		const note = override.note?.trim().slice(0, MATERIAL_OVERRIDE_NOTE_MAX);
		overrides[sourceId] = { worth: override.worth, ...(note ? { note } : {}), updatedAt: new Date().toISOString() };
	}
	if (Object.keys(overrides).length > MATERIAL_OVERRIDES_MAX) throw new Error("Too many material ratings for one goal.");
	const next: LearningGoal = { ...existing, updatedAt: new Date().toISOString() };
	if (Object.keys(overrides).length) next.materialOverrides = overrides;
	else delete next.materialOverrides;
	stores.goalsStore.saveGoal(next);
	emitAppDbEvent("goals-changed", { goalId });
	return next;
}

export async function analyzeStudyCourse(id: string, signal?: AbortSignal): Promise<StudyCourse | null> {
	return withLongRunningProfileOperation("study-calendar", async () => {
		const goal = stores.goalsStore.getGoal(id);
		if (!goal || goal.status !== "active") return null;
		const docs = rateMaterials(await inspectStudySources(planSources(goal), signal, { dataDir: PATHS.data }),
			goal.nodes, goal.materialOverrides);
		const latest = stores.goalsStore.getGoal(id);
		if (!latest || latest.status !== "active" || latest.updatedAt !== goal.updatedAt) return null;
		const { stateMap, canonicalIdMap, competencies, watchpoints } = deriveStateMap(new Date());
		// Rated, deduplicated past exams only: answer keys and hidden copies never count twice.
		const exams = analyzeExams(examAnalysisDocuments(docs), goal.nodes);
		// The same exercises in two files count once; the review says so and the copy is no longer essential.
		applyExamOverlaps(docs, exams);
		const matched = matchCourseReadings(goal.nodes, docs);
		const review = topicReviews(goal, stateMap, canonicalIdMap, competencies ?? [], watchpoints);
		const topics: StudyTopic[] = goal.nodes.map(node => {
				const state = nodeMasteryStatus(node, stateMap, canonicalIdMap);
				const skills = node.competencyIds.map(cid => stateMap.get(canonicalIdMap.get(cid) ?? cid));
				return {
					goalId: id, subject: goal.subject, deadline: goal.examDate, node, status: state.status,
					nextReview: skills.map(skill => skill?.nextDueAt?.slice(0, 10))
						.filter((stamp): stamp is string => !!stamp).sort()[0],
					evidenceAt: skills.map(skill => skill?.lastEvidenceAt)
						.filter((stamp): stamp is string => !!stamp).sort().at(-1),
					due: state.dueBlindRetest ? "blind_retest" : state.dueRefresh ? "refresh_check" : null,
					...matched.get(node.id)!,
					...(exams.topics[node.id] ? { examStats: exams.topics[node.id] } : {}),
					review: review.get(node.id),
				};
			});
		// A topic built on an earlier lecture reads that lecture when it matches none itself (Linda exercises → Lección 5).
		const byNode = new Map(topics.map(t => [t.node.id, t]));
		for (const topic of topics) {
			// Mock exams are not lectures: their matched theory is incidental.
			const theory = topic.node.prerequisites.map(id => byNode.get(id)).filter(p => p && !isMockTopic(p.node))
				.map(p => p!.sources.find(s => s.kind === "theory"))
				.filter((r): r is NonNullable<typeof r> => !!r);
			if (theory.length) topic.prerequisiteTheory = theory;
		}
		return {
			documents: docs.map(({ pages: _pages, hash: _hash, ...summary }) => summary),
			examAnalysis: summarizeExamAnalysis(exams),
			topics,
		};
	});
}

/**
 * What to review before each topic: prerequisites with their mastery, skills and active
 * watchpoints that still need practice, and the latest session on the topic.
 */
function topicReviews(
	goal: LearningGoal,
	stateMap: ReadonlyMap<string, CompetencyDerivedState>,
	canonicalIdMap: ReadonlyMap<string, string>,
	competencies: readonly CompetencyRecord[],
	watchpoints: readonly Watchpoint[],
): Map<string, TopicReview> {
	const byId = new Map(goal.nodes.map(node => [node.id, node]));
	const titles = new Map(competencies.map(c => [c.id, c.title]));
	const linked = new Set(goal.linkedSessionIds);
	const lastByNode = new Map<string, { title: string; at: string }>();
	for (const chat of stores.chatStore.listChats()) {
		const nodeId = chat.learningContext?.roadmapNodeId;
		if (!linked.has(chat.id) || chat.learningContext?.goalId !== goal.id || !nodeId || !chat.messageCount) continue;
		const prev = lastByNode.get(nodeId);
		if (!prev || chat.updatedAt > prev.at) lastByNode.set(nodeId, { title: chat.title, at: chat.updatedAt });
	}
	const out = new Map<string, TopicReview>();
	for (const node of goal.nodes) {
		const canonical = node.competencyIds.map(id => canonicalIdMap.get(id) ?? id);
		const weakSkills = canonical.filter(id => {
			const status = stateMap.get(id)?.masteryStatus;
			return status === "watchpoint" || status === "with_hints";
		}).map(id => titles.get(id)).filter((t): t is string => !!t);
		for (const w of watchpoints) {
			if (w.status === "active" && w.competencyIds.some(id => canonical.includes(canonicalIdMap.get(id) ?? id)) && !weakSkills.includes(w.title)) {
				weakSkills.push(w.title);
			}
		}
		const prerequisites = node.prerequisites.map(id => byId.get(id)).filter((p): p is RoadmapNode => !!p)
			.map(p => ({ nodeId: p.id, title: p.title, status: nodeMasteryStatus(p, stateMap, canonicalIdMap).status,
				competencyIds: [...new Set(p.competencyIds.map(id => canonicalIdMap.get(id) ?? id))] }));
		const lastSession = lastByNode.get(node.id);
		out.set(node.id, { prerequisites, weakSkills: weakSkills.slice(0, 4), ...(lastSession ? { lastSession } : {}) });
	}
	return out;
}

async function gatherGoalMaterials(
	goal: LearningGoal,
	allowVision: boolean,
	includeToolGuidance = false,
): Promise<{
	sources: MaterialBundleSource[];
	index: IndexedDocument[];
	text: string;
	images: ArchitectMaterialImage[];
	coverage: MaterialCoverageEntry[];
	warnings: string[];
	caches?: AssembledMaterialBundle["caches"];
}> {
	const allSources = planSources(goal);
	const index = rateMaterials(await inspectStudySources(allSources, undefined, { dataDir: PATHS.data }),
		goal.nodes, goal.materialOverrides);
	const order = new Map(index.map(d => [d.id, d]));
	const ordered = allSources.map(src => {
		const doc = order.get(src.sourceId);
		return { ...src, planningKind: doc?.duplicate ? "duplicate" as const : doc?.kind,
			planningWorth: doc?.worth, planningOverride: !!doc?.override };
	});
	const bundle = await assembleMaterialBundle(ordered, {
		maxTextChars: 48_000,
		maxImages: 10,
		supportsVision: allowVision,
		includeToolGuidance,
	});
	return {
		sources: allSources,
		index,
		text: studyDigest(index) + bundle.text,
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
	| { type: "apply_draft"; draft?: ScopeCoachDraftPlan };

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

async function runGoalArchitectAction(goalId: string, action: GoalArchitectAction): Promise<GoalArchitectResult> {
	const goal = stores.goalsStore.getGoal(goalId);
	if (!goal) throw new Error("Goal not found.");
	const nowIso = new Date().toISOString();

	if (action.type === "apply_draft") {
		return enqueueSqliteGoalWork(() => {
			const fresh = stores.goalsStore.getGoal(goalId);
			if (!fresh) throw new Error("Goal not found.");
			const draft = action.draft ?? fresh.draftPlan;
			if (!draft || draft.nodes.length === 0) {
				throw new Error("No study plan draft to save yet.");
			}
			const sanitizedNodes = sanitizeRoadmapNodes(draft.nodes);
			const reconciledNodes = reconcileNodesPreservingProgress(fresh.nodes, sanitizedNodes);
			const linkedNodes = linkCompetenciesForNodes(fresh, reconciledNodes);
			const updated: LearningGoal = {
				...fresh,
				scopeContract: { ...draft.scopeContract, confirmedAt: nowIso },
				modules: draft.modules,
				nodes: linkedNodes,
				draftPlan: undefined,
				updatedAt: nowIso,
			};
			stores.goalsStore.saveGoal(updated);
			emitAppDbEvent("goals-changed", { goalId });
			emitAppDbEvent("learner-memory-changed", {});
			return { goal: updated, readyToGenerate: true, rationale: "Study plan saved!" };
		});
	}

	if (action.type === "submit_answers") {
		return enqueueSqliteGoalWork(() => {
			const fresh = stores.goalsStore.getGoal(goalId);
			if (!fresh) throw new Error("Goal not found.");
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
			const fresh = stores.goalsStore.getGoal(goalId);
			if (!fresh) throw new Error("Goal not found.");
			const plan = buildManualStudyPlan({
				title: fresh.title,
				topics: action.topics,
				excludedTopics: action.excludedTopics,
				permittedAids: action.permittedAids,
			});
			const reconciledNodes = reconcileNodesPreservingProgress(fresh.nodes, plan.nodes);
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
	const engine = action.engine ?? resolveConfiguredRoleEngine("scopeArchitect", {
		background: false,
		...(action.type === "coach_chat" ? { model: action.model } : {}),
	});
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
		const priorHistory = goal.coachMessages ?? [];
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
			goal,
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
							nodes: suggestSources(turn.proposedPlan.nodes, gathered.index),
							...(gathered.warnings.length > 0 ? { warnings: gathered.warnings } : {}),
						},
					}
				: {}),
		};
		return enqueueSqliteGoalWork(() => {
			const fresh = stores.goalsStore.getGoal(goalId);
			if (!fresh) throw new Error("Goal not found.");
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

	if (action.type === "ask_questions") {
		const res = await proposeArchitectQuestions({
			engine,
			goal,
			materialsText,
			materialImages: gathered.images,
			existingCompetencies,
		});
		if (!res.readyToGenerate && res.questions.length > 0) {
			return enqueueSqliteGoalWork(() => {
				const fresh = stores.goalsStore.getGoal(goalId);
				if (!fresh) throw new Error("Goal not found.");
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
		goal,
		materialsText,
		materialImages: gathered.images,
		existingCompetencies,
	});
	return enqueueSqliteGoalWork(() => {
		const fresh = stores.goalsStore.getGoal(goalId);
		if (!fresh) throw new Error("Goal not found.");
		const reconciledNodes = reconcileNodesPreservingProgress(fresh.nodes, suggestSources(plan.nodes, gathered.index));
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
	for (const id of goal.linkedSessionIds) {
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
	return synced.libraryAccess;
}

/** Direct core session launch for a goal / roadmap node (replaces private sessionStorage hacks). */
export function launchGoalSession(
	goalId: string,
	options: {
		nodeId?: string;
		mode: "teach" | "practice" | "blind_retest" | "contrast_drill" | "refresh_check";
		fresh?: boolean;
		preferExam?: boolean;
		title?: string;
		openingPrompt?: string;
		competencyIds?: string[];
		hiddenWatchpointIds?: string[];
		/** Spec chosen before launch. Sources are validated against the session's grants; never widened. */
		plannedSession?: PlannedSessionInput;
		/**
		 * Spec built by the server (planGoalSessionLaunch) for a launch that brought none. Validated the same way.
		 * Used for a new session, or a resumed one that has no stored plan; a stored plan is never replaced by it.
		 */
		fallbackPlannedSession?: PlannedSessionInput;
		/** Minutes and energy the learner has today: added to the opening message so the tutor sizes the session. */
		budget?: StudyBudget;
	},
): { chatId: string; title: string; openingPrompt: string; resumed?: true; droppedSources?: PlannedSourceDrop[]; planId?: string;
	/** The server-built fallback plan was stored on the session. */
	autoPlanned?: true } {
	return withAppTransaction(() => {
		const goal = stores.goalsStore.getGoal(goalId);
		if (!goal) throw new Error("Goal not found.");
		const node = options.nodeId ? goal.nodes.find((n) => n.id === options.nodeId) : undefined;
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

		const newAccess: SessionLibraryAccess = { mode: "selected", allowedIds: goal.libraryRefs?.map((ref) => ref.id) ?? [] };
		const learningContext: SessionLearningContext = {
			goalId: goal.id,
			...(node ? { roadmapNodeId: node.id } : {}),
			subject: goal.subject,
			...(node ? { topic: node.title } : {}),
			competencyIds: compIds,
			sessionIntent: intent,
			...(intent === "practice" && options.preferExam ? { preferExam: true } : {}),
			...(hiddenWatchpointIds?.length ? { hiddenWatchpointIds } : {}),
		};

		const materialNames = (goal.materials ?? []).map((m) => m.filename).filter(Boolean).slice(0, 6);
		const visibleMaterialNames = materialNames.length > 0 && !(goal.libraryRefs?.length) ? materialNames : undefined;

		const openingPrompt =
			options.openingPrompt?.trim() ||
			buildSessionOpeningPrompt({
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
		const budgetNote = sessionBudgetNote(options.budget, courseLanguage([goal.subject, goal.title, node?.title, node?.description]));
		const opening = budgetNote ? `${openingPrompt}\n\n${budgetNote}` : openingPrompt;

		const allowedIds = goal.libraryRefs?.map((ref) => ref.id) ?? [];

		// E2-A: Auto-resume the matching teaching lesson for the same goal + node regardless of
		// openingPrompt, unless the learner explicitly requested a fresh start (`fresh: true`).
		// Independent checks and practice modes always start fresh without prior solutions.
		let planned: PlannedSession | undefined;
		let autoPlanned = false;
		const existing =
			node && options.mode === "teach" && !options.fresh
				? topicTeachingChats(goal).get(node.id)
				: undefined;
		if (existing && node) {
			const existingChat = stores.chatStore.getChat(existing.id);
			if (existingChat) {
				const prevCtx = existingChat.learningContext ?? {};
				const synced = syncGoalLibraryAccess(existingChat.settings?.libraryAccess, existingChat.settings?.goalLibrarySync, allowedIds);
				// A new plan replaces the stored one; without one, the stored plan (and its read status) is kept.
				// A session that never had a plan gets the server-built one.
				const input = options.plannedSession ?? (prevCtx.plannedSession ? undefined : options.fallbackPlannedSession);
				planned = input && validatePlannedSession(goal, synced.libraryAccess, input);
				autoPlanned = !!planned && !options.plannedSession;
				const syncedContext: SessionLearningContext = {
					...prevCtx,
					goalId: goal.id,
					roadmapNodeId: node.id,
					subject: goal.subject,
					topic: node.title,
					competencyIds: node.competencyIds.length > 0 ? node.competencyIds : (prevCtx.competencyIds ?? compIds),
					sessionIntent: "teach",
					...(planned ? { plannedSession: planned } : {}),
				};
				if (JSON.stringify(prevCtx) !== JSON.stringify(syncedContext)) {
					stores.chatStore.saveLearningContext?.(existingChat.id, syncedContext);
				}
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
				openingPrompt: existing.hasMessages ? (budgetNote ?? "") : opening,
				resumed: true,
				...(planned?.dropped ? { droppedSources: planned.dropped } : {}),
				...(planned ? { planId: planned.id } : {}),
				...(autoPlanned ? { autoPlanned: true as const } : {}),
			};
		}

		const planInput = options.plannedSession ?? options.fallbackPlannedSession;
		const plan = planInput && validatePlannedSession(goal, newAccess, planInput);
		if (plan) learningContext.plannedSession = plan;
		const chat = stores.chatStore.createChat(title, kind, learningContext, true);
		const strong = stores.settingsStore.readSettings()?.models?.strong;
		stores.chatStore.saveSettings(chat.id, {
			...(strong?.model ? { model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel } : {}),
			libraryAccess: newAccess,
			goalLibrarySync: { syncedIds: allowedIds },
		});

		const updatedGoal: LearningGoal = {
			...goal,
			linkedSessionIds: [chat.id, ...goal.linkedSessionIds.filter((id) => id !== chat.id)],
			updatedAt: new Date().toISOString(),
		};
		stores.goalsStore.saveGoal(updatedGoal);
		emitAppDbEvent("goals-changed", { goalId: goal.id });

		return { chatId: chat.id, title: chat.title, openingPrompt: opening, ...(plan?.dropped ? { droppedSources: plan.dropped } : {}),
			...(plan ? { planId: plan.id } : {}), ...(plan && !options.plannedSession ? { autoPlanned: true as const } : {}) };
	});
}
