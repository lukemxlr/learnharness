import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, it } from "node:test";
import type { EvidenceEntry, LearningGoal, RoadmapNode } from "../src/core";
import type { LhMessage } from "../src/core/native-messages.ts";
import { deriveCompetencyState, isIndependentUnassistedProof } from "../src/core/learner/status.ts";
import { practiceProgress } from "../src/core/practice-progress.ts";

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-d07-"));
process.env.LH_DATA_DIR = TEST_ROOT;
process.env.LH_AUTH_FILE = path.join(TEST_ROOT, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(TEST_ROOT);
assert.equal(boot.ok, true, "test profile bootstrap must succeed");

const { stores } = await import("../src/server/stores.ts");
const { recordTurnEvidence } = await import("../src/server/learner-memory.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});
const { POST } = await import("../app/api/goals/[id]/sessions/route.ts");

const { createGoal, getGoalWithReadiness } = await import("../src/server/goals.ts");
const { PUT } = await import("../app/api/goals/[id]/route.ts");
let goal: LearningGoal;
let node: RoadmapNode;
let params: Promise<{id: string}>;
let sequence = 0;
beforeEach(() => {
	goal = createGoal({ kind: "learning_goal", title: "Chemistry", subject: "Chemistry " + ++sequence, topics: ["Ions", "Atoms"] });
	node = goal.nodes[0]!;
	params = Promise.resolve({ id: goal.id });
});
function request(body: object) {
	return new Request("http://localhost/api/goals/" + goal.id, { method: "PUT", body: JSON.stringify(body) });
}

it("saves a personal estimate for planning without granting mastery or accepting foreign topics", async () => {
	const rate = (nodeId: string, level: string | null) => PUT(request({ selfAssessment: { nodeId, level } }), { params });
	assert.equal((await rate("missing", "confident")).status, 400);
	assert.equal((await rate(node.id, "solved")).status, 400);
	assert.equal((await rate(node.id, "confident")).status, 200);
	const saved = getGoalWithReadiness(goal.id)!;
	assert.equal(saved.goal.selfAssessments?.[0]?.level, "confident");
	assert.equal(saved.readiness.dimensions.scopeCoverage.tested, 0);
	assert.equal((await rate(node.id, null)).status, 200);
	assert.equal(getGoalWithReadiness(goal.id)!.goal.selfAssessments?.length, 0);
});

const launch = (nodeId: string) => POST(new Request("http://localhost", {
	method: "POST", body: JSON.stringify({ mode: "blind_retest", priorKnowledgeCheck: true, nodeId }),
}), { params });

function finish(chatId: string, rung: "R0" | "R2", timestamp: number, mode: string | null = "composition") {
	const call = (name: string, args: object) => [
		{ id: name, role: "assistant", stopReason: "toolUse", timestamp, content: [{ type: "toolCall", id: name, name, arguments: args }] },
		{ id: name + "-ack", role: "toolResult", toolCallId: name, toolName: name, isError: false, details: {}, content: [], timestamp },
	];
	stores.chatStore.saveMessages(chatId, [
		...call("problem", { statement: "Identify the ion", modelSolution: "Na+", ...(mode ? { mode } : {}) }),
		{ id: "answer", role: "custom", customType: "practice-thinking", details: { problemCallId: "problem", text: "Na+" }, timestamp },
		...call("conclude", { outcome: "solved", rung, verdict: "Correct" }),
	] as unknown as LhMessage[]);
	recordTurnEvidence(stores.chatStore.getChat(chatId)!);
}

it("keeps spaced R0 recall checks separate from independent application", async () => {
	const skill = stores.learnerStore.listCompetencies().find(c => c.id === node.competencyIds[0]);
	assert.ok(skill);
	const states = [];
	for (const date of ["2026-01-01", "2026-03-01"]) {
		const { chatId } = await (await launch(node.id)).json();
		finish(chatId, "R0", Date.parse(date), "recall");
		const entries = stores.learnerStore.readEvidence().filter(e => e.goalId === goal.id);
		assert.equal(entries.find(e => e.chatId === chatId)?.questionMode, "recall");
		const state = deriveCompetencyState(skill, entries, []);
		assert.equal(state.totalEvidenceCount, states.length + 1);
		states.push(state);
	}
	assert.deepEqual(states.map(s => s.independentProofCount), [0, 0]);
	for (const state of states) {
		assert.notEqual(state.masteryStatus, "provisional_independent");
		assert.notEqual(state.masteryStatus, "consolidated");
		assert.equal(state.masteryStatus, "recall_only");
		assert.equal(state.dueState, "blind_retest_due");
		assert.match(state.explanation, /recall/i);
		assert.doesNotMatch(state.explanation, /with hints|with help|partial support/i);
		assert.match(state.dueReason ?? "", /appl/i);
		assert.doesNotMatch(state.dueReason ?? "", /with hints|with help|partial support/i);
	}
});

it("shows recall in the plan without awarding application or counting hints", async () => {
	const { chatId } = await (await launch(node.id)).json();
	finish(chatId, "R0", Date.parse("2026-03-01"), "recall");
	const { readiness } = getGoalWithReadiness(goal.id)!;
	assert.equal(readiness.statusCounts.recall_only, 1);
	assert.equal(readiness.statusCounts.with_hints, 0);
	assert.equal(readiness.dimensions.independentMastery.provisional, 0);
	const { renderToStaticMarkup } = await import("react-dom/server");
	const { StatusSegmentBar } = await import("../components/exams/status-segment-bar.tsx");
	const html = renderToStaticMarkup(<StatusSegmentBar statusCounts={readiness.statusCounts} showLegend />);
	assert.match(html, /Recalled, application pending/);
	assert.doesNotMatch(html, /With Hints/);

	const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
	const { ServerEventsProvider } = await import("../components/server-events.tsx");
	const { MemoryPage } = await import("../components/memory/memory-page.tsx");
	const { getLearnerMemorySnapshot } = await import("../src/server/learner-memory.ts");
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	const page = renderToStaticMarkup(
		<AppRouterContext.Provider value={router}><ServerEventsProvider>
			<MemoryPage initialSnapshot={getLearnerMemorySnapshot()} />
		</ServerEventsProvider></AppRouterContext.Provider>,
	);
	assert.match(page, /Recalled, application pending/);
	assert.match(page, /Try applying what you recalled/);
	assert.doesNotMatch(page, /Solved with hints before|You solved this with help|Solved with hints or partial support/);
});

it("preserves ordinary practice evidence when legacy problems omit the demand mode", async () => {
	const regular = await POST(new Request("http://localhost", {
		method: "POST", body: JSON.stringify({ mode: "practice", nodeId: node.id }),
	}), { params });
	const { chatId } = await regular.json();
	finish(chatId, "R0", Date.parse("2026-04-01"), null);
	const entry = stores.learnerStore.readEvidence().find(e => e.chatId === chatId);
	assert.ok(entry);
	assert.equal(isIndependentUnassistedProof(entry), true);
});

it("finishes each topic check after one problem and preserves regular practice goals", async () => {
	function progress(chatId: string) {
		const chat = stores.chatStore.getChat(chatId)!;
		const { completed, goal } = practiceProgress(chat.messages, chat.settings?.practice);
		return [completed, goal];
	}
	for (const date of ["2026-01-01", "2026-03-01"]) {
		const { chatId } = await (await launch(node.id)).json();
		assert.deepEqual(progress(chatId), [0, 1]);
		finish(chatId, "R0", Date.parse(date));
		assert.deepEqual(progress(chatId), [1, 1]);
	}
	const regular = await POST(new Request("http://localhost", {
		method: "POST", body: JSON.stringify({ mode: "practice", nodeId: node.id }),
	}), { params });
	const { chatId } = await regular.json();
	finish(chatId, "R0", Date.parse("2026-04-01"));
	assert.deepEqual(progress(chatId), [1, 5]);
});

async function twoChecks() {
	const first = await (await launch(node.id)).json();
	const second = await (await launch(node.id)).json();
	finish(first.chatId, "R2", Date.parse("2026-01-01"));
	finish(second.chatId, "R0", Date.parse("2026-03-01"));
	return { first, second };
}

it("starts distinct short application checks and records real help conditions", async () => {
	assert.equal((await launch("foreign")).status, 400);
	const { first, second } = await twoChecks();
	assert.match(first.openingPrompt, /5 min/i);
	assert.notEqual(first.chatId, second.chatId);
	assert.equal(stores.chatStore.getChat(first.chatId)?.learningContext?.priorKnowledgeCheck, true);
	const entries = stores.learnerStore.readEvidence();
	assert.equal(entries.find(e => e.chatId === first.chatId)?.independence, "assisted");
	const application = entries.find(e => e.chatId === second.chatId);
	assert.ok(application);
	assert.equal(application.questionMode, "composition");
	assert.equal(isIndependentUnassistedProof(application), true);
});

async function linkCard() {
	const folder = path.join(TEST_ROOT, "core-plugin-data", "flashcards");
	fs.mkdirSync(folder, { recursive: true });
	const card = (id: string) => ({ id, cues: [{ id, question: id, answer: "secret", latestRating: 3, lastReviewedAt: Date.parse("2026-04-01") }] });
	fs.writeFileSync(path.join(folder, "flashcards.json"), JSON.stringify({
		version: 1, propositions: { ion: card("ion"), foreign: card("foreign") },
	}));
	const response = await PUT(request({ linkedCardIds: ["ion"] }), { params });
	assert.equal(response.status, 200);
	return response.json();
}

it("shows only linked card recall and never promotes it to application", async () => {
	const saved = await linkCard();
	assert.deepEqual(saved.cardRecall, [{ question: "ion", rating: 3, at: "2026-04-01T00:00:00.000Z" }]);
	assert.equal(saved.readiness.dimensions.scopeCoverage.tested, 0);
});

import React, { act } from "react";
import { parseHTML } from "linkedom";
import { ReadinessPanel } from "../components/exams/readiness-panel.tsx";

it("compares separate checks, allows planning without a test and saves an estimate from Readiness", async () => {
	await twoChecks();
	await linkCard();
	const { window } = parseHTML("<html><body><main></main></body></html>");
	const { document } = window;
	Object.assign(globalThis, { window, document, React, IS_REACT_ACT_ENVIRONMENT: true });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.querySelector("main")!);
	let plan = false;
	let started = "";
	const original = globalThis.fetch;
	globalThis.fetch = async (url, init) => {
		assert.equal(url, "/api/goals/" + goal.id);
		return PUT(new Request("http://localhost" + url, init), { params });
	};
	try {
		const data = getGoalWithReadiness(goal.id)!;
		const entries = stores.learnerStore.readEvidence().filter(e => e.goalId === goal.id);
		const unrelated = { ...entries[0]!, goalId: "foreign", competencyIds: [], at: "2026-09-11T00:00:00Z" };
		const excluded: EvidenceEntry = {
			...entries[1]!, id: "excluded", at: "2026-09-12T00:00:00Z",
			adjustments: [{ id: "exclude", action: "exclude", actor: "learner", reasonCategory: "other", isManualOverride: false, at: "2026-09-13" }],
		};
		const recall: EvidenceEntry = {
			...entries[1]!, id: "recall", questionMode: "recall", at: "2026-08-02T00:00:00Z",
		};
		await act(async () => root.render(<ReadinessPanel goal={data.goal} nodes={data.goal.nodes} readiness={data.readiness}
			onJumpToNode={() => {}} diagnosis={{
				evidence: [...entries, unrelated, excluded, recall], sessions: stores.chatStore.listChats(), cardRecall: data.cardRecall,
				onPlan: () => { plan = true; }, onCheck: id => { started = id; }, onSaved: () => {},
			}} />));
		const button = (text: string) => {
			const el = [...document.querySelectorAll("button")].find(b => b.textContent?.includes(text));
			assert.ok(el, text);
			return el;
		};
		await act(async () => button("Skip to study plan").click());
		assert.ok(plan);
		assert.equal(started, "");
		const content = document.body.textContent!;
		assert.match(content, /Latest check.*Independent application.*2026-03-01.*Previous check.*R2.*2026-01-01/s);
		assert.match(content, /Card recall.*ion.*Good/s);
		assert.match(content, /Recall \/ recognition · solved · R0 · 2026-08-02/);
		assert.doesNotMatch(content, /2026-09-1|secret/);
		await act(async () => button("Repeat check").click());
		assert.equal(started, node.id);
		assert.match(button("Start check").textContent!, /5 min/);
		const select = document.querySelector("select")!;
		Object.defineProperty(select, "value", { value: "unsure", configurable: true });
		await act(async () => { select.dispatchEvent(new window.Event("change", { bubbles: true })); });
		assert.equal(getGoalWithReadiness(goal.id)?.goal.selfAssessments?.[0]?.level, "unsure");
	} finally {
		await act(async () => root.unmount());
		globalThis.fetch = original;
	}
});

it("E02 weights only valid goal proofs and retains previous criteria on recalculation", async () => {
	const save = (criteria: unknown) => PUT(request({ milestones: criteria }), {params});
	const application = {nodeId: node.id, proof:"application", weight:3};
	const recall = {nodeId: node.id, proof:"recall", weight:1};
	for (const change of [{weight:-1},{weight:1.2},{nodeId:"foreign"},{proof:"time"}]) {
		assert.equal((await save([{...application,...change}])).status,400);
	}
	const { milestoneProgress } = await import("../src/core/goals/milestones.ts");
	const check = () => milestoneProgress(getGoalWithReadiness(goal.id)!.goal, stores.learnerStore.readEvidence());
	assert.equal(check().percent,null);
	assert.equal((await save([application,recall])).status,200);
	const { chatId } = await (await launch(node.id)).json();
	finish(chatId,"R0",Date.parse("2026-01-03"));
	assert.equal(check().percent,75);
	assert.equal(check().rows.find(row=>!row.met)?.proof,"recall");
	const { adjustEvidenceEntry } = await import("../src/server/learner-memory.ts");
	const { getProgressActivity } = await import("../src/server/progress.ts");
	const proof = check().rows[0]!.evidenceIds[0]!;
	const range = {from:"2026-01-03",to:"2026-01-03",goalId:goal.id};
	const before = getProgressActivity({...range,kind:"practice"});
	assert.equal(before.summary.practiceSolved,1);
	const filtered = getProgressActivity({...range,kind:"external",subjectFilter:"Other"});
	assert.deepEqual(filtered.masterySeries,before.masterySeries);
	assert.equal(filtered.summary.practiceSolved,0);
	await adjustEvidenceEntry(proof,{action:"exclude",reasonCategory:"other"});
	assert.equal(check().percent,0);
	assert.equal(getProgressActivity(range).summary.practiceSolved,0);
	await adjustEvidenceEntry(proof,{action:"restore",reasonCategory:"other"});
	assert.equal(check().percent,75);
	await save([{...application,weight:9999},recall]);
	assert.equal(check().percent,99);
	assert.equal(getGoalWithReadiness(goal.id)!.goal.milestoneHistory?.length,1);
	await save([{...application,weight:0}]);
	assert.equal(check().percent,null);
	await save([{...application,proof:"confirmation"}]);
	assert.equal(check().percent,0);
	const second = await (await launch(node.id)).json();
	finish(second.chatId,"R0",Date.parse("2026-02-01"));
	assert.equal(check().percent,100);
});

it("E02 preserves an independent proof after a competency merge without crediting a different topic", async () => {
	const {mergeCompetencies,getLearnerMemorySnapshot}=await import("../src/server/learner-memory.ts");
	const {milestoneProgress}=await import("../src/core/goals/milestones.ts");
	const {chatId}=await (await launch(node.id)).json();
	finish(chatId,"R0",Date.parse("2026-03-01"));
	const save=await PUT(request({milestones:[{nodeId:node.id,proof:"application",weight:1}]}),{params});
	assert.equal(save.status,200);
	const check=()=>{
		const {evidence,canonicalCompetencyIds}=getLearnerMemorySnapshot();
		return milestoneProgress(getGoalWithReadiness(goal.id)!.goal,evidence,
			undefined,new Map(Object.entries(canonicalCompetencyIds ?? {})));
	};
	assert.equal(check().percent,100);
	const target=goal.nodes[1]!;
	assert.ok(await mergeCompetencies(node.competencyIds,target.competencyIds[0]!));
	assert.equal(check().percent,100);
	const {evidence,canonicalCompetencyIds}=getLearnerMemorySnapshot();
	const canonical=new Map(Object.entries(canonicalCompetencyIds ?? {}));
	const current=getGoalWithReadiness(goal.id)!.goal;
	const proof=evidence.find(e=>e.chatId===chatId)!;
	const unscoped={...proof,roadmapNodeId:undefined};
	const recycled={...current,nodes:[{...current.nodes[1]!,id:node.id}]};
	assert.equal(milestoneProgress(recycled,[proof],undefined,canonical).percent,0);
	assert.equal(milestoneProgress(current,[unscoped],undefined,canonical).percent,100);
	await PUT(request({milestones:[{nodeId:target.id,proof:"application",weight:1}]}),{params});
	assert.equal(check().percent,0);
	assert.equal(milestoneProgress(getGoalWithReadiness(goal.id)!.goal,[unscoped],undefined,canonical).percent,0);
});

it("E02 never transfers a milestone to a regenerated positional topic", async () => {
	const {updateGoal,runGoalArchitect}=await import("../src/server/goals.ts");
	const {milestoneProgress}=await import("../src/core/goals/milestones.ts");
	const {chatId}=await (await launch(node.id)).json();
	finish(chatId,"R0",Date.parse("2026-03-01"));
	const requirement={nodeId:node.id,proof:"application",weight:1};
	const saved=updateGoal(goal.id,{milestones:[requirement]})!;
	const check=(g:LearningGoal)=>milestoneProgress(g,stores.learnerStore.readEvidence());
	assert.equal(check(saved).percent,100);
	updateGoal(goal.id,{nodes:[]});
	const rebuilt=(await runGoalArchitect(goal.id,{type:"generate_manual",topics:["Isotopes"]})).goal;
	assert.equal(check(rebuilt).percent,0);
	assert.equal(check(rebuilt).rows[0]?.title,"Topic removed");
	// Older plans may have already recycled the ID before this guard existed.
	assert.equal(check({...rebuilt,nodes:[{...rebuilt.nodes[0]!,id:node.id}]}).percent,0);
	const next=updateGoal(goal.id,{milestones:[{...requirement,nodeId:rebuilt.nodes[0]!.id}]})!;
	assert.equal(check(next).percent,0);
});

it("E04 confirms only spaced independent successes for the same skill and reopens after a setback", async () => {
	const {errorRecovery}=await import("../src/core/learner/status.ts");
	const {chatId}=await (await launch(node.id)).json();
	finish(chatId,"R0",Date.parse("2026-03-01"));
	const first=stores.learnerStore.readEvidence().find(e=>e.chatId===chatId)!;
	const later=(id:string,hours:number):EvidenceEntry=>({...first,id,at:new Date(Date.parse(first.at)+hours*3600000).toISOString()});
	const second=later("second",24);
	const other=goal.nodes[1]!.competencyIds;
	const origin={competencyIds:[...first.competencyIds,...other],createdAt:"2026-02-28",status:"dismissed" as const};
	const check=(entries:EvidenceEntry[],gap=24)=>errorRecovery(origin,entries,gap)?.proofs.map(p=>p.id);
	assert.deepEqual(check([]),[]);
	assert.deepEqual(check([first,later("early",23),{...second,independence:"assisted"}]),[first.id]);
	assert.deepEqual(check([first,{...second,competencyIds:other}]),[first.id]);
	assert.deepEqual(check([second,first],48),[first.id]);
	assert.deepEqual(check([second,first]),[first.id,"second"]);
	const miss={...later("miss",25),original:{...first.original,outcome:"incorrect" as const}};
	const simultaneous={...miss,at:first.at};
	for (const submission of [[simultaneous,first],[first,simultaneous]]) {
		assert.deepEqual(check([...submission,second]),["second"]);
		assert.deepEqual(check([...submission,second,later("confirmed",48)]),["second","confirmed"]);
	}
	assert.deepEqual(check([first,second,miss]),[]);
	assert.deepEqual(check([first,second,miss,later("retry",26)]),["retry"]);
	const {adjustEvidenceEntry}=await import("../src/server/learner-memory.ts");
	await adjustEvidenceEntry(first.id,{action:"exclude",reasonCategory:"other"});
	const excluded=stores.learnerStore.readEvidence().find(e=>e.id===first.id)!;
	assert.deepEqual(check([excluded,second]),["second"]);
	assert.equal(errorRecovery(excluded,[second],24),undefined);
	assert.equal(errorRecovery({...origin,competencyIds:[]},[first],24),undefined);
});

it("E03 links two causes to one original without changing its assessment", async () => {
	const {chatId} = await (await launch(node.id)).json();
	finish(chatId,"R2",Date.parse("2026-02-05"));
	const entry = stores.learnerStore.readEvidence().find(e=>e.chatId===chatId)!;
	const {POST,GET} = await import("../app/api/progress/errors/route.ts");
	const data = {id:crypto.randomUUID(), evidenceId:entry.id, task:"Identify the ion", causes:["Calculation","Sign"], correction:"Check charge."};
	const post = (body:object)=>POST(new Request("http://localhost/api/progress/errors",{method:"POST",body:JSON.stringify(body)}));
	assert.equal((await post({...data,evidenceId:"foreign"})).status,400);
	assert.equal((await post({...data, fileIds:["missing"]})).status,400);
	assert.equal((await post(data)).status,200);
	const saved = await (await GET()).json();
	assert.equal(saved.length,1);
	assert.deepEqual(saved[0].causes,data.causes);
	assert.equal(saved[0].correction,data.correction);
	assert.equal(saved[0].evidenceId,entry.id);
	assert.equal((await post({...data,correction:"stale"})).status,409);
	assert.equal((await post({...data,updatedAt:saved[0].updatedAt, correction:"Check charge twice."})).status,200);
	assert.equal((await (await GET()).json()).length,1);
	assert.deepEqual(stores.learnerStore.readEvidence().find(e=>e.id===entry.id),entry);
});

it("E04 renders dated proof links on a saved error and recomputes after exclusion and restore", async () => {
	const {renderToStaticMarkup}=await import("react-dom/server");
	const {AppRouterContext}=await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
	const {default:ErrorsPage}=await import("../app/progress/errors/page.tsx");
	const {saveErrorNote}=await import("../src/server/error-notes.ts");
	const {adjustEvidenceEntry}=await import("../src/server/learner-memory.ts");
	const router={bfcacheId:"fixture",back(){},forward(){},refresh(){},hmrRefresh(){},push(){},replace(){},async prefetch(){}};
	const render=async()=>renderToStaticMarkup(<AppRouterContext.Provider value={router}>
		{await ErrorsPage({searchParams:Promise.resolve({})})}
	</AppRouterContext.Provider>).split("Recovery example")[1]!.split("</article>")[0]!;
	async function attempt(day:string,rung:"R0"|"R2") {
		const {chatId}=await (await launch(node.id)).json();
		finish(chatId,rung,Date.parse(day));
		return stores.learnerStore.readEvidence().find(e=>e.chatId===chatId)!;
	}
	const original=await attempt("2026-03-01","R2");
	saveErrorNote({id:crypto.randomUUID(),task:"Recovery example",evidenceId:original.id});
	const {getDashboardSnapshot}=await import("../src/server/dashboard.ts");
	const inReview=()=>getDashboardSnapshot().reviewPool?.topics.find(t=>t.goalId===goal.id && t.nodeId===node.id);
	assert.equal(inReview()?.error,true);
	assert.match(await render(),/Still open/);
	const first=await attempt("2026-03-02","R0");
	assert.match(await render(),/confirmation pending/);
	const second=await attempt("2026-03-03","R0");
	const html=await render();
	assert.match(html,/Overcome/);
	assert.ok(html.includes("#evidence-"+first.id) && html.includes("#evidence-"+second.id));
	assert.match(html,/2026-03-03/);
	assert.equal(inReview()?.error,false);
	await adjustEvidenceEntry(second.id,{action:"exclude",reasonCategory:"other"});
	assert.equal(inReview()?.error,true);
	assert.match(await render(),/confirmation pending/);
	await adjustEvidenceEntry(second.id,{action:"restore",reasonCategory:"other"});
	assert.match(await render(),/Overcome/);
});
