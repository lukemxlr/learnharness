/**
 * C05 · Server-side background task policy enforcement, ordered fallback dispatch,
 * atomic daily call/budget reservation, queue-revocation revalidation, native ACP
 * accounting hooks, session-maintenance gating, and honest usage/cost aggregation.
 */

import { randomUUID } from "node:crypto";
import type { AssistantMessage, AssistantMessageEvent, StreamFunction, Usage } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { ModelRole } from "../../config.ts";
import { piEngineForSpec, type PiEngine, type ResolvedModelSpec } from "../agent/models.ts";
import { connectionBackgroundAllowed as subscriptionBackgroundAllowed } from "../agent/subscription-connections.ts";
import { usageWasAdmitted } from "../agent/subscription-request-cycle.ts";
import {
	WORKER_BEFORE_ADMIT_KEY,
	WORKER_RECORD_USAGE_KEY,
	WORKER_RESERVE_NATIVE_KEY,
} from "../agent/worker-request-admission.ts";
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
import { subscriptionLabels } from "../core/prices.ts";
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
	MAX_BACKGROUND_USAGE_LEDGER_ENTRIES,
	readBackgroundUsageState,
	readBackgroundUsageStateStrict,
	type BackgroundEntryBillingDelta,
	type StoredBackgroundUsageState,
} from "../store/sqlite/background-usage.ts";
import { providerKeyPresent } from "./keys.ts";
import { callCost } from "./pricing.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { VisionCapabilityRequiredError } from "./role-engine-errors.ts";

export type BackgroundPolicyBlockCode =
	| "task_disabled"
	| "provider_blocked"
	| "call_limit"
	| "budget_limit"
	| "ledger_unavailable"
	| "subscription_background_disallowed"
	| "no_allowed_model";

export class BackgroundPolicyBlockedError extends Error {
	readonly code: BackgroundPolicyBlockCode;
	readonly role: string;
	readonly provider?: string;

	constructor(code: BackgroundPolicyBlockCode, role: string, message: string, provider?: string) {
		super(message);
		this.name = "BackgroundPolicyBlockedError";
		this.code = code;
		this.role = role;
		this.provider = provider;
	}
}

export type GuardedRoleId = ModelRole | "sessionMetadata" | "idleCompaction";

export interface BackgroundDispatchOptions {
	/** Automatic background execution (true) vs explicit user-triggered run (false). Default true. */
	automatic?: boolean;
	/** Background subscription consent flag passed to Pi engines. Default true. */
	background?: boolean;
	/** Require declared image/vision input capability on the selected model (and any fallback).
	 *  Defaults to true for visualMaker and pdfReader. */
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

// Process-wide in-flight daily call reservations so concurrent dispatches cannot race past dailyCallLimit.
const PENDING_KEY = Symbol.for("lh.background-policy.pendingReservations.v1");
function pendingReservations(): Map<string, number> {
	const g = globalThis as typeof globalThis & { [PENDING_KEY]?: Map<string, number> };
	return (g[PENDING_KEY] ??= new Map());
}
function pendingCountForDay(day: string): number {
	return pendingReservations().get(day) ?? 0;
}
function adjustPendingForDay(day: string, delta: number): void {
	const map = pendingReservations();
	const next = Math.max(0, (map.get(day) ?? 0) + delta);
	if (next === 0) map.delete(day);
	else map.set(day, next);
}

// Process-wide in-flight priced API call counter & per-day FIFO budget mutex so two concurrent
// priced API requests can never both pass dailyApiBudgetUsd before the first commits its realized USD spend.
const PENDING_PRICED_KEY = Symbol.for("lh.background-policy.pendingPriced.v1");
function pendingPricedReservations(): Map<string, number> {
	const g = globalThis as typeof globalThis & { [PENDING_PRICED_KEY]?: Map<string, number> };
	return (g[PENDING_PRICED_KEY] ??= new Map());
}
function pendingPricedCountForDay(day: string): number {
	return pendingPricedReservations().get(day) ?? 0;
}
function adjustPendingPricedForDay(day: string, delta: number): void {
	const map = pendingPricedReservations();
	const next = Math.max(0, (map.get(day) ?? 0) + delta);
	if (next === 0) map.delete(day);
	else map.set(day, next);
}

interface BudgetLockWaiter {
	resolve: (release: () => void) => void;
	reject: (err: Error) => void;
	cancelled: boolean;
}
interface BudgetDayLock {
	held: boolean;
	waiters: BudgetLockWaiter[];
}
const PRICED_LOCK_KEY = Symbol.for("lh.background-policy.pricedBudgetLock.v1");
function pricedBudgetLocks(): Map<string, BudgetDayLock> {
	const g = globalThis as typeof globalThis & { [PRICED_LOCK_KEY]?: Map<string, BudgetDayLock> };
	return (g[PRICED_LOCK_KEY] ??= new Map());
}
function acquirePricedBudgetTurn(day: string, signal?: AbortSignal): Promise<() => void> {
	if (signal?.aborted) {
		return Promise.reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
	}
	const locks = pricedBudgetLocks();
	let lock = locks.get(day);
	if (!lock) {
		lock = { held: false, waiters: [] };
		locks.set(day, lock);
	}
	const makeRelease = (targetLock: BudgetDayLock) => {
		let released = false;
		return () => {
			if (released) return;
			released = true;
			while (targetLock.waiters.length > 0) {
				const next = targetLock.waiters.shift()!;
				if (next.cancelled) continue;
				next.resolve(makeRelease(targetLock));
				return;
			}
			targetLock.held = false;
			if (locks.get(day) === targetLock && targetLock.waiters.length === 0) {
				locks.delete(day);
			}
		};
	};
	if (!lock.held) {
		lock.held = true;
		return Promise.resolve(makeRelease(lock));
	}
	return new Promise<() => void>((resolve, reject) => {
		const waiter: BudgetLockWaiter = {
			resolve: (rel) => {
				signal?.removeEventListener("abort", onAbort);
				resolve(rel);
			},
			reject: (err) => {
				signal?.removeEventListener("abort", onAbort);
				reject(err);
			},
			cancelled: false,
		};
		const onAbort = () => {
			waiter.cancelled = true;
			waiter.reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		lock!.waiters.push(waiter);
	});
}

// In-memory durable fallback for admitted calls whose SQLite commit failed transiently:
// keeps quota enforcement fail-closed for the day instead of silently losing an admitted call.
interface UnflushedDayDelta {
	calls: number;
	knownApiUsd: number;
	unpricedCalls: number;
	subscriptionCalls: number;
	cliCalls: number;
	subscriptionProviders: Set<string>;
	cliProviders: Set<string>;
}
const UNFLUSHED_KEY = Symbol.for("lh.background-policy.unflushedDeltas.v1");
function unflushedDeltas(): Map<string, UnflushedDayDelta> {
	const g = globalThis as typeof globalThis & { [UNFLUSHED_KEY]?: Map<string, UnflushedDayDelta> };
	return (g[UNFLUSHED_KEY] ??= new Map());
}
function recordUnflushedDelta(day: string, delta: BackgroundEntryBillingDelta): void {
	const map = unflushedDeltas();
	let cur = map.get(day);
	if (!cur) {
		cur = {
			calls: 0,
			knownApiUsd: 0,
			unpricedCalls: 0,
			subscriptionCalls: 0,
			cliCalls: 0,
			subscriptionProviders: new Set(),
			cliProviders: new Set(),
		};
		map.set(day, cur);
	}
	cur.calls += 1;
	if (delta.billing === "api" && delta.knownApiUsd > 0) {
		cur.knownApiUsd = Math.round((cur.knownApiUsd + delta.knownApiUsd) * 1e8) / 1e8;
	} else if (delta.billing === "subscription") {
		cur.subscriptionCalls += 1;
		for (const label of delta.providerLabels ?? []) cur.subscriptionProviders.add(label);
	} else if (delta.billing === "cli") {
		cur.cliCalls += 1;
		for (const label of delta.providerLabels ?? []) cur.cliProviders.add(label);
	} else {
		cur.unpricedCalls += 1;
	}
}
function applyUnflushedDelta(usage: TodayBackgroundUsage): TodayBackgroundUsage {
	const extra = unflushedDeltas().get(usage.day);
	if (!extra) return usage;
	return {
		...usage,
		calls: usage.calls + extra.calls,
		knownApiUsd: Math.round((usage.knownApiUsd + extra.knownApiUsd) * 1e8) / 1e8,
		unpricedCalls: usage.unpricedCalls + extra.unpricedCalls,
		subscriptionCalls: usage.subscriptionCalls + extra.subscriptionCalls,
		subscriptionProviders: [...new Set([...usage.subscriptionProviders, ...extra.subscriptionProviders])],
		cliCalls: usage.cliCalls + extra.cliCalls,
		cliProviders: [...new Set([...usage.cliProviders, ...extra.cliProviders])],
	};
}

function readUsageStateSafe(): StoredBackgroundUsageState {
	try {
		return withAppReadTransaction((db) => readBackgroundUsageState(db));
	} catch {
		return { version: 1, entries: [], daily: {} };
	}
}

function readUsageStateStrict(role: string): StoredBackgroundUsageState {
	try {
		return withAppReadTransaction((db) => readBackgroundUsageStateStrict(db));
	} catch {
		throw new BackgroundPolicyBlockedError(
			"ledger_unavailable",
			role,
			"Could not read the background usage ledger to verify daily limits; blocking background dispatch.",
		);
	}
}

export function summarizeBackgroundUsageEntry(
	entry: Pick<
		BackgroundUsageLedgerEntry,
		"model" | "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "cacheWrite1hTokens"
	>,
): BackgroundEntryBillingDelta {
	const price = entryPrice(entry);
	const billing = classifyModelBilling(entry.model, price !== null);
	const providerLabels =
		billing === "subscription"
			? subscriptionLabels([entry.model])
			: billing === "cli"
				? [cliLabelFor(entry.model)]
				: undefined;
	return {
		knownApiUsd: billing === "api" && price !== null ? price : 0,
		billing,
		providerLabels,
	};
}

function entryPrice(
	entry: Pick<
		BackgroundUsageLedgerEntry,
		"model" | "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "cacheWrite1hTokens"
	>,
): number | null {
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

function cliLabelFor(modelId: string): string {
	const provider = modelId.includes(":") ? modelId.slice(0, modelId.indexOf(":")) : modelId;
	return provider === CLAUDE_CODE_PROVIDER ? "Claude Code" : "Antigravity";
}

export function recordBackgroundUsage(
	entry: Omit<BackgroundUsageLedgerEntry, "id" | "at" | "day"> & { at?: string },
): void {
	const at = entry.at ?? new Date().toISOString();
	const full: BackgroundUsageLedgerEntry = {
		...entry,
		id: randomUUID(),
		at,
		day: localCalendarDay(new Date(at)),
	};
	const delta = summarizeBackgroundUsageEntry(full);
	try {
		withAppTransaction((db) => appendBackgroundUsageEntry(db, full, delta, summarizeBackgroundUsageEntry));
	} catch {
		// Retain admitted call & USD spend in-memory so transient SQLite write errors never open a quota hole.
		recordUnflushedDelta(full.day, delta);
	}
}

function foldTodayFromState(state: StoredBackgroundUsageState, day: string): TodayBackgroundUsage {
	const entries = state.entries.filter((e) => e.day === day);
	let entryCalls = 0;
	let entryKnownApiUsd = 0;
	let entryUnpricedCalls = 0;
	let entrySubscriptionCalls = 0;
	const entrySubProviders = new Set<string>();
	let entryCliCalls = 0;
	const entryCliProviders = new Set<string>();

	for (const entry of entries) {
		entryCalls += 1;
		const price = entryPrice(entry);
		const billing = classifyModelBilling(entry.model, price !== null);
		if (billing === "api" && price !== null) {
			entryKnownApiUsd = Math.round((entryKnownApiUsd + price) * 1e8) / 1e8;
		} else if (billing === "subscription") {
			entrySubscriptionCalls += 1;
			for (const label of subscriptionLabels([entry.model])) entrySubProviders.add(label);
		} else if (billing === "cli") {
			entryCliCalls += 1;
			entryCliProviders.add(cliLabelFor(entry.model));
		} else {
			entryUnpricedCalls += 1;
		}
	}

	const durable = state.daily[day];
	if (durable) {
		const retainedIdSet = new Set(entries.map((e) => e.id));
		const distinctIds = new Set(retainedIdSet);
		let evictedOnlyUsd = 0;
		let evictedOnlySub = 0;
		let evictedOnlyCli = 0;
		let evictedOnlyUnpriced = 0;
		if (durable.evicted) {
			for (const [id, summary] of Object.entries(durable.evicted)) {
				distinctIds.add(id);
				if (retainedIdSet.has(id)) continue;
				if (summary.billing === "api" && summary.knownApiUsd && summary.knownApiUsd > 0) {
					evictedOnlyUsd = Math.round((evictedOnlyUsd + summary.knownApiUsd) * 1e8) / 1e8;
				} else if (summary.billing === "subscription") {
					evictedOnlySub += 1;
				} else if (summary.billing === "cli") {
					evictedOnlyCli += 1;
				} else {
					evictedOnlyUnpriced += 1;
				}
			}
		}
		if (durable.evictedIds) {
			for (const id of durable.evictedIds) distinctIds.add(id);
		}
		const minCalls = Math.max(entryCalls, distinctIds.size);
		const minUsd = Math.round((entryKnownApiUsd + evictedOnlyUsd) * 1e8) / 1e8;
		return applyUnflushedDelta({
			day,
			calls: Math.max(durable.calls, minCalls),
			knownApiUsd: Math.max(durable.knownApiUsd, minUsd),
			unpricedCalls: Math.max(durable.unpricedCalls, entryUnpricedCalls + evictedOnlyUnpriced),
			subscriptionCalls: Math.max(durable.subscriptionCalls, entrySubscriptionCalls + evictedOnlySub),
			subscriptionProviders: [...new Set([...(durable.subscriptionProviders ?? []), ...entrySubProviders])],
			cliCalls: Math.max(durable.cliCalls, entryCliCalls + evictedOnlyCli),
			cliProviders: [...new Set([...(durable.cliProviders ?? []), ...entryCliProviders])],
		});
	}

	return applyUnflushedDelta({
		day,
		calls: entryCalls,
		knownApiUsd: entryKnownApiUsd,
		unpricedCalls: entryUnpricedCalls,
		subscriptionCalls: entrySubscriptionCalls,
		subscriptionProviders: [...entrySubProviders],
		cliCalls: entryCliCalls,
		cliProviders: [...entryCliProviders],
	});
}

export function readTodayBackgroundUsage(now: Date = new Date()): TodayBackgroundUsage {
	const day = localCalendarDay(now);
	return foldTodayFromState(readUsageStateSafe(), day);
}

function readTodayBackgroundUsageStrict(role: string, now: Date = new Date()): TodayBackgroundUsage {
	const day = localCalendarDay(now);
	return foldTodayFromState(readUsageStateStrict(role), day);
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
	const known = callCost({ inputTokens: 1, outputTokens: 1 }, fullId) !== null;
	return classifyModelBilling(fullId, known) === "api";
}

function slotForRole(role: GuardedRoleId, record: UserSettings | null): ModelSlotName {
	if (role === "sessionMetadata" || role === "idleCompaction") return "strong";
	return record?.agent?.models?.[role as BackgroundModelRole]?.slot ?? ROLE_SLOT[role];
}

function defaultRequireVision(role: GuardedRoleId, explicit: boolean | undefined): boolean {
	return explicit ?? (role === "visualMaker" || role === "pdfReader");
}

/** Re-validate policy, task toggle, provider allowlist, credentials, capabilities, and daily limits
 *  (including in-flight pending reservations) at the exact moment of admission / dispatch / retry / fallback. */
export function assertBackgroundDispatchAllowed(
	role: GuardedRoleId,
	spec: ResolvedModelSpec,
	options: { automatic?: boolean; background?: boolean; requireVision?: boolean } = {},
): void {
	const automatic = options.automatic ?? true;
	const background = options.background ?? true;
	const requireVision = defaultRequireVision(role, options.requireVision);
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
		throw new ProviderKeyMissingError(spec.provider, [slotForRole(role, record)]);
	}
	if (background && !subscriptionBackgroundAllowed(spec.provider)) {
		throw new BackgroundPolicyBlockedError(
			"subscription_background_disallowed",
			role,
			`Background tasks are turned off for subscription provider "${spec.provider}".`,
			spec.provider,
		);
	}
	if (requireVision && !specSupportsVision(spec, record)) {
		throw new VisionCapabilityRequiredError(
			(role === "sessionMetadata" || role === "idleCompaction" ? "teacher" : role) as ModelRole,
			`${spec.provider}:${spec.id}`,
		);
	}
	const hasActiveLimit =
		policy?.dailyCallLimit !== undefined && policy.dailyCallLimit !== null
			? true
			: policy?.dailyApiBudgetUsd !== undefined && policy.dailyApiBudgetUsd !== null;
	if (category && policy && hasActiveLimit) {
		const today = readTodayBackgroundUsageStrict(role);
		const effectiveCalls = today.calls + pendingCountForDay(today.day);
		const verdict = evaluateBackgroundLimits(
			{ calls: effectiveCalls, knownApiUsd: today.knownApiUsd },
			policy,
			candidateCountsTowardApiUsd(spec.provider, spec.id),
		);
		if (!verdict.ok) {
			throw new BackgroundPolicyBlockedError(verdict.reason, role, verdict.message, spec.provider);
		}
	}
}

/** Atomically validate and reserve 1 daily call slot (plus priced-API exclusivity when
 *  a daily API USD budget is configured) synchronously before network dispatch. */
function reserveBackgroundDispatch(
	role: GuardedRoleId,
	spec: ResolvedModelSpec,
	options: { automatic?: boolean; background?: boolean; requireVision?: boolean },
): {
	commit: (entry: Omit<BackgroundUsageLedgerEntry, "id" | "at" | "day">) => void;
	release: () => void;
} {
	assertBackgroundDispatchAllowed(role, spec, options);
	const record = stores.settingsStore.readSettings();
	const policy = record?.agent?.backgroundPolicy;
	const budgetActive = policy?.dailyApiBudgetUsd !== undefined && policy.dailyApiBudgetUsd !== null;
	const isPriced = budgetActive && candidateCountsTowardApiUsd(spec.provider, spec.id);
	const day = localCalendarDay();
	if (isPriced && pendingPricedCountForDay(day) > 0) {
		throw new BackgroundPolicyBlockedError(
			"budget_limit",
			role,
			"Another priced background API call is already in flight against the daily API USD budget.",
			spec.provider,
		);
	}
	adjustPendingForDay(day, 1);
	if (isPriced) adjustPendingPricedForDay(day, 1);
	let settled = false;
	const release = () => {
		if (settled) return;
		settled = true;
		adjustPendingForDay(day, -1);
		if (isPriced) adjustPendingPricedForDay(day, -1);
	};
	const commit = (entry: Omit<BackgroundUsageLedgerEntry, "id" | "at" | "day">) => {
		if (settled) return;
		settled = true;
		// Record durably (or into unflushed fallback) BEFORE releasing in-flight reservations
		// so concurrent checks never observe a dip.
		try {
			recordBackgroundUsage(entry);
		} finally {
			adjustPendingForDay(day, -1);
			if (isPriced) adjustPendingPricedForDay(day, -1);
		}
	};
	return { commit, release };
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
 *  candidates that are allowed by provider policy, available, catalog-valid, and capable. */
export function resolveBackgroundCandidateSpecs(
	role: GuardedRoleId,
	options: BackgroundDispatchOptions = {},
): {
	slot: ModelSlotName;
	primary: ResolvedModelSpec | undefined;
	candidates: ResolvedModelSpec[];
	firstError: Error | null;
} {
	const record = stores.settingsStore.readSettings();
	const slot = slotForRole(role, record);
	const primary =
		options.model ??
		(role === "sessionMetadata" || role === "idleCompaction"
			? undefined
			: resolveRoleSpec(role, record));

	const policy = record?.agent?.backgroundPolicy;
	const automatic = options.automatic ?? true;
	const background = options.background ?? true;
	const requireVision = defaultRequireVision(role, options.requireVision);
	const category = roleToBackgroundTaskCategory(role);

	const fallbackEntries: readonly BackgroundFallbackEntry[] =
		role === "sessionMetadata" || role === "idleCompaction" ? [] : (policy?.fallbacks?.[role] ?? []);

	if (!primary && fallbackEntries.length === 0) {
		throw new ModelsNotConfiguredError([slot]);
	}

	// Check task toggle first so disabled automatic tasks fail immediately without trying fallbacks.
	if (category && automatic && !isBackgroundTaskAutoEnabled(role, policy, legacyFlagsFromSettings(record))) {
		throw new BackgroundPolicyBlockedError(
			"task_disabled",
			role,
			`Automatic background execution for "${BACKGROUND_TASK_META[category].label}" is disabled in Settings → AI & Tutor.`,
			primary?.provider,
		);
	}

	const rawList: Array<{ spec: ResolvedModelSpec; isFallback: boolean }> = [];
	if (primary) rawList.push({ spec: primary, isFallback: false });
	for (const f of fallbackEntries) {
		rawList.push({
			spec: {
				provider: f.provider,
				id: f.id,
				thinkingLevel: f.thinkingLevel ?? primary?.thinkingLevel,
			},
			isFallback: true,
		});
	}

	const seen = new Set<string>();
	const candidates: ResolvedModelSpec[] = [];
	let firstError: Error | null = null;
	const hasActiveLimit =
		(policy?.dailyCallLimit !== undefined && policy.dailyCallLimit !== null) ||
		(policy?.dailyApiBudgetUsd !== undefined && policy.dailyApiBudgetUsd !== null);
	const today = category && policy && hasActiveLimit ? readTodayBackgroundUsageStrict(role) : null;
	const effectiveCalls = today ? today.calls + pendingCountForDay(today.day) : 0;

	for (const { spec, isFallback } of rawList) {
		const key = `${spec.provider}:${spec.id}`;
		if (seen.has(key)) continue;
		seen.add(key);

		// Antigravity ACP is a separate managed transport that cannot be swapped in mid-Pi-stream.
		if (isFallback && spec.provider === ANTIGRAVITY_PROVIDER) {
			firstError ??= new BackgroundPolicyBlockedError(
				"provider_blocked",
				role,
				`External CLI provider "${ANTIGRAVITY_PROVIDER}" cannot run as a Pi fallback model.`,
				spec.provider,
			);
			continue;
		}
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
		// Verify model actually exists in the provider catalog / engine factory before admitting
		// so an unavailable or deleted primary model cleanly falls through to valid fallbacks.
		let builtEngine: PiEngine;
		try {
			builtEngine = buildEngineForCandidate(spec, slot, background, options.createEngine);
		} catch (err) {
			firstError ??= err instanceof Error ? err : new Error(String(err));
			continue;
		}
		if (requireVision && !specSupportsVision(spec, record, builtEngine)) {
			firstError ??= new VisionCapabilityRequiredError(
				(role === "sessionMetadata" || role === "idleCompaction" ? "teacher" : role) as ModelRole,
				key,
			);
			continue;
		}
		if (category && policy && today) {
			const verdict = evaluateBackgroundLimits(
				{ calls: effectiveCalls, knownApiUsd: today.knownApiUsd },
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
 *  - Pre-dispatch revalidation + atomic daily call reservation
 *  - Ordered fallback across allowed, catalog-valid, capable models on provider errors
 *  - Durable accounting of ALL admitted calls (including admitted failures & native ACP runs)
 *  - Actual executed model & fallback provenance recorded in SQLite
 */
export function createGuardedBackgroundEngine(
	role: GuardedRoleId,
	options: BackgroundDispatchOptions = {},
): PiEngine {
	const automatic = options.automatic ?? true;
	const background = options.background ?? true;
	const requireVision = defaultRequireVision(role, options.requireVision);
	const { slot, primary, candidates, firstError } = resolveBackgroundCandidateSpecs(role, {
		...options,
		requireVision,
	});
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
	const primaryKey = primary ? `${primary.provider}:${primary.id}` : `${firstSpec.provider}:${firstSpec.id}`;

	const guardedStreamFn: StreamFunction = (_requestedModel, context, streamOptions) => {
		const out = new AssistantMessageEventStream();
		void (async () => {
			const signal = streamOptions?.signal;
			let activeCandidates: ResolvedModelSpec[];
			try {
				const resolved = resolveBackgroundCandidateSpecs(role, { ...options, requireVision });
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
				const livePolicy = stores.settingsStore.readSettings()?.agent?.backgroundPolicy;
				const needsPricedBudgetTurn =
					category !== null &&
					livePolicy?.dailyApiBudgetUsd !== undefined &&
					livePolicy.dailyApiBudgetUsd !== null &&
					candidateCountsTowardApiUsd(candidate.provider, candidate.id);
				let releasePricedTurn: (() => void) | undefined;
				if (needsPricedBudgetTurn) {
					try {
						releasePricedTurn = await acquirePricedBudgetTurn(localCalendarDay(), signal);
					} catch (err) {
						const msg = makeErrorMessage(initialEngine.model, err, Boolean(signal?.aborted));
						out.push({ type: "error", reason: msg.stopReason === "aborted" ? "aborted" : "error", error: msg });
						out.end(msg);
						return;
					}
				}
				try {
					if (signal?.aborted) {
						const msg = makeErrorMessage(initialEngine.model, new Error("Aborted"), true);
						out.push({ type: "error", reason: "aborted", error: msg });
						out.end(msg);
						return;
					}
					let reservation: ReturnType<typeof reserveBackgroundDispatch>;
					try {
						reservation = reserveBackgroundDispatch(role, candidate, {
							automatic,
							background,
							requireVision,
						});
					} catch (err) {
						if (
							err instanceof BackgroundPolicyBlockedError &&
							(err.code === "task_disabled" || err.code === "call_limit" || err.code === "ledger_unavailable")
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
						reservation.release();
						lastFailure = makeErrorMessage(initialEngine.model, err, false);
						continue;
					}

					const bufferedEvents: AssistantMessageEvent[] = [];
					let streamedToCaller = false;
					let terminalMessage: AssistantMessage | undefined;
					let terminalFailed = false;
					let terminalAborted = false;
					let invokedTransport = false;

					try {
						invokedTransport = true;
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
								const actualKey = `${candidateEngine.model.provider}:${candidateEngine.model.id}`;
								if (category && usageWasAdmitted(terminalMessage.usage)) {
									reservation.commit({
										role,
										category,
										model: actualKey,
										automatic,
										outcome: "ok",
										...(actualKey !== primaryKey ? { fallbackFrom: primaryKey } : {}),
										inputTokens: terminalMessage.usage.input,
										outputTokens: terminalMessage.usage.output,
										cacheReadTokens: terminalMessage.usage.cacheRead,
										cacheWriteTokens: terminalMessage.usage.cacheWrite,
										...(terminalMessage.usage.cacheWrite1h !== undefined
											? { cacheWrite1hTokens: terminalMessage.usage.cacheWrite1h }
											: {}),
									});
								} else {
									reservation.release();
								}
								out.push({ ...event, message: terminalMessage });
								out.end(terminalMessage);
								return;
							}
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

					// Account admitted failure/abort attempts so failed primary + fallback accurately counts 2 calls.
					const admittedAttempt =
						invokedTransport && (!terminalMessage || usageWasAdmitted(terminalMessage.usage));
					if (category && admittedAttempt) {
						const actualKey = `${candidateEngine.model.provider}:${candidateEngine.model.id}`;
						reservation.commit({
							role,
							category,
							model: actualKey,
							automatic,
							outcome: terminalAborted ? "aborted" : "error",
							...(actualKey !== primaryKey ? { fallbackFrom: primaryKey } : {}),
							...(terminalMessage
								? {
										inputTokens: terminalMessage.usage.input,
										outputTokens: terminalMessage.usage.output,
										cacheReadTokens: terminalMessage.usage.cacheRead,
										cacheWriteTokens: terminalMessage.usage.cacheWrite,
										...(terminalMessage.usage.cacheWrite1h !== undefined
											? { cacheWrite1hTokens: terminalMessage.usage.cacheWrite1h }
											: {}),
									}
								: {}),
						});
					} else {
						reservation.release();
					}

					if (terminalAborted || signal?.aborted) {
						const msg = terminalMessage ?? makeErrorMessage(candidateEngine.model, new Error("Aborted"), true);
						out.push({ type: "error", reason: "aborted", error: msg });
						out.end(msg);
						return;
					}
					if (streamedToCaller) {
						const msg = terminalMessage ?? makeErrorMessage(candidateEngine.model, new Error("Provider stream interrupted"), false);
						out.push({ type: "error", reason: "error", error: msg });
						out.end(msg);
						return;
					}
					lastFailure = terminalMessage ?? makeErrorMessage(candidateEngine.model, new Error("Provider returned no response"), false);
					if (!terminalFailed) break;
				} finally {
					releasePricedTurn?.();
				}
			}

			const finalError = lastFailure ?? makeErrorMessage(initialEngine.model, new Error("All candidate models failed"), false);
			out.push({ type: "error", reason: "error", error: finalError });
			out.end(finalError);
		})();
		return out;
	};

	Object.defineProperty(guardedStreamFn, WORKER_BEFORE_ADMIT_KEY, {
		value: () => {
			if (initialEngine.model.provider === ANTIGRAVITY_PROVIDER) {
				// Native ACP runs directly against initialEngine.model without mid-stream fallback.
				assertBackgroundDispatchAllowed(
					role,
					{ provider: initialEngine.model.provider, id: initialEngine.model.id },
					{ automatic, background, requireVision },
				);
				return;
			}
			const resolved = resolveBackgroundCandidateSpecs(role, { ...options, requireVision });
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

	if (category) {
		Object.defineProperty(guardedStreamFn, WORKER_RECORD_USAGE_KEY, {
			value: (usage: Usage, actualModel?: string, outcome: "ok" | "error" | "aborted" = "ok") => {
				if (!usageWasAdmitted(usage)) return;
				const modelKey = actualModel ?? `${initialEngine.model.provider}:${initialEngine.model.id}`;
				recordBackgroundUsage({
					role,
					category,
					model: modelKey,
					automatic,
					outcome,
					...(modelKey !== primaryKey ? { fallbackFrom: primaryKey } : {}),
					inputTokens: usage.input,
					outputTokens: usage.output,
					cacheReadTokens: usage.cacheRead,
					cacheWriteTokens: usage.cacheWrite,
					...(usage.cacheWrite1h !== undefined ? { cacheWrite1hTokens: usage.cacheWrite1h } : {}),
				});
			},
		});
	}

	Object.defineProperty(guardedStreamFn, WORKER_RESERVE_NATIVE_KEY, {
		value: () => {
			const spec = { provider: initialEngine.model.provider, id: initialEngine.model.id };
			const reservation = reserveBackgroundDispatch(role, spec, {
				automatic,
				background,
				requireVision,
			});
			return {
				release: () => reservation.release(),
				commit: (outcome: "ok" | "error" | "aborted", usage?: Usage, actualModel?: string) => {
					const modelKey = actualModel ?? `${spec.provider}:${spec.id}`;
					if (!category) {
						reservation.release();
						return;
					}
					reservation.commit({
						role,
						category,
						model: modelKey,
						automatic,
						outcome,
						...(modelKey !== primaryKey ? { fallbackFrom: primaryKey } : {}),
						...(usage
							? {
									inputTokens: usage.input,
									outputTokens: usage.output,
									cacheReadTokens: usage.cacheRead,
									cacheWriteTokens: usage.cacheWrite,
									...(usage.cacheWrite1h !== undefined
										? { cacheWrite1hTokens: usage.cacheWrite1h }
										: {}),
								}
							: {}),
					});
				},
			};
		},
	});

	return {
		model: initialEngine.model,
		level: initialEngine.level,
		streamFn: guardedStreamFn,
	};
}

/** Check if an automatic background role is currently eligible to start (used by lazy schedulers). */
export function isAutomaticBackgroundRoleAllowed(role: GuardedRoleId): boolean {
	try {
		const resolved = resolveBackgroundCandidateSpecs(role, { automatic: true, background: true });
		return resolved.candidates.length > 0;
	} catch {
		return false;
	}
}

/** Gate for automatic session maintenance (metadata titling & idle compaction). */
export function isSessionMaintenanceAllowed(spec: ResolvedModelSpec): boolean {
	try {
		assertBackgroundDispatchAllowed("sessionMetadata", spec, {
			automatic: true,
			background: true,
			requireVision: false,
		});
		return true;
	} catch {
		return false;
	}
}

export function createGuardedSessionMaintenanceEngine(
	kind: "sessionMetadata" | "idleCompaction",
	spec: ResolvedModelSpec,
	options: Pick<BackgroundDispatchOptions, "createEngine"> = {},
): PiEngine {
	return createGuardedBackgroundEngine(kind, {
		automatic: true,
		background: true,
		requireVision: false,
		model: spec,
		createEngine: options.createEngine,
	});
}

/** Check whether a role can still proceed immediately before a queued worker acquires its permit. */
export function assertQueuedBackgroundRoleAllowed(role: GuardedRoleId, modelProvider: string, modelId: string): void {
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
			totalCliProviders.add(cliLabelFor(modelId));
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

	// 1. Saved conversation turns (count each individual model step, not 1 per multi-step turn)
	try {
		for (const meta of stores.chatStore.listChats()) {
			const chat = stores.chatStore.getChat(meta.id);
			if (!chat?.turns?.length) continue;
			for (const turn of chat.turns) {
				for (const step of turn.steps) {
					const stepModel = step.model ?? turn.model;
					foldCall("conversation", stepModel, step, callCost(step, stepModel));
				}
			}
		}
	} catch {
		// Ignore store read error on unbootstrapped profiles.
	}

	// 2. Background usage ledger (C05 recent-entry window; durable daily counts live in state.daily)
	const usageState = readUsageStateSafe();
	const ledger = usageState.entries;
	for (const entry of ledger) {
		foldCall(entry.category, entry.model, entry);
	}
	const durableRecordedCalls = Object.values(usageState.daily).reduce((sum, d) => sum + d.calls, 0);
	const backgroundHistoryTruncated =
		ledger.length >= MAX_BACKGROUND_USAGE_LEDGER_ENTRIES || durableRecordedCalls > ledger.length;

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
				...(entry.outcome ? { outcome: entry.outcome } : {}),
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
		backgroundHistory: {
			includedEntries: ledger.length,
			maxEntries: MAX_BACKGROUND_USAGE_LEDGER_ENTRIES,
			truncated: backgroundHistoryTruncated,
		},
	};
}

export { providerAvailableForBackground };
