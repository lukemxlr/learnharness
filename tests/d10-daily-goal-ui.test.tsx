import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { DailyGoalSnapshot } from "../src/core/index.ts";
import { DailyGoal } from "../components/dashboard/daily-goal.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let restore: (() => void) | undefined;

function todayKey(): string {
	const now = new Date();
	return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function makeSnapshot(over: Partial<DailyGoalSnapshot> = {}): DailyGoalSnapshot {
	const base: DailyGoalSnapshot = {
		date: todayKey(),
		today: todayKey(),
		msUntilMidnight: 3600000,
		goalId: null,
		dailyGoalMinutes: 60,
		totalMinutes: 30,
		remainingMinutes: 30,
		progress: 0.5,
		goalReached: false,
		timedMinutes: 30,
		untimedMinutes: 0,
		correctionMinutes: 0,
		overlapMinutes: 0,
		basis: { estimatedMinutes: 0, timerMinutes: 0, externalMinutes: 30, correctionMinutes: 0, overlapMinutes: 0 },
		timer: { status: "idle", elapsedMs: 0 },
		entries: [],
		goals: [{ id: "goal-1", title: "Fractions", subject: "Mathematics", kind: "learning_goal" }],
	};
	return { ...base, ...over };
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
	const proto = el.tagName === "TEXTAREA" ? globalThis.HTMLTextAreaElement.prototype : globalThis.HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	if (setter) setter.call(el, value);
	else el.value = value;
	el.dispatchEvent(new window.Event("input", { bubbles: true }));
	el.dispatchEvent(new window.Event("change", { bubbles: true }));
}

function setSelectValue(el: HTMLSelectElement, value: string) {
	Object.defineProperty(el, "value", { configurable: true, writable: true, value });
	el.dispatchEvent(new window.Event("change", { bubbles: true }));
}

const byTest = (id: string) => {
	const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	assert(element, `missing [data-testid="${id}"]`);
	return element;
};

function button(label: string, scope: ParentNode = document): HTMLButtonElement {
	const found = [...scope.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.textContent?.trim() === label);
	assert(found, `missing button ${label}`);
	return found;
}

async function mountWithMock(
	initial: DailyGoalSnapshot,
	update?: (snapshot: DailyGoalSnapshot, body: Record<string, unknown>) => DailyGoalSnapshot,
	goalId?: string,
	connect?: () => { close(): void; onOpen(cb: () => void): void; onEvent(name: string, cb: (data: string) => void): void },
) {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	(dom.document as unknown as Record<string, unknown>).oninput = null;
	const globals = {
		React,
		window: dom.window,
		self: dom.window,
		document: dom.document,
		Node: dom.window.Node,
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
		HTMLSelectElement: dom.window.HTMLSelectElement,
		Event: dom.window.Event,
		CustomEvent: dom.window.CustomEvent,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	restore = () => {
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	let snapshot = structuredClone(initial);
	const posts: Array<Record<string, unknown>> = [];
	const gets: string[] = [];
	globalThis.fetch = (async (input, init) => {
		const url = String(input);
		const method = init?.method ?? "GET";
		if (url.startsWith("/api/daily-goal") && method === "GET") {
			gets.push(url);
			return Response.json(snapshot);
		}
		if (url === "/api/daily-goal" && method === "POST") {
			const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			posts.push(body);
			if (update) snapshot = update(snapshot, body);
			return Response.json({ ok: true });
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
	const { createRoot } = await import("react-dom/client");
	root = createRoot(dom.document.getElementById("root")!);
	await act(async () => {
		root!.render(
			<ServerEventsProvider connect={connect ?? (() => ({ close() {}, onOpen() {}, onEvent() {} }))}>
				<DailyGoal goalId={goalId} />
			</ServerEventsProvider>,
		);
	});
	return { posts, gets, getSnapshot: () => snapshot };
}

async function click(el: HTMLElement) {
	await act(async () => {
		el.click();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

async function submitForm(form: HTMLElement) {
	await act(async () => {
		form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

async function fillInput(testId: string, value: string) {
	await act(async () => {
		setInputValue(byTest(testId) as HTMLInputElement, value);
	});
}

async function fillSelect(testId: string, value: string) {
	await act(async () => {
		setSelectValue(byTest(testId) as HTMLSelectElement, value);
	});
}

afterEach(async () => {
	if (root) {
		await act(async () => {
			root!.unmount();
		});
		root = undefined;
	}
	globalThis.fetch = originalFetch;
	restore?.();
	restore = undefined;
});

describe("D10 DailyGoal dashboard component", () => {
	it("shows the selected plan's recorded time without global controls", async () => {
		const { gets } = await mountWithMock(makeSnapshot({ goalId: "goal-1", entries: [{
			id: "e1", date: todayKey(), kind: "external", minutes: 30, dayMinutes: 30,
			activity: "Paper exercises", goalId: "goal-1", createdAt: "2026-01-02", updatedAt: "2026-01-02",
		}] }), undefined, "goal-1");
		assert.equal(new URL(gets[0]!, "http://localhost").searchParams.get("goalId"), "goal-1");
		assert.match(document.body.textContent ?? "", /Paper exercises/);
		assert.equal(document.querySelector('[data-testid="daily-goal-timer"]'), null);
	});

	it("refreshes the snapshot when a daily-goal-changed SSE event arrives", async () => {
		const handlers = new Map<string, (data: string) => void>();
		const source = {
			close() {},
			onOpen() {},
			onEvent(name: string, cb: (data: string) => void) {
				handlers.set(name, cb);
			},
		};
		const mock = await mountWithMock(makeSnapshot(), undefined, undefined, () => source);
		assert.equal(mock.gets.length, 1);
		await act(async () => {
			handlers.get("daily-goal-changed")?.("{}");
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		assert.equal(mock.gets.length, 2);
		await act(async () => {
			handlers.get("goals-changed")?.("{}");
			await new Promise(resolve => setTimeout(resolve, 0));
		});
		assert.equal(mock.gets.length, 3);
	});

	it("keeps a retry action on a plan after a failed goals refresh", async () => {
		const handlers = new Map<string, (data: string) => void>();
		await mountWithMock(makeSnapshot({ goalId: "goal-1" }), undefined, "goal-1", () => ({
			close() {}, onOpen() {},
			onEvent(name: string, cb: (data: string) => void) { handlers.set(name, cb); },
		}));
		const fetchOk = globalThis.fetch;
		globalThis.fetch = async () => new Response(null, { status: 503 });
		await act(async () => { handlers.get("goals-changed")?.("{}"); });
		assert.equal(byTest("daily-goal-error").closest("details:not([open])") === null, true, "plan error visible without expanding");
		assert.equal(button("Retry").closest("details:not([open])") === null, true, "retry visible without expanding");
		globalThis.fetch = fetchOk;
		await click(button("Retry"));
		assert.equal(document.querySelector('[data-testid="daily-goal-error"]'), null);
	});

	it("keeps archived goal entries named and editable while archived choices stay disabled", async () => {
		const mock = await mountWithMock(makeSnapshot({
			goals: [
				{ id: "goal-archived", title: "Old goal", subject: "Mathematics", kind: "learning_goal", archived: true },
				{ id: "goal-1", title: "Fractions", subject: "Mathematics", kind: "learning_goal" },
			],
			entries: [{
				id: "e-archived",
				date: todayKey(),
				kind: "external",
				minutes: 20,
				dayMinutes: 20,
				goalId: "goal-archived",
				activity: "Paper exercises",
				note: "Old note",
				createdAt: "2026-01-02",
				updatedAt: "2026-01-02",
			}],
		}), (snapshot, body) => {
			if (body.action === "updateEntry") {
				return {
					...snapshot,
					entries: snapshot.entries.map((entry) => entry.id === body.id
						? { ...entry, goalId: body.goalId ? String(body.goalId) : undefined }
						: entry),
				};
			}
			return snapshot;
		});
		assert.match(byTest("daily-goal-entries").textContent ?? "", /Old goal/);
		const edit = document.querySelector<HTMLButtonElement>('[aria-label="Edit Paper exercises"]');
		assert.ok(edit);
		await click(edit);
		const select = byTest("daily-goal-entry-goal") as HTMLSelectElement;
		assert.equal(select.value, "goal-archived");
		const archivedOption = [...select.options].find((option) => option.value === "goal-archived");
		assert.notEqual(archivedOption?.getAttribute("disabled"), null);
		assert.equal(archivedOption?.textContent, "Old goal (archived)");
		await fillSelect("daily-goal-entry-goal", "");
		await submitForm(byTest("daily-goal-entry-form"));
		assert.equal(mock.posts[0]?.action, "updateEntry");
		assert.equal(mock.posts[0]?.goalId, null);
		assert.ok(!(byTest("daily-goal-entries").textContent ?? "").includes("Old goal"));
	});

	it("shows a subtle ratio and posts an external entry with duration, optional goal, and more details", async () => {
		const mock = await mountWithMock(makeSnapshot(), (snapshot, body) => {
			if (body.action === "addExternal") {
				const minutes = Number(body.minutes);
				return {
					...snapshot,
					totalMinutes: snapshot.totalMinutes + minutes,
					remainingMinutes: Math.max(0, (snapshot.dailyGoalMinutes ?? 0) - snapshot.totalMinutes - minutes),
					entries: [
						{
							id: "entry-new",
							kind: "external",
							date: snapshot.date,
							minutes,
							dayMinutes: minutes,
							startTime: String(body.startTime),
							activity: String(body.activity),
							goalId: body.goalId ? String(body.goalId) : undefined,
							createdAt: new Date().toISOString(),
							updatedAt: new Date().toISOString(),
						},
						...snapshot.entries,
					],
				};
			}
			if (body.action === "addCorrection") {
				const minutes = Number(body.minutes);
				return {
					...snapshot,
					totalMinutes: Math.max(0, snapshot.totalMinutes + minutes),
					entries: [
						{
							id: "corr-new",
							kind: "correction",
							date: snapshot.date,
							minutes,
							dayMinutes: minutes,
							goalId: body.goalId ? String(body.goalId) : undefined,
							note: String(body.note),
							createdAt: new Date().toISOString(),
							updatedAt: new Date().toISOString(),
						},
						...snapshot.entries,
					],
				};
			}
			return snapshot;
		});

		assert.match(byTest("daily-goal-summary").textContent ?? "", /30 of 60 min/);
		assert.equal(byTest("daily-goal-progress").getAttribute("aria-valuenow"), "30");
		assert.equal(byTest("daily-goal-progress").getAttribute("aria-valuemax"), "60");
		assert.ok(mock.gets[0]?.includes(`date=${todayKey()}`));

		await click(button("Add learning time"));
		const form = byTest("daily-goal-entry-form");
		await click(button("15 min", form));
		await fillInput("daily-goal-entry-subject", "Mathematics");
		await fillSelect("daily-goal-entry-goal", "goal-1");
		await click(button("More details", form));
		assert.ok(byTest("daily-goal-entry-details"));
		await fillInput("daily-goal-entry-start-time", "10:00");
		await fillInput("daily-goal-entry-activity", "GoodNotes");
		await fillInput("daily-goal-entry-note", "Worksheet page 4");
		assert.ok(button("Save time", form));
		await submitForm(form);

		assert.equal(mock.posts.length, 1);
		assert.deepEqual(
			{
				action: mock.posts[0]!.action,
				minutes: mock.posts[0]!.minutes,
				startTime: mock.posts[0]!.startTime,
				goalId: mock.posts[0]!.goalId,
				subject: mock.posts[0]!.subject,
				activity: mock.posts[0]!.activity,
				note: mock.posts[0]!.note,
			},
			{
				action: "addExternal",
				minutes: 15,
				startTime: "10:00",
				goalId: "goal-1",
				subject: "Mathematics",
				activity: "GoodNotes",
				note: "Worksheet page 4",
			},
		);
		assert.match(byTest("daily-goal-summary").textContent ?? "", /45 of 60 min/);
		assert.match(byTest("daily-goal-entries").textContent ?? "", /GoodNotes/);
		assert.match(byTest("daily-goal-entries").textContent ?? "", /Fractions/);

		await click(button("Add correction"));
		const correctionForm = byTest("daily-goal-correction-form");
		await fillInput("daily-goal-correction-minutes", "-5");
		await fillSelect("daily-goal-correction-goal", "goal-1");
		await fillInput("daily-goal-correction-note", "Overlap");
		assert.ok(button("Save correction", correctionForm));
		await submitForm(correctionForm);
		assert.equal(mock.posts[1]!.action, "addCorrection");
		assert.equal(mock.posts[1]!.minutes, -5);
		assert.equal(mock.posts[1]!.goalId, "goal-1");
		assert.match(byTest("daily-goal-summary").textContent ?? "", /40 of 60 min/);
		assert.match(byTest("daily-goal-entries").textContent ?? "", /Correction/);
	});

	it("shows a visible retryable error when the refresh after a successful save fails", async () => {
		const mock = await mountWithMock(makeSnapshot(), (snapshot, body) => {
			if (body.action === "addExternal") {
				const minutes = Number(body.minutes);
				return {
					...snapshot,
					totalMinutes: snapshot.totalMinutes + minutes,
					remainingMinutes: Math.max(0, (snapshot.dailyGoalMinutes ?? 0) - snapshot.totalMinutes - minutes),
				};
			}
			return snapshot;
		});
		const realFetch = globalThis.fetch;
		let failNextGet = true;
		globalThis.fetch = (async (input, init) => {
			const url = String(input);
			if (url.startsWith("/api/daily-goal") && (init?.method ?? "GET") === "GET" && failNextGet) {
				failNextGet = false;
				return new Response("unavailable", { status: 503 });
			}
			return realFetch(input, init);
		}) as typeof fetch;

		await click(button("Add learning time"));
		const form = byTest("daily-goal-entry-form");
		await click(button("15 min", form));
		await click(button("More details", form));
		await fillInput("daily-goal-entry-note", "Saved once");
		await submitForm(form);

		assert.equal(mock.posts.length, 1);
		const error = byTest("daily-goal-error");
		assert.equal(error.closest("details:not([open])") === null, true, "dashboard error visible without expanding");
		assert.equal(error.getAttribute("role"), "alert");
		assert.match(error.textContent ?? "", /saved.*could not be loaded/i);
		assert.match(byTest("daily-goal-summary").textContent ?? "", /30 of 60 min/, "stale data is not presented silently");

		await click(button("Retry", error));
		assert.equal(document.querySelector('[data-testid="daily-goal-error"]'), null);
		assert.match(byTest("daily-goal-summary").textContent ?? "", /45 of 60 min/);
	});

	for (const [label, timerGoal, expected] of [["other", "goal-2", 30], ["unassigned", undefined, 30], ["matching", "goal-1", 35]] as const) {
		it(`counts only a matching plan timer (${label})`, async t => {
			t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
			await mountWithMock(makeSnapshot({
				goalId: "goal-1", timer: { status: "running", elapsedMs: 0, goalId: timerGoal },
			}), undefined, "goal-1");
			await act(async () => { t.mock.timers.tick(300_000); });
			assert.ok(document.querySelector("summary")?.textContent?.includes(`${expected} min`));
		});
	}

	it("does not grow a historical server day while the stopwatch keeps running", async t => {
		t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
		await mountWithMock(makeSnapshot({ today: "2099-01-01", timer: { status: "running", elapsedMs: 0 } }));
		await act(async () => { t.mock.timers.tick(300_000); });
		assert.match(byTest("daily-goal-summary").textContent ?? "", /30 of 60 min/);
		assert.equal(byTest("daily-goal-timer-elapsed").textContent, "05:00");
	});

	it("caps the displayed day's live minutes at server midnight", async t => {
		t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
		await mountWithMock(makeSnapshot({ msUntilMidnight: 60_000, timer: { status: "running", elapsedMs: 0 } }));
		await act(async () => { t.mock.timers.tick(300_000); });
		assert.match(byTest("daily-goal-summary").textContent ?? "", /31 of 60 min/);
		assert.equal(byTest("daily-goal-timer-elapsed").textContent, "05:00");
	});

	it("grows total minutes, progress and goal reached live while the timer runs", async (t) => {
		t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
		await mountWithMock(makeSnapshot({
			totalMinutes: 55,
			remainingMinutes: 5,
			progress: 55 / 60,
			goalReached: false,
			timer: { status: "running", elapsedMs: 0 },
		}));
		assert.match(byTest("daily-goal-summary").textContent ?? "", /55 of 60 min/);
		assert.equal(byTest("daily-goal-progress").getAttribute("aria-valuenow"), "55");
		assert.equal(byTest("daily-goal-remaining").textContent, "5 min to go");
		assert.ok(!(document.body.textContent ?? "").includes("Daily goal reached"));

		await act(async () => {
			t.mock.timers.tick(5 * 60_000);
			await Promise.resolve();
		});

		assert.equal(byTest("daily-goal-timer-elapsed").textContent, "05:00");
		assert.match(byTest("daily-goal-summary").textContent ?? "", /60 of 60 min/);
		assert.equal(byTest("daily-goal-progress").getAttribute("aria-valuenow"), "60");
		assert.equal(byTest("daily-goal-remaining").textContent, "Daily goal reached");
		assert.match(document.body.textContent ?? "", /Daily goal reached/);
	});

	it("sets and turns off a voluntary goal and drives start, pause, resume, and stop for the timer", async () => {
		const mock = await mountWithMock(
			makeSnapshot({ dailyGoalMinutes: null, totalMinutes: 12, remainingMinutes: null, progress: null, goalReached: false }),
			(snapshot, body) => {
				if (body.action === "setGoal") {
					const goal = body.targetMinutes === null ? null : Number(body.targetMinutes);
					return {
						...snapshot,
						dailyGoalMinutes: goal,
						remainingMinutes: goal === null ? null : Math.max(0, goal - snapshot.totalMinutes),
						progress: goal === null ? null : snapshot.totalMinutes / goal,
					};
				}
				if (body.action === "startTimer") {
					return { ...snapshot, timer: { status: "running", elapsedMs: 0, goalId: body.goalId ? String(body.goalId) : undefined } };
				}
				if (body.action === "pauseTimer") {
					return { ...snapshot, timer: { ...snapshot.timer, status: "paused", elapsedMs: 65_000 } };
				}
				if (body.action === "resumeTimer") {
					return { ...snapshot, timer: { ...snapshot.timer, status: "running" } };
				}
				if (body.action === "stopTimer") {
					return { ...snapshot, timer: { status: "idle", elapsedMs: 0 } };
				}
				return snapshot;
			},
		);

		assert.match(byTest("daily-goal-summary").textContent ?? "", /No daily goal set/);
		assert.match(byTest("daily-goal-time").textContent ?? "", /12 min learned/);

		await click(button("Set daily goal"));
		await fillInput("daily-goal-target", "45");
		const goalForm = byTest("daily-goal-goal-form");
		assert.ok(button("Save goal", goalForm));
		await submitForm(goalForm);
		assert.equal(mock.posts[0]!.action, "setGoal");
		assert.equal(mock.posts[0]!.targetMinutes, 45);
		assert.match(byTest("daily-goal-summary").textContent ?? "", /12 of 45 min/);

		await fillSelect("daily-goal-timer-goal", "goal-1");
		await click(button("Start timer", byTest("daily-goal-timer")));
		assert.equal(mock.posts[1]!.action, "startTimer");
		assert.equal(mock.posts[1]!.goalId, "goal-1");
		assert.ok(button("Pause", byTest("daily-goal-timer")));
		assert.equal(byTest("daily-goal-timer-elapsed").textContent, "00:00");

		await click(button("Pause", byTest("daily-goal-timer")));
		assert.equal(mock.posts[2]!.action, "pauseTimer");
		assert.ok(button("Resume", byTest("daily-goal-timer")));
		assert.equal(byTest("daily-goal-timer-elapsed").textContent, "01:05");

		await click(button("Resume", byTest("daily-goal-timer")));
		assert.equal(mock.posts[3]!.action, "resumeTimer");
		await click(button("Stop", byTest("daily-goal-timer")));
		assert.equal(mock.posts[4]!.action, "stopTimer");
		assert.ok(button("Start timer", byTest("daily-goal-timer")));

		await click(button("Edit goal"));
		await click(button("Turn off goal", byTest("daily-goal-goal-form")));
		assert.equal(mock.posts[5]!.action, "setGoal");
		assert.equal(mock.posts[5]!.targetMinutes, null);
		assert.match(byTest("daily-goal-summary").textContent ?? "", /No daily goal set/);
	});
});
