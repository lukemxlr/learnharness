import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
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
const { persistCustomAuth } = await import("../src/server/custom-provider-auth.ts");
const { syncCustomProvider } = await import("../src/server/custom-provider.ts");
const { piModels } = await import("../src/agent/models.ts");
const { stores } = await import("../src/server/stores.ts");
const { saveKey } = await import("../src/server/keys.ts");
const { closeAppDb } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks, setMaintenancePhase } = await import("../src/store/sqlite/profile-lock.ts");
const { proxy } = await import("../proxy.ts");

bootstrapProfileStorage(DATA_DIR);

after(() => {
	setMaintenancePhase(DATA_DIR, "idle");
	closeAppDb();
	releaseAllProfileLocks();
	fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

async function listen(handler: http.RequestListener): Promise<{ server: http.Server; baseUrl: string }> {
	const server = http.createServer(handler);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const addr = server.address();
	if (!addr || typeof addr === "string") throw new Error("Failed to bind loopback server");
	return { server, baseUrl: `http://127.0.0.1:${addr.port}/v1` };
}

function configureCustomTeacher(baseUrl: string, modelId = "private-test-model") {
	const credentialBindingId = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
	persistCustomAuth({ version: 1, id: credentialBindingId, baseUrl, authMode: "keyless" }, undefined);
	stores.settingsStore.writeSettings({
		version: 2,
		customProvider: {
			baseUrl,
			authMode: "keyless",
			credentialBindingId,
			models: [{ id: modelId, reasoning: false }],
		},
		models: { strong: { model: { provider: "custom", id: modelId } } },
	});
	syncCustomProvider();
}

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

	it("rejects extra fields, invalid media types, and mismatched model/endpoint", async () => {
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

		for (const badType of ["text/plain", "application/jsonp", "application/json-invalid", "application/json+extra"]) {
			const res = await privateTutorPost(
				new Request("http://127.0.0.1:3000/api/private-tutor", {
					method: "POST",
					headers: { "content-type": badType },
					body: JSON.stringify({ provider: "openai", id: "gpt-4o-mini", messages: ["Hi"] }),
				}),
			);
			assert.equal(res.status, 415, `expected 415 for ${badType}`);
			assert.equal(res.headers.get("cache-control"), "no-store");
		}

		const upperJson = await privateTutorPost(
			new Request("http://127.0.0.1:3000/api/private-tutor", {
				method: "POST",
				headers: { "content-type": "Application/JSON ; charset=utf-8" },
				body: JSON.stringify({ provider: "openai", id: "gpt-4o", messages: ["Hi"] }),
			}),
		);
		assert.equal(upperJson.status, 409);
		assert.equal(upperJson.headers.get("cache-control"), "no-store");
	});

	it("rejects HTTP 307 and 308 redirects so prompts never reach an undisclosed origin", async () => {
		let redirectStatus = 307;
		let primaryHits = 0;
		let secondaryHits = 0;
		const secondary = await listen((req, res) => {
			secondaryHits += 1;
			req.resume();
			res.writeHead(200, { "content-type": "application/json" });
			res.end("{}");
		});
		const primary = await listen((req, res) => {
			primaryHits += 1;
			req.resume();
			res.writeHead(redirectStatus, { location: `${secondary.baseUrl}/chat/completions` });
			res.end();
		});
		try {
			configureCustomTeacher(primary.baseUrl);
			const model = privateTutorModel();
			assert.deepEqual(model, { provider: "custom", id: "private-test-model", endpoint: primary.baseUrl });

			for (const status of [307, 308]) {
				redirectStatus = status;
				const beforePrimary = primaryHits;
				const res = await privateTutorPost(
					new Request("http://127.0.0.1:3000/api/private-tutor", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ ...model, messages: [`RedirectProbeC04_${status}`] }),
					}),
				);
				assert.equal(res.status, 503, `expected 503 on HTTP ${status} redirect`);
				const payload = await res.text();
				assert.equal(payload.includes("RedirectProbeC04"), false);
				assert.equal(primaryHits - beforePrimary, 1, `no retry expected on HTTP ${status} redirect`);
				assert.equal(secondaryHits, 0, `undisclosed second origin must receive 0 requests on HTTP ${status}`);
			}
		} finally {
			primary.server.close();
			secondary.server.close();
		}
	});

	it("blocks dispatch when the request is already aborted or profile maintenance starts mid-request", async () => {
		let providerHits = 0;
		const upstream = await listen((req, res) => {
			providerHits += 1;
			req.resume();
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.end("data: [DONE]\n\n");
		});
		try {
			configureCustomTeacher(upstream.baseUrl);
			const model = privateTutorModel();
			assert.ok(model);

			// 1) Already-aborted request never contacts provider.
			const aborted = new AbortController();
			aborted.abort();
			const abortedRes = await privateTutorPost(
				new Request("http://127.0.0.1:3000/api/private-tutor", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ ...model, messages: ["AbortedProbeC04"] }),
					signal: aborted.signal,
				}),
			);
			assert.equal(abortedRes.status, 499);
			assert.equal(providerHits, 0);

			// 2) Maintenance starts while request body is being pulled (after initial route admission):
			// revalidation blocks dispatch before contacting the provider.
			const encoded = new TextEncoder().encode(
				JSON.stringify({ ...model, messages: ["MaintenanceProbeC04"] }),
			);
			let pulls = 0;
			const slowBody = new ReadableStream<Uint8Array>({
				pull(controller) {
					pulls += 1;
					if (pulls === 1) {
						controller.enqueue(encoded.subarray(0, 12));
						return;
					}
					setMaintenancePhase(DATA_DIR, "exclusive");
					controller.enqueue(encoded.subarray(12));
					controller.close();
				},
			});
			const slowReq = new Request("http://127.0.0.1:3000/api/private-tutor", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: slowBody,
				// @ts-expect-error Node undici requires duplex for ReadableStream request bodies.
				duplex: "half",
			});
			const maintenanceRes = await privateTutorPost(slowReq);
			assert.equal(pulls, 2, "body pull must run after initial route admission before maintenance starts");
			assert.equal(maintenanceRes.status, 503);
			assert.equal(providerHits, 0);
		} finally {
			setMaintenancePhase(DATA_DIR, "idle");
			upstream.server.close();
		}
	});

	it("discards non-2xx provider error bodies before SDK debug logging can record echoed prompts", async () => {
		const marker = "DebugLogLeakProbeC04x881";
		const upstream = await listen((req, res) => {
			req.resume();
			res.writeHead(400, { "content-type": "text/plain" });
			res.end(`upstream rejected prompt: ${marker}`);
		});
		const prevLog = process.env.OPENAI_LOG;
		const captured: string[] = [];
		const origConsole = {
			debug: console.debug,
			info: console.info,
			log: console.log,
			warn: console.warn,
			error: console.error,
		};
		const record = (...args: unknown[]) => {
			captured.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
		};
		process.env.OPENAI_LOG = "debug";
		console.debug = record;
		console.info = record;
		console.log = record;
		console.warn = record;
		console.error = record;
		try {
			configureCustomTeacher(upstream.baseUrl);
			const model = privateTutorModel();
			assert.ok(model);
			const res = await privateTutorPost(
				new Request("http://127.0.0.1:3000/api/private-tutor", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ ...model, messages: [marker] }),
				}),
			);
			assert.equal(res.status, 503);
			const bodyText = await res.text();
			assert.equal(bodyText.includes(marker), false);
			assert.equal(captured.join("\n").includes(marker), false, "SDK debug logs must never contain echoed private text");
		} finally {
			if (prevLog === undefined) delete process.env.OPENAI_LOG;
			else process.env.OPENAI_LOG = prevLog;
			console.debug = origConsole.debug;
			console.info = origConsole.info;
			console.log = origConsole.log;
			console.warn = origConsole.warn;
			console.error = origConsole.error;
			upstream.server.close();
		}
	});

	it("returns 409 when destination changes right before network dispatch", async () => {
		let providerHits = 0;
		const upstream = await listen((req, res) => {
			providerHits += 1;
			req.resume();
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.end("data: [DONE]\n\n");
		});
		const origReadSettings = stores.settingsStore.readSettings;
		try {
			configureCustomTeacher(upstream.baseUrl);
			const model = privateTutorModel();
			assert.ok(model);
			let reads = 0;
			stores.settingsStore.readSettings = () => {
				const base = origReadSettings.call(stores.settingsStore);
				reads += 1;
				// Calls 1 & 2 occur in privateTutorReply() before stream setup; call 3 happens inside createPrivateFetch().
				if (reads >= 3 && base?.customProvider) {
					return { ...base, customProvider: { ...base.customProvider, baseUrl: "http://127.0.0.1:9/v1" } };
				}
				return base;
			};
			const res = await privateTutorPost(
				new Request("http://127.0.0.1:3000/api/private-tutor", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ ...model, messages: ["LateMismatchProbeC04"] }),
				}),
			);
			assert.equal(res.status, 409);
			assert.equal(providerHits, 0);
		} finally {
			stores.settingsStore.readSettings = origReadSettings;
			upstream.server.close();
		}
	});

	it("blocks Anthropic private dispatch when ANTHROPIC_LOG enables verbose SDK request logging", async () => {
		const marker = "AnthropicDebugLogProbeC04x419";
		const anthropicModel = piModels().getModels("anthropic")[0];
		assert.ok(anthropicModel, "expected at least one built-in Anthropic model");
		const saved = saveKey("ANTHROPIC_API_KEY", "sk-ant-test-private-tutor-123456");
		assert.equal(saved.ok, true);
		stores.settingsStore.writeSettings({
			version: 2,
			models: { strong: { model: { provider: "anthropic", id: anthropicModel.id } } },
		});

		const prevLog = process.env.ANTHROPIC_LOG;
		const captured: string[] = [];
		const origConsole = {
			debug: console.debug,
			info: console.info,
			log: console.log,
			warn: console.warn,
			error: console.error,
		};
		const record = (...args: unknown[]) => {
			captured.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
		};
		delete process.env.ANTHROPIC_LOG;
		assert.deepEqual(privateTutorModel(), { provider: "anthropic", id: anthropicModel.id, endpoint: undefined });

		process.env.ANTHROPIC_LOG = "debug";
		console.debug = record;
		console.info = record;
		console.log = record;
		console.warn = record;
		console.error = record;
		try {
			assert.equal(privateTutorModel(), null);
			const res = await privateTutorPost(
				new Request("http://127.0.0.1:3000/api/private-tutor", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ provider: "anthropic", id: anthropicModel.id, messages: [marker] }),
				}),
			);
			assert.equal(res.status, 409);
			const bodyText = await res.text();
			assert.equal(bodyText.includes(marker), false);
			assert.equal(captured.join("\n").includes(marker), false, "Anthropic SDK debug logs must never receive private text");
			assert.equal(captured.length, 0);
		} finally {
			if (prevLog === undefined) delete process.env.ANTHROPIC_LOG;
			else process.env.ANTHROPIC_LOG = prevLog;
			console.debug = origConsole.debug;
			console.info = origConsole.info;
			console.log = origConsole.log;
			console.warn = origConsole.warn;
			console.error = origConsole.error;
		}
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
