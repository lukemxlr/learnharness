"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { randomUuid, type LibraryRef, type ErrorNote as Note } from "@/src/core";
import { ExamMaterialPicker } from "./library/exam-material-picker";
import { stashOpeningPrompt } from "./opening-prompt";
import { EvidenceLink } from "./evidence-link";

type Draft = Omit<Note,"id"|"updatedAt"|"files"> & {id?:string; updatedAt?:string; files:LibraryRef[]};
const categories = ["Careless","Calculation","Understanding","Knowledge","Method"];
const suggestions:Record<string,string> = {careless:"Careless",execution:"Calculation",structural:"Understanding",cue:"Knowledge",discrimination:"Method"};
const empty:Draft = {task:"",correction:"",causes:[],files:[]};

export function ErrorNotebook({initial,origins,suggestion}:{
	initial:Note[]; origins:{id:string;label:string;technical:string|null}[];
	suggestion?:{evidenceId:string;task:string;correction:string;technical:string|null};
}) {
	const router = useRouter();
	const [notes,setNotes] = useState(initial);
	const [draft,setDraft] = useState<Draft>(()=> {
		const cause = suggestion?.technical && suggestions[suggestion.technical];
		return suggestion ? {...empty,...suggestion,causes:cause ? [cause] : []} : empty;
	});
	const [custom,setCustom] = useState("");
	const [uploading,setUploading] = useState(false);
	const [busy,setBusy] = useState(false);
	const [error,setError] = useState("");
	const [retry,setRetry] = useState("");
	const [details,setDetails] = useState(!!suggestion);
	function reset() {
		setDraft(empty);
		setCustom("");
		setDetails(false);
		if(suggestion) router.replace("/progress/errors");
	}
	async function similar(note:Note) {
		setBusy(true);
		setError("");
		try {
			const res=await fetch("/api/chats",{method:"POST",headers:{"Content-Type":"application/json"},
				body:JSON.stringify({title:"Similar exercise",kind:"practice"})});
			if(!res.ok) throw new Error();
			const {id}=await res.json();
			stashOpeningPrompt(id,"Create one new exercise testing the same skill as this task. Change the details and wait for my answer. Task text:\n"+note.task);
			router.push("/chat/"+id);
		} catch {setError("Could not start practice.");}
		finally {setBusy(false);}
	}
	return <section className="space-y-4">
		<h2 className="text-xl font-semibold">My errors</h2>
		<form className="rounded-xl border p-4" onSubmit={async event=>{
			event.preventDefault();
			setBusy(true);
			setError("");
			try {
				const causes = [...new Set([...draft.causes,custom.trim()].filter(Boolean))];
				const res = await fetch("/api/progress/errors",{method:"POST",headers:{"Content-Type":"application/json"},
					body:JSON.stringify({...draft,id:draft.id ?? randomUuid(),causes,fileIds:draft.files.map(f=>f.id),files:undefined})});
				const note=await res.json();
				if(!res.ok) throw new Error(note.error);
				setNotes([note,...notes.filter(n=>n.id!==note.id)]);
				reset();
			} catch(e) {setError(e instanceof Error ? e.message : "Could not save error.");}
			finally {setBusy(false);}
		}}>
			<fieldset disabled={busy || uploading} className="min-w-0 space-y-3">
				<label className="block">Task or quick note
					<textarea required maxLength={30000} className="mt-1 block w-full rounded-lg border p-2" value={draft.task} onChange={e=>setDraft({...draft,task:e.target.value})}/>
				</label>
				<details open={details} onToggle={e=>setDetails(e.currentTarget.open)}>
					<summary className="cursor-pointer py-3">Causes, correction and files</summary>
					{draft.evidenceId && <p>Review the suggested correction and causes before saving.</p>}
					<div className="flex flex-wrap gap-3">
						{[...new Set([...categories,...draft.causes])].map(c=><label key={c} className="flex min-h-11 items-center gap-2">
							<input type="checkbox" checked={draft.causes.includes(c)} onChange={e=>setDraft({...draft,causes:e.target.checked ? [...draft.causes,c] : draft.causes.filter(v=>v!==c)})}/>{c}
						</label>)}
					</div>
					<input aria-label="Custom cause" placeholder="Custom cause" maxLength={120} className="min-h-11 w-full rounded-lg border px-2" value={custom} onChange={e=>setCustom(e.target.value)}/>
					<button type="button" className="min-h-11 underline" disabled={!custom.trim()} onClick={()=>{setDraft({...draft, causes:[...new Set([...draft.causes,custom.trim()])]});setCustom("");}}>Add cause</button>
					<label className="block">Correction<textarea maxLength={30000} className="mb-3 block w-full rounded-lg border p-2" value={draft.correction} onChange={e=>setDraft({...draft,correction:e.target.value})}/></label>
					<ExamMaterialPicker errorNote refs={draft.files} setRefs={files=>setDraft(prev=>({
						...prev,files,task:prev.task || files[0]?.labelSnapshot || "",
					}))} disabled={uploading || busy} attachments={[]} setAttachments={()=>{}} onUploading={setUploading}/>
				</details>
				<button className="mr-3 min-h-11 rounded-lg bg-primary px-4 text-primary-foreground">{draft.id ? "Save changes" : "Save error"}</button>
				<button type="button" className="min-h-11 underline" onClick={reset}>Clear</button>
			</fieldset>
		</form>
		{error && <p role="alert">{error}</p>}
		{notes.map(n=>{
			const origin=origins.find(o=>o.id===n.evidenceId);
			return <article key={n.id} className="space-y-2 break-words rounded-xl border p-4">
				{origin && <EvidenceLink id={origin.id}>{origin.label} · Technical classification · {origin.technical || "None"}</EvidenceLink>}
				<p className="whitespace-pre-wrap font-medium">{n.task}</p>
				<p>{n.causes.join(" · ")}</p>
				{n.files.map(f=><a key={f.id} className="block py-2 underline" target="_blank" rel="noreferrer" href={"/api/library/"+encodeURIComponent(f.id)+"/content?preview=1"}>{f.labelSnapshot}</a>)}
				<div className="flex flex-wrap gap-4 [&>button]:min-h-11 [&>button]:underline">
					<button disabled={busy || uploading} onClick={()=>{setDraft(n);setCustom("");setDetails(true);document.querySelector<HTMLTextAreaElement>("form textarea")?.focus();}}>Edit error</button>
					<button onClick={()=>setRetry(retry===n.id ? "" : n.id)}>Retry original</button>
					<button disabled={busy} onClick={()=>void similar(n)}>Similar exercise with tutor</button>
				</div>
				{retry===n.id && <textarea aria-label="Try the task again" className="w-full rounded-lg border p-2" placeholder="Write your answer, then compare with your correction."/>}
				{n.correction && <details key={String(retry===n.id)}><summary className="cursor-pointer py-3">Show correction</summary><p className="whitespace-pre-wrap">{n.correction}</p></details>}
			</article>;
		})}
	</section>;
}
