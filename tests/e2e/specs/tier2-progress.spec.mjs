import { test, expect } from "@playwright/test";
import { bootStack, loginBrowser, prepareStack } from "../helpers/e2e-session.mjs";
import fs from "node:fs";
import path from "node:path";

test("E04 derives confirmation from legacy evidence independently of tracking",async ({page})=>{
	const stack=await prepareStack({seedProfile:false});
	try {
		const dir=path.join(stack.ctrl.dataDir,"learner");
		fs.mkdirSync(dir,{recursive:true});
		const createdAt="2026-02-01T10:00:00Z";
		const rows=["Hidden","Pending","Confirmed"].map((title,i)=>({
			id:"wp"+i,subject:"Math",topic:title,title,pattern:"Fractions",competencyIds:["c"+i],
			status:i?"resolved":"dismissed",createdAt,updatedAt:createdAt,evidenceIds:[],source:"manual",missClass:"execution",
		}));
		fs.writeFileSync(path.join(dir,"watchpoints.json"),JSON.stringify(rows));
		const proofs=rows.flatMap((row,i)=>Array.from({length:i},(_,j)=>({
			id:row.id+j,dedupeKey:row.id+j,subject:row.subject,topic:row.topic,competencyIds:row.competencyIds,
			at:"2026-02-0"+(j+2)+"T10:00:00Z",sourceKind:"practice",questionMode:"composition",
			promptSummary:"Reduce a fraction",adjustments:[],
			original:{outcome:"solved",rung:"R0",missClass:null,verdict:"Correct",gradingMethod:"ai_assessment"},
		})));
		fs.writeFileSync(path.join(dir,"evidence.jsonl"),proofs.map(e=>JSON.stringify(e)).join("\n")+"\n");
		await stack.ctrl.start();
		await loginBrowser(page,stack.baseUrl);
		await page.goto(stack.baseUrl+"/progress/errors");
		const card=name=>page.locator("article").filter({has:page.getByRole("heading",{name,exact:true})});
		await expect(card("Hidden")).toContainText("Still open");
		await expect(card("Pending")).toContainText("confirmation pending");
		await expect(card("Confirmed")).toContainText("Overcome");
		await expect(card("Confirmed").getByRole("link",{name:/Confirmed/})).toHaveAttribute("href",/entry=wp21#evidence-wp21/);
	} finally { await stack.cleanup(); }
});

test("E01–E03 progress, filtered learning time, requirements and error notes", async ({page}) => {
	test.setTimeout(240000);
	const stack = await bootStack({seedProfile:false});
	try {
		await loginBrowser(page,stack.baseUrl);
		await page.addInitScript(()=>Object.defineProperty(crypto,"randomUUID",{value:undefined}));
		const endpoint = stack.baseUrl + "/api/goals";
		const response = await page.request.post(endpoint,{data:{kind:"learning_goal",title:"Fractions",subject:"Math",topics:["Denominators"]}});
		expect(response.status()).toBe(201);
		const {goal} = await response.json();
		const log = await page.request.post(stack.baseUrl + "/api/daily-goal",{data:{action:"addExternal",goalId:goal.id,minutes:25}});
		expect(log.ok()).toBeTruthy();
		await page.goto(stack.baseUrl + "/progress");
		const button = name=>page.getByRole("button",{name,exact:true});
		await expect(page.getByText("25 min of learning")).toBeVisible();
		await page.getByText("Edit requirements").click();
		await button("Add requirement").click();
		await page.getByLabel("Weight",{exact:true}).fill("4");
		await button("Save requirements").click();
		await expect(page.getByText(/0 \/ 4 points/)).toBeVisible();
		await page.getByRole("link",{name:"Time & activity"}).click();
		await button("Week").click();
		await page.getByLabel("Activity type",{exact:true}).selectOption("external");
		await page.getByLabel("Learning goal",{exact:true}).first().selectOption(goal.id);
		await expect(page.getByText(/External 25 min/)).toBeVisible();
		const dates = page.locator("form").filter({has:button("Apply dates")}).locator('input[type="date"]');
		await expect(dates).toHaveCount(2);
		await dates.first().fill("2024-02-29");
		await dates.last().fill("2024-02-29");
		await button("Apply dates").click();
		await expect(page.getByText(/External 0 min/)).toBeVisible();
		await button("Month").click();
		await expect(page.getByText(/External 25 min/)).toBeVisible();
		await page.getByLabel("Activity type",{exact:true}).selectOption("timer");
		await expect(page.getByText(/External 0 min/)).toBeVisible();
		await page.getByRole("link",{name:"Errors",exact:true}).click();
		await page.getByLabel("Task or quick note").fill("Reduce 6/8");
		await page.getByText("Causes, correction and files").click();
		await page.getByLabel("Calculation",{exact:true}).check();
		await page.getByLabel("Custom cause").fill("Skipped step");
		await page.getByLabel("Correction",{exact:true}).fill("Divide both by two");
		await page.getByLabel("Upload photo or document").setInputFiles({name:"notes.txt",mimeType:"text/plain",buffer:Buffer.from("Fractions")});
		await button("Save error").click();
		await expect(page.getByText("Calculation · Skipped step")).toBeVisible();
		await page.reload();
		await expect(page.getByRole("link",{name:/notes.txt/})).toBeVisible();
		await button("Retry original").click();
		await page.getByLabel("Try the task again").fill("3/4");
		await page.getByText("Show correction").click();
		await expect(page.getByText("Divide both by two")).toBeVisible();
		await page.getByText("Causes, correction and files").click();
		const bytes = Buffer.from("Only selected task 8731");
		await page.getByLabel("Upload photo or document").setInputFiles([
			{name:"problem.txt",mimeType:"text/plain",buffer:bytes},
			{name:"private.txt",mimeType:"text/plain",buffer:Buffer.from("Do not include")},
		]);
		await expect(page.getByRole("button",{name:"From Library (2)"})).toBeVisible();
		await button("Save error").click();
		const card=page.locator("article").filter({hasText:"problem.txt"});
		const similar=card.getByRole("button",{name:"Similar exercise with tutor"});
		await expect(similar).toBeDisabled();
		await card.getByRole("button",{name:"Edit error"}).click();
		await button("From Library (2)").click();
		await page.getByRole("button",{name:"Error notes"}).click();
		await page.getByRole("checkbox",{name:"problem.txt",exact:true}).uncheck();
		await button("Use selection (1)").click();
		await page.getByLabel("Upload photo or document").setInputFiles({name:"replacement.txt",mimeType:"text/plain",buffer:bytes});
		await expect(button("From Library (2)")).toBeVisible();
		await button("Save changes").click();
		await page.reload();
		const replaced=page.locator("article").filter({hasText:"replacement.txt"});
		await expect(replaced.getByRole("button",{name:"Similar exercise with tutor"})).toBeDisabled();
		await expect(replaced).not.toContainText("problem.txt");
		await replaced.getByRole("checkbox",{name:/replacement.txt/}).check();
		await page.evaluate(()=>{
			const save=Storage.prototype.setItem;
			Storage.prototype.setItem=function(key,value){
				if(key.startsWith("lh.openingPrompt.")) save.call(this,"testOpening",value);
				return save.call(this,key,value);
			};
		});
		const uploads=[];
		page.on("request",req=>{if(req.url().endsWith("/api/attachments") && req.method()==="POST") uploads.push(req.url());});
		await replaced.getByRole("button",{name:"Similar exercise with tutor"}).click();
		await expect(page).toHaveURL(/\/chat\//);
		const opening=await page.evaluate(()=>JSON.parse(sessionStorage.getItem("testOpening")));
		expect(uploads).toHaveLength(1);
		expect(opening.attachments).toHaveLength(1);
		const uploaded=await page.request.get(stack.baseUrl+"/api/attachments/"+opening.attachments[0].id);
		expect(await uploaded.body()).toEqual(bytes);
		expect(opening.attachments[0].filename).toBe("replacement.txt");
		expect(opening.text).not.toContain("problem.txt");
		expect(opening.text).not.toContain("private.txt");
	} finally { await stack.cleanup(); }
});
