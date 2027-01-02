/**
 * E06 Recurring Error Patterns & Strategy Trend Analysis (Zone-3 pure, browser-safe).
 *
 * - Aggregates recurring causes across error notes and non-excluded evidence entries.
 * - Marks detected patterns as unconfirmed hypotheses until confirmed/edited/dismissed.
 * - Computes neutral observed development on comparable tasks strictly separate from
 *   subjective benefit ratings and usage counts, with an explicit non-causal disclaimer.
 */

import {
	effectiveAssessmentOf,
	hasConfirmedSupport,
	isEvidenceExcluded,
	type ErrorNote,
	type EvidenceEntry,
	type LearnerObservation,
	type MissClass,
} from "../contracts/learner.ts";
import type { PersonalLearningStrategy } from "./personal-profile.ts";
import { isIndependentUnassistedProof } from "./status.ts";

export type ErrorPatternStatus = "unconfirmed" | "confirmed" | "dismissed";

export interface ErrorPatternExample {
	kind: "note" | "evidence";
	id: string;
	label: string;
	evidenceId?: string;
	noteId?: string;
	subject?: string;
	topic?: string;
	at: string;
}

export interface ErrorPatternDecision {
	id: string;
	causeKey: string;
	status: "confirmed" | "dismissed";
	label: string;
	note?: string;
	updatedAt: string;
}

export interface RecurringErrorPattern {
	id: string;
	causeKey: string;
	label: string;
	status: ErrorPatternStatus;
	note?: string;
	subjects: string[];
	topics: string[];
	examples: ErrorPatternExample[];
	updatedAt?: string;
}

export interface ComparableEvidenceSummary {
	id: string;
	at: string;
	subject: string;
	topic: string;
	promptSummary?: string;
	questionMode?: string;
	sourceKind?: string;
	independentSolved: boolean;
}

export interface StrategyObservationSummary {
	id: string;
	kind: LearnerObservation["kind"];
	scope: LearnerObservation["scope"];
	subject?: string;
	statement: string;
	status: LearnerObservation["status"];
}

export interface StrategyObservedTrend {
	comparableBefore: number;
	independentSolvedBefore: number;
	comparableSince: number;
	independentSolvedSince: number;
	summary: string;
	disclaimer: string;
	tutorObservation?: string;
}

export const STRATEGY_TREND_NON_CAUSAL_DISCLAIMER =
	"Observed trend on comparable tasks only — improvement does not prove this strategy caused it.";

export const MISS_CLASS_CAUSE_LABELS: Readonly<Record<MissClass, string>> = {
	careless: "Careless",
	execution: "Calculation",
	structural: "Understanding",
	cue: "Knowledge",
	discrimination: "Method",
};

export function normalizeCauseKey(cause: string): string {
	return cause.trim().replace(/\s+/g, " ").toLowerCase();
}

function fnv1aHex(input: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

export function errorPatternDecisionId(causeKey: string): string {
	const normalized = normalizeCauseKey(causeKey);
	const ascii = normalized
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48);
	return `pat_${ascii || "cause"}_${fnv1aHex(normalized)}`;
}

function shortTaskLabel(text: string): string {
	const line = text.trim().replace(/\s+/g, " ");
	if (line.length <= 140) return line;
	return `${line.slice(0, 137)}…`;
}

export function detectRecurringErrorPatterns(
	notes: readonly ErrorNote[],
	evidence: readonly EvidenceEntry[],
	decisions: readonly ErrorPatternDecision[],
): RecurringErrorPattern[] {
	const evidenceById = new Map(evidence.map((e) => [e.id, e]));
	const decisionByKey = new Map(decisions.map((d) => [normalizeCauseKey(d.causeKey), d]));

	const buckets = new Map<
		string,
		{
			causeKey: string;
			displayLabel: string;
			examples: ErrorPatternExample[];
			seenEvidenceIds: Set<string>;
			seenNoteIds: Set<string>;
		}
	>();

	function ensureBucket(rawCause: string) {
		const causeKey = normalizeCauseKey(rawCause);
		if (!causeKey) return null;
		let bucket = buckets.get(causeKey);
		if (!bucket) {
			bucket = {
				causeKey,
				displayLabel: rawCause.trim(),
				examples: [],
				seenEvidenceIds: new Set(),
				seenNoteIds: new Set(),
			};
			buckets.set(causeKey, bucket);
		}
		return bucket;
	}

	for (const note of notes) {
		const linked = note.evidenceId ? evidenceById.get(note.evidenceId) : undefined;
		if (linked && isEvidenceExcluded(linked)) continue;
		for (const rawCause of note.causes) {
			const bucket = ensureBucket(rawCause);
			if (!bucket) continue;
			if (note.evidenceId && bucket.seenEvidenceIds.has(note.evidenceId)) continue;
			if (bucket.seenNoteIds.has(note.id)) continue;
			bucket.seenNoteIds.add(note.id);
			if (note.evidenceId) bucket.seenEvidenceIds.add(note.evidenceId);
			bucket.examples.push({
				kind: "note",
				id: note.id,
				noteId: note.id,
				...(note.evidenceId ? { evidenceId: note.evidenceId } : {}),
				label: shortTaskLabel(note.task || linked?.promptSummary || linked?.topic || "Error note"),
				...(linked?.subject ? { subject: linked.subject } : {}),
				...(linked?.topic ? { topic: linked.topic } : {}),
				at: linked?.at ?? note.updatedAt,
			});
		}
	}

	const struggleOutcomes = new Set(["incorrect", "surrendered", "moved_on", "partial", "solved_with_hints"]);
	for (const entry of evidence) {
		if (isEvidenceExcluded(entry)) continue;
		const { assessment } = effectiveAssessmentOf(entry);
		if (!assessment.missClass || !struggleOutcomes.has(assessment.outcome)) continue;
		const causeLabel = MISS_CLASS_CAUSE_LABELS[assessment.missClass];
		const bucket = ensureBucket(causeLabel);
		if (!bucket || bucket.seenEvidenceIds.has(entry.id)) continue;
		bucket.seenEvidenceIds.add(entry.id);
		bucket.examples.push({
			kind: "evidence",
			id: entry.id,
			evidenceId: entry.id,
			label: shortTaskLabel(entry.promptSummary || entry.topic || entry.subject),
			subject: entry.subject,
			topic: entry.topic,
			at: entry.at,
		});
	}

	const patterns: RecurringErrorPattern[] = [];
	for (const bucket of buckets.values()) {
		if (bucket.examples.length < 2) continue;
		const decision = decisionByKey.get(bucket.causeKey);
		const examples = [...bucket.examples].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
		const subjects = [...new Set(examples.map((ex) => ex.subject).filter((s): s is string => Boolean(s)))];
		const topics = [...new Set(examples.map((ex) => ex.topic).filter((t): t is string => Boolean(t)))];
		patterns.push({
			id: decision?.id ?? errorPatternDecisionId(bucket.causeKey),
			causeKey: bucket.causeKey,
			label: decision?.label || bucket.displayLabel,
			status: decision?.status ?? "unconfirmed",
			...(decision?.note ? { note: decision.note } : {}),
			subjects,
			topics,
			examples,
			...(decision?.updatedAt ? { updatedAt: decision.updatedAt } : {}),
		});
	}

	const statusRank: Record<ErrorPatternStatus, number> = {
		unconfirmed: 0,
		confirmed: 1,
		dismissed: 2,
	};
	return patterns.sort(
		(a, b) =>
			statusRank[a.status] - statusRank[b.status] ||
			b.examples.length - a.examples.length ||
			a.label.localeCompare(b.label),
	);
}

function isStrictIndependentSolve(entry: EvidenceEntry): boolean {
	if (!isIndependentUnassistedProof(entry)) return false;
	const { assessment } = effectiveAssessmentOf(entry);
	if (assessment.rung !== "R0") return false;
	if (hasConfirmedSupport(entry, assessment)) return false;
	return true;
}

export function summarizeComparableEvidence(evidence: readonly EvidenceEntry[]): ComparableEvidenceSummary[] {
	const result: ComparableEvidenceSummary[] = [];
	for (const entry of evidence) {
		if (isEvidenceExcluded(entry)) continue;
		result.push({
			id: entry.id,
			at: entry.at,
			subject: entry.subject,
			topic: entry.topic,
			...(entry.promptSummary ? { promptSummary: entry.promptSummary } : {}),
			...(entry.questionMode ? { questionMode: entry.questionMode } : {}),
			sourceKind: entry.sourceKind,
			independentSolved: isStrictIndependentSolve(entry),
		});
	}
	return result;
}

function isComparableSummary(item: EvidenceEntry | ComparableEvidenceSummary): item is ComparableEvidenceSummary {
	return "independentSolved" in item;
}

const GENERIC_TASK_MODE_WORDS = new Set([
	"practice",
	"exercise",
	"exercises",
	"task",
	"tasks",
	"problem",
	"problems",
	"question",
	"questions",
	"drill",
	"drills",
	"review",
	"study",
	"session",
	"sessions",
	"timed",
	"exam",
	"exams",
	"klausur",
	"klausuren",
	"test",
	"tests",
	"quiz",
	"quizzes",
	"übung",
	"übungen",
	"aufgabe",
	"aufgaben",
	"frage",
	"fragen",
	"wiederholung",
	"training",
]);

function matchesStrategyTaskType(taskType: string | undefined, item: ComparableEvidenceSummary): boolean {
	const trimmed = taskType?.trim().toLowerCase();
	if (!trimmed) return true;
	const tokens = trimmed.match(/[\p{L}\p{N}]{2,}/gu) ?? [];
	if (tokens.length === 0) return false;

	const contentWords = new Set(`${item.topic} ${item.promptSummary ?? ""}`.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
	const contentTokens = tokens.filter((t) => !GENERIC_TASK_MODE_WORDS.has(t));
	const wantsExam = tokens.some((t) => t === "exam" || t === "exams" || t === "klausur" || t === "klausuren");
	const wantsQuiz = tokens.some((t) => t === "quiz" || t === "quizzes");

	if (wantsExam && item.sourceKind !== "exam_sim" && item.questionMode !== "exam_task") {
		return false;
	}
	if (wantsQuiz && item.sourceKind !== "quiz" && item.questionMode !== "multiple_choice") {
		return false;
	}
	if (contentTokens.length > 0) {
		return contentTokens.every((token) => contentWords.has(token));
	}
	if (wantsExam || wantsQuiz) return true;
	const modeWords = new Set(`${item.questionMode ?? ""} ${item.sourceKind ?? ""}`.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
	return tokens.some((token) => modeWords.has(token) || contentWords.has(token));
}

export function computeStrategyObservedTrend(
	strategy: PersonalLearningStrategy,
	evidenceOrSummaries: ReadonlyArray<EvidenceEntry | ComparableEvidenceSummary>,
	observations: readonly StrategyObservationSummary[] = [],
): StrategyObservedTrend {
	const summaries: ComparableEvidenceSummary[] = [];
	for (const item of evidenceOrSummaries) {
		if (isComparableSummary(item)) {
			summaries.push(item);
		} else if (!isEvidenceExcluded(item)) {
			summaries.push({
				id: item.id,
				at: item.at,
				subject: item.subject,
				topic: item.topic,
				...(item.promptSummary ? { promptSummary: item.promptSummary } : {}),
				...(item.questionMode ? { questionMode: item.questionMode } : {}),
				sourceKind: item.sourceKind,
				independentSolved: isStrictIndependentSolve(item),
			});
		}
	}

	const subjectSet = new Set(strategy.subjects.map((s) => s.trim().toLowerCase()));
	const scoped = summaries.filter((item) => {
		const subjectOk =
			strategy.scopeKind === "all" || subjectSet.has(item.subject.trim().toLowerCase());
		if (!subjectOk) return false;
		return matchesStrategyTaskType(strategy.taskType, item);
	});

	const createdMs = Date.parse(strategy.createdAt);
	let comparableBefore = 0;
	let independentSolvedBefore = 0;
	let comparableSince = 0;
	let independentSolvedSince = 0;

	for (const item of scoped) {
		const itemMs = Date.parse(item.at);
		if (!Number.isFinite(itemMs)) continue;
		if (Number.isFinite(createdMs) && itemMs < createdMs) {
			comparableBefore++;
			if (item.independentSolved) independentSolvedBefore++;
		} else {
			comparableSince++;
			if (item.independentSolved) independentSolvedSince++;
		}
	}

	const subjectDesc =
		strategy.scopeKind === "subjects" && strategy.subjects.length > 0
			? strategy.subjects.join(", ")
			: "all subjects";
	const scopeDesc = strategy.taskType?.trim() ? `${subjectDesc} · ${strategy.taskType.trim()}` : subjectDesc;

	let summary: string;
	if (comparableSince === 0 && comparableBefore === 0) {
		summary = `No comparable tasks recorded for ${scopeDesc} yet.`;
	} else if (comparableSince === 0) {
		summary = `Before added (${scopeDesc}): ${independentSolvedBefore}/${comparableBefore} solved independently · No comparable tasks recorded since.`;
	} else if (comparableBefore === 0) {
		summary = `Since added (${scopeDesc}): ${independentSolvedSince}/${comparableSince} solved independently (no earlier baseline yet).`;
	} else {
		summary = `Before (${scopeDesc}): ${independentSolvedBefore}/${comparableBefore} solved independently · Since added: ${independentSolvedSince}/${comparableSince} solved independently.`;
	}

	const matchedObs = strategy.sourceObservationId
		? observations.find((o) => o.id === strategy.sourceObservationId)
		: undefined;

	return {
		comparableBefore,
		independentSolvedBefore,
		comparableSince,
		independentSolvedSince,
		summary,
		disclaimer: STRATEGY_TREND_NON_CAUSAL_DISCLAIMER,
		...(matchedObs ? { tutorObservation: matchedObs.statement } : {}),
	};
}
