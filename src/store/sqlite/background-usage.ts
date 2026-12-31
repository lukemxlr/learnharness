import type { DatabaseSync } from "node:sqlite";
import {
	isBackgroundTaskCategory,
	type BackgroundUsageLedgerEntry,
	type DailyBackgroundCounter,
	type EvictedBackgroundEntrySummary,
	type ModelBillingKind,
} from "../../core/background-policy.ts";

export const BACKGROUND_USAGE_KV_KEY = "background_usage_ledger";
export const MAX_BACKGROUND_USAGE_LEDGER_ENTRIES = 500;
export const MAX_BACKGROUND_USAGE_DAILY_KEYS = 35;

export interface StoredBackgroundUsageState {
	version: 1;
	entries: BackgroundUsageLedgerEntry[];
	daily: Record<string, DailyBackgroundCounter>;
}

const ENTRY_KEYS = new Set([
	"id",
	"at",
	"day",
	"role",
	"category",
	"model",
	"automatic",
	"fallbackFrom",
	"outcome",
	"inputTokens",
	"outputTokens",
	"cacheReadTokens",
	"cacheWriteTokens",
	"cacheWrite1hTokens",
	"reasoningTokens",
]);

const OPTIONAL_TOKEN_FIELDS = [
	"inputTokens",
	"outputTokens",
	"cacheReadTokens",
	"cacheWriteTokens",
	"cacheWrite1hTokens",
	"reasoningTokens",
] as const;

const DAILY_KEYS = new Set([
	"calls",
	"knownApiUsd",
	"unpricedCalls",
	"subscriptionCalls",
	"cliCalls",
	"subscriptionProviders",
	"cliProviders",
	"evicted",
	"evictedIds",
]);

const BILLING_KINDS = new Set<ModelBillingKind>(["api", "subscription", "cli", "local_or_unpriced"]);

function isStrictEvictedMap(value: unknown): value is Record<string, EvictedBackgroundEntrySummary> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
		if (!id.trim() || !raw || typeof raw !== "object" || Array.isArray(raw)) return false;
		const r = raw as Record<string, unknown>;
		for (const k of Object.keys(r)) {
			if (k !== "billing" && k !== "knownApiUsd") return false;
		}
		if (typeof r.billing !== "string" || !BILLING_KINDS.has(r.billing as ModelBillingKind)) return false;
		if (r.knownApiUsd !== undefined && !isFiniteNonNegative(r.knownApiUsd)) return false;
	}
	return true;
}

function isFiniteNonNegative(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isNonNegativeSafeInt(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === "string" && item.trim().length > 0);
}

/** Strict validator for backup staging: rejects malformed optional token fields or daily counters. */
export function isStrictBackgroundUsageEntry(raw: unknown): raw is BackgroundUsageLedgerEntry {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
	const r = raw as Record<string, unknown>;
	for (const key of Object.keys(r)) {
		if (!ENTRY_KEYS.has(key)) return false;
	}
	if (
		typeof r.id !== "string" ||
		!r.id.trim() ||
		typeof r.at !== "string" ||
		!Number.isFinite(Date.parse(r.at)) ||
		typeof r.day !== "string" ||
		!/^\d{4}-\d{2}-\d{2}$/.test(r.day) ||
		typeof r.role !== "string" ||
		!r.role.trim() ||
		!isBackgroundTaskCategory(r.category) ||
		typeof r.model !== "string" ||
		!r.model.trim() ||
		typeof r.automatic !== "boolean"
	) {
		return false;
	}
	if (r.fallbackFrom !== undefined && (typeof r.fallbackFrom !== "string" || !r.fallbackFrom.trim())) {
		return false;
	}
	if (r.outcome !== undefined && r.outcome !== "ok" && r.outcome !== "error" && r.outcome !== "aborted") {
		return false;
	}
	for (const field of OPTIONAL_TOKEN_FIELDS) {
		if (r[field] !== undefined && !isFiniteNonNegative(r[field])) return false;
	}
	return true;
}

function isStrictDailyCounter(raw: unknown): raw is DailyBackgroundCounter {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
	const r = raw as Record<string, unknown>;
	for (const key of Object.keys(r)) {
		if (!DAILY_KEYS.has(key)) return false;
	}
	if (
		!isNonNegativeSafeInt(r.calls) ||
		!isFiniteNonNegative(r.knownApiUsd) ||
		!isNonNegativeSafeInt(r.unpricedCalls) ||
		!isNonNegativeSafeInt(r.subscriptionCalls) ||
		!isNonNegativeSafeInt(r.cliCalls)
	) {
		return false;
	}
	if (r.calls < r.unpricedCalls + r.subscriptionCalls + r.cliCalls) return false;
	if (r.subscriptionProviders !== undefined && !isStringArray(r.subscriptionProviders)) return false;
	if (r.cliProviders !== undefined && !isStringArray(r.cliProviders)) return false;
	if (r.evicted !== undefined && !isStrictEvictedMap(r.evicted)) return false;
	if (r.evictedIds !== undefined && !isStringArray(r.evictedIds)) return false;
	return true;
}

export function isValidBackgroundUsagePayload(raw: unknown): boolean {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
	const r = raw as Record<string, unknown>;
	for (const key of Object.keys(r)) {
		if (key !== "version" && key !== "entries" && key !== "daily") return false;
	}
	if (r.version !== 1 || !Array.isArray(r.entries)) return false;
	if (!r.entries.every((item) => isStrictBackgroundUsageEntry(item))) return false;
	const retainedIdsByDay = new Map<string, Set<string>>();
	for (const item of r.entries as BackgroundUsageLedgerEntry[]) {
		const set = retainedIdsByDay.get(item.day) ?? new Set<string>();
		set.add(item.id);
		retainedIdsByDay.set(item.day, set);
	}
	if (r.daily !== undefined) {
		if (!r.daily || typeof r.daily !== "object" || Array.isArray(r.daily)) return false;
		for (const [day, counter] of Object.entries(r.daily as Record<string, unknown>)) {
			if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !isStrictDailyCounter(counter)) return false;
			const distinctIds = new Set<string>(retainedIdsByDay.get(day) ?? []);
			if (counter.evicted) {
				for (const id of Object.keys(counter.evicted)) distinctIds.add(id);
			}
			if (counter.evictedIds) {
				for (const id of counter.evictedIds) distinctIds.add(id);
			}
			if (counter.calls < distinctIds.size) return false;
		}
	}
	return true;
}

export function sanitizeBackgroundUsageEntry(raw: unknown): BackgroundUsageLedgerEntry | null {
	return isStrictBackgroundUsageEntry(raw) ? { ...raw } : null;
}

function pruneDailyCounters(
	daily: Record<string, DailyBackgroundCounter>,
): Record<string, DailyBackgroundCounter> {
	const days = Object.keys(daily).sort();
	const kept = days.slice(-MAX_BACKGROUND_USAGE_DAILY_KEYS);
	const out: Record<string, DailyBackgroundCounter> = {};
	for (const day of kept) {
		const c = daily[day];
		if (c) out[day] = c;
	}
	return out;
}

function cloneEvictedMap(
	evicted: Record<string, EvictedBackgroundEntrySummary> | undefined,
): Record<string, EvictedBackgroundEntrySummary> | undefined {
	if (!evicted || Object.keys(evicted).length === 0) return undefined;
	const out: Record<string, EvictedBackgroundEntrySummary> = {};
	for (const [id, summary] of Object.entries(evicted)) {
		out[id] = {
			billing: summary.billing,
			...(summary.knownApiUsd !== undefined && summary.knownApiUsd > 0 ? { knownApiUsd: summary.knownApiUsd } : {}),
		};
	}
	return out;
}

function cloneDailyCounter(counter: DailyBackgroundCounter): DailyBackgroundCounter {
	const evicted = cloneEvictedMap(counter.evicted);
	const legacyEvictedIds = counter.evictedIds
		? [...new Set(counter.evictedIds.filter((id) => typeof id === "string" && id.trim() && !(evicted && Object.prototype.hasOwnProperty.call(evicted, id))))]
		: undefined;
	return {
		calls: counter.calls,
		knownApiUsd: counter.knownApiUsd,
		unpricedCalls: counter.unpricedCalls,
		subscriptionCalls: counter.subscriptionCalls,
		cliCalls: counter.cliCalls,
		...(counter.subscriptionProviders ? { subscriptionProviders: [...counter.subscriptionProviders] } : {}),
		...(counter.cliProviders ? { cliProviders: [...counter.cliProviders] } : {}),
		...(evicted ? { evicted } : {}),
		...(legacyEvictedIds && legacyEvictedIds.length > 0 ? { evictedIds: legacyEvictedIds } : {}),
	};
}

/** Strict reader for quota enforcement: returns empty state ONLY when the ledger row is
 *  genuinely absent; throws on malformed JSON or invalid persisted payload so active quotas fail closed. */
export function readBackgroundUsageStateStrict(db: DatabaseSync): StoredBackgroundUsageState {
	const row = db
		.prepare("SELECT payload_json FROM kv_state WHERE key = ?")
		.get(BACKGROUND_USAGE_KV_KEY) as { payload_json?: unknown } | undefined;
	if (!row) {
		return { version: 1, entries: [], daily: {} };
	}
	if (typeof row.payload_json !== "string") {
		throw new Error("Corrupt background usage ledger payload: non-string JSON");
	}
	const parsed = JSON.parse(row.payload_json) as unknown;
	if (!isValidBackgroundUsagePayload(parsed)) {
		throw new Error("Corrupt background usage ledger payload: schema validation failed");
	}
	const valid = parsed as {
		version: 1;
		entries: BackgroundUsageLedgerEntry[];
		daily?: Record<string, DailyBackgroundCounter>;
	};
	const daily: Record<string, DailyBackgroundCounter> = {};
	if (valid.daily) {
		for (const [day, counter] of Object.entries(valid.daily)) {
			daily[day] = cloneDailyCounter(counter);
		}
	}
	return {
		version: 1,
		entries: valid.entries.map((item) => ({ ...item })).slice(-MAX_BACKGROUND_USAGE_LEDGER_ENTRIES),
		daily: pruneDailyCounters(daily),
	};
}

export function readBackgroundUsageState(db: DatabaseSync): StoredBackgroundUsageState {
	const row = db
		.prepare("SELECT payload_json FROM kv_state WHERE key = ?")
		.get(BACKGROUND_USAGE_KV_KEY) as { payload_json?: string } | undefined;
	if (!row || typeof row.payload_json !== "string") {
		return { version: 1, entries: [], daily: {} };
	}
	try {
		const parsed = JSON.parse(row.payload_json) as { version?: unknown; entries?: unknown; daily?: unknown };
		const entries: BackgroundUsageLedgerEntry[] = [];
		if (Array.isArray(parsed?.entries)) {
			for (const item of parsed.entries) {
				if (isStrictBackgroundUsageEntry(item)) entries.push({ ...item });
			}
		}
		const daily: Record<string, DailyBackgroundCounter> = {};
		if (parsed?.daily && typeof parsed.daily === "object" && !Array.isArray(parsed.daily)) {
			for (const [day, counter] of Object.entries(parsed.daily as Record<string, unknown>)) {
				if (/^\d{4}-\d{2}-\d{2}$/.test(day) && isStrictDailyCounter(counter)) {
					daily[day] = cloneDailyCounter(counter);
				}
			}
		}
		return {
			version: 1,
			entries: entries.slice(-MAX_BACKGROUND_USAGE_LEDGER_ENTRIES),
			daily: pruneDailyCounters(daily),
		};
	} catch {
		return { version: 1, entries: [], daily: {} };
	}
}

export function readBackgroundUsageLedger(db: DatabaseSync): BackgroundUsageLedgerEntry[] {
	return readBackgroundUsageState(db).entries;
}

export function writeBackgroundUsageState(
	db: DatabaseSync,
	state: Pick<StoredBackgroundUsageState, "entries" | "daily">,
): void {
	const payload: StoredBackgroundUsageState = {
		version: 1,
		entries: state.entries.slice(-MAX_BACKGROUND_USAGE_LEDGER_ENTRIES),
		daily: pruneDailyCounters(state.daily),
	};
	db.prepare(
		`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
	).run(BACKGROUND_USAGE_KV_KEY, new Date().toISOString(), JSON.stringify(payload));
}

export function writeBackgroundUsageLedger(
	db: DatabaseSync,
	entries: readonly BackgroundUsageLedgerEntry[],
): void {
	const current = readBackgroundUsageState(db);
	writeBackgroundUsageState(db, { entries: [...entries], daily: current.daily });
}

export function appendBackgroundUsageEntry(
	db: DatabaseSync,
	entry: BackgroundUsageLedgerEntry,
	dailyDelta?: BackgroundEntryBillingDelta,
	summarizeEntry?: (entry: BackgroundUsageLedgerEntry) => BackgroundEntryBillingDelta,
): void {
	const state = readBackgroundUsageStateStrict(db);
	const alreadyRecorded =
		state.entries.some((e) => e.id === entry.id) ||
		Boolean(state.daily[entry.day]?.evicted && Object.prototype.hasOwnProperty.call(state.daily[entry.day]!.evicted, entry.id)) ||
		Boolean(state.daily[entry.day]?.evictedIds?.includes(entry.id));
	const combinedEntries = [...state.entries.filter((e) => e.id !== entry.id), entry];
	const overflowCount = Math.max(0, combinedEntries.length - MAX_BACKGROUND_USAGE_LEDGER_ENTRIES);
	const evictedEntries = overflowCount > 0 ? combinedEntries.slice(0, overflowCount) : [];
	const nextEntries = overflowCount > 0 ? combinedEntries.slice(overflowCount) : combinedEntries;
	const nextDaily: Record<string, DailyBackgroundCounter> = {};
	for (const [day, counter] of Object.entries(state.daily)) {
		nextDaily[day] = cloneDailyCounter(counter);
	}
	// Backfill any legacy day that had retained entries without a durable daily counter
	// so the first append never resets pre-existing same-day usage to 1.
	const ensureDayCounter = (day: string): DailyBackgroundCounter => {
		if (nextDaily[day]) return nextDaily[day]!;
		const legacyDayEntries = state.entries.filter((e) => e.day === day);
		const seeded = legacyDayEntries.length
			? sumEntriesDelta(legacyDayEntries, summarizeEntry)
			: emptyDailyCounter();
		nextDaily[day] = seeded;
		return seeded;
	};
	if (!alreadyRecorded && dailyDelta) {
		const prev = ensureDayCounter(entry.day);
		const updated: DailyBackgroundCounter = {
			calls: prev.calls + 1,
			knownApiUsd:
				dailyDelta.billing === "api" && dailyDelta.knownApiUsd > 0
					? Math.round((prev.knownApiUsd + dailyDelta.knownApiUsd) * 1e8) / 1e8
					: prev.knownApiUsd,
			unpricedCalls: prev.unpricedCalls + (dailyDelta.billing === "local_or_unpriced" ? 1 : 0),
			subscriptionCalls: prev.subscriptionCalls + (dailyDelta.billing === "subscription" ? 1 : 0),
			cliCalls: prev.cliCalls + (dailyDelta.billing === "cli" ? 1 : 0),
		};
		if (dailyDelta.billing === "subscription") {
			const labels = [...new Set([...(prev.subscriptionProviders ?? []), ...(dailyDelta.providerLabels ?? [])])];
			if (labels.length) updated.subscriptionProviders = labels;
		} else if (prev.subscriptionProviders?.length) {
			updated.subscriptionProviders = [...prev.subscriptionProviders];
		}
		if (dailyDelta.billing === "cli") {
			const labels = [...new Set([...(prev.cliProviders ?? []), ...(dailyDelta.providerLabels ?? [])])];
			if (labels.length) updated.cliProviders = labels;
		} else if (prev.cliProviders?.length) {
			updated.cliProviders = [...prev.cliProviders];
		}
		const prevEvicted = cloneEvictedMap(prev.evicted);
		if (prevEvicted) updated.evicted = prevEvicted;
		if (prev.evictedIds?.length) updated.evictedIds = [...prev.evictedIds];
		nextDaily[entry.day] = updated;
	}
	for (const evicted of evictedEntries) {
		const counter = ensureDayCounter(evicted.day);
		const summaryDelta = summarizeEntry?.(evicted);
		const summary: EvictedBackgroundEntrySummary = summaryDelta
			? {
					billing: summaryDelta.billing,
					...(summaryDelta.billing === "api" && summaryDelta.knownApiUsd > 0
						? { knownApiUsd: summaryDelta.knownApiUsd }
						: {}),
				}
			: { billing: "local_or_unpriced" };
		counter.evicted = { ...(counter.evicted ?? {}), [evicted.id]: summary };
	}
	writeBackgroundUsageState(db, { entries: nextEntries, daily: nextDaily });
}

export function mergeBackgroundUsageLedgers(
	local: readonly BackgroundUsageLedgerEntry[],
	incoming: readonly BackgroundUsageLedgerEntry[],
): BackgroundUsageLedgerEntry[] {
	const byId = new Map<string, BackgroundUsageLedgerEntry>();
	for (const entry of local) byId.set(entry.id, entry);
	for (const entry of incoming) {
		if (!byId.has(entry.id)) byId.set(entry.id, entry);
	}
	return [...byId.values()]
		.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id))
		.slice(-MAX_BACKGROUND_USAGE_LEDGER_ENTRIES);
}

export interface BackgroundEntryBillingDelta {
	knownApiUsd: number;
	billing: "api" | "subscription" | "cli" | "local_or_unpriced";
	providerLabels?: readonly string[];
}

function emptyDailyCounter(): DailyBackgroundCounter {
	return {
		calls: 0,
		knownApiUsd: 0,
		unpricedCalls: 0,
		subscriptionCalls: 0,
		cliCalls: 0,
	};
}

function sumEntriesDelta(
	entries: readonly BackgroundUsageLedgerEntry[],
	summarizeEntry?: (entry: BackgroundUsageLedgerEntry) => BackgroundEntryBillingDelta,
): DailyBackgroundCounter {
	const out = emptyDailyCounter();
	const subProviders = new Set<string>();
	const cliProviders = new Set<string>();
	for (const entry of entries) {
		out.calls += 1;
		const delta = summarizeEntry?.(entry);
		if (!delta) {
			out.unpricedCalls += 1;
			continue;
		}
		if (delta.billing === "api" && delta.knownApiUsd > 0) {
			out.knownApiUsd = Math.round((out.knownApiUsd + delta.knownApiUsd) * 1e8) / 1e8;
		} else if (delta.billing === "subscription") {
			out.subscriptionCalls += 1;
			for (const label of delta.providerLabels ?? []) subProviders.add(label);
		} else if (delta.billing === "cli") {
			out.cliCalls += 1;
			for (const label of delta.providerLabels ?? []) cliProviders.add(label);
		} else {
			out.unpricedCalls += 1;
		}
	}
	if (subProviders.size) out.subscriptionProviders = [...subProviders];
	if (cliProviders.size) out.cliProviders = [...cliProviders];
	return out;
}

function addEvictedSummariesDelta(
	base: DailyBackgroundCounter,
	evicted: Record<string, EvictedBackgroundEntrySummary> | undefined,
	knownIds: ReadonlySet<string>,
): DailyBackgroundCounter {
	if (!evicted) return base;
	const out: DailyBackgroundCounter = { ...base };
	for (const [id, summary] of Object.entries(evicted)) {
		if (knownIds.has(id)) continue;
		out.calls += 1;
		if (summary.billing === "api" && summary.knownApiUsd && summary.knownApiUsd > 0) {
			out.knownApiUsd = Math.round((out.knownApiUsd + summary.knownApiUsd) * 1e8) / 1e8;
		} else if (summary.billing === "subscription") {
			out.subscriptionCalls += 1;
		} else if (summary.billing === "cli") {
			out.cliCalls += 1;
		} else {
			out.unpricedCalls += 1;
		}
	}
	return out;
}

function buildRichSummaryMap(
	retainedEntries: readonly BackgroundUsageLedgerEntry[],
	evicted: Record<string, EvictedBackgroundEntrySummary> | undefined,
	summarizeEntry?: (entry: BackgroundUsageLedgerEntry) => BackgroundEntryBillingDelta,
): Map<string, EvictedBackgroundEntrySummary> {
	const map = new Map<string, EvictedBackgroundEntrySummary>();
	if (evicted) {
		for (const [id, summary] of Object.entries(evicted)) {
			map.set(id, summary);
		}
	}
	for (const entry of retainedEntries) {
		if (map.has(entry.id)) continue;
		const delta = summarizeEntry?.(entry);
		map.set(
			entry.id,
			delta
				? {
						billing: delta.billing,
						...(delta.billing === "api" && delta.knownApiUsd > 0 ? { knownApiUsd: delta.knownApiUsd } : {}),
					}
				: { billing: "local_or_unpriced" },
		);
	}
	return map;
}

function addLegacyEvictedResidualDelta(
	base: DailyBackgroundCounter,
	sourceCounter: DailyBackgroundCounter,
	sourceRetainedEntries: readonly BackgroundUsageLedgerEntry[],
	knownIds: ReadonlySet<string>,
	peerRichSummaries: ReadonlyMap<string, EvictedBackgroundEntrySummary>,
	deducedOut?: Record<string, EvictedBackgroundEntrySummary>,
	summarizeEntry?: (entry: BackgroundUsageLedgerEntry) => BackgroundEntryBillingDelta,
): DailyBackgroundCounter {
	const legacyIds = sourceCounter.evictedIds ?? [];
	if (legacyIds.length === 0) return base;

	const newLegacyIds: string[] = [];
	const overlappingRich: EvictedBackgroundEntrySummary[] = [];
	let overlappingUnknownCount = 0;
	for (const id of legacyIds) {
		if (!knownIds.has(id)) {
			newLegacyIds.push(id);
		} else {
			const peerSummary = peerRichSummaries.get(id);
			if (peerSummary) overlappingRich.push(peerSummary);
			else overlappingUnknownCount += 1;
		}
	}
	const newLegacyCount = newLegacyIds.length;
	if (newLegacyCount === 0) return base;

	// Compute the exact residual billing of sourceCounter not already explained by
	// its retained entries and rich evicted summaries, then subtract any overlapping
	// legacy IDs whose exact billing is known from the peer's rich summaries.
	const explainedByRetained = sumEntriesDelta(sourceRetainedEntries, summarizeEntry);
	const explainedTotal = addEvictedSummariesDelta(explainedByRetained, sourceCounter.evicted, new Set());
	let residualCalls = Math.max(legacyIds.length, sourceCounter.calls - explainedTotal.calls);
	let residualUsd = Math.max(0, Math.round((sourceCounter.knownApiUsd - explainedTotal.knownApiUsd) * 1e8) / 1e8);
	let residualSub = Math.max(0, sourceCounter.subscriptionCalls - explainedTotal.subscriptionCalls);
	let residualCli = Math.max(0, sourceCounter.cliCalls - explainedTotal.cliCalls);
	let residualUnpriced = Math.max(0, sourceCounter.unpricedCalls - explainedTotal.unpricedCalls);

	for (const knownOverlap of overlappingRich) {
		residualCalls = Math.max(0, residualCalls - 1);
		if (knownOverlap.billing === "api" && knownOverlap.knownApiUsd && knownOverlap.knownApiUsd > 0) {
			residualUsd = Math.max(0, Math.round((residualUsd - knownOverlap.knownApiUsd) * 1e8) / 1e8);
		} else if (knownOverlap.billing === "subscription") {
			residualSub = Math.max(0, residualSub - 1);
		} else if (knownOverlap.billing === "cli") {
			residualCli = Math.max(0, residualCli - 1);
		} else {
			residualUnpriced = Math.max(0, residualUnpriced - 1);
		}
	}

	const remainingPoolCalls = Math.max(newLegacyCount + overlappingUnknownCount, residualCalls);
	const allRemainingAreNew = overlappingUnknownCount === 0 && newLegacyCount === remainingPoolCalls;
	const ratio = remainingPoolCalls > 0 ? Math.min(1, newLegacyCount / remainingPoolCalls) : 0;

	let addSub = allRemainingAreNew ? Math.min(newLegacyCount, residualSub) : Math.round(residualSub * ratio);
	let addCli = allRemainingAreNew ? Math.min(newLegacyCount - addSub, residualCli) : Math.round(residualCli * ratio);
	let addUnpriced = allRemainingAreNew
		? Math.min(newLegacyCount - addSub - addCli, residualUnpriced)
		: Math.round(residualUnpriced * ratio);
	// Preserve invariant: addSub + addCli + addUnpriced <= newLegacyCount
	const excess = addSub + addCli + addUnpriced - newLegacyCount;
	if (excess > 0) {
		const trimUnpriced = Math.min(addUnpriced, excess);
		addUnpriced -= trimUnpriced;
		const rem1 = excess - trimUnpriced;
		const trimCli = Math.min(addCli, rem1);
		addCli -= trimCli;
		const rem2 = rem1 - trimCli;
		addSub = Math.max(0, addSub - rem2);
	}
	const addUsd = allRemainingAreNew
		? residualUsd
		: Math.round(residualUsd * ratio * 1e8) / 1e8;

	// When a single new legacy ID accounts for 100% of the remaining residual, promote its
	// exact deduced summary into `evicted` so future merges have full per-ID fidelity too.
	if (deducedOut && allRemainingAreNew && newLegacyCount === 1) {
		const singleId = newLegacyIds[0]!;
		if (!Object.prototype.hasOwnProperty.call(deducedOut, singleId)) {
			deducedOut[singleId] =
				addSub === 1
					? { billing: "subscription" }
					: addCli === 1
						? { billing: "cli" }
						: addUnpriced === 1
							? { billing: "local_or_unpriced" }
							: { billing: "api", ...(addUsd > 0 ? { knownApiUsd: addUsd } : {}) };
		}
	}

	return {
		...base,
		calls: base.calls + newLegacyCount,
		knownApiUsd: Math.round((base.knownApiUsd + addUsd) * 1e8) / 1e8,
		subscriptionCalls: base.subscriptionCalls + addSub,
		cliCalls: base.cliCalls + addCli,
		unpricedCalls: base.unpricedCalls + addUnpriced,
	};
}

function combineCounterAndDelta(
	base: DailyBackgroundCounter,
	delta: DailyBackgroundCounter,
	subProviders: readonly string[],
	cliProviders: readonly string[],
	mergedEvicted: Record<string, EvictedBackgroundEntrySummary>,
	mergedLegacyIds: readonly string[],
): DailyBackgroundCounter {
	const hasEvicted = Object.keys(mergedEvicted).length > 0;
	return {
		calls: base.calls + delta.calls,
		knownApiUsd: Math.round((base.knownApiUsd + delta.knownApiUsd) * 1e8) / 1e8,
		unpricedCalls: base.unpricedCalls + delta.unpricedCalls,
		subscriptionCalls: base.subscriptionCalls + delta.subscriptionCalls,
		cliCalls: base.cliCalls + delta.cliCalls,
		...(subProviders.length ? { subscriptionProviders: [...subProviders] } : {}),
		...(cliProviders.length ? { cliProviders: [...cliProviders] } : {}),
		...(hasEvicted ? { evicted: mergedEvicted } : {}),
		...(mergedLegacyIds.length ? { evictedIds: [...mergedLegacyIds] } : {}),
	};
}

export function mergeBackgroundUsageStates(
	local: Pick<StoredBackgroundUsageState, "entries" | "daily">,
	incoming: Pick<StoredBackgroundUsageState, "entries" | "daily">,
	summarizeEntry?: (entry: BackgroundUsageLedgerEntry) => BackgroundEntryBillingDelta,
): StoredBackgroundUsageState {
	const allById = new Map<string, BackgroundUsageLedgerEntry>();
	for (const entry of local.entries) allById.set(entry.id, entry);
	for (const entry of incoming.entries) {
		if (!allById.has(entry.id)) allById.set(entry.id, entry);
	}
	const sortedAll = [...allById.values()].sort(
		(a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id),
	);
	const overflow = Math.max(0, sortedAll.length - MAX_BACKGROUND_USAGE_LEDGER_ENTRIES);
	const newlyEvicted = overflow > 0 ? sortedAll.slice(0, overflow) : [];
	const entries = overflow > 0 ? sortedAll.slice(overflow) : sortedAll;
	const retainedIds = new Set(entries.map((e) => e.id));

	const evictedByDay = new Map<string, Record<string, EvictedBackgroundEntrySummary>>();
	for (const evicted of newlyEvicted) {
		const map = evictedByDay.get(evicted.day) ?? {};
		const delta = summarizeEntry?.(evicted);
		map[evicted.id] = delta
			? {
					billing: delta.billing,
					...(delta.billing === "api" && delta.knownApiUsd > 0 ? { knownApiUsd: delta.knownApiUsd } : {}),
				}
			: { billing: "local_or_unpriced" };
		evictedByDay.set(evicted.day, map);
	}

	const localByDay = new Map<string, BackgroundUsageLedgerEntry[]>();
	const incomingByDay = new Map<string, BackgroundUsageLedgerEntry[]>();
	for (const entry of local.entries) {
		const list = localByDay.get(entry.day) ?? [];
		list.push(entry);
		localByDay.set(entry.day, list);
	}
	for (const entry of incoming.entries) {
		const list = incomingByDay.get(entry.day) ?? [];
		list.push(entry);
		incomingByDay.set(entry.day, list);
	}

	const daily: Record<string, DailyBackgroundCounter> = {};
	const allDays = new Set([
		...Object.keys(local.daily),
		...Object.keys(incoming.daily),
		...localByDay.keys(),
		...incomingByDay.keys(),
	]);

	for (const day of allDays) {
		const localEntries = localByDay.get(day) ?? [];
		const incomingEntries = incomingByDay.get(day) ?? [];
		const a = local.daily[day]
			? cloneDailyCounter(local.daily[day]!)
			: localEntries.length
				? sumEntriesDelta(localEntries, summarizeEntry)
				: undefined;
		const b = incoming.daily[day]
			? cloneDailyCounter(incoming.daily[day]!)
			: incomingEntries.length
				? sumEntriesDelta(incomingEntries, summarizeEntry)
				: undefined;

		const mergedEvicted: Record<string, EvictedBackgroundEntrySummary> = {
			...(cloneEvictedMap(a?.evicted) ?? {}),
			...(cloneEvictedMap(b?.evicted) ?? {}),
			...(evictedByDay.get(day) ?? {}),
		};
		for (const id of retainedIds) delete mergedEvicted[id];
		const hasMergedEvicted = Object.keys(mergedEvicted).length > 0;
		const mergedLegacySet = new Set<string>([...(a?.evictedIds ?? []), ...(b?.evictedIds ?? [])]);
		for (const id of retainedIds) mergedLegacySet.delete(id);
		for (const id of Object.keys(mergedEvicted)) mergedLegacySet.delete(id);
		const mergedLegacyIds = [...mergedLegacySet];

		if (!a && b) {
			daily[day] = {
				...b,
				...(hasMergedEvicted ? { evicted: mergedEvicted } : {}),
				...(mergedLegacyIds.length ? { evictedIds: mergedLegacyIds } : {}),
			};
			continue;
		}
		if (a && !b) {
			daily[day] = {
				...a,
				...(hasMergedEvicted ? { evicted: mergedEvicted } : {}),
				...(mergedLegacyIds.length ? { evictedIds: mergedLegacyIds } : {}),
			};
			continue;
		}
		if (!a || !b) continue;

		const localKnownIds = new Set<string>([
			...localEntries.map((e) => e.id),
			...Object.keys(a.evicted ?? {}),
			...(a.evictedIds ?? []),
		]);
		const incomingKnownIds = new Set<string>([
			...incomingEntries.map((e) => e.id),
			...Object.keys(b.evicted ?? {}),
			...(b.evictedIds ?? []),
		]);
		const localRichSummaries = buildRichSummaryMap(localEntries, a.evicted, summarizeEntry);
		const incomingRichSummaries = buildRichSummaryMap(incomingEntries, b.evicted, summarizeEntry);

		const uniqueIncoming = addLegacyEvictedResidualDelta(
			addEvictedSummariesDelta(
				sumEntriesDelta(
					incomingEntries.filter((e) => !localKnownIds.has(e.id)),
					summarizeEntry,
				),
				b.evicted,
				localKnownIds,
			),
			b,
			incomingEntries,
			localKnownIds,
			localRichSummaries,
			mergedEvicted,
			summarizeEntry,
		);
		const uniqueLocal = addLegacyEvictedResidualDelta(
			addEvictedSummariesDelta(
				sumEntriesDelta(
					localEntries.filter((e) => !incomingKnownIds.has(e.id)),
					summarizeEntry,
				),
				a.evicted,
				incomingKnownIds,
			),
			a,
			localEntries,
			incomingKnownIds,
			incomingRichSummaries,
			mergedEvicted,
			summarizeEntry,
		);
		for (const id of Object.keys(mergedEvicted)) mergedLegacySet.delete(id);
		const finalMergedLegacyIds = [...mergedLegacySet];
		const subProviders = [
			...new Set([
				...(a.subscriptionProviders ?? []),
				...(b.subscriptionProviders ?? []),
				...(uniqueIncoming.subscriptionProviders ?? []),
				...(uniqueLocal.subscriptionProviders ?? []),
			]),
		];
		const cliProviders = [
			...new Set([
				...(a.cliProviders ?? []),
				...(b.cliProviders ?? []),
				...(uniqueIncoming.cliProviders ?? []),
				...(uniqueLocal.cliProviders ?? []),
			]),
		];

		// Pick one self-consistent candidate total (never mix sub-counters across candidates)
		// so calls >= unpricedCalls + subscriptionCalls + cliCalls always holds algebraically.
		const candFromA = combineCounterAndDelta(a, uniqueIncoming, subProviders, cliProviders, mergedEvicted, finalMergedLegacyIds);
		const candFromB = combineCounterAndDelta(b, uniqueLocal, subProviders, cliProviders, mergedEvicted, finalMergedLegacyIds);
		daily[day] =
			candFromB.calls > candFromA.calls ||
			(candFromB.calls === candFromA.calls && candFromB.knownApiUsd > candFromA.knownApiUsd)
				? candFromB
				: candFromA;
	}
	return { version: 1, entries, daily: pruneDailyCounters(daily) };
}
