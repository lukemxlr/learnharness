import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { MessageResponse } from "../components/ai-elements/message.tsx";

const { window, document } = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { React, window, document, Element: window.Element,
	HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });

test("Copy table writes formatted Markdown, including links and TeX, to the clipboard", async () => {
	const source = "| Heading | Value |\n| :--- | ---: |\n| **bold** and `code` | [Guide](https://example.invalid/guide) and $x^2$ |";
	let copied = "";
	const saved = Object.getOwnPropertyDescriptor(globalThis, "navigator");
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
		clipboard: { writeText: async (value: string) => { copied = value; } },
	} });
	const root = createRoot(document.body);
	try {
		await act(async () => root.render(<MessageResponse>{source}</MessageResponse>));
		await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Copy table"]')!.click());
		assert.equal(copied, source);
	} finally {
		await act(async () => root.unmount());
		if (saved) Object.defineProperty(globalThis, "navigator", saved);
		else Reflect.deleteProperty(globalThis, "navigator");
	}
});
