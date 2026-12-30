import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, it } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-a03-"));
process.env.LH_DATA_DIR = TEST_ROOT;
process.env.LH_AUTH_FILE = path.join(TEST_ROOT, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(TEST_ROOT);
assert.equal(boot.ok, true, "test profile bootstrap must succeed");

const { stores } = await import("../src/server/stores.ts");
const { recordTurnEvidence, rebindInferredChatEvidence } = await import("../src/server/learner-memory.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

import { computeUserAdjustmentStats } from "../src/core/learner/accuracy.ts";
import { isIndependentUnassistedProof, deriveCompetencyState } from "../src/core/learner/status.ts";
import { effectiveAssessmentOf } from "../src/core/contracts/learner.ts";
import { buildAnswer, type QuestionData } from "../src/core/question-core.ts";
import { validatePluginBuiltinSubmissionAnswer } from "../src/core/plugin-submissions.ts";

const time = Date.parse("2026-01-01T10:00:00Z");
function call(id: string, name: string, args: object, offset = 0) {
	return { id, role: "assistant", stopReason: "toolUse", timestamp: time + offset, content: [{ type: "toolCall", id, name, arguments: args }] } as unknown as LhMessage;
}
function result(id: string, details: object, toolName = "explain") {
	return { id: id+"-ack", role: "toolResult", toolCallId: id, toolName, isError: false, details, content: [], timestamp: time } as LhMessage;
}
function acknowledged(messages: LhMessage[]) {
	return messages.flatMap(m => {
		if (m.role !== "assistant") return [m];
		return [m,...m.content.flatMap(b => b.type === "toolCall" && ["problem","conclude","grade_recall"].includes(b.name)
			&& !messages.some(r => r.role === "toolResult" && r.toolCallId === b.id) ? [result(b.id,{},b.name)] : [])];
	});
}
function capture(messages: LhMessage[], topic = "Reactions") {
	const chat = stores.chatStore.createChat(topic, "practice", { subject: "Chemistry", topic });
	stores.chatStore.saveMessages(chat.id, acknowledged(messages));
	recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
	return stores.learnerStore.readEvidence().filter(e => e.chatId === chat.id);
}
const solved = { outcome: "solved", rung: "R0", verdict: "Correct" };
it("grades only the preceding answer, never a different or future answer, and keeps first grades out of corrections", () => {
	const [a,b] = capture([
		call("early","grade_recall", solved),
		result("a", {kind:"explain", text:"A"}),
		call("wrong","grade_recall", {...solved,toolCallId:"missing"}),
		result("b", {kind:"explain", text:"B"}),
		call("ok","grade_recall", solved),
	]);
	assert.equal(effectiveAssessmentOf(a!).assessment.outcome,"ungraded");
	assert.equal(effectiveAssessmentOf(b!).assessment.outcome,"solved");
	assert.equal(computeUserAdjustmentStats([b!]).totalAdjustedEvidence,0);
});

const pose = (id = "p") => call(id,"problem",{statement:"Identify the ion",modelSolution:"Na+"});
const answer = (id = "p", text = "Na+") => ({ id: id+"-ans", role: "custom", customType: "practice-thinking", details: { problemCallId: id, text }, timestamp: time } as unknown as LhMessage);
it("keeps a corrected assisted outcome off R0 without changing the original", async () => {
	const { adjustEvidenceEntry } = await import("../src/server/learner-memory.ts");
	const [entry] = capture([pose(), call("clean", "conclude", solved)]);
	await adjustEvidenceEntry(entry!.id, { action:"override", reasonCategory:"other",
		overrideAssessment:{ outcome:"solved_with_hints", rung:"R0" } });
	const updated = stores.learnerStore.readEvidence().find(e => e.id === entry!.id)!;
	assert.deepEqual(updated.original, entry!.original);
	assert.equal(effectiveAssessmentOf(updated).assessment.rung, "R1");
});
it("persists confirmed support despite contradictory conclude rungs", async () => {
	const { concludeTool } = await import("../src/agent/tools/practice.ts");
	for (const rung of ["R0", null, "R3"] as const) {
		const args = { outcome: "solvedWithHints", rung, verdict: "With help", missClass: null, retest: false } as const;
		const gate = { problemActive: true };
		const ack = await concludeTool(gate).execute("end", args);
		assert.equal(gate.problemActive, false);
		const [entry] = capture([pose(), call("end", "conclude", args), { ...result("end", {}, "conclude"), ...ack } as LhMessage]);
		assert.equal(entry!.original.outcome, "solved_with_hints");
		assert.equal(entry!.independence, "assisted");
		assert.equal(entry!.original.rung, rung === "R3" ? "R3" : "R1");
		assert.equal(isIndependentUnassistedProof(entry!), false);
	}
});
const comment = { id:"hint", role:"assistant", timestamp:time+5, content:[{type:"text",text:"Look at the colour."}] } as LhMessage;
it("keeps earlier questions independent and distinguishes uncertain, supported and invalid plugin poses", () => {
	const [clean, uncertain, helped, invalid, code] = capture([
		comment, pose(), answer(), call("c","conclude",solved,10),
		pose("p2"), answer("p2"), comment, call("c2","conclude",solved,10),
		pose("p3"), answer("p3"), call("c3","conclude",{...solved,rung:"R2"},10),
		pose("old"),call("bad","problem_code",{statement:"Code"}),result("bad",{pluginProblem:{}},"problem_code"),call("c4","conclude",solved,10),
		result("code",{kind:"plugin-question", answer:"x", grading:{result:{status:"passed"}}},"coding_question"),
	]);
	assert.ok(isIndependentUnassistedProof(clean!));
	assert.equal(isIndependentUnassistedProof(uncertain!),false);
	assert.equal(uncertain!.original.outcome,"solved");
	assert.equal(helped!.original.outcome,"solved_with_hints");
	assert.deepEqual(invalid!.competencyIds,[]);
	assert.equal(isIndependentUnassistedProof(code!),false);
});

it("rolls back evidence and grades if the watchpoint write fails, retries once and rebinds its links", async () => {
	const chat = stores.chatStore.createChat("General","practice",{subject:"Synthetic",topic:"General"});
	stores.chatStore.saveMessages(chat.id,acknowledged([pose(),call("miss","conclude",{outcome:"surrendered",rung:null}),result("x",{kind:"explain",text:"A"}),call("grade","grade_recall",solved)]));
	const replay = () => recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
	const ledger = () => stores.learnerStore.readEvidence().filter(e=>e.chatId===chat.id);
	const save = stores.learnerStore.saveWatchpoints;
	stores.learnerStore.saveWatchpoints = () => { throw Error("interrupt"); };
	try { assert.throws(replay,/interrupt/); } finally { stores.learnerStore.saveWatchpoints = save; }
	closeAllAppDbs();
	assert.equal(ledger().length,0);
	replay(); replay();
	assert.equal(ledger().length,2);
	assert.equal(ledger().find(e=>e.toolCallId==="x")!.adjustments.length,1);
	const wp = () => stores.learnerStore.listWatchpoints().find(w=>w.evidenceIds.includes(ledger().find(e=>e.toolCallId==="miss")!.id))!;
	const before = wp().competencyIds;
	stores.learnerStore.saveWatchpoints = () => { throw Error("interrupt"); };
	try { assert.throws(() => rebindInferredChatEvidence(chat.id,"Synthetic","Ions"),/interrupt/); }
	finally { stores.learnerStore.saveWatchpoints = save; }
	closeAllAppDbs();
	assert.deepEqual(ledger()[0]!.competencyIds,before);
	const {targetCompetencyId} = await rebindInferredChatEvidence(chat.id,"Synthetic","Ions");
	assert.deepEqual(wp().competencyIds,[targetCompetencyId]);
	assert.equal(wp().status,"active");
});

import { dismissAppends, parseDismissInput, inputAppends } from "../src/core/input-events.ts";
it("replays the outstanding retest on Next after interruption until a fresh matching problem is completed", () => {
	const messages = [call("p","problem",{statement:"Old",target:["ion"]}),result("p",{},"problem"),
		call("end","conclude",{...solved,retest:true}),result("end",{},"conclude")];
	const next = () => JSON.stringify(inputAppends({kind:"practice",messages},{type:"next"}));
	assert.match(next(),/ion/);
	for (const [id,statement,target] of [["a","Old","ion"],["b","New","acid"],["c","New","ion"]] as const) {
		messages.push(call(id,"problem",{statement,target:[target]}),result(id,{},"problem"),
			call(id+"end","conclude",solved),result(id+"end",{},"conclude"));
		assert.equal(next().includes("retest"),id!=="c");
	}
});
it("distinguishes all skip reasons and preserves earlier proofs when stuck", () => {
	for (const reason of ["later","unclear","stuck"]) {
		const messages = [pose(),result("p",{},"problem")];
		const skip = dismissAppends({messages},parseDismissInput({type:"dismiss-problem",problemCallId:"p",reason}));
		assert.match(JSON.stringify(skip),new RegExp(reason));
		const entries = capture([...messages,...skip]);
		assert.equal(entries.length,reason==="stuck"?1:0);
		if (reason==="stuck") assert.equal(entries[0]!.independence,"stuck");
	}
});

it("limits side questions to the attempt in normal and blind practice, including interrupted answers", () => {
	for (const sessionIntent of ["practice","blind_retest"] as const) {
		for (const offset of [-1,5,11]) {
			const chat = stores.chatStore.createChat("Side","practice",{sessionIntent,topic:"Side"});
			chat.messages = [pose(),result("p",{},"problem"),answer(),call("done","conclude",solved,10),result("done",{},"conclude")];
			chat.sideChats = [{ messages:[{role:"user",at:new Date(time+offset).toISOString()}] }] as typeof chat.sideChats;
			recordTurnEvidence(chat);
			const entry = stores.learnerStore.readEvidence().find(e=>e.chatId===chat.id)!;
			assert.equal(isIndependentUnassistedProof(entry),offset!==5);
			assert.equal(entry.independence,offset===5?"uncertain":undefined);
			assert.equal(entry.original.outcome,"solved");
		}
	}
});
it("keeps spaced proofs across uncertainty, separates exam refresh and resets after a real setback", () => {
	const [entry] = capture([pose(),result("p",{},"problem"),answer(),call("clean","conclude",solved)],"Spacing");
	const comp = stores.learnerStore.getCompetency(entry!.competencyIds[0]!)!;
	const at = (hours:number) => new Date(time + hours*3600000).toISOString();
	const proof = (hours:number) => ({...entry!,id:String(hours),at:at(hours)});
	const history = [proof(0),proof(2)];
	const state = (nearestExamDays=10) => deriveCompetencyState(comp,history,[],undefined,{now:new Date(at(98)),nearestExamDays});
	assert.equal(state().independentProofCount,1);
	history.push(proof(25),{...proof(27),independence:"uncertain"});
	assert.equal(state().masteryStatus,"consolidated");
	assert.equal(state().dueState,"none");
	assert.equal(state(2).dueState,"refresh_due");
	history.push({...proof(28),original:{...entry!.original,outcome:"incorrect"}});
	assert.equal(state().independentProofCount,0);
	assert.equal(state().dueState,"blind_retest_due");
});

it("prevents a repeated surface or wrong target in a requested retest", async () => {
	const {createPracticeGate,admitPracticeProblem} = await import("../src/agent/tools/practice.ts");
	const messages = [call("p","problem",{statement:"Old",target:["ion"]}),result("p",{},"problem"),
		call("end","conclude",{...solved,retest:true}),result("end",{},"conclude")];
	messages.push(...inputAppends({kind:"practice",messages},{type:"next"}));
	const gate = createPracticeGate({chatId:"synthetic",chatStore:{getChat:()=>({messages})}});
	assert.ok(admitPracticeProblem(gate,{statement:"Old",target:["ion"]})?.isError);
	assert.ok(admitPracticeProblem(gate,{statement:"New",target:["acid"]})?.isError);
	assert.equal(admitPracticeProblem(gate,{statement:"Fresh",target:["ion"]}),undefined);
});
it("treats a revealed committed solution as support despite R0, and a stopped comment as uncertain", () => {
	const [shown,stopped] = capture([pose(),{...comment,content:[{type:"text",text:"Na+"}]} as LhMessage,
		call("after","conclude",solved),pose("second"),{...comment,stopReason:"aborted"} as LhMessage,call("stopped","conclude",solved)]);
	assert.equal(shown!.original.outcome,"solved_with_hints");
	assert.equal(stopped!.independence,"uncertain");
});

it("keeps explain side help out of independent free recall, including implicit grading", () => {
	const chat = stores.chatStore.createChat("Side recall");
	chat.messages = [call("ask","explain",{question:"Why?",correctAnswer:"Ions"}),
		{...result("ask",{kind:"explain",text:"Ions"}),timestamp:time+10},call("gr","grade_recall",solved,20),result("gr",{},"grade_recall")];
	chat.sideChats = [{messages:[{role:"user",at:new Date(time+5).toISOString()}]}] as typeof chat.sideChats;
	recordTurnEvidence(chat);
	const entry = stores.learnerStore.readEvidence().find(e=>e.chatId===chat.id)!;
	assert.equal(entry.independence,"uncertain");
	assert.equal(effectiveAssessmentOf(entry).assessment.rung,null);
});
it("resolves decorated titles and excludes unverifiable legacy plugin broadcasts", async () => {
	const { ensureCompetency,repairLegacyLearnerEvidence } = await import("../src/server/learner-memory.ts");
	const comp = ensureCompetency({subject:"Test",topic:"Salts",title:":Salts."});
	const [ev] = capture([call("salt","problem",{statement:"Ion",target:["Salts"]}),call("salt-end","conclude",solved)]);
	assert.deepEqual(ev!.competencyIds,[comp.id]);
	const [legacy] = capture([call("native","problem",{target:[comp.id]}),call("bad","coding_problem",{statement:"old"}),result("bad",{},"coding_problem"),call("invalid","conclude",solved)]);
	const all = stores.learnerStore.readEvidence();
	stores.learnerStore.saveEvidenceAll!(all.map(e => e.id===legacy!.id ? {...e, isContrastDrill:true,competencyIds:[comp.id,"legacy-b"]}:e));
	await repairLegacyLearnerEvidence({force:true});
	assert.equal(stores.learnerStore.getEvidence(legacy!.id)!.adjustments.at(-1)?.action,"exclude");
	await rebindInferredChatEvidence(legacy!.chatId!, "Test", "New topic");
	assert.deepEqual(stores.learnerStore.getEvidence(legacy!.id)!.competencyIds,[comp.id,"legacy-b"]);
});

it("rolls a failed first grade back with the answer and never double-counts its retry", () => {
	const chat = stores.chatStore.createChat("First grade");
	chat.messages = [result("a", {kind:"explain",text:"A"}),call("grade","grade_recall",solved),result("grade",{},"grade_recall")];
	const save = stores.learnerStore.appendEvidenceAdjustment;
	stores.learnerStore.appendEvidenceAdjustment = () => { throw Error("interrupt grade"); };
	try { assert.throws(() => recordTurnEvidence(chat),/interrupt grade/); }
	finally { stores.learnerStore.appendEvidenceAdjustment = save; }
	closeAllAppDbs();
	const read = () => stores.learnerStore.readEvidence().filter(e=>e.chatId===chat.id);
	assert.deepEqual(read(),[]);
	recordTurnEvidence(chat);
	recordTurnEvidence(chat);
	closeAllAppDbs();
	assert.equal(read().length,1);
	assert.equal(read()[0]!.adjustments.length,1);
	assert.equal(computeUserAdjustmentStats(read()).reevaluatedCount,0);
});
it("keeps the active difficulty and proof together when a correction fails", async () => {
	const { adjustEvidenceEntry } = await import("../src/server/learner-memory.ts");
	const [miss,proof] = capture([pose(),call("miss","conclude",{outcome:"surrendered",rung:"R2"}),
		pose("fresh"),answer("fresh"),call("pass","conclude",solved,1000)],"Correction");
	const wp = () => stores.learnerStore.listWatchpoints().find(w=>w.evidenceIds.includes(miss!.id))!;
	assert.equal(wp().resolvedByEvidenceId,proof!.id);
	const save = stores.learnerStore.saveWatchpoints;
	const exclude = () => adjustEvidenceEntry(proof!.id,{action:"exclude",reasonCategory:"typo"});
	stores.learnerStore.saveWatchpoints = () => {throw Error("interrupt correction");};
	try { await assert.rejects(exclude(),/interrupt correction/); }
	finally { stores.learnerStore.saveWatchpoints = save; }
	closeAllAppDbs();
	assert.equal(wp().status,"resolved");
	assert.equal(stores.learnerStore.getEvidence(proof!.id)!.adjustments.length,0);
	await exclude();
	closeAllAppDbs();
	assert.equal(wp().status,"active");
	assert.equal(stores.learnerStore.getEvidence(proof!.id)!.adjustments.length,1);
});
it("shows unverified work separately from supported work in the existing session panel", async () => {
	const { buildSessionPanelView } = await import("../src/core/learner/brief.ts");
	const evidence = capture([pose(),comment,call("first","conclude",solved,10),
		pose("next"),call("second","conclude",{...solved,rung:"R2"},20)],"Panel");
	const panel = buildSessionPanelView({chatId:evidence[0]!.chatId!,activeProblem:false,competencies:[],watchpoints:[],evidence});
	assert.deepEqual(panel.recentSessionEvidence.map(e=>e.summaryLabel),["Solved with a hint","Independence unverified"]);
});

it("waits for successful conclude and recall results across restart and records retries once", () => {
	const chat = stores.chatStore.createChat("Retry","practice",{topic:"Retry"});
	const messages = [pose(),result("p",{},"problem"),answer(),call("lost","conclude",solved),
		result("answer",{kind:"explain",text:"A"}),call("lost-grade","grade_recall",solved)];
	const replay = () => recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
	const read = () => stores.learnerStore.readEvidence().filter(e=>e.chatId===chat.id);
	stores.chatStore.saveMessages(chat.id,messages);
	replay();
	closeAllAppDbs();
	assert.deepEqual(read().map(e=>[e.toolCallId,e.adjustments.length]),[["answer",0]]);
	stores.chatStore.saveMessages(chat.id,[...messages,call("retry","conclude",solved),result("retry",{},"conclude"),
		call("retry-grade","grade_recall",solved),result("retry-grade",{},"grade_recall")]);
	replay(); replay();
	assert.equal(read().length,2);
	assert.ok(isIndependentUnassistedProof(read().find(e=>e.toolCallId==="retry")!));
	assert.equal(read().find(e=>e.toolCallId==="answer")!.adjustments.length,1);
});
it("a rejected coding pose cannot replace an acknowledged native task", () => {
	const [entry] = capture([pose(),answer(),call("bad","coding_problem",{}),
		{...result("bad",{},"coding_problem"),isError:true} as LhMessage,call("done","conclude",solved)]);
	assert.equal(entry!.promptSummary,"Identify the ion");
	assert.ok(isIndependentUnassistedProof(entry!));
});
it("never inherits a native or single target for coding_problem without a snapshot", () => {
	for (const prior of [[],[pose(),result("p",{},"problem")]]) {
		const [entry] = capture([...prior,call("code","coding_problem",{}),result("code",{},"coding_problem"),
			call("end","conclude",solved),result("end",{},"conclude")]);
		assert.deepEqual(entry!.competencyIds,[]);
		assert.equal(isIndependentUnassistedProof(entry!),false);
	}
});

it("splits shared placeholder struggles so a proof for A leaves B open after restart", () => {
	const miss = () => capture([pose(),call("miss","conclude",{outcome:"surrendered",rung:"R2"})],"New lesson")[0]!;
	const a = miss(), b = miss();
	const points = () => stores.learnerStore.listWatchpoints().filter(w=>w.evidenceIds.includes(a.id)||w.evidenceIds.includes(b.id));
	assert.equal(points().length,1);
	const A = rebindInferredChatEvidence(a.chatId!,"Chemistry","Acid A");
	const B = rebindInferredChatEvidence(b.chatId!,"Chemistry","Base B");
	rebindInferredChatEvidence(b.chatId!,"Chemistry","Base B");
	capture([pose(),answer(),call("pass","conclude",solved,1000)],"Acid A");
	closeAllAppDbs();
	assert.deepEqual(points().filter(w=>w.status==="active").map(w=>[w.competencyIds,w.evidenceIds]),[[[B.targetCompetencyId],[b.id]]]);
	assert.deepEqual(points().filter(w=>w.status==="resolved").map(w=>w.competencyIds),[[A.targetCompetencyId]]);
});

it("denies independent R0 proof and watchpoint closure without a learner answer (native and plugin) across restart and replay", async () => {
	const { reconcileWatchpointsSync } = await import("../src/server/learner-memory.ts");
	const topic = "NoAnswerGuard";
	const [miss] = capture([pose("m1"), call("miss-noans", "conclude", { outcome: "surrendered", rung: "R2" })], topic);
	const wp = () => stores.learnerStore.listWatchpoints().find(w => w.evidenceIds.includes(miss!.id))!;
	assert.equal(wp().status, "active");

	// Native without answer, whitespace-only, and wrong problemCallId
	const nativeChat = stores.chatStore.createChat(topic, "practice", { subject: "Chemistry", topic });
	stores.chatStore.saveMessages(nativeChat.id, acknowledged([
		pose("n1"), call("nc1", "conclude", solved, 1000),
		pose("n2"), answer("n2", "   "), call("nc2", "conclude", solved, 2000),
		pose("n3"), answer("other", "Na+"), call("nc3", "conclude", solved, 3000),
	]));
	recordTurnEvidence(stores.chatStore.getChat(nativeChat.id)!);

	// Plugin without plugin-problem-submission (real host-produced plugin snapshot)
	const { Type } = await import("typebox");
	const { pluginProblemTools } = await import("../src/agent/plugin-problem-tools.ts");
	const mkPluginSnapshot = async (problemId: string) => {
		const gate = { problemActive: false };
		const [tool] = pluginProblemTools([{
			pluginId: "a03-plug",
			definition: { id: "code", label: "Code", contractVersion: 1, tool: { toolName: "problem_code", description: "Pose code" }, problemSchema: Type.Object({}), submissionSchema: Type.String({ minLength: 1 }) } as never,
			signal: new AbortController().signal,
			requireActive: () => {},
		}], nativeChat.id, gate);
		const res = await tool!.execute(problemId, { statement: "Solve", mode: "recall", modelSolution: "Na+", payload: {} } as never, undefined);
		return (res.details as { pluginProblem: Record<string, unknown> }).pluginProblem;
	};
	const pluginSnapshot = await mkPluginSnapshot("plg-1");
	const pluginChat = stores.chatStore.createChat(topic, "practice", { subject: "Chemistry", topic });
	stores.chatStore.saveMessages(pluginChat.id, acknowledged([
		call("plg-1", "problem_code", { statement: "Solve" }),
		result("plg-1", { pluginProblem: pluginSnapshot }, "problem_code"),
		call("pc1", "conclude", solved, 4000),
	]));
	recordTurnEvidence(stores.chatStore.getChat(pluginChat.id)!);

	// Restart + replay + reconcile must still deny R0 and keep watchpoint active
	closeAllAppDbs();
	recordTurnEvidence(stores.chatStore.getChat(nativeChat.id)!);
	recordTurnEvidence(stores.chatStore.getChat(pluginChat.id)!);
	reconcileWatchpointsSync();
	for (const id of ["nc1", "nc2", "nc3", "pc1"]) {
		const ev = stores.learnerStore.readEvidence().find(e => e.toolCallId === id)!;
		assert.equal(ev.independence, "uncertain", `${id} must be uncertain without answer`);
		assert.equal(ev.original.rung, null, `${id} must clear R0`);
		assert.equal(isIndependentUnassistedProof(ev), false, `${id} must not count as R0 proof`);
	}
	assert.equal(wp().status, "active", "watchpoint stays active without a learner answer");

	// Positive control: plugin submission resolves the watchpoint
	const pluginSnapshot2 = await mkPluginSnapshot("plg-2");
	const solvedPluginChat = stores.chatStore.createChat(topic, "practice", { subject: "Chemistry", topic });
	stores.chatStore.saveMessages(solvedPluginChat.id, acknowledged([
		call("plg-2", "problem_code", { statement: "Solve" }),
		result("plg-2", { pluginProblem: pluginSnapshot2 }, "problem_code"),
		{ id: "plg-2-sub", role: "custom", customType: "plugin-problem-submission", timestamp: time + 4500,
			details: { kind: "plugin-problem-submission", problemId: pluginSnapshot2.problemId, pluginId: "a03-plug", typeId: "code", contractVersion: 1, submission: "Na+", thinking: "", submittedAt: new Date(time + 4500).toISOString() } } as unknown as LhMessage,
		call("pc2", "conclude", solved, 5000),
		result("pc2", { problemCallId: "plg-2" }, "conclude"),
	]));
	recordTurnEvidence(stores.chatStore.getChat(solvedPluginChat.id)!);
	const okEv = stores.learnerStore.readEvidence().find(e => e.toolCallId === "pc2")!;
	assert.equal(isIndependentUnassistedProof(okEv), true);
	assert.equal(wp().status, "resolved");
});

it("clears earlier text answer when a correcting image-only submission follows, blocking stale text re-evaluation after restart", async () => {
	const { adjustEvidenceEntry } = await import("../src/server/learner-memory.ts");
	const chat = stores.chatStore.createChat("ImageFollowup", "practice", { subject: "Chemistry", topic: "ImageFollowup" });
	stores.chatStore.saveMessages(chat.id, acknowledged([
		pose("img-p"),
		answer("img-p", "Wrong earlier text"),
		{ id: "img-p-pic", role: "custom", customType: "practice-thinking", timestamp: time + 500,
			details: { problemCallId: "img-p", text: "", images: [{ type: "image", data: "AAAA", mimeType: "image/png" }] } } as unknown as LhMessage,
		call("img-c", "conclude", solved, 1000),
	]));
	recordTurnEvidence(stores.chatStore.getChat(chat.id)!);
	closeAllAppDbs();
	const ev = stores.learnerStore.readEvidence().find(e => e.toolCallId === "img-c")!;
	assert.equal(isIndependentUnassistedProof(ev), true, "image-only submission still counts as an independent answer");
	assert.equal(ev.learnerAnswerSummary, undefined, "stale earlier text must not be stored as the answer summary");
	let called = 0;
	await assert.rejects(
		adjustEvidenceEntry(ev.id, {
			action: "re_evaluate",
			reasonCategory: "other",
			engine: { model: { provider: "test", id: "test" }, streamFn: () => { called++; throw new Error("must not call LLM"); } } as never,
		}),
		/Cannot reconstruct the original learner answer/,
	);
	assert.equal(called, 0, "re-evaluation must never grade the superseded text alone");
});

it("keeps the raw confidence value and touched flag distinct in learner memory", () => {
	const qd: QuestionData = {
		id: "q_conf", kind: "quiz", question: "Which ion?", mode: "single-select",
		options: [{ label: "Na+", value: "na" }, { label: "Cl-", value: "cl" }],
		correctIndices: [1], createdAt: new Date(time).toISOString(),
	};
	const untouched = buildAnswer(qd, { values: ["na"], confidence: 50, confidenceTouched: false });
	const touched = buildAnswer(qd, validatePluginBuiltinSubmissionAnswer(qd, { values: ["na"], confidence: 50, confidenceTouched: true, images: [] }));
	const legacy = buildAnswer(qd, { values: ["na"], confidence: 50 });
	for (const [answer, expected] of [[untouched, false], [touched, true], [legacy, undefined]] as const) {
		const entries = capture([
			call("q_conf", "quiz", { type: "check", question: "Which ion?", options: [{ label: "Na+", value: "na" }, { label: "Cl-", value: "cl" }], correctAnswer: "Na+", explanation: "Sodium." }),
			result("q_conf", answer, "quiz"),
		]);
		const entry = entries.find(e => e.toolCallId === "q_conf")!;
		assert.equal(entry.confidence, 50);
		assert.equal(entry.confidenceTouched, expected);
		assert.equal(entry.original.outcome, "solved");
	}
	const malformed = { ...legacy, confidence: "50" as never, confidenceTouched: "false" as never };
	const dontKnow = { ...buildAnswer(qd, { dontKnow: true }), confidence: 50, confidenceTouched: false };
	const entries = capture([
		call("q_bad", "quiz", { type: "check", question: "Which ion?", options: [{ label: "Na+", value: "na" }, { label: "Cl-", value: "cl" }], correctAnswer: "Na+", explanation: "Sodium." }),
		result("q_bad", malformed, "quiz"),
		call("q_idk", "quiz", { type: "check", question: "Which ion?", options: [{ label: "Na+", value: "na" }, { label: "Cl-", value: "cl" }], correctAnswer: "Na+", explanation: "Sodium." }),
		result("q_idk", dontKnow, "quiz"),
	]);
	const malformedEntry = entries.find(e => e.toolCallId === "q_bad")!;
	assert.equal(malformedEntry.confidence, undefined);
	assert.equal(malformedEntry.confidenceTouched, undefined);
	const idkEntry = entries.find(e => e.toolCallId === "q_idk")!;
	assert.equal(idkEntry.confidence, undefined);
	assert.equal(idkEntry.confidenceTouched, undefined);
});

it("updates Today after a voluntary drill with help and a fresh independent check", async () => {
	const { createGoal, launchGoalSession, getDashboardSnapshot } = await import("../src/server/index.ts");
	const goal = createGoal({ kind: "exam", title: "Elements", subject: "A08", topics: ["Ions"] });
	const node = goal.nodes[0]!;
	const cid = node.competencyIds[0]!;
	const attempt = (mode: "contrast_drill" | "blind_retest", messages: LhMessage[]) => {
		const { chatId } = launchGoalSession(goal.id, { nodeId: node.id, mode });
		stores.chatStore.saveMessages(chatId, acknowledged(messages));
		recordTurnEvidence(stores.chatStore.getChat(chatId)!);
		return stores.learnerStore.readEvidence().find(e => e.chatId === chatId)!;
	};
	const due = () => getDashboardSnapshot(new Date(time + 2000)).exams
		.find(item => item.goal.id === goal.id)!.readiness.dueCounts.blindRetest;
	const helped = attempt("contrast_drill", [pose(), { ...comment, content: [{ type: "text", text: "Na+" }] } as LhMessage,
		call("assisted", "conclude", solved, 10)]);
	assert.deepEqual(helped.competencyIds, [cid]);
	assert.equal(isIndependentUnassistedProof(helped), false);
	assert.equal(due(), 1);
	const fresh = attempt("blind_retest", [call("new", "problem", { statement: "Identify the anion", modelSolution: "Cl-" }),
		answer("new", "Cl-"), call("independent", "conclude", solved, 1000)]);
	assert.equal(isIndependentUnassistedProof(fresh), true);
	assert.equal(due(), 0);
});

it("a revealed solution survives parking and a contradictory independent conclusion", () => {
	const action = (type: string) => ({id:type,role:"custom",customType:"practice-action",details:{type,problemCallId:"orig"},content:"",display:false,timestamp:time+1} as LhMessage);
	const [entry] = capture([call("orig","problem",{statement:"Balance H2",modelSolution:"two"}), action("solution"),
		{...action("pause"),customType:"problem-dismissed",details:{problemCallId:"orig",reason:"later"}} as LhMessage,action("resume"),
		{...action("answer"),customType:"practice-thinking",details:{problemCallId:"orig",text:"two"}} as LhMessage,call("finish","conclude",solved,100)]);
	assert.equal(entry?.independence,"assisted");
	assert.equal(entry?.original.rung,"R5");
	assert.equal(entry?.promptSummary,"Balance H2");
});

it("actually delivered warm-up help excludes self-sufficient credit after return", () => {
	const activity = (type: string) => ({id:type,role:"custom",customType:"practice-action",details:{type,problemCallId:"basic",value:"Warm-up"},content:"",display:false,timestamp:time+1} as LhMessage);
	const [entry] = capture([call("basic","problem",{statement:"How many moles?",modelSolution:"two"}),activity("help"),
		{id:"tutor",role:"assistant",stopReason:"stop",timestamp:time+2,content:[{type:"text",text:"First try one mole."}]} as LhMessage,
		activity("return"),{...activity("work"),customType:"practice-thinking",details:{problemCallId:"basic",text:"two"}} as LhMessage,
		call("evaluate","conclude",solved,100)]);
	assert.equal(entry?.independence,"assisted");
	assert.equal(entry?.original.rung,"R1");
});
