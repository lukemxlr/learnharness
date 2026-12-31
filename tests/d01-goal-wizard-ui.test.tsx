import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import type { GoalLinkedContent } from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

let root: Root | undefined;
let restore: (() => void) | undefined;
const originalFetch = globalThis.fetch;

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
	const proto =
		el.tagName === "TEXTAREA"
			? globalThis.HTMLTextAreaElement.prototype
			: el.tagName === "SELECT"
				? globalThis.HTMLSelectElement.prototype
				: globalThis.HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	if (setter) setter.call(el, value);
	else el.value = value;
	el.dispatchEvent(new window.Event("input", { bubbles: true }));
	el.dispatchEvent(new window.Event("change", { bubbles: true }));
}

const byTest = (id: string) => {
	const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	assert(el, `missing [data-testid="${id}"]`);
	return el;
};

async function flush() {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

async function setup() {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	(dom.document as unknown as Record<string, unknown>).oninput = null;
	const getSelection = () => ({ anchorNode: null, focusNode: null, anchorOffset: 0, focusOffset: 0 });
	Object.assign(dom.window, { getSelection });
	dom.window.HTMLElement.prototype.scrollIntoView = () => {};
	dom.window.HTMLElement.prototype.focus = () => {};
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
		CustomEvent: dom.window.CustomEvent,
		getSelection,
		requestAnimationFrame: (cb: FrameRequestCallback) => {
			cb(0);
			return 0;
		},
		cancelAnimationFrame: () => {},
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restoreModal = installModalDom(dom);
	restore = () => {
		restoreModal();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	const { createRoot } = await import("react-dom/client");
	const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
	const { GoalCreationWizard } = await import("../components/exams/goal-creation-wizard.tsx");
	const { GoalContentLinks } = await import("../components/exams/goal-content-links.tsx");
	root = createRoot(dom.document.getElementById("root")!);
	return { InteractionLayersProvider, GoalCreationWizard, GoalContentLinks };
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

describe("D01 goal creation wizard UI", () => {
	it("guides through type/title/subject, explicit editable profile adoption and editable plan review before POST", async () => {
		const { InteractionLayersProvider, GoalCreationWizard } = await setup();
		const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
		let createdWith: { goalId: string; destination: string } | null = null;
		const profile = {
			version: 1,
			onboardingSkipped: false,
			background: { kind: "university", fieldOfStudy: "Chemie" },
			goals: ["exam_prep"],
			subjects: [{ id: "sub_chem", name: "Chemie", strengths: "Stöchiometrie", difficulties: "Mechanismen", targetGrade: "1.3", instructions: "Schritte zeigen" }],
			preferences: { explanationDepth: "detailed", hintStyle: "guided", dailyGoalMinutes: 45, freeformNotes: "Beispiele zuerst" },
			updatedAt: "2026-12-30T10:00:00.000Z",
		};
		globalThis.fetch = async (input, init) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			const body = init?.body && typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
			calls.push({ url, method, ...(body ? { body } : {}) });
			if (url.startsWith("/api/learner/profile")) {
				return Response.json({ profile, tutorContextActive: false });
			}
			if (url === "/api/goals" && method === "POST") {
				return Response.json({ goal: { id: "goal_ui_1" } }, { status: 201 });
			}
			return Response.json({ entries: [] });
		};

		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<GoalCreationWizard
						initialKind="learning_goal"
						aiCoachReady={true}
						onCancel={() => {}}
						onCreated={(result) => {
							createdWith = result;
						}}
					/>
				</InteractionLayersProvider>,
			);
		});
		await flush();

		assert.ok(byTest("goal-wizard-step-1"));
		const subjectInput = document.querySelector<HTMLInputElement>('input[placeholder="e.g. Biology, Calculus, History"]')!;
		const titleInput = document.querySelector<HTMLInputElement>('input[placeholder="e.g. Midterm Exam or Core Unit"]')!;
		await act(async () => {
			setControlValue(subjectInput, "Chemie");
			setControlValue(titleInput, "Organische Chemie");
		});
		const pasteToggle = Array.from(document.querySelectorAll("button")).find((button) =>
			button.textContent?.includes("Already have an exact topic list?"),
		);
		assert.ok(pasteToggle);
		await act(async () => {
			pasteToggle.click();
		});
		const topicsInput = document.querySelector<HTMLTextAreaElement>("#manual-topic-list-input")!;
		await act(async () => {
			setControlValue(topicsInput, "Säuren\nBasen");
		});
		await act(async () => {
			byTest("goal-wizard-next").click();
		});
		assert.ok(byTest("goal-wizard-step-2"));
		assert.ok(byTest("profile-adoption-panel"));
		assert.equal(document.querySelector('[data-testid="profile-draft-strengths"]'), null, "profile must not be applied before explicit confirmation");
		await act(async () => {
			byTest("profile-adoption-apply").click();
		});
		assert.ok(byTest("profile-adoption-draft"));
		const strengths = byTest("profile-draft-strengths") as HTMLInputElement;
		assert.equal(strengths.value, "Stöchiometrie");
		const minutes = byTest("profile-draft-dailyGoalMinutes") as HTMLInputElement;
		assert.equal(minutes.value, "45");
		await act(async () => {
			setControlValue(strengths, "Stöchiometrie bearbeitet");
			setControlValue(minutes, "50");
		});
		await act(async () => {
			byTest("goal-wizard-next").click();
		});
		assert.ok(byTest("goal-wizard-step-3"));
		assert.ok(byTest("plan-preview"));
		assert.equal((byTest("plan-node-title-0") as HTMLInputElement).value, "Säuren");
		assert.equal((byTest("plan-node-title-1") as HTMLInputElement).value, "Basen");

		// Edit order, time, activities and add a topic before takeover.
		await act(async () => {
			byTest("plan-node-up-1").click();
		});
		assert.equal((byTest("plan-node-title-0") as HTMLInputElement).value, "Basen");
		await act(async () => {
			setControlValue(byTest("plan-node-minutes-0") as HTMLInputElement, "40");
			setControlValue(byTest("plan-node-operators-0") as HTMLInputElement, "apply, explain");
			setControlValue(byTest("plan-add-topic-input") as HTMLInputElement, "Titration");
		});
		await act(async () => {
			byTest("plan-add-topic").click();
		});
		assert.equal((byTest("plan-node-title-2") as HTMLInputElement).value, "Titration");

		await act(async () => {
			byTest("goal-wizard-save-plan").click();
		});
		await flush();
		assert.ok(createdWith);
		assert.deepEqual(createdWith, { goalId: "goal_ui_1", destination: "/exams/goal_ui_1?tab=plan" });
		const post = calls.find((call) => call.url === "/api/goals" && call.method === "POST");
		assert.ok(post?.body);
		const nodes = post.body.nodes as Array<{ title: string; estimatedMinutes: number; operators: string[] }>;
		assert.deepEqual(nodes.map((node) => node.title), ["Basen", "Säuren", "Titration"]);
		assert.equal(nodes[0]?.estimatedMinutes, 40);
		assert.deepEqual(nodes[0]?.operators, ["apply", "explain"]);
		const adoption = post.body.profileAdoption as { confirmed: boolean; fields: Record<string, unknown> };
		assert.equal(adoption.confirmed, true);
		assert.equal(adoption.fields.strengths, "Stöchiometrie bearbeitet");
		assert.equal(adoption.fields.dailyGoalMinutes, 50);
		assert.equal(post.body.subject, "Chemie");
		assert.equal(post.body.title, "Organische Chemie");
	});

	it("does not send profile field values when the learner continues without confirming adoption", async () => {
		const { InteractionLayersProvider, GoalCreationWizard } = await setup();
		const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
		const profile = {
			version: 1,
			onboardingSkipped: false,
			background: {},
			goals: ["exam_prep"],
			subjects: [{ id: "sub_math", name: "Mathematik", strengths: "Analysis", targetGrade: "1.0" }],
			preferences: { dailyGoalMinutes: 30 },
			updatedAt: "2026-12-30T10:00:00.000Z",
		};
		globalThis.fetch = async (input, init) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			const body = init?.body && typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
			calls.push({ url, method, ...(body ? { body } : {}) });
			if (url.startsWith("/api/learner/profile")) return Response.json({ profile, tutorContextActive: false });
			if (url === "/api/goals" && method === "POST") return Response.json({ goal: { id: "goal_ui_2" } }, { status: 201 });
			return Response.json({ entries: [] });
		};
		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<GoalCreationWizard initialKind="exam" aiCoachReady={true} onCancel={() => {}} onCreated={() => {}} />
				</InteractionLayersProvider>,
			);
		});
		await flush();
		await act(async () => {
			setControlValue(document.querySelector<HTMLInputElement>('input[placeholder="e.g. Biology, Calculus, History"]')!, "Mathematik");
			setControlValue(document.querySelector<HTMLInputElement>('input[placeholder="e.g. Midterm Exam or Core Unit"]')!, "Mathe Klausur");
			byTest("goal-wizard-next").click();
		});
		assert.ok(byTest("profile-adoption-panel"));
		await act(async () => {
			byTest("goal-wizard-next").click();
		});
		await act(async () => {
			byTest("goal-wizard-coach").click();
		});
		await flush();
		const post = calls.find((call) => call.url === "/api/goals" && call.method === "POST");
		assert.ok(post?.body);
		assert.equal(post.body.profileAdoption, undefined);
		assert.equal(JSON.stringify(post.body).includes("Analysis"), false);
	});
});

describe("D01 linked content panel UI", () => {
	it("links and unlinks existing originals through the goal links route", async () => {
		const { GoalContentLinks } = await setup();
		const state: GoalLinkedContent = {
			goalId: "goal_ui_links",
			linked: {
				sessions: [{ id: "s1", title: "Sitzung 1", kind: "teach", updatedAt: "2026-12-30T10:00:00.000Z", primaryGoalId: "goal_ui_links", linked: true }],
				exercises: [],
				cards: [{ id: "c1", question: "Frage 1", answer: "Antwort 1", deckNames: ["Deck"], linked: true }],
			},
			available: {
				sessions: [
					{ id: "s1", title: "Sitzung 1", kind: "teach", updatedAt: "2026-12-30T10:00:00.000Z", primaryGoalId: "goal_ui_links", linked: true },
					{ id: "s2", title: "Sitzung 2", kind: "practice", updatedAt: "2026-12-30T10:00:00.000Z", primaryGoalId: "goal_other", linked: false },
				],
				exercises: [
					{ id: "e1", title: "Übung 1", subject: "Chemie", status: "draft", createdAt: "2026-12-30T10:00:00.000Z", linked: false },
				],
				cards: [
					{ id: "c1", question: "Frage 1", answer: "Antwort 1", deckNames: ["Deck"], linked: true },
					{ id: "c2", question: "Frage 2", answer: "Antwort 2", deckNames: ["Deck"], linked: false },
				],
			},
		};
		const calls: Array<{ url: string; method: string; body?: unknown }> = [];
		globalThis.fetch = async (input, init) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			const body = init?.body && typeof init.body === "string" ? JSON.parse(init.body) : undefined;
			calls.push({ url, method, ...(body ? { body } : {}) });
			if (method === "GET" && url === "/api/goals/goal_ui_links/links") return Response.json(state);
			if (method === "POST" && url === "/api/goals/goal_ui_links/links") {
				const { kind, id } = body as { kind: "session" | "exercise" | "card"; id: string };
				if (kind === "session") {
					const item = state.available.sessions.find((entry) => entry.id === id)!;
					item.linked = true;
					state.linked.sessions.push(item);
				} else if (kind === "exercise") {
					const item = state.available.exercises.find((entry) => entry.id === id)!;
					item.linked = true;
					state.linked.exercises.push(item);
				} else {
					const item = state.available.cards.find((entry) => entry.id === id)!;
					item.linked = true;
					state.linked.cards.push(item);
				}
				return Response.json({ goal: { id: "goal_ui_links" }, link: { kind, id, added: true } }, { status: 201 });
			}
			if (method === "DELETE" && url.startsWith("/api/goals/goal_ui_links/links?")) {
				const parsed = new URL(url, "http://localhost");
				const kind = parsed.searchParams.get("kind");
				const id = parsed.searchParams.get("id");
				if (kind === "card") {
					const item = state.available.cards.find((entry) => entry.id === id)!;
					item.linked = false;
					state.linked.cards = state.linked.cards.filter((entry) => entry.id !== id);
				}
				return Response.json({ goal: { id: "goal_ui_links" }, link: { kind, id, removed: true } });
			}
			return Response.json({ error: "not found" }, { status: 404 });
		};

		await act(async () => {
			root!.render(<GoalContentLinks goalId="goal_ui_links" />);
		});
		await flush();
		assert.ok(byTest("goal-content-links"));
		assert.equal(byTest("link-session-s1").textContent?.trim(), "Unlink");
		assert.equal(byTest("link-session-s2").textContent?.trim(), "Link");
		assert.equal(byTest("link-card-c1").textContent?.trim(), "Unlink");

		await act(async () => {
			byTest("link-session-s2").click();
		});
		await flush();
		const post = calls.find((call) => call.method === "POST");
		assert.equal(post?.url, "/api/goals/goal_ui_links/links");
		assert.deepEqual(post?.body, { kind: "session", id: "s2" });
		assert.equal(byTest("link-session-s2").textContent?.trim(), "Unlink");

		await act(async () => {
			byTest("link-card-c1").click();
		});
		await flush();
		const del = calls.find((call) => call.method === "DELETE");
		assert.ok(del?.url.includes("kind=card") && del.url.includes("id=c1"));
		assert.equal(byTest("link-card-c1").textContent?.trim(), "Link");
	});
});
