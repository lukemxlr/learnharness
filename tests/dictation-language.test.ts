import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { DEEPGRAM_SERVER_URL, DICTATION_LANGUAGES, deepgramListenUrl, isDictationLanguage, normalizeDictationServerUrl } from "../src/core/dictation.ts";
import { sanitizeUserSettings } from "../src/core/settings.ts";
import { resolveSettings } from "../src/core/settings-resolution.ts";
import { parseDictationSettingsBody } from "../src/server/settings-body.ts";

describe("Nova-3 dictation language contract", () => {
	it("offers monolingual languages/locales and a distinct multilingual mode", () => {
		assert.equal(DICTATION_LANGUAGES[0]?.code, "multi");
		assert.equal(new Set(DICTATION_LANGUAGES.map((item) => item.code)).size, DICTATION_LANGUAGES.length);
		for (const code of ["en", "fr", "ru", "sv", "pl", "en-GB", "pt-BR", "zh-Hant", "ar-EG", "multi"]) {
			assert.ok(isDictationLanguage(code), code);
		}
		// Xhosa and Zulu are documented for multi, not monolingual Nova-3.
		for (const code of ["xh", "zu", "en-CA", "auto", "xx", "pl&model=other", null, 3]) {
			assert.equal(isDictationLanguage(code), false, String(code));
		}
		const labels = DICTATION_LANGUAGES.slice(1).map((item) => item.label);
		assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b, "en")));
	});

	it("only language varies in the streaming URL; all tuned parameters survive", () => {
		for (const { code: language } of DICTATION_LANGUAGES) {
			const url = new URL(deepgramListenUrl(language));
			assert.equal(url.origin + url.pathname, "wss://api.deepgram.com/v1/listen");
			assert.deepEqual(Object.fromEntries(url.searchParams), {
				model: "nova-3", encoding: "linear16", sample_rate: "16000", channels: "1",
				smart_format: "true", punctuate: "true", endpointing: "300", language,
			});
		}
	});

	it("old records default to English and explicit preferences resolve without a migration", () => {
		assert.equal(resolveSettings(null).dictation.language, "en");
		assert.equal(resolveSettings({ version: 1 }).dictation.language, "en");
		for (const language of ["pl", "multi", "en-GB"] as const) {
			const record = sanitizeUserSettings({ version: 1, dictation: { language } });
			assert.equal(record?.version, 1);
			assert.equal(resolveSettings(record).dictation.language, language);
		}
	});

	it("rejects invalid API values and drops invalid stored preferences", () => {
		assert.deepEqual(parseDictationSettingsBody({}), { ok: true, settings: {} });
		assert.deepEqual(parseDictationSettingsBody({ language: "multi" }), { ok: true, settings: { language: "multi" } });
		for (const value of [null, [], "pl", { language: "xx" }, { language: null }, { language: 3 }]) {
			assert.equal(parseDictationSettingsBody(value).ok, false);
		}
		for (const dictation of [null, [], "pl", { language: "xx" }, { language: 3 }]) {
			const record = sanitizeUserSettings({ version: 1, dictation, general: { autoUpdate: false } });
			assert.equal(resolveSettings(record).dictation.language, "en");
			assert.equal(record?.general?.autoUpdate, false);
		}
	});
});

const testData = mkdtempSync(path.join(tmpdir(), "lh-dictation-settings-"));
process.env.LH_DATA_DIR = testData;
after(() => { rmSync(testData, { recursive: true, force: true }); });
const { readSettings, writeSettings } = await import("../src/store/settings.ts");

it("the section route persists language independently and rejects unsupported values without writing", async () => {
	const { PUT } = await import("../app/api/settings/[section]/route.ts");
	writeSettings({ version: 1, general: { autoUpdate: false } });
	const put = (language: string) => PUT(new Request("http://localhost/api/settings/dictation", {
		method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ language }),
	}), { params: Promise.resolve({ section: "dictation" }) });
	assert.equal((await put("pl")).status, 200);
	const saved = { version: 1, dictation: { language: "pl" }, general: { autoUpdate: false } };
	assert.deepEqual(readSettings(), saved);
	assert.equal((await put("unsupported")).status, 400);
	assert.deepEqual(readSettings(), saved);
	const general = await PUT(new Request("http://localhost/api/settings/general", {
		method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ autoUpdate: true }),
	}), { params: Promise.resolve({ section: "general" }) });
	assert.equal(general.status, 200);
	assert.deepEqual(readSettings(), { ...saved, general: { autoUpdate: true } }, "auto-update cannot erase dictation language");
});

describe("Deepgram-compatible dictation server", () => {
	it("normalizes http(s) base URLs and rejects everything else", () => {
		assert.equal(normalizeDictationServerUrl(" http://127.0.0.1:8765/ "), "http://127.0.0.1:8765");
		assert.equal(normalizeDictationServerUrl("https://stt.example.test/deepgram/"), "https://stt.example.test/deepgram");
		for (const value of ["", "  ", "ftp://example.test", "ws://example.test", "not a url", "https://example.test/?key=x", "https://user:pw@example.test", 3, null]) {
			assert.equal(normalizeDictationServerUrl(value), null, String(value));
		}
	});

	it("opens the socket on the token's server, ws for http and wss for https", () => {
		assert.ok(deepgramListenUrl("en").startsWith(`wss://api.deepgram.com/v1/listen?`));
		assert.ok(deepgramListenUrl("en", DEEPGRAM_SERVER_URL).startsWith("wss://api.deepgram.com/v1/listen?"));
		assert.ok(deepgramListenUrl("es", "http://127.0.0.1:8765").startsWith("ws://127.0.0.1:8765/v1/listen?"));
		assert.ok(deepgramListenUrl("es", "https://stt.example.test/dg").startsWith("wss://stt.example.test/dg/v1/listen?"));
	});

	it("stores, sanitizes and resolves the server URL", () => {
		assert.deepEqual(parseDictationSettingsBody({ language: "es", serverUrl: "http://127.0.0.1:8765/" }), { ok: true, settings: { language: "es", serverUrl: "http://127.0.0.1:8765" } });
		assert.deepEqual(parseDictationSettingsBody({ language: "es", serverUrl: "" }), { ok: true, settings: { language: "es" } });
		assert.equal(parseDictationSettingsBody({ serverUrl: "ftp://x" }).ok, false);
		assert.deepEqual(sanitizeUserSettings({ version: 1, dictation: { language: "es", serverUrl: "javascript:alert(1)" } })?.dictation, { language: "es" });
		assert.equal(resolveSettings(null).dictation.serverUrl, null);
		assert.equal(resolveSettings({ version: 1, dictation: { serverUrl: "http://127.0.0.1:8765" } }).dictation.serverUrl, "http://127.0.0.1:8765");
	});
});
