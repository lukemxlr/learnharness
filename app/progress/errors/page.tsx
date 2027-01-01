import Link from "next/link";
import { ProgressNav } from "@/components/progress-nav";
import { EvidenceLink } from "@/components/evidence-link";
import { effectiveSettings, getLearnerMemorySnapshot, listErrorNotes, originalTaskStatement } from "@/src/server";
import { effectiveAssessmentOf, errorRecovery, resolveLearnerSettings } from "@/src/core";
import { ErrorNotebook, RecoveryStatus } from "@/components/error-notebook";

export default async function ErrorsPage({searchParams}:{searchParams:Promise<{entry?:string}>}) {
	const {entry} = await searchParams;
	const {watchpoints, evidence, canonicalCompetencyIds} = getLearnerMemorySnapshot();
	const canonical = new Map(Object.entries(canonicalCompetencyIds ?? {}));
	const gap = resolveLearnerSettings(effectiveSettings().learner).consolidationMinGapHours;
	const notes = listErrorNotes();
	const linked = new Set(notes.map(note=>note.evidenceId));
	if (entry) linked.add(entry);
	const attempts = new Map(evidence.map(e => [e.id,e]));
	const selected = entry && attempts.get(entry);
	const assessment = selected && effectiveAssessmentOf(selected).assessment;
	return <>
		<ProgressNav page="errors" />
		<ErrorNotebook key={entry || "new"} initial={notes} origins={evidence.filter(e=>linked.has(e.id)).map(e=>({
			recovery:errorRecovery(e,evidence,gap,canonical),
			id:e.id, label:e.subject+" · "+e.topic+" · "+e.at.slice(0,10), technical:effectiveAssessmentOf(e).assessment.missClass,
		}))} suggestion={selected && assessment ? {evidenceId:selected.id,task:originalTaskStatement(selected),
			correction:assessment.verdict, technical:assessment.missClass} : undefined}/>
		<h2 className="text-xl font-semibold">Weak spots</h2>
		{!watchpoints.length && <p>No weak spots recorded yet.</p>}
		{watchpoints.map(w => <article key={w.id} className="rounded-xl border p-4">
			<p className="text-sm text-muted-foreground">{w.subject} · {w.topic} · Tracking: {w.status}</p>
			<h3 className="font-semibold">{w.title}</h3>
			<p>{w.pattern}</p>
			<RecoveryStatus recovery={errorRecovery(w,evidence,gap,canonical)}/>
			<ul>{w.evidenceIds.map(id => {
				const entry = attempts.get(id);
				return entry && <li key={id}><EvidenceLink id={id}>{entry.at.slice(0,10)} · {entry.promptSummary || entry.topic}</EvidenceLink></li>;
			})}</ul>
		</article>)}
		<Link className="inline-flex min-h-11 items-center underline" href="/memory?tab=improve">Review and practise weak spots</Link>
	</>;
}
