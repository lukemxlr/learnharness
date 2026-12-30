import type { DatabaseSync } from "node:sqlite";
import {
	isBackgroundTaskCategory,
	type BackgroundUsageLedgerEntry,
} from "../../core/background-policy.ts";

export const BACKGROUND_USAGE_KV_KEY = "background_usage_ledger";
export const MAX_BACKGROUND_USAGE_LEDGER_ENTRIES = 500;

interface StoredLedgerPayload {
	version: 1;
	entries: BackgroundUsageLedgerEntry[];
}

function finiteNonNegative(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function sanitizeBackgroundUsageEntry(raw: unknown): BackgroundUsageLedgerEntry | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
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
		return null;
	}
	const entry: BackgroundUsageLedgerEntry = {
		id: r.id.trim(),
		at: r.at,
		day: r.day,
		role: r.role.trim(),
		category: r.category,
		model: r.model.trim(),
		automatic: r.automatic,
	};
	if (typeof r.fallbackFrom === "string" && r.fallbackFrom.trim()) {
		entry.fallbackFrom = r.fallbackFrom.trim();
	}
	const inputTokens = finiteNonNegative(r.inputTokens);
	const outputTokens = finiteNonNegative(r.outputTokens);
	const cacheReadTokens = finiteNonNegative(r.cacheReadTokens);
	const cacheWriteTokens = finiteNonNegative(r.cacheWriteTokens);
	const cacheWrite1hTokens = finiteNonNegative(r.cacheWrite1hTokens);
	const reasoningTokens = finiteNonNegative(r.reasoningTokens);
	if (inputTokens !== undefined) entry.inputTokens = inputTokens;
	if (outputTokens !== undefined) entry.outputTokens = outputTokens;
	if (cacheReadTokens !== undefined) entry.cacheReadTokens = cacheReadTokens;
	if (cacheWriteTokens !== undefined) entry.cacheWriteTokens = cacheWriteTokens;
	if (cacheWrite1hTokens !== undefined) entry.cacheWrite1hTokens = cacheWrite1hTokens;
	if (reasoningTokens !== undefined) entry.reasoningTokens = reasoningTokens;
	return entry;
}

export function isValidBackgroundUsagePayload(raw: unknown): boolean {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
	const r = raw as Record<string, unknown>;
	if (r.version !== 1 || !Array.isArray(r.entries)) return false;
	return r.entries.every((item) => sanitizeBackgroundUsageEntry(item) !== null);
}

export function readBackgroundUsageLedger(db: DatabaseSync): BackgroundUsageLedgerEntry[] {
	const row = db
		.prepare("SELECT payload_json FROM kv_state WHERE key = ?")
		.get(BACKGROUND_USAGE_KV_KEY) as { payload_json?: string } | undefined;
	if (!row || typeof row.payload_json !== "string") return [];
	try {
		const parsed = JSON.parse(row.payload_json) as { version?: unknown; entries?: unknown };
		if (!Array.isArray(parsed?.entries)) return [];
		const out: BackgroundUsageLedgerEntry[] = [];
		for (const item of parsed.entries) {
			const clean = sanitizeBackgroundUsageEntry(item);
			if (clean) out.push(clean);
		}
		return out.slice(-MAX_BACKGROUND_USAGE_LEDGER_ENTRIES);
	} catch {
		return [];
	}
}

export function writeBackgroundUsageLedger(
	db: DatabaseSync,
	entries: readonly BackgroundUsageLedgerEntry[],
): void {
	const trimmed = entries.slice(-MAX_BACKGROUND_USAGE_LEDGER_ENTRIES);
	const payload: StoredLedgerPayload = { version: 1, entries: trimmed };
	db.prepare(
		`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
	).run(BACKGROUND_USAGE_KV_KEY, new Date().toISOString(), JSON.stringify(payload));
}

export function appendBackgroundUsageEntry(
	db: DatabaseSync,
	entry: BackgroundUsageLedgerEntry,
): void {
	const existing = readBackgroundUsageLedger(db);
	const next = [...existing.filter((e) => e.id !== entry.id), entry];
	writeBackgroundUsageLedger(db, next);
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
