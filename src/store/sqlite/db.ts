import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { emit, type ServerEvents, type ServerEventType } from "../../core/events.ts";
import {
	acquireImplicitDbProfileLock,
	assertProfileReady,
	assertProfileWritable,
	isValidExclusiveToken,
	ProfileExclusiveLockError,
	releaseImplicitDbProfileLock,
	resolveCanonicalProfileDir,
} from "./profile-lock.ts";
import { CURRENT_DB_SCHEMA_VERSION, ensureAppDbSchema, readDbSchemaVersion } from "./schema.ts";

export { CURRENT_DB_SCHEMA_VERSION };

type PendingAppEvent = {
	[K in ServerEventType]: { type: K; payload: ServerEvents[K] };
}[ServerEventType];

interface AppDbEntry {
	db: DatabaseSync;
	dataDir: string;
	dbPath: string;
	txDepth: number;
	savepointSeq: number;
	/**
	 * Events raised by store adapters while an outer transaction is open. They are
	 * held here until the outermost COMMIT so a rollback cannot announce writes
	 * that never became durable.
	 */
	pendingEvents: PendingAppEvent[];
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
	return resolveCanonicalProfileDir(dataDir).key;
}

export function resolveAppDbPath(dataDir?: string): string {
	return path.join(/* turbopackIgnore: true */ resolveCanonicalProfileDir(dataDir).dataDir, "learnharness.db");
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
	return (
		value !== null &&
		(typeof value === "object" || typeof value === "function") &&
		typeof (value as { then?: unknown }).then === "function"
	);
}

/**
 * Emit a store event only when the surrounding SQLite transaction (if any) has
 * committed. Outer transactions flush queued events after COMMIT; rollbacks
 * discard the matching suffix of the queue.
 */
export function emitAppDbEvent<K extends ServerEventType>(
	type: K,
	payload: ServerEvents[K],
	dataDir?: string,
): void {
	const entry = getRegistry().get(resolveDataDirKey(dataDir));
	if (entry && entry.txDepth > 0) {
		entry.pendingEvents.push({ type, payload } as PendingAppEvent);
		return;
	}
	emit(type, payload);
}

type PreparedStatement = ReturnType<DatabaseSync["prepare"]>;
type DbScope = {
	active: boolean;
	iterators: Set<ReturnType<PreparedStatement["iterate"]>>;
};

function closeDbScope(scope: DbScope): void {
	scope.active = false;
	// Reset native statements before COMMIT/ROLLBACK. A started RETURNING
	// iterator otherwise keeps the connection busy even after a rollback.
	for (const iterator of scope.iterators) iterator.return?.();
	scope.iterators.clear();
}

/**
 * The handle handed to a transaction callback is only valid while that callback
 * scope is active. A rejected thenable callback may keep the handle or one of its
 * prepared statements alive; every later access fails instead of writing through
 * the shared connection. This is deliberately scoped to the callback, not a
 * permanent process-wide database lock.
 */
function createScopedDb(db: DatabaseSync, scope: DbScope): DatabaseSync {
	const assertActive = (): void => {
		if (!scope.active) {
			throw new Error("SQLite transaction scope has ended; handle and prepared statements are no longer usable.");
		}
	};

	const wrapStatement = <T extends object>(stmt: T): T => {
		return new Proxy(stmt, {
			get(target, prop) {
				if (prop === "db") {
					assertActive();
					return createScopedDb(db, scope);
				}
				const value = Reflect.get(target, prop, target);
				if (typeof value === "function") {
					return (...args: unknown[]) => {
						assertActive();
						const result = (value as (...callArgs: unknown[]) => unknown).apply(target, args);
						if (prop === "iterate") {
							// Iteration executes SQLite lazily: guarding iterate() alone
							// still allows INSERT ... RETURNING after scope rollback.
							const iterator = result as ReturnType<PreparedStatement["iterate"]>;
							scope.iterators.add(iterator);
							const guarded = new Proxy(iterator, {
								get(iter, key) {
									if (key === Symbol.iterator) return () => guarded;
									const member = Reflect.get(iter, key, iter);
									if (typeof member !== "function") return member;
									return (...iterArgs: unknown[]) => {
										assertActive();
										const step = member.apply(iter, iterArgs);
										if (step?.done) scope.iterators.delete(iterator);
										return step;
									};
								},
							});
							return guarded;
						}
						return result;
					};
				}
				assertActive();
				return value;
			},
		});
	};

	return new Proxy(db, {
		get(target, prop) {
			if (prop === "prepare") {
				return (sql: string) => {
					assertActive();
					return wrapStatement(target.prepare(sql));
				};
			}
			if (prop === "createTagStore") {
				return (...args: Parameters<DatabaseSync["createTagStore"]>) => {
					assertActive();
					const tags = target.createTagStore(...args);
					return wrapStatement(tags);
				};
			}
			const value = Reflect.get(target, prop, target);
			if (typeof value === "function") {
				return (...args: unknown[]) => {
					assertActive();
					return (value as (...callArgs: unknown[]) => unknown).apply(target, args);
				};
			}
			assertActive();
			return value;
		},
	}) as DatabaseSync;
}

function flushPendingEvents(entry: AppDbEntry): void {
	if (entry.pendingEvents.length === 0) return;
	const events = entry.pendingEvents.splice(0, entry.pendingEvents.length);
	for (const event of events) {
		emit(event.type, event.payload as ServerEvents[typeof event.type]);
	}
}

function getOrOpenEntry(dataDir?: string, exclusiveToken?: symbol): AppDbEntry {
	const registry = getRegistry();
	const { dataDir: resolvedDir, key } = resolveCanonicalProfileDir(dataDir);
	// Fail closed before touching disk or returning any cached handle when not bootstrapped,
	// quarantined, shutting down, draining, exclusively locked, or reloading.
	assertProfileReady(resolvedDir, exclusiveToken);
	assertProfileWritable(resolvedDir, exclusiveToken);
	const existing = registry.get(key);
	if (existing) {
		return existing;
	}

	const dbPath = resolveAppDbPath(resolvedDir);
	fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dbPath), { recursive: true });

	acquireImplicitDbProfileLock(resolvedDir, exclusiveToken);
	let db: DatabaseSync | null = null;
	try {
		db = new DatabaseSync(dbPath);
		// Refuse a future-schema database BEFORE any journal-mode switch: WAL is a
		// persistent file-format change and would mutate a profile this build does
		// not understand.
		const currentSchemaVersion = readDbSchemaVersion(db);
		if (currentSchemaVersion > CURRENT_DB_SCHEMA_VERSION) {
			throw new Error(
				`learnharness.db uses newer schema version ${currentSchemaVersion} (this build supports up to ${CURRENT_DB_SCHEMA_VERSION}). Refusing to open to avoid data corruption.`,
			);
		}
		db.exec("PRAGMA journal_mode = WAL;");
		db.exec("PRAGMA foreign_keys = ON;");
		db.exec("PRAGMA busy_timeout = 5000;");
		db.exec("PRAGMA synchronous = FULL;");
		ensureAppDbSchema(db);
	} catch (err) {
		if (db) {
			try {
				db.close();
			} catch {
				/* ignore close error after init failure */
			}
		}
		releaseImplicitDbProfileLock(resolvedDir);
		throw err;
	}

	const entry: AppDbEntry = {
		db,
		dataDir: resolvedDir,
		dbPath,
		txDepth: 0,
		savepointSeq: 0,
		pendingEvents: [],
	};
	registry.set(key, entry);
	return entry;
}

/**
 * Report whether this process currently holds an open `DatabaseSync` handle for `dataDir`
 * without opening one or creating any files.
 */
export function hasOpenAppDb(dataDir?: string): boolean {
	return getRegistry().has(resolveDataDirKey(dataDir));
}

/**
 * Report whether an uncommitted SQLite transaction is currently active on the cached handle
 * for `dataDir` in this process.
 */
export function hasActiveAppTransaction(dataDir?: string): boolean {
	const entry = getRegistry().get(resolveDataDirKey(dataDir));
	return Boolean(entry && entry.txDepth > 0);
}

/**
 * Open (or reuse from the `globalThis` registry) the SQLite database for `dataDir`.
 */
export function getAppDb(dataDir?: string): DatabaseSync {
	return getOrOpenEntry(dataDir).db;
}

/**
 * Controlled bootstrap/maintenance opener that requires a valid active `exclusiveToken`
 * from `withExclusiveProfileLockSync` / `withExclusiveProfileLock`.
 */
export function openAppDbWithToken(dataDir: string, exclusiveToken: symbol): DatabaseSync {
	const { dataDir: resolvedDir } = resolveCanonicalProfileDir(dataDir);
	if (!isValidExclusiveToken(resolvedDir, exclusiveToken)) {
		throw new ProfileExclusiveLockError(
			`Invalid or inactive exclusive token for "${resolvedDir}"; refusing to open database.`,
			resolvedDir,
			"invalid-exclusive-token",
		);
	}
	return getOrOpenEntry(resolvedDir, exclusiveToken).db;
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
	const eventMark = entry.pendingEvents.length;
	const scope: DbScope = { active: true, iterators: new Set() };
	const scopedDb = createScopedDb(entry.db, scope);
	let committed = false;

	if (isOuter) {
		entry.db.exec("BEGIN IMMEDIATE;");
	} else {
		entry.db.exec(`SAVEPOINT ${savepoint};`);
	}
	entry.txDepth++;

	try {
		const result = fn(scopedDb);
		if (isPromiseLike(result)) {
			// Suppress potential unhandled rejection from an abandoned thenable.
			Promise.resolve(result).catch(() => {});
			throw new TypeError("withAppTransaction requires a synchronous callback; Promise/thenable return values are not supported.");
		}
		closeDbScope(scope);
		if (isOuter) {
			entry.db.exec("COMMIT;");
		} else {
			entry.db.exec(`RELEASE SAVEPOINT ${savepoint};`);
		}
		committed = true;
		return result;
	} catch (err) {
		try {
			closeDbScope(scope);
			if (isOuter) {
				entry.db.exec("ROLLBACK;");
				entry.pendingEvents.length = 0;
			} else {
				entry.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint};`);
				entry.pendingEvents.length = eventMark;
			}
		} catch {
			/* ignore rollback error if SQLite already rolled back */
		}
		throw err;
	} finally {
		scope.active = false;
		entry.txDepth--;
		if (entry.txDepth === 0) {
			entry.savepointSeq = 0;
			if (committed) {
				flushPendingEvents(entry);
			} else {
				entry.pendingEvents.length = 0;
			}
		}
	}
}

/**
 * Run a synchronous callback inside a read-only SQLite snapshot.
 *
 * The outermost call uses `BEGIN DEFERRED` (no write lock) so all SELECTs in
 * the callback observe one consistent snapshot even while another connection
 * commits. Nested calls join the surrounding write/read transaction.
 */
export function withAppReadTransaction<T>(fn: (db: DatabaseSync) => T, dataDir?: string): T {
	if (fn.constructor?.name === "AsyncFunction") {
		throw new TypeError("withAppReadTransaction requires a synchronous callback; async functions are not supported.");
	}
	const entry = getOrOpenEntry(dataDir);
	const isOuter = entry.txDepth === 0;
	const scope: DbScope = { active: true, iterators: new Set() };
	if (isOuter) entry.db.exec("BEGIN DEFERRED;");
	try {
		const result = fn(createScopedDb(entry.db, scope));
		if (isPromiseLike(result)) {
			Promise.resolve(result).catch(() => {});
			throw new TypeError("withAppReadTransaction requires a synchronous callback; Promise/thenable return values are not supported.");
		}
		closeDbScope(scope);
		if (isOuter) entry.db.exec("COMMIT;");
		return result;
	} catch (err) {
		closeDbScope(scope);
		if (isOuter) {
			try { entry.db.exec("ROLLBACK;"); }
			catch { /* SQLite may already have rolled back. */ }
		}
		throw err;
	} finally {
		scope.active = false;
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
		try {
			entry.db.close();
		} finally {
			releaseImplicitDbProfileLock(entry.dataDir);
		}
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
			try {
				entry.db.close();
			} finally {
				releaseImplicitDbProfileLock(entry.dataDir);
			}
		}
	}
}

/**
 * Produce a consistent standalone single-file snapshot via parameterized `VACUUM INTO ?`.
 */
export function snapshotAppDb(destPath: string, dataDir?: string, exclusiveToken?: symbol): void {
	const resolvedDest = path.resolve(/* turbopackIgnore: true */ destPath);
	if (fs.existsSync(/* turbopackIgnore: true */ resolvedDest)) {
		throw new Error(`Snapshot destination already exists: ${resolvedDest}`);
	}
	const entry = getOrOpenEntry(dataDir, exclusiveToken);
	if (entry.txDepth > 0) {
		throw new Error("Cannot create a database snapshot while a transaction is active.");
	}
	fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(resolvedDest), { recursive: true });
	// The documented snapshot contract is a TRUNCATE checkpoint followed by
	// VACUUM INTO: copy a compacted standalone DB, not a snapshot that still
	// depends on the source profile's WAL frames.
	const checkpoint = entry.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
	if (!checkpoint || checkpoint.busy !== 0) {
		throw new Error("SQLite snapshot checkpoint blocked (busy); release active readers and retry.");
	}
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
