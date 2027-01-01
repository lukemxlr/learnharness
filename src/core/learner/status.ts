/**
 * M1 Competency State Derivation (Zone-3 pure, browser-safe).
 *
 * Enforces Masterplan v1.1 laws:
 * - masteryStatus and dueState are strictly orthogonal (a Consolidated competency can still be Refresh Due).
 * - Consolidated requires >= 2 independent, unassisted (R0 / null rung) solved proofs spaced by at least
 *   `consolidationMinGapHours` (default 24h), with NO active watchpoint, NO MC-only proofs, and NO manual overrides.
 * - R3 (with hints) + one subsequent R0 blind retest = `provisional_independent` (1/2), NEVER `consolidated`.
 * - Untouched default confidence=50 (`confidenceTouched === false`) is never treated as deliberate uncertainty.
 */

import type {
	CompetencyDerivedState,
	CompetencyRecord,
	DueState,
	EvidenceEntry,
	LearnerMemorySettings,
	MasteryStatus,
	Watchpoint,
} from "../contracts/learner.ts";
import { effectiveAssessmentOf, isEvidenceExcluded } from "../contracts/learner.ts";
import { FACTORY_SETTINGS } from "../settings.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export interface DeriveStateOptions {
	now?: Date;
	/** Days until the nearest upcoming exam covering this competency, if any. */
	nearestExamDays?: number | null;
	/** Optional map resolving merged source competency IDs to their canonical target ID. */
	canonicalIdMap?: ReadonlyMap<string, string>;
}

/**
 * Build a transitive mapping from every competency ID (including merged sources)
 * to its canonical active target ID, guarded against cycles.
 */
export function buildCanonicalCompetencyMap(competencies: readonly CompetencyRecord[]): Map<string, string> {
	const mergedParent = new Map<string, string>();
	for (const c of competencies) {
		if (c.mergedIntoId && c.mergedIntoId !== c.id) {
			mergedParent.set(c.id, c.mergedIntoId);
		}
	}
	const resolved = new Map<string, string>();
	for (const c of competencies) {
		let cur = c.id;
		const seen = new Set<string>([cur]);
		while (mergedParent.has(cur)) {
			const next = mergedParent.get(cur)!;
			if (seen.has(next)) break;
			seen.add(next);
			cur = next;
		}
		resolved.set(c.id, cur);
	}
	return resolved;
}

export function resolveCanonicalCompetencyId(
	id: string,
	canonicalIdMap?: ReadonlyMap<string, string>,
): string {
	return canonicalIdMap?.get(id) ?? id;
}

export function isUngradedEvidence(entry: EvidenceEntry): boolean {
	if (isEvidenceExcluded(entry)) return false;
	return effectiveAssessmentOf(entry).assessment.outcome === "ungraded";
}

export function resolveLearnerSettings(settings?: LearnerMemorySettings): Required<LearnerMemorySettings> {
	return {
		curatorEnabled: settings?.curatorEnabled ?? FACTORY_SETTINGS.learner.curatorEnabled,
		curatorCooldownMinutes: settings?.curatorCooldownMinutes ?? FACTORY_SETTINGS.learner.curatorCooldownMinutes,
		consolidationMinGapHours: settings?.consolidationMinGapHours ?? FACTORY_SETTINGS.learner.consolidationMinGapHours,
		provisionalRefreshDays: settings?.provisionalRefreshDays ?? FACTORY_SETTINGS.learner.provisionalRefreshDays,
		consolidatedRefreshDays: settings?.consolidatedRefreshDays ?? FACTORY_SETTINGS.learner.consolidatedRefreshDays,
		examSprintDays: settings?.examSprintDays ?? FACTORY_SETTINGS.learner.examSprintDays,
		examSprintRefreshDays: settings?.examSprintRefreshDays ?? FACTORY_SETTINGS.learner.examSprintRefreshDays,
		defaultPaperStyle: settings?.defaultPaperStyle ?? FACTORY_SETTINGS.learner.defaultPaperStyle,
		defaultExamTimerVisibility: settings?.defaultExamTimerVisibility ?? FACTORY_SETTINGS.learner.defaultExamTimerVisibility,
	};
}

/** True when an evidence entry counts as an independent, unassisted proof eligible for Provisional / Consolidated. */
export function isIndependentUnassistedProof(entry: EvidenceEntry): boolean {
	if (entry.independence || entry.cardAssistedCompetencyIds?.length || entry.original.outcome === "solved_with_hints" || (entry.original.rung && entry.original.rung !== "R0")) return false;
	if (isEvidenceExcluded(entry) || entry.isDiagnostic) return false;
	const { assessment, isManualOverride } = effectiveAssessmentOf(entry);
	// Manual overrides NEVER count as independent spaced R0 proofs (Addendum v1.1).
	if (isManualOverride || assessment.gradingMethod === "manual") return false;
	// Legacy practice also uses "recall" for unspecified modes. Only the topic check distinguishes recall here.
	if (
		entry.sourceKind === "quiz" ||
		entry.questionMode === "multiple_choice" ||
		entry.sourceKind === "explain" ||
		(entry.priorKnowledgeCheck && entry.questionMode === "recall") ||
		entry.questionMode === "free_recall"
	) {
		return false;
	}
	if (assessment.outcome !== "solved") return false;
	if (assessment.rung !== null && assessment.rung !== "R0") return false;
	if (assessment.score !== undefined && assessment.score < 0.85) return false;
	return true;
}

/** True when a graded free-recall explanation demonstrates independent recall (counts for Provisional, never Consolidated alone). */
export function isIndependentFreeRecallProof(entry: EvidenceEntry): boolean {
	if (entry.independence || entry.cardAssistedCompetencyIds?.length || entry.original.outcome === "solved_with_hints" || (entry.original.rung && entry.original.rung !== "R0")) return false;
	if (isEvidenceExcluded(entry) || entry.isDiagnostic) return false;
	if (entry.sourceKind !== "explain" && entry.questionMode !== "free_recall") return false;
	const { assessment, isManualOverride } = effectiveAssessmentOf(entry);
	if (isManualOverride || assessment.gradingMethod === "manual") return false;
	if (assessment.outcome !== "solved") return false;
	if (assessment.rung !== null && assessment.rung !== "R0") return false;
	if (assessment.score !== undefined && assessment.score < 0.85) return false;
	return true;
}

export function isIndependentRecallProof(entry: EvidenceEntry): boolean {
	if (entry.priorKnowledgeCheck && entry.questionMode === "recall") {
		return isIndependentFreeRecallProof({...entry, questionMode:"free_recall"});
	}
	return isIndependentFreeRecallProof(entry);
}

export function isSetbackEvidence(entry: EvidenceEntry): boolean {
	if (isEvidenceExcluded(entry) || entry.isDiagnostic) return false;
	const { assessment } = effectiveAssessmentOf(entry);
	if (
		assessment.outcome === "incorrect" ||
		assessment.outcome === "surrendered" ||
		assessment.outcome === "moved_on"
	) {
		return true;
	}
	if (assessment.outcome === "partial" && (assessment.score ?? 0) < 0.6) {
		return true;
	}
	return false;
}

function isHintedOrAssistedEvidence(entry: EvidenceEntry): boolean {
	if (isEvidenceExcluded(entry)) return false;
	const { assessment } = effectiveAssessmentOf(entry);
	if (entry.independence === "assisted" || assessment.outcome === "solved_with_hints") return true;
	if (assessment.rung !== null && assessment.rung !== "R0") return true;
	return false;
}

// One answer can target several skills. Project its card help before judging a particular skill.
function evidenceForCompetency(entry: EvidenceEntry, id: string, canonical?: ReadonlyMap<string, string>): EvidenceEntry {
	if (!entry.cardAssistedCompetencyIds?.length) return entry;
	const { cardAssistedCompetencyIds, ...answer } = entry;
	return cardAssistedCompetencyIds.some(cid => resolveCanonicalCompetencyId(cid, canonical) === id)
		? { ...answer, independence: "assisted" } : answer;
}

/** Whether a newly captured evidence entry automatically resolves an active watchpoint. */
export function shouldAutoResolveWatchpoint(
	watchpoint: Watchpoint,
	entry: EvidenceEntry,
	canonicalIdMap?: ReadonlyMap<string, string>,
): boolean {
	if (watchpoint.status !== "active") return false;
	if (Date.parse(entry.at) < Date.parse(watchpoint.createdAt)) return false;
	const entryCanonicalIds = new Set(
		entry.competencyIds.map((id) => resolveCanonicalCompetencyId(id, canonicalIdMap)),
	);
	return watchpoint.competencyIds.some((cid) => {
		const id = resolveCanonicalCompetencyId(cid, canonicalIdMap);
		return entryCanonicalIds.has(id) && isIndependentUnassistedProof(evidenceForCompetency(entry, id, canonicalIdMap));
	});
}

export function independentProofGapMs(hours: number): number {
	return Math.max(1, hours) * HOUR_MS;
}

/** Display only. A technical resolution or dismissal is never itself a proof. */
export function errorRecovery(
	origin: Pick<Watchpoint,"createdAt"|"competencyIds"> | EvidenceEntry,
	history: readonly EvidenceEntry[],
	gapHours: number,
	canonical?: ReadonlyMap<string,string>,
) {
	if ("at" in origin && isEvidenceExcluded(origin)) return;
	const start = Date.parse("at" in origin ? origin.at : origin.createdAt);
	if (!Number.isFinite(start) || !origin.competencyIds.length) return;
	const resolve = (id:string) => resolveCanonicalCompetencyId(id,canonical);
	const skills = new Set(origin.competencyIds.map(resolve));
	const gap = independentProofGapMs(gapHours);
	const first = new Map<string,EvidenceEntry>();
	let pair: EvidenceEntry[] = [];
	const matching = history.filter(e => Date.parse(e.at) > start && e.competencyIds.some(id=>skills.has(resolve(id))));
	// All tasks in an exam share a timestamp. Only later successes can follow a setback.
	const lastSetback = matching.reduce((at,e)=>isSetbackEvidence(e) ? Math.max(at,Date.parse(e.at)) : at,start);
	const attempts = matching.filter(e=>Date.parse(e.at)>lastSetback)
		.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at) || a.id.localeCompare(b.id));
	for (const entry of attempts) {
		if (pair.length) break;
		for (const id of entry.competencyIds.map(resolve)) {
			if (!skills.has(id) || !isIndependentUnassistedProof(evidenceForCompetency(entry,id,canonical))) continue;
			const previous = first.get(id);
			if (!previous) first.set(id,entry);
			else if (Date.parse(entry.at)-Date.parse(previous.at) >= gap) {
				pair = [previous,entry];
				break;
			}
		}
	}
	const proofs = pair.length ? pair : [...first.values()].slice(0,1);
	return {gapHours, proofs:proofs.map(({id,at})=>({id,at}))};
}

/** Count spaced independent proofs where consecutive counted proofs are separated by >= minGapHours. */
export function countSpacedIndependentProofs(
	proofs: readonly EvidenceEntry[],
	minGapHours: number,
): { count: number; lastProofAt?: string } {
	if (proofs.length === 0) return { count: 0 };
	const sorted = [...proofs].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
	const minGapMs = independentProofGapMs(minGapHours);
	let count = 0;
	let lastCountedMs = -Infinity;
	let lastProofAt: string | undefined;

	for (const entry of sorted) {
		const ts = Date.parse(entry.at);
		if (!Number.isFinite(ts)) continue;
		lastProofAt = entry.at;
		if (count === 0) {
			count = 1;
			lastCountedMs = ts;
		} else if (ts - lastCountedMs >= minGapMs) {
			count++;
			lastCountedMs = ts;
		}
	}
	return { count, lastProofAt };
}

export function deriveCompetencyState(
	competency: CompetencyRecord,
	allEvidence: readonly EvidenceEntry[],
	allWatchpoints: readonly Watchpoint[],
	settingsInput?: LearnerMemorySettings,
	options: DeriveStateOptions = {},
): CompetencyDerivedState {
	const settings = resolveLearnerSettings(settingsInput);
	const nowMs = (options.now ?? new Date()).getTime();

	const canonicalTargetId = resolveCanonicalCompetencyId(competency.id, options.canonicalIdMap);
	const matchesCompetency = (ids: readonly string[]) =>
		ids.some((id) => resolveCanonicalCompetencyId(id, options.canonicalIdMap) === canonicalTargetId);

	const relatedEvidence = allEvidence
		.filter((e) => matchesCompetency(e.competencyIds))
		.map(e => evidenceForCompetency(e, canonicalTargetId, options.canonicalIdMap))
		.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
	const activeEvidence = relatedEvidence.filter((e) => !isEvidenceExcluded(e));
	const assessedEvidence = activeEvidence.filter((e) => {
		if (isUngradedEvidence(e) || e.isDiagnostic || e.independence === "uncertain" || e.independence === "stuck") return false;
		return e.independence !== "automated" || effectiveAssessmentOf(e).assessment.outcome !== "solved";
	});
	const excludedEvidenceCount = relatedEvidence.length - activeEvidence.length;
	const activeWatchpoints = allWatchpoints.filter(
		(w) => w.status === "active" && matchesCompetency(w.competencyIds),
	);

	const lastEvidence = activeEvidence.at(-1);
	const lastEvidenceAt = lastEvidence?.at;
	const lastAssessedEvidence = assessedEvidence.at(-1);

	if (assessedEvidence.length === 0 && activeWatchpoints.length === 0) {
		return {
			competencyId: competency.id,
			masteryStatus: "untested",
			dueState: "none",
			independentProofCount: 0,
			totalEvidenceCount: activeEvidence.length,
			excludedEvidenceCount,
			activeWatchpointCount: 0,
			...(lastEvidenceAt ? { lastEvidenceAt } : {}),
			explanation:
				lastEvidence?.independence === "uncertain" ? "Independence unverified. Try a fresh problem on your own."
					: lastEvidence?.independence === "automated" ? "Tests passed. An independent application check is still needed."
					: activeEvidence.length > 0
					? "Submitted an ungraded explanation — complete a graded check to measure mastery."
					: "Not practiced yet.",
		};
	}

	// Find latest setback timestamp so spaced consolidation proofs must come AFTER any regression.
	let lastSetbackMs = -Infinity;
	for (const entry of assessedEvidence) {
		if (isSetbackEvidence(entry)) {
			const ts = Date.parse(entry.at);
			if (Number.isFinite(ts) && ts > lastSetbackMs) lastSetbackMs = ts;
		}
	}

	const independentProofsAfterSetback = assessedEvidence.filter((entry) => {
		if (!isIndependentUnassistedProof(entry)) return false;
		const ts = Date.parse(entry.at);
		return Number.isFinite(ts) && ts > lastSetbackMs;
	});

	const { count: independentProofCount, lastProofAt: lastIndependentProofAt } = countSpacedIndependentProofs(
		independentProofsAfterSetback,
		settings.consolidationMinGapHours,
	);

	const freeRecallProofsAfterSetback = assessedEvidence.filter((entry) => {
		if (!isIndependentFreeRecallProof(entry)) return false;
		const ts = Date.parse(entry.at);
		return Number.isFinite(ts) && ts > lastSetbackMs;
	});
	const lastFreeRecallProofAt = freeRecallProofsAfterSetback.at(-1)?.at;

	const lastEffective = lastAssessedEvidence ? effectiveAssessmentOf(lastAssessedEvidence) : null;
	const latestWasSetback = lastAssessedEvidence ? isSetbackEvidence(lastAssessedEvidence) : false;
	const latestWasHinted = lastAssessedEvidence ? isHintedOrAssistedEvidence(lastAssessedEvidence) : false;

	// ─── 1. Derive masteryStatus (orthogonal to dueState) ────────────────────
	let masteryStatus: MasteryStatus;
	let explanation: string;

	if (activeWatchpoints.length > 0 || latestWasSetback) {
		masteryStatus = "watchpoint";
		explanation =
			activeWatchpoints.length > 0
				? `${activeWatchpoints.length} open area${activeWatchpoints.length === 1 ? "" : "s"} to improve — solve once without hints to clear.`
				: "Recent attempt needed another try — practice without hints next.";
	} else if (independentProofCount >= 2 && !latestWasHinted) {
		masteryStatus = "consolidated";
		explanation = `Solved without help ${independentProofCount} times spaced at least ${settings.consolidationMinGapHours}h apart.`;
	} else if ((independentProofCount === 1 || freeRecallProofsAfterSetback.length >= 1) && !latestWasHinted) {
		masteryStatus = "provisional_independent";
		explanation =
			independentProofCount === 1
				? `Solved without help once (1 of 2 checks). One more unassisted check after ${settings.consolidationMinGapHours}h reaches Confident.`
				: `Explained independently without hints — complete spaced unassisted application checks to reach Confident.`;
	} else if (lastAssessedEvidence?.priorKnowledgeCheck && lastAssessedEvidence.questionMode === "recall" &&
		lastEffective?.assessment.outcome === "solved" && lastEffective.assessment.rung === "R0" &&
		!lastEffective.isManualOverride && !lastAssessedEvidence.independence && !latestWasHinted) {
		masteryStatus = "recall_only";
		explanation = "You recalled this without help. Applying it to a new problem is still open.";
	} else {
		masteryStatus = "with_hints";
		if (lastEffective?.isManualOverride) {
			explanation = "Marked with a learner correction — complete an unassisted check to build verified confidence.";
		} else if (assessedEvidence.every((e) => e.sourceKind === "quiz" || e.questionMode === "multiple_choice")) {
			explanation = "Practiced via multiple-choice checks — try solving an open problem without hints next.";
		} else {
			explanation = "Solved with hints or partial support — try a fresh problem without help next.";
		}
	}

	// ─── 2. Derive orthogonal dueState ───────────────────────────────────────
	let dueState: DueState = "none";
	let dueReason: string | undefined;
	let nextDueAt: string | undefined;

	const hasUnverifiedHintedOrWatchpoint =
		activeWatchpoints.length > 0 ||
		latestWasSetback ||
		latestWasHinted ||
		(masteryStatus === "with_hints" && independentProofCount === 0);

	const refreshAnchorAt = lastIndependentProofAt ?? lastFreeRecallProofAt;
	if (masteryStatus === "recall_only") {
		dueState = "blind_retest_due";
		dueReason = "Try applying what you recalled to a fresh problem when you are ready.";
	} else if (hasUnverifiedHintedOrWatchpoint) {
		dueState = "blind_retest_due";
		dueReason =
			activeWatchpoints.length > 0
				? "Check without hints to verify you fixed a previous mistake."
				: "You solved this with help — check if you can solve a fresh version on your own.";
	} else if (refreshAnchorAt) {
		const baseDays =
			masteryStatus === "consolidated"
				? settings.consolidatedRefreshDays
				: settings.provisionalRefreshDays;
		const inSprint =
			options.nearestExamDays !== null &&
			options.nearestExamDays !== undefined &&
			options.nearestExamDays >= 0 &&
			options.nearestExamDays <= settings.examSprintDays;
		const effectiveRefreshDays = inSprint ? Math.min(baseDays, settings.examSprintRefreshDays) : baseDays;

		const lastProofMs = Date.parse(refreshAnchorAt);
		const dueAtMs = lastProofMs + effectiveRefreshDays * DAY_MS;
		nextDueAt = new Date(dueAtMs).toISOString();

		if (nowMs >= dueAtMs) {
			const elapsedDays = Math.max(1, Math.floor((nowMs - lastProofMs) / DAY_MS));
			dueState = "refresh_due";
			dueReason = inSprint
				? `Exam is in ${options.nearestExamDays}d — quick review recommended (${elapsedDays}d since last check).`
				: `Last checked without help ${elapsedDays} day${elapsedDays === 1 ? "" : "s"} ago.`;
		}
	}

	return {
		competencyId: competency.id,
		masteryStatus,
		dueState,
		...(dueReason ? { dueReason } : {}),
		...(nextDueAt ? { nextDueAt } : {}),
		independentProofCount,
		totalEvidenceCount: activeEvidence.length,
		excludedEvidenceCount,
		activeWatchpointCount: activeWatchpoints.length,
		...(lastEvidenceAt ? { lastEvidenceAt } : {}),
		...(lastIndependentProofAt ? { lastIndependentProofAt } : {}),
		explanation,
	};
}

export function deriveAllCompetencyStates(
	competencies: readonly CompetencyRecord[],
	allEvidence: readonly EvidenceEntry[],
	allWatchpoints: readonly Watchpoint[],
	settings?: LearnerMemorySettings,
	options: {
		now?: Date;
		examDaysByCompetencyId?: ReadonlyMap<string, number>;
		allCompetencies?: readonly CompetencyRecord[];
	} = {},
): Map<string, CompetencyDerivedState> {
	const canonicalIdMap = buildCanonicalCompetencyMap(options.allCompetencies ?? competencies);
	const result = new Map<string, CompetencyDerivedState>();
	for (const comp of competencies) {
		if (comp.archived || comp.mergedIntoId) continue;
		const nearestExamDays = options.examDaysByCompetencyId?.get(comp.id) ?? null;
		result.set(
			comp.id,
			deriveCompetencyState(comp, allEvidence, allWatchpoints, settings, {
				now: options.now,
				nearestExamDays,
				canonicalIdMap,
			}),
		);
	}
	return result;
}
