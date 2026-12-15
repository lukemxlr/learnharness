/**
 * M1 Learner Memory Contracts (Zone-3 pure, browser-safe).
 *
 * Three strict separation layers:
 * 1. Evidence Ledger (`evidence.jsonl`): immutable objective events with append-only `adjustments[]`.
 * 2. Diagnostic Watchpoints (`watchpoints.json`): falsifiable error patterns / blind spots.
 * 3. Qualitative Observations (`observations.json`): anti-psychologizing, narrow kinds with mandatory falsificationCondition.
 *
 * Mastery status (`masteryStatus`) and scheduling urgency (`dueState`) are strictly orthogonal.
 */

export type MasteryStatus =
	| "untested"
	| "watchpoint"
	| "with_hints"
	| "provisional_independent"
	| "consolidated";

export type DueState = "none" | "blind_retest_due" | "refresh_due";

export type EvidenceSourceKind = "practice" | "quiz" | "explain" | "exam_sim" | "manual";

export type EvidenceOutcome =
	| "solved"
	| "solved_with_hints"
	| "partial"
	| "incorrect"
	| "surrendered"
	| "moved_on"
	| "dismissed"
	| "ungraded";

export type PracticeRung = "R0" | "R1" | "R2" | "R3" | "R4" | "R5";

export type MissClass = "cue" | "discrimination" | "execution" | "careless" | "structural";

/** Friendly UI labels: Auto Checked / AI Assessment / Exam Rubric / Learner Note */
export type EvidenceGradingMethod = "deterministic" | "ai_assessment" | "exam_rubric" | "manual";

export type AdjustmentAction = "exclude" | "override" | "re_evaluate" | "restore";

export type AdjustmentReasonCategory =
	| "typo"
	| "ui_issue"
	| "misinterpreted"
	| "off_topic"
	| "unfair_grading"
	| "other";

export type EvidenceQuestionMode =
	| "recall"
	| "discrimination"
	| "composition"
	| "multiple_choice"
	| "free_recall"
	| "exam_task";

export interface EvidenceAssessment {
	outcome: EvidenceOutcome;
	rung: PracticeRung | null;
	missClass: MissClass | null;
	/** Optional normalized score in [0, 1] (used for partial-credit exam tasks). */
	score?: number;
	verdict: string;
	gradingMethod: EvidenceGradingMethod;
}

export interface EvidenceAdjustment {
	id: string;
	at: string;
	action: AdjustmentAction;
	reasonCategory: AdjustmentReasonCategory;
	note?: string;
	actor: "learner" | "ai_reevaluator";
	/** Manual learner overrides NEVER count as independent spaced R0 proofs. */
	isManualOverride: boolean;
	newAssessment?: EvidenceAssessment;
	model?: string;
}

export interface EvidenceEntry {
	/** Observed attempt conditions survive corrections and replay. */
	independence?: "uncertain" | "assisted" | "automated" | "stuck";
	/** Only present when card help applies to a subset of a multi-target answer. */
	cardAssistedCompetencyIds?: string[];
	id: string;
	/** Idempotency key preventing duplicate ledger writes on retry/replay. */
	dedupeKey: string;
	at: string;
	sourceKind: EvidenceSourceKind;
	chatId?: string;
	toolCallId?: string;
	examSimId?: string;
	examTaskId?: string;
	goalId?: string;
	roadmapNodeId?: string;
	subject: string;
	topic: string;
	competencyIds: string[];
	questionMode?: EvidenceQuestionMode;
	isBlindRetest?: boolean;
	isContrastDrill?: boolean;
	/** Diagnostic warm-up / untaught prediction checks (probe/predict) never cause setbacks or watchpoints. */
	isDiagnostic?: boolean;
	confidence?: number;
	/** Explicit slider interaction flag so untouched default 50 is never treated as deliberate uncertainty. */
	confidenceTouched?: boolean;
	promptSummary: string;
	learnerAnswerSummary?: string;
	/** Immutable first capture — NEVER overwritten. */
	original: EvidenceAssessment;
	/** Append-only audit trail of exclusions, overrides, and AI re-evaluations. */
	adjustments: EvidenceAdjustment[];
}

export interface CompetencyRecord {
	id: string;
	subject: string;
	topic: string;
	title: string;
	description?: string;
	aliases: string[];
	goalIds: string[];
	roadmapNodeIds: string[];
	createdAt: string;
	updatedAt: string;
	archived?: boolean;
	mergedIntoId?: string;
}

export interface CompetencyDerivedState {
	competencyId: string;
	masteryStatus: MasteryStatus;
	/** Orthogonal to masteryStatus: a consolidated competency can still be refresh_due. */
	dueState: DueState;
	dueReason?: string;
	nextDueAt?: string;
	/** Count of valid, spaced, unassisted R0 proofs (excluding MC-only and manual overrides). */
	independentProofCount: number;
	totalEvidenceCount: number;
	excludedEvidenceCount: number;
	activeWatchpointCount: number;
	lastEvidenceAt?: string;
	lastIndependentProofAt?: string;
	explanation: string;
}

export type WatchpointStatus = "active" | "resolved" | "dismissed";

export interface Watchpoint {
	id: string;
	subject: string;
	topic: string;
	competencyIds: string[];
	title: string;
	pattern: string;
	missClass: MissClass;
	status: WatchpointStatus;
	evidenceIds: string[];
	resolvedByEvidenceId?: string;
	resolvedAt?: string;
	createdAt: string;
	updatedAt: string;
	source: "deterministic" | "curator" | "exam_sim" | "manual";
}

/** Strict anti-psychologizing policy: personality traits & learning styles are forbidden. */
export type ObservationKind = "observed_pattern" | "effective_scaffold" | "open_check";

export type ObservationStatus = "unconfirmed" | "confirmed" | "archived";

export interface LearnerObservation {
	id: string;
	kind: ObservationKind;
	scope: "general" | "subject" | "topic";
	subject?: string;
	topic?: string;
	competencyIds: string[];
	statement: string;
	/** Mandatory concrete evidence condition that would disprove this observation. */
	falsificationCondition: string;
	evidenceIds: string[];
	status: ObservationStatus;
	userConfirmed?: boolean;
	createdAt: string;
	updatedAt: string;
	/** 21-day TTL for unconfirmed observations. */
	expiresAt?: string;
	archivedReason?: string;
}

export interface CuratorRunState {
	lastRunAt?: string;
	lastContentFingerprint?: string;
	lastStatus?: "ok" | "skipped" | "error";
	lastError?: string;
	lastSummary?: string;
	/** ISO timestamp when conservative v0.8.0 legacy evidence repair completed. */
	legacyRepairV080At?: string;
}

/** Learner correction telemetry — explicitly named User Adjustment Rate (never Grading Accuracy). */
export interface UserAdjustmentStats {
	totalActiveEvidence: number;
	totalAdjustedEvidence: number;
	excludedCount: number;
	overriddenCount: number;
	reevaluatedCount: number;
	userAdjustmentRate: number;
	byReason: Record<AdjustmentReasonCategory, number>;
	bySourceKind: Record<EvidenceSourceKind, { total: number; adjusted: number }>;
}

export type DefaultPaperStyle = "squared" | "lined" | "blank";
export type DefaultExamTimerVisibility = "visible" | "hidden" | "untimed";

export interface LearnerMemorySettings {
	curatorEnabled?: boolean;
	curatorCooldownMinutes?: number;
	/** Minimum hours between independent R0 proofs to reach Consolidated (default 24h). */
	consolidationMinGapHours?: number;
	/** Days before a provisional_independent competency becomes refresh_due (default 4). */
	provisionalRefreshDays?: number;
	/** Days before a consolidated competency becomes refresh_due (default 12). */
	consolidatedRefreshDays?: number;
	/** Days before an exam date when sprint refresh tightening activates (default 3). */
	examSprintDays?: number;
	/** Tightened refresh interval during exam sprint window (default 2). */
	examSprintRefreshDays?: number;
	/** Preferred A4 paper grid style for GoodNotes practice exam exports (default "squared"). */
	defaultPaperStyle?: DefaultPaperStyle;
	/** Preferred practice exam timer display on launch (default "visible"). */
	defaultExamTimerVisibility?: DefaultExamTimerVisibility;
}

export type SessionIntent =
	| "teach"
	| "practice"
	| "blind_retest"
	| "contrast_drill"
	| "refresh_check"
	| "exam_review";

/** Optional learning metadata carried on a ChatRecord when launched from Exams, Memory, or Dashboard. */
export interface SessionLearningContext {
	goalId?: string;
	roadmapNodeId?: string;
	subject?: string;
	topic?: string;
	topicSource?: "manual" | "inferred";
	competencyIds?: string[];
	sessionIntent?: SessionIntent;
	/** Choose past papers first for a planned practice session. Never adds grants. */
	preferExam?: boolean;
	/** Diagnostic watchpoint IDs targeted by a blind retest or contrast drill. MUST NOT be shown to the student while a problem is active. */
	hiddenWatchpointIds?: string[];
	/** "Test Fresh" toggle: suppresses learner memory brief injection for this session. */
	memoryDisabled?: boolean;
	/** The session spec chosen in the study calendar before launch. Its sources never add grants. */
	plannedSession?: PlannedSession;
}

/** How a planned source is used during the session. */
export type PlannedSourceRole = "read" | "exercise";

/** One file the learner planned to use, validated against the goal's material and the session's grants. */
export interface PlannedSessionSource {
	sourceId: string;
	/** Server-side display path of the file (never the client's copy). */
	path: string;
	role: PlannedSourceRole;
	/** 1-indexed pages to read first. */
	pages?: number[];
	/** Exercise labels as printed in the file, e.g. "Ejercicio 3". */
	exercises?: string[];
}

export type PlannedSourceDropReason = "not_in_goal_material" | "not_permitted";

/** A planned source left out at launch. It was never granted. */
export interface PlannedSourceDrop {
	sourceId: string;
	reason: PlannedSourceDropReason;
}

export type PlannedSourceReadState = "pending" | "read" | "partial" | "unavailable";

/** Whether the tutor read a planned source in this session. */
export interface PlannedSourceReadStatus {
	sourceId: string;
	state: PlannedSourceReadState;
	pagesRead?: number[];
	/** Planned pages without extractable text that could not be inspected visually. */
	unreadablePages?: number[];
	/** Plain-English reason when the source is unavailable or only partly read. */
	reason?: string;
	updatedAt: string;
}

/** A prior-review item about another roadmap topic (a prerequisite): evidence from its review probes belongs to that topic. */
export interface PriorReviewTarget {
	/** The priorReview item text this target belongs to. */
	item: string;
	nodeId: string;
	competencyIds: string[];
}

export interface PlannedSession {
	/** Changes on every launch so late read reports from an older plan are ignored. */
	id: string;
	objective: string;
	passCriterion: string;
	priorReview: string[];
	/** The priorReview items about another topic, with that topic's node and competencies. */
	priorReviewTargets?: PriorReviewTarget[];
	sources: PlannedSessionSource[];
	dropped?: PlannedSourceDrop[];
	readStatus?: PlannedSourceReadStatus[];
	/** The study calendar task this session was launched for. Its evidence completes that task. */
	calendarTaskId?: string;
}

export interface CompetencyGoalLink {
	goalId: string;
	goalTitle: string;
	nodeId: string;
	nodeTitle: string;
	canResume?: boolean;
}

export interface LearnerMemorySnapshot {
	competencies: Array<CompetencyRecord & { state: CompetencyDerivedState }>;
	/** Optional transitive mapping of merged source competency IDs to their canonical active target ID. */
	canonicalCompetencyIds?: Record<string, string>;
	/** Active study-plan links per competency ID so Learning Profile launches through the owning goal without guessing. */
	goalLinksByCompetencyId?: Record<string, CompetencyGoalLink[]>;
	evidence: EvidenceEntry[];
	watchpoints: Watchpoint[];
	observations: LearnerObservation[];
	adjustmentStats: UserAdjustmentStats;
	curatorState: CuratorRunState;
	subjects: string[];
	topicsBySubject: Record<string, string[]>;
}

export const GRADING_METHOD_LABELS: Readonly<Record<EvidenceGradingMethod, string>> = {
	deterministic: "Auto Checked",
	ai_assessment: "AI Review",
	exam_rubric: "Exam Grading",
	manual: "Your Correction",
};

/** Student-friendly English labels (internal technical enums remain precise in storage/logic). */
export const MASTERY_STATUS_LABELS: Readonly<Record<MasteryStatus, string>> = {
	untested: "Not Started",
	watchpoint: "Needs Practice",
	with_hints: "With Hints",
	provisional_independent: "Getting There",
	consolidated: "Confident",
};

export const DUE_STATE_LABELS: Readonly<Record<DueState, string>> = {
	none: "",
	blind_retest_due: "Check My Knowledge",
	refresh_due: "Due for Review",
};

export const RUNG_LABELS: Readonly<Record<PracticeRung, string>> = {
	R0: "Without Help",
	R1: "With a Small Nudge",
	R2: "With a Hint",
	R3: "With Hints",
	R4: "Guided Step-by-Step",
	R5: "Walked Through",
};

export function formatRungLabel(rung: PracticeRung | null | undefined): string {
	if (!rung) return "Without Help";
	return RUNG_LABELS[rung];
}

export function hasConfirmedSupport(entry: EvidenceEntry, assessment: EvidenceAssessment): boolean {
	return entry.independence === "assisted" || [entry.original, assessment].some(
		a => a.outcome === "solved_with_hints" || (a.rung && a.rung !== "R0"),
	);
}

/** Whether an evidence entry is currently excluded by its latest adjustment. */
export function isEvidenceExcluded(entry: EvidenceEntry): boolean {
	if (!entry.adjustments.length) return false;
	for (let i = entry.adjustments.length - 1; i >= 0; i--) {
		const adj = entry.adjustments[i]!;
		if (adj.action === "exclude") return true;
		if (adj.action === "override" || adj.action === "re_evaluate" || adj.action === "restore") return false;
	}
	return false;
}

/** Return the effective (latest) assessment without ever mutating `entry.original`. */
export function effectiveAssessmentOf(entry: EvidenceEntry): {
	assessment: EvidenceAssessment;
	isManualOverride: boolean;
	wasAdjusted: boolean;
} {
	for (let i = entry.adjustments.length - 1; i >= 0; i--) {
		const adj = entry.adjustments[i]!;
		if (adj.newAssessment) {
			return {
				assessment: adj.newAssessment,
				isManualOverride: adj.isManualOverride,
				wasAdjusted: true,
			};
		}
	}
	return {
		assessment: entry.original,
		isManualOverride: false,
		wasAdjusted: entry.adjustments.length > 0,
	};
}
