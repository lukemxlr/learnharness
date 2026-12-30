import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { NextRequest } from "next/server";

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-c04-private-"));
const DATA_DIR = path.join(TEST_ROOT, "profile");
const AUTH_FILE = path.join(TEST_ROOT, "auth.json");
fs.mkdirSync(DATA_DIR, { recursive: true });
process.env.LH_DATA_DIR = DATA_DIR;
process.env.LH_AUTH_FILE = AUTH_FILE;
process.env.LH_IGNORE_ENV_KEYS = "1";
(process.env as Record<string, string | undefined>).NODE_ENV = "test";

const { privateMessages, privateTutorModel, privateTutorReply } = await import("../src/server/private-tutor.ts");
const { POST: privateTutorPost } = await import("../app/api/private-tutor/route.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { stores } = await import("../src/server/stores.ts");
const { saveKey } = await import("../src/server/keys.ts");
const { closeAppDb } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { proxy } = await import("../proxy.ts");

bootstrapProfileStorage(DATA_DIR);

after(() => {
	closeAppDb();
	releaseAllProfileLocks();
	fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

describe("C04 private text tutor unit checks", () => {
	it("validates plain-text alternating message arrays strictly", () => {
		const single = privateMessages(["Hello"]);
		assert.equal(single?.length, 1);
		assert.equal(single?.[0]?.role, "user");

		const multi = privateMessages(["Explain limits", "A limit describes...", "Give an example"]);
		assert.equal(multi?.length, 3);
		assert.equal(multi?.[0]?.role, "user");
		assert.equal(multi?.[1]?.role, "assistant");
		assert.equal(multi?.[2]?.role, "user");

		assert.equal(privateMessages([]), null);
		assert.equal(privateMessages(["u1", "a1"]), null);
		assert.equal(privateMessages(["   "]), null);
		assert.equal(privateMessages([{ role: "user", content: "hi" }]), null);
		assert.equal(privateMessages(["x".repeat(64001)]), null);
		assert.equal(privateMessages(Array.from({ length: 101 }, (_, i) => `m${i}`)), null);
	});

	it("blocks external CLI providers and surfaces configured non-CLI tutors", () => {
		stores.settingsStore.writeSettings({
			version: 2,
			models: { strong: { model: { provider: "claude-code", id: "claude-sonnet-4-5" } } },
		});
		assert.equal(privateTutorModel(), null);

		stores.settingsStore.writeSettings({
			version: 2,
			models: { strong: { model: { provider: "antigravity", id: "gemini-2.5-pro" } } },
		});
		assert.equal(privateTutorModel(), null);

		const saved = saveKey("OPENAI_API_KEY", "sk-test-private-tutor-123456");
		assert.equal(saved.ok, true);
		stores.settingsStore.writeSettings({
			version: 2,
			models: { strong: { model: { provider: "openai", id: "gpt-4o-mini" } } },
		});
		assert.deepEqual(privateTutorModel(), { provider: "openai", id: "gpt-4o-mini", endpoint: undefined });
	});

	it("rejects extra fields, non-JSON requests, and mismatched model/endpoint", async () => {
		const saved = saveKey("OPENAI_API_KEY", "sk-test-private-tutor-123456");
		assert.equal(saved.ok, true);
		stores.settingsStore.writeSettings({
			version: 2,
			models: { strong: { model: { provider: "openai", id: "gpt-4o-mini" } } },
		});

		const controller = new AbortController();
		const extraField = await privateTutorReply(
			{ provider: "openai", id: "gpt-4o-mini", messages: ["Hi"], tools: ["read"] },
			controller.signal,
		);
		assert.equal(extraField.status, 400);

		const changedModel = await privateTutorReply(
			{ provider: "openai", id: "gpt-4o", messages: ["Hi"] },
			controller.signal,
		);
		assert.equal(changedModel.status, 409);

		const changedEndpoint = await privateTutorReply(
			{ provider: "openai", id: "gpt-4o-mini", endpoint: "https://other.invalid/v1", messages: ["Hi"] },
			controller.signal,
		);
		assert.equal(changedEndpoint.status, 409);

		const wrongContentType = await privateTutorPost(
			new Request("http://127.0.0.1:3000/api/private-tutor", {
				method: "POST",
				headers: { "content-type": "text/plain" },
				body: "hello",
			}),
		);
		assert.equal(wrongContentType.status, 415);
		assert.equal(wrongContentType.headers.get("cache-control"), "no-store");

		const upperJson = await privateTutorPost(
			new Request("http://127.0.0.1:3000/api/private-tutor", {
				method: "POST",
				headers: { "content-type": "Application/JSON; charset=utf-8" },
				body: JSON.stringify({ provider: "openai", id: "gpt-4o", messages: ["Hi"] }),
			}),
		);
		assert.equal(upperJson.status, 409);
		assert.equal(upperJson.headers.get("cache-control"), "no-store");
	});

	it("marks /private as isolated no-store and strips spoofed private header elsewhere", () => {
		const privateReq = new NextRequest("http://127.0.0.1:3000/private");
		const privateRes = proxy(privateReq);
		assert.equal(privateRes.headers.get("cache-control"), "private, no-store");
		assert.equal(privateRes.headers.get("x-middleware-request-x-lh-private-page"), "1");

		const spoofedReq = new NextRequest("http://127.0.0.1:3000/chat/new", {
			headers: { "x-lh-private-page": "1" },
		});
		const spoofedRes = proxy(spoofedReq);
		assert.equal(spoofedRes.headers.get("x-middleware-request-x-lh-private-page"), null);
	});
});
