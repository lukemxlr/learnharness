import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import { parseHTML } from "linkedom";
import React, { act } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import type { MockExamSimulation } from "../src/core/index.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-exam-conflicts-"));
process.env.LH_DATA_DIR = dir;
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
assert.equal(bootstrapProfileStorage(dir).ok, true);
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { createMockExamSimulation, getRawExamSimulation, saveExamSimulationDraft } = await import("../src/server/exam-sim.ts");
const { PUT } = await import("../app/api/exams/simulations/[id]/draft/route.ts");
const { POST } = await import("../app/api/exams/simulations/[id]/submit/route.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(dir, { recursive: true, force: true });
});

async function fixture(t: TestContext, replaceCacheDuringSave = false) {
	const sim = await createMockExamSimulation({
		title: "Exam", subject: "Math", topics: ["Algebra", "Geometry"], sourceMode: "prompt", templateOnly: true, taskCount: 2,
	});
	const id = sim.tasks[0]!.id;
	const at = (offset: number) => new Date(Date.parse(sim.answers[id]!.updatedAt) + offset).toISOString();
	const tablet = { ...sim.answers[id]!, text: "tablet", updatedAt: at(1) };
	const key = "lh:exam-draft:" + sim.id;
	const cache = new Map([[key, JSON.stringify({ answers: { ...sim.answers, [id]: tablet } })]]);
	const { window, document } = parseHTML("<html><body><div></div></body></html>");
	window.HTMLElement.prototype.scrollIntoView = () => {};
	const params = Promise.resolve({ id: sim.id });
	const writes: Array<Record<string, unknown>> = [];
	let submits = 0;
	let mounts = 0;
	let submitResponse: Response | undefined;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, value] of Object.entries({
		React, window, document, Node: window.Node, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
		requestAnimationFrame: (fn: FrameRequestCallback) => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout,
		localStorage: {
			getItem: (k: string) => cache.get(k) ?? null,
			setItem: (k: string, v: string) => cache.set(k, v),
			removeItem: (k: string) => cache.delete(k),
		},
		fetch: async (url: string, init?: RequestInit) => {
			if (url.endsWith("/draft")) {
				writes.push(JSON.parse(String(init?.body)).answers);
				if (replaceCacheDuringSave) cache.set(key, JSON.stringify({ answers: { [id]: { ...tablet, text: "newer tab" } } }));
				return PUT(new Request("http://localhost/draft", init), { params });
			}
			if (url.endsWith("/submit")) {
				submits++;
				remote("during submission");
				submitResponse = await POST(new Request("http://localhost/submit", init), { params });
				return submitResponse.clone();
			}
			return Response.json({});
		},
	})) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const { ExamRunner } = await import("../components/exams-sim/exam-runner.tsx");
	const root = createRoot(document.querySelector("div")!);
	t.after(async () => {
		await act(async () => root.unmount());
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else Reflect.deleteProperty(globalThis, name);
		}
	});
	const current = () => getRawExamSimulation(sim.id)!;
	const remote = (text: string) => saveExamSimulationDraft(sim.id, {
		answers: { [id]: { text, flagged: true, attachmentIds: ["scan"], updatedAt: at(10000) } },
	});
	const mount = async (initial: MockExamSimulation = sim) => {
		await act(async () => root.render(
			<AppRouterContext.Provider value={{} as React.ContextType<typeof AppRouterContext>}>
				<ExamRunner key={++mounts} initialSimulation={initial} />
			</AppRouterContext.Provider>,
		));
	};
	const button = (label: string) => {
		const el = [...document.querySelectorAll("button")].find(b => b.textContent?.includes(label));
		assert.ok(el, label);
		return el;
	};
	const click = async (label: string) => act(async () => button(label).click());
	const cached = () => cache.has(key) ? JSON.parse(cache.get(key)!).answers[id]?.text : undefined;
	return { sim, id, remote, current, mount, document, click, button, cached, writes, submits: () => submits, response: () => submitResponse };
}

test("a discarded recovery stays unsaved across reload until the learner keeps this device's answer", async t => {
	const f = await fixture(t);
	const desktop = f.remote("desktop")!;
	await f.mount();
	assert.ok(f.writes.length);
	assert.equal(f.document.querySelector("textarea")?.value, "tablet");
	assert.deepEqual([f.document.body.textContent!.includes("Saved"), f.cached()], [false, "tablet"]);
	assert.equal(f.button("Submit Exam").disabled, true);
	assert.equal(f.current().answers[f.id]!.text, "desktop");
	await f.mount(desktop);
	assert.equal(f.document.querySelector("textarea")?.value, "tablet");
	assert.match(f.document.body.textContent!, /desktop/);
	await f.click("Keep this device");
	const answer = f.current().answers[f.id]!;
	assert.equal(answer.text, "tablet");
	assert.equal(answer.flagged, true);
	assert.deepEqual(answer.attachmentIds, ["scan"]);
	assert.equal(f.cached(), undefined);
	assert.match(f.document.body.textContent!, /Saved/);
});

test("choosing the server answer updates the editor without overwriting it", async t => {
	const f = await fixture(t);
	f.remote("desktop");
	await f.mount();
	await f.click("Use server");
	assert.equal(f.document.querySelector("textarea")?.value, "desktop");
	assert.equal(f.current().answers[f.id]!.text, "desktop");
	assert.equal(f.cached(), undefined);
	assert.equal(f.button("Submit Exam").disabled, false);
});

test("identical text with a newer flag, attachment and unrelated answer is confirmed", async t => {
	const f = await fixture(t);
	const other = f.sim.tasks[1]!.id;
	f.remote("tablet");
	saveExamSimulationDraft(f.sim.id, { answers: { [other]: { text: "other task" } } });
	await f.mount();
	assert.match(f.document.body.textContent!, /Saved/);
	assert.equal(f.cached(), undefined);
	assert.deepEqual(Object.keys(f.writes[0]!), [f.id]);
	assert.deepEqual(Object.keys(f.writes[0]![f.id] as object).sort(), ["text", "updatedAt"]);
	assert.equal(f.current().answers[other]!.text, "other task");
});

test("a competing edit between final autosave and submit blocks grading and restores the local choice", async t => {
	const f = await fixture(t);
	await f.mount();
	await f.click("Submit Exam");
	await f.click("Yes, Submit & Grade");
	assert.equal(f.submits(), 1);
	const response = f.response()!;
	assert.equal(response.status, 409);
	const data = await response.json();
	assert.equal(data.code, "EXAM_ANSWER_CONFLICT");
	assert.equal(data.simulation.tasks[0].hiddenRubric, undefined);
	assert.equal(data.simulation.tasks[0].modelSolution, undefined);
	assert.equal(f.current().status, "in_progress");
	assert.equal(f.current().answers[f.id]!.text, "during submission");
	assert.equal(f.cached(), "tablet");
	assert.match(f.document.body.textContent!, /during submission/);
	assert.equal(f.button("Submit Exam").disabled, true);
});

test("confirming one tab's answer does not retire another tab's newer recovery", async t => {
	const f = await fixture(t, true);
	await f.mount();
	assert.equal(f.current().answers[f.id]!.text, "tablet");
	assert.equal(f.cached(), "newer tab");
});

test("submit checks cleared flags and removed attachments even when text matches", async () => {
	const sim = await createMockExamSimulation({ subject: "Math", topics: ["Algebra"], templateOnly: true });
	const id = sim.tasks[0]!.id;
	const updatedAt = sim.answers[id]!.updatedAt;
	saveExamSimulationDraft(sim.id, { answers: { [id]: {
		text: "same", flagged: true, attachmentIds: ["scan"], updatedAt: new Date(Date.parse(updatedAt) + 1).toISOString(),
	} } });
	for (const edit of [{ flagged: false }, { attachmentIds: [] }]) {
		const response = await POST(new Request("http://localhost/submit", {
			method: "POST", body: JSON.stringify({ answers: { [id]: { updatedAt, text: "same", ...edit } } }),
		}), { params: Promise.resolve({ id: sim.id }) });
		assert.equal(response.status, 409);
		assert.equal((await response.json()).code, "EXAM_ANSWER_CONFLICT");
		assert.equal(getRawExamSimulation(sim.id)!.status, "in_progress");
	}
});
