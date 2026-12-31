/**
 * C05 · Pure background-task policy, model-fallback chains, favorites, and
 * usage/cost overview contracts. Browser-safe: zero Node imports.
 */

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ModelRole } from "../../config.ts";
import { CUSTOM_PROVIDER } from "./auth-keys.ts";
import { ANTIGRAVITY_PROVIDER } from "./contracts/antigravity.ts";
import { CLAUDE_CODE_PROVIDER } from "./contracts/claude-code.ts";
import { isSubscriptionModel } from "./prices.ts";

/** Categories with real automatic background execution paths controlled by `autoTasks`. */
export const AUTO_BACKGROUND_TASK_CATEGORIES = [
	"extraction",
	"memoryCurator",
	"research",
	"demo",
	"visual",
	"pdf",
	"sessionMaintenance",
] as const;

export type AutoBackgroundTaskCategory = (typeof AUTO_BACKGROUND_TASK_CATEGORIES)[number];

/** All task categories tracked in usage accounting (includes manual study/exam assistants). */
export const BACKGROUND_TASK_CATEGORIES = [
	...AUTO_BACKGROUND_TASK_CATEGORIES,
	"examTools",
] as const;

export type BackgroundTaskCategory = (typeof BACKGROUND_TASK_CATEGORIES)[number];

/** Roles executed through the C05 fallback dispatcher (includes pdfReader; excludes foreground sideQuestion). */
export const CONFIGURABLE_FALLBACK_ROLES = [
	"researcher",
	"demoBuilder",
	"visualMaker",
	"pdfReader",
	"extractor",
	"auditor",
	"memoryCurator",
	"memoryReevaluator",
	"scopeArchitect",
	"examGenerator",
	"examGrader",
] as const;

export type ConfigurableFallbackRole = (typeof CONFIGURABLE_FALLBACK_ROLES)[number];

export const MAX_FAVORITE_MODELS = 24;
export const MAX_ROLE_FALLBACKS = 3;
export const MAX_ALLOWED_PROVIDERS = 64;
export const MAX_BACKGROUND_DAILY_CALLS = 100_000;
export const MAX_BACKGROUND_DAILY_BUDGET_USD = 10_000;

export interface FavoriteModelRef {
	provider: string;
	id: string;
}

export interface BackgroundFallbackEntry {
	provider: string;
	id: string;
	thinkingLevel?: ThinkingLevel;
}

/** Centralized C05 policy for background tasks, provider allowlist, fallbacks,
 *  and daily limits. Absent fields preserve existing profile defaults:
 *  - allowedProviders undefined → all connected providers allowed
 *  - autoTasks[cat] undefined → automatic execution allowed (still gated by legacy toggles)
 *  - dailyCallLimit / dailyApiBudgetUsd null/undefined → unlimited
 */
export interface BackgroundPolicySettings {
	/** Explicit provider allowlist for background execution & fallbacks.
	 *  Undefined = all connected providers allowed; empty array = no provider allowed. */
	allowedProviders?: readonly string[];
	/** Per-category automatic execution switches. Absent key = enabled. */
	autoTasks?: Partial<Record<AutoBackgroundTaskCategory, boolean>>;
	/** Max background model calls per local calendar day (counts API + subscription + CLI, including admitted failures). */
	dailyCallLimit?: number | null;
	/** Max known API USD spend for background tasks per local calendar day.
	 *  Subscription, CLI, and unpriced/local calls never count against USD spend. */
	dailyApiBudgetUsd?: number | null;
	/** Ordered fallback candidates per background role (max 3 per role). */
	fallbacks?: Partial<Record<string, readonly BackgroundFallbackEntry[]>>;
}

export interface BackgroundUsageLedgerEntry {
	id: string;
	at: string;
	day: string;
	role: string;
	category: BackgroundTaskCategory;
	model: string;
	automatic: boolean;
	fallbackFrom?: string;
	outcome?: "ok" | "error" | "aborted";
	inputTokens?: number;
	outputTokens?: number;
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
	cacheWrite1hTokens?: number;
	reasoningTokens?: number;
}

export interface EvictedBackgroundEntrySummary {
	billing: ModelBillingKind;
	knownApiUsd?: number;
}

export interface DailyBackgroundCounter {
	calls: number;
	knownApiUsd: number;
	unpricedCalls: number;
	subscriptionCalls: number;
	cliCalls: number;
	subscriptionProviders?: string[];
	cliProviders?: string[];
	/** Per-ID billing summaries for entries evicted past the 500-entry display window,
	 *  enabling exact & idempotent backup merges even across two truncated ledgers. */
	evicted?: Record<string, EvictedBackgroundEntrySummary>;
	/** Legacy v1 evicted entry IDs preserved for backward-compatible dedup & residual billing. */
	evictedIds?: string[];
}

export type ModelBillingKind = "api" | "subscription" | "cli" | "local_or_unpriced";

export interface BackgroundLimitStatus {
	dailyCallLimit: number | null;
	dailyApiBudgetUsd: number | null;
	callLimitReached: boolean;
	budgetLimitReached: boolean;
}

export interface TaskUsageRow {
	category: BackgroundTaskCategory | "conversation";
	label: string;
	calls: number;
	knownApiUsd: number | null;
	unpricedCalls: number;
	subscriptionCalls: number;
	cliCalls: number;
	inputTokens: number;
	outputTokens: number;
}

export interface ModelUsageRow {
	model: string;
	provider: string;
	id: string;
	billing: ModelBillingKind;
	calls: number;
	knownApiUsd: number | null;
	inputTokens: number;
	outputTokens: number;
}

export interface RecentBackgroundRunRow {
	id: string;
	at: string;
	role: string;
	category: BackgroundTaskCategory;
	model: string;
	fallbackFrom?: string;
	outcome?: "ok" | "error" | "aborted";
	automatic: boolean;
	billing: ModelBillingKind;
	knownApiUsd: number | null;
	inputTokens: number;
	outputTokens: number;
}

export interface ModelUsageOverviewResponse {
	today: {
		day: string;
		calls: number;
		knownApiUsd: number;
		unpricedCalls: number;
		subscriptionCalls: number;
		subscriptionProviders: string[];
		cliCalls: number;
		cliProviders: string[];
		limits: BackgroundLimitStatus;
	};
	totals: {
		calls: number;
		knownApiUsd: number;
		unpricedCalls: number;
		subscriptionCalls: number;
		subscriptionProviders: string[];
		cliCalls: number;
		cliProviders: string[];
		inputTokens: number;
		outputTokens: number;
	};
	byTask: TaskUsageRow[];
	byModel: ModelUsageRow[];
	recentRuns: RecentBackgroundRunRow[];
	backgroundHistory: {
		includedEntries: number;
		maxEntries: number;
		truncated: boolean;
	};
}

export const BACKGROUND_TASK_META: Record<
	BackgroundTaskCategory,
	{ label: string; description: string }
> = {
	extraction: {
		label: "Knowledge graph extraction",
		description: "Automatically extract concepts and links after sessions or imports",
	},
	memoryCurator: {
		label: "Learning profile curator",
		description: "Automatically synthesize study patterns and suggestions in the background",
	},
	research: {
		label: "Web research",
		description: "Run background web research sub-agents during sessions",
	},
	demo: {
		label: "Interactive demos",
		description: "Build interactive HTML/JS explanations in the background",
	},
	visual: {
		label: "Visual diagrams",
		description: "Generate SVG diagrams and illustrations in the background",
	},
	pdf: {
		label: "PDF & document reading",
		description: "Inspect uploaded PDFs and slides via background document readers",
	},
	sessionMaintenance: {
		label: "Session titles & idle compaction",
		description: "Automatically infer session titles/topics and summarize long chats while idle",
	},
	examTools: {
		label: "Study plans & exam assistants",
		description: "Manual study-plan architect, practice-exam generator, grader, and re-checker runs",
	},
};

const THINKING_LEVELS: readonly ThinkingLevel[] = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

/** Map every ModelRole to its C05 background task category (null = foreground conversation). */
export function roleToBackgroundTaskCategory(role: ModelRole | string): BackgroundTaskCategory | null {
	switch (role) {
		case "extractor":
		case "auditor":
			return "extraction";
		case "memoryCurator":
			return "memoryCurator";
		case "researcher":
			return "research";
		case "demoBuilder":
			return "demo";
		case "visualMaker":
			return "visual";
		case "pdfReader":
			return "pdf";
		case "sessionMetadata":
		case "idleCompaction":
			return "sessionMaintenance";
		case "memoryReevaluator":
		case "scopeArchitect":
		case "examGenerator":
		case "examGrader":
			return "examTools";
		default:
			return null;
	}
}

export function isAutoBackgroundTaskCategory(value: unknown): value is AutoBackgroundTaskCategory {
	return typeof value === "string" && (AUTO_BACKGROUND_TASK_CATEGORIES as readonly string[]).includes(value);
}

export function isBackgroundTaskCategory(value: unknown): value is BackgroundTaskCategory {
	return typeof value === "string" && (BACKGROUND_TASK_CATEGORIES as readonly string[]).includes(value);
}

export function isProviderAllowedForBackground(
	provider: string,
	policy: BackgroundPolicySettings | undefined,
): boolean {
	if (!policy || policy.allowedProviders === undefined) return true;
	return policy.allowedProviders.includes(provider);
}

export function isBackgroundTaskAutoEnabled(
	role: ModelRole | string,
	policy: BackgroundPolicySettings | undefined,
	legacy?: {
		graphEnabled?: boolean;
		curatorEnabled?: boolean;
		tools?: Record<string, boolean>;
	},
): boolean {
	const category = roleToBackgroundTaskCategory(role);
	if (!category) return true;
	if (isAutoBackgroundTaskCategory(category) && policy?.autoTasks?.[category] === false) return false;
	if (category === "extraction" && legacy?.graphEnabled === false) return false;
	if (category === "memoryCurator" && legacy?.curatorEnabled === false) return false;
	if (
		(category === "research" || category === "demo" || category === "visual" || category === "pdf") &&
		legacy?.tools?.[category] === false
	) {
		return false;
	}
	return true;
}

export function classifyModelBilling(
	modelId: string,
	hasKnownApiPrice: boolean,
): ModelBillingKind {
	const provider = modelId.includes(":") ? modelId.slice(0, modelId.indexOf(":")) : "";
	if (provider === CLAUDE_CODE_PROVIDER || provider === ANTIGRAVITY_PROVIDER) return "cli";
	if (isSubscriptionModel(modelId)) return "subscription";
	if (provider === CUSTOM_PROVIDER.id || !hasKnownApiPrice) return "local_or_unpriced";
	return "api";
}

export function localCalendarDay(now: Date = new Date()): string {
	const year = now.getFullYear();
	const month = String(now.getMonth() + 1).padStart(2, "0");
	const day = String(now.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

export function evaluateBackgroundLimits(
	usageToday: { calls: number; knownApiUsd: number },
	policy: BackgroundPolicySettings | undefined,
	countsTowardApiUsd: boolean,
): { ok: true } | { ok: false; reason: "call_limit" | "budget_limit"; message: string } {
	if (!policy) return { ok: true };
	if (
		typeof policy.dailyCallLimit === "number" &&
		Number.isSafeInteger(policy.dailyCallLimit) &&
		policy.dailyCallLimit > 0 &&
		usageToday.calls >= policy.dailyCallLimit
	) {
		return {
			ok: false,
			reason: "call_limit",
			message: `Daily background task call limit reached (${usageToday.calls}/${policy.dailyCallLimit}). Adjust the limit in Settings → AI & Tutor.`,
		};
	}
	if (
		countsTowardApiUsd &&
		typeof policy.dailyApiBudgetUsd === "number" &&
		Number.isFinite(policy.dailyApiBudgetUsd) &&
		policy.dailyApiBudgetUsd > 0 &&
		usageToday.knownApiUsd >= policy.dailyApiBudgetUsd
	) {
		return {
			ok: false,
			reason: "budget_limit",
			message: `Daily background API budget reached ($${usageToday.knownApiUsd.toFixed(2)}/$${policy.dailyApiBudgetUsd.toFixed(2)}). Adjust the limit in Settings → AI & Tutor.`,
		};
	}
	return { ok: true };
}

/** Lenient read-side sanitizer for models.favorites (clamp/drop invalid entries). */
export function sanitizeFavoriteModels(raw: unknown): FavoriteModelRef[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const seen = new Set<string>();
	const out: FavoriteModelRef[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const rec = item as Record<string, unknown>;
		if (typeof rec.provider !== "string" || typeof rec.id !== "string") continue;
		const provider = rec.provider.trim();
		const id = rec.id.trim();
		if (!provider || !id || provider.length > 80 || id.length > 160) continue;
		const key = `${provider}:${id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ provider, id });
		if (out.length >= MAX_FAVORITE_MODELS) break;
	}
	return out.length ? out : undefined;
}

/** Strict write-side parser for models.favorites. */
export function parseFavoriteModels(
	raw: unknown,
): { ok: true; favorites: FavoriteModelRef[] } | { ok: false; error: string } {
	if (!Array.isArray(raw)) return { ok: false, error: "favorites must be an array of {provider, id}" };
	if (raw.length > MAX_FAVORITE_MODELS) {
		return { ok: false, error: `favorites may contain at most ${MAX_FAVORITE_MODELS} models` };
	}
	const seen = new Set<string>();
	const favorites: FavoriteModelRef[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) {
			return { ok: false, error: "favorites entries must be {provider, id} objects" };
		}
		const rec = item as Record<string, unknown>;
		if (typeof rec.provider !== "string" || typeof rec.id !== "string") {
			return { ok: false, error: "favorites entries must have string provider and id" };
		}
		const provider = rec.provider.trim();
		const id = rec.id.trim();
		if (!provider || !id || provider.length > 80 || id.length > 160) {
			return { ok: false, error: "favorites entries must have non-empty provider and id" };
		}
		const key = `${provider}:${id}`;
		if (!seen.has(key)) {
			seen.add(key);
			favorites.push({ provider, id });
		}
	}
	return { ok: true, favorites };
}

/** Lenient read-side sanitizer for agent.backgroundPolicy. */
export function sanitizeBackgroundPolicy(
	raw: unknown,
	knownRoles: readonly string[] = CONFIGURABLE_FALLBACK_ROLES,
): BackgroundPolicySettings | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	const out: BackgroundPolicySettings = {};

	if (Array.isArray(r.allowedProviders)) {
		const seen = new Set<string>();
		const list: string[] = [];
		for (const item of r.allowedProviders) {
			if (typeof item !== "string") continue;
			const id = item.trim();
			if (!id || id.length > 80 || seen.has(id)) continue;
			seen.add(id);
			list.push(id);
			if (list.length >= MAX_ALLOWED_PROVIDERS) break;
		}
		out.allowedProviders = list;
	}

	if (r.autoTasks && typeof r.autoTasks === "object" && !Array.isArray(r.autoTasks)) {
		const tasks: Partial<Record<AutoBackgroundTaskCategory, boolean>> = {};
		for (const [k, v] of Object.entries(r.autoTasks as Record<string, unknown>)) {
			if (isAutoBackgroundTaskCategory(k) && typeof v === "boolean") tasks[k] = v;
		}
		if (Object.keys(tasks).length) out.autoTasks = tasks;
	}

	if (r.dailyCallLimit === null) {
		out.dailyCallLimit = null;
	} else if (
		typeof r.dailyCallLimit === "number" &&
		Number.isSafeInteger(r.dailyCallLimit) &&
		r.dailyCallLimit > 0 &&
		r.dailyCallLimit <= MAX_BACKGROUND_DAILY_CALLS
	) {
		out.dailyCallLimit = r.dailyCallLimit;
	}

	if (r.dailyApiBudgetUsd === null) {
		out.dailyApiBudgetUsd = null;
	} else if (
		typeof r.dailyApiBudgetUsd === "number" &&
		Number.isFinite(r.dailyApiBudgetUsd) &&
		r.dailyApiBudgetUsd > 0 &&
		r.dailyApiBudgetUsd <= MAX_BACKGROUND_DAILY_BUDGET_USD
	) {
		out.dailyApiBudgetUsd = Math.round(r.dailyApiBudgetUsd * 10000) / 10000;
	}

	if (r.fallbacks && typeof r.fallbacks === "object" && !Array.isArray(r.fallbacks)) {
		const roleSet = new Set(knownRoles);
		const fallbacks: Partial<Record<string, readonly BackgroundFallbackEntry[]>> = {};
		for (const [role, entries] of Object.entries(r.fallbacks as Record<string, unknown>)) {
			if (!roleSet.has(role) || !Array.isArray(entries)) continue;
			const seen = new Set<string>();
			const cleaned: BackgroundFallbackEntry[] = [];
			for (const entry of entries) {
				if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
				const rec = entry as Record<string, unknown>;
				if (typeof rec.provider !== "string" || typeof rec.id !== "string") continue;
				const provider = rec.provider.trim();
				const id = rec.id.trim();
				if (!provider || !id || provider.length > 80 || id.length > 160) continue;
				const key = `${provider}:${id}`;
				if (seen.has(key)) continue;
				seen.add(key);
				const item: BackgroundFallbackEntry = { provider, id };
				if (typeof rec.thinkingLevel === "string" && THINKING_LEVELS.includes(rec.thinkingLevel as ThinkingLevel)) {
					item.thinkingLevel = rec.thinkingLevel as ThinkingLevel;
				}
				cleaned.push(item);
				if (cleaned.length >= MAX_ROLE_FALLBACKS) break;
			}
			if (cleaned.length) fallbacks[role] = cleaned;
		}
		if (Object.keys(fallbacks).length) out.fallbacks = fallbacks;
	}

	return Object.keys(out).length ? out : undefined;
}

/** Strict write-side parser for agent.backgroundPolicy. */
export function parseBackgroundPolicy(
	raw: unknown,
	knownRoles: readonly string[] = CONFIGURABLE_FALLBACK_ROLES,
): { ok: true; policy: BackgroundPolicySettings } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "backgroundPolicy must be an object" };
	}
	const r = raw as Record<string, unknown>;
	const allowedKeys = new Set(["allowedProviders", "autoTasks", "dailyCallLimit", "dailyApiBudgetUsd", "fallbacks"]);
	for (const key of Object.keys(r)) {
		if (!allowedKeys.has(key)) {
			return { ok: false, error: `unknown backgroundPolicy field "${key}"` };
		}
	}
	const policy: BackgroundPolicySettings = {};

	if (r.allowedProviders !== undefined) {
		if (!Array.isArray(r.allowedProviders)) {
			return { ok: false, error: "backgroundPolicy.allowedProviders must be an array of provider ids" };
		}
		if (r.allowedProviders.length > MAX_ALLOWED_PROVIDERS) {
			return { ok: false, error: `backgroundPolicy.allowedProviders may contain at most ${MAX_ALLOWED_PROVIDERS} items` };
		}
		const seen = new Set<string>();
		const list: string[] = [];
		for (const item of r.allowedProviders) {
			if (typeof item !== "string" || !item.trim() || item.trim().length > 80) {
				return { ok: false, error: "backgroundPolicy.allowedProviders entries must be non-empty strings" };
			}
			const id = item.trim();
			if (!seen.has(id)) {
				seen.add(id);
				list.push(id);
			}
		}
		policy.allowedProviders = list;
	}

	if (r.autoTasks !== undefined) {
		if (!r.autoTasks || typeof r.autoTasks !== "object" || Array.isArray(r.autoTasks)) {
			return { ok: false, error: "backgroundPolicy.autoTasks must be an object" };
		}
		const tasks: Partial<Record<AutoBackgroundTaskCategory, boolean>> = {};
		for (const [k, v] of Object.entries(r.autoTasks as Record<string, unknown>)) {
			if (!isAutoBackgroundTaskCategory(k)) {
				return {
					ok: false,
					error: `unknown backgroundPolicy.autoTasks key "${k}" (supported: ${AUTO_BACKGROUND_TASK_CATEGORIES.join(", ")})`,
				};
			}
			if (typeof v !== "boolean") {
				return { ok: false, error: `backgroundPolicy.autoTasks.${k} must be a boolean` };
			}
			tasks[k] = v;
		}
		if (Object.keys(tasks).length) policy.autoTasks = tasks;
	}

	if (r.dailyCallLimit !== undefined) {
		if (r.dailyCallLimit === null) {
			policy.dailyCallLimit = null;
		} else if (
			typeof r.dailyCallLimit !== "number" ||
			!Number.isSafeInteger(r.dailyCallLimit) ||
			r.dailyCallLimit <= 0 ||
			r.dailyCallLimit > MAX_BACKGROUND_DAILY_CALLS
		) {
			return {
				ok: false,
				error: `backgroundPolicy.dailyCallLimit must be a whole number between 1 and ${MAX_BACKGROUND_DAILY_CALLS}, or null`,
			};
		} else {
			policy.dailyCallLimit = r.dailyCallLimit;
		}
	}

	if (r.dailyApiBudgetUsd !== undefined) {
		if (r.dailyApiBudgetUsd === null) {
			policy.dailyApiBudgetUsd = null;
		} else if (
			typeof r.dailyApiBudgetUsd !== "number" ||
			!Number.isFinite(r.dailyApiBudgetUsd) ||
			r.dailyApiBudgetUsd <= 0 ||
			r.dailyApiBudgetUsd > MAX_BACKGROUND_DAILY_BUDGET_USD
		) {
			return {
				ok: false,
				error: `backgroundPolicy.dailyApiBudgetUsd must be a positive number up to ${MAX_BACKGROUND_DAILY_BUDGET_USD}, or null`,
			};
		} else {
			policy.dailyApiBudgetUsd = Math.round(r.dailyApiBudgetUsd * 10000) / 10000;
		}
	}

	if (r.fallbacks !== undefined) {
		if (!r.fallbacks || typeof r.fallbacks !== "object" || Array.isArray(r.fallbacks)) {
			return { ok: false, error: "backgroundPolicy.fallbacks must be an object keyed by background role" };
		}
		const roleSet = new Set(knownRoles);
		const fallbacks: Partial<Record<string, readonly BackgroundFallbackEntry[]>> = {};
		for (const [role, entries] of Object.entries(r.fallbacks as Record<string, unknown>)) {
			if (!roleSet.has(role)) {
				return { ok: false, error: `unknown fallback role "${role}" (supported: ${knownRoles.join(", ")})` };
			}
			if (!Array.isArray(entries)) {
				return { ok: false, error: `backgroundPolicy.fallbacks.${role} must be an array` };
			}
			if (entries.length > MAX_ROLE_FALLBACKS) {
				return { ok: false, error: `backgroundPolicy.fallbacks.${role} may contain at most ${MAX_ROLE_FALLBACKS} entries` };
			}
			const seen = new Set<string>();
			const cleaned: BackgroundFallbackEntry[] = [];
			for (const entry of entries) {
				if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
					return { ok: false, error: `backgroundPolicy.fallbacks.${role} entries must be objects` };
				}
				const rec = entry as Record<string, unknown>;
				if (typeof rec.provider !== "string" || typeof rec.id !== "string") {
					return { ok: false, error: `backgroundPolicy.fallbacks.${role} entries must have string provider and id` };
				}
				const provider = rec.provider.trim();
				const id = rec.id.trim();
				if (!provider || !id || provider.length > 80 || id.length > 160) {
					return { ok: false, error: `backgroundPolicy.fallbacks.${role} entries must have non-empty provider and id` };
				}
				const item: BackgroundFallbackEntry = { provider, id };
				if (rec.thinkingLevel !== undefined) {
					if (typeof rec.thinkingLevel !== "string" || !THINKING_LEVELS.includes(rec.thinkingLevel as ThinkingLevel)) {
						return { ok: false, error: `backgroundPolicy.fallbacks.${role} has invalid thinkingLevel` };
					}
					item.thinkingLevel = rec.thinkingLevel as ThinkingLevel;
				}
				const key = `${provider}:${id}`;
				if (!seen.has(key)) {
					seen.add(key);
					cleaned.push(item);
				}
			}
			if (cleaned.length) fallbacks[role] = cleaned;
		}
		if (Object.keys(fallbacks).length) policy.fallbacks = fallbacks;
	}

	return { ok: true, policy };
}
