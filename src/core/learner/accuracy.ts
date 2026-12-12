/**
 * M1 User Adjustment Rate / "Corrected Assessments" telemetry (Zone-3 pure, browser-safe).
 *
 * Addendum v1.1 rule: learner adjustments measure how often the learner corrected or excluded
 * recorded assessments (`userAdjustmentRate`), NEVER labeled "Grading Accuracy".
 */

import type {
	AdjustmentReasonCategory,
	EvidenceEntry,
	EvidenceSourceKind,
	UserAdjustmentStats,
} from "../contracts/learner.ts";
import { isEvidenceExcluded } from "../contracts/learner.ts";

const REASON_CATEGORIES: readonly AdjustmentReasonCategory[] = [
	"typo",
	"ui_issue",
	"misinterpreted",
	"off_topic",
	"unfair_grading",
	"other",
];

const SOURCE_KINDS: readonly EvidenceSourceKind[] = [
	"practice",
	"quiz",
	"explain",
	"exam_sim",
	"manual",
];

export function computeUserAdjustmentStats(evidence: readonly EvidenceEntry[]): UserAdjustmentStats {
	const byReason = Object.fromEntries(REASON_CATEGORIES.map((r) => [r, 0])) as Record<AdjustmentReasonCategory, number>;
	const bySourceKind = Object.fromEntries(
		SOURCE_KINDS.map((k) => [k, { total: 0, adjusted: 0 }]),
	) as Record<EvidenceSourceKind, { total: number; adjusted: number }>;

	let totalActiveEvidence = 0;
	let totalAdjustedEvidence = 0;
	let excludedCount = 0;
	let overriddenCount = 0;
	let reevaluatedCount = 0;

	for (const entry of evidence) {
		const bucket = bySourceKind[entry.sourceKind];
		if (bucket) bucket.total++;

		const excluded = isEvidenceExcluded(entry);
		if (excluded) excludedCount++;
		else totalActiveEvidence++;

		// Includes historical first grades persisted by grade_recall.
		const corrections = entry.adjustments.filter(adj => !(adj.actor === "ai_reevaluator" && adj.id.startsWith("adj_gr_")));
		if (corrections.length > 0) {
			totalAdjustedEvidence++;
			if (bucket) bucket.adjusted++;

			let sawOverride = false;
			let sawReeval = false;
			for (const adj of corrections) {
				if (adj.reasonCategory in byReason) {
					byReason[adj.reasonCategory]++;
				}
				if (adj.action === "override") sawOverride = true;
				if (adj.action === "re_evaluate") sawReeval = true;
			}
			if (sawOverride) overriddenCount++;
			if (sawReeval) reevaluatedCount++;
		}
	}

	const denom = evidence.length;
	const userAdjustmentRate = denom > 0 ? Math.round((totalAdjustedEvidence / denom) * 1000) / 1000 : 0;

	return {
		totalActiveEvidence,
		totalAdjustedEvidence,
		excludedCount,
		overriddenCount,
		reevaluatedCount,
		userAdjustmentRate,
		byReason,
		bySourceKind,
	};
}
