import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import type { Watchpoint } from "../src/core/contracts/learner.ts";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m5-a08-"));
process.env.LH_DATA_DIR = tempDir;
process.env.LH_AUTH_FILE = path.join(tempDir, "auth.json");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
bootstrapProfileStorage(tempDir);

const { createGoal, getDashboardSnapshot, getGoalWithReadiness, launchGoalSession, stores, updateGoal } =
	await import("../src/server/index.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(tempDir, { recursive: true, force: true });
});

it("parses padded, repeated and empty skip IDs identically on both endpoints", async () => {
	const { GET: dashboard } = await import("../app/api/dashboard/route.ts");
	const { GET: learner } = await import("../app/api/learner/recommendations/route.ts");
	const query = "?skip=%20starter:practice%20,,starter:practice%20,%20starter:exam,";
	const today = await (await dashboard(new Request("http://localhost/api/dashboard" + query))).json();
	const next = await (await learner(new Request("http://localhost/api/learner/recommendations" + query))).json();
	assert.deepEqual(today.recommendationsByBudget, next.recommendations);
	assert.deepEqual(next.recommendations["25"].map((a: { id: string }) => a.id), ["starter:teach"]);
});

it("keeps the estimate, offers a short warm-up, and selects shared skills only once", () => {
	const now = new Date("2099-01-01T10:00:00Z");
	const input = { kind: "exam" as const, subject: "Chemistry", topics: ["Redox"] };
	const near = createGoal({ ...input, title: "Tomorrow", examDate: "2099-01-02" });
	const later = createGoal({ ...input, title: "Later", examDate: "2099-02-02" });
	const node = near.nodes[0]!;
	const cid = node.competencyIds[0]!;
	assert.deepEqual(later.nodes[0]!.competencyIds, [cid]);
	const today = () => getDashboardSnapshot(now).recommendationsByBudget;
	const first = today();
	const skipped = getDashboardSnapshot(now, new Set(["starter:practice"]));
	assert.equal(skipped.recommendationsByBudget["10"][0]?.goalId, near.id);
	assert.equal(first["10"][0]?.id, "starter:practice");
	assert.equal(first["10"][1]?.goalId, near.id);
	assert.equal(first["10"][1]?.estimatedMinutes, node.estimatedMinutes);
	assert.equal(getDashboardSnapshot(now).heatmap12Weeks.length, 84);
	assert.equal(first["45"].filter(a => a.competencyIds?.includes(cid)).length, 1);
	stores.learnerStore.saveWatchpoints([{
		id: "redox-gap", title: "Signs", subject: near.subject, topic: node.title, pattern: "Signs",
		competencyIds: [cid], status: "active", source: "manual", missClass: "discrimination",
		evidenceIds: [], createdAt: now.toISOString(), updatedAt: now.toISOString(),
	}]);
	const due = today();
	for (const actions of Object.values(due)) {
		assert.ok(Array.isArray(actions), "Each returned budget must have a recommendation list");
		assert.equal(actions[0]?.kind, "blind_retest");
		assert.match(actions[0]!.reason, /Tomorrow/);
		assert.equal(actions.filter(a => a.competencyIds?.includes(cid)).length, 1);
	}
	updateGoal(near.id, { status: "archived" });
	assert.equal(today()["10"][0]?.goalId, later.id);
	updateGoal(later.id, { status: "archived" });
	assert.ok(today()["45"].every(a => !a.competencyIds?.includes(cid)));
	assert.equal(getDashboardSnapshot(now).memorySummary.dueBlindRetests, 0);
	updateGoal(near.id, { status: "active" });
	assert.equal(today()["10"][0]?.goalId, near.id);
	assert.equal(stores.learnerStore.listWatchpoints().length, 1);
	const other = createGoal({ ...input, title: "Other", topics: ["Acids"] });
	const alternatives = getDashboardSnapshot(now, new Set(["blind_retest:" + cid])).recommendationsByBudget["25"];
	assert.ok(alternatives.some(a => a.goalId === other.id));
	assert.ok(!alternatives.some(a => a.competencyIds?.includes(cid)));
});

it("uses the supplied clock and the same refresh intent through session launch", () => {
	const goal = createGoal({ kind: "learning_goal", subject: "Physics", title: "Motion", topics: ["Velocity"] });
	const node = goal.nodes[0]!;
	stores.learnerStore.appendEvidence({
		id: "proof", dedupeKey: "a08:proof", at: "2099-01-01T00:00:00Z", sourceKind: "practice",
		goalId: goal.id, roadmapNodeId: node.id, subject: goal.subject, topic: node.title,
		competencyIds: node.competencyIds, questionMode: "composition", promptSummary: "Find the velocity",
		original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Correct", gradingMethod: "ai_assessment" },
		adjustments: [],
	});
	const now = new Date("2099-02-01T00:00:00Z");
	assert.deepEqual(getDashboardSnapshot(now).achievements, [{
		id: node.competencyIds[0], title: node.title, subject: "Physics",
		at: "2099-01-01T00:00:00Z", proofCount: 1,
	}]);
	const action = getDashboardSnapshot(now).recommendationsByBudget["10"].find(a => a.goalId === goal.id);
	assert.equal(action?.kind, "refresh_check");
	const mode = getGoalWithReadiness(goal.id, now)!.readiness.nextRecommendedMode;
	assert.equal(mode, "refresh_check");
	const { chatId } = launchGoalSession(goal.id, { nodeId: node.id, mode: mode! });
	assert.equal(stores.chatStore.getChat(chatId)?.learningContext?.sessionIntent, mode);
	assert.notEqual(launchGoalSession(goal.id, { nodeId: node.id, mode: mode! }).chatId, chatId);
	updateGoal(goal.id, { status: "archived" });
	assert.deepEqual(getDashboardSnapshot(now).achievements, []);
});

it("keeps mixed watchpoints relevant without drilling archived skills or splitting the watchpoint", async () => {
	const { buildRecommendationSnapshot } = await import("../src/core/learner/recommendations.ts");
	const input = { kind: "learning_goal" as const, subject: "Math" };
	const active = createGoal({ ...input, title: "Angles", topics: ["Sine"] });
	const other = createGoal({ ...input, title: "Ratios", topics: ["Cosine"] });
	const ids = [active, other].map(g => g.nodes[0]!.competencyIds[0]!);
	const wp: Watchpoint = {
		id: "mixed", title: "Ratios", subject: input.subject, topic: "Trig", pattern: "Swapped ratios",
		competencyIds: ids, status: "active", source: "manual", missClass: "discrimination",
		evidenceIds: [], createdAt: active.createdAt, updatedAt: active.updatedAt,
	};
	stores.learnerStore.saveWatchpoints([wp]);
	updateGoal(other.id, { status: "archived" });
	const today = getDashboardSnapshot();
	assert.equal(today.memorySummary.activeWatchpoints, 1);
	assert.equal(getGoalWithReadiness(active.id)!.readiness.dimensions.activeWatchpoints.count, 1);
	const check = today.recommendationsByBudget["10"].find(a => a.goalId === active.id);
	assert.ok(check?.launch.type === "create_session");
	assert.deepEqual(check.launch.learningContext?.hiddenWatchpointIds, [wp.id]);
	assert.deepEqual(check.competencyIds, [ids[0]]);
	// Isolate drill eligibility from the independent-test priority guard.
	const drills = () => buildRecommendationSnapshot({
		goals: [active, other].map(g => getGoalWithReadiness(g.id)!),
		competencies: [], watchpoints: stores.learnerStore.listWatchpoints(), flashcards: today.flashcards,
	}).recommendations["25"].filter(a => a.kind === "contrast_drill");
	assert.deepEqual(drills(), []);
	updateGoal(active.id, { status: "archived" });
	assert.equal(getDashboardSnapshot().memorySummary.activeWatchpoints, 0);
	updateGoal(other.id, { status: "active" });
	assert.equal(getDashboardSnapshot().memorySummary.activeWatchpoints, 1);
	updateGoal(active.id, { status: "active" });
	assert.deepEqual(drills().map(a => a.competencyIds), [ids]);
	assert.deepEqual(stores.learnerStore.listWatchpoints(), [wp]);
});
