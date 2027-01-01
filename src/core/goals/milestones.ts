import type { LearningGoal } from "../contracts/goals.ts";
import type { EvidenceEntry, LearnerMemorySettings } from "../contracts/learner.ts";
import { countSpacedIndependentProofs, isIndependentRecallProof, isIndependentUnassistedProof, isSetbackEvidence, resolveCanonicalCompetencyId, resolveLearnerSettings } from "../learner/status.ts";

export type Milestone = { nodeId: string; proof: "recall" | "application" | "confirmation"; weight: number };

// A restored plan may still reference a removed topic. Keep that requirement open.
export function parseMilestones(goal: LearningGoal | null, value: unknown): Milestone[] {
	if (!Array.isArray(value)) throw new Error("Expected requirements.");
	const keys = new Set<string>();
	return value.map(row => {
		if (!row || typeof row.nodeId !== "string" || !row.nodeId.trim() || (goal && !goal.nodes.some(n => n.id === row.nodeId)) ||
			!["recall","application","confirmation"].includes(row.proof) ||
			!Number.isSafeInteger(row.weight) || row.weight < 0 || row.weight > 1000000)
			throw new Error("Choose a topic, proof and whole weight from 0 to 1,000,000.");
		const key = row.nodeId + "/" + row.proof;
		if (keys.has(key)) throw new Error("Use one weight per topic and proof.");
		keys.add(key);
		return { nodeId: row.nodeId, proof: row.proof, weight: row.weight };
	});
}

function topicKey(title: string) {
	return title.trim().toLowerCase().replace(/\s+/g, " ");
}

export function milestoneProgress(goal: LearningGoal, evidence: EvidenceEntry[], settings?: LearnerMemorySettings,
	canonicalIdMap?: ReadonlyMap<string, string>) {
	const canonical = (id: string) => resolveCanonicalCompetencyId(id, canonicalIdMap);
	const merged = new Set(canonicalIdMap?.values());
	const gap = resolveLearnerSettings(settings).consolidationMinGapHours;
	const rows = (goal.milestones ?? []).map(row => {
		const node = goal.nodes.find(n => n.id === row.nodeId);
		const competencies = new Set(node?.competencyIds.map(canonical));
		const history = evidence.filter(e => {
			if (!node || e.goalId !== goal.id || (e.roadmapNodeId && e.roadmapNodeId !== node.id)) return false;
			// A merge identifies a skill, not the topic that earned the proof.
			// Older plans could reuse positional IDs when replacing a topic.
			return e.competencyIds.some(id => {
				const skill = canonical(id);
				if (!competencies.has(skill)) return false;
				if (!e.roadmapNodeId || (merged.has(skill) && /^node_[1-9]\d*$/.test(node.id))) {
					return topicKey(e.topic) === topicKey(node.title);
				}
				return true;
			});
		});
		const setback = history.filter(isSetbackEvidence).reduce((last,e)=>Math.max(last, Date.parse(e.at)), -Infinity);
		const proofs = history.filter(e=>Date.parse(e.at) > setback)
			.filter(row.proof === "recall" ? isIndependentRecallProof : isIndependentUnassistedProof);
		const met = row.proof === "confirmation" ? countSpacedIndependentProofs(proofs,gap).count >= 2 : proofs.length > 0;
		return {...row, title:node?.title ?? "Topic removed", met, evidenceIds:proofs.map(e=>e.id)};
	});
	const total = rows.reduce((sum,r)=>sum+r.weight,0);
	const earned = rows.reduce((sum,r)=>sum+(r.met ? r.weight : 0),0);
	const percent = !total ? null : earned === total ? 100 : Math.min(99,Math.round(100*earned/total));
	return {rows,earned,total,percent,gap};
}
