/**
 * M5 Practice Exam Simulation & GoodNotes Workflow Server Service.
 */

import { cardSupport } from "./flashcard-evidence.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	buildCanonicalCompetencyMap,
	buildEvidenceEntriesFromExamSim,
	buildExamFollowUpOpeningPrompt,
	buildUpdatedExamOverallFeedback,
	effectiveTaskPoints,
	emit,
	isExamAnswerAttachmentMime,
	isExamTaskMissed,
	isGoodNotesPageConfirmedBlankAll,
	isGoodNotesPageConfirmedBlankForTask,
	isGoodNotesPageIncludedForGrading,
	isTextAttachmentMime,
	randomUuid,
	recalculateExamGrading,
	resolveCanonicalCompetencyId,
	sanitizeExamSimulationForClient,
	selectGoodNotesPagesForGrading,
	taskHasUnresolvedGoodNotesPages,
	type EvidenceAdjustment,
	type EvidenceOutcome,
	type ExamSimSourceMode,
	type ExamTask,
	type ExamTaskDraftAnswer,
	type GoodNotesPageMapping,
	type GradedGoodNotesPageStatus,
	type LibraryRef,
	type MissClass,
	type MockExamSimulation,
	type MockExamSimulationSummary,
	type PendingMemorySyncItem,
	type SessionLearningContext,
	type UnrecoverableMemorySyncError,
	type Watchpoint,
} from "../core/index.ts";
import { buildTemplateMockExamPaper, generateMockExamPaper } from "../agent/subagents/exam-generator.ts";
import {
	clarifyAndRegradeExamTask,
	gradeMockExamSubmission,
	type GraderPageAttachment,
	type GraderTextSubmission,
} from "../agent/subagents/exam-grader.ts";
import { getHeadless } from "../agent/subagents/headless.ts";
import type { PiEngine } from "../agent/models.ts";
import { enqueueSqliteExamSimWork } from "../store/sqlite/exam-sim.ts";
import { enqueueSqliteLearnerWork } from "../store/sqlite/learner.ts";
import { removeExamSimFromActivityIndexNow, updateActivityIndexForExamSim } from "./activity-index.ts";
import { readAttachmentBytes, resolveAttachmentFile } from "./attachments.ts";
import { extractDocumentFromBytes } from "./document-extract.ts";
import { getLearnerMemorySnapshot, reconcileWatchpointsSync } from "./learner-memory.ts";
import { assertCurrentSources, guardGoalEngine, sourceBrief } from "./goal-source-rules.ts";
import { editableLinkGoal } from "./goal-links.ts";
import { launchGoalSession } from "./goals.ts";
import { createGoalMaterialTools, createOnDemandCoverageTracker } from "./goal-material-tools.ts";
import { assembleMaterialBundle, type MaterialBundleSource } from "./material-bundle.ts";
import { expandLibraryRefsToMaterialSources } from "./library.ts";
import { parseLibraryRefArray } from "../core/contracts/library.ts";
import { inspectPdfFile } from "./pdf-page-inspector.ts";
import { resolveConfiguredRoleEngine } from "./role-engine.ts";
import { stores } from "./stores.ts";
import { withLongRunningProfileOperation } from "../store/sqlite/profile-lock.ts";

interface LhExamSimGlobal {
	__lhExamGradingInFlightIds_v1?: Set<string>;
	__lhExamClarifyInFlightKeys_v1?: Set<string>;
}

function gradingInFlightIds(): Set<string> {
	const g = globalThis as typeof globalThis & LhExamSimGlobal;
	return (g.__lhExamGradingInFlightIds_v1 ??= new Set<string>());
}

function clarifyInFlightKeys(): Set<string> {
	const g = globalThis as typeof globalThis & LhExamSimGlobal;
	return (g.__lhExamClarifyInFlightKeys_v1 ??= new Set<string>());
}

export class ExamSimValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ExamSimValidationError";
	}
}

export class ExamSimConflictError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ExamSimConflictError";
	}
}

function slugifyExamComp(s: string): string {
	return (
		s
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "_")
			.replace(/^_+|_+$/g, "")
			.slice(0, 36) || "topic"
	);
}

const MAX_PER_TASK_PDF_PAGES = 8;

export function listExamSimulations(goalId?: string): MockExamSimulationSummary[] {
	const all = stores.examSimStore.listSimulations();
	if (!goalId) return all;
	const goal = stores.goalsStore.getGoal(goalId);
	const linked = new Set(goal?.linkedExamSimIds ?? []);
	return all.filter((s) => s.goalId === goalId || linked.has(s.id));
}

function enrichClientSimulation(sim: MockExamSimulation): MockExamSimulation {
	const sanitized = sanitizeExamSimulationForClient(sim);
	const attachmentMeta: Record<string, { filename: string; mimeType: string }> = {};
	for (const ans of Object.values(sanitized.answers)) {
		for (const aid of ans.attachmentIds) {
			if (attachmentMeta[aid]) continue;
			const resolved = resolveAttachmentFile(aid);
			if (resolved) {
				attachmentMeta[aid] = {
					filename: resolved.meta.filename,
					mimeType: resolved.meta.mimeType,
				};
			}
		}
	}
	return Object.keys(attachmentMeta).length > 0 ? { ...sanitized, attachmentMeta } : sanitized;
}

export function getExamSimulationForClient(id: string): MockExamSimulation | null {
	const sim = stores.examSimStore.getSimulation(id);
	return sim ? enrichClientSimulation(sim) : null;
}

export function getRawExamSimulation(id: string): MockExamSimulation | null {
	return stores.examSimStore.getSimulation(id);
}

export async function createMockExamSimulation(
	input: {
		title?: string;
		subject?: string;
		goalId?: string;
		sourceMode?: ExamSimSourceMode;
		sourcePrompt?: string;
		sourceAttachmentIds?: string[];
		sourceLibraryRefs?: LibraryRef[];
		durationMinutes?: number | null;
		taskCount?: number;
		permittedAids?: string[];
		templateOnly?: boolean;
		topics?: string[];
	},
	opts?: { engine?: PiEngine; signal?: AbortSignal },
): Promise<MockExamSimulation> {
	return withLongRunningProfileOperation("exam-sim:create", async () => {
	const goal = input.goalId ? editableLinkGoal(input.goalId) : null;
	const subject = input.subject?.trim() || goal?.subject || "General";
	const libraryRefs = parseLibraryRefArray([...(goal?.libraryRefs ?? []), ...(input.sourceLibraryRefs ?? []).filter(ref => !goal?.revokedSourceIds?.includes(ref.id))]);
	const sourceMode: ExamSimSourceMode = input.sourceMode ?? (goal ? "goal_scope" : (input.sourceAttachmentIds?.length || libraryRefs.length) ? "uploaded_docs" : "prompt");
	const durationMinutes =
		input.durationMinutes === null
			? null
			: typeof input.durationMinutes === "number" && Number.isFinite(input.durationMinutes) && input.durationMinutes > 0
				? Math.min(360, Math.round(input.durationMinutes))
				: 45;

	const memory = getLearnerMemorySnapshot();
	const goalCompIds = new Set(goal?.nodes.flatMap((n) => n.competencyIds) ?? []);
	const activeWpCompIds = new Set(
		memory.watchpoints.filter((w) => w.status === "active").flatMap((w) => w.competencyIds),
	);
	const statusPriority: Record<string, number> = {
		watchpoint: 0,
		recall_only: 1,
		with_hints: 1,
		untested: 2,
		provisional_independent: 3,
		consolidated: 4,
	};
	const focusCompetencies = memory.competencies
		.filter((c) => !c.archived && !c.mergedIntoId && (goalCompIds.has(c.id) || c.subject.toLowerCase() === subject.toLowerCase()))
		.sort((a, b) => {
			const aGoal = goalCompIds.has(a.id) ? 0 : 1;
			const bGoal = goalCompIds.has(b.id) ? 0 : 1;
			if (aGoal !== bGoal) return aGoal - bGoal;
			const aWp = activeWpCompIds.has(a.id) ? 0 : 1;
			const bWp = activeWpCompIds.has(b.id) ? 0 : 1;
			if (aWp !== bWp) return aWp - bWp;
			return (statusPriority[a.state.masteryStatus] ?? 9) - (statusPriority[b.state.masteryStatus] ?? 9);
		})
		.slice(0, 12)
		.map((c) => ({ id: c.id, title: c.title, status: c.state.masteryStatus }));

	// Resolve generator engine up front (only when AI generation requested) so we know whether it supports Vision
	const generatorEngine = input.templateOnly
		? undefined
		: opts?.engine ?? resolveConfiguredRoleEngine("examGenerator", { background: false });
	const generatorSupportsVision = generatorEngine?.model.input?.includes("image") ?? false;

	// Extract readable text, vision pages/images, and transparent per-source coverage from all source attachments
	const uniqueAttachmentIds = Array.from(
		new Set([
			...(input.sourceAttachmentIds ?? []),
			...(goal?.materials.map((m) => m.attachmentId) ?? []),
		]),
	);
	const materialSources: MaterialBundleSource[] = uniqueAttachmentIds.map((aid) => ({
		sourceKind: "attachment",
		sourceId: aid,
		displayName: goal?.materials.find((m) => m.attachmentId === aid)?.filename ?? aid.slice(0, 12),
	}));
	materialSources.push(...expandLibraryRefsToMaterialSources(libraryRefs).filter(s => !goal?.revokedSourceIds?.includes(s.sourceId)));
	const materialBundle = !input.templateOnly && materialSources.length > 0
		? await assembleMaterialBundle(materialSources, {
				maxTextChars: 36_000,
				maxImages: 8,
				supportsVision: generatorSupportsVision,
				includeToolGuidance: true,
			})
		: null;
	const materialExcerpts = materialBundle?.excerpts ?? [];
	const materialImages = materialBundle?.images ?? [];
	const coverageTracker = createOnDemandCoverageTracker();
	const materialTools = !input.templateOnly && materialSources.length > 0
		? createGoalMaterialTools(materialSources, {
				supportsVision: generatorSupportsVision,
				imageResizeOptions: generatorEngine?.model.inputLimits?.images?.resize,
				initialCaches: materialBundle?.caches,
				onMaterialInspected: coverageTracker.onMaterialInspected,
			})
		: undefined;

	const paper = input.templateOnly
		? buildTemplateMockExamPaper({
				title: input.title,
				subject,
				taskCount: input.taskCount,
				goal,
				topics: input.topics,
				permittedAids: input.permittedAids,
			})
		: await generateMockExamPaper({
				title: input.title,
				subject,
				durationMinutes,
				taskCount: input.taskCount,
				goal,
				sourcePrompt: input.sourcePrompt,
				materialExcerpts,
				materialCoverageSummary: [sourceBrief(goal, materialSources), materialBundle?.coverageSummaryForPrompt].filter(Boolean).join("\n"),
				materialImages,
				materialTools,
				permittedAids: input.permittedAids ?? goal?.scopeContract.permittedAids,
				focusCompetencies,
				engine: goal && generatorEngine ? guardGoalEngine(goal, generatorEngine) : generatorEngine,
				signal: opts?.signal,
			});
	const finalCoverage = materialBundle?.coverage.length
		? coverageTracker.applyToCoverage(materialBundle.coverage)
		: undefined;

	const now = new Date().toISOString();
	const answers: Record<string, ExamTaskDraftAnswer> = {};
	for (const task of paper.tasks) {
		answers[task.id] = {
			taskId: task.id,
			text: "",
			attachmentIds: [],
			flagged: false,
			updatedAt: now,
		};
	}

	const sim: MockExamSimulation = {
		id: randomUuid(),
		title: paper.title,
		subject,
		...(goal ? { goalId: goal.id } : {}),
		sourceMode,
		...(input.sourcePrompt ? { sourcePrompt: input.sourcePrompt } : {}),
		...(input.sourceAttachmentIds?.length ? { sourceAttachmentIds: input.sourceAttachmentIds } : {}),
		...(libraryRefs.length ? { sourceLibraryRefs: libraryRefs } : {}),
		...(finalCoverage?.length ? { sourceCoverage: finalCoverage } : {}),
		status: "in_progress",
		durationMinutes,
		permittedAids: paper.permittedAids,
		instructions: paper.instructions,
		tasks: paper.tasks,
		answers,
		startedAt: now,
		elapsedSeconds: 0,
		createdAt: now,
		updatedAt: now,
	};

	await enqueueSqliteExamSimWork(() => {
		if (goal && !input.templateOnly) assertCurrentSources(goal);
		const freshGoal = goal ? editableLinkGoal(goal.id) : null;
		stores.examSimStore.saveSimulation(sim);
		if (freshGoal && !freshGoal.linkedExamSimIds.includes(sim.id)) {
			stores.goalsStore.saveGoal({
				...freshGoal,
				linkedExamSimIds: [sim.id, ...freshGoal.linkedExamSimIds],
				updatedAt: now,
			});
		}
	});
	emit("exam-sim-changed", { simId: sim.id, ...(sim.goalId ? { goalId: sim.goalId } : {}) });
	if (sim.goalId) emit("goals-changed", { goalId: sim.goalId });
	return sanitizeExamSimulationForClient(sim);
	});
}

export function saveExamSimulationDraft(
	id: string,
	patch: {
		answers?: Record<string, Partial<ExamTaskDraftAnswer>>;
		elapsedSeconds?: number;
		goodNotesPages?: GoodNotesPageMapping[];
		goodNotesAttachmentId?: string;
	},
): MockExamSimulation | null {
	const sim = stores.examSimStore.getSimulation(id);
	if (!sim) return null;
	if (sim.status === "submitted" || sim.status === "graded" || gradingInFlightIds().has(id)) {
		throw new ExamSimConflictError("Submitted or grading practice exams cannot edit draft answers.");
	}
	if (patch.goodNotesPages !== undefined && patch.goodNotesAttachmentId !== undefined) {
		if (!sim.goodNotesUpload || sim.goodNotesUpload.attachmentId !== patch.goodNotesAttachmentId) {
			throw new Error("GoodNotes PDF was replaced — reload the latest pages before changing links.");
		}
	}

	const now = new Date().toISOString();
	const nextAnswers: Record<string, ExamTaskDraftAnswer> = { ...sim.answers };
	if (patch.answers) {
		for (const [taskId, delta] of Object.entries(patch.answers)) {
			if (!sim.tasks.some((t) => t.id === taskId)) continue;
			const existing = nextAnswers[taskId];
			const editedAt = delta.updatedAt === undefined ? NaN : Date.parse(delta.updatedAt);
			// A save from the previous document can reach the server after reload.
			if (existing && Number.isFinite(editedAt) && editedAt <= Date.parse(existing.updatedAt)) continue;
			const prev = existing ?? {
				taskId,
				text: "",
				attachmentIds: [],
				flagged: false,
				updatedAt: now,
			};
			nextAnswers[taskId] = {
				taskId,
				text: typeof delta.text === "string" ? delta.text : prev.text,
				attachmentIds: Array.isArray(delta.attachmentIds)
					? delta.attachmentIds.map(String).filter(Boolean)
					: prev.attachmentIds,
				flagged: typeof delta.flagged === "boolean" ? delta.flagged : prev.flagged,
				updatedAt: Number.isFinite(editedAt) ? new Date(editedAt).toISOString() : now,
			};
		}
	}

	const validTaskIds = new Set(sim.tasks.map((t) => t.id));
	const sanitizedGoodNotesPages = patch.goodNotesPages?.map((p) => {
		const validLinkedTaskIds = p.taskIds.filter((tid) => validTaskIds.has(tid));
		const confirmedContent = typeof p.userConfirmedContent === "boolean" ? p.userConfirmedContent : undefined;
		const confirmedBlank =
			confirmedContent === true
				? false
				: typeof p.userConfirmedBlank === "boolean"
					? p.userConfirmedBlank
					: undefined;
		const confirmedBlankTaskIds =
			confirmedContent === true || confirmedBlank === true
				? undefined
				: Array.isArray(p.userConfirmedBlankTaskIds)
					? [...new Set(p.userConfirmedBlankTaskIds.filter((tid) => validLinkedTaskIds.includes(tid)))]
					: undefined;
		return {
			page: p.page,
			taskIds: validLinkedTaskIds,
			classification: p.classification,
			...(p.matchSource ? { matchSource: p.matchSource } : {}),
			...(confirmedContent !== undefined ? { userConfirmedContent: confirmedContent } : {}),
			...(confirmedBlank !== undefined ? { userConfirmedBlank: confirmedBlank } : {}),
			...(confirmedBlankTaskIds && confirmedBlankTaskIds.length > 0
				? { userConfirmedBlankTaskIds: confirmedBlankTaskIds }
				: {}),
		};
	});

	const nextGoodNotes =
		sanitizedGoodNotesPages && sim.goodNotesUpload
			? { ...sim.goodNotesUpload, pages: sanitizedGoodNotesPages }
			: sim.goodNotesUpload;

	const updated: MockExamSimulation = {
		...sim,
		status: "in_progress",
		answers: nextAnswers,
		elapsedSeconds:
			typeof patch.elapsedSeconds === "number" && Number.isFinite(patch.elapsedSeconds) && patch.elapsedSeconds >= 0
				? Math.max(sim.elapsedSeconds || 0, Math.round(patch.elapsedSeconds))
				: sim.elapsedSeconds,
		...(nextGoodNotes ? { goodNotesUpload: nextGoodNotes } : {}),
		updatedAt: now,
	};

	stores.examSimStore.saveSimulation(updated);
	return enrichClientSimulation(updated);
}

/**
 * Attaches a GoodNotes / handwritten solved PDF to an exam simulation,
 * inspects every page individually, and assigns a smart initial page-to-task mapping.
 */
export async function attachGoodNotesPdfToSimulation(
	id: string,
	attachmentId: string,
): Promise<MockExamSimulation | null> {
	return withLongRunningProfileOperation("exam-sim:attach-goodnotes", async () => {
	const sim = stores.examSimStore.getSimulation(id);
	if (!sim) return null;
	if (sim.status === "submitted" || sim.status === "graded" || gradingInFlightIds().has(id)) {
		throw new Error("Cannot replace or attach a GoodNotes PDF after submission or while grading is in progress.");
	}
	const resolved = resolveAttachmentFile(attachmentId);
	if (!resolved) throw new Error(`Uploaded file "${attachmentId}" not found.`);

	const inspected = await inspectPdfFile(resolved.filePath, { maxRenderPages: 24, renderVision: false });
	if (inspected.pageCount <= 0 || inspected.pages.length === 0) {
		throw new Error(
			inspected.warnings[0] ??
				"Could not read any pages from this PDF. Your previous upload was kept — please export a valid PDF and try again.",
		);
	}
	const pages: GoodNotesPageMapping[] = inspected.pages.map((p, idx) => {
		// Smart initial mapping: try matching "Task N" in text layer, else distribute proportionally
		const matchedIds: string[] = [];
		const text = inspected.pageMarkdown[p.page] ?? "";
		let matchedPromptLen = 0;
		for (const task of sim.tasks) {
			const rx = new RegExp(`\\b(Task|Aufgabe|Question)\\s*${task.number}\\b`, "i");
			if (rx.test(text)) {
				matchedIds.push(task.id);
				matchedPromptLen += task.title.length + task.prompt.length;
			}
		}
		// Prevent unmodified exported exam-paper sheets (printed prompt text only, zero handwriting/images)
		// from being falsely reported as answered handwritten work.
		let effectiveClassification = p.classification;
		const looksLikeExportedExamTemplate =
			p.classification === "text" &&
			p.annotationCount === 0 &&
			p.imageCount === 0 &&
			matchedIds.length > 0 &&
			/practice exam|übungsklausur|klausur|learnharness|points|punkte|aufgabe|write your/i.test(text) &&
			text.trim().length <= matchedPromptLen + 140;
		if (looksLikeExportedExamTemplate) {
			effectiveClassification = "empty";
		}

		let matchSource: GoodNotesPageMapping["matchSource"] = matchedIds.length > 0 ? "text_match" : undefined;
		if (matchedIds.length === 0 && sim.tasks.length > 0 && effectiveClassification !== "empty") {
			const fallbackIdx = Math.min(sim.tasks.length - 1, Math.floor((idx * sim.tasks.length) / Math.max(1, inspected.pageCount)));
			matchedIds.push(sim.tasks[fallbackIdx]!.id);
			matchSource = "auto_order";
		}
		return {
			page: p.page,
			taskIds: matchedIds,
			classification: effectiveClassification,
			...(matchSource ? { matchSource } : {}),
		};
	});

	const updated = await enqueueSqliteExamSimWork(() => {
		const fresh = stores.examSimStore.getSimulation(id);
		if (!fresh) return null;
		if (fresh.status === "submitted" || fresh.status === "graded") {
			throw new Error("Cannot replace or attach a GoodNotes PDF after submission.");
		}
		const now = new Date().toISOString();
		const next: MockExamSimulation = {
			...fresh,
			goodNotesUpload: {
				attachmentId,
				filename: resolved.meta.filename,
				uploadedAt: now,
				pageCount: inspected.pageCount,
				pages,
				warnings: inspected.warnings,
			},
			updatedAt: now,
		};
		stores.examSimStore.saveSimulation(next);
		return next;
	});
	if (!updated) return null;
	emit("exam-sim-changed", { simId: updated.id, ...(updated.goalId ? { goalId: updated.goalId } : {}) });
	return sanitizeExamSimulationForClient(updated);
	});
}

async function collectGraderAttachments(
	sim: MockExamSimulation,
	opts?: { onlyTaskId?: string; skipGoodNotesPages?: ReadonlySet<number> },
): Promise<{
	pages: GraderPageAttachment[];
	textSubmissions: GraderTextSubmission[];
	hasImages: boolean;
	rasterFailedTaskIds: Set<string>;
	truncatedTextTaskIds: Set<string>;
	excludedLimitTaskIds: Set<string>;
	excludedTaskPdfLimitTaskIds: Set<string>;
	excludedBlankTaskIds: Set<string>;
	missingFileTaskIds: Set<string>;
	missingAttachmentTaskIds: Set<string>;
	renderedAttachmentIds: Set<string>;
	gradedPageStates: Record<number, GradedGoodNotesPageStatus>;
	gradedTaskPageStates: Record<string, Record<number, GradedGoodNotesPageStatus>>;
}> {
	const pages: GraderPageAttachment[] = [];
	const textSubmissions: GraderTextSubmission[] = [];
	let hasImages = false;
	const rasterFailedTaskIds = new Set<string>();
	const truncatedTextTaskIds = new Set<string>();
	const excludedLimitTaskIds = new Set<string>();
	const excludedTaskPdfLimitTaskIds = new Set<string>();
	const excludedBlankTaskIds = new Set<string>();
	const missingFileTaskIds = new Set<string>();
	const missingAttachmentTaskIds = new Set<string>();
	const renderedAttachmentIds = new Set<string>();
	const gradedPageStates: Record<number, GradedGoodNotesPageStatus> = {};
	const gradedTaskPageStates: Record<string, Record<number, GradedGoodNotesPageStatus>> = {};

	const recordTaskPageState = (taskIds: string[], pageNo: number, status: GradedGoodNotesPageStatus) => {
		const targetIds = opts?.onlyTaskId
			? taskIds.includes(opts.onlyTaskId)
				? [opts.onlyTaskId]
				: []
			: taskIds;
		for (const tid of targetIds) {
			if (!gradedTaskPageStates[tid]) gradedTaskPageStates[tid] = {};
			gradedTaskPageStates[tid][pageNo] = status;
		}
	};

	// 1. GoodNotes uploaded PDF pages (single canonical 24-page selection shared with UI)
	if (sim.goodNotesUpload) {
		const allPages = sim.goodNotesUpload.pages;
		const pagesToRender: GoodNotesPageMapping[] = [];

		if (opts?.onlyTaskId) {
			// Single-task clarification bypasses the 24-page whole-exam cap so overflow pages can be visually re-graded
			for (const p of allPages) {
				if (!p.taskIds.includes(opts.onlyTaskId)) continue;
				if (opts.skipGoodNotesPages?.has(p.page)) {
					recordTaskPageState(p.taskIds, p.page, "replaced");
					continue;
				}
				if (isGoodNotesPageConfirmedBlankForTask(p, opts.onlyTaskId)) {
					recordTaskPageState(p.taskIds, p.page, "confirmed_blank");
					continue;
				}
				if (isGoodNotesPageIncludedForGrading(p, opts.onlyTaskId)) {
					pagesToRender.push(p);
				} else {
					recordTaskPageState(p.taskIds, p.page, "excluded_blank");
					excludedBlankTaskIds.add(opts.onlyTaskId);
				}
			}
		} else {
			const selection = selectGoodNotesPagesForGrading(allPages);
			for (const p of allPages) {
				if (selection.includedPageNumbers.has(p.page)) continue;
				if (isGoodNotesPageConfirmedBlankAll(p)) {
					gradedPageStates[p.page] = "confirmed_blank";
					recordTaskPageState(p.taskIds, p.page, "confirmed_blank");
					continue;
				}
				if (selection.excludedByLimitPages.some((ep) => ep.page === p.page)) {
					const confirmedBlankTids = p.taskIds.filter((tid) => isGoodNotesPageConfirmedBlankForTask(p, tid));
					const activeLimitTids = p.taskIds.filter((tid) => !isGoodNotesPageConfirmedBlankForTask(p, tid));
					if (confirmedBlankTids.length > 0) recordTaskPageState(confirmedBlankTids, p.page, "confirmed_blank");
					if (activeLimitTids.length > 0) {
						gradedPageStates[p.page] = "excluded_limit";
						recordTaskPageState(activeLimitTids, p.page, "excluded_limit");
						for (const tid of activeLimitTids) excludedLimitTaskIds.add(tid);
					} else {
						gradedPageStates[p.page] = "confirmed_blank";
					}
				} else if (p.taskIds.length > 0) {
					let anyUnconfirmedBlank = false;
					for (const tid of p.taskIds) {
						if (isGoodNotesPageConfirmedBlankForTask(p, tid)) {
							recordTaskPageState([tid], p.page, "confirmed_blank");
						} else {
							recordTaskPageState([tid], p.page, "excluded_blank");
							excludedBlankTaskIds.add(tid);
							anyUnconfirmedBlank = true;
						}
					}
					gradedPageStates[p.page] = anyUnconfirmedBlank ? "excluded_blank" : "confirmed_blank";
				}
			}
			pagesToRender.push(...selection.includedPages);
		}

		// Split each rendered page's taskIds into per-task confirmed-blank tasks vs active grading tasks
		// so confirming a shared readable page blank for Task A NEVER marks Task A as "included" or sends it for Task A!
		const renderEntries = pagesToRender.flatMap((mapping) => {
			if (opts?.onlyTaskId) {
				return [{ mapping, activeTaskIds: [opts.onlyTaskId] }];
			}
			const confirmedBlankTids = mapping.taskIds.filter((tid) => isGoodNotesPageConfirmedBlankForTask(mapping, tid));
			const activeTaskIds = mapping.taskIds.filter((tid) => !isGoodNotesPageConfirmedBlankForTask(mapping, tid));
			if (confirmedBlankTids.length > 0) {
				recordTaskPageState(confirmedBlankTids, mapping.page, "confirmed_blank");
			}
			if (activeTaskIds.length === 0) {
				gradedPageStates[mapping.page] = "confirmed_blank";
				return [];
			}
			return [{ mapping, activeTaskIds }];
		});

		const resolved = resolveAttachmentFile(sim.goodNotesUpload.attachmentId);
		if (!resolved || !fs.existsSync(resolved.filePath)) {
			// Never silently skip a missing PDF — mark affected active pages & tasks explicitly for mandatory needsReview
			for (const { mapping, activeTaskIds } of renderEntries) {
				gradedPageStates[mapping.page] = "missing_file";
				recordTaskPageState(activeTaskIds, mapping.page, "missing_file");
				for (const tid of activeTaskIds) missingFileTaskIds.add(tid);
				pages.push({
					page: mapping.page,
					taskIds: activeTaskIds,
					textExcerpt: "(Uploaded GoodNotes PDF file could not be found on disk — flag needsReview.)",
				});
			}
		} else if (renderEntries.length > 0) {
			const pageNumbers = renderEntries.map((e) => e.mapping.page);
			try {
				const rendered = await getHeadless().renderPdfPages(resolved.filePath, pageNumbers, { dpi: 150, fitLongSide: 1600 });
				const byNo = new Map(rendered.map((r) => [r.page, r.png]));
				for (const { mapping, activeTaskIds } of renderEntries) {
					const png = byNo.get(mapping.page);
					if (png) {
						hasImages = true;
						gradedPageStates[mapping.page] = "included";
						recordTaskPageState(activeTaskIds, mapping.page, "included");
						pages.push({
							page: mapping.page,
							taskIds: activeTaskIds,
							pngBase64: png.toString("base64"),
							mimeType: "image/png",
						});
					} else {
						gradedPageStates[mapping.page] = "raster_failed";
						recordTaskPageState(activeTaskIds, mapping.page, "raster_failed");
						for (const tid of activeTaskIds) rasterFailedTaskIds.add(tid);
						pages.push({
							page: mapping.page,
							taskIds: activeTaskIds,
							textExcerpt: "(Could not rasterize PDF page — flag needsReview.)",
						});
					}
				}
			} catch {
				// If PDF rendering fails for a malformed/test file, mark every active mapped task for mandatory needsReview
				for (const { mapping, activeTaskIds } of renderEntries) {
					gradedPageStates[mapping.page] = "raster_failed";
					recordTaskPageState(activeTaskIds, mapping.page, "raster_failed");
					for (const tid of activeTaskIds) rasterFailedTaskIds.add(tid);
					pages.push({
						page: mapping.page,
						taskIds: activeTaskIds,
						textExcerpt: "(Could not rasterize PDF page — flag needsReview.)",
					});
				}
			}
		}
	}

	// 2. Per-task uploaded sketches / image / PDF / text & code attachments (scoped strictly to onlyTaskId when clarifying!)
	const MAX_EXAM_TEXT_FILE_CHARS = 24_000;
	const MAX_EXAM_TOTAL_TEXT_CHARS = 60_000;
	let remainingTotalTextChars = MAX_EXAM_TOTAL_TEXT_CHARS;
	let syntheticPage = 100;
	for (const task of sim.tasks) {
		if (opts?.onlyTaskId && task.id !== opts.onlyTaskId) continue;
		const ans = sim.answers[task.id];
		for (const aid of ans?.attachmentIds ?? []) {
			const resolved = resolveAttachmentFile(aid);
			if (!resolved || !fs.existsSync(resolved.filePath)) {
				missingAttachmentTaskIds.add(task.id);
				continue;
			}
			if (resolved.meta.mimeType.startsWith("image/")) {
				const buf = fs.readFileSync(resolved.filePath);
				if (buf.length === 0) {
					rasterFailedTaskIds.add(task.id);
					continue;
				}
				hasImages = true;
				renderedAttachmentIds.add(aid);
				pages.push({
					page: ++syntheticPage,
					taskIds: [task.id],
					pngBase64: buf.toString("base64"),
					mimeType: resolved.meta.mimeType,
				});
			} else if (
				resolved.meta.mimeType === "application/pdf" ||
				path.extname(resolved.meta.filename).toLowerCase() === ".pdf"
			) {
				try {
					let totalPages = 3;
					try {
						const inspected = await inspectPdfFile(resolved.filePath);
						if (inspected.pageCount > 0) totalPages = inspected.pageCount;
					} catch {
						// Fallback to first 3 pages when pdf inspection metadata is unavailable.
					}
					const pagesToRender = Array.from(
						{ length: Math.min(totalPages, MAX_PER_TASK_PDF_PAGES) },
						(_, i) => i + 1,
					);
					if (totalPages > MAX_PER_TASK_PDF_PAGES) {
						excludedTaskPdfLimitTaskIds.add(task.id);
					}
					const rendered = await getHeadless().renderPdfPages(resolved.filePath, pagesToRender, { dpi: 150, fitLongSide: 1600 });
					if (rendered.length === 0) {
						rasterFailedTaskIds.add(task.id);
					} else {
						renderedAttachmentIds.add(aid);
					}
					for (const r of rendered) {
						hasImages = true;
						pages.push({
							page: ++syntheticPage,
							taskIds: [task.id],
							pngBase64: r.png.toString("base64"),
							mimeType: "image/png",
						});
					}
				} catch {
					rasterFailedTaskIds.add(task.id);
				}
			} else if (
				isTextAttachmentMime(resolved.meta.mimeType) ||
				resolved.meta.mimeType === "application/x-ipynb+json"
			) {
				try {
					const loaded = readAttachmentBytes(aid);
					if (!loaded) {
						missingAttachmentTaskIds.add(task.id);
						continue;
					}
					const extracted = await extractDocumentFromBytes(loaded.bytes, loaded.meta.mimeType, loaded.meta.filename);
					const full = extracted.text.trim();
					if (!full && extracted.visualAssets.length === 0) {
						rasterFailedTaskIds.add(task.id);
						continue;
					}
					const cap = Math.max(0, Math.min(MAX_EXAM_TEXT_FILE_CHARS, remainingTotalTextChars));
					const truncated = full.length > cap;
					const content = truncated ? full.slice(0, cap) : full;
					remainingTotalTextChars = Math.max(0, remainingTotalTextChars - content.length);
					if (truncated) truncatedTextTaskIds.add(task.id);
					renderedAttachmentIds.add(aid);
					textSubmissions.push({
						attachmentId: aid,
						taskId: task.id,
						filename: loaded.meta.filename,
						format: extracted.format,
						content,
						truncated,
						originalChars: full.length,
					});
					// Also include up to 2 embedded notebook output plots when present
					for (const asset of extracted.visualAssets.slice(0, 2)) {
						hasImages = true;
						pages.push({
							page: ++syntheticPage,
							taskIds: [task.id],
							pngBase64: asset.dataBase64,
							mimeType: asset.mimeType,
							textExcerpt: asset.label,
						});
					}
				} catch {
					rasterFailedTaskIds.add(task.id);
				}
			}
		}
	}

	return {
		pages,
		textSubmissions,
		hasImages,
		rasterFailedTaskIds,
		truncatedTextTaskIds,
		excludedLimitTaskIds,
		excludedTaskPdfLimitTaskIds,
		excludedBlankTaskIds,
		missingFileTaskIds,
		missingAttachmentTaskIds,
		renderedAttachmentIds,
		gradedPageStates,
		gradedTaskPageStates,
	};
}

type GeneratedExamEvidenceEntry = ReturnType<typeof buildEvidenceEntriesFromExamSim>[number];

/**
 * Single canonical per-task competency resolution shared by `commitExamSimulationToMemory`,
 * post-commit sync, and `launchExamFollowUpSession` so follow-up sessions and Learning Profile
 * evidence ALWAYS target the exact same competency ID per task.
 */
function resolveOrCreateExamTaskCompetenciesInLock(
	sim: MockExamSimulation,
	task: Pick<ExamTask, "competencyIds" | "title" | "roadmapNodeId">,
	topicLabel: string,
	competencies: ReturnType<typeof stores.learnerStore.listCompetencies>,
	canonicalMap: Map<string, string>,
	activeCompIds: Set<string>,
	nowIso: string,
): { compIds: string[]; createdCompetency: boolean } {
	let createdCompetency = false;
	let compIds = [
		...new Set(
			task.competencyIds
				.map((cid) => resolveCanonicalCompetencyId(cid, canonicalMap))
				.filter((cid) => activeCompIds.has(cid)),
		),
	];
	if (compIds.length === 0) {
		const targetTopic = topicLabel.trim() || task.title.trim() || "General";
		const existing = competencies.find(
			(c) =>
				!c.archived &&
				!c.mergedIntoId &&
				c.subject.toLowerCase() === sim.subject.toLowerCase() &&
				(c.title.toLowerCase() === targetTopic.toLowerCase() ||
					c.topic.toLowerCase() === targetTopic.toLowerCase() ||
					c.aliases.some((a) => a.toLowerCase() === targetTopic.toLowerCase())),
		);
		if (existing) {
			compIds = [existing.id];
		} else {
			const newCompId = `comp_${slugifyExamComp(sim.subject)}_${slugifyExamComp(targetTopic)}_${randomUuid().slice(0, 6)}`;
			competencies.push({
				id: newCompId,
				subject: sim.subject,
				topic: targetTopic,
				title: targetTopic,
				aliases: [],
				goalIds: sim.goalId ? [sim.goalId] : [],
				roadmapNodeIds: task.roadmapNodeId ? [task.roadmapNodeId] : [],
				createdAt: nowIso,
				updatedAt: nowIso,
			});
			activeCompIds.add(newCompId);
			compIds = [newCompId];
			createdCompetency = true;
		}
	}
	return { compIds, createdCompetency };
}

/**
 * Apply resolved per-task competency IDs back onto a simulation's tasks array without clobbering
 * other fields. Keeps follow-up actions and Learning Profile aligned on the same competency IDs.
 */
function mergeResolvedTaskCompetencies(
	tasks: readonly ExamTask[],
	resolvedByTaskId: ReadonlyMap<string, readonly string[]>,
): { tasks: ExamTask[]; changed: boolean } {
	let changed = false;
	const nextTasks = tasks.map((task) => {
		const resolved = resolvedByTaskId.get(task.id);
		if (!resolved || resolved.length === 0) return task;
		if (
			task.competencyIds.length === resolved.length &&
			task.competencyIds.every((id, idx) => id === resolved[idx])
		) {
			return task;
		}
		changed = true;
		return { ...task, competencyIds: [...resolved] };
	});
	return { tasks: nextTasks, changed };
}

/**
 * Shared in-lock helper that resolves/creates canonical competencies for an exam evidence entry,
 * appends the evidence to Learner Memory, and creates a watchpoint if conceptual/execution gaps exist.
 * Used by both `commitExamSimulationToMemory` and `applyCommittedExamTaskSyncInLock` (for newly
 * resolved previously-flagged tasks on standalone exams).
 */
function persistExamEvidenceAndWatchpointInLock(
	sim: MockExamSimulation,
	entry: GeneratedExamEvidenceEntry,
	competencies: ReturnType<typeof stores.learnerStore.listCompetencies>,
	canonicalMap: Map<string, string>,
	activeCompIds: Set<string>,
	existingWatchpoints: Watchpoint[],
	nowIso: string,
	protect = cardSupport(canonicalMap),
): { evidenceId: string; competencyIds: string[]; createdCompetency: boolean; createdWatchpoint: Watchpoint | null } {
	const { compIds, createdCompetency } = resolveOrCreateExamTaskCompetenciesInLock(
		sim,
		{
			competencyIds: entry.competencyIds,
			title: entry.topic,
			roadmapNodeId: entry.roadmapNodeId,
		},
		entry.topic,
		competencies,
		canonicalMap,
		activeCompIds,
		nowIso,
	);
	entry.competencyIds = compIds;
	protect(entry);

	const stored = stores.learnerStore.appendEvidence(entry);

	let createdWatchpoint: Watchpoint | null = null;
	const effOutcome = entry.adjustments.at(-1)?.newAssessment?.outcome ?? entry.original.outcome;
	const effMiss = entry.adjustments.at(-1)?.newAssessment?.missClass ?? entry.original.missClass;
	const effVerdict = entry.adjustments.at(-1)?.newAssessment?.verdict ?? entry.original.verdict;
	if (
		effOutcome !== "solved" &&
		(effMiss === "structural" || effMiss === "discrimination" || effMiss === "execution" || effMiss === "cue")
	) {
		const alreadyTracked = existingWatchpoints.some(
			(w) =>
				w.status === "active" &&
				w.competencyIds.some((cid) => compIds.includes(resolveCanonicalCompetencyId(cid, canonicalMap))) &&
				w.title.toLowerCase().includes(entry.topic.toLowerCase()),
		);
		if (!alreadyTracked) {
			const wp: Watchpoint = {
				id: randomUuid(),
				subject: sim.subject,
				topic: entry.topic,
				competencyIds: compIds,
				title: `Practice exam gap: ${entry.topic}`,
				pattern: effVerdict.slice(0, 260),
				missClass: effMiss,
				status: "active",
				evidenceIds: [stored.entry.id],
				source: "exam_sim",
				createdAt: nowIso,
				updatedAt: nowIso,
			};
			existingWatchpoints.push(wp);
			createdWatchpoint = wp;
		}
	}

	return { evidenceId: stored.entry.id, competencyIds: compIds, createdCompetency, createdWatchpoint };
}

/**
 * Normalizes a persisted pendingMemorySyncs record so legacy pre-Wave-9 partial queue entries
 * (which lacked `sequence`, `awardedPoints`, or `errorSplit`) are safely reconstructed from
 * verified clarification provenance instead of being replayed with `NaN` or wrong actor attribution.
 */
function normalizePendingMemorySyncItem(
	raw: Partial<PendingMemorySyncItem> & { taskId: string },
	sim: MockExamSimulation,
	fallbackSeq: number,
): PendingMemorySyncItem | null {
	if (
		typeof raw.id === "string" &&
		raw.id.length > 0 &&
		typeof raw.sequence === "number" &&
		Number.isFinite(raw.sequence) &&
		typeof raw.awardedPoints === "number" &&
		Number.isFinite(raw.awardedPoints) &&
		typeof raw.maxPoints === "number" &&
		Number.isFinite(raw.maxPoints) &&
		(raw.actor === "ai_reevaluator" || raw.actor === "learner_override") &&
		raw.errorSplit &&
		typeof raw.errorSplit.conceptual === "number" &&
		typeof raw.errorSplit.execution === "number" &&
		typeof raw.errorSplit.careless === "number"
	) {
		return {
			id: raw.id,
			sequence: raw.sequence,
			taskId: raw.taskId,
			actor: raw.actor,
			learnerNote: typeof raw.learnerNote === "string" ? raw.learnerNote : "",
			queuedAt: typeof raw.queuedAt === "string" ? raw.queuedAt : new Date().toISOString(),
			awardedPoints: raw.awardedPoints,
			maxPoints: raw.maxPoints,
			summaryFeedback: typeof raw.summaryFeedback === "string" ? raw.summaryFeedback : "",
			missClass: raw.missClass ?? null,
			errorSplit: raw.errorSplit,
			...(typeof raw.needsReview === "boolean" ? { needsReview: raw.needsReview } : {}),
			...(raw.model ? { model: raw.model } : {}),
		};
	}

	const tr = sim.grading?.taskResults.find((r) => r.taskId === raw.taskId);
	if (!tr || !raw.actor) return null;

	const rawNote = typeof raw.learnerNote === "string" ? raw.learnerNote.trim() : "";
	const matchingActorClarifications = tr.clarifications.filter((c) => c.actor === raw.actor);
	const verifiedClarification = rawNote
		? [...matchingActorClarifications].reverse().find((c) => c.learnerNote.trim() === rawNote)
		: matchingActorClarifications.at(-1);
	if (!verifiedClarification) return null;

	return {
		id: typeof raw.id === "string" && raw.id.length > 0 ? raw.id : `legacy-sync:${verifiedClarification.id}`,
		sequence: typeof raw.sequence === "number" && Number.isFinite(raw.sequence) ? raw.sequence : fallbackSeq,
		taskId: raw.taskId,
		actor: verifiedClarification.actor,
		learnerNote: rawNote || verifiedClarification.learnerNote,
		queuedAt: typeof raw.queuedAt === "string" && raw.queuedAt ? raw.queuedAt : verifiedClarification.at,
		awardedPoints: verifiedClarification.newPoints,
		maxPoints: tr.maxPoints,
		summaryFeedback: tr.summaryFeedback,
		missClass: tr.missClass,
		errorSplit: tr.errorSplit,
		...(typeof raw.needsReview === "boolean" ? { needsReview: raw.needsReview } : {}),
		...(raw.model || sim.grading?.model ? { model: raw.model ?? sim.grading?.model } : {}),
	};
}

function pendingSyncRawKey(raw: Partial<PendingMemorySyncItem> & { taskId: string }): string {
	if (typeof raw.id === "string" && raw.id.length > 0) return `id:${raw.id}`;
	const note = typeof raw.learnerNote === "string" ? raw.learnerNote.trim() : "";
	const seq = typeof raw.sequence === "number" && Number.isFinite(raw.sequence) ? String(raw.sequence) : "";
	return `anon:${raw.taskId}|${raw.actor ?? ""}|${note}|${raw.queuedAt ?? ""}|${seq}`;
}

/**
 * Inner synchronous helper (MUST be called inside `enqueueLearnerWork`) that idempotently
 * applies a single immutable post-commit correction snapshot in strict sequence order.
 */
function applyCommittedExamTaskSyncInLock(
	sim: MockExamSimulation,
	item: PendingMemorySyncItem,
	lastSyncedByTask: Record<string, number>,
	resolvedCompIdsByTask?: Map<string, string[]>,
): "applied" | "superseded" | "skipped" {
	if (!sim.grading?.committedToMemoryAt) return "skipped";
	const task = sim.tasks.find((t) => t.id === item.taskId);
	if (!task) return "skipped";

	// Strict provisional-review & page-completeness guard BEFORE both new-evidence and existing-evidence write paths:
	// NEVER let an unverified / needsReview re-grade or a task with unresolved GoodNotes pages overwrite confirmed Learning Profile evidence!
	const currentRes = sim.grading.taskResults.find((r) => r.taskId === item.taskId);
	if (
		!currentRes ||
		item.needsReview ||
		currentRes.needsReview ||
		(item.actor !== "learner_override" && taskHasUnresolvedGoodNotesPages(sim, item.taskId))
	) {
		return "skipped";
	}

	// Strict sequence guard: if a newer correction for this task was already confirmed in M1,
	// never replay an older failed correction on top of it (prevents a stale manual override from
	// re-stamping a newer AI re-grade as manual!).
	const prevSeq = lastSyncedByTask[item.taskId] ?? 0;
	if (prevSeq >= item.sequence) {
		return "superseded";
	}

	const dedupeKey = `exam-sim:${sim.id}:${task.id}`;
	const existing = stores.learnerStore.readEvidence().find((e) => e.dedupeKey === dedupeKey);
	if (!existing) {
		const nowIso = new Date().toISOString();
		const competencies = stores.learnerStore.listCompetencies();
		const canonicalMap = buildCanonicalCompetencyMap(competencies);
		const activeCompIds = new Set(competencies.filter((c) => !c.archived && !c.mergedIntoId).map((c) => c.id));
		const titleMap = new Map<string, string>(competencies.map((c) => [c.id, c.title]));
		const generated = buildEvidenceEntriesFromExamSim(sim, titleMap, nowIso).find(
			(e) => e.examTaskId === task.id,
		);
		if (!generated) return "skipped";
		const existingWatchpoints = stores.learnerStore.listWatchpoints();
		const { competencyIds, createdCompetency, createdWatchpoint } = persistExamEvidenceAndWatchpointInLock(
			sim,
			generated,
			competencies,
			canonicalMap,
			activeCompIds,
			existingWatchpoints,
			nowIso,
		);
		if (resolvedCompIdsByTask && competencyIds.length > 0) {
			resolvedCompIdsByTask.set(task.id, competencyIds);
		}
		if (createdCompetency) {
			stores.learnerStore.saveCompetencies(competencies);
		}
		if (createdWatchpoint) {
			stores.learnerStore.saveWatchpoints(existingWatchpoints);
		}
		reconcileWatchpointsSync();
		emit("learner-memory-changed", {});
		if (sim.goalId) emit("goals-changed", { goalId: sim.goalId });
		return "applied";
	}

	// Idempotent guard: if this exact adjustment ID was already applied on an earlier retry, skip cleanly.
	if (existing.adjustments.some((a) => a.id === item.id)) {
		return "applied";
	}

	const pts = item.awardedPoints;
	const maxPts = item.maxPoints > 0 ? item.maxPoints : task.maxPoints;
	const ratio = maxPts > 0 ? pts / maxPts : 0;
	const outcome: EvidenceOutcome = ratio >= 0.85 ? "solved" : ratio >= 0.4 ? "partial" : "incorrect";
	const missClass: MissClass | null =
		outcome === "solved"
			? null
			: item.missClass ??
				(item.errorSplit.conceptual >= item.errorSplit.execution &&
				item.errorSplit.conceptual >= item.errorSplit.careless
					? "structural"
					: item.errorSplit.careless > item.errorSplit.execution
						? "careless"
						: "execution");

	const adjustment: EvidenceAdjustment = {
		id: item.id,
		at: item.queuedAt || new Date().toISOString(),
		action: item.actor === "ai_reevaluator" ? "re_evaluate" : "override",
		reasonCategory: item.actor === "ai_reevaluator" ? "misinterpreted" : "unfair_grading",
		...(item.learnerNote.trim() ? { note: item.learnerNote.trim() } : {}),
		actor: item.actor === "ai_reevaluator" ? "ai_reevaluator" : "learner",
		isManualOverride: item.actor === "learner_override",
		newAssessment: {
			outcome,
			rung: existing.independence ? null : "R0",
			missClass,
			score: Math.round(ratio * 1000) / 1000,
			verdict:
				item.actor === "learner_override"
					? `${item.summaryFeedback} (Adjusted to ${pts}/${maxPts} pts)`
					: item.summaryFeedback,
			gradingMethod: item.actor === "learner_override" ? "manual" : "exam_rubric",
		},
		...(item.actor === "ai_reevaluator" && (item.model || sim.grading?.model)
			? { model: item.model ?? sim.grading!.model }
			: {}),
	};
	stores.learnerStore.appendEvidenceAdjustment(existing.id, adjustment);
	reconcileWatchpointsSync();
	emit("learner-memory-changed", {});
	if (sim.goalId) emit("goals-changed", { goalId: sim.goalId });
	return "applied";
}

/**
 * Sync a post-commit Clarify & Re-grade or Manual Override snapshot back to M1 Learner Memory
 * in sequence order. Reads fresh simulation state inside `enqueueLearnerWork` so concurrent
 * post-commit edits never compare against a stale `lastSyncedSequenceByTask`.
 */
async function syncCommittedExamTaskToMemory(
	simId: string,
	item: PendingMemorySyncItem,
): Promise<{ outcome: "applied" | "superseded" | "skipped"; resolvedCompIdsByTask: Map<string, string[]> }> {
	return enqueueSqliteLearnerWork(() => {
		const resolvedCompIdsByTask = new Map<string, string[]>();
		const freshSim = stores.examSimStore.getSimulation(simId);
		if (!freshSim?.grading?.committedToMemoryAt) {
			return { outcome: "skipped" as const, resolvedCompIdsByTask };
		}
		const lastSyncedByTask = freshSim.grading.lastSyncedSequenceByTask ?? {};
		const outcome = applyCommittedExamTaskSyncInLock(freshSim, item, lastSyncedByTask, resolvedCompIdsByTask);
		return { outcome, resolvedCompIdsByTask };
	});
}

export async function submitAndGradeExamSimulation(
	id: string,
	opts?: { engine?: PiEngine; signal?: AbortSignal },
): Promise<MockExamSimulation | null> {
	return withLongRunningProfileOperation("exam-sim:submit-and-grade", async () => {
	const sim = stores.examSimStore.getSimulation(id);
	if (!sim) return null;
	if (gradingInFlightIds().has(id)) {
		throw new ExamSimConflictError("Grading is already in progress for this practice exam.");
	}
	// Never re-grade and overwrite an already-graded exam (preserves clarifications, overrides, and commit stamps).
	if (sim.status === "graded" && sim.grading) {
		return enrichClientSimulation(sim);
	}

	// Keep on-disk status at `in_progress` while grading executes so any provider/model/network error
	// NEVER permanently locks the exam or leaks hiddenRubric/modelSolution.
	gradingInFlightIds().add(id);
	try {
		const submittedAt = sim.submittedAt ?? new Date().toISOString();
		const snapshotForGrading: MockExamSimulation = {
			...sim,
			submittedAt,
		};

		const {
			pages,
			textSubmissions,
			hasImages,
			rasterFailedTaskIds,
			truncatedTextTaskIds,
			excludedLimitTaskIds,
			excludedTaskPdfLimitTaskIds,
			excludedBlankTaskIds,
			missingFileTaskIds,
			missingAttachmentTaskIds,
			gradedPageStates,
			gradedTaskPageStates,
		} = await collectGraderAttachments(snapshotForGrading);
		const engine =
			opts?.engine ??
			resolveConfiguredRoleEngine("examGrader", {
				requireVision: hasImages,
				background: false,
			});

		let grading = await gradeMockExamSubmission({
			sim: snapshotForGrading,
			pages,
			textSubmissions,
			engine,
			signal: opts?.signal,
		});

		// Programmatically enforce needsReview on any task whose PDF/attachment was missing, failed rasterization, exceeded the 24-page cap, had truncated code/text, or had an unconfirmed blank/unreadable page.
		const patchedResults = grading.taskResults.map((tr) => {
			if (missingFileTaskIds.has(tr.taskId) || missingAttachmentTaskIds.has(tr.taskId)) {
				return {
					...tr,
					needsReview: true,
					uncertaintyReason:
						tr.uncertaintyReason ??
						"An uploaded file for this task could not be found during grading — tap 'Replace unreadable work / Clarify & Re-check' below to attach a clear file.",
				};
			}
			if (rasterFailedTaskIds.has(tr.taskId)) {
				return {
					...tr,
					needsReview: true,
					uncertaintyReason:
						tr.uncertaintyReason ??
						"One or more uploaded files could not be read or rendered — please review this task or clarify your steps.",
				};
			}
			if (truncatedTextTaskIds.has(tr.taskId)) {
				return {
					...tr,
					needsReview: true,
					uncertaintyReason:
						tr.uncertaintyReason ??
						"An uploaded text/code file exceeded the grading character budget and was partially truncated — please review the score or clarify any omitted sections.",
				};
			}
			if (excludedTaskPdfLimitTaskIds.has(tr.taskId)) {
				return {
					...tr,
					needsReview: true,
					uncertaintyReason:
						tr.uncertaintyReason ??
						`An uploaded PDF answer exceeded the ${MAX_PER_TASK_PDF_PAGES}-page visual grading limit — please review or clarify this task.`,
				};
			}
			if (excludedLimitTaskIds.has(tr.taskId)) {
				return {
					...tr,
					needsReview: true,
					uncertaintyReason:
						tr.uncertaintyReason ??
						"One or more linked GoodNotes pages exceeded the 24-page visual grading limit — please review or clarify this task.",
				};
			}
			if (excludedBlankTaskIds.has(tr.taskId)) {
				return {
					...tr,
					needsReview: true,
					uncertaintyReason:
						tr.uncertaintyReason ??
						"One or more linked GoodNotes pages appeared blank or hard to read and were excluded from grading — attach a clearer photo/PDF or confirm the page was intentionally left blank.",
				};
			}
			return tr;
		});
		grading = recalculateExamGrading(snapshotForGrading.tasks, patchedResults, {
			gradedAt: grading.gradedAt,
			model: grading.model,
			overallFeedback: grading.overallFeedback,
			gradedPageStates,
			gradedTaskPageStates,
		});

		const finished: MockExamSimulation = {
			...snapshotForGrading,
			status: "graded",
			submittedAt,
			grading,
			updatedAt: new Date().toISOString(),
		};
		const persisted = await enqueueSqliteExamSimWork(() => {
			const current = stores.examSimStore.getSimulation(id);
			if (current?.status === "graded" && current.grading) {
				return current;
			}
			stores.examSimStore.saveSimulation(finished);
			return finished;
		});

		// Record focused study minutes in Activity Index using canonical helper (matches full rebuild 1:1)
		updateActivityIndexForExamSim(persisted);

		emit("exam-sim-changed", { simId: persisted.id, ...(persisted.goalId ? { goalId: persisted.goalId } : {}) });
		if (persisted.goalId) emit("goals-changed", { goalId: persisted.goalId });
		return enrichClientSimulation(persisted);
	} finally {
		gradingInFlightIds().delete(id);
	}
	});
}

export async function clarifyExamSimulationTask(
	id: string,
	taskId: string,
	learnerNote: string,
	opts?: {
		engine?: PiEngine;
		signal?: AbortSignal;
		attachmentId?: string;
		replaceGoodNotesPage?: number;
		confirmBlankGoodNotesPage?: number;
	},
): Promise<MockExamSimulation | null> {
	return withLongRunningProfileOperation("exam-sim:clarify", async () => {
	if (gradingInFlightIds().has(id)) {
		throw new ExamSimConflictError("Grading is currently in progress for this practice exam.");
	}
	const taskLockKey = `${id}:${taskId}`;
	if (clarifyInFlightKeys().has(taskLockKey)) {
		throw new ExamSimConflictError("A re-check is already in progress for this task.");
	}
	clarifyInFlightKeys().add(taskLockKey);
	try {
	const sim = stores.examSimStore.getSimulation(id);
	if (!sim || !sim.grading) return null;
	const task = sim.tasks.find((t) => t.id === taskId);
	const prev = sim.grading.taskResults.find((r) => r.taskId === taskId);
	if (!task || !prev) throw new Error("Task not found in this practice exam.");
	const startedTaskRevision = {
		clarificationsLen: prev.clarifications.length,
		overridePoints: prev.overridePoints,
		awardedPoints: prev.awardedPoints,
	};

	// Validate replacement attachment strictly BEFORE mutating the exam or calling the grader
	if (opts?.attachmentId) {
		const resolved = resolveAttachmentFile(opts.attachmentId);
		if (!resolved || !fs.existsSync(resolved.filePath)) {
			throw new ExamSimValidationError(
				"Uploaded replacement file could not be found — please re-upload a clear photo or PDF.",
			);
		}
		const isImage = resolved.meta.mimeType.startsWith("image/");
		const isPdf =
			resolved.meta.mimeType === "application/pdf" ||
			path.extname(resolved.meta.filename).toLowerCase() === ".pdf";
		const isTextOrNotebook =
			isTextAttachmentMime(resolved.meta.mimeType) ||
			resolved.meta.mimeType === "application/x-ipynb+json";
		if (!isExamAnswerAttachmentMime(resolved.meta.mimeType, resolved.meta.filename)) {
			throw new ExamSimValidationError(
				"Unsupported replacement file format — please upload an image (PNG, JPG, WebP), PDF, or text/code file.",
			);
		}
		if (isImage) {
			const stat = fs.statSync(resolved.filePath);
			if (stat.size <= 0) {
				throw new ExamSimValidationError("Uploaded replacement image is empty — please upload a valid photo.");
			}
		} else if (isPdf) {
			let renderedCount = 0;
			try {
				const preview = await getHeadless().renderPdfPages(resolved.filePath, [1, 2, 3], {
					dpi: 150,
					fitLongSide: 1600,
				});
				renderedCount = preview.length;
			} catch {
				renderedCount = 0;
			}
			if (renderedCount === 0) {
				throw new ExamSimValidationError(
					"Could not read any pages from the uploaded replacement PDF — please export a valid PDF or upload a photo instead.",
				);
			}
		} else if (isTextOrNotebook) {
			const loaded = readAttachmentBytes(opts.attachmentId);
			if (!loaded || loaded.bytes.byteLength === 0) {
				throw new ExamSimValidationError("Uploaded replacement file is empty.");
			}
		}
	}

	// Build an in-memory candidate simulation with the validated replacement attachment or blank-page confirmation
	// (NEVER persist to disk until grading succeeds!)
	let candidateSim = sim;
	if (opts?.attachmentId) {
		const prevAns = sim.answers[taskId] ?? {
			taskId,
			text: "",
			attachmentIds: [],
			flagged: false,
			updatedAt: new Date().toISOString(),
		};
		if (!prevAns.attachmentIds.includes(opts.attachmentId)) {
			candidateSim = {
				...candidateSim,
				answers: {
					...candidateSim.answers,
					[taskId]: {
						...prevAns,
						attachmentIds: [...prevAns.attachmentIds, opts.attachmentId],
						updatedAt: new Date().toISOString(),
					},
				},
			};
		}
	}
	// Strict server validation for confirmBlankGoodNotesPage:
	// 1) GoodNotes upload and page MUST exist
	// 2) Page MUST be linked to this specific taskId
	// 3) Page MUST actually be an excluded blank/unreadable page (never allow clobbering a real handwritten page!)
	if (opts?.confirmBlankGoodNotesPage !== undefined) {
		const targetPage = candidateSim.goodNotesUpload?.pages.find((p) => p.page === opts.confirmBlankGoodNotesPage);
		if (!targetPage) {
			throw new ExamSimValidationError(
				`GoodNotes page ${opts.confirmBlankGoodNotesPage} does not exist on this exam.`,
			);
		}
		if (!targetPage.taskIds.includes(taskId)) {
			throw new ExamSimValidationError(
				`GoodNotes page ${opts.confirmBlankGoodNotesPage} is not linked to this task.`,
			);
		}
		const prevTaskState =
			sim.grading.gradedTaskPageStates?.[taskId]?.[targetPage.page] ??
			sim.grading.gradedPageStates?.[targetPage.page];
		const isBlankOrUnreadable =
			targetPage.classification === "empty" ||
			targetPage.classification === "unreadable" ||
			prevTaskState === "excluded_blank";
		if (!isBlankOrUnreadable || targetPage.userConfirmedContent === true) {
			throw new ExamSimValidationError(
				`GoodNotes page ${opts.confirmBlankGoodNotesPage} contains readable or confirmed work and cannot be confirmed blank.`,
			);
		}
		const applyPerTaskBlankConfirm = (p: GoodNotesPageMapping): GoodNotesPageMapping => {
			if (p.page !== opts.confirmBlankGoodNotesPage) return p;
			const nextTaskIds = [...new Set([...(p.userConfirmedBlankTaskIds ?? []), taskId])];
			const allLinkedConfirmed = p.taskIds.length > 0 && p.taskIds.every((tid) => nextTaskIds.includes(tid));
			return {
				...p,
				userConfirmedBlankTaskIds: nextTaskIds,
				...(allLinkedConfirmed ? { userConfirmedBlank: true, userConfirmedContent: false } : {}),
			};
		};
		candidateSim = {
			...candidateSim,
			goodNotesUpload: {
				...candidateSim.goodNotesUpload!,
				pages: candidateSim.goodNotesUpload!.pages.map(applyPerTaskBlankConfirm),
			},
		};
	}

	// Track explicit per-task/per-page GoodNotes replacements persistently so:
	// (a) replacing 1 of 2 missing/excluded pages leaves the 2nd page unresolved (keeping needsReview: true!), and
	// (b) a subsequent text-only clarification NEVER reverts an already-replaced page back to missing_file!
	const nextReplacedForTask: Record<number, string> = {
		...(sim.grading.replacedGoodNotesPages?.[taskId] ?? {}),
	};
	const skipGoodNotesPages = new Set<number>(
		Object.keys(nextReplacedForTask)
			.map((k) => Number(k))
			.filter((n) => Number.isFinite(n)),
	);
	// Backwards-compatible support for older records where a page was marked "replaced" before replacedGoodNotesPages existed
	if (candidateSim.goodNotesUpload && (candidateSim.answers[taskId]?.attachmentIds.length ?? 0) > 0) {
		const prevTaskStates = sim.grading.gradedTaskPageStates?.[taskId];
		for (const p of candidateSim.goodNotesUpload.pages) {
			if (p.taskIds.includes(taskId) && prevTaskStates?.[p.page] === "replaced") {
				skipGoodNotesPages.add(p.page);
			}
		}
	}
	if (opts?.attachmentId && candidateSim.goodNotesUpload) {
		if (opts.replaceGoodNotesPage !== undefined) {
			nextReplacedForTask[opts.replaceGoodNotesPage] = opts.attachmentId;
			skipGoodNotesPages.add(opts.replaceGoodNotesPage);
		} else {
			const prevTaskStates = sim.grading.gradedTaskPageStates?.[taskId];
			const prevGlobalStates = sim.grading.gradedPageStates;
			const unreplacedBroken = candidateSim.goodNotesUpload.pages
				.filter((p) => p.taskIds.includes(taskId) && !skipGoodNotesPages.has(p.page) && !isGoodNotesPageConfirmedBlankForTask(p, taskId))
				.filter((p) => {
					const st = prevTaskStates?.[p.page] ?? prevGlobalStates?.[p.page];
					return st === "missing_file" || st === "raster_failed" || st === "excluded_limit" || st === "excluded_blank";
				})
				.map((p) => p.page);
			// Assign ONE replacement upload to at most ONE unreplaced broken page so remaining missing/excluded pages stay unresolved!
			if (unreplacedBroken.length > 0) {
				nextReplacedForTask[unreplacedBroken[0]!] = opts.attachmentId;
				skipGoodNotesPages.add(unreplacedBroken[0]!);
			}
		}
	}

	const {
		pages,
		textSubmissions,
		hasImages,
		rasterFailedTaskIds,
		truncatedTextTaskIds,
		excludedBlankTaskIds,
		missingFileTaskIds,
		missingAttachmentTaskIds,
		renderedAttachmentIds,
		gradedTaskPageStates: clarifiedTaskPageStates,
	} = await collectGraderAttachments(candidateSim, {
		onlyTaskId: taskId,
		...(skipGoodNotesPages.size > 0 ? { skipGoodNotesPages } : {}),
	});
	if (opts?.attachmentId && !renderedAttachmentIds.has(opts.attachmentId)) {
		throw new ExamSimValidationError(
			"Uploaded replacement file could not be read for grading — please attach a clear photo, PDF, or text/code file.",
		);
	}

	const taskPages = pages.filter((p) => p.taskIds.includes(taskId));
	const taskTexts = textSubmissions.filter((t) => t.taskId === taskId);
	const engine =
		opts?.engine ??
		resolveConfiguredRoleEngine("examGrader", {
			requireVision: hasImages && taskPages.length > 0,
			background: false,
		});

	const rawRegraded = await clarifyAndRegradeExamTask({
		sim: candidateSim,
		task,
		previousResult: prev,
		learnerClarification: learnerNote,
		pages: taskPages,
		textSubmissions: taskTexts,
		engine,
		signal: opts?.signal,
	});

	// Strict page-completeness needsReview enforcement: replaced and explicitly confirmed-blank pages are resolved above,
	// so ANY remaining missing, failed, truncated, or unconfirmed blank/unreadable page MUST keep needsReview: true!
	const stillMissingVisuals =
		missingFileTaskIds.has(taskId) ||
		rasterFailedTaskIds.has(taskId) ||
		truncatedTextTaskIds.has(taskId) ||
		missingAttachmentTaskIds.has(taskId) ||
		excludedBlankTaskIds.has(taskId);
	const regraded = stillMissingVisuals
		? {
				...rawRegraded,
				needsReview: true,
				uncertaintyReason:
					rawRegraded.uncertaintyReason ??
					"One or more linked pages for this task are still missing, unreadable, or excluded — replace each remaining page or confirm it was intentionally left blank.",
			}
		: rawRegraded;

	const updated = await enqueueSqliteExamSimWork(() => {
		const fresh = stores.examSimStore.getSimulation(id);
		if (!fresh || !fresh.grading) return null;
		const freshPrev = fresh.grading.taskResults.find((r) => r.taskId === taskId) ?? prev;
		// Never overwrite a newer manual override or concurrent re-check that completed while the LLM ran.
		if (
			freshPrev.clarifications.length !== startedTaskRevision.clarificationsLen ||
			freshPrev.overridePoints !== startedTaskRevision.overridePoints ||
			freshPrev.awardedPoints !== startedTaskRevision.awardedPoints
		) {
			throw new ExamSimConflictError(
				"A newer score adjustment or re-check was saved for this task while re-checking. Please review the latest score first.",
			);
		}
		const prevPoints = effectiveTaskPoints(freshPrev);
		const withClarification = {
			...regraded,
			clarifications: [
				...freshPrev.clarifications,
				{
					id: randomUuid(),
					at: new Date().toISOString(),
					learnerNote: learnerNote.trim(),
					previousPoints: prevPoints,
					newPoints: regraded.awardedPoints,
					actor: "ai_reevaluator" as const,
				},
			],
		};

		// Atomically persist validated replacement attachment & blank-page confirmation ONLY now that grading succeeded!
		let nextAnswers = fresh.answers;
		if (opts?.attachmentId) {
			const freshAns = fresh.answers[taskId] ?? {
				taskId,
				text: "",
				attachmentIds: [],
				flagged: false,
				updatedAt: new Date().toISOString(),
			};
			if (!freshAns.attachmentIds.includes(opts.attachmentId)) {
				nextAnswers = {
					...fresh.answers,
					[taskId]: {
						...freshAns,
						attachmentIds: [...freshAns.attachmentIds, opts.attachmentId],
						updatedAt: new Date().toISOString(),
					},
				};
			}
		}
		let nextGoodNotesUpload = fresh.goodNotesUpload;
		if (opts?.confirmBlankGoodNotesPage !== undefined && nextGoodNotesUpload) {
			nextGoodNotesUpload = {
				...nextGoodNotesUpload,
				pages: nextGoodNotesUpload.pages.map((p) => {
					if (p.page !== opts.confirmBlankGoodNotesPage) return p;
					const nextTaskIds = [...new Set([...(p.userConfirmedBlankTaskIds ?? []), taskId])];
					const allLinkedConfirmed = p.taskIds.length > 0 && p.taskIds.every((tid) => nextTaskIds.includes(tid));
					return {
						...p,
						userConfirmedBlankTaskIds: nextTaskIds,
						...(allLinkedConfirmed ? { userConfirmedBlank: true, userConfirmedContent: false } : {}),
					};
				}),
			};
		}

		const nextResults = fresh.grading.taskResults.map((r) => (r.taskId === taskId ? withClarification : r));
		const nextSequence =
			Math.max(
				fresh.grading.syncSequence ?? 0,
				...Object.values(fresh.grading.lastSyncedSequenceByTask ?? {}),
				0,
			) + 1;
		const syncItem: PendingMemorySyncItem = {
			id: randomUuid(),
			sequence: nextSequence,
			taskId,
			actor: "ai_reevaluator",
			learnerNote: learnerNote.trim(),
			queuedAt: new Date().toISOString(),
			awardedPoints: effectiveTaskPoints(withClarification),
			maxPoints: withClarification.maxPoints,
			summaryFeedback: withClarification.summaryFeedback,
			missClass: withClarification.missClass,
			errorSplit: withClarification.errorSplit,
			needsReview: withClarification.needsReview,
			model: fresh.grading.model,
		};
		const existingTaskPageStates = fresh.grading.gradedTaskPageStates ?? {};
		const clarifiedStatesForTask = clarifiedTaskPageStates[taskId];
		const mergedTaskPageStates =
			Object.keys(existingTaskPageStates).length > 0 || clarifiedStatesForTask
				? {
						...existingTaskPageStates,
						...(clarifiedStatesForTask
							? {
									[taskId]: {
										...(existingTaskPageStates[taskId] ?? {}),
										...clarifiedStatesForTask,
									},
								}
							: {}),
					}
				: undefined;
		const existingReplaced = fresh.grading.replacedGoodNotesPages ?? {};
		const mergedReplacedForTask = {
			...(existingReplaced[taskId] ?? {}),
			...nextReplacedForTask,
		};
		const mergedReplacedGoodNotesPages =
			Object.keys(existingReplaced).length > 0 || Object.keys(mergedReplacedForTask).length > 0
				? {
						...existingReplaced,
						...(Object.keys(mergedReplacedForTask).length > 0 ? { [taskId]: mergedReplacedForTask } : {}),
					}
				: undefined;
		const previewCandidateForSync: MockExamSimulation = {
			...fresh,
			answers: nextAnswers,
			goodNotesUpload: nextGoodNotesUpload,
			grading: {
				...fresh.grading,
				gradedTaskPageStates: mergedTaskPageStates,
				replacedGoodNotesPages: mergedReplacedGoodNotesPages,
			},
		};
		// NEVER queue or sync a provisional needsReview re-grade OR a task with unresolved GoodNotes pages to Learning Profile!
		const shouldSyncToMemory = Boolean(
			fresh.grading.committedToMemoryAt &&
				!withClarification.needsReview &&
				!taskHasUnresolvedGoodNotesPages(previewCandidateForSync, taskId),
		);
		const nextPendingSyncs: PendingMemorySyncItem[] = shouldSyncToMemory
			? [...(fresh.grading.pendingMemorySyncs ?? []), syncItem]
			: (fresh.grading.pendingMemorySyncs ?? []);
		const remainingUnrecoverable = shouldSyncToMemory
			? (fresh.grading.unrecoverableMemorySyncErrors ?? []).filter((e) => e.taskId !== taskId)
			: (fresh.grading.unrecoverableMemorySyncErrors ?? []);
		const recalculated = recalculateExamGrading(fresh.tasks, nextResults, {
			gradedAt: new Date().toISOString(),
			model: fresh.grading.model,
			overallFeedback: buildUpdatedExamOverallFeedback(fresh.tasks, nextResults, [
				fresh.title,
				fresh.subject,
				fresh.instructions,
				fresh.grading.overallFeedback,
			]),
			committedToMemoryAt: fresh.grading.committedToMemoryAt,
			committedEvidenceIds: fresh.grading.committedEvidenceIds,
			memorySyncPending: nextPendingSyncs.length > 0 || remainingUnrecoverable.length > 0,
			pendingMemorySyncs: nextPendingSyncs,
			unrecoverableMemorySyncErrors: remainingUnrecoverable,
			syncSequence: nextSequence,
			lastSyncedSequenceByTask: fresh.grading.lastSyncedSequenceByTask,
			gradedPageStates: fresh.grading.gradedPageStates,
			gradedTaskPageStates: mergedTaskPageStates,
			replacedGoodNotesPages: mergedReplacedGoodNotesPages,
		});

		const next: MockExamSimulation = {
			...fresh,
			answers: nextAnswers,
			goodNotesUpload: nextGoodNotesUpload,
			grading: recalculated,
			updatedAt: new Date().toISOString(),
		};
		stores.examSimStore.saveSimulation(next);
		return { sim: next, syncItem, shouldSyncToMemory };
	});
	if (!updated) return null;

	// Keep already-committed Learning Profile evidence & watchpoints in sync ONLY when the task is confirmed (!needsReview).
	let finalSim = updated.sim;
	if (updated.shouldSyncToMemory) {
		try {
			const { outcome: syncOutcome, resolvedCompIdsByTask } = await syncCommittedExamTaskToMemory(id, updated.syncItem);
			if (syncOutcome === "applied" || syncOutcome === "superseded") {
				const cleared = await enqueueSqliteExamSimWork(() => {
					const cur = stores.examSimStore.getSimulation(id);
					if (!cur?.grading) return null;
					const { tasks: syncedTasks } = mergeResolvedTaskCompetencies(cur.tasks, resolvedCompIdsByTask);
					const nextLastSynced = {
						...(cur.grading.lastSyncedSequenceByTask ?? {}),
						[taskId]: Math.max(cur.grading.lastSyncedSequenceByTask?.[taskId] ?? 0, updated.syncItem.sequence),
					};
					const remaining = (cur.grading.pendingMemorySyncs ?? []).filter(
						(item) =>
							!(
								item.taskId === taskId &&
								(typeof item.sequence !== "number" || item.sequence <= updated.syncItem.sequence)
							),
					);
					const remainingUnrec = (cur.grading.unrecoverableMemorySyncErrors ?? []).filter(
						(e) => e.taskId !== taskId,
					);
					const stillPending = remaining.length > 0 || remainingUnrec.length > 0;
					const next: MockExamSimulation = {
						...cur,
						tasks: syncedTasks,
						grading: {
							...cur.grading,
							lastSyncedSequenceByTask: nextLastSynced,
							pendingMemorySyncs: remaining.length > 0 ? remaining : undefined,
							unrecoverableMemorySyncErrors: remainingUnrec.length > 0 ? remainingUnrec : undefined,
							memorySyncPending: stillPending ? true : undefined,
						},
						updatedAt: new Date().toISOString(),
					};
					stores.examSimStore.saveSimulation(next);
					return next;
				});
				if (cleared) finalSim = cleared;
			}
		} catch {
			// Leave this pendingMemorySyncs snapshot persisted on disk so the UI surfaces an explicit Sync retry affordance
		}
	}
	emit("exam-sim-changed", { simId: finalSim.id, ...(finalSim.goalId ? { goalId: finalSim.goalId } : {}) });
	return enrichClientSimulation(finalSim);
	} finally {
		clarifyInFlightKeys().delete(taskLockKey);
	}
	});
}

export async function overrideExamSimulationTaskScore(
	id: string,
	taskId: string,
	newPoints: number,
	learnerNote: string,
): Promise<MockExamSimulation | null> {
	if (gradingInFlightIds().has(id)) {
		throw new ExamSimConflictError("Grading is currently in progress for this practice exam.");
	}
	const updated = await enqueueSqliteExamSimWork(() => {
		const sim = stores.examSimStore.getSimulation(id);
		if (!sim || !sim.grading) return null;
		const prev = sim.grading.taskResults.find((r) => r.taskId === taskId);
		if (!prev) throw new Error("Task not found in this practice exam.");

		const prevPoints = effectiveTaskPoints(prev);
		if (
			typeof newPoints !== "number" ||
			!Number.isFinite(newPoints) ||
			newPoints < 0 ||
			newPoints > prev.maxPoints ||
			Math.abs(newPoints * 2 - Math.round(newPoints * 2)) > 1e-6
		) {
			throw new Error(`Points must be between 0 and ${prev.maxPoints} in 0.5-point increments.`);
		}
		const clamped = Math.round(newPoints * 2) / 2;
		const nextResults = sim.grading.taskResults.map((r) =>
			r.taskId === taskId
				? {
						...r,
						overridePoints: clamped,
						needsReview: false,
						clarifications: [
							...r.clarifications,
							{
								id: randomUuid(),
								at: new Date().toISOString(),
								learnerNote: learnerNote.trim() || "Learner adjusted score during review.",
								previousPoints: prevPoints,
								newPoints: clamped,
								actor: "learner_override" as const,
							},
						],
					}
				: r,
		);

		const updatedTaskResult = nextResults.find((r) => r.taskId === taskId)!;
		const nextSequence =
			Math.max(
				sim.grading.syncSequence ?? 0,
				...Object.values(sim.grading.lastSyncedSequenceByTask ?? {}),
				0,
			) + 1;
		const syncItem: PendingMemorySyncItem = {
			id: randomUuid(),
			sequence: nextSequence,
			taskId,
			actor: "learner_override",
			learnerNote: learnerNote.trim(),
			queuedAt: new Date().toISOString(),
			awardedPoints: clamped,
			maxPoints: updatedTaskResult.maxPoints,
			summaryFeedback: updatedTaskResult.summaryFeedback,
			missClass: updatedTaskResult.missClass,
			errorSplit: updatedTaskResult.errorSplit,
		};
		const nextPendingSyncs: PendingMemorySyncItem[] = sim.grading.committedToMemoryAt
			? [...(sim.grading.pendingMemorySyncs ?? []), syncItem]
			: (sim.grading.pendingMemorySyncs ?? []);
		const remainingUnrecoverable = (sim.grading.unrecoverableMemorySyncErrors ?? []).filter(
			(e) => e.taskId !== taskId,
		);
		const recalculated = recalculateExamGrading(sim.tasks, nextResults, {
			gradedAt: sim.grading.gradedAt,
			model: sim.grading.model,
			overallFeedback: buildUpdatedExamOverallFeedback(sim.tasks, nextResults, [
				sim.title,
				sim.subject,
				sim.instructions,
				sim.grading.overallFeedback,
			]),
			committedToMemoryAt: sim.grading.committedToMemoryAt,
			committedEvidenceIds: sim.grading.committedEvidenceIds,
			memorySyncPending: nextPendingSyncs.length > 0 || remainingUnrecoverable.length > 0,
			pendingMemorySyncs: nextPendingSyncs,
			unrecoverableMemorySyncErrors: remainingUnrecoverable,
			syncSequence: nextSequence,
			lastSyncedSequenceByTask: sim.grading.lastSyncedSequenceByTask,
			gradedPageStates: sim.grading.gradedPageStates,
			gradedTaskPageStates: sim.grading.gradedTaskPageStates,
			replacedGoodNotesPages: sim.grading.replacedGoodNotesPages,
		});

		const next: MockExamSimulation = { ...sim, grading: recalculated, updatedAt: new Date().toISOString() };
		stores.examSimStore.saveSimulation(next);
		return { sim: next, syncItem };
	});
	if (!updated) return null;

	// Await memory synchronization; remove ONLY this syncItem & superseded older items for the same task when applied/superseded (never when skipped!).
	let finalSim = updated.sim;
	if (updated.sim.grading?.committedToMemoryAt) {
		try {
			const { outcome: syncOutcome, resolvedCompIdsByTask } = await syncCommittedExamTaskToMemory(id, updated.syncItem);
			if (syncOutcome === "applied" || syncOutcome === "superseded") {
				const cleared = await enqueueSqliteExamSimWork(() => {
					const cur = stores.examSimStore.getSimulation(id);
					if (!cur?.grading) return null;
					const { tasks: syncedTasks } = mergeResolvedTaskCompetencies(cur.tasks, resolvedCompIdsByTask);
					const nextLastSynced = {
						...(cur.grading.lastSyncedSequenceByTask ?? {}),
						[taskId]: Math.max(cur.grading.lastSyncedSequenceByTask?.[taskId] ?? 0, updated.syncItem.sequence),
					};
					const remaining = (cur.grading.pendingMemorySyncs ?? []).filter(
						(item) =>
							!(
								item.taskId === taskId &&
								(typeof item.sequence !== "number" || item.sequence <= updated.syncItem.sequence)
							),
					);
					const remainingUnrec = (cur.grading.unrecoverableMemorySyncErrors ?? []).filter(
						(e) => e.taskId !== taskId,
					);
					const stillPending = remaining.length > 0 || remainingUnrec.length > 0;
					const next: MockExamSimulation = {
						...cur,
						tasks: syncedTasks,
						grading: {
							...cur.grading,
							lastSyncedSequenceByTask: nextLastSynced,
							pendingMemorySyncs: remaining.length > 0 ? remaining : undefined,
							unrecoverableMemorySyncErrors: remainingUnrec.length > 0 ? remainingUnrec : undefined,
							memorySyncPending: stillPending ? true : undefined,
						},
						updatedAt: new Date().toISOString(),
					};
					stores.examSimStore.saveSimulation(next);
					return next;
				});
				if (cleared) finalSim = cleared;
			}
		} catch {
			// Leave this pendingMemorySyncs snapshot persisted on disk so the UI surfaces a Sync retry affordance
		}
	}
	emit("exam-sim-changed", { simId: finalSim.id, ...(finalSim.goalId ? { goalId: finalSim.goalId } : {}) });
	return enrichClientSimulation(finalSim);
}

/**
 * Explicit learner-confirmed commit of graded Practice Exam results into M1 Learner Memory.
 * Idempotent via `dedupeKey: exam-sim:<simId>:<taskId>`.
 * Runs inside `enqueueLearnerWork`, skips archived/merged competencies, and reconciles watchpoints
 * (including auto-resolving open watchpoints proved by unassisted R0 exam tasks).
 */
export async function commitExamSimulationToMemory(id: string): Promise<{
	sim: MockExamSimulation;
	evidenceIds: string[];
	watchpointsCreated: number;
} | null> {
	return enqueueSqliteLearnerWork(async () => {
		const sim = stores.examSimStore.getSimulation(id);
		if (!sim || !sim.grading) return null;

		const nowIso = new Date().toISOString();
		const competencies = stores.learnerStore.listCompetencies();
		const canonicalMap = buildCanonicalCompetencyMap(competencies);
		const activeCompIds = new Set(competencies.filter((c) => !c.archived && !c.mergedIntoId).map((c) => c.id));
		const titleMap = new Map<string, string>(competencies.map((c) => [c.id, c.title]));
		const entries = buildEvidenceEntriesFromExamSim(sim, titleMap, nowIso);
		if (entries.length === 0 && !sim.grading.committedToMemoryAt) {
			throw new ExamSimValidationError(
				"No verified tasks are ready to save yet. Clarify or adjust at least one flagged task before saving to your Learning Profile.",
			);
		}

		const committedIds: string[] = [];
		const resolvedCompIdsByTask = new Map<string, string[]>();
		const newlyCreatedWatchpoints: Watchpoint[] = [];
		const existingWatchpoints = stores.learnerStore.listWatchpoints();

		const protect = cardSupport(canonicalMap);
		for (const entry of entries) {
			const { evidenceId, competencyIds, createdWatchpoint } = persistExamEvidenceAndWatchpointInLock(
				sim,
				entry,
				competencies,
				canonicalMap,
				activeCompIds,
				existingWatchpoints,
				nowIso,
				protect,
			);
			if (entry.examTaskId && competencyIds.length > 0) {
				resolvedCompIdsByTask.set(entry.examTaskId, competencyIds);
			}
			committedIds.push(evidenceId);
			if (createdWatchpoint) {
				newlyCreatedWatchpoints.push(createdWatchpoint);
			}
		}

		stores.learnerStore.saveCompetencies(competencies);
		if (newlyCreatedWatchpoints.length > 0) {
			stores.learnerStore.saveWatchpoints(existingWatchpoints);
		}

		// Replay any queued post-commit adjustments idempotently in ascending sequence order using normalized immutable snapshots
		const committedAt = sim.grading.committedToMemoryAt ?? nowIso;
		const simWithCommitStamp: MockExamSimulation = {
			...sim,
			grading: {
				...sim.grading,
				committedToMemoryAt: committedAt,
			},
		};
		const lastSyncedByTask: Record<string, number> = { ...(sim.grading.lastSyncedSequenceByTask ?? {}) };
		const rawPending = sim.grading.pendingMemorySyncs ?? [];
		const normalizedQueue: PendingMemorySyncItem[] = [];
		const unrecoverableErrors: UnrecoverableMemorySyncError[] = [
			...(sim.grading.unrecoverableMemorySyncErrors ?? []),
		];
		const handledRawCounts = new Map<string, number>();
		for (let idx = 0; idx < rawPending.length; idx++) {
			const rawItem = rawPending[idx]!;
			const rawKey = pendingSyncRawKey(rawItem);
			handledRawCounts.set(rawKey, (handledRawCounts.get(rawKey) ?? 0) + 1);
			const fallbackSeq = Math.min(0.9999, (idx + 1) / 10000);
			const normalized = normalizePendingMemorySyncItem(rawItem, simWithCommitStamp, fallbackSeq);
			if (normalized) {
				normalizedQueue.push(normalized);
			} else {
				// NEVER silently discard an unrecoverable legacy sync entry — keep it visible with error reason until the learner re-checks/re-saves!
				const errId = rawItem.id || `unrecoverable:${rawItem.taskId}:${idx}`;
				if (!unrecoverableErrors.some((e) => e.id === errId)) {
					unrecoverableErrors.push({
						id: errId,
						taskId: rawItem.taskId,
						reason: "An earlier score adjustment could not be verified automatically — please re-check or re-save this task's score.",
						detectedAt: nowIso,
					});
				}
			}
		}
		let maxSyncSeq = Math.max(
			sim.grading.syncSequence ?? 0,
			...Object.values(lastSyncedByTask),
			...normalizedQueue.map((i) => Math.floor(i.sequence)),
			0,
		);
		const pendingQueue = normalizedQueue.sort((a, b) => a.sequence - b.sequence);
		const remainingPending: PendingMemorySyncItem[] = [];
		for (const item of pendingQueue) {
			try {
				const outcome = applyCommittedExamTaskSyncInLock(simWithCommitStamp, item, lastSyncedByTask, resolvedCompIdsByTask);
				if (outcome === "applied" || outcome === "superseded") {
					lastSyncedByTask[item.taskId] = Math.max(lastSyncedByTask[item.taskId] ?? 0, item.sequence);
				} else {
					remainingPending.push(item);
				}
			} catch {
				remainingPending.push(item);
			}
		}

		// Legacy fallback: if an older record had memorySyncPending without a queue array, sync each task's latest clarification once.
		if (rawPending.length === 0 && sim.grading.memorySyncPending && unrecoverableErrors.length === 0) {
			for (const tr of sim.grading.taskResults) {
				const latestClar = tr.clarifications.at(-1);
				if (!latestClar) continue;
				maxSyncSeq += 1;
				const seq = maxSyncSeq;
				const legacyItem: PendingMemorySyncItem = {
					id: `legacy-sync:${latestClar.id}`,
					sequence: seq,
					taskId: tr.taskId,
					actor: latestClar.actor,
					learnerNote: latestClar.learnerNote,
					queuedAt: latestClar.at,
					awardedPoints: effectiveTaskPoints(tr),
					maxPoints: tr.maxPoints,
					summaryFeedback: tr.summaryFeedback,
					missClass: tr.missClass,
					errorSplit: tr.errorSplit,
					model: sim.grading.model,
				};
				try {
					const outcome = applyCommittedExamTaskSyncInLock(simWithCommitStamp, legacyItem, lastSyncedByTask);
					if (outcome === "applied" || outcome === "superseded") {
						lastSyncedByTask[tr.taskId] = Math.max(lastSyncedByTask[tr.taskId] ?? 0, seq);
					} else {
						remainingPending.push(legacyItem);
					}
				} catch {
					remainingPending.push(legacyItem);
				}
			}
		}

		// Atomic merge under examSim serialization queue: re-read freshest simulation from disk so a concurrent
		// clarify/override is NEVER overwritten with stale taskResults, and immediately mirror any concurrent
		// task updates into Learner Memory while holding `enqueueLearnerWork`!
		const savedSim = await enqueueSqliteExamSimWork(() => {
			const latestSim = stores.examSimStore.getSimulation(id);
			if (!latestSim || !latestSim.grading) return null;

			const latestWithCommit: MockExamSimulation = {
				...latestSim,
				grading: {
					...latestSim.grading,
					committedToMemoryAt: latestSim.grading.committedToMemoryAt ?? committedAt,
				},
			};

			// Merge lastSyncedSequenceByTask monotonically
			const mergedLastSynced: Record<string, number> = { ...(latestSim.grading.lastSyncedSequenceByTask ?? {}) };
			for (const [tid, seq] of Object.entries(lastSyncedByTask)) {
				mergedLastSynced[tid] = Math.max(mergedLastSynced[tid] ?? 0, seq);
			}
			maxSyncSeq = Math.max(
				maxSyncSeq,
				latestSim.grading.syncSequence ?? 0,
				...Object.values(mergedLastSynced),
			);

			// Replay any newly appended pendingMemorySyncs that arrived concurrently while we ran
			const finalRemaining: PendingMemorySyncItem[] = [...remainingPending];
			const seenFinalIds = new Set(finalRemaining.map((i) => i.id));
			const remainingHandledCounts = new Map(handledRawCounts);
			const concurrentRaw = (latestSim.grading.pendingMemorySyncs ?? []).filter((p) => {
				const rawKey = pendingSyncRawKey(p);
				const handledCount = remainingHandledCounts.get(rawKey) ?? 0;
				if (handledCount > 0) {
					remainingHandledCounts.set(rawKey, handledCount - 1);
					return false;
				}
				if (typeof p.id === "string" && p.id.length > 0 && seenFinalIds.has(p.id)) {
					return false;
				}
				return true;
			});
			const concurrentPending: PendingMemorySyncItem[] = [];
			for (let cIdx = 0; cIdx < concurrentRaw.length; cIdx++) {
				const rawItem = concurrentRaw[cIdx]!;
				const fallbackSeq = Math.min(0.9999, (rawPending.length + cIdx + 1) / 10000);
				const normalized = normalizePendingMemorySyncItem(rawItem, latestWithCommit, fallbackSeq);
				if (normalized) {
					concurrentPending.push(normalized);
				} else {
					const errId = rawItem.id || `unrecoverable:${rawItem.taskId}:concurrent:${cIdx}`;
					if (!unrecoverableErrors.some((e) => e.id === errId)) {
						unrecoverableErrors.push({
							id: errId,
							taskId: rawItem.taskId,
							reason: "An earlier score adjustment could not be verified automatically — please re-check or re-save this task's score.",
							detectedAt: nowIso,
						});
					}
				}
			}
			concurrentPending.sort((a, b) => a.sequence - b.sequence);
			for (const item of concurrentPending) {
				try {
					const outcome = applyCommittedExamTaskSyncInLock(latestWithCommit, item, mergedLastSynced, resolvedCompIdsByTask);
					if (outcome === "applied" || outcome === "superseded") {
						mergedLastSynced[item.taskId] = Math.max(mergedLastSynced[item.taskId] ?? 0, item.sequence);
						maxSyncSeq = Math.max(maxSyncSeq, Math.floor(item.sequence));
					} else {
						finalRemaining.push(item);
						seenFinalIds.add(item.id);
					}
				} catch {
					finalRemaining.push(item);
					seenFinalIds.add(item.id);
				}
			}

			// Reconcile any concurrent override/clarify that modified `latestSim.grading.taskResults` BEFORE
			// `committedToMemoryAt` was written (so it didn't enqueue a pendingMemorySync yet!)
			for (const latestTr of latestSim.grading.taskResults) {
				const initialTr = sim.grading!.taskResults.find((r) => r.taskId === latestTr.taskId);
				const changed =
					!initialTr ||
					effectiveTaskPoints(latestTr) !== effectiveTaskPoints(initialTr) ||
					latestTr.clarifications.length > initialTr.clarifications.length ||
					latestTr.needsReview !== initialTr.needsReview;
				if (!changed) continue;
				const latestClar = latestTr.clarifications.at(-1);
				if (!latestClar) continue;
				const alreadySyncedSeq = mergedLastSynced[latestTr.taskId] ?? 0;
				const latestExamSeq = latestSim.grading.syncSequence ?? 0;
				if (alreadySyncedSeq >= latestExamSeq && latestExamSeq > 0) continue;

				maxSyncSeq += 1;
				const concurrentItem: PendingMemorySyncItem = {
					id: `concurrent-sync:${latestClar.id}`,
					sequence: maxSyncSeq,
					taskId: latestTr.taskId,
					actor: latestClar.actor,
					learnerNote: latestClar.learnerNote,
					queuedAt: latestClar.at,
					awardedPoints: effectiveTaskPoints(latestTr),
					maxPoints: latestTr.maxPoints,
					summaryFeedback: latestTr.summaryFeedback,
					missClass: latestTr.missClass,
					errorSplit: latestTr.errorSplit,
					model: latestSim.grading.model,
				};
				try {
					const outcome = applyCommittedExamTaskSyncInLock(latestWithCommit, concurrentItem, mergedLastSynced, resolvedCompIdsByTask);
					if (outcome === "applied" || outcome === "superseded") {
						mergedLastSynced[latestTr.taskId] = Math.max(mergedLastSynced[latestTr.taskId] ?? 0, concurrentItem.sequence);
					} else {
						finalRemaining.push(concurrentItem);
					}
				} catch {
					finalRemaining.push(concurrentItem);
				}
			}

			// Auto-resolve open watchpoints proved by unassisted R0 exam tasks (>= 85%, non-manual-override)
			reconcileWatchpointsSync();

			const mergedEvidenceIds = Array.from(
				new Set([...(latestSim.grading.committedEvidenceIds ?? []), ...committedIds]),
			);
			const { tasks: syncedTasks } = mergeResolvedTaskCompetencies(latestSim.tasks, resolvedCompIdsByTask);
			const stillPending = finalRemaining.length > 0 || unrecoverableErrors.length > 0;
			const updatedSim: MockExamSimulation = {
				...latestSim,
				tasks: syncedTasks,
				grading: {
					...latestSim.grading,
					committedToMemoryAt: latestSim.grading.committedToMemoryAt ?? committedAt,
					committedEvidenceIds: mergedEvidenceIds,
					syncSequence: maxSyncSeq > 0 ? maxSyncSeq : latestSim.grading.syncSequence,
					lastSyncedSequenceByTask: Object.keys(mergedLastSynced).length > 0 ? mergedLastSynced : undefined,
					pendingMemorySyncs: finalRemaining.length > 0 ? finalRemaining : undefined,
					unrecoverableMemorySyncErrors: unrecoverableErrors.length > 0 ? unrecoverableErrors : undefined,
					memorySyncPending: stillPending ? true : undefined,
				},
				updatedAt: nowIso,
			};
			stores.examSimStore.saveSimulation(updatedSim);
			return updatedSim;
		});
		if (!savedSim) return null;

		emit("learner-memory-changed", {});
		emit("goals-changed", { ...(savedSim.goalId ? { goalId: savedSim.goalId } : {}) });
		emit("exam-sim-changed", { simId: savedSim.id, ...(savedSim.goalId ? { goalId: savedSim.goalId } : {}) });

		return {
			sim: enrichClientSimulation(savedSim),
			evidenceIds: committedIds,
			watchpointsCreated: newlyCreatedWatchpoints.length,
		};
	});
}

export async function renderGoodNotesPagePreview(
	simId: string,
	pageNo: number,
): Promise<{ ok: true; png: Buffer } | { ok: false; status: 404 | 503; error: string }> {
	const sim = stores.examSimStore.getSimulation(simId);
	const attachmentId = sim?.goodNotesUpload?.attachmentId;
	if (!sim || !attachmentId) {
		return { ok: false, status: 404, error: "GoodNotes upload not found" };
	}
	if (pageNo < 1 || pageNo > (sim.goodNotesUpload?.pageCount ?? 0)) {
		return { ok: false, status: 404, error: "Page out of range" };
	}
	const resolved = resolveAttachmentFile(attachmentId);
	if (!resolved || !fs.existsSync(resolved.filePath)) {
		return { ok: false, status: 404, error: "Uploaded PDF file not found" };
	}
	try {
		const rendered = await getHeadless().renderPdfPages(resolved.filePath, [pageNo], {
			dpi: 130,
			fitLongSide: 1200,
		});
		const png = rendered.find((r) => r.page === pageNo)?.png;
		if (!png) {
			return { ok: false, status: 503, error: "Could not render page preview" };
		}
		return { ok: true, png };
	} catch {
		return { ok: false, status: 503, error: "Page preview renderer unavailable" };
	}
}

/**
 * Single server-owned follow-up launcher for graded Practice Exams (A07, M4).
 *
 * Supports both goal-linked and spontaneous (ad-hoc) exams:
 * - Per-task `teach` ("Learn Topic") or `practice` ("Practice Similar") with the task's canonical competency & exam sources.
 * - Bulk `practice` ("Practice Missed Topics") resolving each missed task's own competency without minting a fake
 *   "N Missed Topics" competency or misattributing multiple tasks to a single roadmap node.
 */
export async function launchExamFollowUpSession(
	simId: string,
	options: {
		mode: "teach" | "practice";
		taskId?: string;
		fresh?: boolean;
	},
): Promise<{
	chatId: string;
	title: string;
	openingPrompt: string;
	competencyIds: string[];
	resumed?: true;
} | null> {
	const initialSim = stores.examSimStore.getSimulation(simId);
	if (!initialSim || !initialSim.grading) return null;
	if (gradingInFlightIds().has(simId)) {
		throw new ExamSimConflictError("Grading is currently in progress for this practice exam.");
	}

	const grading = initialSim.grading;
	const targetEntries: Array<{ task: ExamTask; result: NonNullable<typeof grading.taskResults[number]> }> = [];
	if (options.taskId) {
		const task = initialSim.tasks.find((t) => t.id === options.taskId);
		const result = grading.taskResults.find((r) => r.taskId === options.taskId);
		if (!task || !result) {
			throw new ExamSimValidationError("Task not found in this practice exam.");
		}
		targetEntries.push({ task, result });
	} else {
		if (options.mode === "teach") {
			throw new ExamSimValidationError("A specific taskId is required to start a topic lesson.");
		}
		for (const task of initialSim.tasks) {
			const result = grading.taskResults.find((r) => r.taskId === task.id);
			if (result && isExamTaskMissed(initialSim, task, result)) {
				targetEntries.push({ task, result });
			}
		}
		if (targetEntries.length === 0) {
			throw new ExamSimValidationError("No verified missed tasks are available for follow-up practice.");
		}
	}

	// Resolve/persist canonical per-task competencies using the EXACT same helper as commitExamSimulationToMemory.
	const { resolvedByTaskId, sim } = await enqueueSqliteLearnerWork(async () => {
		const latest = stores.examSimStore.getSimulation(simId) ?? initialSim;
		const nowIso = new Date().toISOString();
		const competencies = stores.learnerStore.listCompetencies();
		const canonicalMap = buildCanonicalCompetencyMap(competencies);
		const activeCompIds = new Set(competencies.filter((c) => !c.archived && !c.mergedIntoId).map((c) => c.id));
		const byTask = new Map<string, string[]>();
		let createdAny = false;

		for (const { task } of targetEntries) {
			const latestTask = latest.tasks.find((t) => t.id === task.id) ?? task;
			const { compIds, createdCompetency } = resolveOrCreateExamTaskCompetenciesInLock(
				latest,
				latestTask,
				latestTask.title,
				competencies,
				canonicalMap,
				activeCompIds,
				nowIso,
			);
			byTask.set(task.id, compIds);
			if (createdCompetency) createdAny = true;
		}
		if (createdAny) {
			stores.learnerStore.saveCompetencies(competencies);
			emit("learner-memory-changed", {});
		}

		const updatedSim = await enqueueSqliteExamSimWork(() => {
			const cur = stores.examSimStore.getSimulation(simId);
			if (!cur) return latest;
			const { tasks: syncedTasks, changed } = mergeResolvedTaskCompetencies(cur.tasks, byTask);
			if (!changed) return cur;
			const next: MockExamSimulation = {
				...cur,
				tasks: syncedTasks,
				updatedAt: nowIso,
			};
			stores.examSimStore.saveSimulation(next);
			return next;
		});
		if (updatedSim !== latest) {
			emit("exam-sim-changed", { simId: updatedSim.id, ...(updatedSim.goalId ? { goalId: updatedSim.goalId } : {}) });
		}
		return { resolvedByTaskId: byTask, sim: updatedSim };
	});

	const resolvedCompIds = [...new Set([...resolvedByTaskId.values()].flat())];
	const singleEntry = targetEntries.length === 1 ? targetEntries[0]! : null;
	const distinctNodeIds = [
		...new Set(targetEntries.map((e) => e.task.roadmapNodeId).filter((nid): nid is string => Boolean(nid))),
	];
	const sharedNodeId = distinctNodeIds.length === 1 ? distinctNodeIds[0] : undefined;

	const openingPrompt = buildExamFollowUpOpeningPrompt({
		mode: options.mode,
		examTitle: sim.title,
		subject: sim.subject,
		tasks: targetEntries.map(({ task, result }) => ({
			title: task.title,
			awardedPoints: effectiveTaskPoints(result),
			maxPoints: task.maxPoints,
			summaryFeedback: result.summaryFeedback,
		})),
		languageContext: [sim.instructions, sim.grading?.overallFeedback],
	});

	const hiddenWatchpointIds =
		options.mode === "practice" && resolvedCompIds.length > 0
			? stores.learnerStore
					.listWatchpoints()
					.filter((w) => w.status === "active" && w.competencyIds.some((cid) => resolvedCompIds.includes(cid)))
					.map((w) => w.id)
			: [];

	const sourceLibraryIds = [...new Set((sim.sourceLibraryRefs ?? []).map((r) => r.id).filter(Boolean))];
	const goal = sim.goalId ? stores.goalsStore.getGoal(sim.goalId) : null;

	const title = singleEntry
		? `${options.mode === "teach" ? sim.subject : "Practice"}: ${singleEntry.task.title}`
		: `Practice: ${sim.title} (${targetEntries.length})`;

	if (goal) {
		const launched = launchGoalSession(goal.id, {
			...(sharedNodeId ? { nodeId: sharedNodeId } : {}),
			mode: options.mode,
			...(options.fresh ? { fresh: true } : {}),
			...(sharedNodeId && options.mode === "teach" ? {} : { title }),
			openingPrompt,
			competencyIds: resolvedCompIds,
			...(hiddenWatchpointIds.length > 0 ? { hiddenWatchpointIds } : {}),
		});
		// Preserve any exam-specific Study Library refs alongside the goal's refs without widening user restrictions.
		if (sourceLibraryIds.length > 0) {
			const chat = stores.chatStore.getChat(launched.chatId);
			const access = chat?.settings?.libraryAccess;
			if (
				chat &&
				access?.mode === "selected" &&
				!chat.settings?.goalLibrarySync?.userRestricted
			) {
				const mergedAllowed = [...new Set([...access.allowedIds, ...sourceLibraryIds])];
				if (mergedAllowed.length !== access.allowedIds.length) {
					stores.chatStore.saveSettings(chat.id, {
						...chat.settings,
						libraryAccess: { mode: "selected", allowedIds: mergedAllowed },
					});
				}
			}
		}
		return {
			...launched,
			competencyIds: resolvedCompIds,
		};
	}

	// Spontaneous (ad-hoc) exam without a Study Plan: keep exact per-task competencies and study sources
	// (never exam submissions or hidden solutions) and never mint a synthetic "N Missed Topics" competency.
	const learningContext: SessionLearningContext = {
		subject: sim.subject,
		...(singleEntry ? { topic: singleEntry.task.title } : {}),
		competencyIds: resolvedCompIds,
		sessionIntent: options.mode,
		...(hiddenWatchpointIds.length > 0 ? { hiddenWatchpointIds } : {}),
	};
	const chat = stores.chatStore.createChat(
		title,
		options.mode === "teach" ? undefined : "practice",
		learningContext,
		true,
	);
	const strong = stores.settingsStore.readSettings()?.models?.strong;
	stores.chatStore.saveSettings(chat.id, {
		...(strong?.model ? { model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel } : {}),
		...(sourceLibraryIds.length > 0 ? { libraryAccess: { mode: "selected", allowedIds: sourceLibraryIds } } : {}),
	});

	return {
		chatId: chat.id,
		title: chat.title,
		openingPrompt,
		competencyIds: resolvedCompIds,
	};
}

export function deleteExamSimulation(id: string, context?: string | { goalId?: string }): boolean {
	const contextGoalId = typeof context === "string" ? context : context?.goalId;
	const existing = stores.examSimStore.getSimulation(id);
	if (!existing) return false;
	// A secondary goal link must never delete an exercise whose primary goal is elsewhere.
	if (contextGoalId && existing.goalId !== contextGoalId) return false;
	const deleted = stores.examSimStore.deleteSimulation(id);
	if (deleted) {
		removeExamSimFromActivityIndexNow(id);
		// D01: one exercise can be linked into several goals; deleting the original
		// prunes every stale reference, not only the primary goal's link.
		const nowIso = new Date().toISOString();
		let goalsDirty = false;
		for (const goal of stores.goalsStore.listGoals()) {
			if (!(goal.linkedExamSimIds ?? []).includes(id)) continue;
			stores.goalsStore.saveGoal({
				...goal,
				linkedExamSimIds: goal.linkedExamSimIds.filter((sid) => sid !== id),
				updatedAt: nowIso,
			});
			goalsDirty = true;
		}
		if (existing?.goalId) {
			const primary = stores.goalsStore.getGoal(existing.goalId);
			if (primary && primary.updatedAt !== nowIso) {
				stores.goalsStore.saveGoal({ ...primary, updatedAt: nowIso });
			}
			goalsDirty = true;
		}
		if (goalsDirty) emit("goals-changed", existing?.goalId ? { goalId: existing.goalId } : {});
		emit("exam-sim-changed", { simId: id, ...(existing?.goalId ? { goalId: existing.goalId } : {}) });
	}
	return deleted;
}
