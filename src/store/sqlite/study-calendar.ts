import { parseStudyCalendarSettings, type StudyCalendarSettings } from "../../core/goals/study-calendar.ts";
import type { StudyCalendarStore } from "../../core/ports.ts";
import { getAppDb, withAppTransaction } from "./db.ts";
import { enqueueNamedSerialWork } from "./queues.ts";

/**
 * The study calendar lives in the generic `kv_state` table of schema v1, so it
 * needs no new table and no schema version bump: full backups copy it with the
 * database, and backup merge/validation know the key (server/backups-v2.ts).
 */
export const STUDY_CALENDAR_KEY = "study_calendar";

export function createSqliteStudyCalendarStore(dataDir?: string): StudyCalendarStore {
	function readCalendar(): StudyCalendarSettings | null {
		const db = getAppDb(dataDir);
		const row = db.prepare("SELECT payload_json FROM kv_state WHERE key = ?").get(STUDY_CALENDAR_KEY) as
			| { payload_json: string }
			| undefined;
		if (!row) return null;
		try {
			const parsed = parseStudyCalendarSettings(JSON.parse(row.payload_json));
			return parsed.ok ? parsed.settings : null;
		} catch {
			return null;
		}
	}

	function writeCalendar(settings: StudyCalendarSettings): void {
		const parsed = parseStudyCalendarSettings(settings);
		if (!parsed.ok) throw new Error(`Invalid study calendar: ${parsed.error}`);
		withAppTransaction((db) => {
			db.prepare(
				`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
				ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
			).run(STUDY_CALENDAR_KEY, parsed.settings.updatedAt, JSON.stringify(parsed.settings));
		}, dataDir);
	}

	return { readCalendar, writeCalendar };
}

/**
 * Serialize read-modify-write of the study calendar (merges, conditional writes).
 * It shares the "goals" queue so backup restore, which drains the canonical
 * profile queues, also waits for calendar writes.
 */
export function enqueueStudyCalendarWork<T>(fn: () => Promise<T> | T): Promise<T> {
	return enqueueNamedSerialWork("goals", fn);
}
