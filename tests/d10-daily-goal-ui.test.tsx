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

async function mountWithMock(initial: DailyGoalSnapshot, update?: (snapshot: DailyGoalSnapshot, body: Record<string, unknown>) => DailyGoalSnapshot, goalId?: string) {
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
			<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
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
