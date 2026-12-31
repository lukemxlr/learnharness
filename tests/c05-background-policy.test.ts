import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { normalizeContext, type Api, type AssistantMessage, type Model, type StreamFunction } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-c05-policy-"));
const DATA_DIR = path.join(TEST_ROOT, "profile");
const AUTH_FILE = path.join(TEST_ROOT, "auth.json");
fs.mkdirSync(DATA_DIR, { recursive: true });
process.env.LH_DATA_DIR = DATA_DIR;
process.env.LH_AUTH_FILE = AUTH_FILE;
process.env.LH_IGNORE_ENV_KEYS = "1";
(process.env as Record<string, string | undefined>).NODE_ENV = "test";

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { stores } = await import("../src/server/stores.ts");
const { saveKey } = await import("../src/server/keys.ts");
const { persistCustomAuth } = await import("../src/server/custom-provider-auth.ts");
const { syncCustomProvider } = await import("../src/server/custom-provider.ts");
const { closeAppDb, withAppTransaction } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const {
	BACKGROUND_USAGE_KV_KEY,
	isValidBackgroundUsagePayload,
	mergeBackgroundUsageLedgers,
	mergeBackgroundUsageStates,
	readBackgroundUsageLedger,
} = await import("../src/store/sqlite/background-usage.ts");
const {
	BackgroundPolicyBlockedError,
	buildModelUsageOverview,
	createGuardedBackgroundEngine,
	createGuardedSessionMaintenanceEngine,
	isSessionMaintenanceAllowed,
	readTodayBackgroundUsage,
	recordBackgroundUsage,
	specSupportsVision,
	summarizeBackgroundUsageEntry,
} = await import("../src/server/background-policy.ts");
const { VisionCapabilityRequiredError } = await import("../src/server/role-engine.ts");
const {
	configureWorkerRequestAdmission,
	createNativeAcpPolicyHooks,
	createWorkerRequestScope,
	refreshWorkerRequestAdmission,
} = await import("../src/agent/worker-request-admission.ts");
const { runSubagent } = await import("../src/agent/subagents/pi-run.ts");
const { runPdfReaderAgent } = await import("../src/agent/subagents/pdf-reader.ts");
const { runVisualMaker } = await import("../src/agent/subagents/visual-maker.ts");
const { createExtractionPipeline } = await import("../src/agent/subagents/extraction.ts");
const { setAntigravityModels } = await import("../src/agent/antigravity/catalog.ts");
const { ANTIGRAVITY_MINIMUM_VERSION } = await import("../src/core/contracts/antigravity.ts");
const { accumulateJobUsage } = await import("../src/core/contracts/jobs.ts");
const { jobCost } = await import("../src/core/prices.ts");
const { buildSettingsCatalog, searchSettingsCatalog } = await import("../src/core/settings-catalog.ts");
const { parseAgentSettingsBody, parseModelsSettingsBody } = await import("../src/server/settings-body.ts");
const { GET: usageGet } = await import("../app/api/models/usage/route.ts");
const { PUT: settingsPut } = await import("../app/api/settings/[section]/route.ts");

bootstrapProfileStorage(DATA_DIR);

const CRED_BINDING = "11223344556677889900aabbccddeeff";
const CUSTOM_URL = "http://127.0.0.1:19999/v1";

function setupProviders(customImage = false) {
	saveKey("OPENAI_API_KEY", "sk-test-c05-openai-123456");
	saveKey("ANTHROPIC_API_KEY", "sk-ant-test-c05-anthropic-123456");
	persistCustomAuth({ version: 1, id: CRED_BINDING, baseUrl: CUSTOM_URL, authMode: "keyless" }, undefined);
	stores.settingsStore.writeSettings({
		version: 2,
		customProvider: {
			baseUrl: CUSTOM_URL,
			authMode: "keyless",
			credentialBindingId: CRED_BINDING,
			models: [
				{ id: "local-text", reasoning: false },
				{ id: "local-vision", image: customImage, reasoning: false },
			],
		},
		models: {
			strong: { model: { provider: "openai", id: "gpt-4o-mini" } },
			cheap: { model: { provider: "openai", id: "gpt-4o-mini" } },
			vision: { model: { provider: "custom", id: "local-vision" } },
		},
	});
	syncCustomProvider();
}

function clearLedger() {
	withAppTransaction((db) => {
		db.prepare("DELETE FROM kv_state WHERE key = ?").run(BACKGROUND_USAGE_KV_KEY);
	});
	const unflushed = (globalThis as Record<symbol, Map<string, unknown> | undefined>)[
		Symbol.for("lh.background-policy.unflushedDeltas.v1")
	];
	unflushed?.clear();
}

function fakeModel(provider: string, id: string, image = false): Model<Api> {
	return {
		id,
		name: id,
		api: "openai-completions",
		provider,
		baseUrl: "http://127.0.0.1:1",
		reasoning: false,
		input: image ? ["text", "image"] : ["text"],
		cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 8192,
		maxTokens: 1024,
	};
}

function okMessage(model: Model<Api>, text: string, input = 1000, output = 500): AssistantMessage {
	return {
		role: "assistant",
		api: model.api,
		provider: model.provider,
		model: model.id,
		content: [{ type: "text", text }],
		timestamp: Date.now(),
		usage: {
			input,
			output,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: input + output,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
	};
}

beforeEach(() => {
	clearLedger();
	setupProviders(false);
	configureWorkerRequestAdmission(() => 8);
});

after(() => {
	configureWorkerRequestAdmission(() => 8);
	closeAppDb();
	releaseAllProfileLocks();
	fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

describe("C05 · models, background tasks, fallbacks, limits & usage", () => {
	it("validates backgroundPolicy and models.favorites strictly and round-trips through PUT /api/settings", async () => {
		const badPolicy = parseAgentSettingsBody({ backgroundPolicy: { dailyCallLimit: 0 } });
		assert.equal(badPolicy.ok, false);
		const badBudget = parseAgentSettingsBody({ backgroundPolicy: { dailyApiBudgetUsd: -5 } });
		assert.equal(badBudget.ok, false);
		const badRole = parseAgentSettingsBody({
			backgroundPolicy: { fallbacks: { unknownRole: [{ provider: "openai", id: "gpt-4o-mini" }] } },
		});
		assert.equal(badRole.ok, false);
		const badFavs = parseModelsSettingsBody({ favorites: [{ provider: "", id: "x" }] });
		assert.equal(badFavs.ok, false);

		const agentRes = await settingsPut(
			new Request("http://127.0.0.1:3000/api/settings/agent", {
				method: "PUT",
				headers: { "content-type": "application/json", "x-lh-track-recent": "1" },
				body: JSON.stringify({
					backgroundPolicy: {
						allowedProviders: ["openai", "custom"],
						autoTasks: { extraction: false },
						dailyCallLimit: 25,
						dailyApiBudgetUsd: 1.5,
						fallbacks: {
							researcher: [{ provider: "custom", id: "local-text" }],
						},
					},
				}),
			}),
			{ params: Promise.resolve({ section: "agent" }) },
		);
		assert.equal(agentRes.status, 200);
		const stored = stores.settingsStore.readSettings();
		assert.deepEqual(stored?.agent?.backgroundPolicy?.allowedProviders, ["openai", "custom"]);
		assert.equal(stored?.agent?.backgroundPolicy?.autoTasks?.extraction, false);
		assert.equal(stored?.agent?.backgroundPolicy?.dailyCallLimit, 25);
		assert.equal(stored?.agent?.backgroundPolicy?.dailyApiBudgetUsd, 1.5);
		assert.equal(stored?.agent?.backgroundPolicy?.fallbacks?.researcher?.[0]?.id, "local-text");

		const modelsRes = await settingsPut(
			new Request("http://127.0.0.1:3000/api/settings/models", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					strong: { model: { provider: "openai", id: "gpt-4o-mini" } },
					favorites: [{ provider: "openai", id: "gpt-4o-mini" }],
				}),
			}),
			{ params: Promise.resolve({ section: "models" }) },
		);
		assert.equal(modelsRes.status, 200);
		assert.deepEqual(stores.settingsStore.readSettings()?.models?.favorites, [
			{ provider: "openai", id: "gpt-4o-mini" },
		]);

		// C01 settings search discovers all C05 targets in DE & EN
		const catalog = buildSettingsCatalog({ enabledPluginIds: [] });
		const deHit = searchSettingsCatalog(catalog, "Ersatzmodelle Anbieter");
		assert.ok(deHit.some((h) => h.entry.id === "agent.allowed-providers"));
		const limitHit = searchSettingsCatalog(catalog, "Tageslimit Hintergrundaufgaben");
		assert.ok(limitHit.some((h) => h.entry.id === "agent.daily-limits"));
		const usageHit = searchSettingsCatalog(catalog, "Verbrauch Kosten Modell");
		assert.ok(usageHit.some((h) => h.entry.id === "agent.usage-overview"));
	});

	it("prevents a queued background request from calling the provider when revoked while waiting in the queue", async () => {
		// Restrict pool to 1 concurrent background request so request #2 genuinely waits in FIFO queue.
		let concurrency = 1;
		configureWorkerRequestAdmission(() => concurrency);

		let releaseBlocker!: () => void;
		const blockerStarted = new Promise<void>((resolve) => {
			const blockerStream: StreamFunction = (model) => {
				resolve();
				const s = new AssistantMessageEventStream();
				new Promise<void>((r) => {
					releaseBlocker = r;
				}).then(() => {
					const msg = okMessage(model, "blocker done");
					s.push({ type: "done", reason: "stop", message: msg });
					s.end(msg);
				});
				return s;
			};
			const blockerScope = createWorkerRequestScope(blockerStream);
			const s1 = blockerScope.streamFn(fakeModel("openai", "gpt-4o-mini"), normalizeContext({ messages: [] }), {});
			void s1.result();
		});
		await blockerStarted;

		let providerCalls = 0;
		const guarded = createGuardedBackgroundEngine("researcher", {
			automatic: true,
			background: true,
			createEngine: (spec) => {
				const m = fakeModel(spec.provider, spec.id);
				return {
					model: m,
					level: "off",
					streamFn: () => {
						providerCalls += 1;
						const s = new AssistantMessageEventStream();
						const msg = okMessage(m, "should never run");
						s.push({ type: "done", reason: "stop", message: msg });
						s.end(msg);
						return s;
					},
				};
			},
		});

		const queuedScope = createWorkerRequestScope(guarded.streamFn);
		const queuedStream = queuedScope.streamFn(guarded.model, normalizeContext({ messages: [] }), {});

		// Revoke automatic research WHILE request #2 is sitting in the FIFO queue!
		const current = stores.settingsStore.readSettings()!;
		stores.settingsStore.writeSettings({
			...current,
			agent: {
				...current.agent,
				backgroundPolicy: { autoTasks: { research: false } },
			},
		});
		refreshWorkerRequestAdmission();

		releaseBlocker();
		const finalMsg = await queuedStream.result();
		assert.equal(finalMsg.stopReason, "error");
		assert.match(finalMsg.errorMessage ?? "", /disabled/i);
		assert.equal(providerCalls, 0, "revoked queued request must never invoke provider");
	});

	it("never lets a blocked provider jump in as fallback, skips it to next allowed fallback, and records provenance", async () => {
		const current = stores.settingsStore.readSettings()!;
		stores.settingsStore.writeSettings({
			...current,
			agent: {
				...current.agent,
				backgroundPolicy: {
					allowedProviders: ["openai", "custom"], // anthropic is explicitly BLOCKED
					fallbacks: {
						researcher: [
							{ provider: "anthropic", id: "claude-sonnet-4-5" },
							{ provider: "custom", id: "local-text" },
						],
					},
				},
			},
		});

		const attempted: string[] = [];
		const guarded = createGuardedBackgroundEngine("researcher", {
			automatic: true,
			background: true,
			createEngine: (spec) => {
				const m = fakeModel(spec.provider, spec.id);
				return {
					model: m,
					level: "off",
					streamFn: () => {
						attempted.push(`${spec.provider}:${spec.id}`);
						const s = new AssistantMessageEventStream();
						if (spec.provider === "openai") {
							const errMsg: AssistantMessage = {
								...okMessage(m, ""),
								stopReason: "error",
								errorMessage: "simulated upstream 503",
							};
							s.push({ type: "error", reason: "error", error: errMsg });
							s.end(errMsg);
							return s;
						}
						const msg = okMessage(m, "fallback answer", 250, 120);
						s.push({ type: "done", reason: "stop", message: msg });
						s.end(msg);
						return s;
					},
				};
			},
		});

		const result = await guarded.streamFn(guarded.model, normalizeContext({ messages: [] }), {}).result();
		assert.equal(result.stopReason, "stop");
		assert.equal(result.provider, "custom");
		assert.equal(result.model, "local-text");
		assert.deepEqual(attempted, ["openai:gpt-4o-mini", "custom:local-text"]);
		assert.equal(attempted.some((id) => id.startsWith("anthropic:")), false, "blocked provider must NEVER run");

		const ledger = withAppTransaction((db) => readBackgroundUsageLedger(db));
		assert.equal(ledger.length, 2, "admitted primary failure + successful fallback both count");
		assert.equal(ledger[0]?.model, "openai:gpt-4o-mini");
		assert.equal(ledger[0]?.outcome, "error");
		assert.equal(ledger[1]?.model, "custom:local-text");
		assert.equal(ledger[1]?.fallbackFrom, "openai:gpt-4o-mini");
		assert.equal(ledger[1]?.outcome, "ok");
		assert.equal(readTodayBackgroundUsage().calls, 2);

		// When ALL configured candidates belong to blocked providers, fail closed with BackgroundPolicyBlockedError.
		stores.settingsStore.writeSettings({
			...current,
			agent: {
				...current.agent,
				backgroundPolicy: {
					allowedProviders: ["anthropic"], // neither openai primary nor custom fallback allowed
					fallbacks: { researcher: [{ provider: "custom", id: "local-text" }] },
				},
			},
		});
		assert.throws(
			() => createGuardedBackgroundEngine("researcher", { automatic: true, background: true }),
			(err: unknown) => err instanceof BackgroundPolicyBlockedError && err.code === "provider_blocked",
		);
	});

	it("enforces declared vision capability on local/custom models honestly", () => {
		setupProviders(false);
		const record = stores.settingsStore.readSettings();
		assert.equal(specSupportsVision({ provider: "custom", id: "local-vision" }, record), false);
		assert.throws(
			() => createGuardedBackgroundEngine("examGrader", { automatic: false, requireVision: true, model: { provider: "custom", id: "local-vision" } }),
			(err: unknown) => err instanceof VisionCapabilityRequiredError,
		);

		setupProviders(true);
		const recordWithVision = stores.settingsStore.readSettings();
		assert.equal(specSupportsVision({ provider: "custom", id: "local-vision" }, recordWithVision), true);
	});

	it("enforces daily call limits and API USD budget without fabricating subscription or local costs", async () => {
		const current = stores.settingsStore.readSettings()!;
		stores.settingsStore.writeSettings({
			...current,
			agent: {
				...current.agent,
				backgroundPolicy: {
					dailyCallLimit: 3,
					dailyApiBudgetUsd: 0.0001,
				},
			},
		});

		// Record 1 priced API call (openai:gpt-4o-mini) exceeding $0.0001, and 1 subscription call (chatgpt).
		recordBackgroundUsage({
			role: "researcher",
			category: "research",
			model: "openai:gpt-4o-mini",
			automatic: true,
			inputTokens: 5000,
			outputTokens: 2000,
		});
		recordBackgroundUsage({
			role: "memoryCurator",
			category: "memoryCurator",
			model: "chatgpt:gpt-5",
			automatic: true,
			inputTokens: 2000,
			outputTokens: 800,
		});

		// API model is now blocked by dailyApiBudgetUsd
		assert.throws(
			() => createGuardedBackgroundEngine("researcher", { automatic: true }),
			(err: unknown) => err instanceof BackgroundPolicyBlockedError && err.code === "budget_limit",
		);

		// Local/custom model is NOT blocked by API USD budget (still has 1 call remaining out of 3)
		const localEngine = createGuardedBackgroundEngine("researcher", {
			automatic: true,
			model: { provider: "custom", id: "local-text" },
		});
		assert.equal(localEngine.model.provider, "custom");

		// Record 3rd call -> now dailyCallLimit (3/3) blocks even local/custom models!
		recordBackgroundUsage({
			role: "demoBuilder",
			category: "demo",
			model: "custom:local-text",
			automatic: true,
			inputTokens: 100,
			outputTokens: 50,
		});
		assert.throws(
			() =>
				createGuardedBackgroundEngine("researcher", {
					automatic: true,
					model: { provider: "custom", id: "local-text" },
				}),
			(err: unknown) => err instanceof BackgroundPolicyBlockedError && err.code === "call_limit",
		);

		// Verify GET /api/models/usage exposes honest breakdown (known API USD vs null for subscription & local)
		const res = await usageGet();
		assert.equal(res.status, 200);
		assert.equal(res.headers.get("cache-control"), "no-store");
		const overview = buildModelUsageOverview();
		assert.equal(overview.today.calls, 3);
		assert.equal(overview.today.subscriptionCalls, 1);
		assert.equal(overview.today.unpricedCalls, 1);
		assert.ok(overview.today.knownApiUsd > 0);
		assert.equal(overview.today.limits.callLimitReached, true);
		assert.equal(overview.today.limits.budgetLimitReached, true);
		const subModel = overview.byModel.find((m) => m.model === "chatgpt:gpt-5");
		assert.equal(subModel?.billing, "subscription");
		assert.equal(subModel?.knownApiUsd, null, "subscription costs must remain open (null), never invented");
		const localModel = overview.byModel.find((m) => m.model === "custom:local-text");
		assert.equal(localModel?.billing, "local_or_unpriced");
		assert.equal(localModel?.knownApiUsd, null);
	});

	it("validates and merges background usage ledgers cleanly for V2 backups", () => {
		const a = {
			id: "e1",
			at: "2026-12-30T10:00:00.000Z",
			day: "2026-12-30",
			role: "researcher",
			category: "research" as const,
			model: "openai:gpt-4o-mini",
			automatic: true,
		};
		const b = {
			id: "e2",
			at: "2026-12-30T11:00:00.000Z",
			day: "2026-12-30",
			role: "memoryCurator",
			category: "memoryCurator" as const,
			model: "custom:local-text",
			fallbackFrom: "openai:gpt-4o-mini",
			automatic: true,
		};
		assert.equal(isValidBackgroundUsagePayload({ version: 1, entries: [a, b] }), true);
		assert.equal(isValidBackgroundUsagePayload({ version: 2, entries: [a] }), false);
		assert.equal(isValidBackgroundUsagePayload({ version: 1, entries: [{ id: "" }] }), false);
		// P3-11: malformed optional usage fields & invalid daily counters must fail validation
		assert.equal(isValidBackgroundUsagePayload({ version: 1, entries: [{ ...a, inputTokens: -5 }] }), false);
		assert.equal(isValidBackgroundUsagePayload({ version: 1, entries: [{ ...a, outputTokens: "100" }] }), false);
		assert.equal(isValidBackgroundUsagePayload({ version: 1, entries: [{ ...a, extraKey: 1 }] }), false);
		assert.equal(
			isValidBackgroundUsagePayload({
				version: 1,
				entries: [a],
				daily: { "2026-12-30": { calls: -1, knownApiUsd: 0, unpricedCalls: 0, subscriptionCalls: 0, cliCalls: 0 } },
			}),
			false,
		);
		const merged = mergeBackgroundUsageLedgers([a], [a, b]);
		assert.deepEqual(
			merged.map((e) => e.id),
			["e1", "e2"],
		);
	});

	it("P1-1: revokes queued automatic extraction and records automatic=true in the ledger", async () => {
		let receivedAutomatic: boolean | undefined;
		const pipeline = createExtractionPipeline({
			chatStore: {
				getChat: () => ({ id: "chat-auto-1", messages: [] }) as never,
			} as never,
			graphStore: {
				readGraph: () => ({ nodes: [], edges: [] }) as never,
			} as never,
			engineFor: (role, opts) => {
				receivedAutomatic = opts?.automatic;
				return createGuardedBackgroundEngine(role, {
					automatic: opts?.automatic ?? false,
					background: true,
				});
			},
		});
		const current = stores.settingsStore.readSettings()!;
		stores.settingsStore.writeSettings({
			...current,
			agent: { ...current.agent, backgroundPolicy: { autoTasks: { extraction: false } } },
		});
		await assert.rejects(
			() => pipeline.runExtraction("chat-auto-1", { automatic: true }),
			(err: unknown) => err instanceof BackgroundPolicyBlockedError && err.code === "task_disabled",
		);
		assert.equal(receivedAutomatic, true, "automatic flag must propagate into extraction engine resolution");
	});

	it("P1-2: enforces C05 policy and usage accounting on native Antigravity ACP subagents and rejects antigravity fallbacks", async () => {
		const badFallbackRes = await settingsPut(
			new Request("http://127.0.0.1:3000/api/settings/agent", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					backgroundPolicy: {
						fallbacks: {
							researcher: [{ provider: "antigravity", id: "gemini-3-flash" }],
						},
					},
				}),
			}),
			{ params: Promise.resolve({ section: "agent" }) },
		);
		assert.equal(badFallbackRes.status, 400, "antigravity fallback must be rejected");

		// Seed isolated fake Antigravity binary & catalog state so real providerKeyPresent("antigravity") is active.
		const fakeBinDir = path.join(TEST_ROOT, "fake-agy-bin");
		fs.mkdirSync(fakeBinDir, { recursive: true });
		const fakeBin = path.join(fakeBinDir, process.platform === "win32" ? "agy.exe" : "agy");
		fs.writeFileSync(fakeBin, "", { mode: 0o755 });
		const prevPath = process.env.PATH;
		const agStateKey = Symbol.for("lh.antigravity.catalog-state");
		const prevAgState = (globalThis as Record<symbol, unknown>)[agStateKey];
		process.env.PATH = `${fakeBinDir}${path.delimiter}${prevPath ?? ""}`;
		setAntigravityModels([{ id: "gemini-3-flash", name: "Gemini 3 Flash", reasoning: false, image: false } as never]);
		(globalThis as Record<symbol, unknown>)[agStateKey] = {
			binary: fakeBin,
			status: {
				state: "meets-minimum",
				minimumVersion: ANTIGRAVITY_MINIMUM_VERSION,
				version: ANTIGRAVITY_MINIMUM_VERSION,
			},
			checkedAt: Date.now(),
		};

		try {
			configureWorkerRequestAdmission(() => 1);
			let releaseBlocker!: () => void;
			const blockerStarted = new Promise<void>((resolve) => {
				const blockerScope = createWorkerRequestScope((model) => {
					resolve();
					const s = new AssistantMessageEventStream();
					new Promise<void>((r) => {
						releaseBlocker = r;
					}).then(() => {
						const msg = okMessage(model, "done");
						s.push({ type: "done", reason: "stop", message: msg });
						s.end(msg);
					});
					return s;
				});
				void blockerScope.streamFn(fakeModel("openai", "gpt-4o-mini"), normalizeContext({ messages: [] }), {}).result();
			});
			await blockerStarted;

			const current = stores.settingsStore.readSettings()!;
			stores.settingsStore.writeSettings({
				...current,
				antigravity: { enabled: true },
				agent: { ...current.agent, backgroundPolicy: { allowedProviders: ["antigravity", "openai"] } },
			});
			const agSpec = { provider: "antigravity", id: "gemini-3-flash" };
			const guardedAg = createGuardedBackgroundEngine("researcher", {
				automatic: true,
				background: true,
				model: agSpec,
				createEngine: (spec) => ({
					model: fakeModel(spec.provider, spec.id),
					level: "off",
					streamFn: () => {
						throw new Error("Pi stream must not be used for native ACP");
					},
				}),
			});

			let acpInvocations = 0;
			const runPromise = runSubagent([], {
				role: "researcher",
				engine: guardedAg,
				systemPrompt: "test",
				prompt: "hello",
				runAcp: (async () => {
					acpInvocations += 1;
					throw new Error("should not invoke ACP after revocation");
				}) as never,
			});

			// Block antigravity while waiting in FIFO queue!
			stores.settingsStore.writeSettings({
				...current,
				antigravity: { enabled: true },
				agent: { ...current.agent, backgroundPolicy: { allowedProviders: ["openai"] } },
			});
			refreshWorkerRequestAdmission();
			releaseBlocker();

			await assert.rejects(() => runPromise);
			assert.equal(acpInvocations, 0, "revoked queued native ACP worker must never invoke binary");
		} finally {
			process.env.PATH = prevPath;
			setAntigravityModels([]);
			if (prevAgState === undefined) delete (globalThis as Record<symbol, unknown>)[agStateKey];
			else (globalThis as Record<symbol, unknown>)[agStateKey] = prevAgState;
		}
	});

	it("P1-3: enforces dailyCallLimit=1 atomically under concurrency=2 and persists durable daily counts past 500 entries", async () => {
		configureWorkerRequestAdmission(() => 2);
		const current = stores.settingsStore.readSettings()!;
		stores.settingsStore.writeSettings({
			...current,
			agent: { ...current.agent, backgroundPolicy: { dailyCallLimit: 1 } },
		});

		let releaseFirst!: () => void;
		let firstStartedResolve!: () => void;
		const firstStarted = new Promise<void>((r) => {
			firstStartedResolve = r;
		});
		let providerCalls = 0;
		const makeEngine = () =>
			createGuardedBackgroundEngine("researcher", {
				automatic: true,
				background: true,
				createEngine: (spec) => {
					const m = fakeModel(spec.provider, spec.id);
					return {
						model: m,
						level: "off",
						streamFn: () => {
							providerCalls += 1;
							firstStartedResolve();
							const s = new AssistantMessageEventStream();
							new Promise<void>((r) => {
								releaseFirst = r;
							}).then(() => {
								const msg = okMessage(m, "ok");
								s.push({ type: "done", reason: "stop", message: msg });
								s.end(msg);
							});
							return s;
						},
					};
				},
			});

		const e1 = makeEngine();
		const e2 = makeEngine();
		const p1 = e1.streamFn(e1.model, normalizeContext({ messages: [] }), {}).result();
		await firstStarted;
		const p2 = e2.streamFn(e2.model, normalizeContext({ messages: [] }), {}).result();
		releaseFirst();
		const [r1, r2] = await Promise.all([p1, p2]);
		assert.equal(providerCalls, 1, "atomic dailyCallLimit=1 must allow only one concurrent dispatch");
		assert.equal(r1.stopReason, "stop");
		assert.equal(r2.stopReason, "error");
		assert.match(r2.errorMessage ?? "", /limit/i);

		// Durable daily counter exceeds 500-entry ring buffer cleanly
		clearLedger();
		for (let i = 0; i < 505; i += 1) {
			recordBackgroundUsage({
				role: "researcher",
				category: "research",
				model: "custom:local-text",
				automatic: true,
			});
		}
		const ledger = withAppTransaction((db) => readBackgroundUsageLedger(db));
		assert.equal(ledger.length, 500);
		assert.equal(readTodayBackgroundUsage().calls, 505);
		stores.settingsStore.writeSettings({
			...current,
			agent: { ...current.agent, backgroundPolicy: { dailyCallLimit: 505 } },
		});
		assert.throws(
			() => createGuardedBackgroundEngine("researcher", { automatic: true, model: { provider: "custom", id: "local-text" } }),
			(err: unknown) => err instanceof BackgroundPolicyBlockedError && err.code === "call_limit",
		);
	});

	it("P1-4 & P2-10: gates automatic session metadata and idle compaction via sessionMaintenance and rejects dead examTools auto toggle", () => {
		const badExamToggle = parseAgentSettingsBody({ backgroundPolicy: { autoTasks: { examTools: false } } });
		assert.equal(badExamToggle.ok, false, "dead examTools auto toggle must be rejected");
		const goodMaintToggle = parseAgentSettingsBody({ backgroundPolicy: { autoTasks: { sessionMaintenance: false } } });
		assert.equal(goodMaintToggle.ok, true);

		const current = stores.settingsStore.readSettings()!;
		stores.settingsStore.writeSettings({
			...current,
			agent: { ...current.agent, backgroundPolicy: { allowedProviders: [] } },
		});
		assert.equal(isSessionMaintenanceAllowed({ provider: "openai", id: "gpt-4o-mini" }), false);
		assert.throws(
			() => createGuardedSessionMaintenanceEngine("sessionMetadata", { provider: "openai", id: "gpt-4o-mini" }),
			(err: unknown) => err instanceof BackgroundPolicyBlockedError && err.code === "provider_blocked",
		);
		assert.throws(
			() => createGuardedSessionMaintenanceEngine("idleCompaction", { provider: "openai", id: "gpt-4o-mini" }),
			(err: unknown) => err instanceof BackgroundPolicyBlockedError && err.code === "provider_blocked",
		);

		stores.settingsStore.writeSettings({
			...current,
			agent: { ...current.agent, backgroundPolicy: { autoTasks: { sessionMaintenance: false } } },
		});
		assert.equal(isSessionMaintenanceAllowed({ provider: "openai", id: "gpt-4o-mini" }), false);
		assert.throws(
			() => createGuardedSessionMaintenanceEngine("sessionMetadata", { provider: "openai", id: "gpt-4o-mini" }),
			(err: unknown) => err instanceof BackgroundPolicyBlockedError && err.code === "task_disabled",
		);
	});

	it("P2-5, P2-6, P2-7: enforces default vision on visualMaker/pdfReader, accepts pdfReader fallbacks, rejects sideQuestion fallbacks, and falls back past unavailable/empty primaries", async () => {
		// P2-5: visualMaker & pdfReader require vision by default even when requireVision is omitted
		setupProviders(false);
		assert.throws(
			() => createGuardedBackgroundEngine("visualMaker", { automatic: true, model: { provider: "custom", id: "local-vision" } }),
			(err: unknown) => err instanceof VisionCapabilityRequiredError,
		);
		assert.throws(
			() => createGuardedBackgroundEngine("pdfReader", { automatic: true, model: { provider: "custom", id: "local-vision" } }),
			(err: unknown) => err instanceof VisionCapabilityRequiredError,
		);

		// P2-6: pdfReader fallback accepted, sideQuestion fallback rejected
		assert.equal(
			parseAgentSettingsBody({
				backgroundPolicy: { fallbacks: { pdfReader: [{ provider: "openai", id: "gpt-4o-mini" }] } },
			}).ok,
			true,
		);
		assert.equal(
			parseAgentSettingsBody({
				backgroundPolicy: { fallbacks: { sideQuestion: [{ provider: "openai", id: "gpt-4o-mini" }] } },
			}).ok,
			false,
		);

		// P2-7: unavailable primary model & empty primary slot still fall back to valid allowed fallback
		const current = stores.settingsStore.readSettings()!;
		stores.settingsStore.writeSettings({
			...current,
			models: {
				strong: { model: { provider: "openai", id: "gpt-4o-mini" } },
				cheap: { model: { provider: "openai", id: "does-not-exist-model-xyz" } },
			},
			agent: {
				...current.agent,
				backgroundPolicy: {
					fallbacks: { researcher: [{ provider: "custom", id: "local-text" }] },
				},
			},
		});
		const recoveredFromBadPrimary = createGuardedBackgroundEngine("researcher", { automatic: true });
		assert.equal(recoveredFromBadPrimary.model.provider, "custom");
		assert.equal(recoveredFromBadPrimary.model.id, "local-text");

		// Empty primary slot also recovers via fallback
		stores.settingsStore.writeSettings({
			...current,
			models: {},
			agent: {
				...current.agent,
				backgroundPolicy: {
					fallbacks: { researcher: [{ provider: "custom", id: "local-text" }] },
				},
			},
		});
		const recoveredFromEmptySlot = createGuardedBackgroundEngine("researcher", { automatic: true });
		assert.equal(recoveredFromEmptySlot.model.provider, "custom");
		assert.equal(recoveredFromEmptySlot.model.id, "local-text");
	});

	it("P2-9: attributes mixed-model job costs per step across API and subscription fallbacks", () => {
		const pricer = (step: { inputTokens?: number; outputTokens?: number }, model: string): number | null => {
			if (model === "openai:gpt-4o-mini") return ((step.inputTokens ?? 0) * 0.001 + (step.outputTokens ?? 0) * 0.002) / 1000;
			if (model === "anthropic:claude-sonnet-4-5") return ((step.inputTokens ?? 0) * 0.01 + (step.outputTokens ?? 0) * 0.02) / 1000;
			return null;
		};
		// Step 1 on priced API, Step 2 falls back to subscription -> step 1 API cost preserved, step 2 subscription is $0 (not mispriced)
		let usage = accumulateJobUsage(undefined, "openai:gpt-4o-mini", { inputTokens: 1000, outputTokens: 500 });
		usage = accumulateJobUsage(usage, "chatgpt:gpt-5", { inputTokens: 2000, outputTokens: 1000 });
		assert.equal(jobCost({ usage }, pricer), 0.002);

		// Step 1 on subscription, Step 2 falls back to priced API -> step 1 subscription stays $0, step 2 priced honestly
		let usage2 = accumulateJobUsage(undefined, "chatgpt:gpt-5", { inputTokens: 5000, outputTokens: 2000 });
		usage2 = accumulateJobUsage(usage2, "anthropic:claude-sonnet-4-5", { inputTokens: 1000, outputTokens: 500 });
		assert.equal(jobCost({ usage: usage2 }, pricer), 0.02);
	});

	it("P1 re-review: native PDF and visual ACP workers honor queued revocation and never invoke binary", async () => {
		const fakeBinDir = path.join(TEST_ROOT, "fake-agy-bin-2");
		fs.mkdirSync(fakeBinDir, { recursive: true });
		const fakeBin = path.join(fakeBinDir, process.platform === "win32" ? "agy.exe" : "agy");
		fs.writeFileSync(fakeBin, "", { mode: 0o755 });
		const dummyPdf = path.join(TEST_ROOT, "dummy.pdf");
		// Minimal syntactically valid 1-page PDF that passes pdfjs probeReadable()
		const objs = [
			"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
			"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
			"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n",
		];
		let pdfBuf = "%PDF-1.4\n";
		const offsets = [0];
		for (const o of objs) {
			offsets.push(Buffer.byteLength(pdfBuf, "utf8"));
			pdfBuf += o;
		}
		const xrefPos = Buffer.byteLength(pdfBuf, "utf8");
		pdfBuf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
		for (let i = 1; i < offsets.length; i++) {
			pdfBuf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
		}
		pdfBuf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
		fs.writeFileSync(dummyPdf, pdfBuf, "utf8");
		const prevPath = process.env.PATH;
		const agStateKey = Symbol.for("lh.antigravity.catalog-state");
		const prevAgState = (globalThis as Record<symbol, unknown>)[agStateKey];
		process.env.PATH = `${fakeBinDir}${path.delimiter}${prevPath ?? ""}`;
		setAntigravityModels([{ id: "gemini-3-flash", name: "Gemini 3 Flash", reasoning: false, image: true } as never]);
		(globalThis as Record<symbol, unknown>)[agStateKey] = {
			binary: fakeBin,
			status: {
				state: "meets-minimum",
				minimumVersion: ANTIGRAVITY_MINIMUM_VERSION,
				version: ANTIGRAVITY_MINIMUM_VERSION,
			},
			checkedAt: Date.now(),
		};

		try {
			configureWorkerRequestAdmission(() => 1);
			let releaseBlocker!: () => void;
			const blockerStarted = new Promise<void>((resolve) => {
				const blockerScope = createWorkerRequestScope((model) => {
					resolve();
					const s = new AssistantMessageEventStream();
					new Promise<void>((r) => {
						releaseBlocker = r;
					}).then(() => {
						const msg = okMessage(model, "done");
						s.push({ type: "done", reason: "stop", message: msg });
						s.end(msg);
					});
					return s;
				});
				void blockerScope.streamFn(fakeModel("openai", "gpt-4o-mini"), normalizeContext({ messages: [] }), {}).result();
			});
			await blockerStarted;

			const current = stores.settingsStore.readSettings()!;
			stores.settingsStore.writeSettings({
				...current,
				antigravity: { enabled: true },
				agent: { ...current.agent, backgroundPolicy: { allowedProviders: ["antigravity", "openai"] } },
			});
			const makeAgEngine = (role: "pdfReader" | "visualMaker") =>
				createGuardedBackgroundEngine(role, {
					automatic: true,
					background: true,
					model: { provider: "antigravity", id: "gemini-3-flash" },
					createEngine: (spec) => ({
						model: fakeModel(spec.provider, spec.id, true),
						level: "off",
						streamFn: () => {
							throw new Error("Pi stream must not run for native ACP");
						},
					}),
				});

			let pdfAcpCalls = 0;
			const pdfPromise = runPdfReaderAgent(
				{ path: dummyPdf, question: "Summarize page 1" },
				{
					engine: makeAgEngine("pdfReader"),
					runAcp: (async () => {
						pdfAcpCalls += 1;
						throw new Error("pdf ACP must not run after revocation");
					}) as never,
				},
			);

			let visualAcpCalls = 0;
			const visualPromise = runVisualMaker(
				{ brief: "Draw a triangle" },
				{
					engine: makeAgEngine("visualMaker"),
					runAcp: (async () => {
						visualAcpCalls += 1;
						throw new Error("visual ACP must not run after revocation");
					}) as never,
				},
			);

			// Revoke Antigravity while BOTH native PDF and visual workers are waiting in the FIFO queue
			stores.settingsStore.writeSettings({
				...current,
				antigravity: { enabled: true },
				agent: { ...current.agent, backgroundPolicy: { allowedProviders: ["openai"] } },
			});
			refreshWorkerRequestAdmission();
			releaseBlocker();

			const [pdfResult, visualResult] = await Promise.all([pdfPromise, visualPromise]);
			assert.match(pdfResult.brief, /not allowed/i, "queued native PDF ACP worker must be blocked by policy");
			assert.match(visualResult.notes ?? "", /not allowed/i, "queued native visual ACP worker must be blocked by policy");
			assert.equal(pdfAcpCalls, 0, "revoked queued native PDF ACP worker must never invoke binary");
			assert.equal(visualAcpCalls, 0, "revoked queued native visual ACP worker must never invoke binary");
		} finally {
			process.env.PATH = prevPath;
			setAntigravityModels([]);
			if (prevAgState === undefined) delete (globalThis as Record<symbol, unknown>)[agStateKey];
			else (globalThis as Record<symbol, unknown>)[agStateKey] = prevAgState;
		}
	});

	it("P1 re-review: native ACP hooks account for usage-free completions, post-dispatch aborts, and terminal errors after pool release", async () => {
		const fakeBinDir = path.join(TEST_ROOT, "fake-agy-bin-3");
		fs.mkdirSync(fakeBinDir, { recursive: true });
		const fakeBin = path.join(fakeBinDir, process.platform === "win32" ? "agy.exe" : "agy");
		fs.writeFileSync(fakeBin, "", { mode: 0o755 });
		const prevPath = process.env.PATH;
		const agStateKey = Symbol.for("lh.antigravity.catalog-state");
		const prevAgState = (globalThis as Record<symbol, unknown>)[agStateKey];
		process.env.PATH = `${fakeBinDir}${path.delimiter}${prevPath ?? ""}`;
		setAntigravityModels([{ id: "gemini-3-flash", name: "Gemini 3 Flash", reasoning: false, image: false } as never]);
		(globalThis as Record<symbol, unknown>)[agStateKey] = {
			binary: fakeBin,
			status: {
				state: "meets-minimum",
				minimumVersion: ANTIGRAVITY_MINIMUM_VERSION,
				version: ANTIGRAVITY_MINIMUM_VERSION,
			},
			checkedAt: Date.now(),
		};

		try {
			const current = stores.settingsStore.readSettings()!;
			stores.settingsStore.writeSettings({
				...current,
				antigravity: { enabled: true },
				agent: { ...current.agent, backgroundPolicy: { allowedProviders: ["antigravity"] } },
			});
			const agModel = fakeModel("antigravity", "gemini-3-flash");
			const guardedAg = createGuardedBackgroundEngine("researcher", {
				automatic: true,
				background: true,
				model: { provider: "antigravity", id: "gemini-3-flash" },
				createEngine: () => ({
					model: agModel,
					level: "off",
					streamFn: () => {
						throw new Error("unused");
					},
				}),
			});
			const hooks = createNativeAcpPolicyHooks(guardedAg);

			// 1. Usage-free completion: pool permit released BEFORE terminal message_end (acp-agent.ts:1084)
			const ac1 = new AbortController();
			const rel1 = await hooks.acquireRequest(ac1.signal);
			hooks.onPromptDispatched();
			rel1();
			hooks.onAssistantMessageEnd(okMessage(agModel, "usage-free answer", 0, 0));
			assert.equal(readTodayBackgroundUsage().calls, 1);

			// 2. Post-dispatch abort: pool permit released on abort BEFORE flushAssistant("aborted")
			const ac2 = new AbortController();
			const rel2 = await hooks.acquireRequest(ac2.signal);
			hooks.onPromptDispatched();
			rel2();
			hooks.onAssistantMessageEnd({ ...okMessage(agModel, "", 0, 0), stopReason: "aborted" });
			assert.equal(readTodayBackgroundUsage().calls, 2);

			// 3. Reported usage must NOT prematurely commit "ok" before terminal error outcome is known
			const ac3 = new AbortController();
			const rel3 = await hooks.acquireRequest(ac3.signal);
			hooks.onPromptDispatched();
			hooks.onUsage(okMessage(agModel, "partial", 120, 40).usage, "antigravity:gemini-3-flash");
			assert.equal(readTodayBackgroundUsage().calls, 2, "must wait for terminal outcome before committing");
			rel3();
			hooks.onAssistantMessageEnd({ ...okMessage(agModel, "", 120, 40), stopReason: "error", errorMessage: "unsynchronized" });
			assert.equal(readTodayBackgroundUsage().calls, 3);

			const ledger = withAppTransaction((db) => readBackgroundUsageLedger(db));
			assert.deepEqual(
				ledger.map((e) => e.outcome),
				["ok", "aborted", "error"],
			);

			// 4. ToolUse followed by abort during tool execution (no second prompt dispatched) must NOT double-count!
			const ac4 = new AbortController();
			const rel4 = await hooks.acquireRequest(ac4.signal);
			hooks.onPromptDispatched();
			rel4();
			hooks.onAssistantMessageEnd({ ...okMessage(agModel, "", 50, 20), stopReason: "toolUse" });
			assert.equal(readTodayBackgroundUsage().calls, 4);
			// Subsequent abort during local tool execution emits assistant termination without a second dispatch
			hooks.onAssistantMessageEnd({ ...okMessage(agModel, "", 0, 0), stopReason: "aborted" });
			assert.equal(readTodayBackgroundUsage().calls, 4, "abort during tool execution must not double-count");
			const ledgerAfterToolAbort = withAppTransaction((db) => readBackgroundUsageLedger(db));
			assert.deepEqual(
				ledgerAfterToolAbort.map((e) => e.outcome),
				["ok", "aborted", "error", "ok"],
			);
		} finally {
			process.env.PATH = prevPath;
			setAntigravityModels([]);
			if (prevAgState === undefined) delete (globalThis as Record<symbol, unknown>)[agStateKey];
			else (globalThis as Record<symbol, unknown>)[agStateKey] = prevAgState;
		}
	});

	it("P1 re-review: serializes concurrent priced API background requests against dailyApiBudgetUsd", async () => {
		configureWorkerRequestAdmission(() => 2);
		const current = stores.settingsStore.readSettings()!;
		// Budget of $0.0005; each call with 5000 input + 2000 output tokens on gpt-4o-mini costs > $0.0015
		stores.settingsStore.writeSettings({
			...current,
			agent: { ...current.agent, backgroundPolicy: { dailyApiBudgetUsd: 0.0005 } },
		});

		let releaseFirst!: () => void;
		let firstStartedResolve!: () => void;
		const firstStarted = new Promise<void>((r) => {
			firstStartedResolve = r;
		});
		let providerCalls = 0;
		const makePricedEngine = () =>
			createGuardedBackgroundEngine("researcher", {
				automatic: true,
				background: true,
				createEngine: (spec) => {
					const m = fakeModel(spec.provider, spec.id);
					return {
						model: m,
						level: "off",
						streamFn: () => {
							providerCalls += 1;
							firstStartedResolve();
							const s = new AssistantMessageEventStream();
							new Promise<void>((r) => {
								releaseFirst = r;
							}).then(() => {
								const msg = okMessage(m, "expensive response", 5000, 2000);
								s.push({ type: "done", reason: "stop", message: msg });
								s.end(msg);
							});
							return s;
						},
					};
				},
			});

		const e1 = makePricedEngine();
		const e2 = makePricedEngine();
		const p1 = e1.streamFn(e1.model, normalizeContext({ messages: [] }), {}).result();
		await firstStarted;
		const p2 = e2.streamFn(e2.model, normalizeContext({ messages: [] }), {}).result();
		releaseFirst();
		const [r1, r2] = await Promise.all([p1, p2]);
		assert.equal(providerCalls, 1, "concurrent priced request must wait for first spend commit and be blocked by budget");
		assert.equal(r1.stopReason, "stop");
		assert.equal(r2.stopReason, "error");
		assert.match(r2.errorMessage ?? "", /budget/i);
	});

	it("P1 re-review: fails closed on SQLite ledger read errors and retains admitted calls across transient write errors", () => {
		const current = stores.settingsStore.readSettings()!;
		stores.settingsStore.writeSettings({
			...current,
			agent: { ...current.agent, backgroundPolicy: { dailyCallLimit: 5 } },
		});

		// Temporarily hide kv_state so both read and write hit real SQLite failures
		withAppTransaction((db) => {
			db.exec("ALTER TABLE kv_state RENAME TO kv_state_hidden_c05");
		});
		try {
			assert.throws(
				() => createGuardedBackgroundEngine("researcher", { automatic: true }),
				(err: unknown) => err instanceof BackgroundPolicyBlockedError && err.code === "ledger_unavailable",
				"quota enforcement must fail closed when usage ledger cannot be read",
			);

			// Admitted write during transient SQLite outage must NOT vanish from daily limits
			recordBackgroundUsage({
				role: "researcher",
				category: "research",
				model: "openai:gpt-4o-mini",
				automatic: true,
				inputTokens: 1000,
				outputTokens: 500,
			});
		} finally {
			withAppTransaction((db) => {
				db.exec("ALTER TABLE kv_state_hidden_c05 RENAME TO kv_state");
			});
		}

		const today = readTodayBackgroundUsage();
		assert.equal(today.calls, 1, "admitted call during transient SQLite write error must stay counted");
		assert.ok(today.knownApiUsd > 0, "admitted API spend during transient write error must stay counted");

		// Malformed JSON stored in kv_state['background_usage_ledger'] must also fail closed under active limits!
		withAppTransaction((db) => {
			db.prepare(
				"INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET payload_json = excluded.payload_json",
			).run(BACKGROUND_USAGE_KV_KEY, new Date().toISOString(), "{not valid json!!!");
		});
		assert.throws(
			() => createGuardedBackgroundEngine("researcher", { automatic: true }),
			(err: unknown) => err instanceof BackgroundPolicyBlockedError && err.code === "ledger_unavailable",
			"corrupt persisted usage JSON must fail closed instead of returning empty usage",
		);
		withAppTransaction((db) => {
			db.prepare(
				"INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET payload_json = excluded.payload_json",
			).run(BACKGROUND_USAGE_KV_KEY, new Date().toISOString(), JSON.stringify({ version: 1, entries: [{ bad: true }] }));
		});
		assert.throws(
			() => createGuardedBackgroundEngine("researcher", { automatic: true }),
			(err: unknown) => err instanceof BackgroundPolicyBlockedError && err.code === "ledger_unavailable",
			"schema-invalid persisted usage payload must fail closed",
		);
	});

	it("P2 re-review: merges disjoint same-day backup ledgers without undercounting and remains idempotent", () => {
		const day = "2026-12-30";
		const mkEntry = (id: string) => ({
			id,
			at: `${day}T10:00:00.000Z`,
			day,
			role: "researcher",
			category: "research" as const,
			model: "openai:gpt-4o-mini",
			automatic: true,
			inputTokens: 1000,
			outputTokens: 500,
		});
		const localEntries = Array.from({ length: 60 }, (_, i) => mkEntry(`local-${i}`));
		const incomingEntries = Array.from({ length: 40 }, (_, i) => mkEntry(`inc-${i}`));
		const unitUsd = summarizeBackgroundUsageEntry(localEntries[0]!).knownApiUsd;

		const localState = {
			entries: localEntries,
			daily: {
				[day]: {
					calls: 60,
					knownApiUsd: Math.round(unitUsd * 60 * 1e8) / 1e8,
					unpricedCalls: 0,
					subscriptionCalls: 0,
					cliCalls: 0,
				},
			},
		};
		const incomingState = {
			entries: incomingEntries,
			daily: {
				[day]: {
					calls: 40,
					knownApiUsd: Math.round(unitUsd * 40 * 1e8) / 1e8,
					unpricedCalls: 0,
					subscriptionCalls: 0,
					cliCalls: 0,
				},
			},
		};

		const merged = mergeBackgroundUsageStates(localState, incomingState, summarizeBackgroundUsageEntry);
		assert.equal(merged.entries.length, 100);
		assert.equal(merged.daily[day]?.calls, 100, "disjoint 60 + 40 same-day calls must merge to 100");
		assert.equal(merged.daily[day]?.knownApiUsd, Math.round(unitUsd * 100 * 1e8) / 1e8);

		// Re-merging identical incoming state must remain idempotent (still 100, never 140)
		const mergedAgain = mergeBackgroundUsageStates(merged, incomingState, summarizeBackgroundUsageEntry);
		assert.equal(mergedAgain.daily[day]?.calls, 100);

		// Post-truncation idempotency: importing 40 older same-day entries into 500 newer entries repeatedly
		// must stay 540 -> 540 -> 540 (never 540 -> 580 -> 620)
		const olderEntries = Array.from({ length: 40 }, (_, i) => ({
			...mkEntry(`old-${i}`),
			at: `${day}T08:${String(i).padStart(2, "0")}:00.000Z`,
		}));
		const newerEntries = Array.from({ length: 500 }, (_, i) => ({
			...mkEntry(`new-${i}`),
			at: `${day}T12:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
		}));
		const base500 = {
			entries: newerEntries,
			daily: {
				[day]: {
					calls: 500,
					knownApiUsd: Math.round(unitUsd * 500 * 1e8) / 1e8,
					unpricedCalls: 0,
					subscriptionCalls: 0,
					cliCalls: 0,
				},
			},
		};
		const oldBackup40 = {
			entries: olderEntries,
			daily: {
				[day]: {
					calls: 40,
					knownApiUsd: Math.round(unitUsd * 40 * 1e8) / 1e8,
					unpricedCalls: 0,
					subscriptionCalls: 0,
					cliCalls: 0,
				},
			},
		};
		const import1 = mergeBackgroundUsageStates(base500, oldBackup40, summarizeBackgroundUsageEntry);
		assert.equal(import1.entries.length, 500);
		assert.equal(import1.daily[day]?.calls, 540);
		assert.equal(isValidBackgroundUsagePayload(import1), true, "evictedIds must pass strict V2 backup validation");

		const import2 = mergeBackgroundUsageStates(import1, oldBackup40, summarizeBackgroundUsageEntry);
		assert.equal(import2.daily[day]?.calls, 540, "second import of truncated older backup must remain 540");
		assert.equal(import2.daily[day]?.knownApiUsd, import1.daily[day]?.knownApiUsd);

		const import3 = mergeBackgroundUsageStates(import2, oldBackup40, summarizeBackgroundUsageEntry);
		assert.equal(import3.daily[day]?.calls, 540, "third import of truncated older backup must remain 540");

		// Two disjoint truncated ledgers (540 calls each = 500 retained + 40 evicted each) must merge to 1,080 calls + full USD!
		const sideA = mergeBackgroundUsageStates(
			{
				entries: Array.from({ length: 500 }, (_, i) => ({
					...mkEntry(`a-ret-${i}`),
					at: `${day}T13:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
				})),
				daily: {
					[day]: { calls: 500, knownApiUsd: Math.round(unitUsd * 500 * 1e8) / 1e8, unpricedCalls: 0, subscriptionCalls: 0, cliCalls: 0 },
				},
			},
			{
				entries: Array.from({ length: 40 }, (_, i) => ({
					...mkEntry(`a-ev-${i}`),
					at: `${day}T07:${String(i).padStart(2, "0")}:00.000Z`,
				})),
				daily: {
					[day]: { calls: 40, knownApiUsd: Math.round(unitUsd * 40 * 1e8) / 1e8, unpricedCalls: 0, subscriptionCalls: 0, cliCalls: 0 },
				},
			},
			summarizeBackgroundUsageEntry,
		);
		const sideB = mergeBackgroundUsageStates(
			{
				entries: Array.from({ length: 500 }, (_, i) => ({
					...mkEntry(`b-ret-${i}`),
					at: `${day}T14:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
				})),
				daily: {
					[day]: { calls: 500, knownApiUsd: Math.round(unitUsd * 500 * 1e8) / 1e8, unpricedCalls: 0, subscriptionCalls: 0, cliCalls: 0 },
				},
			},
			{
				entries: Array.from({ length: 40 }, (_, i) => ({
					...mkEntry(`b-ev-${i}`),
					at: `${day}T06:${String(i).padStart(2, "0")}:00.000Z`,
				})),
				daily: {
					[day]: { calls: 40, knownApiUsd: Math.round(unitUsd * 40 * 1e8) / 1e8, unpricedCalls: 0, subscriptionCalls: 0, cliCalls: 0 },
				},
			},
			summarizeBackgroundUsageEntry,
		);
		const merged1080 = mergeBackgroundUsageStates(sideA, sideB, summarizeBackgroundUsageEntry);
		assert.equal(merged1080.daily[day]?.calls, 1080, "merging two disjoint 540-call truncated ledgers must yield 1080");
		assert.equal(merged1080.daily[day]?.knownApiUsd, Math.round(unitUsd * 1080 * 1e8) / 1e8);
		assert.equal(isValidBackgroundUsagePayload(merged1080), true);
		// Re-merging sideB again must remain idempotent at 1,080
		const merged1080Again = mergeBackgroundUsageStates(merged1080, sideB, summarizeBackgroundUsageEntry);
		assert.equal(merged1080Again.daily[day]?.calls, 1080);

		// First append to a valid legacy ledger (40 same-day entries without daily map) must preserve 40 + 1 = 41!
		clearLedger();
		const nowIso = new Date().toISOString();
		const todayDay = readTodayBackgroundUsage().day;
		const legacyEntries = Array.from({ length: 40 }, (_, i) => ({
			id: `legacy-${i}`,
			at: nowIso,
			day: todayDay,
			role: "researcher",
			category: "research" as const,
			model: "openai:gpt-4o-mini",
			automatic: true,
			inputTokens: 1000,
			outputTokens: 500,
		}));
		withAppTransaction((db) => {
			db.prepare(
				"INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET payload_json = excluded.payload_json",
			).run(BACKGROUND_USAGE_KV_KEY, nowIso, JSON.stringify({ version: 1, entries: legacyEntries }));
		});
		recordBackgroundUsage({
			role: "researcher",
			category: "research",
			model: "openai:gpt-4o-mini",
			automatic: true,
			inputTokens: 1000,
			outputTokens: 500,
		});
		const afterLegacyAppend = readTodayBackgroundUsage();
		assert.equal(afterLegacyAppend.calls, 41, "first append to a 40-entry legacy ledger must produce 41, not 1");
		assert.equal(afterLegacyAppend.knownApiUsd, Math.round(unitUsd * 41 * 1e8) / 1e8);

		// Backward compatibility: v1 payload with legacy `evictedIds` string array stays valid, readable, and idempotent!
		clearLedger();
		const legacyEvictedIdsPayload = {
			version: 1,
			entries: newerEntries.map((e) => ({ ...e, day: todayDay, at: nowIso })),
			daily: {
				[todayDay]: {
					calls: 540,
					knownApiUsd: Math.round(unitUsd * 540 * 1e8) / 1e8,
					unpricedCalls: 0,
					subscriptionCalls: 0,
					cliCalls: 0,
					evictedIds: olderEntries.map((e) => e.id),
				},
			},
		};
		assert.equal(isValidBackgroundUsagePayload(legacyEvictedIdsPayload), true, "legacy evictedIds v1 payload must validate");
		withAppTransaction((db) => {
			db.prepare(
				"INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET payload_json = excluded.payload_json",
			).run(BACKGROUND_USAGE_KV_KEY, nowIso, JSON.stringify(legacyEvictedIdsPayload));
		});
		assert.equal(readTodayBackgroundUsage().calls, 540);
		recordBackgroundUsage({
			role: "researcher",
			category: "research",
			model: "openai:gpt-4o-mini",
			automatic: true,
			inputTokens: 1000,
			outputTokens: 500,
		});
		assert.equal(readTodayBackgroundUsage().calls, 541, "append onto legacy evictedIds ledger must preserve totals and increment to 541");

		// Inconsistent daily counter (0 calls alongside 40 retained same-day entries) must fail validation and fail closed!
		const inconsistentPayload = {
			version: 1,
			entries: legacyEntries,
			daily: {
				[todayDay]: { calls: 0, knownApiUsd: 0, unpricedCalls: 0, subscriptionCalls: 0, cliCalls: 0 },
			},
		};
		assert.equal(isValidBackgroundUsagePayload(inconsistentPayload), false, "daily.calls < retained entry count must fail validation");
		withAppTransaction((db) => {
			db.prepare(
				"INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET payload_json = excluded.payload_json",
			).run(BACKGROUND_USAGE_KV_KEY, nowIso, JSON.stringify(inconsistentPayload));
		});
		const curSettings = stores.settingsStore.readSettings()!;
		stores.settingsStore.writeSettings({
			...curSettings,
			agent: { ...curSettings.agent, backgroundPolicy: { dailyCallLimit: 50 } },
		});
		assert.throws(
			() => createGuardedBackgroundEngine("researcher", { automatic: true }),
			(err: unknown) => err instanceof BackgroundPolicyBlockedError && err.code === "ledger_unavailable",
			"inconsistent daily counter must fail closed during quota enforcement",
		);
		assert.equal(readTodayBackgroundUsage().calls, 40, "permissive read must reconcile daily counter against retained entries");

		// P1 regression: merging 540 legacy-evictedIds subscription calls with 1 independent subscription call
		// must produce a strictly valid 541-call / 541-sub / 0-unpriced ledger, AND merging two disjoint
		// 540-call legacy-evictedIds API ledgers must produce 1,080 calls and full 1,080-call USD!
		const legacySubEntries = Array.from({ length: 500 }, (_, i) => ({
			id: `lsub-${i}`,
			at: `${day}T12:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
			day,
			role: "memoryCurator",
			category: "memoryCurator" as const,
			model: "chatgpt:gpt-5",
			automatic: true,
		}));
		const legacySub540 = {
			entries: legacySubEntries,
			daily: {
				[day]: {
					calls: 540,
					knownApiUsd: 0,
					unpricedCalls: 0,
					subscriptionCalls: 540,
					cliCalls: 0,
					subscriptionProviders: ["ChatGPT"],
					evictedIds: Array.from({ length: 40 }, (_, i) => `lsub-ev-${i}`),
				},
			},
		};
		const extraSub1 = {
			entries: [{ ...legacySubEntries[0]!, id: "lsub-extra-1", at: `${day}T15:00:00.000Z` }],
			daily: {
				[day]: {
					calls: 1,
					knownApiUsd: 0,
					unpricedCalls: 0,
					subscriptionCalls: 1,
					cliCalls: 0,
					subscriptionProviders: ["ChatGPT"],
				},
			},
		};
		const mergedLegacySub = mergeBackgroundUsageStates(legacySub540, extraSub1, summarizeBackgroundUsageEntry);
		assert.equal(isValidBackgroundUsagePayload(mergedLegacySub), true, "merged legacy subscription ledger must pass strict validation");
		assert.equal(mergedLegacySub.daily[day]?.calls, 541);
		assert.equal(mergedLegacySub.daily[day]?.subscriptionCalls, 541);
		assert.equal(mergedLegacySub.daily[day]?.unpricedCalls, 0);

		const legacyApiA = {
			entries: Array.from({ length: 500 }, (_, i) => ({
				...mkEntry(`lapi-a-${i}`),
				at: `${day}T12:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
			})),
			daily: {
				[day]: {
					calls: 540,
					knownApiUsd: Math.round(unitUsd * 540 * 1e8) / 1e8,
					unpricedCalls: 0,
					subscriptionCalls: 0,
					cliCalls: 0,
					evictedIds: Array.from({ length: 40 }, (_, i) => `lapi-a-ev-${i}`),
				},
			},
		};
		const legacyApiB = {
			entries: Array.from({ length: 500 }, (_, i) => ({
				...mkEntry(`lapi-b-${i}`),
				at: `${day}T13:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
			})),
			daily: {
				[day]: {
					calls: 540,
					knownApiUsd: Math.round(unitUsd * 540 * 1e8) / 1e8,
					unpricedCalls: 0,
					subscriptionCalls: 0,
					cliCalls: 0,
					evictedIds: Array.from({ length: 40 }, (_, i) => `lapi-b-ev-${i}`),
				},
			},
		};
		const mergedLegacyApi = mergeBackgroundUsageStates(legacyApiA, legacyApiB, summarizeBackgroundUsageEntry);
		assert.equal(isValidBackgroundUsagePayload(mergedLegacyApi), true);
		assert.equal(mergedLegacyApi.daily[day]?.calls, 1080);
		assert.equal(mergedLegacyApi.daily[day]?.knownApiUsd, Math.round(unitUsd * 1080 * 1e8) / 1e8);

		// P2 regression: 500 retained entries + 40 distinct evicted IDs with calls=500 must fail validation & reconcile to 540!
		const undercountedEvictedPayload = {
			version: 1,
			entries: newerEntries.map((e) => ({ ...e, day: todayDay, at: nowIso })),
			daily: {
				[todayDay]: {
					calls: 500,
					knownApiUsd: Math.round(unitUsd * 500 * 1e8) / 1e8,
					unpricedCalls: 0,
					subscriptionCalls: 0,
					cliCalls: 0,
					evictedIds: olderEntries.map((e) => e.id),
				},
			},
		};
		assert.equal(
			isValidBackgroundUsagePayload(undercountedEvictedPayload),
			false,
			"daily.calls < distinct(retained U evicted) must fail strict validation",
		);
		withAppTransaction((db) => {
			db.prepare(
				"INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET payload_json = excluded.payload_json",
			).run(BACKGROUND_USAGE_KV_KEY, nowIso, JSON.stringify(undercountedEvictedPayload));
		});
		assert.throws(
			() => createGuardedBackgroundEngine("researcher", { automatic: true }),
			(err: unknown) => err instanceof BackgroundPolicyBlockedError && err.code === "ledger_unavailable",
		);
		assert.equal(readTodayBackgroundUsage().calls, 540, "permissive read must reconcile against union of retained and evicted IDs");

		// P1 partial-overlap regression: two valid ledgers sharing 2 subscription calls (each side holds
		// a rich summary for a DIFFERENT shared subscription) plus 1 distinct $10 API call in legacy evictedIds
		// must reconcile overlapping legacy IDs against peer rich summaries -> exact 4 calls, 2 sub, $20 API!
		const overlapA = {
			entries: [],
			daily: {
				[day]: {
					calls: 3,
					knownApiUsd: 10,
					unpricedCalls: 0,
					subscriptionCalls: 2,
					cliCalls: 0,
					evicted: { "shared-sub-1": { billing: "subscription" as const } },
					evictedIds: ["shared-sub-2", "distinct-api-a"],
				},
			},
		};
		const overlapB = {
			entries: [],
			daily: {
				[day]: {
					calls: 3,
					knownApiUsd: 10,
					unpricedCalls: 0,
					subscriptionCalls: 2,
					cliCalls: 0,
					evicted: { "shared-sub-2": { billing: "subscription" as const } },
					evictedIds: ["shared-sub-1", "distinct-api-b"],
				},
			},
		};
		assert.equal(isValidBackgroundUsagePayload({ version: 1, ...overlapA }), true);
		assert.equal(isValidBackgroundUsagePayload({ version: 1, ...overlapB }), true);
		const mergedOverlap = mergeBackgroundUsageStates(overlapA, overlapB, summarizeBackgroundUsageEntry);
		assert.equal(isValidBackgroundUsagePayload(mergedOverlap), true);
		assert.equal(mergedOverlap.daily[day]?.calls, 4);
		assert.equal(mergedOverlap.daily[day]?.subscriptionCalls, 2);
		assert.equal(mergedOverlap.daily[day]?.knownApiUsd, 20);
		// Re-merging either side remains idempotent at 4 calls, 2 sub, $20
		const mergedOverlapAgain = mergeBackgroundUsageStates(mergedOverlap, overlapB, summarizeBackgroundUsageEntry);
		assert.equal(mergedOverlapAgain.daily[day]?.calls, 4);
		assert.equal(mergedOverlapAgain.daily[day]?.subscriptionCalls, 2);
		assert.equal(mergedOverlapAgain.daily[day]?.knownApiUsd, 20);
	});

	it("P2 re-review: usage overview counts individual conversation steps and discloses truncated background history", () => {
		const created = stores.chatStore.createChat("Multi-step turn");
		stores.chatStore.appendTurnUsage(created.id, {
			id: "turn-1",
			messageId: "msg-1",
			at: new Date().toISOString(),
			model: "openai:gpt-4o-mini",
			steps: [
				{ inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 },
				{ inputTokens: 200, outputTokens: 80, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 },
				{ inputTokens: 150, outputTokens: 60, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 },
			],
		});
		try {
			const overview = buildModelUsageOverview();
			const conv = overview.byTask.find((t) => t.category === "conversation");
			assert.equal(conv?.calls, 3, "a 3-step conversation turn must count as 3 model calls");
			assert.equal(overview.backgroundHistory.truncated, false);
		} finally {
			stores.chatStore.deleteChat(created.id);
		}
	});
});
