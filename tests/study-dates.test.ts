import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseHTML } from "linkedom";
import { act, createElement } from "react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { examCountdownDays, formatDaysCountdown, isPastDateKey, todayDateKey, useDeviceDay } from "../components/ui/study-format.ts";
import { daysUntilDate } from "../src/core/goals/readiness.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "study-dates-"));
process.env.LH_DATA_DIR = root;
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
assert.ok(bootstrapProfileStorage(root).ok);
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(root, { recursive: true, force: true });
});

test("countdown and both validators agree across local midnight and DST", async () => {
	const { isPastExamDate } = await import("../src/server/goals.ts");
	for (const hour of [0, 23]) {
		const now = new Date(2027, 0, 1, hour, 30);
		const today = todayDateKey(now);
		assert.equal(today, "2027-01-01");
		assert.equal(isPastDateKey(today, now), false);
		assert.equal(isPastExamDate(today, now), false);
		assert.equal(formatDaysCountdown(daysUntilDate(today, now)), "Exam today");
		assert.equal(daysUntilDate("2026-12-31", now), -1);
	}
	assert.equal(daysUntilDate("2026-03-30", new Date(2026, 2, 28, 23)), 2);
	assert.equal(daysUntilDate("2026-10-26", new Date(2026, 9, 24, 23)), 2);
});

test("remote create, edit and dashboard use the device's day at the same instant", async t => {
	const { POST } = await import("../app/api/goals/route.ts");
	const { PUT } = await import("../app/api/goals/[id]/route.ts");
	const { GET } = await import("../app/api/dashboard/route.ts");
	t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T23:30:00Z") });
	const request = (offset: number, method = "GET", examDate?: string) =>
		new Request("http://localhost/", {
			method, headers: { "x-lh-timezone-offset": String(offset) },
			body: examDate ? JSON.stringify({ title: "Test", examDate }) : undefined,
		});
	assert.equal((await POST(request(-60, "POST", "2026-12-31"))).status, 400);
	const created = await POST(request(300, "POST", "2026-12-31"));
	assert.equal(created.status, 201);
	const { goal } = await created.json();
	const params = Promise.resolve({ id: goal.id });
	assert.equal((await PUT(request(-60, "PUT", "2027-01-01"), { params })).status, 200);
	assert.equal((await PUT(request(-60, "PUT", "2026-12-31"), { params })).status, 400);
	for (const [offset, days] of [[-60, 0], [300, 1]] as const) {
		const snapshot = await (await GET(request(offset))).json();
		assert.equal(snapshot.examDay, days === 0 ? "2027-01-01" : "2026-12-31");
		assert.equal(snapshot.exams[0].readiness.daysRemaining, days);
	}
});

test("hydration preserves server markup before switching to the learner's day", async t => {
	const { createGoal, getGoalWithReadiness } = await import("../src/server/goals.ts");
	t.mock.timers.enable({ apis: ["Date"], now: new Date(2027, 0, 1, 0, 30) });
	const goal = createGoal({ kind: "exam", title: "Test", subject: "Math", examDate: "2027-01-01" });
	const exam = getGoalWithReadiness(goal.id, new Date(), undefined, "2026-12-31")!;
	function Countdown() {
		return formatDaysCountdown(examCountdownDays(exam, useDeviceDay()));
	}
	const markup = renderToString(createElement(Countdown));
	assert.equal(markup, "1 day left");
	const { window, document } = parseHTML(`<html><body><main>${markup}</main></body></html>`);
	const container = document.querySelector("main")!;
	const errors: unknown[] = [];
	Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });
	let client: ReturnType<typeof hydrateRoot> | undefined;
	try {
		await act(async () => {
			client = hydrateRoot(container, createElement(Countdown), { onRecoverableError: e => errors.push(e) });
		});
		assert.deepEqual(errors, []);
		assert.equal(container.textContent, "Exam today");
	} finally {
		await act(async () => client?.unmount());
		for (const key of ["window", "document", "IS_REACT_ACT_ENVIRONMENT"]) Reflect.deleteProperty(globalThis, key);
	}
});
