import assert from "node:assert/strict";
import { it } from "node:test";

import { codeRuntime } from "../components/code-highlighting.ts";

import { createPluginUiStore } from "../components/plugin-ui-host.tsx";

function fixture() {
	const activation = new AbortController(), caller = new AbortController();
	const ui = createPluginUiStore().createUi({ signal: activation.signal });
	const highlight = (text: string, language = "js") => ui.highlightCode({ text, language }, { signal: caller.signal });
	return { activation, caller, ui, highlight };
}

it("validates inputs and does not prepare a grammar for aborted, empty, plain, unsupported or oversized requests", async t => {
	const prepare = t.mock.method(codeRuntime, "prepare");
	const { caller, ui, highlight } = fixture();
	const signal = caller.signal;
	assert.deepEqual(await highlight("", "js"), { status: "highlighted", ranges: [] });
	for (const language of ["", "text", "txt", "plain", "plaintext"]) {
		assert.deepEqual(await highlight("const plain = true;", language), { status: "highlighted", ranges: [] });
	}
	for (const language of ["totally-unknown", "__proto__", "constructor"]) {
		assert.deepEqual(await highlight("code", language), { status: "plain", reason: "unsupported-language" });
	}
	for (const [text, lang] of [["a\n".repeat(400), "js"], ["a".repeat(2_001), "js"], ["a".repeat(1_000).concat("\n").repeat(24), "js"], ["a", "x".repeat(65)]] as const) {
		assert.deepEqual(await highlight(text, lang), { status: "plain", reason: "too-large" });
	}
	await assert.rejects(ui.highlightCode({ text: 42, language: "js" } as never, { signal }), TypeError);
	await assert.rejects(ui.highlightCode({ text: "a", language: null } as never, { signal }), TypeError);
	await assert.rejects(ui.highlightCode({ text: "a", language: "js" }, undefined as never), TypeError);
	await assert.rejects(ui.highlightCode({ text: "a", language: "js" }, { signal: { aborted: false } as never }), TypeError);
	caller.abort();
	await assert.rejects(highlight("const x = 1;"), { name: "AbortError" });
	const stopped = fixture(); stopped.activation.abort();
	await assert.rejects(stopped.highlight("constructor"), { name: "AbortError" });
	assert.equal(prepare.mock.callCount(), 0);
});

it("styles exact UTF-16 slices through emoji, tabs, CRLF, empty lines and a multiline comment", async t => {
	// Test offsets independent of CPU contention. The deadline is exercised separately.
	t.mock.method(performance, "now", () => 0);
	t.mock.method(Date, "now", () => 0);
	const { highlight } = fixture();
	const text = '\tconst x = "🎨"; /* first\r\n\tsecond */\r\n\r\nconst y = 42;\r\n';
	const engine = await codeRuntime.prepare("javascript", false);
	assert.ok(engine);
	engine.privateMarkdownTokens(text, "javascript"); // Warm exact grammar paths; clock tests cover the cold budget.
	const result = await highlight(text, " JS ");
	assert.equal(result.status, "highlighted");
	assert.deepEqual(await highlight(text, "javascript"), result);
	const { ranges } = result;
	let at = 0;
	for (const { from, to } of ranges) {
		assert.ok(from >= at && to > from && to <= text.length);
		assert.match(text.slice(at, from), /^(?:\r\n)*$/);
		assert.ok(!text.slice(from, to).includes("\n"));
		at = to;
	}
	assert.equal(text.slice(at), "\r\n");
	const find = (part: string) => ranges.find(({ from, to }) => text.slice(from, to).includes(part));
	assert.deepEqual(find("const"), { from: 1, to: 6, light: "#D73A49", dark: "#F97583" });
	assert.equal(find("🎨")?.light, "#032F62");
	assert.equal(find("second */")?.dark, "#6A737D");
	assert.equal(find("42")?.from, text.indexOf("42"));
});

it("caller and activation abort settlement is prompt and does not cancel a shared grammar load", { timeout: 1_500 }, async t => {
	const engine = await codeRuntime.prepare("javascript", false);
	assert.ok(engine);
	const actualLoad = engine.loadLanguage;
	const { promise: gate, resolve } = Promise.withResolvers<void>();
	const { promise: entered, resolve: loading } = Promise.withResolvers<void>();
	const load = t.mock.method(engine, "loadLanguage", async (language: Parameters<typeof actualLoad>[0]) => {
		loading();
		await gate;
		return actualLoad(language);
	});
	const retiredCaller = fixture(), retiredActivation = fixture(), surviving = fixture();
	const first = retiredCaller.highlight("FROM scratch", "dockerfile");
	const second = retiredActivation.highlight("FROM scratch", "dockerfile");
	const last = surviving.highlight("FROM scratch", "dockerfile");
	try {
		await entered;
		const reason = new Error("newer edit");
		retiredCaller.caller.abort(reason);
		retiredActivation.activation.abort();
		await assert.rejects(first, error => error === reason);
		await assert.rejects(second, { name: "AbortError" });
	} finally { resolve(); }
	assert.equal((await last).status, "highlighted");
	assert.equal(load.mock.callCount(), 1);
});

it("bounds simultaneous requests and settles failed language loads without poisoning later callers", async t => {
	const engine = await codeRuntime.prepare("javascript", false);
	assert.ok(engine);
	const load = engine.loadLanguage;
	const { promise, reject } = Promise.withResolvers<void>();
	t.mock.method(engine, "loadLanguage", () => promise);
	const { highlight } = fixture();
	const inFlight = Array.from({ length: 4 }, () => highlight("[section]\na=1", "ini"));
	assert.deepEqual(await highlight("const busy = true"), { status: "plain", reason: "unavailable" });
	reject(new Error("fixture grammar failure"));
	for (const pending of inFlight) assert.deepEqual(await pending, { status: "plain", reason: "unavailable" });
	t.mock.restoreAll();
	assert.equal(engine.loadLanguage, load);
	assert.equal((await highlight("[section]\na=1", "ini")).status, "highlighted");
});

it("times out plugin readiness without releasing the shared load early", async t => {
	const engine = await codeRuntime.prepare("javascript", false);
	assert.ok(engine);
	const actualLoad = engine.loadLanguage;
	const { promise: gate, resolve: finish } = Promise.withResolvers<void>();
	const { promise: entered, resolve: loading } = Promise.withResolvers<void>();
	const load = t.mock.method(engine, "loadLanguage", async (language: Parameters<typeof actualLoad>[0]) => {
		loading();
		await gate;
		return actualLoad(language);
	});
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { highlight } = fixture();
	const first = highlight('variable "example" {}', "hcl");
	const markdown = codeRuntime.prepare("hcl", false);
	try {
		await entered;
		t.mock.timers.tick(5_000);
		assert.deepEqual(await first, { status: "plain", reason: "unavailable" });
		assert.deepEqual(await highlight('variable "next" {}', "hcl"), { status: "plain", reason: "unavailable" });
		assert.equal(load.mock.callCount(), 1);
	} finally { finish(); t.mock.timers.reset(); }
	assert.equal(await markdown, engine, "HostMarkdown still gets the late shared grammar");
});

it("separates ready jobs by task and cancels a queued caller before tokenization", async t => {
	const engine = await codeRuntime.prepare("javascript", false);
	assert.ok(engine);
	const cancelled = fixture();
	const seen: string[] = [];
	t.mock.method(engine, "pluginRanges", (text: string) => {
		seen.push(text);
		if (text === "first") cancelled.caller.abort();
		return { status: "highlighted", ranges: [] };
	});
	const first = fixture().highlight("first");
	const aborted = assert.rejects(cancelled.highlight("cancelled"), { name: "AbortError" });
	const last = fixture().highlight("last");
	await first;
	assert.deepEqual(seen, ["first"], "the next ready job has not run in the same task");
	await aborted;
	await last;
	assert.deepEqual(seen, ["first", "last"]);
});

it("returns plain rather than partial output when the token budget is exceeded", async t => {
	t.mock.method(performance, "now", () => 0);
	t.mock.method(Date, "now", () => 0);
	const { highlight } = fixture();
	const text = ('1,"",'.repeat(330) + '\n').repeat(6);
	assert.deepEqual(await highlight(text, "json"), { status: "plain", reason: "too-large" });
});

it("uses a higher first-use deadline, then discards a late scanner result without changing Markdown tokens", async t => {
	const { highlight } = fixture();
	const text = "[package]\nname = 'fixture'";
	const engine = await codeRuntime.prepare("toml", false);
	assert.ok(engine);
	let reads = 0, warm = false;
	t.mock.method(Date, "now", () => 0);
	// The first scan advances the clock but is within the cold budget.
	// On the next run there's a single spike during scanning, not at return.
	t.mock.method(performance, "now", () => {
		reads++;
		return warm ? (reads === 3 ? 60 : 0) : (reads === 1 ? 0 : 60);
	});
	assert.equal((await highlight(text, "toml")).status, "highlighted");
	warm = true; reads = 0;
	assert.deepEqual(await highlight(text, "toml"), { status: "plain", reason: "unavailable" });
	assert.deepEqual(engine.privateMarkdownTokens(text, "toml").tokens.map(line => line.map(token => token.content).join("")), text.split("\n"));
});
