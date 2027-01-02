"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { randomUuid, type errorRecovery, type LibraryRef, type ErrorNote as Note } from "@/src/core";
import { ExamMaterialPicker } from "./library/exam-material-picker";
import { stashOpeningPrompt } from "./opening-prompt";
import { uploadAttachmentFile } from "./attachment-staging";
import { EvidenceLink } from "./evidence-link";

type Draft = Omit<Note,"id"|"updatedAt"|"files"> & {id?:string; updatedAt?:string; files:LibraryRef[]};
const categories = ["Careless","Calculation","Understanding","Knowledge","Method"];
const suggestions:Record<string,string> = {careless:"Careless",execution:"Calculation",structural:"Understanding",cue:"Knowledge",discrimination:"Method"};
const empty:Draft = {task:"",correction:"",causes:[],files:[]};

function taskText(note:Note) {
	return note.files.some(file=>file.labelSnapshot===note.task) ? "" : note.task;
}

type Recovery = ReturnType<typeof errorRecovery>;

export function RecoveryStatus({recovery}:{recovery:Recovery}) {
	if (!recovery) return null;
	const {proofs,gapHours}=recovery;
	return <div className="mt-2 border-l-2 border-primary pl-3 text-sm">
		<p className="font-medium">{proofs.length === 2 ? "Overcome" :
			proofs.length ? "Solved independently · confirmation pending" : "Still open"}</p>
		{proofs.length === 1 && <p>Confirm with another independent solution at least {gapHours} hours after the first.</p>}
		<div className="flex flex-wrap gap-x-4">{proofs.map(({id,at},index)=>
			<EvidenceLink key={id} id={id}>{index ? "Confirmed" : "First solution"} · {at.slice(0,10)}</EvidenceLink>)}</div>
	</div>;
}

export function ErrorNotebook({initial,origins,suggestion}:{
	initial:Note[]; origins:{id:string;label:string;technical:string|null;recovery?:Recovery}[];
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
	const [selection,setSelection] = useState<{noteId:string; ids:string[]}>({noteId:"",ids:[]});
	const [details,setDetails] = useState(!!suggestion);
	function reset() {
		setSelection({noteId:"",ids:[]});
		setDraft(empty);
		setCustom("");
		setDetails(false);
		if(suggestion) router.replace("/progress/errors");
	}
	async function similar(note:Note) {
		const files = note.files.filter(file=>selection.noteId===note.id && selection.ids.includes(file.id));
		const text = taskText(note);
		if (!files.length && !text) return;
		setSelection({noteId:"",ids:[]});
		setBusy(true);
		setError("");
		try {
			const attachments = [];
			for (const file of files) {
				const response = await fetch("/api/library/"+encodeURIComponent(file.id)+"/content?download=1",{cache:"no-store"});
				if (!response.ok) throw new Error("File unavailable. Check your library.");
				const blob = await response.blob();
				const name = file.labelSnapshot?.split("/").at(-1) || "attachment";
				attachments.push(await uploadAttachmentFile(new File([blob],name,{type:blob.type})));
			}
			const res=await fetch("/api/chats",{method:"POST",headers:{"Content-Type":"application/json"},
				body:JSON.stringify({title:"Similar exercise",kind:"practice"})});
			if(!res.ok) throw new Error("Could not start practice.");
			const {id}=await res.json();
			const prompt = "Create one new exercise testing the same skill as the supplied task. Change the details and wait for my answer."
				+ (attachments.length ? " Use the attached task materials." : "") + (text ? "\nTask text:\n"+text : "");
			if (!stashOpeningPrompt(id,prompt,false,attachments)) throw new Error("Could not transfer the task to practice.");
			router.push("/chat/"+id);
		} catch (error) {setError(error instanceof Error ? error.message : "Could not start practice.");}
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
					body:JSON.stringify({...draft,task:draft.task.trim() || draft.files[0]?.labelSnapshot,
						id:draft.id ?? randomUuid(),causes,fileIds:draft.files.map(f=>f.id),files:undefined})});
				const note=await res.json();
				if(!res.ok) throw new Error(note.error);
				setNotes([note,...notes.filter(n=>n.id!==note.id)]);
				reset();
				router.refresh();
			} catch(e) {setError(e instanceof Error ? e.message : "Could not save error.");}
			finally {setBusy(false);}
		}}>
			<fieldset disabled={busy || uploading} className="min-w-0 space-y-3">
				<label className="block">Task or quick note
					<textarea required={!draft.files.length} maxLength={30000} className="mt-1 block w-full rounded-lg border p-2" value={draft.task} onChange={e=>setDraft({...draft,task:e.target.value})}/>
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
					<ExamMaterialPicker errorNote refs={draft.files} setRefs={files=>setDraft(prev=>({...prev,files}))}
						disabled={uploading || busy} attachments={[]} setAttachments={()=>{}} onUploading={setUploading}/>
				</details>
				<button className="mr-3 min-h-11 rounded-lg bg-primary px-4 text-primary-foreground">{draft.id ? "Save changes" : "Save error"}</button>
				<button type="button" className="min-h-11 underline" onClick={reset}>Clear</button>
			</fieldset>
		</form>
		{error && <p role="alert">{error}</p>}
		{notes.map(n=>{
			const origin=origins.find(o=>o.id===n.evidenceId);
			const selected = selection.noteId===n.id ? selection.ids : [];
			return <article key={n.id} id={"error-note-" + n.id} className="space-y-2 break-words rounded-xl border p-4">
				{origin && <EvidenceLink id={origin.id}>{origin.label} · Technical classification · {origin.technical || "None"}</EvidenceLink>}
				<p className="whitespace-pre-wrap font-medium">{n.task}</p>
				<RecoveryStatus recovery={origin?.recovery}/>
				<p>{n.causes.join(" · ")}</p>
				{n.files.map(f=><a key={f.id} className="block py-2 underline" target="_blank" rel="noreferrer" href={"/api/library/"+encodeURIComponent(f.id)+"/content?preview=1"}>{f.labelSnapshot}</a>)}
				{n.files.length>0 && <fieldset disabled={busy}>
					<legend className="text-sm">Share with the tutor for this exercise only{!taskText(n) && " · select a task file to start"}</legend>
					{n.files.map(file=><label key={file.id} className="flex min-h-11 items-center gap-2">
						<input type="checkbox" checked={selected.includes(file.id)} onChange={event=>setSelection({
							noteId:n.id,ids:event.target.checked ? [...selected,file.id] : selected.filter(id=>id!==file.id),
						})}/>{file.labelSnapshot}
					</label>)}
				</fieldset>}
				<div className="flex flex-wrap gap-4 [&>button]:min-h-11 [&>button]:underline">
					<button disabled={busy || uploading} onClick={()=>{setDraft({...n,task:taskText(n)});setCustom("");setDetails(true);document.querySelector<HTMLTextAreaElement>("form textarea")?.focus();}}>Edit error</button>
					<button onClick={()=>setRetry(retry===n.id ? "" : n.id)}>Retry original</button>
					<button disabled={busy || (!taskText(n) && !selected.length)} onClick={()=>void similar(n)}>Similar exercise with tutor</button>
				</div>
				{retry===n.id && <textarea aria-label="Try the task again" className="w-full rounded-lg border p-2" placeholder="Write your answer, then compare with your correction."/>}
				{n.correction && <details key={String(retry===n.id)}><summary className="cursor-pointer py-3">Show correction</summary><p className="whitespace-pre-wrap">{n.correction}</p></details>}
			</article>;
		})}
	</section>;
}
