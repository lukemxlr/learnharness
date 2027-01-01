import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";

// Isolate LH_DATA_DIR before importing config/server modules. Never touches a real profile.
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-d05-"));
const DATA_DIR = path.join(TEMP_ROOT, "profile");
const AUTH_FILE = path.join(TEMP_ROOT, "auth.json");
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.writeFileSync(AUTH_FILE, "{}\n");
const savedEnv = { LH_DATA_DIR: process.env.LH_DATA_DIR, LH_AUTH_FILE: process.env.LH_AUTH_FILE };
process.env.LH_DATA_DIR = DATA_DIR;
process.env.LH_AUTH_FILE = AUTH_FILE;

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const boot = bootstrapProfileStorage(DATA_DIR);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed: ${boot.error}`);
if (boot.ok) boot.lease.release();

const server = await import("../src/server/index.ts");
const { GET: getGoalRoute, PUT: putGoalRoute } = await import("../app/api/goals/[id]/route.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	if (savedEnv.LH_DATA_DIR === undefined) delete process.env.LH_DATA_DIR;
	else process.env.LH_DATA_DIR = savedEnv.LH_DATA_DIR;
	if (savedEnv.LH_AUTH_FILE === undefined) delete process.env.LH_AUTH_FILE;
	else process.env.LH_AUTH_FILE = savedEnv.LH_AUTH_FILE;
	fs.rmSync(TEMP_ROOT, { recursive: true, force: true });
});


it("rejects invalid prerequisite edits atomically and preserves topic identities through regrouping", async () => {
	const goal = server.createGoal({kind: "learning_goal", title: "Synthetic", subject: "Math", topics: ["A","B","C"]});
	const ctx = { params: Promise.resolve({id: goal.id}) };
	const url = "http://localhost/api/goals/" + goal.id;
	const put = (body: unknown) => putGoalRoute(new Request(url, {method: "PUT", body: JSON.stringify(body)}), ctx);
	const read = async () => (await (await getGoalRoute(new Request(url), ctx)).json()).goal;
	const [a, b, c] = goal.nodes;
	assert(a && b && c);
	const session = server.launchGoalSession(goal.id, {nodeId: c.id, mode: "teach"});
	server.stores.learnerStore.appendEvidence({
		id: "proof", dedupeKey: "synthetic-proof", at: new Date().toISOString(), chatId: session.chatId,
		goalId: goal.id, roadmapNodeId: c.id, subject: goal.subject, topic: c.title,
		competencyIds: c.competencyIds, sourceKind: "practice", promptSummary: "Synthetic problem",
		original: {outcome: "solved", rung: "R0", missClass: null, verdict: "Correct", gradingMethod: "ai_assessment"},
		adjustments: [],
	});
	const before = server.getLearnerMemorySnapshot();
	const modules = [...goal.modules, {id: "extra", title: "Extra", order: 1}];
	const nodes = [{...c, moduleId: "extra", prerequisites: [b.id], sourceRef: "p. 7"}, {...b, prerequisites: [a.id]}, {...a, prerequisites: []}];
	assert.equal((await put({modules, nodes})).status, 200);
	const saved = await read();
	assert.deepEqual(saved.nodes, nodes);
	assert.deepEqual(saved.linkedSessionIds, [session.chatId]);
	const afterMove = server.getLearnerMemorySnapshot();
	assert.deepEqual(afterMove.evidence, before.evidence);
	assert.ok(before.competencies.some(comp => c.competencyIds.includes(comp.id)));
	assert.deepEqual(afterMove.competencies, before.competencies);
	for (const prerequisites of [[c.id], [a.id], ["missing"], 3]) {
		assert.equal((await put({nodes: [nodes[0], nodes[1], {...a, prerequisites}]})).status, 400);
		assert.deepEqual(await read(), saved);
	}
	assert.equal((await put({status: "archived"})).status, 200);
	assert.equal((await put({nodes: []})).status, 400);
	assert.equal((await put({title: "Changed"})).status, 400);
	assert.equal((await put({status: "active", modules: []})).status, 400);
	assert.deepEqual((await read()).nodes, nodes);
	const { POST } = await import("../app/api/goals/[id]/sessions/route.ts");
	assert.equal((await POST(new Request(url + "/sessions", {method:"POST", body:JSON.stringify({nodeId:a.id})}), ctx)).status, 400);
	const { DELETE } = await import("../app/api/goals/[id]/route.ts");
	assert.equal((await DELETE(new Request(url, {method: "DELETE"}), ctx)).status, 400);
	assert.throws(() => server.unlinkGoalContent(goal.id, "session", session.chatId), /archived/);
	assert.throws(() => server.linkGoalContent(goal.id, "session", session.chatId), /archived/);
	assert.equal((await put({status: "active"})).status, 200);
});

it("offers only requested tips in quiet mode and respects each goal's chosen topics", async () => {
	const { coachHints } = await import("../src/core/goals/coach.ts");
	const goal = server.createGoal({kind: "learning_goal", title: "Advice", subject: "Tips", topics: ["One"]});
	const data = server.getGoalWithReadiness(goal.id)!;
	data.readiness.dueCounts.blindRetest = 2;
	assert.ok(coachHints(data, false).some(h => h.topic === "review"));
	data.goal.coachPreferences = {mode: "quiet", topics: ["review"]};
	assert.deepEqual(coachHints(data, false), []);
	assert.deepEqual(coachHints(data, true).map(h => h.topic), ["review"]);
	data.goal.coachPreferences = {mode: "active", topics: ["goals"]};
	assert.deepEqual(coachHints(data, false).map(h => h.topic), ["goals"]);
});

it("keeps coach preferences local to a goal and rejects stale undo without rolling back evidence", async () => {
	const { POST } = await import("../app/api/goals/[id]/architect/route.ts");
	const goal = server.createGoal({kind: "learning_goal", title: "Coach", subject: "Coach", topics: ["One", "Two"]});
	const act = (body: object) => POST(new Request("http://localhost/api/goals/" + goal.id + "/architect", {
		method: "POST", body: JSON.stringify(body),
	}), {params: Promise.resolve({id: goal.id})});
	const read = () => server.getGoalWithReadiness(goal.id)!.goal;
	const preferences = {mode: "quiet", topics: ["review"]};
	assert.equal((await act({action: "coach_preferences", preferences})).status, 200);
	assert.deepEqual(read().coachPreferences, preferences);
	assert.equal((await act({action: "coach_preferences", preferences: {mode: "auto", topics: []}})).status, 400);
	const draft = { modules: goal.modules, nodes: [goal.nodes[0]!], scopeContract: goal.scopeContract };
	const before = server.getLearnerMemorySnapshot().evidence;
	server.stores.goalsStore.saveGoal({...read(), draftPlan: draft});
	const send = (action: string, revision = read().updatedAt) => act({ action, revision });
	assert.equal((await send("discard_draft")).status, 200);
	assert.deepEqual(read().nodes, goal.nodes);
	assert.equal(read().draftPlan, undefined);
	const apply = () => act({action: "apply_draft", draft, revision: read().updatedAt});
	assert.equal((await apply()).status, 200);
	assert.equal(read().nodes.length, 1);
	assert.equal((await send("undo_draft")).status, 200);
	assert.deepEqual(read().nodes, goal.nodes);
	assert.equal((await send("undo_draft")).status, 409);
	assert.equal((await apply()).status, 200);
	const old = read().updatedAt;
	server.updateGoal(goal.id, { nodes: [{...read().nodes[0]!, title: "Edited"}] });
	assert.equal((await act({action: "apply_draft", draft, revision: old})).status, 409);
	assert.equal((await send("undo_draft", old)).status, 409);
	assert.equal((await send("undo_draft")).status, 409);
	assert.equal(read().nodes[0]?.title, "Edited");
	assert.deepEqual(server.getLearnerMemorySnapshot().evidence, before);
});

it("rejects cyclic manual drafts without silently removing edges", async () => {
	const goal = server.createGoal({kind: "learning_goal", title: "Graph", subject: "Math", topics: ["X", "Y"]});
	const nodes = goal.nodes.map((node, i) => ({...node, prerequisites: [goal.nodes[1-i]!.id]}));
	const { POST } = await import("../app/api/goals/route.ts");
	const response = await POST(new Request("http://localhost/api/goals", {
		method: "POST", body: JSON.stringify({title: "Loop", modules: goal.modules, nodes}),
	}));
	assert.equal(response.status, 400);
	await assert.rejects(server.runGoalArchitect(goal.id, {
		type: "apply_draft", draft: {modules: goal.modules, nodes, scopeContract: goal.scopeContract},
	}), /cycle/);
	assert.deepEqual(server.getGoalWithReadiness(goal.id)?.goal.nodes, goal.nodes);
});

it("rejects malformed prerequisites and duplicate chapter IDs on creation", async () => {
	const { POST } = await import("../app/api/goals/route.ts");
	const chapter = {id: "m", title: "Math"};
	for (const patch of [
		{nodes: [{id: "a", title: "A", prerequisites: 3}]},
		{modules: [chapter, chapter]},
	]) {
		const response = await POST(new Request("http://localhost/api/goals", {
			method: "POST", body: JSON.stringify({title: "Invalid", ...patch}),
		}));
		assert.equal(response.status, 400);
	}
});

it("keeps B and its progress when positional IDs shift after deleting A", async () => {
	const goal = server.createGoal({kind: "learning_goal", title: "Positions", subject: "Positions", topics: ["A", "B", "C"]});
	const [, b, c] = goal.nodes;
	assert(b && c);
	await server.updateGoal(goal.id, {nodes: [{...b, prerequisites: []}, c]});
	await server.runGoalArchitect(goal.id, {type: "generate_manual", topics: ["B", "D", "E"]});
	const saved = server.getGoalWithReadiness(goal.id)!.goal;
	const [first, second, third] = saved.nodes;
	assert(first && second && third);
	assert.equal(first.id, b.id);
	assert.deepEqual(first.competencyIds, b.competencyIds);
	assert.equal(new Set(saved.nodes.map(n => n.id)).size, 3);
	assert.deepEqual(saved.nodes.map(n => n.prerequisites), [[], [first.id], [second.id]]);
	for (const node of saved.nodes) {
		const comp = server.getLearnerMemorySnapshot().competencies.find(x => x.id === node.competencyIds[0]);
		assert.equal(comp?.topic, node.title);
		assert.ok(comp?.roadmapNodeIds.includes(node.id));
	}
});

it("blocks simulation creation for archived plans, including archival before save", async () => {
	const { POST } = await import("../app/api/exams/simulations/route.ts");
	const goal = server.createGoal({kind: "learning_goal", title: "Exam", subject: "Math", topics: ["A"]});
	const input = {goalId: goal.id, templateOnly: true};
	const pending = server.createMockExamSimulation(input);
	const archived = server.updateGoal(goal.id, {status: "archived"});
	await assert.rejects(pending, /archived/);
	const response = await POST(new Request("http://localhost/api/exams/simulations", {
		method: "POST", body: JSON.stringify(input),
	}));
	assert.equal(response.status, 400);
	assert.deepEqual(server.listExamSimulations(), []);
	assert.deepEqual(server.stores.goalsStore.getGoal(goal.id), archived);
});

it("keeps materials and timestamps unchanged when archived before or during extraction", async () => {
	const { POST } = await import("../app/api/goals/[id]/architect/route.ts");
	const goal = server.createGoal({kind: "learning_goal", title: "Materials", subject: "Math"});
	const { ref } = server.storeAttachment({bytes: Buffer.from("Synthetic"), filename: "lesson.txt", dataDir: DATA_DIR});
	const pending = server.attachMaterialToGoal(goal.id, ref.id);
	const archived = server.updateGoal(goal.id, {status: "archived"});
	await assert.rejects(pending, /archived/);
	const response = await POST(new Request("http://localhost/api/goals/" + goal.id + "/architect", {
		method: "POST", body: JSON.stringify({action: "attach_material", attachmentId: ref.id}),
	}), {params: Promise.resolve({id: goal.id})});
	assert.equal(response.status, 400);
	assert.deepEqual(server.stores.goalsStore.getGoal(goal.id), archived);
});
