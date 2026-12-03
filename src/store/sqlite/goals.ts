import type { LearningGoal } from "../../core/contracts/goals.ts";
import type { GoalsStore } from "../../core/ports.ts";
import { getAppDb, withAppTransaction } from "./db.ts";
import { enqueueNamedSerialWork } from "./queues.ts";

const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/;

export function createSqliteGoalsStore(dataDir?: string): GoalsStore {
	function getGoal(id: string): LearningGoal | null {
		if (!SAFE_ID_RE.test(id)) return null;
		const db = getAppDb(dataDir);
		const row = db.prepare("SELECT payload_json FROM goals WHERE id = ?").get(id) as
			| { payload_json: string }
			| undefined;
		if (!row) return null;
		const parsed = JSON.parse(row.payload_json) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as LearningGoal) : null;
	}

	function listGoals(): LearningGoal[] {
		const db = getAppDb(dataDir);
		// Match JSON GoalsStore ordering exactly:
		// 1. Goals with a non-empty examDate first, ordered by examDate ASC (ties broken by id ASC, matching directory order)
		// 2. Goals without examDate (null or "") next, ordered by updatedAt DESC (ties broken by id ASC)
		const rows = db
			.prepare(
				`SELECT payload_json FROM goals
				ORDER BY
					CASE WHEN exam_date IS NOT NULL AND exam_date != '' THEN 0 ELSE 1 END ASC,
					CASE WHEN exam_date IS NOT NULL AND exam_date != '' THEN exam_date ELSE NULL END ASC,
					CASE WHEN exam_date IS NOT NULL AND exam_date != '' THEN id ELSE NULL END ASC,
					updated_at DESC,
					id ASC`,
			)
			.all() as Array<{ payload_json: string }>;
		return rows.map((r) => JSON.parse(r.payload_json) as LearningGoal);
	}

	function saveGoal(goal: LearningGoal): LearningGoal {
		if (!SAFE_ID_RE.test(goal.id)) throw new Error(`Invalid goal id: ${goal.id}`);
		const examDateCol = goal.examDate && goal.examDate.length > 0 ? goal.examDate : null;
		withAppTransaction((db) => {
			db.prepare(
				`INSERT INTO goals (
					id, kind, status, subject, exam_date, updated_at, payload_json
				) VALUES (?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					kind = excluded.kind,
					status = excluded.status,
					subject = excluded.subject,
					exam_date = excluded.exam_date,
					updated_at = excluded.updated_at,
					payload_json = excluded.payload_json`,
			).run(
				goal.id,
				goal.kind,
				goal.status,
				goal.subject,
				examDateCol,
				goal.updatedAt,
				JSON.stringify(goal),
			);
		}, dataDir);
		return goal;
	}

	function deleteGoal(id: string): boolean {
		if (!SAFE_ID_RE.test(id)) return false;
		return withAppTransaction((db) => {
			const res = db.prepare("DELETE FROM goals WHERE id = ?").run(id);
			return Number(res.changes) > 0;
		}, dataDir);
	}

	return { listGoals, getGoal, saveGoal, deleteGoal };
}

/** Serialize async read-modify-write pipelines against GoalsStore via shared globalThis queue. */
export function enqueueSqliteGoalWork<T>(fn: () => Promise<T> | T): Promise<T> {
	return enqueueNamedSerialWork("goals", fn);
}
