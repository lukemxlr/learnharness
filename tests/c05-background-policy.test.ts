import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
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
	BACKGROUND_USAGE_RETENTION_DAYS,
	BACKGROUND_USAGE_TABLE,
	insertBackgroundUsageEvent,
	isValidBackgroundUsageEventRow,
	mergeBackgroundUsageEvents,
	readBackgroundUsageDaySummaryStrict,
	readBackgroundUsageEvents,
	validateBackgroundUsageEventsTable,
} = await import("../src/store/sqlite/background-usage.ts");
const { assertAppDbTablesExistForVersion, ensureAppDbSchema } = await import("../src/store/sqlite/schema.ts");
const {
	BackgroundPolicyBlockedError,
	buildBackgroundUsageEvent,
	buildModelUsageOverview,
	createGuardedBackgroundEngine,
	createGuardedSessionMaintenanceEngine,
	isSessionMaintenanceAllowed,
	readTodayBackgroundUsage,
	recordBackgroundUsage,
	specSupportsVision,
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
		db.prepare(`DELETE FROM ${BACKGROUND_USAGE_TABLE}`).run();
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

		const ledger = withAppTransaction((db) => readBackgroundUsageEvents(db));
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

	it("validates background_usage_events rows strictly and merges via PRIMARY KEY id for V2 backups", () => {
		const validRow = {
			id: "e1",
			at: "2026-12-30T10:00:00.000Z",
			day: "2026-12-30",
			role: "researcher",
			category: "research",
			model: "openai:gpt-4o-mini",
			automatic: 1,
			fallback_from: null,
			outcome: "ok",
			billing: "api",
			known_api_usd: 0.00045,
			provider_label: null,
			input_tokens: 1000,
			output_tokens: 500,
			cache_read_tokens: null,
			cache_write_tokens: null,
			cache_write_1h_tokens: null,
			reasoning_tokens: null,
		};
		assert.equal(isValidBackgroundUsageEventRow(validRow), true);
		assert.equal(isValidBackgroundUsageEventRow({ ...validRow, id: "" }), false);
		assert.equal(isValidBackgroundUsageEventRow({ ...validRow, input_tokens: -5 }), false);
		assert.equal(isValidBackgroundUsageEventRow({ ...validRow, output_tokens: "100" }), false);
		assert.equal(isValidBackgroundUsageEventRow({ ...validRow, billing: "subscription", known_api_usd: 0.01 }), false);
		assert.equal(isValidBackgroundUsageEventRow({ ...validRow, outcome: "unknown" }), false);

		const dbA = new DatabaseSync(":memory:");
		const dbB = new DatabaseSync(":memory:");
		try {
			ensureAppDbSchema(dbA);
			ensureAppDbSchema(dbB);
			const e1 = buildBackgroundUsageEvent({
				id: "e1",
				at: "2026-12-30T10:00:00.000Z",
				role: "researcher",
				category: "research",
				model: "openai:gpt-4o-mini",
				automatic: true,
				inputTokens: 1000,
				outputTokens: 500,
			});
			const e2 = buildBackgroundUsageEvent({
				id: "e2",
				at: "2026-12-30T11:00:00.000Z",
				role: "memoryCurator",
				category: "memoryCurator",
				model: "custom:local-text",
				fallbackFrom: "openai:gpt-4o-mini",
				automatic: true,
			});
			insertBackgroundUsageEvent(dbA, e1, "2026-12-30");
			insertBackgroundUsageEvent(dbB, e1, "2026-12-30");
			insertBackgroundUsageEvent(dbB, e2, "2026-12-30");
			validateBackgroundUsageEventsTable(dbA);
			validateBackgroundUsageEventsTable(dbB);
			mergeBackgroundUsageEvents(dbA, dbB, "2026-12-30");
			assert.deepEqual(
				readBackgroundUsageEvents(dbA).map((e) => e.id),
				["e1", "e2"],
			);
		} finally {
			dbA.close();
			dbB.close();
		}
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

		// All 505 background events are retained & counted directly in SQLite (no 500-entry truncation!)
		clearLedger();
		for (let i = 0; i < 505; i += 1) {
			recordBackgroundUsage({
				role: "researcher",
				category: "research",
				model: "custom:local-text",
				automatic: true,
			});
		}
		const ledger = withAppTransaction((db) => readBackgroundUsageEvents(db));
		assert.equal(ledger.length, 505);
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

			const ledger = withAppTransaction((db) => readBackgroundUsageEvents(db));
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
			const ledgerAfterToolAbort = withAppTransaction((db) => readBackgroundUsageEvents(db));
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

	it("P1 re-review: fails closed on SQLite ledger read/corrupt-row errors and retains admitted calls across transient write errors", () => {
		const current = stores.settingsStore.readSettings()!;
		stores.settingsStore.writeSettings({
			...current,
			agent: { ...current.agent, backgroundPolicy: { dailyCallLimit: 5 } },
		});

		// Temporarily hide background_usage_events so both read and write hit real SQLite failures
		withAppTransaction((db) => {
			db.exec(`ALTER TABLE ${BACKGROUND_USAGE_TABLE} RENAME TO background_usage_events_hidden_c05`);
		});
		try {
			assert.throws(
				() => createGuardedBackgroundEngine("researcher", { automatic: true }),
				(err: unknown) => err instanceof BackgroundPolicyBlockedError && err.code === "ledger_unavailable",
				"quota enforcement must fail closed when usage table cannot be read",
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
				db.exec(`ALTER TABLE background_usage_events_hidden_c05 RENAME TO ${BACKGROUND_USAGE_TABLE}`);
			});
		}

		const today = readTodayBackgroundUsage();
		assert.equal(today.calls, 1, "admitted call during transient SQLite write error must stay counted");
		assert.ok(today.knownApiUsd > 0, "admitted API spend during transient write error must stay counted");

		// A tampered/corrupt row in background_usage_events (non-zero USD on subscription, invalid timestamp,
		// invalid category, or malformed day) must fail closed in strict quota reads!
		const tamperDb = new DatabaseSync(":memory:");
		try {
			tamperDb.exec(`
				CREATE TABLE ${BACKGROUND_USAGE_TABLE} (
					id TEXT PRIMARY KEY, at TEXT, day TEXT, role TEXT, category TEXT, model TEXT,
					automatic INTEGER, fallback_from TEXT, outcome TEXT, billing TEXT,
					known_api_usd REAL, provider_label TEXT,
					input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER,
					cache_write_tokens INTEGER, cache_write_1h_tokens INTEGER, reasoning_tokens INTEGER
				);
				INSERT INTO ${BACKGROUND_USAGE_TABLE} (id, at, day, role, category, model, automatic, billing, known_api_usd)
				VALUES ('bad-1', '2026-12-30T10:00:00.000Z', '2026-12-30', 'researcher', 'research', 'chatgpt:gpt-5', 1, 'subscription', 9.99);
			`);
			assert.throws(() => readBackgroundUsageDaySummaryStrict(tamperDb, "2026-12-30"), /Corrupt row/i);
			assert.throws(() => validateBackgroundUsageEventsTable(tamperDb), /Invalid row/i);

			// Invalid category
			tamperDb.exec(`DELETE FROM ${BACKGROUND_USAGE_TABLE};`);
			tamperDb.exec(`
				INSERT INTO ${BACKGROUND_USAGE_TABLE} (id, at, day, role, category, model, automatic, billing, known_api_usd)
				VALUES ('bad-cat', '2026-12-30T10:00:00.000Z', '2026-12-30', 'researcher', 'bogusCat', 'openai:gpt-4o-mini', 1, 'api', 0.01);
			`);
			assert.throws(() => readBackgroundUsageDaySummaryStrict(tamperDb, "2026-12-30"), /Corrupt row/i);

			// Invalid timestamp (including SQLite keyword 'now' that julianday() would accept)
			tamperDb.exec(`DELETE FROM ${BACKGROUND_USAGE_TABLE};`);
			tamperDb.exec(`
				INSERT INTO ${BACKGROUND_USAGE_TABLE} (id, at, day, role, category, model, automatic, billing, known_api_usd)
				VALUES ('bad-at', 'now', '2026-12-30', 'researcher', 'research', 'openai:gpt-4o-mini', 1, 'api', 0.01);
			`);
			assert.throws(() => readBackgroundUsageDaySummaryStrict(tamperDb, "2026-12-30"), /Corrupt row/i);

			// Malformed day anywhere in table (including year-0001 JS/SQLite edge cases) must fail BOTH
			// strict quota reads and backup validation identically!
			tamperDb.exec(`DELETE FROM ${BACKGROUND_USAGE_TABLE};`);
			tamperDb.exec(`
				INSERT INTO ${BACKGROUND_USAGE_TABLE} (id, at, day, role, category, model, automatic, billing, known_api_usd)
				VALUES ('bad-day', '2026-12-30T10:00:00.000Z', '2026-02-31', 'researcher', 'research', 'openai:gpt-4o-mini', 1, 'api', 0.01);
			`);
			assert.throws(() => readBackgroundUsageDaySummaryStrict(tamperDb, "2026-12-30"), /Corrupt day/i);
			assert.throws(() => validateBackgroundUsageEventsTable(tamperDb), /Invalid row/i);

			tamperDb.exec(`DELETE FROM ${BACKGROUND_USAGE_TABLE};`);
			tamperDb.exec(`
				INSERT INTO ${BACKGROUND_USAGE_TABLE} (id, at, day, role, category, model, automatic, billing, known_api_usd)
				VALUES ('bad-day-0001', '2026-12-30T10:00:00.000Z', '0001-01-01', 'researcher', 'research', 'openai:gpt-4o-mini', 1, 'api', 0.01);
			`);
			assert.throws(() => readBackgroundUsageDaySummaryStrict(tamperDb, "2026-12-30"), /Corrupt day/i);
			assert.throws(() => validateBackgroundUsageEventsTable(tamperDb), /Invalid row/i);
		} finally {
			tamperDb.close();
		}

		// P2 regression: empty malformed v2 table (missing required columns, missing PK, or composite PK)
		// must fail schema verification, backup validation, AND strict quota reads!
		const brokenSchemaDb = new DatabaseSync(":memory:");
		try {
			ensureAppDbSchema(brokenSchemaDb);
			brokenSchemaDb.exec(`DROP TABLE ${BACKGROUND_USAGE_TABLE};`);
			brokenSchemaDb.exec(`CREATE TABLE ${BACKGROUND_USAGE_TABLE} (id TEXT);`);
			assert.throws(() => assertAppDbTablesExistForVersion(brokenSchemaDb, 2), /missing required column/i);
			assert.throws(() => validateBackgroundUsageEventsTable(brokenSchemaDb), /missing required column/i);
			assert.throws(() => readBackgroundUsageDaySummaryStrict(brokenSchemaDb, "2026-12-30"), /missing required column/i);

			// All 18 columns present, but `id` lacks PRIMARY KEY (would break ON CONFLICT(id) DO NOTHING)
			brokenSchemaDb.exec(`DROP TABLE ${BACKGROUND_USAGE_TABLE};`);
			brokenSchemaDb.exec(`
				CREATE TABLE ${BACKGROUND_USAGE_TABLE} (
					id TEXT, at TEXT, day TEXT, role TEXT, category TEXT, model TEXT,
					automatic INTEGER, fallback_from TEXT, outcome TEXT, billing TEXT,
					known_api_usd REAL, provider_label TEXT, input_tokens INTEGER,
					output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
					cache_write_1h_tokens INTEGER, reasoning_tokens INTEGER
				);
			`);
			assert.throws(() => assertAppDbTablesExistForVersion(brokenSchemaDb, 2), /PRIMARY KEY/i);
			assert.throws(() => validateBackgroundUsageEventsTable(brokenSchemaDb), /PRIMARY KEY/i);
			assert.throws(() => readBackgroundUsageDaySummaryStrict(brokenSchemaDb, "2026-12-30"), /PRIMARY KEY/i);

			// Composite PRIMARY KEY(id, day) also lacks a unique constraint on `id` alone
			brokenSchemaDb.exec(`DROP TABLE ${BACKGROUND_USAGE_TABLE};`);
			brokenSchemaDb.exec(`
				CREATE TABLE ${BACKGROUND_USAGE_TABLE} (
					id TEXT, at TEXT, day TEXT, role TEXT, category TEXT, model TEXT,
					automatic INTEGER, fallback_from TEXT, outcome TEXT, billing TEXT,
					known_api_usd REAL, provider_label TEXT, input_tokens INTEGER,
					output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
					cache_write_1h_tokens INTEGER, reasoning_tokens INTEGER,
					PRIMARY KEY (id, day)
				);
			`);
			assert.throws(() => assertAppDbTablesExistForVersion(brokenSchemaDb, 2), /single-column PRIMARY KEY/i);
			assert.throws(() => validateBackgroundUsageEventsTable(brokenSchemaDb), /single-column PRIMARY KEY/i);
			assert.throws(() => readBackgroundUsageDaySummaryStrict(brokenSchemaDb, "2026-12-30"), /single-column PRIMARY KEY/i);

			// P2 regression: COLLATE RTRIM on `day` must not let `2026-12-29 ` hide behind `2026-12-29`
			brokenSchemaDb.exec(`DROP TABLE ${BACKGROUND_USAGE_TABLE};`);
			brokenSchemaDb.exec(`
				CREATE TABLE ${BACKGROUND_USAGE_TABLE} (
					id TEXT PRIMARY KEY, at TEXT NOT NULL, day TEXT COLLATE RTRIM NOT NULL,
					role TEXT NOT NULL, category TEXT NOT NULL, model TEXT NOT NULL,
					automatic INTEGER NOT NULL, fallback_from TEXT, outcome TEXT, billing TEXT NOT NULL,
					known_api_usd REAL NOT NULL DEFAULT 0, provider_label TEXT, input_tokens INTEGER,
					output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
					cache_write_1h_tokens INTEGER, reasoning_tokens INTEGER
				);
				INSERT INTO ${BACKGROUND_USAGE_TABLE} (id, at, day, role, category, model, automatic, billing, known_api_usd)
				VALUES ('rtrim-1', '2026-12-29T10:00:00.000Z', '2026-12-29', 'researcher', 'research', 'openai:gpt-4o-mini', 1, 'api', 0.01);
				INSERT INTO ${BACKGROUND_USAGE_TABLE} (id, at, day, role, category, model, automatic, billing, known_api_usd)
				VALUES ('rtrim-2', '2026-12-29T10:05:00.000Z', '2026-12-29 ', 'researcher', 'research', 'openai:gpt-4o-mini', 1, 'api', 0.01);
			`);
			assert.throws(() => readBackgroundUsageDaySummaryStrict(brokenSchemaDb, "2026-12-30"), /Corrupt day/i);
			assert.throws(() => validateBackgroundUsageEventsTable(brokenSchemaDb), /Invalid row/i);
		} finally {
			brokenSchemaDb.close();
		}

		// P2 regression: CHECK violation (negative token count) must throw rather than being silently ignored,
		// so recordBackgroundUsage retains the admitted call in the in-memory unflushed fallback!
		clearLedger();
		recordBackgroundUsage({
			role: "researcher",
			category: "research",
			model: "openai:gpt-4o-mini",
			automatic: true,
			inputTokens: -10,
			outputTokens: 50,
		});
		assert.equal(readTodayBackgroundUsage().calls, 1, "CHECK-rejected insert must fall back to unflushed in-memory quota counter");
	});

	it("P2 re-review: SQLite table merges disjoint, large (>500), partial-overlap, and v1 backups exactly and idempotently", () => {
		const day = "2026-12-30";
		const sampleApi = buildBackgroundUsageEvent({
			id: "sample",
			at: `${day}T10:00:00.000Z`,
			role: "researcher",
			category: "research",
			model: "openai:gpt-4o-mini",
			automatic: true,
			inputTokens: 1000,
			outputTokens: 500,
		});
		const unitUsd = sampleApi.knownApiUsd;
		assert.ok(unitUsd > 0);

		const makeDb = () => {
			const db = new DatabaseSync(":memory:");
			ensureAppDbSchema(db);
			return db;
		};

		// 1. Disjoint 60 + 40 = 100 calls + exact USD, idempotent on re-import
		const db60 = makeDb();
		const db40 = makeDb();
		try {
			for (let i = 0; i < 60; i++) {
				insertBackgroundUsageEvent(db60, { ...sampleApi, id: `local-${i}` }, day);
			}
			for (let i = 0; i < 40; i++) {
				insertBackgroundUsageEvent(db40, { ...sampleApi, id: `inc-${i}` }, day);
			}
			mergeBackgroundUsageEvents(db60, db40, day);
			const s1 = readBackgroundUsageDaySummaryStrict(db60, day);
			assert.equal(s1.calls, 100);
			assert.equal(s1.knownApiUsd, Math.round(unitUsd * 100 * 1e8) / 1e8);
			// Re-merge idempotency
			mergeBackgroundUsageEvents(db60, db40, day);
			const s2 = readBackgroundUsageDaySummaryStrict(db60, day);
			assert.equal(s2.calls, 100);
			assert.equal(s2.knownApiUsd, Math.round(unitUsd * 100 * 1e8) / 1e8);
		} finally {
			db60.close();
			db40.close();
		}

		// 2. Two disjoint 540-call same-day DBs merge cleanly to 1,080 calls + full USD (no truncation!)
		const db540A = makeDb();
		const db540B = makeDb();
		try {
			for (let i = 0; i < 540; i++) {
				insertBackgroundUsageEvent(db540A, { ...sampleApi, id: `a-${i}` }, day);
				insertBackgroundUsageEvent(db540B, { ...sampleApi, id: `b-${i}` }, day);
			}
			mergeBackgroundUsageEvents(db540A, db540B, day);
			const m1 = readBackgroundUsageDaySummaryStrict(db540A, day);
			assert.equal(m1.calls, 1080);
			assert.equal(m1.knownApiUsd, Math.round(unitUsd * 1080 * 1e8) / 1e8);
			// Repeated re-imports remain 1,080 -> 1,080
			mergeBackgroundUsageEvents(db540A, db540B, day);
			mergeBackgroundUsageEvents(db540A, db540B, day);
			const m2 = readBackgroundUsageDaySummaryStrict(db540A, day);
			assert.equal(m2.calls, 1080);
			assert.equal(m2.knownApiUsd, Math.round(unitUsd * 1080 * 1e8) / 1e8);
		} finally {
			db540A.close();
			db540B.close();
		}

		// 3. Partial overlap: 2 shared subscriptions + 2 distinct $10 API calls -> exact 4 calls, 2 sub, $20 USD!
		const dbOverlapA = makeDb();
		const dbOverlapB = makeDb();
		try {
			const sub1 = buildBackgroundUsageEvent({
				id: "shared-sub-1",
				at: `${day}T09:00:00.000Z`,
				role: "memoryCurator",
				category: "memoryCurator",
				model: "chatgpt:gpt-5",
				automatic: true,
			});
			const sub2 = { ...sub1, id: "shared-sub-2", at: `${day}T09:05:00.000Z` };
			const apiA = { ...sampleApi, id: "distinct-api-a", knownApiUsd: 10 };
			const apiB = { ...sampleApi, id: "distinct-api-b", knownApiUsd: 10 };
			for (const ev of [sub1, sub2, apiA]) insertBackgroundUsageEvent(dbOverlapA, ev, day);
			for (const ev of [sub1, sub2, apiB]) insertBackgroundUsageEvent(dbOverlapB, ev, day);
			mergeBackgroundUsageEvents(dbOverlapA, dbOverlapB, day);
			const sum = readBackgroundUsageDaySummaryStrict(dbOverlapA, day);
			assert.equal(sum.calls, 4);
			assert.equal(sum.subscriptionCalls, 2);
			assert.equal(sum.knownApiUsd, 20);
			mergeBackgroundUsageEvents(dbOverlapA, dbOverlapB, day);
			const sumAgain = readBackgroundUsageDaySummaryStrict(dbOverlapA, day);
			assert.equal(sumAgain.calls, 4);
			assert.equal(sumAgain.subscriptionCalls, 2);
			assert.equal(sumAgain.knownApiUsd, 20);
		} finally {
			dbOverlapA.close();
			dbOverlapB.close();
		}

		// 4. Merging a schema-v1 backup succeeds, 35-day pruning uses the anchor day (not MAX(day)), AND a
		// future-dated import NEVER prunes current-day usage or subsequent inserts for that day!
		const dbTarget = makeDb();
		const dbLegacyV1 = new DatabaseSync(":memory:");
		const dbFuture = makeDb();
		try {
			insertBackgroundUsageEvent(dbTarget, { ...sampleApi, id: "old-40d", at: "2026-11-10T10:00:00.000Z", day: "2026-11-10" }, day);
			insertBackgroundUsageEvent(dbTarget, { ...sampleApi, id: "recent-1", at: `${day}T10:00:00.000Z`, day }, day);
			// 2026-11-10 is > 35 days before 2026-12-30 and must have been pruned
			assert.deepEqual(
				readBackgroundUsageEvents(dbTarget).map((e) => e.id),
				["recent-1"],
			);
			mergeBackgroundUsageEvents(dbTarget, dbLegacyV1, day);
			assert.deepEqual(
				readBackgroundUsageEvents(dbTarget).map((e) => e.id),
				["recent-1"],
			);

			// P1 regression: merge a future-dated event (year 2099) -> `day`'s event MUST survive, and
			// subsequent inserts for `day` MUST also survive!
			insertBackgroundUsageEvent(
				dbFuture,
				{ ...sampleApi, id: "future-2099", at: "2099-06-15T10:00:00.000Z", day: "2099-06-15" },
				day,
			);
			mergeBackgroundUsageEvents(dbTarget, dbFuture, day);
			assert.equal(readBackgroundUsageDaySummaryStrict(dbTarget, day).calls, 1, "future-dated merge must not delete current-day usage");
			insertBackgroundUsageEvent(
				dbTarget,
				{ ...sampleApi, id: "recent-2", at: `${day}T11:00:00.000Z`, day },
				day,
			);
			assert.equal(readBackgroundUsageDaySummaryStrict(dbTarget, day).calls, 2, "subsequent insert for current day must not be pruned by future-dated row");
		} finally {
			dbTarget.close();
			dbLegacyV1.close();
			dbFuture.close();
		}
	});

	it("P2 re-review: usage overview counts individual conversation steps and reports retention window honestly", () => {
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
			assert.equal(overview.backgroundHistory.retentionDays, BACKGROUND_USAGE_RETENTION_DAYS);
			assert.equal(overview.backgroundHistory.includedEvents, 0);
		} finally {
			stores.chatStore.deleteChat(created.id);
		}
	});
});
