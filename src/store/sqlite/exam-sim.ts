import type { DatabaseSync } from "node:sqlite";
import type { MockExamSimulation, MockExamSimulationSummary } from "../../core/contracts/exam-sim.ts";
import type { ExamSimStore } from "../../core/ports.ts";
import {
	EXAM_SIM_SUMMARY_PROJECTION_META_KEY,
	EXAM_SIM_SUMMARY_PROJECTION_VERSION,
	toExamSimulationSummary,
} from "../exam-sim-summary.ts";
import { getAppDb, withAppTransaction } from "./db.ts";
import { enqueueNamedSerialWork } from "./queues.ts";

export { effectiveNeedsReviewCount, toExamSimulationSummary } from "../exam-sim-summary.ts";

const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/;

function readSummaryProjectionVersion(db: DatabaseSync): number | null {
	const row = db
		.prepare("SELECT value FROM schema_meta WHERE key = ?")
		.get(EXAM_SIM_SUMMARY_PROJECTION_META_KEY) as { value: string } | undefined;
	if (!row) return null;
	const version = Number(row.value);
	return Number.isInteger(version) ? version : null;
}

function writeSummaryProjectionVersion(db: DatabaseSync): void {
	db.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
		EXAM_SIM_SUMMARY_PROJECTION_META_KEY,
		String(EXAM_SIM_SUMMARY_PROJECTION_VERSION),
	);
}

/**
 * Invalidate the whole stored projection at once: every row is recomputed from
 * its authoritative `payload_json` before the version marker advances. This is
 * the formula-change recovery path (per-row summaries are derived cache data).
 */
function rebuildSummaryProjection(db: DatabaseSync): void {
	const rows = db.prepare("SELECT id, payload_json FROM exam_simulations").all() as Array<{
		id: string;
		payload_json: string;
	}>;
	const update = db.prepare("UPDATE exam_simulations SET summary_json = ? WHERE id = ?");
	for (const row of rows) {
		const sim = JSON.parse(row.payload_json) as MockExamSimulation;
		update.run(JSON.stringify(toExamSimulationSummary(sim)), row.id);
	}
	writeSummaryProjectionVersion(db);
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
		const projectionIsCurrent = readSummaryProjectionVersion(db) === EXAM_SIM_SUMMARY_PROJECTION_VERSION;
		if (!projectionIsCurrent) {
			// A formula/version change invalidates every stored summary. Recompute
			// from payload_json inside one write transaction and persist the result
			// so later reads stay on the O(1) summary-only path.
			return withAppTransaction((tx) => {
				rebuildSummaryProjection(tx);
				const rows = tx
					.prepare("SELECT summary_json FROM exam_simulations ORDER BY updated_at DESC, id ASC")
					.all() as Array<{ summary_json: string }>;
				return rows.map((row) => JSON.parse(row.summary_json) as MockExamSimulationSummary);
			}, dataDir);
		}
		const rows = db
			.prepare("SELECT summary_json FROM exam_simulations ORDER BY updated_at DESC, id ASC")
			.all() as Array<{ summary_json: string }>;
		return rows.map((row) => JSON.parse(row.summary_json) as MockExamSimulationSummary);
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
			if (readSummaryProjectionVersion(db) !== EXAM_SIM_SUMMARY_PROJECTION_VERSION) {
				// Never advance the marker for just this row: other rows may still be
				// stale, so rebuild the full projection before declaring it current.
				rebuildSummaryProjection(db);
			}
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
