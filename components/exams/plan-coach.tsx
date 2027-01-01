"use client";

import { useState } from "react";
import { coachDefaults, coachHints, coachTopics, type CoachPreferences, type GoalWithReadiness, type LearningGoal, type ScopeCoachDraftPlan } from "@/src/core";
import { libraryRequest } from "@/components/library/library-picker";
import { Button } from "@/components/ui/button";

function PlanColumn({ plan, label }: { plan: ScopeCoachDraftPlan; label: string }) {
	const scope = plan.scopeContract;
	const titles = new Map(plan.nodes.map(n => [n.id, n.title]));
	return <section className="min-w-0 space-y-2 break-words rounded-lg border p-3">
		<h4 className="font-semibold">{label} · {plan.nodes.length} topics</h4>
		<p>{scope.summary}</p>
		<p>Included · {scope.includedTopics.join(", ") || "—"}</p>
		<p>Excluded · {scope.excludedTopics.join(", ") || "—"}</p>
		<p>Permitted aids · {scope.permittedAids.join(", ") || "—"}</p>
		<p>Format · {scope.examFormat || "—"} · {scope.durationMinutes ? scope.durationMinutes + " min" : "—"}</p>
		<p>Grading · {scope.gradingNotes || "—"}</p>
		{scope.sourceAnchors.map((s, i) => <p key={i}>{s.topic} · {s.filename ?? s.attachmentId} {s.pages}</p>)}
		{[...plan.modules].sort((a,b) => a.order - b.order).map(m => <p key={m.id}>{m.title} {m.description}</p>)}
		<ol className="list-decimal space-y-2 pl-5">
			{plan.nodes.map(n => <li key={n.id}>
				<strong>{n.title}</strong> · {n.estimatedMinutes} min · {n.optional ? "Optional" : "Required"}
				<p>{plan.modules.find(m => m.id === n.moduleId)?.title ?? n.moduleId} {n.integrativeCheckpoint && "· Checkpoint"}</p>
				<p>{n.description}</p>
				<p>Prerequisites · {n.prerequisites.map(id => titles.get(id) ?? id).join(", ") || "—"}</p>
				<p>{n.operators.join(", ")} {n.sourceRef}</p>
			</li>)}
		</ol>
	</section>;
}

export function PlanComparison({ goal, draft }: { goal: Pick<LearningGoal, "nodes" | "modules" | "scopeContract" | "coachMessages">; draft: ScopeCoachDraftPlan }) {
	const compared = JSON.stringify(draft);
	const message = goal.coachMessages?.findLast(m => m.role === "assistant" && m.proposedPlan && JSON.stringify(m.proposedPlan) === compared);
	const removed = goal.nodes.filter(n => !draft.nodes.some(d => d.title.trim().toLowerCase() === n.title.trim().toLowerCase()));
	return <div className="min-w-0 space-y-2 text-sm">
		<p className="font-medium">Why this proposal?</p>
		<p className="whitespace-pre-wrap break-words">{message?.content || draft.scopeContract.summary || "Review your edited draft before replacing the current plan."}</p>
		{draft.warnings?.map((warning, i) => <p key={i}>{warning}</p>)}
		{removed.length > 0 && <p>Removed or renamed · {removed.map(n => n.title).join(", ")}</p>}
		<div className="grid min-w-0 gap-3 sm:grid-cols-2">
			<PlanColumn label="Current plan" plan={goal} />
			<PlanColumn label="Proposed plan" plan={draft} />
		</div>
	</div>;
}

export function PlanCoach({ data, onUpdated, open }: { data: GoalWithReadiness; onUpdated: (next: GoalWithReadiness) => void; open: () => void }) {
	const { goal } = data;
	const [prefs, setPrefs] = useState<CoachPreferences>(goal.coachPreferences ?? coachDefaults);
	const [requested, setRequested] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const hints = coachHints(data, requested);
	async function send(action: "coach_preferences" | "undo_draft") {
		setBusy(true);
		setError("");
		try {
			const next = await libraryRequest<GoalWithReadiness>("/api/goals/" + encodeURIComponent(goal.id) + "/architect", {
				method: "POST", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action, revision: goal.updatedAt, preferences: prefs }),
			});
			onUpdated(next);
		} catch (e) { setError(e instanceof Error ? e.message : "Could not update plan."); }
		finally { setBusy(false); }
	}
	return <aside aria-label="Plan coach" className="min-w-0 space-y-3 rounded-xl border bg-card p-4 text-sm">
		<div className="flex flex-wrap items-center gap-2">
			<strong className="mr-auto">Plan coach</strong>
			<Button variant="outline" aria-pressed={requested} onClick={() => setRequested(!requested)}>{requested ? "Hide requested tips" : "Ask for tips"}</Button>
			<Button variant="outline" onClick={open}>Open coach</Button>
		</div>
		{hints.map(h => <p key={h.topic} className="break-words"><strong>{coachTopics[h.topic]}</strong> · {h.text}</p>)}
		{requested && !hints.length && <p>No suggestions for the selected topics.</p>}
		<details>
			<summary className="cursor-pointer py-2">Coach settings · {({quiet:"Zurückhaltend", balanced:"Ausgewogen", active:"Aktiv"})[goal.coachPreferences?.mode ?? "balanced"]}</summary>
			<fieldset disabled={busy} className="space-y-2">
				<legend className="font-medium">Frequency</legend>
				{([["quiet", "Zurückhaltend · on request"], ["balanced", "Ausgewogen · important changes"],
					["active", "Aktiv · every plan visit"]] as const).map(([mode, label]) =>
					<label key={mode} className="flex min-h-11 items-center gap-2">
						<input type="radio" name={"coach-mode-" + goal.id} checked={prefs.mode === mode}
							onChange={() => setPrefs({ ...prefs, mode })} />{label}
					</label>)}
				<div className="grid gap-x-3 sm:grid-cols-2">{coachDefaults.topics.map(t => <label key={t} className="flex min-h-11 items-center gap-2">
					<input type="checkbox" checked={prefs.topics.includes(t)} onChange={e => setPrefs({...prefs,
						topics: e.target.checked ? [...prefs.topics, t] : prefs.topics.filter(x => x !== t)})} />{coachTopics[t]}
				</label>)}</div>
				<Button onClick={() => void send("coach_preferences")}>Save coach settings</Button>
			</fieldset>
		</details>
		{goal.draftPlan && <details>
			<summary className="cursor-pointer py-2">Compare coach proposal</summary>
			<PlanComparison goal={goal} draft={goal.draftPlan} />
			<Button className="mt-3" onClick={open}>Review in coach</Button>
		</details>}
		{goal.coachUndo?.appliedAt === goal.updatedAt && <Button variant="outline" disabled={busy} onClick={() => void send("undo_draft")}>Undo plan change</Button>}
		{error && <p role="alert">{error}</p>}
	</aside>;
}
