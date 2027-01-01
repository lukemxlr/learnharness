"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Milestone, milestoneProgress } from "@/src/core";
import { EvidenceLink } from "./evidence-link";

export function Milestones({ id,title,topics,progress,readOnly,recalculated }: {
	id:string; title:string; topics:{id:string;title:string}[]; progress:ReturnType<typeof milestoneProgress>;
	readOnly:boolean; recalculated?:string;
}) {
	const router = useRouter();
	const [draft,setDraft] = useState<Milestone[]>(progress.rows.map(({nodeId,proof,weight})=>({nodeId,proof,weight})));
	const [busy,setBusy] = useState(false);
	const [error,setError] = useState("");
	const change = (i:number,patch:Partial<Milestone>) => setDraft(draft.map((r,j)=>i===j ? {...r,...patch} : r));
	return <article className="space-y-2 rounded-xl border p-4">
		<h3 className="font-semibold">{title} · {progress.percent === null ? "No positive weights" :
			progress.earned + " / " + progress.total + " points · " + progress.percent + "%"}</h3>
		{recalculated && <p className="text-sm text-muted-foreground">Recalculated after criteria changed · {recalculated.slice(0,10)}</p>}
		<ul>{progress.rows.map(r=><li key={r.nodeId+r.proof} className="flex flex-wrap items-center gap-2">
			<strong>{r.met ? "Met" : "Open"}</strong> {r.title} · {r.proof} · {r.weight || "Unweighted"}
			{r.evidenceIds.map((id,i)=><EvidenceLink key={id} id={id}>Proof {i+1}</EvidenceLink>)}
		</li>)}</ul>
		{!readOnly && <details><summary className="cursor-pointer py-3">Edit requirements</summary>
			<p className="text-sm text-muted-foreground">Confirmation needs two independent applications at least {progress.gap} hours apart. Zero weight leaves a requirement out of the score.</p>
			<form onSubmit={async event=>{
				event.preventDefault();
				setBusy(true);
				setError("");
				try {
					const res = await fetch("/api/goals/"+encodeURIComponent(id),{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({milestones:draft})});
					if(!res.ok) throw new Error((await res.json()).error);
					router.refresh();
				} catch(e) {setError(e instanceof Error ? e.message : "Could not save requirements.");}
				finally {setBusy(false);}
			}}>
				<fieldset disabled={busy} className="min-w-0 space-y-3 py-3">
					{draft.map((r,i)=><div key={i} className="flex flex-wrap items-center gap-2 [&>*]:min-h-11 [&>*]:rounded-lg [&>*]:border [&>*]:bg-background [&>*]:px-2">
						<select aria-label="Topic" className="max-w-full" value={r.nodeId} onChange={e=>change(i,{nodeId:e.target.value})}>
							{!topics.some(t=>t.id===r.nodeId) && <option value={r.nodeId}>Topic removed</option>}
							{topics.map(t=><option key={t.id} value={t.id}>{t.title}</option>)}
						</select>
						<select aria-label="Required proof" value={r.proof} onChange={e=>change(i,{proof:e.target.value as Milestone["proof"]})}>
							<option value="recall">Recall</option><option value="application">Application</option><option value="confirmation">Confirmation</option>
						</select>
						<input type="number" aria-label="Weight" min={0} max={1000000} required className="w-24" value={Number.isNaN(r.weight) ? "" : r.weight} onChange={e=>change(i,{weight:e.target.valueAsNumber})}/>
						<button type="button" onClick={()=>setDraft(draft.filter((_,j)=>i!==j))}>Remove</button>
					</div>)}
					<button type="button" className="mr-3 min-h-11 underline" disabled={!topics.length} onClick={()=>setDraft([...draft,{nodeId:topics[0]!.id,proof:"application",weight:1}])}>Add requirement</button>
					<button className="min-h-11 rounded-lg bg-primary px-4 text-primary-foreground">Save requirements</button>
					{error && <p role="alert">{error}</p>}
				</fieldset>
			</form>
		</details>}
	</article>;
}
