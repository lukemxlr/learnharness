import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { practiceProgress, type Support } from "../src/core/index.ts";

type ControlsProps = React.ComponentProps<typeof import("../components/practice-controls.tsx").PracticeControls>;
let PracticeControls: typeof import("../components/practice-controls.tsx").PracticeControls;

function controlsProps(active: string, help: Support | undefined, ask: ControlsProps["ask"] = () => {}): ControlsProps {
	return {
		progress: { ...practiceProgress([]), help },
		started: 0,
		active,
		busy: false,
		open: false,
		onOpen: () => {},
		onReview: () => {},
		decide: async () => {},
		ask,
		replace: () => {},
		dismiss: () => {},
	};
}

async function fixture(run: (controls: {
	render: (props: ControlsProps) => Promise<void>;
	input: () => HTMLInputElement;
	type: (value: string) => Promise<void>;
	clickReply: () => Promise<void>;
}) => Promise<void>) {
	const dom = parseHTML("<!doctype html><html><body><main></main></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const globals = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		Element: dom.window.Element,
		Event: dom.window.Event,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const previous = Object.getOwnPropertyDescriptors(globalThis);
	Object.assign(globalThis, globals);
	({ PracticeControls } = await import("../components/practice-controls.tsx"));
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.querySelector("main")!);
	const input = () => {
		const field = dom.document.querySelector<HTMLInputElement>('[aria-label="Activity reply"]');
		assert.ok(field, "activity reply field is visible");
		return field;
	};
	try {
		await run({
			render: async props => {
				await act(async () => root.render(<PracticeControls {...props} />));
			},
			input,
			type: async value => {
				const field = input();
				await act(async () => {
					field.focus();
					// Browsers default an input without type to "text"; linkedom reports null,
					// which makes React's change plugin skip the input event.
					if (!field.type) field.setAttribute("type", "text");
					const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
					if (setter) setter.call(field, value);
					else field.value = value;
					field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
				});
			},
			clickReply: async () => {
				const button = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(candidate => candidate.textContent === "Reply");
				assert.ok(button, "Reply button is visible");
				await act(async () => { button.click(); });
			},
		});
	} finally {
		await act(async () => root.unmount());
		await new Promise(resolve => setTimeout(resolve, 10));
		for (const key of Object.keys(globals)) {
			if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

test("activity reply drafts stay with their task and support activity", async () => {
	await fixture(async controls => {
		await controls.render(controlsProps("task-a", "Warm-up"));
		await controls.type("A warm-up reply");
		assert.equal(controls.input().value, "A warm-up reply");

		await controls.render(controlsProps("task-b", "Warm-up"));
		assert.equal(controls.input().value, "", "task A's draft does not appear for task B");
		await controls.type("B warm-up reply");

		await controls.render(controlsProps("task-b", "Challenge"));
		assert.equal(controls.input().value, "", "the warm-up draft does not appear for the challenge");
		await controls.type("B challenge reply");

		await controls.render(controlsProps("task-a", "Warm-up"));
		assert.equal(controls.input().value, "A warm-up reply");
		await controls.render(controlsProps("task-b", "Warm-up"));
		assert.equal(controls.input().value, "B warm-up reply");
		await controls.render(controlsProps("task-b", "Challenge"));
		assert.equal(controls.input().value, "B challenge reply");
	});
});

test("a delayed acceptance does not clear a newer reply draft", async () => {
	await fixture(async controls => {
		let accept: (() => void) | undefined;
		const sent: { activity: Support; reply?: string }[] = [];
		const ask: ControlsProps["ask"] = (activity, reply, accepted) => {
			sent.push({ activity, reply });
			accept = accepted;
		};
		await controls.render(controlsProps("task-a", "Warm-up", ask));
		await controls.type("first reply");
		await controls.clickReply();
		assert.deepEqual(sent, [{ activity: "Follow-up", reply: "first reply" }]);
		assert.ok(accept);

		await controls.type("newer reply");
		await act(async () => accept!());
		assert.equal(controls.input().value, "newer reply");

		await controls.clickReply();
		await act(async () => accept!());
		assert.equal(controls.input().value, "", "acceptance still clears the reply it sent");
	});
});

test("a delayed acceptance from an earlier activity keeps the next activity's reply", async () => {
	await fixture(async controls => {
		let accept: (() => void) | undefined;
		const ask: ControlsProps["ask"] = (_activity, _reply, accepted) => { accept = accepted; };
		await controls.render(controlsProps("task-a", "Warm-up", ask));
		await controls.type("answer to warm-up");
		await controls.clickReply();
		assert.ok(accept);

		await controls.render(controlsProps("task-a", "Follow-up", ask));
		assert.equal(controls.input().value, "");
		await controls.type("details for the follow-up");
		await act(async () => accept!());
		assert.equal(controls.input().value, "details for the follow-up");
	});
});
