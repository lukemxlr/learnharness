import { DAILY_GOAL_KV_KEY, type DailyGoalState } from "../../core/contracts/daily-goal.ts";
import { parseDailyGoalState } from "../../core/daily-goal.ts";
import type { DailyGoalStore } from "../../core/ports.ts";
import { getAppDb, withAppTransaction } from "./db.ts";

export function createSqliteDailyGoalStore(dataDir?: string): DailyGoalStore {
	function readState(): DailyGoalState | null {
		const db = getAppDb(dataDir);
		const row = db.prepare("SELECT payload_json FROM kv_state WHERE key = ?").get(DAILY_GOAL_KV_KEY) as
			| { payload_json: string }
			| undefined;
		if (!row) return null;
		try {
			return parseDailyGoalState(JSON.parse(row.payload_json));
		} catch {
			return null;
		}
	}

	function writeState(state: DailyGoalState): void {
		if (!parseDailyGoalState(state)) throw new Error("Invalid daily goal state");
		withAppTransaction((db) => {
			db.prepare(
				`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
				ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
			).run(DAILY_GOAL_KV_KEY, state.updatedAt, JSON.stringify(state));
		}, dataDir);
	}

	return { readState, writeState };
}
