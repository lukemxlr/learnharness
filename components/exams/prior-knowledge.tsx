"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
	effectiveAssessmentOf, isEvidenceExcluded, isIndependentUnassistedProof, nodeMasteryStatus,
	resolveCanonicalCompetencyId, type ChatSummary, type CompetencyDerivedState, type EvidenceEntry,
	type GoalWithReadiness, type LearningGoal,
} from "@/src/core";

export interface DiagnosisProps {
	evidence: readonly EvidenceEntry[];
	sessions: readonly ChatSummary[];
	cardRecall: GoalWithReadiness["cardRecall"];
	onPlan: () => void;
	onCheck: (id: string) => void;
	onSaved: (data: GoalWithReadiness) => void;
}

function isRecall(entry: EvidenceEntry) {
	return entry.sourceKind === "quiz" || entry.sourceKind === "explain" ||
		entry.questionMode === "recall" || entry.questionMode === "free_recall" || entry.questionMode === "multiple_choice";
}

function result(entry: EvidenceEntry) {
	const { assessment, isManualOverride } = effectiveAssessmentOf(entry);
	const rung = entry.original.rung && entry.original.rung !== "R0" ? entry.original.rung : assessment.rung;
	const helped = entry.independence === "assisted" || entry.cardAssistedCompetencyIds?.length ||
		entry.original.outcome === "solved_with_hints" || assessment.outcome === "solved_with_hints" || (rung && rung !== "R0");
	const kind = isRecall(entry) ? "Recall / recognition" : isIndependentUnassistedProof(entry)
		? "Independent application" : entry.sourceKind === "exam_sim" ? "Exam task" : "Practice";
	const conditions = helped ? "with help" : entry.independence === "uncertain" ? "help unknown"
		: entry.independence === "automated" ? "automated check" : entry.independence === "stuck" ? "asked for help" : "";
	return [kind, assessment.outcome.replaceAll("_", " "), conditions, rung, isManualOverride || assessment.gradingMethod === "manual" ? "manual" : "",
		entry.at.slice(0, 10)].filter(Boolean).join(" · ");
}

export function PriorKnowledge({ goal, evidence, sessions, cardRecall, onPlan, onCheck, onSaved, stateMap, canonical, launching }:
	DiagnosisProps & {
		goal: LearningGoal;
		stateMap: ReadonlyMap<string, CompetencyDerivedState>;
		canonical: ReadonlyMap<string, string>;
		launching: boolean;
	}) {
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState(false);
	async function save(nodeId: string, level: string) {
		setSaving(true);
		setError(false);
		try {
			const response = await fetch(`/api/goals/${encodeURIComponent(goal.id)}`, {
				method: "PUT", headers: { "content-type": "application/json" },
				body: JSON.stringify({ selfAssessment: { nodeId, level: level || null } }),
			});
			if (!response.ok) throw new Error();
			onSaved(await response.json());
		} catch {
			setError(true);
		} finally {
			setSaving(false);
		}
	}

	const checks = new Map(sessions.filter(s => s.learningContext?.priorKnowledgeCheck && s.learningContext.goalId === goal.id)
		.map(s => [s.id, s.learningContext?.roadmapNodeId]));
	const active = evidence.filter(e => !isEvidenceExcluded(e) && !e.isDiagnostic &&
		!["dismissed", "ungraded"].includes(effectiveAssessmentOf(e).assessment.outcome))
		.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
	const resolve = (id: string) => resolveCanonicalCompetencyId(id, canonical);

	return (
		<section className="space-y-3 rounded-2xl border border-border/60 bg-card p-5 text-sm">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-base font-semibold">Prior knowledge</h2>
				<Button type="button" variant="outline" className="min-h-11" onClick={onPlan}>Skip to study plan</Button>
			</div>
			<p className="text-muted-foreground">Your estimate helps with planning. It doesn’t count as proof. Each optional check starts with one new problem without hints.</p>
			{error && <p role="alert">Couldn’t save your estimate. Please try again.</p>}
			{cardRecall?.length ? (
				<details>
					<summary className="cursor-pointer py-3 font-medium">Card recall · your latest ratings for this goal</summary>
					{cardRecall.map((c, i) => <p className="break-words" key={i}>{c.question} · {["", "Again", "Hard", "Good", "Easy"][c.rating]} · {c.at.slice(0, 10)}</p>)}
				</details>
			) : null}
			{goal.nodes.map(node => {
				const estimate = goal.selfAssessments?.find(a => a.nodeId === node.id);
				const skills = new Set(node.competencyIds.map(resolve));
				const records = active.filter(e => (e.goalId === goal.id && e.roadmapNodeId === node.id) ||
					e.competencyIds.some(id => skills.has(resolve(id))));
				const attempts = new Map<string, EvidenceEntry>();
				for (const e of records) {
					if (e.chatId && checks.get(e.chatId) === node.id && e.isBlindRetest && e.roadmapNodeId === node.id && e.goalId === goal.id)
						attempts.set(e.chatId, e);
				}
				const recent = [...attempts.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 2);
				const state = nodeMasteryStatus(node, stateMap, canonical);
				const due = state.dueBlindRetest || state.dueRefresh;
				const independent = records.find(e => !isRecall(e) && isIndependentUnassistedProof(e));
				const suggest = due || !independent || ["untested", "watchpoint", "with_hints"].includes(state.status);
				const signals = new Set([records[0], records.find(isRecall), independent]);
				return (
					<div key={node.id} className="grid gap-3 border-t py-3 sm:grid-cols-[1fr_auto]">
						<div className="min-w-0 space-y-1 break-words">
							<h3 className="font-semibold">{node.title}</h3>
							{suggest && <p>{due ? "Review due" : "Knowledge unclear"} · Optional check suggested</p>}
							{!records.length && <p className="text-muted-foreground">No assessed attempts yet</p>}
							{[...signals].map(e => e && !recent.includes(e) && <p className="text-muted-foreground" key={e.id}>{result(e)}</p>)}
							{recent.map((e, i) => <p key={e.id}><strong>{i ? "Previous check" : "Latest check"}</strong> · {result(e)}</p>)}
						</div>
						<div className="flex flex-col gap-2">
							<label className="text-xs">My estimate {estimate?.at.slice(0, 10)}
								<select className="mt-1 block min-h-11 w-full rounded-md border bg-background px-2 text-sm"
									aria-label={`My estimate for ${node.title}`} disabled={saving}
									value={estimate?.level ?? ""} onChange={event => void save(node.id, event.target.value)}>
									<option value="">No estimate</option>
									<option value="new">New to me</option>
									<option value="unsure">Unsure</option>
									<option value="confident">Confident</option>
								</select>
							</label>
							<Button type="button" variant="outline" className="min-h-11" disabled={launching || saving}
								onClick={() => onCheck(node.id)}>{recent.length ? "Repeat" : "Start"} check · ~5 min</Button>
						</div>
					</div>
				);
			})}
		</section>
	);
}
