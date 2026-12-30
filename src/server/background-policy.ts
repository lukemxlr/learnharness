/**
 * C05 · Server-side background task policy enforcement, ordered fallback dispatch,
 * queue-revocation revalidation, and honest usage/cost overview aggregation.
 *
 * Single source of truth for:
 *  - Per-task automatic execution switches (composed with legacy toggles)
 *  - Provider allowlist enforcement (blocked providers NEVER run or act as fallback)
 *  - Local/custom and built-in capability checks (e.g. Vision)
 *  - Daily call & known-API-USD limits (subscriptions & CLI count against calls only)
 *  - Actual model attribution & fallback tracking in SQLite kv_state
 */

import { randomUUID } from "node:crypto";
import type { AssistantMessage, AssistantMessageEvent, StreamFunction } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { ModelRole } from "../../config.ts";
import { piEngineForSpec, type PiEngine, type ResolvedModelSpec } from "../agent/models.ts";
import { WORKER_BEFORE_ADMIT_KEY } from "../agent/worker-request-admission.ts";
import { connectionBackgroundAllowed as subscriptionBackgroundAllowed } from "../agent/subscription-connections.ts";
import { usageWasAdmitted } from "../agent/subscription-request-cycle.ts";
import { CUSTOM_PROVIDER } from "../core/auth-keys.ts";
import {
	BACKGROUND_TASK_META,
	classifyModelBilling,
	evaluateBackgroundLimits,
	isBackgroundTaskAutoEnabled,
	isProviderAllowedForBackground,
	localCalendarDay,
	roleToBackgroundTaskCategory,
	type BackgroundFallbackEntry,
	type BackgroundTaskCategory,
	type BackgroundUsageLedgerEntry,
	type ModelBillingKind,
	type ModelUsageOverviewResponse,
	type ModelUsageRow,
	type RecentBackgroundRunRow,
	type TaskUsageRow,
} from "../core/background-policy.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import { CLAUDE_CODE_PROVIDER } from "../core/contracts/claude-code.ts";
import { subscriptionLabels, sumSteps } from "../core/prices.ts";
import {
	ModelsNotConfiguredError,
	ProviderKeyMissingError,
	ROLE_SLOT,
	type BackgroundModelRole,
	type ModelSlotName,
	type UserSettings,
} from "../core/settings.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { withAppReadTransaction, withAppTransaction } from "../store/sqlite/db.ts";
import {
	appendBackgroundUsageEntry,
	readBackgroundUsageLedger,
} from "../store/sqlite/background-usage.ts";
import { providerKeyPresent } from "./keys.ts";
import { callCost, turnCost } from "./pricing.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { VisionCapabilityRequiredError } from "./role-engine-errors.ts";

export type BackgroundPolicyBlockCode =
	| "task_disabled"
	| "provider_blocked"
	| "call_limit"
	| "budget_limit"
	| "subscription_background_disallowed"
	| "no_allowed_model";

export class BackgroundPolicyBlockedError extends Error {
	readonly code: BackgroundPolicyBlockCode;
	readonly role: ModelRole;
	readonly provider?: string;

	constructor(code: BackgroundPolicyBlockCode, role: ModelRole, message: string, provider?: string) {
		super(message);
		this.name = "BackgroundPolicyBlockedError";
		this.code = code;
		this.role = role;
		this.provider = provider;
	}
}

export interface BackgroundDispatchOptions {
	/** Automatic background execution (true) vs explicit user-triggered run (false). Default true. */
	automatic?: boolean;
	/** Background subscription consent flag passed to Pi engines. Default true. */
	background?: boolean;
	/** Require declared image/vision input capability on the selected model (and any fallback). */
	requireVision?: boolean;
	/** Optional explicit primary model override. */
	model?: ResolvedModelSpec;
	/** Optional test seam to override engine creation per candidate spec. */
	createEngine?: (spec: ResolvedModelSpec, slot: ModelSlotName, background: boolean) => PiEngine;
}

export interface TodayBackgroundUsage {
	day: string;
	calls: number;
	knownApiUsd: number;
	unpricedCalls: number;
	subscriptionCalls: number;
	subscriptionProviders: string[];
	cliCalls: number;
	cliProviders: string[];
}

function readLedgerSafe(): BackgroundUsageLedgerEntry[] {
	try {
		return withAppReadTransaction((db) => readBackgroundUsageLedger(db));
	} catch {
		return [];
	}
}

export function recordBackgroundUsage(entry: Omit<BackgroundUsageLedgerEntry, "id" | "at" | "day"> & { at?: string }): void {
	const at = entry.at ?? new Date().toISOString();
	const full: BackgroundUsageLedgerEntry = {
		...entry,
		id: randomUUID(),
		at,
		day: localCalendarDay(new Date(at)),
	};
	try {
		withAppTransaction((db) => appendBackgroundUsageEntry(db, full));
	} catch {
		// Never break an active background run if an unbootstrapped unit test lacks a DB.
	}
}

function entryPrice(entry: Pick<BackgroundUsageLedgerEntry, "model" | "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "cacheWrite1hTokens">): number | null {
	return callCost(
		{
			inputTokens: entry.inputTokens,
			outputTokens: entry.outputTokens,
			cacheReadTokens: entry.cacheReadTokens,
			cacheWriteTokens: entry.cacheWriteTokens,
			cacheWrite1hTokens: entry.cacheWrite1hTokens,
		},
		entry.model,
	);
}

export function readTodayBackgroundUsage(now: Date = new Date()): TodayBackgroundUsage {
	const day = localCalendarDay(now);
	const entries = readLedgerSafe().filter((e) => e.day === day);
	let calls = 0;
	let knownApiUsd = 0;
	let unpricedCalls = 0;
	let subscriptionCalls = 0;
	const subscriptionProviders = new Set<string>();
	let cliCalls = 0;
	const cliProviders = new Set<string>();

	for (const entry of entries) {
		calls += 1;
		const price = entryPrice(entry);
		const billing = classifyModelBilling(entry.model, price !== null);
		if (billing === "api" && price !== null) {
			knownApiUsd += price;
		} else if (billing === "subscription") {
			subscriptionCalls += 1;
			for (const label of subscriptionLabels([entry.model])) subscriptionProviders.add(label);
		} else if (billing === "cli") {
			cliCalls += 1;
			const provider = entry.model.slice(0, entry.model.indexOf(":"));
			cliProviders.add(provider === CLAUDE_CODE_PROVIDER ? "Claude Code" : "Antigravity");
		} else {
			unpricedCalls += 1;
		}
	}

	return {
		day,
		calls,
		knownApiUsd,
		unpricedCalls,
		subscriptionCalls,
		subscriptionProviders: [...subscriptionProviders],
		cliCalls,
		cliProviders: [...cliProviders],
	};
}

function legacyFlagsFromSettings(record: UserSettings | null) {
	const eff = effectiveSettings();
	return {
		graphEnabled: eff.graph.enabled,
		curatorEnabled: eff.learner.curatorEnabled,
		tools: record?.agent?.tools,
	};
}

function providerAvailableForBackground(provider: string, background: boolean): boolean {
	if (!providerKeyPresent(provider)) return false;
	if (background && !subscriptionBackgroundAllowed(provider)) return false;
	return true;
}

/** Honest capability check: for custom/local endpoints, inspect the declared
 *  `customProvider.models[].image` flag instead of the permissive runtime wrapper. */
export function specSupportsVision(
	spec: ResolvedModelSpec,
	record: UserSettings | null,
	engine?: PiEngine,
): boolean {
	if (spec.provider === CUSTOM_PROVIDER.id) {
		const declared = record?.customProvider?.models?.find((m) => m.id === spec.id);
		return declared?.image === true;
	}
	if (engine) return engine.model.input.includes("image");
	try {
		return piEngineForSpec(spec, true, undefined, () => undefined).model.input.includes("image");
	} catch {
		return false;
	}
}

function candidateCountsTowardApiUsd(provider: string, modelId: string): boolean {
	const fullId = `${provider}:${modelId}`;
	// Probe with 1 input / 1 output token to determine whether Pi has a known API price.
	const known = callCost({ inputTokens: 1, outputTokens: 1 }, fullId) !== null;
	return classifyModelBilling(fullId, known) === "api";
}

/** Re-validate policy, task toggle, provider allowlist, credentials, and daily limits
 *  at the exact moment of admission / dispatch / retry / fallback. */
export function assertBackgroundDispatchAllowed(
	role: ModelRole,
	spec: ResolvedModelSpec,
	options: { automatic?: boolean; background?: boolean; requireVision?: boolean } = {},
): void {
	const automatic = options.automatic ?? true;
	const background = options.background ?? true;
	const record = stores.settingsStore.readSettings();
	const policy = record?.agent?.backgroundPolicy;
	const category = roleToBackgroundTaskCategory(role);

	if (category && automatic && !isBackgroundTaskAutoEnabled(role, policy, legacyFlagsFromSettings(record))) {
		throw new BackgroundPolicyBlockedError(
			"task_disabled",
			role,
			`Automatic background execution for "${BACKGROUND_TASK_META[category].label}" is disabled in Settings → AI & Tutor.`,
			spec.provider,
		);
	}
	if (category && !isProviderAllowedForBackground(spec.provider, policy)) {
		throw new BackgroundPolicyBlockedError(
			"provider_blocked",
			role,
			`Provider "${spec.provider}" is not allowed for background tasks in Settings → AI & Tutor.`,
			spec.provider,
		);
	}
	if (!providerKeyPresent(spec.provider)) {
		const slot = record?.agent?.models?.[role as BackgroundModelRole]?.slot ?? ROLE_SLOT[role];
		throw new ProviderKeyMissingError(spec.provider, [slot]);
	}
	if (background && !subscriptionBackgroundAllowed(spec.provider)) {
		throw new BackgroundPolicyBlockedError(
			"subscription_background_disallowed",
			role,
			`Background tasks are turned off for subscription provider "${spec.provider}".`,
			spec.provider,
		);
	}
	if (options.requireVision && !specSupportsVision(spec, record)) {
		throw new VisionCapabilityRequiredError(role, `${spec.provider}:${spec.id}`);
	}
	if (category && policy) {
		const today = readTodayBackgroundUsage();
		const verdict = evaluateBackgroundLimits(
			today,
			policy,
			candidateCountsTowardApiUsd(spec.provider, spec.id),
		);
		if (!verdict.ok) {
			throw new BackgroundPolicyBlockedError(verdict.reason, role, verdict.message, spec.provider);
		}
	}
}

function buildEngineForCandidate(
	spec: ResolvedModelSpec,
	slot: ModelSlotName,
	background: boolean,
	createEngine?: BackgroundDispatchOptions["createEngine"],
): PiEngine {
	if (createEngine) return createEngine(spec, slot, background);
	return piEngineForSpec(
		spec,
		background,
		undefined,
		() => stores.settingsStore.readSettings()?.models?.[slot]?.cacheRetention,
	);
}

/** Resolve ordered [primary, ...fallbacks] for a background role, returning only
 *  candidates allowed by provider policy, availability, and capability rules. */
export function resolveBackgroundCandidateSpecs(
	role: ModelRole,
	options: Pick<BackgroundDispatchOptions, "automatic" | "background" | "requireVision" | "model"> = {},
): {
	slot: ModelSlotName;
	primary: ResolvedModelSpec;
	candidates: ResolvedModelSpec[];
	firstError: Error | null;
} {
	const record = stores.settingsStore.readSettings();
	const override = record?.agent?.models?.[role as BackgroundModelRole];
	const slot: ModelSlotName = override?.slot ?? ROLE_SLOT[role];
	const primary = options.model ?? resolveRoleSpec(role, record);
	if (!primary) {
		throw new ModelsNotConfiguredError([slot]);
	}

	const policy = record?.agent?.backgroundPolicy;
	const automatic = options.automatic ?? true;
	const background = options.background ?? true;
	const category = roleToBackgroundTaskCategory(role);

	// Check task toggle first so disabled automatic tasks fail immediately without trying fallbacks.
	if (category && automatic && !isBackgroundTaskAutoEnabled(role, policy, legacyFlagsFromSettings(record))) {
		throw new BackgroundPolicyBlockedError(
			"task_disabled",
			role,
			`Automatic background execution for "${BACKGROUND_TASK_META[category].label}" is disabled in Settings → AI & Tutor.`,
			primary.provider,
		);
	}

	const fallbackEntries: readonly BackgroundFallbackEntry[] = policy?.fallbacks?.[role] ?? [];
	const rawList: ResolvedModelSpec[] = [
		primary,
		...fallbackEntries.map((f) => ({
			provider: f.provider,
			id: f.id,
			thinkingLevel: f.thinkingLevel ?? primary.thinkingLevel,
		})),
	];

	const seen = new Set<string>();
	const candidates: ResolvedModelSpec[] = [];
	let firstError: Error | null = null;

	for (const spec of rawList) {
		const key = `${spec.provider}:${spec.id}`;
		if (seen.has(key)) continue;
		seen.add(key);

		if (category && !isProviderAllowedForBackground(spec.provider, policy)) {
			firstError ??= new BackgroundPolicyBlockedError(
				"provider_blocked",
				role,
				`Provider "${spec.provider}" is not allowed for background tasks in Settings → AI & Tutor.`,
				spec.provider,
			);
			continue;
		}
		if (!providerKeyPresent(spec.provider)) {
			firstError ??= new ProviderKeyMissingError(spec.provider, [slot]);
			continue;
		}
		if (background && !subscriptionBackgroundAllowed(spec.provider)) {
			firstError ??= new BackgroundPolicyBlockedError(
				"subscription_background_disallowed",
				role,
				`Background tasks are turned off for subscription provider "${spec.provider}".`,
				spec.provider,
			);
			continue;
		}
		if (options.requireVision && !specSupportsVision(spec, record)) {
			firstError ??= new VisionCapabilityRequiredError(role, key);
			continue;
		}
		if (category && policy) {
			const today = readTodayBackgroundUsage();
			const verdict = evaluateBackgroundLimits(
				today,
				policy,
				candidateCountsTowardApiUsd(spec.provider, spec.id),
			);
			if (!verdict.ok) {
				firstError ??= new BackgroundPolicyBlockedError(verdict.reason, role, verdict.message, spec.provider);
				continue;
			}
		}
		candidates.push(spec);
	}

	return { slot, primary, candidates, firstError };
}

function makeErrorMessage(model: PiEngine["model"], error: unknown, aborted: boolean): AssistantMessage {
	return {
		role: "assistant",
		api: model.api,
		provider: model.provider,
		model: model.id,
		content: [],
		timestamp: Date.now(),
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: aborted ? "aborted" : "error",
		errorMessage: aborted
			? "Background task cancelled"
			: error instanceof Error
				? error.message
				: String(error),
	};
}

/** Build a policy-guarded PiEngine for a background role with:
 *  - Pre-dispatch revalidation (honors revocation/provider-block/limits on every turn & retry)
 *  - Ordered fallback across allowed, capable, available models on provider errors
 *  - Automatic SQLite usage ledger recording with actual executed model & fallback provenance
 */
export function createGuardedBackgroundEngine(
	role: ModelRole,
	options: BackgroundDispatchOptions = {},
): PiEngine {
	const automatic = options.automatic ?? true;
	const background = options.background ?? true;
	const { slot, primary, candidates, firstError } = resolveBackgroundCandidateSpecs(role, options);
	if (candidates.length === 0) {
		throw (
			firstError ??
			new BackgroundPolicyBlockedError(
				"no_allowed_model",
				role,
				`No allowed model is available for "${role}". Check Settings → AI & Tutor.`,
			)
		);
	}

	const firstSpec = candidates[0]!;
	const initialEngine = buildEngineForCandidate(firstSpec, slot, background, options.createEngine);
	const category = roleToBackgroundTaskCategory(role);
	const primaryKey = `${primary.provider}:${primary.id}`;

	const guardedStreamFn: StreamFunction = (_requestedModel, context, streamOptions) => {
		const out = new AssistantMessageEventStream();
		void (async () => {
			const signal = streamOptions?.signal;
			let activeCandidates: ResolvedModelSpec[];
			try {
				const resolved = resolveBackgroundCandidateSpecs(role, options);
				if (resolved.candidates.length === 0) {
					throw (
						resolved.firstError ??
						new BackgroundPolicyBlockedError(
							"no_allowed_model",
							role,
							`No allowed model is available for "${role}".`,
						)
					);
				}
				activeCandidates = resolved.candidates;
			} catch (err) {
				const msg = makeErrorMessage(initialEngine.model, err, Boolean(signal?.aborted));
				out.push({ type: "error", reason: msg.stopReason === "aborted" ? "aborted" : "error", error: msg });
				out.end(msg);
				return;
			}

			let lastFailure: AssistantMessage | undefined;

			for (let idx = 0; idx < activeCandidates.length; idx += 1) {
				const candidate = activeCandidates[idx]!;
				if (signal?.aborted) {
					const msg = makeErrorMessage(initialEngine.model, new Error("Aborted"), true);
					out.push({ type: "error", reason: "aborted", error: msg });
					out.end(msg);
					return;
				}
				try {
					assertBackgroundDispatchAllowed(role, candidate, {
						automatic,
						background,
						requireVision: options.requireVision,
					});
				} catch (err) {
					// Task disabled or global limit hit: stop immediately without trying other candidates.
					if (
						err instanceof BackgroundPolicyBlockedError &&
						(err.code === "task_disabled" || err.code === "call_limit")
					) {
						const msg = makeErrorMessage(initialEngine.model, err, false);
						out.push({ type: "error", reason: "error", error: msg });
						out.end(msg);
						return;
					}
					lastFailure = makeErrorMessage(initialEngine.model, err, false);
					continue;
				}

				let candidateEngine: PiEngine;
				try {
					candidateEngine = buildEngineForCandidate(candidate, slot, background, options.createEngine);
				} catch (err) {
					lastFailure = makeErrorMessage(initialEngine.model, err, false);
					continue;
				}

				const bufferedEvents: AssistantMessageEvent[] = [];
				let streamedToCaller = false;
				let terminalMessage: AssistantMessage | undefined;
				let terminalFailed = false;
				let terminalAborted = false;

				try {
					const subStream = candidateEngine.streamFn(candidateEngine.model, context, streamOptions);
					for await (const event of subStream) {
						if (event.type === "error") {
							terminalFailed = true;
							terminalAborted = event.reason === "aborted" || event.error.stopReason === "aborted";
							terminalMessage = event.error;
							break;
						}
						if (event.type === "done") {
							terminalMessage = {
								...event.message,
								provider: candidateEngine.model.provider,
								model: candidateEngine.model.id,
							};
							if (event.message.stopReason === "error" || event.message.stopReason === "aborted") {
								terminalFailed = true;
								terminalAborted = event.message.stopReason === "aborted";
								break;
							}
							if (!streamedToCaller) {
								for (const ev of bufferedEvents) out.push(ev);
								streamedToCaller = true;
							}
							out.push({ ...event, message: terminalMessage });
							out.end(terminalMessage);
							if (category && usageWasAdmitted(terminalMessage.usage)) {
								const actualKey = `${candidateEngine.model.provider}:${candidateEngine.model.id}`;
								recordBackgroundUsage({
									role,
									category,
									model: actualKey,
									automatic,
									...(actualKey !== primaryKey ? { fallbackFrom: primaryKey } : {}),
									inputTokens: terminalMessage.usage.input,
									outputTokens: terminalMessage.usage.output,
									cacheReadTokens: terminalMessage.usage.cacheRead,
									cacheWriteTokens: terminalMessage.usage.cacheWrite,
									...(terminalMessage.usage.cacheWrite1h !== undefined
										? { cacheWrite1hTokens: terminalMessage.usage.cacheWrite1h }
										: {}),
								});
							}
							return;
						}
						// Hold non-terminal events until we know this candidate didn't immediately fail,
						// OR once real content starts flowing, forward cleanly.
						if (event.type === "text_delta" || event.type === "toolcall_start" || event.type === "thinking_delta") {
							if (!streamedToCaller) {
								for (const ev of bufferedEvents) out.push(ev);
								bufferedEvents.length = 0;
								streamedToCaller = true;
							}
							out.push(event);
						} else if (streamedToCaller) {
							out.push(event);
						} else {
							bufferedEvents.push(event);
						}
					}
				} catch (err) {
					terminalFailed = true;
					terminalAborted = Boolean(signal?.aborted) || (err instanceof Error && err.name === "AbortError");
					terminalMessage = makeErrorMessage(candidateEngine.model, err, terminalAborted);
				}

				if (terminalAborted || signal?.aborted) {
					const msg = terminalMessage ?? makeErrorMessage(candidateEngine.model, new Error("Aborted"), true);
					out.push({ type: "error", reason: "aborted", error: msg });
					out.end(msg);
					return;
				}
				// If partial content was already streamed to caller, we cannot cleanly replay onto a fallback.
				if (streamedToCaller) {
					const msg = terminalMessage ?? makeErrorMessage(candidateEngine.model, new Error("Provider stream interrupted"), false);
					out.push({ type: "error", reason: "error", error: msg });
					out.end(msg);
					return;
				}
				lastFailure = terminalMessage ?? makeErrorMessage(candidateEngine.model, new Error("Provider returned no response"), false);
				if (!terminalFailed) break;
			}

			const finalError = lastFailure ?? makeErrorMessage(initialEngine.model, new Error("All candidate models failed"), false);
			out.push({ type: "error", reason: "error", error: finalError });
			out.end(finalError);
		})();
		return out;
	};

	Object.defineProperty(guardedStreamFn, WORKER_BEFORE_ADMIT_KEY, {
		value: () => {
			const resolved = resolveBackgroundCandidateSpecs(role, options);
			if (resolved.candidates.length === 0) {
				throw (
					resolved.firstError ??
					new BackgroundPolicyBlockedError(
						"no_allowed_model",
						role,
						`No allowed model is available for "${role}".`,
					)
				);
			}
		},
	});

	return {
		model: initialEngine.model,
		level: initialEngine.level,
		streamFn: guardedStreamFn,
	};
}

/** Check if an automatic background role is currently eligible to start (used by lazy schedulers). */
export function isAutomaticBackgroundRoleAllowed(role: ModelRole): boolean {
	try {
		const resolved = resolveBackgroundCandidateSpecs(role, { automatic: true, background: true });
		return resolved.candidates.length > 0;
	} catch {
		return false;
	}
}

/** Check whether a role can still proceed immediately before a queued worker acquires its permit. */
export function assertQueuedBackgroundRoleAllowed(role: ModelRole, modelProvider: string, modelId: string): void {
	const category = roleToBackgroundTaskCategory(role);
	if (!category) return;
	assertBackgroundDispatchAllowed(role, { provider: modelProvider, id: modelId }, {
		automatic: true,
		background: true,
	});
}

/** Aggregate honest usage & cost overview across chats and background tasks for Settings → AI & Tutor.
 *  Never invents API dollar estimates for subscriptions, CLIs, or local/unpriced models. */
export function buildModelUsageOverview(now: Date = new Date()): ModelUsageOverviewResponse {
	const record = stores.settingsStore.readSettings();
	const policy = record?.agent?.backgroundPolicy;
	const today = readTodayBackgroundUsage(now);

	const callLimit = policy?.dailyCallLimit ?? null;
	const budgetLimit = policy?.dailyApiBudgetUsd ?? null;

	const taskMap = new Map<
		BackgroundTaskCategory | "conversation",
		{
			category: BackgroundTaskCategory | "conversation";
			label: string;
			calls: number;
			knownApiUsd: number;
			pricedCalls: number;
			unpricedCalls: number;
			subscriptionCalls: number;
			cliCalls: number;
			inputTokens: number;
			outputTokens: number;
		}
	>();
	const modelMap = new Map<
		string,
		{
			model: string;
			provider: string;
			id: string;
			billing: ModelBillingKind;
			calls: number;
			knownApiUsd: number;
			pricedCalls: number;
			inputTokens: number;
			outputTokens: number;
		}
	>();

	const totalSubProviders = new Set<string>();
	const totalCliProviders = new Set<string>();
	let totalCalls = 0;
	let totalKnownApiUsd = 0;
	let totalUnpricedCalls = 0;
	let totalSubscriptionCalls = 0;
	let totalCliCalls = 0;
	let totalInputTokens = 0;
	let totalOutputTokens = 0;

	function foldCall(
		category: BackgroundTaskCategory | "conversation",
		modelId: string,
		usage: {
			inputTokens?: number;
			outputTokens?: number;
			cacheReadTokens?: number;
			cacheWriteTokens?: number;
			cacheWrite1hTokens?: number;
		},
		overridePrice?: number | null,
	) {
		const price = overridePrice !== undefined ? overridePrice : callCost(usage, modelId);
		const billing = classifyModelBilling(modelId, price !== null);
		const inp = usage.inputTokens ?? 0;
		const out = usage.outputTokens ?? 0;

		totalCalls += 1;
		totalInputTokens += inp;
		totalOutputTokens += out;
		if (billing === "api" && price !== null) totalKnownApiUsd += price;
		else if (billing === "subscription") {
			totalSubscriptionCalls += 1;
			for (const label of subscriptionLabels([modelId])) totalSubProviders.add(label);
		} else if (billing === "cli") {
			totalCliCalls += 1;
			const provider = modelId.slice(0, modelId.indexOf(":"));
			totalCliProviders.add(provider === CLAUDE_CODE_PROVIDER ? "Claude Code" : "Antigravity");
		} else {
			totalUnpricedCalls += 1;
		}

		const label = category === "conversation" ? "Tutor conversations" : BACKGROUND_TASK_META[category].label;
		const tRow = taskMap.get(category) ?? {
			category,
			label,
			calls: 0,
			knownApiUsd: 0,
			pricedCalls: 0,
			unpricedCalls: 0,
			subscriptionCalls: 0,
			cliCalls: 0,
			inputTokens: 0,
			outputTokens: 0,
		};
		tRow.calls += 1;
		tRow.inputTokens += inp;
		tRow.outputTokens += out;
		if (billing === "api" && price !== null) {
			tRow.knownApiUsd += price;
			tRow.pricedCalls += 1;
		} else if (billing === "subscription") {
			tRow.subscriptionCalls += 1;
		} else if (billing === "cli") {
			tRow.cliCalls += 1;
		} else {
			tRow.unpricedCalls += 1;
		}
		taskMap.set(category, tRow);

		const colon = modelId.indexOf(":");
		const provider = colon >= 0 ? modelId.slice(0, colon) : "unknown";
		const id = colon >= 0 ? modelId.slice(colon + 1) : modelId;
		const mRow = modelMap.get(modelId) ?? {
			model: modelId,
			provider,
			id,
			billing,
			calls: 0,
			knownApiUsd: 0,
			pricedCalls: 0,
			inputTokens: 0,
			outputTokens: 0,
		};
		mRow.calls += 1;
		mRow.inputTokens += inp;
		mRow.outputTokens += out;
		if (billing === "api" && price !== null) {
			mRow.knownApiUsd += price;
			mRow.pricedCalls += 1;
		}
		modelMap.set(modelId, mRow);
	}

	// 1. Saved conversation turns
	try {
		for (const meta of stores.chatStore.listChats()) {
			const chat = stores.chatStore.getChat(meta.id);
			if (!chat?.turns?.length) continue;
			for (const turn of chat.turns) {
				const summed = sumSteps(turn.steps);
				foldCall("conversation", turn.model, summed, turnCost(turn));
			}
		}
	} catch {
		// Ignore store read error on unbootstrapped profiles.
	}

	// 2. Background usage ledger (C05 authoritative per-call ledger)
	const ledger = readLedgerSafe();
	for (const entry of ledger) {
		foldCall(entry.category, entry.model, entry);
	}

	const byTask: TaskUsageRow[] = [...taskMap.values()]
		.sort((a, b) => b.calls - a.calls)
		.map((r) => ({
			category: r.category,
			label: r.label,
			calls: r.calls,
			knownApiUsd: r.pricedCalls > 0 ? r.knownApiUsd : null,
			unpricedCalls: r.unpricedCalls,
			subscriptionCalls: r.subscriptionCalls,
			cliCalls: r.cliCalls,
			inputTokens: r.inputTokens,
			outputTokens: r.outputTokens,
		}));

	const byModel: ModelUsageRow[] = [...modelMap.values()]
		.sort((a, b) => b.calls - a.calls)
		.map((r) => ({
			model: r.model,
			provider: r.provider,
			id: r.id,
			billing: r.billing,
			calls: r.calls,
			knownApiUsd: r.pricedCalls > 0 ? r.knownApiUsd : null,
			inputTokens: r.inputTokens,
			outputTokens: r.outputTokens,
		}));

	const recentRuns: RecentBackgroundRunRow[] = [...ledger]
		.reverse()
		.slice(0, 20)
		.map((entry) => {
			const price = entryPrice(entry);
			const billing = classifyModelBilling(entry.model, price !== null);
			return {
				id: entry.id,
				at: entry.at,
				role: entry.role,
				category: entry.category,
				model: entry.model,
				...(entry.fallbackFrom ? { fallbackFrom: entry.fallbackFrom } : {}),
				automatic: entry.automatic,
				billing,
				knownApiUsd: billing === "api" && price !== null ? price : null,
				inputTokens: entry.inputTokens ?? 0,
				outputTokens: entry.outputTokens ?? 0,
			};
		});

	return {
		today: {
			...today,
			limits: {
				dailyCallLimit: callLimit,
				dailyApiBudgetUsd: budgetLimit,
				callLimitReached: callLimit !== null && today.calls >= callLimit,
				budgetLimitReached: budgetLimit !== null && today.knownApiUsd >= budgetLimit,
			},
		},
		totals: {
			calls: totalCalls,
			knownApiUsd: totalKnownApiUsd,
			unpricedCalls: totalUnpricedCalls,
			subscriptionCalls: totalSubscriptionCalls,
			subscriptionProviders: [...totalSubProviders],
			cliCalls: totalCliCalls,
			cliProviders: [...totalCliProviders],
			inputTokens: totalInputTokens,
			outputTokens: totalOutputTokens,
		},
		byTask,
		byModel,
		recentRuns,
	};
}

export { providerAvailableForBackground };
