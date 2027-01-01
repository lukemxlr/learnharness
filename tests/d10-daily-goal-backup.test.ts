import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-d10-backup-"));
const dataDir = path.join(root, "profile");
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const boot = bootstrapProfileStorage(dataDir);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed: ${boot.code}: ${boot.error}`);

const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const {
	createBackupSnapshotV2Async,
	restoreBackupSnapshotV2Async,
} = await import("../src/server/backups-v2.ts");
const {
	addDailyGoalExternalEntry,
	deleteDailyGoalEntry,
	getDailyGoalSnapshot,
	setDailyGoalMinutes,
} = await import("../src/server/daily-goal.ts");
const { subscribe } = await import("../src/core/events.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(root, { recursive: true, force: true });
});

function local(day: number, hour: number, minute: number): Date {
	return new Date(2026, 11, day, hour, minute, 0, 0);
}

test("E03 error notes merge independently and survive replacement", async () => {
	const {saveErrorNote,listErrorNotes}=await import("../src/server/error-notes.ts");
	const {createGoal,updateGoal,getGoalWithReadiness}=await import("../src/server/goals.ts");
	const goal=createGoal({kind:"learning_goal",title:"Ratios",subject:"Math",topics:["Units"]});
	const criterion={nodeId:goal.nodes[0]!.id,proof:"application",weight:1};
	updateGoal(goal.id,{milestones:[criterion]});
	updateGoal(goal.id,{milestones:[{...criterion,weight:3}]});
	const first=saveErrorNote({id:crypto.randomUUID(),task:"Ratio",causes:["Calculation","Units"]})!;
	const backup=await createBackupSnapshotV2Async({dataDir,reason:"manual"});
	saveErrorNote({...first,correction:"Convert units first"});
	saveErrorNote({id:crypto.randomUUID(),task:"Signs"});
	await restoreBackupSnapshotV2Async({id:backup.id,dataDir,mode:"merge"});
	assert.equal(listErrorNotes().length,2);
	assert.equal(listErrorNotes().find(note=>note.id===first.id)?.correction,"Convert units first");
	await restoreBackupSnapshotV2Async({id:backup.id,dataDir,mode:"replace"});
	assert.deepEqual(listErrorNotes(),[first]);
	const restored=getGoalWithReadiness(goal.id)!.goal;
	assert.equal(restored.milestones?.[0]?.weight,3);
	assert.deepEqual(restored.milestoneHistory?.[0]?.criteria,[criterion]);
});

test("D10 daily goal, timer entries, external time and corrections survive replicate and merge restores", async () => {
	const day = "2026-12-29";
	setDailyGoalMinutes(50, local(29, 10, 0));
	addDailyGoalExternalEntry({ minutes: 20, date: day, startTime: "09:00", activity: "Backup original" }, local(29, 10, 1));
	const original = getDailyGoalSnapshot({ date: day, now: local(29, 12, 0) });
	assert.equal(original.totalMinutes, 20);
	const originalEntryId = original.entries[0]!.id;
	const backup = await createBackupSnapshotV2Async({ dataDir, reason: "manual" });
	assert.ok(backup.id);

	deleteDailyGoalEntry(originalEntryId, local(29, 10, 2));
	addDailyGoalExternalEntry({ minutes: 30, date: day, startTime: "09:10", activity: "After backup" }, local(29, 10, 3));
	setDailyGoalMinutes(75, local(29, 10, 4));
	const localBefore = getDailyGoalSnapshot({ date: day, now: local(29, 12, 0) });
	assert.equal(localBefore.totalMinutes, 30);
	assert.equal(localBefore.entries.length, 1);
	assert.equal(localBefore.dailyGoalMinutes, 75);

	const restoreTargetFlags: Array<boolean | undefined> = [];
	const unsubscribe = subscribe((event) => {
		if (event.type === "daily-goal-changed") restoreTargetFlags.push(event.targetChanged);
	});
	try {
		await restoreBackupSnapshotV2Async({ id: backup.id, dataDir, mode: "merge" });
		const merged = getDailyGoalSnapshot({ date: day, now: local(29, 12, 0) });
		assert.equal(merged.dailyGoalMinutes, 75, "newer local goal survives merge");
		assert.equal(merged.entries.length, 2, "merge keeps backup-only and local-only time entries");
		assert.deepEqual(merged.entries.map((entry) => entry.activity).sort(), ["After backup", "Backup original"]);
		assert.equal(merged.totalMinutes, 40);

		await restoreBackupSnapshotV2Async({ id: backup.id, dataDir, mode: "replace" });
		const replaced = getDailyGoalSnapshot({ date: day, now: local(29, 12, 0) });
		assert.equal(replaced.dailyGoalMinutes, 50);
		assert.equal(replaced.entries.length, 1);
		assert.equal(replaced.entries[0]!.activity, "Backup original");
		assert.equal(replaced.totalMinutes, 20);
	} finally {
		unsubscribe();
	}
	assert.deepEqual(restoreTargetFlags, [true, true], "restores tell other clients that the profile target may have changed");
});
