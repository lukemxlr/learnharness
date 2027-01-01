import { test, expect } from "@playwright/test";
import { prepareStack, loginBrowser } from "../helpers/e2e-session.mjs";
import fs from "node:fs";
import path from "node:path";
import { activate } from "../../../plugins/flashcards/src/backend.cjs";

test("E05: Next opens the due card without rating it",async({page})=>{
	test.setTimeout(150000);
	const stack=await prepareStack();
	try {
		const dir=stack.ctrl.dataDir;
		const dataDirectory=path.join(dir,"core-plugin-data","flashcards");
		fs.mkdirSync(dataDirectory,{recursive:true});
		fs.writeFileSync(path.join(dir,"plugins-state.json"),JSON.stringify({version:1,enabled:{flashcards:true}}));
		const ops=new Map();
		activate({dataDirectory,signal:new AbortController().signal,cleanup(){},events:{emit(){}},
			workers:{register(){},list:()=>[]},learning:{graph:()=>({propositions:[],chains:[]})},
			handle:(name,fn)=>ops.set(name,fn)});
		const deckId=ops.get("create-deck")({name:"Physics"}).decks[0].id;
		ops.get("create-card")({deckId,name:"Speed",question:"Speed formula?",answer:"Distance over time",requestId:"seed"});
		const file=path.join(dataDirectory,"flashcards.json");
		const cards=JSON.parse(fs.readFileSync(file,"utf8"));
		const card=Object.values(cards.propositions)[0];
		Object.assign(card.schedule,{state:1,due:Date.now()-60000});
		for(let i=1;i<400;i++){
			const id="manual_"+crypto.randomUUID();
			cards.propositions[id]={...card,id,cues:card.cues.map(c=>({...c,id:crypto.randomUUID()}))};
			cards.decks[0].propositionIds.push(id);
		}
		fs.writeFileSync(file,JSON.stringify(cards));
		const learner=path.join(dir,"learner");
		fs.mkdirSync(learner,{recursive:true});
		const at="2026-03-04T12:00:00Z";
		const skill={id:"speed",title:"Speed",topic:"Speed",subject:"Physics",aliases:[],goalIds:[],roadmapNodeIds:[],createdAt:at,updatedAt:at};
		fs.writeFileSync(path.join(learner,"competencies.json"),JSON.stringify([skill]));
		fs.writeFileSync(path.join(learner,"evidence.jsonl"),JSON.stringify({id:"proof",dedupeKey:"proof",at,sourceKind:"practice",
			subject:"Physics",topic:"Speed",competencyIds:["speed"],questionMode:"composition",promptSummary:"Speed",
			original:{outcome:"solved",rung:"R0",missClass:null,verdict:"Correct",gradingMethod:"ai_assessment"},adjustments:[]})+"\n");
		await stack.ctrl.start();
		await loginBrowser(page,stack.baseUrl);
		await page.goto(stack.baseUrl+"/dashboard");
		await page.getByRole("tab",{name:"Suggestions"}).click();
		await page.getByText("Customize",{exact:true}).click();
		await page.getByLabel("No time limit",{exact:true}).check();
		await page.getByRole("button",{name:"Start mixed review"}).click();
		const bar=page.getByRole("navigation",{name:"Mixed review"});
		await expect(bar).toContainText("1 / 2");
		await bar.getByRole("button",{name:"Next",exact:true}).click();
		await expect(page).toHaveURL(/flashcards\/library\?review=due/);
		expect(page.url().length).toBeLessThan(512);
		expect(await page.evaluate(()=>JSON.parse(sessionStorage.getItem("lh.mixedReview.cards")).ids.length)).toBe(400);
		await expect(page.getByText("Speed formula?",{exact:true}).first()).toBeVisible();
		await expect(page.getByRole("button",{name:/Reveal answer/}).first()).toBeVisible();
		expect(JSON.parse(fs.readFileSync(file,"utf8")).propositions[card.id].schedule).toEqual(card.schedule);
	} finally {await stack.cleanup();}
});

test("E05: cross-subject start, skip, finish and single review without cards",async({page})=>{
	test.setTimeout(180000);
	const stack=await prepareStack();
	try {
		const dir=path.join(stack.ctrl.dataDir,"learner");
		fs.mkdirSync(dir,{recursive:true});
		const at="2026-03-04T12:00:00Z";
		const skills=["Physics","History"].map((subject,i)=>({
			id:"skill"+i,title:"Topic "+i,topic:"Topic "+i,subject,aliases:[],goalIds:[],roadmapNodeIds:[],createdAt:at,updatedAt:at,
		}));
		fs.writeFileSync(path.join(dir,"competencies.json"),JSON.stringify(skills));
		fs.writeFileSync(path.join(dir,"evidence.jsonl"),skills.map(c=>JSON.stringify({
			id:"proof"+c.id,dedupeKey:"proof"+c.id,at,sourceKind:"practice",subject:c.subject,topic:c.title,
			competencyIds:[c.id],questionMode:"composition",promptSummary:"Apply the concept",
			original:{outcome:"solved",rung:"R0",missClass:null,verdict:"Correct",gradingMethod:"ai_assessment"},adjustments:[],
		})).join("\n")+"\n");
		fs.writeFileSync(path.join(stack.ctrl.dataDir,"plugins-state.json"),JSON.stringify({version:1,enabled:{flashcards:false}}));
		await stack.ctrl.start();
		await loginBrowser(page,stack.baseUrl);
		await page.goto(stack.baseUrl+"/dashboard");
		await page.getByTestId("budget-10").click();
		await page.getByRole("tab",{name:"Suggestions"}).click();
		const panel=page.getByRole("tabpanel");
		await expect(panel).toContainText("Understanding → Application");
		const subjects=[];
		page.on("request",r=>{
			if(r.method()==="POST"&&r.url().endsWith("/api/chats")) subjects.push(r.postDataJSON().learningContext.subject);
		});
		await panel.getByRole("button",{name:"Start mixed review"}).click();
		const bar=page.getByRole("navigation",{name:"Mixed review"});
		await expect(bar).toContainText("1 / 2");
		const url=page.url();
		await bar.getByRole("button",{name:"Skip"}).click();
		await expect(bar).toContainText("2 / 2");
		expect(page.url()).not.toBe(url);
		expect(subjects.sort()).toEqual(["History","Physics"]);
		await bar.getByRole("button",{name:"Finish"}).click();
		await expect(bar).toHaveCount(0);
		await expect(page).toHaveURL(stack.baseUrl+"/dashboard");
		await page.getByRole("tab",{name:"Suggestions"}).click();
		await panel.getByText("Customize",{exact:true}).click();
		await panel.getByLabel("Review subject").selectOption("History");
		await panel.getByRole("button",{name:"Start mixed review"}).click();
		await expect(bar).toContainText("1 / 1");
		expect(subjects.at(-1)).toBe("History");
		await page.goto(stack.baseUrl+"/progress");
		const list=page.locator("section").filter({has:page.getByRole("heading",{name:"Recommended reviews"})}).last();
		await list.getByRole("button",{name:"Start",exact:true}).first().click();
		await expect(bar).toContainText("1 / 1");
	} finally {await stack.cleanup();}
});
