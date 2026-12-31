import type { DatabaseSync } from "node:sqlite";
import {
	isBackgroundTaskCategory,
	type BackgroundTaskCategory,
	type BackgroundUsageLedgerEntry,
	type ModelBillingKind,
} from "../../core/background-policy.ts";

export const BACKGROUND_USAGE_TABLE = "background_usage_events";
export const BACKGROUND_USAGE_RETENTION_DAYS = 35;

const BILLING_KINDS = new Set<ModelBillingKind>(["api", "subscription", "cli", "local_or_unpriced"]);
const OUTCOMES = new Set(["ok", "error", "aborted"]);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface BackgroundUsageDaySummary {
	day: string;
	calls: number;
	knownApiUsd: number;
	unpricedCalls: number;
	subscriptionCalls: number;
	subscriptionProviders: string[];
	cliCalls: number;
	cliProviders: string[];
}

export interface BackgroundUsageOverviewAggregate {
	includedEvents: number;
	byTask: Array<{
		category: BackgroundTaskCategory;
		calls: number;
		knownApiUsd: number;
		pricedCalls: number;
		unpricedCalls: number;
		subscriptionCalls: number;
		cliCalls: number;
		inputTokens: number;
		outputTokens: number;
	}>;
	byModel: Array<{
		model: string;
		billing: ModelBillingKind;
		calls: number;
		knownApiUsd: number;
		pricedCalls: number;
		inputTokens: number;
		outputTokens: number;
	}>;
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
	recentRuns: BackgroundUsageLedgerEntry[];
}

function isNonNegativeSafeInt(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isFiniteNonNegative(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isValidCalendarDay(value: unknown): value is string {
	if (typeof value !== "string" || !DAY_RE.test(value)) return false;
	const [y, m, d] = value.split("-").map(Number) as [number, number, number];
	const probe = new Date(Date.UTC(y, m - 1, d));
	return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

function retentionCutoffDay(anchorDay: string): string {
	const [y, m, d] = anchorDay.split("-").map(Number) as [number, number, number];
	const cutoff = new Date(Date.UTC(y, m - 1, d - (BACKGROUND_USAGE_RETENTION_DAYS - 1)));
	const yy = cutoff.getUTCFullYear();
	const mm = String(cutoff.getUTCMonth() + 1).padStart(2, "0");
	const dd = String(cutoff.getUTCDate()).padStart(2, "0");
	return `${yy}-${mm}-${dd}`;
}

export function hasBackgroundUsageTable(db: DatabaseSync): boolean {
	const row = db
		.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
		.get(BACKGROUND_USAGE_TABLE) as { ok?: number } | undefined;
	return row?.ok === 1;
}

/** Strict row validator for both backup staging verification and strict quota reads. */
export function isValidBackgroundUsageEventRow(raw: unknown): boolean {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
	const r = raw as Record<string, unknown>;
	if (
		typeof r.id !== "string" ||
		!r.id.trim() ||
		typeof r.at !== "string" ||
		!Number.isFinite(Date.parse(r.at)) ||
		!isValidCalendarDay(r.day) ||
		typeof r.role !== "string" ||
		!r.role.trim() ||
		!isBackgroundTaskCategory(r.category) ||
		typeof r.model !== "string" ||
		!r.model.trim() ||
		(r.automatic !== 0 && r.automatic !== 1) ||
		typeof r.billing !== "string" ||
		!BILLING_KINDS.has(r.billing as ModelBillingKind) ||
		!isFiniteNonNegative(r.known_api_usd)
	) {
		return false;
	}
	if (r.billing !== "api" && r.known_api_usd !== 0) return false;
	if (r.fallback_from !== null && r.fallback_from !== undefined && (typeof r.fallback_from !== "string" || !r.fallback_from.trim())) {
		return false;
	}
	if (r.outcome !== null && r.outcome !== undefined && (typeof r.outcome !== "string" || !OUTCOMES.has(r.outcome))) {
		return false;
	}
	if (r.provider_label !== null && r.provider_label !== undefined && (typeof r.provider_label !== "string" || !r.provider_label.trim())) {
		return false;
	}
	for (const field of [
		"input_tokens",
		"output_tokens",
		"cache_read_tokens",
		"cache_write_tokens",
		"cache_write_1h_tokens",
		"reasoning_tokens",
	]) {
		const v = r[field];
		if (v !== null && v !== undefined && !isNonNegativeSafeInt(v)) return false;
	}
	return true;
}

function rowToEntry(row: Record<string, unknown>): BackgroundUsageLedgerEntry {
	return {
		id: String(row.id),
		at: String(row.at),
		day: String(row.day),
		role: String(row.role),
		category: row.category as BackgroundTaskCategory,
		model: String(row.model),
		automatic: row.automatic === 1,
		...(typeof row.fallback_from === "string" && row.fallback_from ? { fallbackFrom: row.fallback_from } : {}),
		...(typeof row.outcome === "string" && OUTCOMES.has(row.outcome)
			? { outcome: row.outcome as "ok" | "error" | "aborted" }
			: {}),
		billing: row.billing as ModelBillingKind,
		knownApiUsd: Number(row.known_api_usd ?? 0),
		...(typeof row.provider_label === "string" && row.provider_label ? { providerLabel: row.provider_label } : {}),
		...(typeof row.input_tokens === "number" ? { inputTokens: row.input_tokens } : {}),
		...(typeof row.output_tokens === "number" ? { outputTokens: row.output_tokens } : {}),
		...(typeof row.cache_read_tokens === "number" ? { cacheReadTokens: row.cache_read_tokens } : {}),
		...(typeof row.cache_write_tokens === "number" ? { cacheWriteTokens: row.cache_write_tokens } : {}),
		...(typeof row.cache_write_1h_tokens === "number" ? { cacheWrite1hTokens: row.cache_write_1h_tokens } : {}),
		...(typeof row.reasoning_tokens === "number" ? { reasoningTokens: row.reasoning_tokens } : {}),
	};
}

/** Validate every row in `background_usage_events`; throws with the offending row id if any row is corrupt. */
export function validateBackgroundUsageEventsTable(db: DatabaseSync): void {
	const stmt = db.prepare(`SELECT * FROM ${BACKGROUND_USAGE_TABLE}`);
	for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
		if (!isValidBackgroundUsageEventRow(row)) {
			throw new Error(`Invalid row in ${BACKGROUND_USAGE_TABLE} (id=${String(row?.id ?? "unknown")})`);
		}
	}
}

export function pruneOldBackgroundUsageEvents(db: DatabaseSync, anchorDay?: string): void {
	let latestDay = anchorDay;
	if (!latestDay) {
		const row = db
			.prepare(`SELECT MAX(day) AS maxDay FROM ${BACKGROUND_USAGE_TABLE}`)
			.get() as { maxDay?: unknown } | undefined;
		if (typeof row?.maxDay === "string" && isValidCalendarDay(row.maxDay)) {
			latestDay = row.maxDay;
		}
	}
	if (!latestDay || !isValidCalendarDay(latestDay)) return;
	const cutoff = retentionCutoffDay(latestDay);
	db.prepare(`DELETE FROM ${BACKGROUND_USAGE_TABLE} WHERE day < ?`).run(cutoff);
}

/** Single-row idempotent insert (PRIMARY KEY id guarantees exact deduplication) + 35-day retention pruning. */
export function insertBackgroundUsageEvent(db: DatabaseSync, event: BackgroundUsageLedgerEntry): void {
	const knownApiUsd =
		event.billing === "api" && Number.isFinite(event.knownApiUsd) && event.knownApiUsd > 0
			? Math.round(event.knownApiUsd * 1e8) / 1e8
			: 0;
	db.prepare(
		`INSERT OR IGNORE INTO ${BACKGROUND_USAGE_TABLE} (
			id, at, day, role, category, model, automatic, fallback_from, outcome,
			billing, known_api_usd, provider_label,
			input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
			cache_write_1h_tokens, reasoning_tokens
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		event.id,
		event.at,
		event.day,
		event.role,
		event.category,
		event.model,
		event.automatic ? 1 : 0,
		event.fallbackFrom ?? null,
		event.outcome ?? null,
		event.billing,
		knownApiUsd,
		event.providerLabel ?? null,
		event.inputTokens ?? null,
		event.outputTokens ?? null,
		event.cacheReadTokens ?? null,
		event.cacheWriteTokens ?? null,
		event.cacheWrite1hTokens ?? null,
		event.reasoningTokens ?? null,
	);
	pruneOldBackgroundUsageEvents(db);
}

/** Strict single-day aggregate query for quota enforcement (indexed by `day`).
 *  Throws if the table is missing or any row for `day` violates data integrity. */
export function readBackgroundUsageDaySummaryStrict(
	db: DatabaseSync,
	day: string,
): BackgroundUsageDaySummary {
	const badRow = db
		.prepare(
			`SELECT id FROM ${BACKGROUND_USAGE_TABLE}
			WHERE day = ? AND (
				typeof(id) != 'text' OR length(trim(id)) = 0 OR
				typeof(at) != 'text' OR length(trim(at)) = 0 OR
				typeof(role) != 'text' OR length(trim(role)) = 0 OR
				typeof(model) != 'text' OR length(trim(model)) = 0 OR
				automatic NOT IN (0, 1) OR
				(outcome IS NOT NULL AND outcome NOT IN ('ok', 'error', 'aborted')) OR
				typeof(billing) != 'text' OR billing NOT IN ('api', 'subscription', 'cli', 'local_or_unpriced') OR
				typeof(known_api_usd) NOT IN ('integer', 'real') OR known_api_usd < 0 OR
				(billing != 'api' AND known_api_usd != 0)
			) LIMIT 1`,
		)
		.get(day) as { id?: unknown } | undefined;
	if (badRow) {
		throw new Error(`Corrupt row in ${BACKGROUND_USAGE_TABLE} for day ${day}`);
	}

	const agg = db
		.prepare(
			`SELECT
				COUNT(*) AS calls,
				COALESCE(SUM(CASE WHEN billing = 'api' THEN known_api_usd ELSE 0 END), 0) AS knownApiUsd,
				COALESCE(SUM(CASE WHEN billing = 'local_or_unpriced' THEN 1 ELSE 0 END), 0) AS unpricedCalls,
				COALESCE(SUM(CASE WHEN billing = 'subscription' THEN 1 ELSE 0 END), 0) AS subscriptionCalls,
				COALESCE(SUM(CASE WHEN billing = 'cli' THEN 1 ELSE 0 END), 0) AS cliCalls
			FROM ${BACKGROUND_USAGE_TABLE}
			WHERE day = ?`,
		)
		.get(day) as {
			calls: number;
			knownApiUsd: number;
			unpricedCalls: number;
			subscriptionCalls: number;
			cliCalls: number;
		};

	if (!Number.isSafeInteger(agg.calls) || !Number.isFinite(agg.knownApiUsd) || agg.knownApiUsd < 0) {
		throw new Error(`Invalid aggregate in ${BACKGROUND_USAGE_TABLE} for day ${day}`);
	}

	const labelRows = db
		.prepare(
			`SELECT DISTINCT billing, provider_label FROM ${BACKGROUND_USAGE_TABLE}
			WHERE day = ? AND provider_label IS NOT NULL AND billing IN ('subscription', 'cli')`,
		)
		.all(day) as Array<{ billing: string; provider_label: string }>;

	const subscriptionProviders: string[] = [];
	const cliProviders: string[] = [];
	for (const r of labelRows) {
		if (r.billing === "subscription") subscriptionProviders.push(r.provider_label);
		else if (r.billing === "cli") cliProviders.push(r.provider_label);
	}

	return {
		day,
		calls: agg.calls,
		knownApiUsd: Math.round(agg.knownApiUsd * 1e8) / 1e8,
		unpricedCalls: agg.unpricedCalls,
		subscriptionCalls: agg.subscriptionCalls,
		subscriptionProviders,
		cliCalls: agg.cliCalls,
		cliProviders,
	};
}

/** SQL aggregation over all retained background events (no 500-entry truncation) plus recent runs. */
export function readBackgroundUsageOverviewAggregates(
	db: DatabaseSync,
	recentLimit = 20,
): BackgroundUsageOverviewAggregate {
	const totalsRow = db
		.prepare(
			`SELECT
				COUNT(*) AS calls,
				COALESCE(SUM(CASE WHEN billing = 'api' THEN known_api_usd ELSE 0 END), 0) AS knownApiUsd,
				COALESCE(SUM(CASE WHEN billing = 'local_or_unpriced' THEN 1 ELSE 0 END), 0) AS unpricedCalls,
				COALESCE(SUM(CASE WHEN billing = 'subscription' THEN 1 ELSE 0 END), 0) AS subscriptionCalls,
				COALESCE(SUM(CASE WHEN billing = 'cli' THEN 1 ELSE 0 END), 0) AS cliCalls,
				COALESCE(SUM(COALESCE(input_tokens, 0)), 0) AS inputTokens,
				COALESCE(SUM(COALESCE(output_tokens, 0)), 0) AS outputTokens
			FROM ${BACKGROUND_USAGE_TABLE}`,
		)
		.get() as {
			calls: number;
			knownApiUsd: number;
			unpricedCalls: number;
			subscriptionCalls: number;
			cliCalls: number;
			inputTokens: number;
			outputTokens: number;
		};

	const labelRows = db
		.prepare(
			`SELECT DISTINCT billing, provider_label FROM ${BACKGROUND_USAGE_TABLE}
			WHERE provider_label IS NOT NULL AND billing IN ('subscription', 'cli')`,
		)
		.all() as Array<{ billing: string; provider_label: string }>;
	const subscriptionProviders: string[] = [];
	const cliProviders: string[] = [];
	for (const r of labelRows) {
		if (r.billing === "subscription") subscriptionProviders.push(r.provider_label);
		else if (r.billing === "cli") cliProviders.push(r.provider_label);
	}

	const taskRows = db
		.prepare(
			`SELECT
				category,
				COUNT(*) AS calls,
				COALESCE(SUM(CASE WHEN billing = 'api' THEN known_api_usd ELSE 0 END), 0) AS knownApiUsd,
				COALESCE(SUM(CASE WHEN billing = 'api' THEN 1 ELSE 0 END), 0) AS pricedCalls,
				COALESCE(SUM(CASE WHEN billing = 'local_or_unpriced' THEN 1 ELSE 0 END), 0) AS unpricedCalls,
				COALESCE(SUM(CASE WHEN billing = 'subscription' THEN 1 ELSE 0 END), 0) AS subscriptionCalls,
				COALESCE(SUM(CASE WHEN billing = 'cli' THEN 1 ELSE 0 END), 0) AS cliCalls,
				COALESCE(SUM(COALESCE(input_tokens, 0)), 0) AS inputTokens,
				COALESCE(SUM(COALESCE(output_tokens, 0)), 0) AS outputTokens
			FROM ${BACKGROUND_USAGE_TABLE}
			GROUP BY category`,
		)
		.all() as Array<{
			category: BackgroundTaskCategory;
			calls: number;
			knownApiUsd: number;
			pricedCalls: number;
			unpricedCalls: number;
			subscriptionCalls: number;
			cliCalls: number;
			inputTokens: number;
			outputTokens: number;
		}>;

	const modelRows = db
		.prepare(
			`SELECT
				model,
				billing,
				COUNT(*) AS calls,
				COALESCE(SUM(CASE WHEN billing = 'api' THEN known_api_usd ELSE 0 END), 0) AS knownApiUsd,
				COALESCE(SUM(CASE WHEN billing = 'api' THEN 1 ELSE 0 END), 0) AS pricedCalls,
				COALESCE(SUM(COALESCE(input_tokens, 0)), 0) AS inputTokens,
				COALESCE(SUM(COALESCE(output_tokens, 0)), 0) AS outputTokens
			FROM ${BACKGROUND_USAGE_TABLE}
			GROUP BY model, billing`,
		)
		.all() as Array<{
			model: string;
			billing: ModelBillingKind;
			calls: number;
			knownApiUsd: number;
			pricedCalls: number;
			inputTokens: number;
			outputTokens: number;
		}>;

	const recentRows = db
		.prepare(`SELECT * FROM ${BACKGROUND_USAGE_TABLE} ORDER BY at DESC, id DESC LIMIT ?`)
		.all(recentLimit) as Array<Record<string, unknown>>;

	return {
		includedEvents: totalsRow.calls,
		byTask: taskRows.map((r) => ({
			...r,
			knownApiUsd: Math.round(r.knownApiUsd * 1e8) / 1e8,
		})),
		byModel: modelRows.map((r) => ({
			...r,
			knownApiUsd: Math.round(r.knownApiUsd * 1e8) / 1e8,
		})),
		totals: {
			calls: totalsRow.calls,
			knownApiUsd: Math.round(totalsRow.knownApiUsd * 1e8) / 1e8,
			unpricedCalls: totalsRow.unpricedCalls,
			subscriptionCalls: totalsRow.subscriptionCalls,
			subscriptionProviders,
			cliCalls: totalsRow.cliCalls,
			cliProviders,
			inputTokens: totalsRow.inputTokens,
			outputTokens: totalsRow.outputTokens,
		},
		recentRuns: recentRows.map(rowToEntry),
	};
}

/** Read chronological background usage events (useful for inspection & tests). */
export function readBackgroundUsageEvents(db: DatabaseSync, limit?: number): BackgroundUsageLedgerEntry[] {
	const rows = (
		limit !== undefined
			? db
					.prepare(
						`SELECT * FROM (SELECT * FROM ${BACKGROUND_USAGE_TABLE} ORDER BY at DESC, id DESC LIMIT ?) ORDER BY at ASC, id ASC`,
					)
					.all(limit)
			: db.prepare(`SELECT * FROM ${BACKGROUND_USAGE_TABLE} ORDER BY at ASC, id ASC`).all()
	) as Array<Record<string, unknown>>;
	return rows.map(rowToEntry);
}

/** Exact, idempotent V2 backup merge via PRIMARY KEY (id): zero heuristics, zero residual algebra. */
export function mergeBackgroundUsageEvents(targetDb: DatabaseSync, incomingDb: DatabaseSync): void {
	if (!hasBackgroundUsageTable(incomingDb)) return;
	const insertStmt = targetDb.prepare(
		`INSERT OR IGNORE INTO ${BACKGROUND_USAGE_TABLE} (
			id, at, day, role, category, model, automatic, fallback_from, outcome,
			billing, known_api_usd, provider_label,
			input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
			cache_write_1h_tokens, reasoning_tokens
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const incomingStmt = incomingDb.prepare(`SELECT * FROM ${BACKGROUND_USAGE_TABLE}`);
	for (const row of incomingStmt.iterate() as Iterable<Record<string, unknown>>) {
		if (!isValidBackgroundUsageEventRow(row)) {
			throw new Error(`Invalid row in incoming ${BACKGROUND_USAGE_TABLE} (id=${String(row?.id ?? "unknown")})`);
		}
		insertStmt.run(
			row.id as string,
			row.at as string,
			row.day as string,
			row.role as string,
			row.category as string,
			row.model as string,
			row.automatic as number,
			(row.fallback_from as string | null) ?? null,
			(row.outcome as string | null) ?? null,
			row.billing as string,
			row.known_api_usd as number,
			(row.provider_label as string | null) ?? null,
			(row.input_tokens as number | null) ?? null,
			(row.output_tokens as number | null) ?? null,
			(row.cache_read_tokens as number | null) ?? null,
			(row.cache_write_tokens as number | null) ?? null,
			(row.cache_write_1h_tokens as number | null) ?? null,
			(row.reasoning_tokens as number | null) ?? null,
		);
	}
	pruneOldBackgroundUsageEvents(targetDb);
}
