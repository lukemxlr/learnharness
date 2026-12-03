import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PATHS } from "../../../config.ts";
import { CURRENT_DB_SCHEMA_VERSION, ensureAppDbSchema } from "./schema.ts";

export { CURRENT_DB_SCHEMA_VERSION };

interface AppDbEntry {
	db: DatabaseSync;
	dbPath: string;
	txDepth: number;
	savepointSeq: number;
}

const REGISTRY_KEY = "__lhAppSqliteDbRegistry_v1";

function getRegistry(): Map<string, AppDbEntry> {
	const g = globalThis as Record<string, unknown>;
	let registry = g[REGISTRY_KEY] as Map<string, AppDbEntry> | undefined;
	if (!registry) {
		registry = new Map<string, AppDbEntry>();
		g[REGISTRY_KEY] = registry;
	}
	return registry;
}

function resolveDataDirKey(dataDir?: string): string {
	const resolved = path.resolve(/* turbopackIgnore: true */ dataDir ?? PATHS.data);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function resolveAppDbPath(dataDir?: string): string {
	return path.join(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ dataDir ?? PATHS.data), "learnharness.db");
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
	return (
		value !== null &&
		(typeof value === "object" || typeof value === "function") &&
		typeof (value as { then?: unknown }).then === "function"
	);
}

function getOrOpenEntry(dataDir?: string): AppDbEntry {
	const registry = getRegistry();
	const key = resolveDataDirKey(dataDir);
	const existing = registry.get(key);
	if (existing) return existing;

	const dbPath = resolveAppDbPath(dataDir);
	fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dbPath), { recursive: true });

	const db = new DatabaseSync(dbPath);
	try {
		db.exec("PRAGMA journal_mode = WAL;");
		db.exec("PRAGMA foreign_keys = ON;");
		db.exec("PRAGMA busy_timeout = 5000;");
		db.exec("PRAGMA synchronous = FULL;");
		ensureAppDbSchema(db);
	} catch (err) {
		try {
			db.close();
		} catch {
			/* ignore close error after init failure */
		}
		throw err;
	}

	const entry: AppDbEntry = { db, dbPath, txDepth: 0, savepointSeq: 0 };
	registry.set(key, entry);
	return entry;
}

/**
 * Open (or reuse from the `globalThis` registry) the SQLite database for `dataDir`.
 */
export function getAppDb(dataDir?: string): DatabaseSync {
	return getOrOpenEntry(dataDir).db;
}

/**
 * Run a strictly synchronous callback inside a SQLite transaction.
 *
 * - Outermost call uses `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`.
 * - Nested calls on the same connection use named `SAVEPOINT`s:
 *   - If the outer block catches an inner error, only the inner savepoint rolls back.
 *   - If the error propagates uncaught, the outer `ROLLBACK` reverts the entire transaction.
 * - Async / Promise-returning callbacks are explicitly rejected and rolled back.
 */
export function withAppTransaction<T>(fn: (db: DatabaseSync) => T, dataDir?: string): T {
	if (fn.constructor?.name === "AsyncFunction") {
		throw new TypeError("withAppTransaction requires a synchronous callback; async functions are not supported.");
	}

	const entry = getOrOpenEntry(dataDir);
	const isOuter = entry.txDepth === 0;
	const savepoint = isOuter ? null : `lh_sp_${++entry.savepointSeq}`;

	if (isOuter) {
		entry.db.exec("BEGIN IMMEDIATE;");
	} else {
		entry.db.exec(`SAVEPOINT ${savepoint};`);
	}
	entry.txDepth++;

	try {
		const result = fn(entry.db);
		if (isPromiseLike(result)) {
			// Suppress potential unhandled rejection from an abandoned thenable.
			Promise.resolve(result).catch(() => {});
			throw new TypeError("withAppTransaction requires a synchronous callback; Promise/thenable return values are not supported.");
		}
		if (isOuter) {
			entry.db.exec("COMMIT;");
		} else {
			entry.db.exec(`RELEASE SAVEPOINT ${savepoint};`);
		}
		return result;
	} catch (err) {
		try {
			if (isOuter) {
				entry.db.exec("ROLLBACK;");
			} else {
				entry.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint};`);
			}
		} catch {
			/* ignore rollback error if SQLite already rolled back */
		}
		throw err;
	} finally {
		entry.txDepth--;
		if (entry.txDepth === 0) {
			entry.savepointSeq = 0;
		}
	}
}

/**
 * Checkpoint WAL and close the SQLite handle for `dataDir` so Windows file operations
 * (rename/replace/delete during backup restore) succeed without EBUSY/EPERM.
 */
export function closeAppDb(dataDir?: string): void {
	const registry = getRegistry();
	const key = resolveDataDirKey(dataDir);
	const entry = registry.get(key);
	if (!entry) return;
	registry.delete(key);
	try {
		try {
			entry.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
		} catch {
			/* best-effort checkpoint before close */
		}
	} finally {
		entry.db.close();
	}
}

/** Close all open `learnharness.db` handles tracked in the `globalThis` registry. */
export function closeAllAppDbs(): void {
	const registry = getRegistry();
	for (const [key, entry] of Array.from(registry.entries())) {
		registry.delete(key);
		try {
			try {
				entry.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
			} catch {
				/* best-effort checkpoint before close */
			}
		} finally {
			entry.db.close();
		}
	}
}

/**
 * Produce a consistent standalone single-file snapshot via parameterized `VACUUM INTO ?`.
 */
export function snapshotAppDb(destPath: string, dataDir?: string): void {
	const resolvedDest = path.resolve(/* turbopackIgnore: true */ destPath);
	if (fs.existsSync(/* turbopackIgnore: true */ resolvedDest)) {
		throw new Error(`Snapshot destination already exists: ${resolvedDest}`);
	}
	const entry = getOrOpenEntry(dataDir);
	if (entry.txDepth > 0) {
		throw new Error("Cannot create a database snapshot while a transaction is active.");
	}
	fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(resolvedDest), { recursive: true });
	entry.db.prepare("VACUUM INTO ?").run(resolvedDest);
}

/** Verify SQLite database integrity read-only without mutating the file. */
export function verifyDbIntegrity(dbPath: string): { ok: boolean; details: string[] } {
	const resolvedPath = path.resolve(/* turbopackIgnore: true */ dbPath);
	if (!fs.existsSync(/* turbopackIgnore: true */ resolvedPath)) {
		return { ok: false, details: [`Database file does not exist: ${resolvedPath}`] };
	}
	let db: DatabaseSync | null = null;
	try {
		db = new DatabaseSync(resolvedPath, { readOnly: true });
		const rows = db.prepare("PRAGMA integrity_check").all() as Array<{ integrity_check?: unknown }>;
		const details = rows.map((r) => String(r.integrity_check ?? ""));
		return { ok: details.length === 1 && details[0] === "ok", details };
	} catch (err) {
		return { ok: false, details: [err instanceof Error ? err.message : String(err)] };
	} finally {
		try {
			db?.close();
		} catch {
			/* ignore close error */
		}
	}
}
