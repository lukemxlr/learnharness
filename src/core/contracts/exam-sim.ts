/**
 * M5 Exam Mode, Mock Exam Simulation & GoodNotes PDF Workflow Contracts (Zone-3 pure, browser-safe).
 */

import type { MaterialCoverageEntry, PdfPageClassification } from "./goals.ts";
import type { MissClass } from "./learner.ts";
import type { LibraryRef } from "./library.ts";

export type ExamSimStatus = "draft" | "in_progress" | "submitted" | "graded";
export type ExamSimSourceMode = "goal_scope" | "uploaded_docs" | "prompt";
export type ExamPaperGridStyle = "squared" | "lined" | "blank";

export interface ExamRubricCriterion {
	id: string;
	description: string;
	maxPoints: number;
	requiredConcept?: string;
	alternativeValidApproaches?: string[];
}

export interface ExamTask {
	id: string;
	number: number;
	title: string;
	prompt: string;
	maxPoints: number;
	estimatedMinutes: number;
	operators: string[];
	competencyIds: string[];
	roadmapNodeId?: string;
	allowDrawing?: boolean;
	/** Server-only until submission/grading — ALWAYS stripped by sanitizeExamSimulationForClient before submission. */
	hiddenRubric?: ExamRubricCriterion[];
	/** Server-only until submission/grading — ALWAYS stripped by sanitizeExamSimulationForClient before submission. */
	modelSolution?: string;
}

export interface ExamTaskDraftAnswer {
	taskId: string;
	text: string;
	attachmentIds: string[];
	flagged: boolean;
	updatedAt: string;
}

export interface GoodNotesPageMapping {
	page: number;
	taskIds: string[];
	classification: PdfPageClassification;
	/** How the current page-to-task link was determined (backwards-compatible optional field). */
	matchSource?: "text_match" | "auto_order" | "manual";
	/** Student explicitly verified after preview that a blank/low-contrast flagged page contains work to grade. */
	userConfirmedContent?: boolean;
	/** Student explicitly confirmed that the entire blank/excluded page contains no work for any linked task. */
	userConfirmedBlank?: boolean;
	/** Per-task explicit blank confirmations when a page is shared across multiple tasks. */
	userConfirmedBlankTaskIds?: string[];
}

/** Maximum number of GoodNotes PDF pages rendered visually for AI exam grading. */
export const MAX_GOODNOTES_GRADING_PAGES = 24;

/** True when a blank/unreadable page has been explicitly confirmed blank for a specific task (or page-wide). */
export function isGoodNotesPageConfirmedBlankForTask(page: GoodNotesPageMapping, taskId: string): boolean {
	return page.userConfirmedBlank === true || (page.userConfirmedBlankTaskIds?.includes(taskId) ?? false);
}

/** True when every task linked to this page has been explicitly confirmed blank (or the whole page was marked blank). */
export function isGoodNotesPageConfirmedBlankAll(page: GoodNotesPageMapping): boolean {
	if (page.userConfirmedBlank === true) return true;
	if (page.taskIds.length === 0) return false;
	const confirmed = page.userConfirmedBlankTaskIds;
	if (!confirmed || confirmed.length === 0) return false;
	return page.taskIds.every((tid) => confirmed.includes(tid));
}

/**
 * Single canonical eligibility rule shared by GoodNotes coverage UI, the 24-page render cap,
 * and server-side grading attachment selection.
 */
export function isGoodNotesPageIncludedForGrading(page: GoodNotesPageMapping, taskId?: string): boolean {
	if (page.taskIds.length === 0) return false;
	if (taskId && !page.taskIds.includes(taskId)) return false;
	const hasReadableOrConfirmedWork =
		(page.classification !== "empty" && page.classification !== "unreadable") || page.userConfirmedContent === true;
	if (!hasReadableOrConfirmedWork) return false;
	return taskId ? !isGoodNotesPageConfirmedBlankForTask(page, taskId) : !isGoodNotesPageConfirmedBlankAll(page);
}

/** True when a task-linked blank/unreadable page has NOT been confirmed as containing work OR confirmed intentionally blank. */
export function isGoodNotesPageUnresolvedExclusion(page: GoodNotesPageMapping, taskId?: string): boolean {
	if (page.taskIds.length === 0) return false;
	if (taskId && !page.taskIds.includes(taskId)) return false;
	if (page.classification !== "empty" && page.classification !== "unreadable") return false;
	if (page.userConfirmedContent === true) return false;
	return taskId ? !isGoodNotesPageConfirmedBlankForTask(page, taskId) : !isGoodNotesPageConfirmedBlankAll(page);
}

/**
 * Single canonical selection function enforcing BOTH page eligibility AND the 24-page grading cap.
 * Shared 1:1 by GoodNotesPanel, ExamRunner task status pills, ExamResultsView, and server grading.
 */
export function selectGoodNotesPagesForGrading(
	pages: readonly GoodNotesPageMapping[],
	maxPages = MAX_GOODNOTES_GRADING_PAGES,
): {
	eligiblePages: GoodNotesPageMapping[];
	includedPages: GoodNotesPageMapping[];
	includedPageNumbers: Set<number>;
	excludedByLimitPages: GoodNotesPageMapping[];
} {
	const eligiblePages = pages.filter((p) => isGoodNotesPageIncludedForGrading(p));
	const includedPages = eligiblePages.slice(0, maxPages);
	const excludedByLimitPages = eligiblePages.slice(maxPages);
	const includedPageNumbers = new Set(includedPages.map((p) => p.page));
	return {
		eligiblePages,
		includedPages,
		includedPageNumbers,
		excludedByLimitPages,
	};
}

export interface GoodNotesUploadRecord {
	attachmentId: string;
	filename: string;
	uploadedAt: string;
	pageCount: number;
	pages: GoodNotesPageMapping[];
	warnings: string[];
}

export interface CriterionGradeResult {
	criterionId: string;
	description: string;
	maxPoints: number;
	awardedPoints: number;
	status: "full" | "partial" | "missing" | "alternative_accepted";
	feedback: string;
}

export interface ExamTaskClarification {
	id: string;
	at: string;
	learnerNote: string;
	previousPoints: number;
	newPoints: number;
	actor: "ai_reevaluator" | "learner_override";
}

export interface ExamTaskGradeResult {
	taskId: string;
	maxPoints: number;
	awardedPoints: number;
	errorSplit: {
		conceptual: number;
		execution: number;
		careless: number;
		omitted: number;
	};
	/** Transcribed excerpt of handwritten/GoodNotes work shown beside the rubric. */
	recognizedWork?: string;
	needsReview: boolean;
	uncertaintyReason?: string;
	criteria: CriterionGradeResult[];
	summaryFeedback: string;
	missClass?: MissClass | null;
	clarifications: ExamTaskClarification[];
	overridePoints?: number;
}

export type GradedGoodNotesPageStatus =
	| "included"
	| "replaced"
	| "confirmed_blank"
	| "raster_failed"
	| "excluded_limit"
	| "excluded_blank"
	| "missing_file";

export interface UnrecoverableMemorySyncError {
	id: string;
	taskId: string;
	reason: string;
	detectedAt: string;
}

export interface PendingMemorySyncItem {
	id: string;
	/** Monotonic per-exam correction sequence so older failed syncs can never overwrite newer confirmed syncs. */
	sequence: number;
	taskId: string;
	actor: "ai_reevaluator" | "learner_override";
	learnerNote: string;
	queuedAt: string;
	/** Immutable snapshot of the exact score/assessment produced by this correction. */
	awardedPoints: number;
	maxPoints: number;
	summaryFeedback: string;
	missClass?: MissClass | null;
	errorSplit: ExamTaskGradeResult["errorSplit"];
	/** True when this snapshot is still provisional / flagged for review — MUST NOT overwrite Learning Profile mastery. */
	needsReview?: boolean;
	model?: string;
}

export interface ExamGradingResult {
	gradedAt: string;
	model: string;
	totalMaxPoints: number;
	totalAwardedPoints: number;
	provisionalRatio: number;
	needsReviewCount: number;
	taskResults: ExamTaskGradeResult[];
	overallFeedback: string;
	committedToMemoryAt?: string;
	committedEvidenceIds?: string[];
	/** Set true if a post-commit correction was saved on the exam but syncing to Learning Profile failed and needs retry. */
	memorySyncPending?: boolean;
	/** Per-correction pending Learning Profile sync queue so retries apply exact adjustments idempotently in order. */
	pendingMemorySyncs?: PendingMemorySyncItem[];
	/** Unrecoverable legacy sync entries kept visible with error reason until the learner re-checks/re-saves the task. */
	unrecoverableMemorySyncErrors?: UnrecoverableMemorySyncError[];
	/** Monotonic sequence counter for post-commit corrections on this exam. */
	syncSequence?: number;
	/** Highest confirmed synced sequence per taskId so superseded retries never overwrite newer assessments. */
	lastSyncedSequenceByTask?: Record<string, number>;
	/** Per-page truth recorded during grading so Results only marks pages actually rendered for the grader as included. */
	gradedPageStates?: Record<number, GradedGoodNotesPageStatus>;
	/** Per-task-and-page grading truth so single-task re-grading updates ONLY that task's page status. */
	gradedTaskPageStates?: Record<string, Record<number, GradedGoodNotesPageStatus>>;
	/** Per-task map of GoodNotes page numbers explicitly replaced by a verified clearer attachmentId. */
	replacedGoodNotesPages?: Record<string, Record<number, string>>;
}

export interface MockExamSimulation {
	id: string;
	title: string;
	subject: string;
	goalId?: string;
	sourceMode: ExamSimSourceMode;
	sourcePrompt?: string;
	sourceAttachmentIds?: string[];
	/** Stable Study Library file/folder references used to generate this exam. */
	sourceLibraryRefs?: LibraryRef[];
	/** Transparent per-source coverage recorded during exam generation. */
	sourceCoverage?: MaterialCoverageEntry[];
	status: ExamSimStatus;
	/** Optional exam timer in minutes; null means untimed practice simulation. */
	durationMinutes: number | null;
	permittedAids: string[];
	instructions: string;
	tasks: ExamTask[];
	answers: Record<string, ExamTaskDraftAnswer>;
	/** Server-populated display metadata (filename, mimeType) for per-task digital attachments. */
	attachmentMeta?: Record<string, { filename: string; mimeType: string }>;
	goodNotesUpload?: GoodNotesUploadRecord;
	startedAt?: string;
	submittedAt?: string;
	elapsedSeconds: number;
	grading?: ExamGradingResult;
	createdAt: string;
	updatedAt: string;
}

export interface MockExamSimulationSummary {
	id: string;
	title: string;
	subject: string;
	goalId?: string;
	status: ExamSimStatus;
	taskCount: number;
	totalPoints: number;
	durationMinutes: number | null;
	scoreRatio: number | null;
	needsReviewCount: number;
	committedToMemory: boolean;
	createdAt: string;
	updatedAt: string;
	submittedAt?: string;
}

/**
 * Strict server-side spoiler/leak guard: strips hiddenRubric, modelSolution,
 * and grading from all tasks until the exam is fully graded.
 */
export function sanitizeExamSimulationForClient(sim: MockExamSimulation): MockExamSimulation {
	if (sim.status === "graded") {
		return sim;
	}
	return {
		...sim,
		grading: undefined,
		tasks: sim.tasks.map(({ hiddenRubric: _rubric, modelSolution: _solution, ...publicTask }) => publicTask),
	};
}
