/**
 * M3 Exams, Free Learning Goals, Scope Contracts & Hybrid Roadmaps (Zone-3 pure, browser-safe).
 */

import type { MasteryStatus } from "./learner.ts";
import type { LibraryRef } from "./library.ts";
import type { ExplanationDepth, HintStyle, PersonalProfileGoal } from "../learner/personal-profile.ts";

export type GoalKind = "exam" | "learning_goal";
export type GoalStatus = "active" | "completed" | "archived";
export type GoalLinkKind = "session" | "exercise" | "card";

export const GOAL_PROFILE_FIELD_KEYS = [
	"subjectId",
	"subjectName",
	"strengths",
	"difficulties",
	"targetGrade",
	"instructions",
	"explanationDepth",
	"hintStyle",
	"dailyGoalMinutes",
	"freeformNotes",
	"learningGoals",
] as const;
export type GoalProfileFieldKey = (typeof GOAL_PROFILE_FIELD_KEYS)[number];

/** Explicitly confirmed, editable snapshot copied once from the personal profile into a goal. */
export interface GoalAdoptedProfileFields {
	subjectId?: string;
	subjectName?: string;
	strengths?: string;
	difficulties?: string;
	targetGrade?: string;
	instructions?: string;
	explanationDepth?: ExplanationDepth;
	hintStyle?: HintStyle;
	dailyGoalMinutes?: number;
	freeformNotes?: string;
	learningGoals?: PersonalProfileGoal[];
}

export interface GoalAdoptedProfile {
	confirmedAt: string;
	fields: GoalAdoptedProfileFields;
}

export interface GoalLinkSessionItem {
	id: string;
	title: string;
	kind: "teach" | "practice";
	updatedAt: string;
	primaryGoalId?: string;
	linked: boolean;
}

export interface GoalLinkExerciseItem {
	id: string;
	title: string;
	subject: string;
	status: string;
	createdAt: string;
	primaryGoalId?: string;
	linked: boolean;
}

export interface GoalLinkCardItem {
	id: string;
	question: string;
	answer: string;
	deckNames: string[];
	linked: boolean;
}

export interface GoalLinkedContent {
	goalId: string;
	linked: {
		sessions: GoalLinkSessionItem[];
		exercises: GoalLinkExerciseItem[];
		cards: GoalLinkCardItem[];
	};
	available: {
		sessions: GoalLinkSessionItem[];
		exercises: GoalLinkExerciseItem[];
		cards: GoalLinkCardItem[];
	};
}

export type MaterialCoverageStatus =
	| "full"
	| "partial_budget"
	| "text_only_no_vision"
	| "outline_only"
	| "unreadable";

export type MaterialCoverageUnitKind =
	| "pages"
	| "slides"
	| "sheets"
	| "chapters"
	| "lines"
	| "cells"
	| "images";

export interface MaterialCoverageEntry {
	sourceKind: "attachment" | "library_file" | "library_folder";
	sourceId: string;
	displayName: string;
	format: string;
	status: MaterialCoverageStatus;
	unitKind: MaterialCoverageUnitKind;
	unitsTotal: number;
	unitsIncluded: number;
	charsTotal: number;
	charsIncluded: number;
	visualAssetsTotal: number;
	visualAssetsInspected: number;
	visualSkippedReason?: "no_vision_model" | "vision_budget_cap" | "unsupported_vector";
	warnings: string[];
}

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
	/** Transparent multi-format coverage metrics (optional for backwards compatibility with older goal records). */
	format?: string;
	status?: MaterialCoverageStatus;
	unitKind?: MaterialCoverageUnitKind;
	unitsTotal?: number;
	unitsIncluded?: number;
	charsTotal?: number;
	charsIncluded?: number;
	visualAssetsTotal?: number;
	visualAssetsInspected?: number;
	visualSkippedReason?: "no_vision_model" | "vision_budget_cap" | "unsupported_vector";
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
	milestones?: import("../goals/milestones.ts").Milestone[];
	milestoneHistory?: {at: string; criteria: import("../goals/milestones.ts").Milestone[]}[];
	coachPreferences?: import("../goals/coach.ts").CoachPreferences;
	coachUndo?: { appliedAt: string; previous: ScopeCoachDraftPlan };
	selfAssessments?: { nodeId: string; level: "new" | "unsure" | "confident"; at: string }[];
	id: string;
	kind: GoalKind;
	title: string;
	subject: string;
	description?: string;
	/** ISO YYYY-MM-DD date for exams; omitted for self-paced learning goals. */
	examDate?: string;
	status: GoalStatus;
	materials: ScopeMaterialCoverage[];
	/** Stable Study Library file/folder references linked to this goal. */
	libraryRefs?: LibraryRef[];
	sourceRevokedAt?: number;
	revokedSourceIds?: string[];
	sourceRules?: import("../goals/source-rules.ts").SourceRule[];
	/** Most recent transparent coverage report across attachments + linked library materials. */
	latestMaterialCoverage?: MaterialCoverageEntry[];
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
	/** Existing flashcard proposition IDs linked by reference; optional for legacy goals. */
	linkedCardIds?: string[];
	/** One-time snapshot of explicitly confirmed, user-edited profile fields (optional for legacy goals). */
	adoptedProfile?: GoalAdoptedProfile;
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
	nextRecommendedMode?: "blind_retest" | "refresh_check" | "practice" | "teach";
}

export interface GoalWithReadiness {
	cardRecall?: { question: string; rating: number; at: string }[];
	goal: LearningGoal;
	readiness: ExamReadinessBreakdown;
	resumableTopicIds?: string[];
}

/**
 * Shared predicate (E2-A): identifies whether a persisted chat belongs to a specific
 * goal + roadmap node as a resumable teaching lesson (never practice, never a different
 * goal, and never a graph-picked session).
 */
export function isGoalTopicTeachingChat(
	chat: {
		kind?: string;
		learningContext?: { goalId?: string; roadmapNodeId?: string; sessionIntent?: string };
		messages?: ReadonlyArray<{ role?: string; customType?: string }>;
	} | null | undefined,
	goalId: string,
	validNodeIds: ReadonlySet<string>,
): string | null {
	if (!chat || chat.kind === "practice") return null;
	const context = chat.learningContext;
	const nodeId = context?.roadmapNodeId;
	if (!context || context.goalId !== goalId || context.sessionIntent !== "teach" || !nodeId || !validNodeIds.has(nodeId)) {
		return null;
	}
	if (chat.messages?.some((m) => m.role === "custom" && m.customType === "graph-context")) {
		return null;
	}
	return nodeId;
}
