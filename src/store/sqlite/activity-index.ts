import type { ActivityIndex } from "../../core/contracts/activity.ts";
import type { ActivityIndexStore } from "../../core/ports.ts";
import { getAppDb, withAppTransaction } from "./db.ts";
import { enqueueNamedSerialWork } from "./queues.ts";

const ACTIVITY_INDEX_KEY = "activity_index";

export function createSqliteActivityIndexStore(dataDir?: string): ActivityIndexStore {
	function readIndex(): ActivityIndex | null {
		const db = getAppDb(dataDir);
		const row = db.prepare("SELECT payload_json FROM kv_state WHERE key = ?").get(ACTIVITY_INDEX_KEY) as
			| { payload_json: string }
			| undefined;
		if (!row) return null;
		try {
			const parsed = JSON.parse(row.payload_json) as Partial<ActivityIndex> | null;
			if (!parsed || parsed.version !== 1 || !parsed.days || !parsed.sessionWatermarks) return null;
			return parsed as ActivityIndex;
		} catch {
			return null;
		}
	}

	function writeIndex(index: ActivityIndex): void {
		withAppTransaction((db) => {
			db.prepare(
				`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
				ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
			).run(ACTIVITY_INDEX_KEY, index.updatedAt || new Date().toISOString(), JSON.stringify(index));
		}, dataDir);
	}

	function clearIndex(): void {
		withAppTransaction((db) => {
			db.prepare("DELETE FROM kv_state WHERE key = ?").run(ACTIVITY_INDEX_KEY);
		}, dataDir);
	}

	return { readIndex, writeIndex, clearIndex };
}

/** Serialize async read-modify-write pipelines against ActivityIndexStore via globalThis. */
export function enqueueSqliteActivityWork<T>(fn: () => Promise<T> | T): Promise<T> {
	return enqueueNamedSerialWork("activity", fn);
}
