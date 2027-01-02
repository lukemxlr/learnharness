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

	for (const entry of evidence) {
		if (isEvidenceExcluded(entry)) continue;
		const { assessment } = effectiveAssessmentOf(entry);
		if (!assessment.missClass) continue;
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
	if (isEvidenceExcluded(entry)) return false;
	if (entry.independence === "uncertain" || entry.independence === "automated" || entry.independence === "stuck") {
		return false;
	}
	const { assessment, isManualOverride } = effectiveAssessmentOf(entry);
	if (isManualOverride) return false;
	if (assessment.outcome !== "solved") return false;
	if (assessment.rung !== null && assessment.rung !== "R0") return false;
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
			independentSolved: isStrictIndependentSolve(entry),
		});
	}
	return result;
}

function isComparableSummary(item: EvidenceEntry | ComparableEvidenceSummary): item is ComparableEvidenceSummary {
	return "independentSolved" in item;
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
				independentSolved: isStrictIndependentSolve(item),
			});
		}
	}

	const subjectSet = new Set(strategy.subjects.map((s) => s.trim().toLowerCase()));
	const scoped = summaries.filter((item) => {
		if (strategy.scopeKind === "all") return true;
		return subjectSet.has(item.subject.trim().toLowerCase());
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

	const scopeDesc =
		strategy.scopeKind === "subjects" && strategy.subjects.length > 0
			? strategy.subjects.join(", ")
			: "all subjects";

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

	const matchedObs = observations.find(
		(o) =>
			(strategy.sourceObservationId && o.id === strategy.sourceObservationId) ||
			(o.status !== "archived" &&
				o.kind === "effective_scaffold" &&
				(strategy.scopeKind === "all"
					? o.scope === "general"
					: Boolean(o.subject && subjectSet.has(o.subject.trim().toLowerCase())))),
	);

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
