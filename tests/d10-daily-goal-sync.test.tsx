import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { createEmptyPersonalProfile, type PersonalLearningProfile } from "../src/core/index.ts";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let restore: (() => void) | undefined;

function makeProfile(dailyGoalMinutes: number, updatedAt: string): PersonalLearningProfile {
	return { ...createEmptyPersonalProfile(), updatedAt, preferences: { dailyGoalMinutes } };
}

function controllableSource() {
	const events = new Map<string, Set<(data: string) => void>>();
	const opens = new Set<() => void>();
	return {
		source: {
			close() {},
			onOpen(cb: () => void) {
				opens.add(cb);
			},
			onEvent(name: string, cb: (data: string) => void) {
				const set = events.get(name) ?? new Set();
				events.set(name, set);
				set.add(cb);
			},
		},
		push(name: string, payload: unknown) {
			for (const cb of events.get(name) ?? []) cb(JSON.stringify(payload));
		},
		open() {
			for (const cb of opens) cb();
		},
	};
}

async function mountProfileProbe() {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const globals = {
		React,
		window: dom.window,
		self: dom.window,
		document: dom.document,
		Node: dom.window.Node,
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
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
	const { createRoot } = await import("react-dom/client");
	const { ServerEventsProvider } = await import("../components/server-events.tsx");
	const { usePersonalProfile, resetPersonalProfileStoreForTests } = await import("../components/profile/profile-store.ts");
	resetPersonalProfileStoreForTests();

	let serverProfile = makeProfile(30, "2026-12-30T09:00:00.000Z");
	let profileGets = 0;
	globalThis.fetch = (async (input) => {
		const url = String(input);
		if (url === "/api/learner/profile") {
			profileGets += 1;
			return Response.json({ profile: serverProfile, tutorContextActive: false });
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;

	function Probe() {
		const { loaded, profile } = usePersonalProfile();
		return <div data-testid="profile-probe">{loaded ? String(profile.preferences.dailyGoalMinutes ?? "none") : "loading"}</div>;
	}

	const source = controllableSource();
	root = createRoot(dom.document.getElementById("root")!);
	await act(async () => {
		root!.render(
			<ServerEventsProvider connect={() => source.source}>
				<Probe />
			</ServerEventsProvider>,
		);
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	const probe = () => document.querySelector('[data-testid="profile-probe"]')?.textContent;
	const settle = async () => {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	};
	return {
		source,
		probe,
		settle,
		profileGets: () => profileGets,
		setServerProfile: (profile: PersonalLearningProfile) => {
			serverProfile = profile;
		},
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

describe("D10 daily goal SSE profile synchronisation", () => {
	it("reloads the profile on target changes, reconnect resync and restore broadcasts", async () => {
		const mock = await mountProfileProbe();
		assert.equal(mock.probe(), "30");
		assert.equal(mock.profileGets(), 1);

		mock.source.push("daily-goal-changed", {});
		await mock.settle();
		assert.equal(mock.profileGets(), 1, "time-only events do not reload the profile");
		mock.source.push("daily-goal-changed", { targetChanged: false });
		await mock.settle();
		assert.equal(mock.profileGets(), 1, "targetChanged=false is filtered out");

		mock.setServerProfile(makeProfile(45, "2026-12-30T09:01:00.000Z"));
		mock.source.push("daily-goal-changed", { targetChanged: true });
		await mock.settle();
		assert.equal(mock.profileGets(), 2);
		assert.equal(mock.probe(), "45");

		mock.setServerProfile(makeProfile(60, "2026-12-30T09:02:00.000Z"));
		act(() => mock.source.open());
		await mock.settle();
		assert.equal(mock.profileGets(), 3, "reconnect resync heals a missed targetChanged event");
		assert.equal(mock.probe(), "60");

		mock.setServerProfile(makeProfile(50, "2026-12-30T09:03:00.000Z"));
		mock.source.push("daily-goal-changed", { targetChanged: true });
		await mock.settle();
		assert.equal(mock.profileGets(), 4, "another client receives the restore broadcast");
		assert.equal(mock.probe(), "50");
	});
});
