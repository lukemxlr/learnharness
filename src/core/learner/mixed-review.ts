import type {TimeBudget} from "../contracts/activity.ts";
import {detectContentLanguage} from "../language.ts";

export const reviewTypes=["Errors","Understanding","Application","Cards"] as const;
export type ReviewType=typeof reviewTypes[number];
export type ReviewTopic={
	title:string; subject:string; goalId?:string; goalTitle?:string; nodeId?:string;
	competencyIds:string[]; reason:string; error:boolean; hiddenWatchpointIds:string[];
};
export type ReviewPool={
	topics:ReviewTopic[]; cards:string[];
	checksByCard?:Record<string,string[]>;
	cardGoals:{id:string;title:string;subject:string;ids:string[]}[];
};
export type ReviewStep={kind:ReviewType; minutes:number; topic?:ReviewTopic; cardIds?:string[]; checksByCard?:ReviewPool["checksByCard"]};
export type ReviewFilters={subject?:string;goalId?:string;types?:readonly ReviewType[]};

// Five-minute estimates, never a timer or a new scheduling rule.
export function planReview(pool:ReviewPool,budget:TimeBudget,filters:ReviewFilters={}):ReviewStep[] {
	const {subject,goalId,types=reviewTypes}=filters;
	const matches=(s:string,g?:string)=>(!subject||subject===s)&&(!goalId||goalId===g);
	const allowed=new Set(pool.cardGoals.filter(g=>matches(g.subject,g.id)).flatMap(g=>g.ids));
	const cards=types.includes("Cards") ? pool.cards.filter(id=>(!subject&&!goalId)||allowed.has(id)) : [];
	const slots=budget==="unlimited" ? Infinity : Math.floor(budget/5);
	const steps:ReviewStep[]=[];
	const subjects=new Set<string>();
	const seen=new Set<string>();
	const safe=(id:string)=>!Object.hasOwn(pool.checksByCard ?? {},id) ||
		pool.checksByCard![id]!.every(skill=>seen.has(skill));
	const topics=pool.topics.filter(t=>matches(t.subject,t.goalId));
	const modes=reviewTypes.filter(k=>(k==="Understanding"||k==="Application")&&types.includes(k));
	let next=0;
	for(const repeat of [false,true]) {
		for(const topic of topics) {
			if(steps.length>=slots || (steps.length===slots-1 && steps.length>0 && cards.some(safe))) break;
			if(!repeat&&subjects.has(topic.subject)) continue;
			if(topic.competencyIds.some(id=>seen.has(id))) continue;
			const kind=topic.error&&types.includes("Errors") ? "Errors" : modes[next++%modes.length];
			if(!kind) continue;
			steps.push({kind,topic,minutes:5});
			subjects.add(topic.subject);
			for(const id of topic.competencyIds) seen.add(id);
		}
	}
	if(cards.length&&steps.length<slots) {
		const cardIds=cards.filter(safe).slice(0,8*(slots-steps.length));
		if(cardIds.length) steps.push({kind:"Cards",cardIds,checksByCard:pool.checksByCard,minutes:5*Math.ceil(cardIds.length/8)});
	}
	return steps;
}

export function skipReviewStep(steps:ReviewStep[],index:number) {
	const skipped=steps[index]?.topic?.competencyIds ?? [];
	return steps.flatMap(step=>{
		if(!step.cardIds || !step.checksByCard) return [step];
		const cardIds=step.cardIds.filter(id=>!Object.hasOwn(step.checksByCard!,id) ||
			!step.checksByCard![id]!.some(skill=>skipped.includes(skill)));
		return cardIds.length ? [{...step,cardIds,minutes:5*Math.ceil(cardIds.length/8)}] : [];
	});
}

export function reviewPrompt(topic:ReviewTopic,kind:ReviewType) {
	const de=detectContentLanguage([topic.subject,topic.title,topic.goalTitle])==="de";
	const task=kind==="Understanding" ? (de?"Verständnisfrage":"conceptual question") :
		kind==="Errors" ? (de?"neue Anwendungsaufgabe zu einer früheren Schwierigkeit":"fresh application problem targeting a previous difficulty") :
		(de?"neue Anwendungsaufgabe":"fresh application problem");
	return de ? `Stelle mir genau eine ${task} zu „${topic.title}“ (${topic.subject}, ca. 5 Minuten). Keine Hinweise oder Lösung vor meinem Versuch. Bewerte danach meine Antwort und beende die Übung.` :
		`Ask one ${task} about "${topic.title}" (${topic.subject}, about 5 minutes). Give no hints or solution before my attempt. Assess my answer and end the exercise.`;
}
