import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { citationPulseSteps, citationSourceHref, previewCitationReveal, revealCitationSource, revealPlan } from "../components/citation-source.ts";

describe("revealPlan", () => {
	it("navigates to a citation from another chat", () => {
		assert.equal(revealPlan({ citationChatId: "a", currentChatId: "b", rangeFound: true, messageFound: true }), "navigate");
	});
	it("highlights the quote when it can be re-found", () => {
		assert.equal(revealPlan({ citationChatId: "a", currentChatId: "a", rangeFound: true, messageFound: true }), "highlight");
	});
	it("falls back to the message when the quote changed", () => {
		assert.equal(revealPlan({ citationChatId: "a", currentChatId: "a", rangeFound: false, messageFound: true }), "message");
	});
	it("does nothing when the message is gone", () => {
		assert.equal(revealPlan({ citationChatId: "a", currentChatId: "a", rangeFound: false, messageFound: false }), "missing");
	});
});

describe("previewCitationReveal / transcript scoping", () => {
	it("ignores a colliding message anchor outside the active transcript", () => {
		const { document } = parseHTML(`<!doctype html><html><body>
			<div id="foreign"><article id="message-m1">Other session</article></div>
			<div id="active"></div>
		</body></html>`);
		const active = document.getElementById("active") as unknown as HTMLElement;
		const citation = { version: 1 as const, chatId: "chat_a", messageId: "m1", text: "Other", start: 0, end: 5, prefix: "", suffix: "" };
		assert.equal(previewCitationReveal(active, citation, "chat_a"), "missing");
		assert.equal(revealCitationSource({ transcript: active, scroll: null, citation, currentChatId: "chat_a", navigate() {} }), "missing");
		assert.equal(document.getElementById("message-m1")?.classList.contains("lh-source-highlight"), false);

		const inside = document.createElement("article");
		inside.id = "message-m2";
		active.appendChild(inside);
		assert.equal(previewCitationReveal(active, { ...citation, messageId: "m2" }, "chat_a"), "message");
	});
});

describe("compact citation reveal", () => {
	it("uses exactly two quick pulses and no prolonged final hold", () => {
		assert.deepEqual(citationPulseSteps(false), [[true, 0], [false, 250], [true, 500], [false, 750]]);
	});
	it("respects reduced motion with one short steady highlight", () => {
		assert.deepEqual(citationPulseSteps(true), [[true, 0], [false, 750]]);
	});
});

describe("citationSourceHref", () => {
	it("is the existing message-anchor link into the citation's chat", () => {
		assert.equal(citationSourceHref({ chatId: "c 1", messageId: "m/2" }), "/chat/c%201#message-m%2F2");
	});
});
