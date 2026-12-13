import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { EvidenceEntry } from "../core/contracts/learner.ts";
import { independentProofGapMs, resolveCanonicalCompetencyId } from "../core/learner/status.ts";
import { effectiveSettings } from "./stores.ts";

// A rating, the FSRS day and the current plugin switch have no bearing on past help.
export function recentCardSolutions(canonical: ReadonlyMap<string, string>) {
	const file = path.join(/* turbopackIgnore: true */ PATHS.data, "core-plugin-data", "flashcards", "flashcards.json");
	const reveals = new Map<string, number[]>();
	try {
		const state = JSON.parse(fs.readFileSync(file, "utf8"));
		for (const { competencyId, at } of state.solutionReveals ?? []) {
			if (typeof competencyId !== "string" || !Number.isFinite(at)) continue;
			const id = resolveCanonicalCompetencyId(competencyId, canonical);
			const times = reveals.get(id) ?? [];
			times.push(at);
			reveals.set(id, times);
		}
	} catch { /* Missing or unreadable optional plugin data must not prevent studying. */ }
	const gap = independentProofGapMs(effectiveSettings().learner.consolidationMinGapHours);
	return (id: string, end: number) => reveals.get(resolveCanonicalCompetencyId(id, canonical))
		?.some(at => at <= end && end - at < gap) ?? false;
}

export function cardSupport(canonical: ReadonlyMap<string, string>) {
	const recentlyShown = recentCardSolutions(canonical);
	return (entry: EvidenceEntry) => {
		if (entry.isDiagnostic || entry.independence === "automated" || entry.independence === "stuck") return;
		const end = Date.parse(entry.at);
		const assisted = entry.competencyIds.filter(id => recentlyShown(id, end));
		if (!assisted.length) return;
		if (assisted.length < entry.competencyIds.length) {
			entry.cardAssistedCompetencyIds = assisted;
			return;
		}
		entry.independence = "assisted";
		for (const assessment of [entry.original, ...entry.adjustments.map(a => a.newAssessment)]) {
			if (!assessment) continue;
			if (assessment.rung === "R0") assessment.rung = null;
			if (assessment.outcome === "solved") assessment.outcome = "solved_with_hints";
		}
	};
}
