/**
 * M3 Exams, Free Learning Goals, Scope Contracts & Hybrid Roadmaps (Zone-3 pure, browser-safe).
 */

import type { MasteryStatus } from "./learner.ts";

export type GoalKind = "exam" | "learning_goal";
export type GoalStatus = "active" | "completed" | "archived";

export type PdfPageClassification =
	| "text"
	| "scanned_image"
	| "annotated_handwriting"
	| "empty"
	| "unreadable";

export interface PdfPageCoverageEntry {
	page: number;
	classification: PdfPageClassification;
	textLength: number;
	imageCount: number;
	annotationCount: number;
	mathDensity: number;
	renderedForVision?: boolean;
}

export interface ScopeMaterialCoverage {
	attachmentId: string;
	filename: string;
	addedAt: string;
	pageCount: number;
	textPages: number;
	scannedPages: number;
	annotatedPages: number;
	emptyPages: number;
	unreadablePages: number;
	warnings: string[];
	pages?: PdfPageCoverageEntry[];
}

export interface ScopeSourceAnchor {
	topic: string;
	attachmentId?: string;
	filename?: string;
	pages?: string;
}

export interface ScopeContract {
	summary: string;
	includedTopics: string[];
	excludedTopics: string[];
	permittedAids: string[];
	examFormat?: string;
	durationMinutes?: number;
	gradingNotes?: string;
	sourceAnchors: ScopeSourceAnchor[];
	confirmedAt?: string;
}

export interface RoadmapModule {
	id: string;
	title: string;
	description?: string;
	order: number;
}

export interface RoadmapNode {
	id: string;
	moduleId: string;
	title: string;
	description: string;
	operators: string[];
	prerequisites: string[];
	competencyIds: string[];
	optional?: boolean;
	integrativeCheckpoint?: boolean;
	estimatedMinutes: number;
	sourceRef?: string;
}

export interface ArchitectQuestion {
	id: string;
	prompt: string;
	options?: string[];
	multiSelect?: boolean;
	allowFreeText?: boolean;
	answerText?: string;
	selectedOptions?: string[];
}

export interface ArchitectQuestionRound {
	round: number;
	questions: ArchitectQuestion[];
	createdAt: string;
	answeredAt?: string;
}

export interface ScopeCoachDraftPlan {
	scopeContract: ScopeContract;
	modules: RoadmapModule[];
	nodes: RoadmapNode[];
	warnings?: string[];
}

export interface ScopeCoachMessage {
	id: string;
	role: "assistant" | "user";
	content: string;
	at: string;
	/** Optional quick-reply chips offered by the Study Plan Coach for 1-tap answers on iPad/Desktop. */
	suggestedReplies?: string[];
	/** Optional attached material filenames referenced in this turn. */
	attachments?: string[];
	/** Optional proposed editable study plan draft ready to review & save. */
	proposedPlan?: ScopeCoachDraftPlan;
}

export interface AdvisoryPivot {
	id: string;
	at: string;
	reason: string;
	suggestedNodeIds: string[];
	dismissed?: boolean;
}

export interface LearningGoal {
	id: string;
	kind: GoalKind;
	title: string;
	subject: string;
	description?: string;
	/** ISO YYYY-MM-DD date for exams; omitted for self-paced learning goals. */
	examDate?: string;
	status: GoalStatus;
	materials: ScopeMaterialCoverage[];
	scopeContract: ScopeContract;
	modules: RoadmapModule[];
	nodes: RoadmapNode[];
	architectRounds: ArchitectQuestionRound[];
	/** Conversational AI Study Plan Coach messages persisted per goal (backwards-compatible optional). */
	coachMessages?: ScopeCoachMessage[];
	/** Latest unsaved study plan draft proposed by the Study Plan Coach for learner review. */
	draftPlan?: ScopeCoachDraftPlan;
	advisoryPivots: AdvisoryPivot[];
	linkedSessionIds: string[];
	linkedExamSimIds: string[];
	createdAt: string;
	updatedAt: string;
}

export type ReadinessConfidence = "low" | "moderate" | "strong";

/**
 * 6-dimension Exam Readiness breakdown — explicitly avoids a single deceptive percentage.
 */
export interface ExamReadinessBreakdown {
	goalId: string;
	daysRemaining: number | null;
	dimensions: {
		scopeCoverage: {
			tested: number;
			total: number;
			untestedTitles: string[];
		};
		independentMastery: {
			consolidated: number;
			provisional: number;
			withHints: number;
			watchpoint: number;
			untested: number;
			total: number;
		};
		activeWatchpoints: {
			count: number;
			criticalTitles: string[];
		};
		retentionHealth: {
			dueBlindRetests: number;
			dueRefreshChecks: number;
			upToDate: number;
		};
		examSimulationProof: {
			completedCount: number;
			latestScoreRatio: number | null;
			lastSimAt: string | null;
			/** Number of tasks still needing student clarification on the latest graded practice exam. */
			latestNeedsReviewCount?: number;
		};
		evidenceConfidence: {
			level: ReadinessConfidence;
			totalEvidenceCount: number;
			independentProofs: number;
			reason: string;
		};
	};
	statusCounts: Record<MasteryStatus, number>;
	dueCounts: {
		blindRetest: number;
		refresh: number;
	};
	nextRecommendedNodeId: string | null;
	nextRecommendedReason: string;
	/** Recommended study mode matching nextRecommendedNodeId (backwards-compatible optional). */
	nextRecommendedMode?: "blind_retest" | "practice" | "teach";
}

export interface GoalWithReadiness {
	goal: LearningGoal;
	readiness: ExamReadinessBreakdown;
}
