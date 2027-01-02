"use client";

import {createContext,useContext,useState,type ReactNode} from "react";
import {usePathname,useRouter} from "next/navigation";
import {parseTimeBudget,planReview,randomUuid,reviewPrompt,reviewTypes,skipReviewStep,type TimeBudget,type ReviewPool,type ReviewStep,type ReviewType} from "@/src/core";
import {stashOpeningPrompt,OPENING_PROMPT_FAILURE} from "./opening-prompt";
import {Button} from "./ui/button";

async function openStep(step:ReviewStep) {
	const t=step.topic;
	if(!t) {
		const token=randomUuid();
		sessionStorage.setItem("lh.mixedReview.cards",JSON.stringify({token,ids:step.cardIds}));
		return "/plugins/flashcards/library?review=due&selection="+token;
	}
	const title=t.subject+" · "+t.title;
	const openingPrompt=reviewPrompt(t,step.kind);
	const mode="blind_retest";
	const {competencyIds,hiddenWatchpointIds}=t;
	const res=await fetch(t.goalId?"/api/goals/"+encodeURIComponent(t.goalId)+"/sessions":"/api/chats",{
		method:"POST",headers:{"Content-Type":"application/json"},
		body:JSON.stringify(t.goalId ? {title,mode,nodeId:t.nodeId,competencyIds,hiddenWatchpointIds,openingPrompt} :
			{title,kind:"practice",learningContext:{subject:t.subject,topic:t.title,sessionIntent:mode,competencyIds,hiddenWatchpointIds}}),
	});
	const data=await res.json();
	if(!res.ok) throw new Error(data.error || "Could not start this exercise.");
	const id=data.chatId ?? data.id;
	if(!id || !stashOpeningPrompt(id,data.openingPrompt ?? openingPrompt)) throw new Error(OPENING_PROMPT_FAILURE);
	return "/chat/"+id;
}

type Round={steps:ReviewStep[];index:number;path:string};
const ReviewContext=createContext<{start:(steps:ReviewStep[])=>void;busy:boolean;error:string}|null>(null);

export function useReviewHost() {
	return useContext(ReviewContext);
}

export function ReviewHost({children}:{children:ReactNode}) {
	const router=useRouter();
	const path=usePathname();
	const [round,setRound]=useState<Round>();
	const [busy,setBusy]=useState(false);
	const [error,setError]=useState("");
	async function go(steps:ReviewStep[],index:number) {
		if(busy) return;
		setError("");
		if(index>=steps.length) {
			setRound(undefined);
			router.push("/dashboard");
			return;
		}
		setBusy(true);
		try {
			const href=await openStep(steps[index]!);
			setRound({steps,index,path:href.split("?")[0]!});
			router.push(href);
		} catch(e) {setError(e instanceof Error?e.message:"Could not start this exercise.");}
		finally {setBusy(false);}
	}
	const active=round?.path===path ? round : undefined;
	return <ReviewContext.Provider value={{start:steps=>void go(steps,0),busy,error}}>
		<div className={active?"flex min-h-0 min-w-0 flex-1 flex-col":"contents"}>
			{active && <nav aria-label="Mixed review" className="flex flex-wrap items-center gap-x-3 border-b bg-background px-3 text-sm">
				<span className="mr-auto">{active.index+1} / {active.steps.length} · {active.steps[active.index]!.kind}</span>
				<Button className="min-h-11" variant="ghost" disabled={busy} onClick={()=>{setRound(undefined);setError("");}}>End review</Button>
				{active.index+1<active.steps.length && <Button className="min-h-11" variant="outline" disabled={busy}
					onClick={()=>void go(skipReviewStep(active.steps,active.index),active.index+1)}>Skip</Button>}
				<Button className="min-h-11" disabled={busy} onClick={()=>void go(active.steps,active.index+1)}>
					{active.index+1===active.steps.length?"Finish":"Next"}</Button>
				{error && <p role="alert">{error}</p>}
			</nav>}
			{children}
		</div>
	</ReviewContext.Provider>;
}

export function MixedReview({pool,budget,defaultTypes}:{pool:ReviewPool;budget:TimeBudget;defaultTypes?:readonly ReviewType[]}) {
	const host=useContext(ReviewContext);
	const [time,setTime]=useState(String(budget));
	const [subject,setSubject]=useState("");
	const [goalId,setGoalId]=useState("");
	const [types,setTypes]=useState<readonly ReviewType[]>(()=>(defaultTypes?.length ? defaultTypes : reviewTypes));
	if(!host || (!pool.topics.length&&!pool.cards.length)) return null;
	const goals=new Map(pool.cardGoals.map(g=>[g.id,{title:g.title,subject:g.subject}]));
	for(const t of pool.topics) if(t.goalId) goals.set(t.goalId,{title:t.goalTitle ?? t.title,subject:t.subject});
	const subjects=new Set([...pool.topics,...pool.cardGoals].map(t=>t.subject));
	const minutes=parseTimeBudget(time);
	const steps=minutes?planReview(pool,minutes,{subject,goalId,types}):[];
	return <section className="space-y-2 border-b py-4">
		<h3 className="font-semibold">Mixed review</h3>
		<p className="text-sm text-muted-foreground" aria-live="polite">{steps.length?
			steps.map(s=>s.kind).join(" → ")+" · "+steps.reduce((n,s)=>n+s.minutes,0)+" min":
			"Choose at least 5 minutes and an available activity."}</p>
		<div className="flex flex-wrap items-start gap-3">
			<Button className="min-h-11" disabled={host.busy||!steps.length} onClick={()=>host.start(steps)}>Start mixed review</Button>
			<details className="min-w-0 grow">
				<summary className="cursor-pointer py-3 text-sm underline">Customize</summary>
				<div className="grid gap-2 text-sm [&_select]:min-h-11 [&_select]:max-w-full [&_select]:rounded-md [&_select]:border [&_select]:bg-background">
					<label>Minutes <input className="min-h-11 w-24 rounded-md border px-2" type="number" min={5} max={1440}
						disabled={time==="unlimited"} value={time==="unlimited"?"":time} onChange={e=>setTime(e.target.value)}/></label>
					<label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={time==="unlimited"} onChange={e=>setTime(e.target.checked?"unlimited":String(budget==="unlimited"?25:budget))}/>No time limit</label>
					<select aria-label="Review subject" value={subject} onChange={e=>{setSubject(e.target.value);setGoalId("");}}>
						<option value="">All subjects</option>{[...subjects].map(s=><option key={s}>{s}</option>)}</select>
					<select aria-label="Review goal" value={goalId} onChange={e=>setGoalId(e.target.value)}>
						<option value="">All goals</option>{[...goals].filter(([,g])=>!subject||g.subject===subject).map(([id,g])=><option value={id} key={id}>{g.title}</option>)}</select>
					<div className="flex flex-wrap gap-x-4">{reviewTypes.map(k=><label key={k} className="flex min-h-11 items-center gap-2">
						<input type="checkbox" checked={types.includes(k)} onChange={e=>setTypes(e.target.checked?[...types,k]:types.filter(v=>v!==k))}/>{k}</label>)}</div>
					{(subject||goalId)&&<p>Only cards linked to matching goals are included.</p>}
				</div>
			</details>
		</div>
		{host.error && <p role="alert">{host.error}</p>}
	</section>;
}

export function ReviewList({pool}:{pool:ReviewPool}) {
	const host=useContext(ReviewContext);
	const steps=[...planReview({...pool,cards:[]},"unlimited"),...planReview(pool,"unlimited",{types:["Cards"]})];
	if(!steps.length||!host) return null;
	return <section><h2 className="text-xl font-semibold">Recommended reviews</h2>
		<ul className="divide-y">{steps.map(step=><li key={step.topic?.competencyIds[0] ?? "cards"} className="flex items-center gap-3 py-3">
			<div className="min-w-0 flex-1 break-words"><p className="font-medium">{step.topic?step.topic.subject+" · "+step.topic.title:"Due cards"}</p>
				<p className="text-sm text-muted-foreground">{step.kind} · {step.minutes} min · {step.topic?.reason ?? "Ready on your card schedule."}</p></div>
			<Button variant="outline" className="min-h-11" disabled={host.busy} onClick={()=>host.start([step])}>Start</Button>
		</li>)}</ul>{host.error && <p role="alert">{host.error}</p>}</section>;
}
