import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createEmptyActivityIndex } from "../src/core/activity/index-model.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "activity-service-"));
process.env.LH_DATA_DIR = root;
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
assert.ok(bootstrapProfileStorage(root).ok);
const { stores } = await import("../src/server/stores.ts");
const { getOrBuildActivityIndex } = await import("../src/server/activity-index.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(root, { recursive: true, force: true });
});

test("a stale profile rebuilds once, retries a failed write and preserves the source", t => {
	const { id } = stores.chatStore.createChat("Test");
	stores.chatStore.saveMessages(id, [{ id: "u", role: "user", timestamp: Date.now(), content: "Test" }]);
	const source = stores.chatStore.getChat(id);
	const legacy = createEmptyActivityIndex("2025-01-01T00:00:00Z");
	Reflect.deleteProperty(legacy, "calculationVersion");
	stores.activityIndexStore.writeIndex(legacy);
	const write = t.mock.method(stores.activityIndexStore, "writeIndex", () => { throw new Error("write failed"); });
	assert.throws(() => getOrBuildActivityIndex(), /write failed/);
	assert.deepEqual(stores.activityIndexStore.readIndex(), legacy);
	write.mock.restore();
	const scan = t.mock.method(stores.chatStore, "listChats");
	const updated = getOrBuildActivityIndex();
	assert.equal(updated.sessionWatermarks[id]?.messageCount, 1);
	assert.deepEqual(getOrBuildActivityIndex(), updated);
	assert.equal(scan.mock.callCount(), 1);
	assert.deepEqual(stores.chatStore.getChat(id), source);
});

test("editing a grade at night keeps study time at submission across all projections", async t => {
	const { createMockExamSimulation, overrideExamSimulationTaskScore } = await import("../src/server/exam-sim.ts");
	const { recalculateExamGrading } = await import("../src/core/exams-sim/scoring.ts");
	const { applyExamSimToActivityIndex, projectActivityInsights, rebuildActivityIndex } = await import("../src/core/activity/index-model.ts");
	const exam = await createMockExamSimulation({ sourceMode: "prompt", title: "Test", subject: "Physics", templateOnly: true });
	const submittedAt = new Date(2027, 0, 1, 10).toISOString();
	const grading = recalculateExamGrading(exam.tasks, [], { gradedAt: submittedAt, model: "test", overallFeedback: "Review" });
	const original = stores.examSimStore.saveSimulation({
		...exam, status: "graded", submittedAt, updatedAt: submittedAt, grading, elapsedSeconds: 600,
	});
	const initial = rebuildActivityIndex({ chats: [], examSims: [original] });
	const now = new Date(2027, 0, 2, 21);
	t.mock.timers.enable({ apis: ["Date"], now });
	await overrideExamSimulationTaskScore(exam.id, exam.tasks[0]!.id, 1, "Correction");
	const edited = stores.examSimStore.getSimulation(exam.id)!;
	assert.equal(edited.submittedAt, submittedAt);
	assert.equal(edited.updatedAt, now.toISOString());
	const rebuilt = rebuildActivityIndex({ chats: [], examSims: [edited] });
	const incremental = applyExamSimToActivityIndex(initial, edited);
	assert.deepEqual(incremental.examSimWatermarks, rebuilt.examSimWatermarks);
	for (const index of [initial, rebuilt, incremental]) {
		assert.equal(index.days["2027-01-01"]?.examSimMinutes, 10);
		assert.deepEqual([index.hourMinutes[10], index.hourMinutes[21]], [10, 0]);
		const result = projectActivityInsights({ index, now, subjectFilter: "Physics", competencies: [], evidence: [] });
		assert.deepEqual([result.hourMinutes[10], result.hourMinutes[21]], [10, 0]);
	}
});

test("older exams without a submission use stable start or creation time", async () => {
	const { createMockExamSimulation } = await import("../src/server/exam-sim.ts");
	const { rebuildActivityIndex } = await import("../src/core/activity/index-model.ts");
	const exam = await createMockExamSimulation({ sourceMode: "prompt", title: "Test", subject: "Physics", templateOnly: true });
	for (const startedAt of [new Date(2027, 0, 1, 9).toISOString(), undefined]) {
		const sim = { ...exam, status: "graded" as const, elapsedSeconds: 600, startedAt,
			createdAt: new Date(2027, 0, 1, 8).toISOString(), updatedAt: new Date(2027, 0, 2, 20).toISOString() };
		const index = rebuildActivityIndex({ chats: [], examSims: [sim] });
		assert.equal(index.days["2027-01-01"]?.examSimMinutes, 10);
		assert.equal(index.hourMinutes[startedAt ? 9 : 8], 10);
	}
});
