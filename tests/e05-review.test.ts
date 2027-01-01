import assert from "node:assert/strict";
import {it} from "node:test";
import {planReview, skipReviewStep, type ReviewPool} from "../src/core/learner/mixed-review.ts";

const pool:ReviewPool={
	topics:["Math","Math","History"].map((subject,i)=>({
		subject, title:"Topic "+i, goalId:"g"+i, goalTitle:"Goal "+i, competencyIds:["c"+i],
		reason:"Due", error:i===0, hiddenWatchpointIds:[],
	})),
	cards:["a","b","c"], cardGoals:[{id:"g0",subject:"Math",title:"Goal 0",ids:["b"]}],
};
it("E05 never reserves a slot for a solution before its independent check",()=>{
	const protectedPool={...pool,cards:["b"],checksByCard:{b:["c1"]},topics:pool.topics.slice(0,2)};
	assert.deepEqual(planReview(protectedPool,10).map(s=>s.topic?.title),["Topic 0","Topic 1"]);
	assert.deepEqual(planReview(protectedPool,15).map(s=>s.kind),["Errors","Understanding","Cards"]);
	assert.deepEqual(skipReviewStep(planReview(protectedPool,15),1).map(s=>s.kind),["Errors","Understanding"]);
	assert.deepEqual(planReview(protectedPool,10,{types:["Cards"]}),[]);
	assert.deepEqual(planReview({...protectedPool,cards:["a","b"]},10).at(-1)?.cardIds,["a"]);
});
it("E05 fits a cross-subject round and checks independently before due cards",()=>{
	const steps=planReview(pool,15);
	assert.deepEqual(steps.map(s=>s.topic?.subject),["Math","History",undefined]);
	assert.deepEqual(steps.map(s=>s.kind),["Errors","Understanding","Cards"]);
	assert.equal(steps.reduce((n,s)=>n+s.minutes,0),15);
	assert.deepEqual(planReview(pool,4),[]);
	assert.equal(planReview(pool,5)[0]?.kind,"Errors");
	assert.deepEqual(planReview({...pool,cards:[],cardGoals:[]},"unlimited").map(s=>s.kind),["Errors","Understanding","Application"]);
});
it("E05 scopes cards and topics together, without changing later rounds",()=>{
	const options={subject:"Math",goalId:"g0",types:["Application","Cards"] as const};
	const steps=planReview(pool,10,options);
	assert.deepEqual(steps.map(s=>s.kind),["Application","Cards"]);
	assert.deepEqual(steps[1]?.cardIds,["b"]);
	assert.deepEqual(planReview(pool,10,{subject:"History",types:["Cards"]}),[]);
	assert.deepEqual(planReview(pool,10,{types:[]}),[]);
	assert.deepEqual(planReview(pool,25).at(-1)?.cardIds,pool.cards);
});
