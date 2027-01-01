import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-d04-backup-"));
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
	getDailyGoalSnapshot,
	setDailyGoalMinutes,
} = await import("../src/server/daily-goal.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(root, { recursive: true, force: true });
});

const { createGoal, deleteGoal, updateGoal } = await import("../src/server/goals.ts");
const { GET, POST } = await import("../app/api/weekly-plan/route.ts");
const { planWeek } = await import("../src/core/weekly-plan.ts");
const read = async () => (await GET()).json();
const post = (body: unknown) => POST(new Request("http://localhost/api/weekly-plan", {
	method: "POST", body: JSON.stringify(body),
}));

test("only confirmed plans change D10 and stale or invalid writes leave time intact", async () => {
	const goal = createGoal({ kind: "learning_goal", title: "Algebra", subject: "Math" });
	setDailyGoalMinutes(45);
	addDailyGoalExternalEntry({ minutes: 15 });
	const view = await read();
	assert.equal(view.learned, 15);
	assert.equal(view.target, 45);
	const settings = { availability: Array(7).fill(60), unit: 25, review: 0, mock: 0, daysOff: [], deadlines: [] };
	const proposal = planWeek(settings, view.goals, view.today, 55, 15);
	const request = { action: "accept", revision: null, target: 55, settings, units: proposal.units, today: view.today, previousTarget: 45 };
	assert.equal((await post({ ...request, settings: { ...settings, unit: 0 } })).status, 400);
	assert.equal((await post({ ...request, units: [] })).status, 409);
	assert.equal((await read()).target, 45);
	assert.equal((await post(request)).status, 200);
	assert.equal((await post(request)).status, 409);
	assert.equal(getDailyGoalSnapshot().dailyGoalMinutes, 55);
	assert.equal(getDailyGoalSnapshot().totalMinutes, 15);
	assert.equal((await read()).units[0].goalId, goal.id);
});

test("move, release, backup merge and deletion preserve independent learning time", async () => {
	const initial = await read();
	const move = { action: "move", today: initial.today, revision: initial.revision, index: 0, goalId: initial.goals[0].id };
	assert.equal((await post({ ...move, date: "2000-01-01" })).status, 400);
	assert.equal((await post({ ...move, date: null })).status, 200);
	const free = await read();
	assert.equal(free.units[0].date, null);
	const backup = await createBackupSnapshotV2Async({ dataDir, reason: "manual" });
	assert.equal((await post({ ...move, revision: free.revision, date: initial.today })).status, 200);
	await restoreBackupSnapshotV2Async({ id: backup.id, dataDir, mode: "merge" });
	assert.equal((await read()).units[0].date, initial.today);
	await restoreBackupSnapshotV2Async({ id: backup.id, dataDir, mode: "replace" });
	assert.equal((await read()).units[0].date, null);
	deleteGoal(initial.goals[0].id);
	assert.deepEqual((await read()).units, []);
	assert.notEqual((await read()).revision, free.revision);
	assert.equal(getDailyGoalSnapshot().totalMinutes, 15);
});

test("rendered weekly plan keeps the original order when declined and persists only on acceptance", async () => {
	const { parseHTML } = await import("linkedom");
	const { window, document } = parseHTML("<html><body><div id='root'></div></body></html>");
	const { act } = await import("react");
	const { WeeklyPlan } = await import("../components/exams/weekly-plan.tsx");
	createGoal({ kind: "learning_goal", title: "Geometry", subject: "Math" });
	createGoal({ kind: "learning_goal", title: "History", subject: "History" });
	const initial = await read();
	const globals = { window, document, self: window, HTMLElement: window.HTMLElement, Node: window.Node,
		IS_REACT_ACT_ENVIRONMENT: true, fetch: async (_url: string, init?: RequestInit) => init?.body ? post(JSON.parse(String(init.body))) : GET() };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const { createRoot } = await import("react-dom/client");
	const ui = createRoot(document.querySelector("#root")!);
	async function click(label: string) {
		const button = [...document.querySelectorAll("button")].find(b => b.textContent === label);
		assert.ok(button, label);
		await act(async () => button.click());
	}
	try {
		await act(async () => ui.render(<WeeklyPlan initial={initial} />));
		await click("Review changes");
		assert.match(document.body.textContent!, /Geometry/);
		await click("Accept plan");
		const accepted = await read();
		assert.equal(accepted.units.length, 2);
		addDailyGoalExternalEntry({ minutes: 40 });
		await click("Refresh time");
		assert.match(document.body.textContent!, /25 min over budget/);
		await click("Review changes");
		assert.match(document.body.textContent!, /55 min/);
		await click("Keep current plan");
		assert.deepEqual((await read()).units, accepted.units);
		await click("Review changes");
		await click("Accept plan");
		assert.notDeepEqual((await read()).units, accepted.units);
	} finally {
		await act(async () => ui.unmount());
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});

test("two stored exams on the same day conflict and moves cannot bypass days off or deadlines", async () => {
	const { addDailyGoalDays } = await import("../src/core/daily-goal.ts");
	const { today } = await read();
	const examDate = addDailyGoalDays(today, 2);
	const tomorrow = addDailyGoalDays(today, 1);
	for (const title of ["Physics", "Chemistry"]) createGoal({ kind: "exam", title, subject: title, examDate });
	const view = await read();
	const settings = { availability: Array(7).fill(60), unit: 20, review: 0, mock: 0, daysOff: [tomorrow], deadlines: [] };
	const proposal = planWeek(settings, view.goals, today, null, view.learned);
	assert.ok(proposal.conflicts.some(message => message.includes("Physics") && message.includes("Chemistry") && message.includes(examDate)));
	const accepted = await post({ action: "accept", today, settings, target: null, previousTarget: view.target,
		revision: view.revision, units: proposal.units });
	assert.equal(accepted.status, 200);
	const saved = await read();
	const move = { action: "move", today, revision: saved.revision, index: 0, goalId: saved.units[0].goalId };
	for (const date of [tomorrow, examDate, "2027-02-29"]) assert.equal((await post({ ...move, date })).status, 400);
	assert.deepEqual((await read()).units, saved.units);
	assert.equal(getDailyGoalSnapshot().dailyGoalMinutes, null);
});

test("an earlier exam warns about saved late sessions without moving them", async () => {
	const { addDailyGoalDays } = await import("../src/core/daily-goal.ts");
	const { renderToStaticMarkup } = await import("react-dom/server");
	const { WeeklyPlan } = await import("../components/exams/weekly-plan.tsx");
	const before = await read();
	const tomorrow = addDailyGoalDays(before.today, 1);
	const exam = createGoal({ kind: "exam", title: "Optics", subject: "Physics", examDate: addDailyGoalDays(before.today, 4) });
	const view = await read();
	const settings = { availability: Array(7).fill(240), unit: 20, review: 0, mock: 0, daysOff: [view.today], deadlines: [] };
	const { units } = planWeek(settings, view.goals, view.today, null, view.learned);
	assert.equal((await post({ action: "accept", today: view.today, settings, target: null, previousTarget: view.target,
		revision: view.revision, units })).status, 200);
	assert.equal(units.find(u => u.goalId === exam.id)?.date, tomorrow);
	updateGoal(exam.id, { examDate: tomorrow });
	const changed = await read();
	assert.match(renderToStaticMarkup(<WeeklyPlan initial={changed} />), /Optics.+on or after.+deadline/);
	assert.deepEqual(changed.units, units);
});

test("archiving a goal invalidates a move even when the shifted index still matches the goal", async () => {
	for (const goal of (await read()).goals) updateGoal(goal.id, { status: "archived" });
	for (const title of ["English", "French"]) createGoal({ kind: "learning_goal", title, subject: title });
	const view = await read();
	const settings = { availability: Array(7).fill(240), unit: 25, review: 10, mock: 30, daysOff: [], deadlines: [] };
	const { units } = planWeek(settings, view.goals, view.today, null, view.learned);
	assert.equal((await post({ action: "accept", today: view.today, settings, target: null, previousTarget: view.target,
		revision: view.revision, units })).status, 200);
	const saved = await read();
	const move = { action: "move", today: view.today, revision: saved.revision, index: 2, goalId: saved.units[2].goalId, date: null };
	assert.equal(saved.units[2].kind, "study");
	updateGoal(saved.units[0].goalId, { status: "archived" });
	const changed = await read();
	assert.equal(changed.units[2].kind, "mock");
	assert.equal((await post(move)).status, 409);
	assert.deepEqual((await read()).units, changed.units);
});

test("current plan shows saved units, not the shortage from a new proposal", async () => {
	const { renderToStaticMarkup } = await import("react-dom/server");
	const { WeeklyPlan } = await import("../components/exams/weekly-plan.tsx");
	const saved = await read();
	// A new goal increases demand without changing any accepted assignments.
	createGoal({ kind: "learning_goal", title: "Literature", subject: "English" });
	const changed = await read();
	assert.deepEqual(changed.units, saved.units);
	const availability = Array(7).fill(0);
	availability[(new Date(changed.today + "T12:00Z").getUTCDay() + 6) % 7] = changed.learned + 65;
	changed.settings.availability = availability;
	assert.ok(planWeek(changed.settings, changed.goals, changed.today, null, changed.learned).conflicts.length);
	assert.doesNotMatch(renderToStaticMarkup(<WeeklyPlan initial={changed} />), /min do not fit/);
});
