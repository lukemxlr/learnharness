import type { MockExamSimulation, MockExamSimulationSummary } from "../../core/contracts/exam-sim.ts";
import { taskHasUnresolvedGoodNotesPages } from "../../core/exams-sim/scoring.ts";
import type { ExamSimStore } from "../../core/ports.ts";
import { getAppDb, withAppTransaction } from "./db.ts";
import { enqueueNamedSerialWork } from "./queues.ts";

const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/;

export function effectiveNeedsReviewCount(sim: MockExamSimulation): number {
	if (!sim.grading) return 0;
	let count = 0;
	for (const task of sim.tasks) {
		const r = sim.grading.taskResults.find((tr) => tr.taskId === task.id);
		if (!r) continue;
		if (r.needsReview || (typeof r.overridePoints !== "number" && taskHasUnresolvedGoodNotesPages(sim, task.id))) {
			count++;
		}
	}
	return count;
}

export function toExamSimulationSummary(sim: MockExamSimulation): MockExamSimulationSummary {
	return {
		id: sim.id,
		title: sim.title,
		subject: sim.subject,
		...(sim.goalId ? { goalId: sim.goalId } : {}),
		status: sim.status,
		taskCount: sim.tasks.length,
		totalPoints: sim.tasks.reduce((sum, t) => sum + (t.maxPoints || 0), 0),
		durationMinutes: sim.durationMinutes,
		scoreRatio: sim.grading ? sim.grading.provisionalRatio : null,
		needsReviewCount: effectiveNeedsReviewCount(sim),
		committedToMemory: Boolean(sim.grading?.committedToMemoryAt),
		createdAt: sim.createdAt,
		updatedAt: sim.updatedAt,
		...(sim.submittedAt ? { submittedAt: sim.submittedAt } : {}),
	};
}

export function createSqliteExamSimStore(dataDir?: string): ExamSimStore {
	function getSimulation(id: string): MockExamSimulation | null {
		if (!SAFE_ID_RE.test(id)) return null;
		const db = getAppDb(dataDir);
		const row = db.prepare("SELECT payload_json FROM exam_simulations WHERE id = ?").get(id) as
			| { payload_json: string }
			| undefined;
		if (!row) return null;
		const parsed = JSON.parse(row.payload_json) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as MockExamSimulation)
			: null;
	}

	function listFullSimulations(): MockExamSimulation[] {
		const db = getAppDb(dataDir);
		const rows = db
			.prepare("SELECT payload_json FROM exam_simulations ORDER BY updated_at DESC, id ASC")
			.all() as Array<{ payload_json: string }>;
		return rows.map((r) => JSON.parse(r.payload_json) as MockExamSimulation);
	}

	function listSimulations(): MockExamSimulationSummary[] {
		const db = getAppDb(dataDir);
		const rows = db
			.prepare("SELECT summary_json FROM exam_simulations ORDER BY updated_at DESC, id ASC")
			.all() as Array<{ summary_json: string }>;
		return rows.map((r) => JSON.parse(r.summary_json) as MockExamSimulationSummary);
	}

	function saveSimulation(sim: MockExamSimulation): MockExamSimulation {
		if (!SAFE_ID_RE.test(sim.id)) throw new Error(`Invalid exam simulation id: ${sim.id}`);
		const summaryJson = JSON.stringify(toExamSimulationSummary(sim));
		const payloadJson = JSON.stringify(sim);
		withAppTransaction((db) => {
			db.prepare(
				`INSERT INTO exam_simulations (
					id, goal_id, status, subject, created_at, updated_at, summary_json, payload_json
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					goal_id = excluded.goal_id,
					status = excluded.status,
					subject = excluded.subject,
					created_at = excluded.created_at,
					updated_at = excluded.updated_at,
					summary_json = excluded.summary_json,
					payload_json = excluded.payload_json`,
			).run(
				sim.id,
				sim.goalId ?? null,
				sim.status,
				sim.subject,
				sim.createdAt,
				sim.updatedAt,
				summaryJson,
				payloadJson,
			);
		}, dataDir);
		return sim;
	}

	function deleteSimulation(id: string): boolean {
		if (!SAFE_ID_RE.test(id)) return false;
		return withAppTransaction((db) => {
			const res = db.prepare("DELETE FROM exam_simulations WHERE id = ?").run(id);
			return Number(res.changes) > 0;
		}, dataDir);
	}

	return { listSimulations, listFullSimulations, getSimulation, saveSimulation, deleteSimulation };
}

/** Serialize async read-modify-write pipelines against ExamSimStore via shared globalThis queue. */
export function enqueueSqliteExamSimWork<T>(fn: () => Promise<T> | T): Promise<T> {
	return enqueueNamedSerialWork("exam-sim", fn);
}
