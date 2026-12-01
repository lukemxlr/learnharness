/**
 * M3 Exams, Free Learning Goals, Study Plan Architect & Direct Session Launch Service (Zone-4 server layer).
 */

import { randomUUID } from "node:crypto";
import {
	attachmentExtensionOf,
	isDocumentAttachmentMime,
	isTextAttachmentMime,
} from "../core/contracts/attachments.ts";
import type {
	GoalKind,
	GoalStatus,
	GoalWithReadiness,
	LearningGoal,
	MaterialCoverageEntry,
	RoadmapModule,
	RoadmapNode,
	ScopeCoachDraftPlan,
	ScopeCoachMessage,
	ScopeContract,
	ScopeMaterialCoverage,
} from "../core/contracts/goals.ts";
import type { SessionIntent, SessionLearningContext } from "../core/contracts/learner.ts";
import { emit } from "../core/events.ts";
import { sanitizeRoadmapNodes } from "../core/goals/dag.ts";
import { computeExamReadiness } from "../core/goals/readiness.ts";
import { buildCanonicalCompetencyMap, deriveAllCompetencyStates } from "../core/learner/status.ts";
import type { PiEngine, ResolvedModelSpec } from "../agent/models.ts";
import {
	buildManualStudyPlan,
	coachStudyPlanTurn,
	generateStudyPlan,
	proposeArchitectQuestions,
	type ArchitectMaterialImage,
} from "../agent/subagents/scope-architect.ts";
import { enqueueGoalWork } from "../store/goals.ts";
import { readAttachmentBytes } from "./attachments.ts";
import { extractDocumentFromBytes } from "./document-extract.ts";
import { buildExamDaysByCompetency, ensureCompetency } from "./learner-memory.ts";
import { createGoalMaterialTools } from "./goal-material-tools.ts";
import { assembleMaterialBundle, type MaterialBundleSource } from "./material-bundle.ts";
import { expandLibraryRefsToMaterialSources } from "./library.ts";
import type { LibraryRef } from "../core/contracts/library.ts";
import { inspectPdfBytes } from "./pdf-page-inspector.ts";
import { resolveConfiguredRoleEngine } from "./role-engine.ts";
import { effectiveSettings, stores } from "./stores.ts";

function deriveStateMap(now = new Date()) {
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

export function listGoalsWithReadiness(now = new Date()): GoalWithReadiness[] {
	const goals = stores.goalsStore.listGoals();
	const { stateMap, canonicalIdMap, watchpoints, evidence } = deriveStateMap(now);
	const examSims = stores.examSimStore.listFullSimulations();
	return goals.map((goal) => ({
		goal,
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

export function getGoalWithReadiness(id: string, now = new Date()): GoalWithReadiness | null {
	const goal = stores.goalsStore.getGoal(id);
	if (!goal) return null;
	const { stateMap, canonicalIdMap, watchpoints, evidence } = deriveStateMap(now);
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
	emit("goals-changed", { goalId: goal.id });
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

	stores.goalsStore.saveGoal(next);
	emit("goals-changed", { goalId: next.id });
	return next;
}

export function deleteGoal(id: string): boolean {
	const existing = stores.goalsStore.getGoal(id);
	const deleted = stores.goalsStore.deleteGoal(id);
	if (!deleted) return false;

	const deletedNodeIds = new Set((existing?.nodes ?? []).map((n) => n.id));
	const nowIso = new Date().toISOString();

	// Cascade 1: scrub deleted goalId & roadmapNodeIds from competencies so recommendations/memory never point to a dead goal
	const comps = stores.learnerStore.listCompetencies();
	let compsDirty = false;
	const nextComps = comps.map((c) => {
		const hasGoal = c.goalIds.includes(id);
		const hasNode = deletedNodeIds.size > 0 && c.roadmapNodeIds.some((nid) => deletedNodeIds.has(nid));
		if (!hasGoal && !hasNode) return c;
		compsDirty = true;
		return {
			...c,
			goalIds: c.goalIds.filter((gid) => gid !== id),
			roadmapNodeIds: c.roadmapNodeIds.filter((nid) => !deletedNodeIds.has(nid)),
			updatedAt: nowIso,
		};
	});
	if (compsDirty) {
		stores.learnerStore.saveCompetencies(nextComps);
		emit("learner-memory-changed", {});
	}

	// Cascade 2: detach deleted goalId from any linked MockExamSimulations so back-links never 404
	let simsDirty = false;
	for (const summary of stores.examSimStore.listSimulations()) {
		if (summary.goalId !== id) continue;
		const sim = stores.examSimStore.getSimulation(summary.id);
		if (sim?.goalId !== id) continue;
		const { goalId: _drop, ...rest } = sim;
		stores.examSimStore.saveSimulation({ ...rest, updatedAt: nowIso });
		simsDirty = true;
	}
	if (simsDirty) {
		emit("exam-sim-changed", {});
	}

	emit("goals-changed", { goalId: id });
	return true;
}

/** Attach an uploaded study file (PDF, image, text/Markdown/LaTeX/code, HTML, notebook, Office/EPUB) and inspect it for transparent coverage. */
export async function attachMaterialToGoal(goalId: string, attachmentId: string): Promise<{
	goal: LearningGoal;
	coverage: ScopeMaterialCoverage;
} | null> {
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

	return enqueueGoalWork(() => {
		const fresh = stores.goalsStore.getGoal(goalId);
		if (!fresh) return null;
		const materials = [
			...fresh.materials.filter((m) => m.attachmentId !== attachmentId),
			coverage,
		];
		const updated: LearningGoal = { ...fresh, materials, updatedAt: new Date().toISOString() };
		stores.goalsStore.saveGoal(updated);
		emit("goals-changed", { goalId });
		return { goal: updated, coverage };
	});
}

async function gatherGoalMaterials(
	goal: LearningGoal,
	allowVision: boolean,
): Promise<{
	sources: MaterialBundleSource[];
	text: string;
	images: ArchitectMaterialImage[];
	coverage: MaterialCoverageEntry[];
	warnings: string[];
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
	});
	return {
		sources: allSources,
		text: bundle.text,
		images: bundle.images,
		coverage: bundle.coverage,
		warnings: bundle.warnings,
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

const activeCoachSends = new Map<string, Promise<GoalArchitectResult>>();

export function runGoalArchitect(goalId: string, action: GoalArchitectAction): Promise<GoalArchitectResult> {
	if (action.type !== "coach_chat" || !action.sendId) return runGoalArchitectAction(goalId, action);
	const key = JSON.stringify([goalId, action.sendId]);
	const active = activeCoachSends.get(key);
	if (active) return active;
	const pending = runGoalArchitectAction(goalId, action).finally(() => { activeCoachSends.delete(key); });
	activeCoachSends.set(key, pending);
	return pending;
}

async function runGoalArchitectAction(goalId: string, action: GoalArchitectAction): Promise<GoalArchitectResult> {
	const goal = stores.goalsStore.getGoal(goalId);
	if (!goal) throw new Error("Goal not found.");
	const nowIso = new Date().toISOString();

	if (action.type === "apply_draft") {
		return enqueueGoalWork(() => {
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
			emit("goals-changed", { goalId });
			emit("learner-memory-changed", {});
			return { goal: updated, readyToGenerate: true, rationale: "Study plan saved!" };
		});
	}

	if (action.type === "submit_answers") {
		return enqueueGoalWork(() => {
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
			emit("goals-changed", { goalId });
			return { goal: updated };
		});
	}

	if (action.type === "generate_manual") {
		return enqueueGoalWork(() => {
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
			emit("goals-changed", { goalId });
			emit("learner-memory-changed", {});
			return { goal: updated, readyToGenerate: true, rationale: "Study plan created from your topics." };
		});
	}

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
	const gathered = await gatherGoalMaterials(goal, supportsVision);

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
		const onDemandPages = new Map<string, Set<number>>();
		const onDemandVisuals = new Map<string, number>();
		const materialTools =
			gathered.sources.length > 0
				? createGoalMaterialTools(gathered.sources, {
						supportsVision,
						imageResizeOptions: engine.model.inputLimits?.images?.resize,
						onMaterialInspected: ({ sourceId, pagesRead, visualsInspected }) => {
							if (pagesRead.length > 0) {
								const set = onDemandPages.get(sourceId) ?? new Set<number>();
								for (const p of pagesRead) set.add(p);
								onDemandPages.set(sourceId, set);
							}
							if (visualsInspected > 0) {
								onDemandVisuals.set(sourceId, (onDemandVisuals.get(sourceId) ?? 0) + visualsInspected);
							}
						},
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
		const finalCoverage = gathered.coverage.map((entry) => {
			const extraPages = onDemandPages.get(entry.sourceId);
			const extraVisuals = onDemandVisuals.get(entry.sourceId) ?? 0;
			if (!extraPages?.size && extraVisuals === 0) return entry;
			const nextVisuals = Math.min(entry.visualAssetsTotal, entry.visualAssetsInspected + extraVisuals);
			const nextUnits =
				extraPages && extraPages.size > 0
					? Math.min(entry.unitsTotal, Math.max(entry.unitsIncluded, extraPages.size))
					: entry.unitsIncluded;
			const note =
				extraPages && extraPages.size > 0
					? `Coach also inspected page${extraPages.size === 1 ? "" : "s"} ${[...extraPages].sort((a, b) => a - b).join(", ")} on demand.`
					: `Coach also inspected ${extraVisuals} additional visual item${extraVisuals === 1 ? "" : "s"} on demand.`;
			return {
				...entry,
				unitsIncluded: nextUnits,
				visualAssetsInspected: nextVisuals,
				warnings: [...entry.warnings, note],
			};
		});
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
		return enqueueGoalWork(() => {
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
			emit("goals-changed", { goalId });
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
			return enqueueGoalWork(() => {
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
				emit("goals-changed", { goalId });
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
	return enqueueGoalWork(() => {
		const fresh = stores.goalsStore.getGoal(goalId);
		if (!fresh) throw new Error("Goal not found.");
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
		emit("goals-changed", { goalId });
		emit("learner-memory-changed", {});
		return {
			goal: updated,
			readyToGenerate: true,
			...(gathered.warnings.length > 0 ? { warnings: gathered.warnings } : {}),
		};
	});
}

function topicTeachingChats(goal: LearningGoal) {
	const chats = new Map<string, { id: string; title: string; hasMessages: boolean }>();
	const nodeIds = new Set(goal.nodes.map((node) => node.id));
	for (const id of goal.linkedSessionIds) {
		const chat = stores.chatStore.getChat(id);
		const context = chat?.learningContext;
		const nodeId = context?.roadmapNodeId;
		if (!chat || context?.goalId !== goal.id || context.sessionIntent !== "teach" || !nodeId || !nodeIds.has(nodeId)) continue;
		const existing = chats.get(nodeId);
		const hasMessages = chat.messages.length > 0;
		if (!existing || (!existing.hasMessages && hasMessages)) chats.set(nodeId, { id: chat.id, title: chat.title, hasMessages });
	}
	return chats;
}

/** Direct core session launch for a goal / roadmap node (replaces private sessionStorage hacks). */
export function launchGoalSession(
	goalId: string,
	options: {
		nodeId?: string;
		mode: "teach" | "practice" | "blind_retest" | "contrast_drill" | "refresh_check";
		title?: string;
		openingPrompt?: string;
		competencyIds?: string[];
		hiddenWatchpointIds?: string[];
	},
): { chatId: string; title: string; openingPrompt: string; resumed?: true } {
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

	const learningContext: SessionLearningContext = {
		goalId: goal.id,
		...(node ? { roadmapNodeId: node.id } : {}),
		subject: goal.subject,
		...(node ? { topic: node.title } : {}),
		competencyIds: compIds,
		sessionIntent: intent,
		...(hiddenWatchpointIds?.length ? { hiddenWatchpointIds } : {}),
	};

	const materialNames = (goal.materials ?? []).map((m) => m.filename).filter(Boolean).slice(0, 6);
	const materialHint =
		materialNames.length > 0 && !(goal.libraryRefs?.length)
			? ` Goal study materials: ${materialNames.join(", ")}.`
			: "";

	const openingPrompt =
		options.openingPrompt?.trim() ||
		(options.mode === "blind_retest"
			? `Let's check my knowledge on "${topicTitle}" (${goal.subject}). Give me a fresh problem to solve without hints first.`
			: options.mode === "contrast_drill"
				? `Let's practice weak spots around "${topicTitle}" (${goal.subject}) with mixed problems where I have to decide which method to use.`
				: options.mode === "refresh_check"
					? `Let's do a quick review check on "${topicTitle}" (${goal.subject}). Pose one unassisted problem to make sure it's still fresh.`
					: options.mode === "practice"
						? `Let's practice "${topicTitle}" for ${goal.title} (${goal.subject}).${node?.operators?.length ? ` Skills to test: ${node.operators.join(", ")}.` : ""}${materialHint}`
						: `Teach me "${topicTitle}" for ${goal.title} (${goal.subject}).${node?.description ? ` Focus: ${node.description}` : ""}${goal.scopeContract.excludedTopics.length ? ` Exclude: ${goal.scopeContract.excludedTopics.join(", ")}.` : ""}${materialHint}`);

	const existing = node && options.mode === "teach" && !options.openingPrompt ? topicTeachingChats(goal).get(node.id) : undefined;
	if (existing) {
		return { chatId: existing.id, title: existing.title, openingPrompt: existing.hasMessages ? "" : openingPrompt, resumed: true };
	}

	const chat = stores.chatStore.createChat(title, kind, learningContext, true);
	const strong = stores.settingsStore.readSettings()?.models?.strong;
	const allowedIds = goal.libraryRefs?.map((ref) => ref.id) ?? [];
	if (strong?.model || allowedIds.length) {
		stores.chatStore.saveSettings(chat.id, {
			...(strong?.model ? { model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel } : {}),
			libraryAccess: { mode: "selected", allowedIds },
		});
	}

	const updatedGoal: LearningGoal = {
		...goal,
		linkedSessionIds: [chat.id, ...goal.linkedSessionIds.filter((id) => id !== chat.id)],
		updatedAt: new Date().toISOString(),
	};
	stores.goalsStore.saveGoal(updatedGoal);
	emit("goals-changed", { goalId: goal.id });

	return { chatId: chat.id, title: chat.title, openingPrompt };
}
