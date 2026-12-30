import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import {
	clearPersonalProfileSection,
	createEmptyPersonalProfile,
	parsePersonalProfileBody,
	type PersonalLearningProfile,
	type PersonalProfileSection,
} from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

let root: Root | undefined;
let restore: (() => void) | undefined;
const originalFetch = globalThis.fetch;

const byTest = (id: string) => {
	const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	assert(element, `missing [data-testid="${id}"]`);
	return element;
};

const queryTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
	const proto = el.tagName === "TEXTAREA" ? globalThis.HTMLTextAreaElement.prototype : globalThis.HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	if (setter) setter.call(el, value);
	else el.value = value;
	el.dispatchEvent(new window.Event("input", { bubbles: true }));
	el.dispatchEvent(new window.Event("change", { bubbles: true }));
}

async function setup(initial: PersonalLearningProfile = createEmptyPersonalProfile()) {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	(dom.document as unknown as Record<string, unknown>).oninput = null;
	const getSelection = () => ({ anchorNode: null, focusNode: null, anchorOffset: 0, focusOffset: 0 });
	Object.assign(dom.window, { getSelection });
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
		CustomEvent: dom.window.CustomEvent,
		getSelection,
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
	const {
		clearPersonalProfileClient,
		hydratePersonalProfile,
		loadPersonalProfileClient,
		resetPersonalProfileStoreForTests,
		savePersonalProfileClient,
		skipPersonalProfileClient,
	} = await import("../components/profile/profile-store.ts");
	const { PersonalProfileWizardDialog } = await import("../components/profile/personal-profile-editor.tsx");
	const { PersonalProfilePage } = await import("../components/profile/personal-profile-page.tsx");
	resetPersonalProfileStoreForTests();

	let current: PersonalLearningProfile = structuredClone(initial);
	const calls: Array<{ method: string; url: string; body?: unknown }> = [];
	let customFetchHook: ((url: string, method: string, init?: RequestInit) => Promise<Response> | null) | null = null;

	globalThis.fetch = async (input, init) => {
		const url = String(input);
		const method = init?.method ?? "GET";
		if (customFetchHook) {
			const hooked = customFetchHook(url, method, init);
			if (hooked) return hooked;
		}
		if (url.startsWith("/api/learner/profile")) {
			if (method === "GET") {
				calls.push({ method, url });
				return Response.json({ profile: current, tutorContextActive: false });
			}
			if (method === "PUT") {
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				calls.push({ method, url, body });
				const parsed = parsePersonalProfileBody(body);
				if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
				current = { ...parsed.profile, updatedAt: new Date().toISOString() };
				return Response.json({ profile: current, tutorContextActive: false });
			}
			if (method === "PATCH") {
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				calls.push({ method, url, body });
				if (typeof body.onboardingSkipped !== "boolean") {
					return Response.json({ error: "Invalid PATCH" }, { status: 400 });
				}
				current = { ...current, onboardingSkipped: body.onboardingSkipped, updatedAt: new Date().toISOString() };
				return Response.json({ profile: current, tutorContextActive: false });
			}
			if (method === "DELETE") {
				calls.push({ method, url });
				const parsedUrl = new URL(url, "http://localhost");
				const section = (parsedUrl.searchParams.get("section") ?? "all") as PersonalProfileSection;
				if (section === "all") {
					current = createEmptyPersonalProfile();
					return Response.json({ profile: current, deleted: true, tutorContextActive: false });
				}
				current = { ...clearPersonalProfileSection(current, section), updatedAt: new Date().toISOString() };
				return Response.json({ profile: current, deleted: false, tutorContextActive: false });
			}
		}
		return new Response("not found", { status: 404 });
	};

	const container = document.getElementById("root")!;
	root = createRoot(container);

	return {
		InteractionLayersProvider,
		PersonalProfileWizardDialog,
		PersonalProfilePage,
		clearPersonalProfileClient,
		hydratePersonalProfile,
		loadPersonalProfileClient,
		savePersonalProfileClient,
		skipPersonalProfileClient,
		setFetchHook: (fn: typeof customFetchHook) => {
			customFetchHook = fn;
		},
		getCurrent: () => current,
		calls,
	};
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

describe("C02 personal learning profile UI", () => {
	it("shows only conditional follow-up fields per background kind and allows clean skipping without input", async () => {
		const env = await setup();
		let closed = false;

		await act(async () => {
			root!.render(
				<env.InteractionLayersProvider>
					<env.PersonalProfileWizardDialog open onClose={() => { closed = true; }} />
				</env.InteractionLayersProvider>,
			);
		});

		// Initially no follow-up fields are shown until a background kind is chosen.
		assert.equal(queryTest("profile-bg-followups"), null);

		// Select School -> only school fields appear, university fields do not.
		await act(async () => {
			byTest("profile-bg-kind-school").click();
		});
		assert.ok(queryTest("profile-bg-field-schoolType"));
		assert.ok(queryTest("profile-bg-field-gradeLevel"));
		assert.equal(queryTest("profile-bg-field-fieldOfStudy"), null);
		assert.equal(queryTest("profile-bg-field-semester"), null);

		// Switch to University -> school fields vanish and university fields appear.
		await act(async () => {
			byTest("profile-bg-kind-university").click();
		});
		assert.equal(queryTest("profile-bg-field-schoolType"), null);
		assert.ok(queryTest("profile-bg-field-fieldOfStudy"));
		assert.ok(queryTest("profile-bg-field-semester"));

		// Skipping works without entering anything and closes the dialog.
		await act(async () => {
			byTest("wizard-skip").click();
		});
		assert.equal(closed, true);
		assert.equal(env.getCurrent().onboardingSkipped, true);
		assert.equal(env.getCurrent().background.kind, undefined);
	});

	it("supports adding/removing subjects, saving across 3 steps, section clear, and full profile delete", async () => {
		const env = await setup();

		await act(async () => {
			root!.render(
				<env.InteractionLayersProvider>
					<env.PersonalProfilePage initialProfile={createEmptyPersonalProfile()} />
				</env.InteractionLayersProvider>,
			);
		});

		// Separation notes are visible on the page
		assert.ok(byTest("profile-mastery-separation-note").textContent?.includes("never create or change your verified mastery"));
		assert.ok(byTest("profile-tutor-privacy-note").textContent?.includes("does not receive these preferences automatically yet"));

		// Fill background, goal, subject with target grade, and preferences
		await act(async () => {
			byTest("profile-bg-kind-school").click();
		});
		await act(async () => {
			setInputValue(byTest("profile-bg-field-schoolType") as HTMLInputElement, "Gymnasium");
			byTest("profile-goal-exam_prep").click();
			setInputValue(byTest("profile-new-subject-name") as HTMLInputElement, "Mathematics");
			setInputValue(byTest("profile-new-subject-grade") as HTMLInputElement, "1.3");
			setInputValue(byTest("profile-new-subject-difficulties") as HTMLInputElement, "Integrals");
		});
		await act(async () => {
			byTest("profile-add-subject-btn").click();
		});
		assert.ok(queryTest("profile-subject-card-sub_mathematics"));

		await act(async () => {
			byTest("profile-pref-depth-detailed").click();
			setInputValue(byTest("profile-pref-daily-goal") as HTMLInputElement, "45");
		});
		await act(async () => {
			byTest("profile-save-top").click();
		});

		assert.equal(env.getCurrent().background.schoolType, "Gymnasium");
		assert.deepEqual(env.getCurrent().goals, ["exam_prep"]);
		assert.equal(env.getCurrent().subjects.length, 1);
		assert.equal(env.getCurrent().subjects[0]?.targetGrade, "1.3");
		assert.equal(env.getCurrent().preferences.dailyGoalMinutes, 45);
		assert.ok(byTest("profile-page-summary").textContent?.includes("Mathematics"));

		// Clear only preferences section -> subjects stay intact
		await act(async () => {
			byTest("profile-clear-preferences").click();
		});
		assert.deepEqual(env.getCurrent().preferences, {});
		assert.equal(env.getCurrent().subjects.length, 1);

		// Delete entire profile via 2-step confirmation
		await act(async () => {
			byTest("profile-delete-all").click();
		});
		await act(async () => {
			byTest("profile-delete-confirm").click();
		});
		assert.equal(env.getCurrent().background.kind, undefined);
		assert.deepEqual(env.getCurrent().subjects, []);
		assert.deepEqual(env.getCurrent().goals, []);
		assert.equal(queryTest("profile-subject-card-sub_mathematics"), null);
	});

	it("blocks invalid daily goals and nameless pending subjects, preserves cross-section drafts on section clear, and keeps IDs unique with wizard open", async () => {
		const initial: PersonalLearningProfile = {
			...createEmptyPersonalProfile(),
			goals: ["exam_prep"],
			subjects: [{ id: "sub_math", name: "Math", targetGrade: "1.3" }],
			preferences: { dailyGoalMinutes: 50 },
			updatedAt: "2026-05-01T10:00:00.000Z",
		};
		const env = await setup(initial);

		await act(async () => {
			root!.render(
				<env.InteractionLayersProvider>
					<env.PersonalProfilePage initialProfile={initial} />
				</env.InteractionLayersProvider>,
			);
		});

		// Finding #7 + #6: existing subject inputs (including name) have associated labels
		const nameInput = byTest("profile-subject-name-sub_math") as HTMLInputElement;
		assert.ok(nameInput.id.length > 0);
		assert.ok(document.querySelector(`label[for="${nameInput.id}"]`), "existing subject name input must have associated label");
		const gradeInput = byTest("profile-subject-grade-sub_math") as HTMLInputElement;
		assert.ok(gradeInput.id.length > 0);
		assert.ok(document.querySelector(`label[for="${gradeInput.id}"]`), "existing subject grade input must have associated label");

		// Finding #3: entering out-of-range daily goal (500) must block Save and never report success
		await act(async () => {
			setInputValue(byTest("profile-pref-daily-goal") as HTMLInputElement, "500");
		});
		await act(async () => {
			byTest("profile-save-top").click();
		});
		assert.ok(queryTest("profile-error-banner"), "invalid daily goal must show error banner");
		assert.equal(queryTest("profile-status-banner"), null, "invalid daily goal must not show saved banner");
		assert.equal(env.getCurrent().preferences.dailyGoalMinutes, 50);

		// Restore valid daily goal, then test Finding #5: nameless pending subject with target grade blocks Save
		await act(async () => {
			setInputValue(byTest("profile-pref-daily-goal") as HTMLInputElement, "50");
			setInputValue(byTest("profile-new-subject-grade") as HTMLInputElement, "1.0");
		});
		await act(async () => {
			byTest("profile-save-top").click();
		});
		assert.ok(queryTest("profile-error-banner")?.textContent?.includes("Enter a subject name"));
		assert.equal(queryTest("profile-status-banner"), null);

		// Finding #2: enter unsaved preference notes + pending subject, then clear Goals & Subjects
		await act(async () => {
			setInputValue(byTest("profile-pref-notes") as HTMLTextAreaElement, "Keep my unsaved note");
			setInputValue(byTest("profile-new-subject-name") as HTMLInputElement, "GhostSubject");
		});
		await act(async () => {
			byTest("profile-clear-goals-subjects").click();
		});
		assert.equal((byTest("profile-pref-notes") as HTMLTextAreaElement).value, "Keep my unsaved note", "unsaved notes in preferences survive clearing goals_subjects");
		assert.equal((byTest("profile-new-subject-name") as HTMLInputElement).value, "", "pending subject is cleared with goals_subjects");

		// Finding #4 + #7: open wizard while page has unsaved notes -> zero duplicate IDs, and wizard Skip preserves unsaved page notes
		await act(async () => {
			byTest("profile-open-wizard").click();
		});
		const allIds = Array.from(document.querySelectorAll("[id]")).map((el) => el.id).filter(Boolean);
		assert.equal(new Set(allIds).size, allIds.length, "no duplicate HTML ids when wizard opens over /profile");

		await act(async () => {
			byTest("wizard-skip").click();
		});
		assert.equal(queryTest("personal-profile-wizard"), null);
		assert.equal((byTest("profile-pref-notes") as HTMLTextAreaElement).value, "Keep my unsaved note", "wizard Skip must preserve unsaved notes on /profile");
	});

	it("discards stale GET responses arriving after a PUT and keeps saved data on subsequent Skip", async () => {
		const env = await setup();
		let releaseStaleGet!: (res: Response) => void;
		let intercepted = false;
		env.setFetchHook((url, method) => {
			if (!intercepted && url.startsWith("/api/learner/profile") && method === "GET") {
				intercepted = true;
				return new Promise<Response>((resolve) => {
					releaseStaleGet = resolve;
				});
			}
			return null;
		});

		const pendingGet = env.loadPersonalProfileClient(true);
		const savedRes = await env.savePersonalProfileClient({
			...createEmptyPersonalProfile(),
			goals: ["exam_prep"],
		});
		assert.equal(savedRes.ok, true);

		// Delayed stale GET resolves with old empty profile
		releaseStaleGet(Response.json({ profile: createEmptyPersonalProfile(), tutorContextActive: false }));
		await pendingGet;

		// Subsequent Skip via PATCH must keep the saved goal intact
		const skipRes = await env.skipPersonalProfileClient();
		assert.equal(skipRes.ok, true);
		if (skipRes.ok) {
			assert.equal(skipRes.profile.onboardingSkipped, true);
			assert.deepEqual(skipRes.profile.goals, ["exam_prep"]);
		}
		assert.deepEqual(env.getCurrent().goals, ["exam_prep"]);
	});

	it("adopts cross-tab remote updates into untouched /profile forms, rejects out-of-order forced GETs, and allows newer SSR hydration after a write", async () => {
		const env = await setup();

		await act(async () => {
			root!.render(
				<env.InteractionLayersProvider>
					<env.PersonalProfilePage initialProfile={createEmptyPersonalProfile()} />
				</env.InteractionLayersProvider>,
			);
		});

		// Simulate remote cross-tab update arriving via custom event while form is untouched
		const remoteProfile: PersonalLearningProfile = {
			...createEmptyPersonalProfile(),
			preferences: { dailyGoalMinutes: 60, freeformNotes: "Remote tab note" },
			updatedAt: "2026-06-01T12:00:00.000Z",
		};
		await act(async () => {
			window.dispatchEvent(new window.CustomEvent("lh:personal-profile-changed", { detail: remoteProfile }));
		});

		assert.equal((byTest("profile-pref-daily-goal") as HTMLInputElement).value, "60");
		assert.equal((byTest("profile-pref-notes") as HTMLTextAreaElement).value, "Remote tab note");
		assert.equal((byTest("profile-save-top") as HTMLButtonElement).disabled, true, "untouched form stays clean after adopting remote update");

		// Out-of-order forced GETs: first GET resolves AFTER second GET with older data -> must be ignored
		let releaseFirst!: (res: Response) => void;
		let releaseSecond!: (res: Response) => void;
		let getCount = 0;
		env.setFetchHook((url, method) => {
			if (url.startsWith("/api/learner/profile") && method === "GET") {
				getCount += 1;
				if (getCount === 1) return new Promise<Response>((r) => { releaseFirst = r; });
				if (getCount === 2) return new Promise<Response>((r) => { releaseSecond = r; });
			}
			return null;
		});

		const firstGet = env.loadPersonalProfileClient(true);
		const secondGet = env.loadPersonalProfileClient(true);
		const newerRemote: PersonalLearningProfile = {
			...remoteProfile,
			preferences: { dailyGoalMinutes: 75, freeformNotes: "Newer GET" },
			updatedAt: "2026-06-01T12:05:00.000Z",
		};
		await act(async () => {
			releaseSecond(Response.json({ profile: newerRemote, tutorContextActive: false }));
			await secondGet;
		});
		await act(async () => {
			releaseFirst(Response.json({ profile: createEmptyPersonalProfile(), tutorContextActive: false }));
			await firstGet;
		});
		assert.equal((byTest("profile-pref-daily-goal") as HTMLInputElement).value, "75");

		// Newer SSR hydration still succeeds even after a prior client write, and invalidates an in-flight GET
		env.setFetchHook(null);
		await act(async () => {
			await env.savePersonalProfileClient({
				...newerRemote,
				preferences: { dailyGoalMinutes: 30 },
			});
		});
		let releaseInFlightGet!: (res: Response) => void;
		env.setFetchHook((url, method) => {
			if (url.startsWith("/api/learner/profile") && method === "GET") {
				return new Promise<Response>((r) => { releaseInFlightGet = r; });
			}
			return null;
		});
		const outstandingGet = env.loadPersonalProfileClient(true);
		const muchNewerSsr: PersonalLearningProfile = {
			...newerRemote,
			preferences: { dailyGoalMinutes: 90, freeformNotes: "Fresh SSR" },
			updatedAt: "2099-01-01T00:00:00.000Z",
		};
		await act(async () => {
			env.hydratePersonalProfile(muchNewerSsr);
		});
		assert.equal((byTest("profile-pref-daily-goal") as HTMLInputElement).value, "90");
		await act(async () => {
			releaseInFlightGet(Response.json({
				profile: { ...newerRemote, preferences: { dailyGoalMinutes: 30 }, updatedAt: "2026-06-01T12:10:00.000Z" },
				tutorContextActive: false,
			}));
			await outstandingGet;
		});
		assert.equal((byTest("profile-pref-daily-goal") as HTMLInputElement).value, "90", "in-flight GET must not revert newer SSR hydration");

		// After full deletion (updatedAt = null), stale SSR data must not resurrect deleted profile entries
		env.setFetchHook(null);
		await act(async () => {
			await env.clearPersonalProfileClient("all");
		});
		assert.equal((byTest("profile-pref-daily-goal") as HTMLInputElement).value, "");
		await act(async () => {
			env.hydratePersonalProfile({
				...newerRemote,
				preferences: { dailyGoalMinutes: 45, freeformNotes: "Stale SSR" },
				updatedAt: "2020-01-01T00:00:00.000Z",
			});
		});
		assert.equal((byTest("profile-pref-daily-goal") as HTMLInputElement).value, "", "stale SSR must not resurrect profile after delete-all");
	});
});
