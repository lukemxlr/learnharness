import type { DatabaseSync } from "node:sqlite";
import type {
	CompetencyRecord,
	CuratorRunState,
	EvidenceAdjustment,
	EvidenceEntry,
	LearnerObservation,
	Watchpoint,
} from "../../core/contracts/learner.ts";
import type { LearnerStore } from "../../core/ports.ts";
import { getAppDb, withAppTransaction } from "./db.ts";
import { enqueueNamedSerialWork } from "./queues.ts";

const CURATOR_STATE_KEY = "curator_state";

function insertEvidenceRow(db: DatabaseSync, entry: EvidenceEntry): void {
	db.prepare(
		`INSERT INTO evidence (
			id, dedupe_key, at, source_kind,
			chat_id, exam_sim_id, goal_id, roadmap_node_id,
			subject, payload_json
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		entry.id,
		entry.dedupeKey,
		entry.at,
		entry.sourceKind,
		entry.chatId ?? null,
		entry.examSimId ?? null,
		entry.goalId ?? null,
		entry.roadmapNodeId ?? null,
		entry.subject,
		JSON.stringify(entry),
	);

	if (entry.competencyIds.length > 0) {
		const stmt = db.prepare(
			"INSERT OR IGNORE INTO evidence_competencies (evidence_id, competency_id) VALUES (?, ?)",
		);
		for (const cid of entry.competencyIds) {
			stmt.run(entry.id, cid);
		}
	}
}

export function createSqliteLearnerStore(dataDir?: string): LearnerStore {
	function listCompetencies(): CompetencyRecord[] {
		const db = getAppDb(dataDir);
		const rows = db
			.prepare("SELECT payload_json FROM competencies ORDER BY rowid ASC")
			.all() as Array<{ payload_json: string }>;
		return rows.map((r) => JSON.parse(r.payload_json) as CompetencyRecord);
	}

	function getCompetency(id: string): CompetencyRecord | null {
		const db = getAppDb(dataDir);
		const row = db.prepare("SELECT payload_json FROM competencies WHERE id = ?").get(id) as
			| { payload_json: string }
			| undefined;
		return row ? (JSON.parse(row.payload_json) as CompetencyRecord) : null;
	}

	function upsertCompetency(record: CompetencyRecord): CompetencyRecord {
		withAppTransaction((db) => {
			db.prepare(
				`INSERT INTO competencies (
					id, subject, topic, title, archived, merged_into_id, updated_at, payload_json
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					subject = excluded.subject,
					topic = excluded.topic,
					title = excluded.title,
					archived = excluded.archived,
					merged_into_id = excluded.merged_into_id,
					updated_at = excluded.updated_at,
					payload_json = excluded.payload_json`,
			).run(
				record.id,
				record.subject,
				record.topic,
				record.title,
				record.archived ? 1 : 0,
				record.mergedIntoId ?? null,
				record.updatedAt,
				JSON.stringify(record),
			);
		}, dataDir);
		return record;
	}

	function saveCompetencies(records: CompetencyRecord[]): void {
		withAppTransaction((db) => {
			db.prepare("DELETE FROM competencies").run();
			const stmt = db.prepare(
				`INSERT INTO competencies (
					id, subject, topic, title, archived, merged_into_id, updated_at, payload_json
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			);
			for (const record of records) {
				stmt.run(
					record.id,
					record.subject,
					record.topic,
					record.title,
					record.archived ? 1 : 0,
					record.mergedIntoId ?? null,
					record.updatedAt,
					JSON.stringify(record),
				);
			}
		}, dataDir);
	}

	function readEvidence(): EvidenceEntry[] {
		const db = getAppDb(dataDir);
		const rows = db
			.prepare("SELECT payload_json FROM evidence ORDER BY rowid ASC")
			.all() as Array<{ payload_json: string }>;
		return rows.map((r) => JSON.parse(r.payload_json) as EvidenceEntry);
	}

	function getEvidence(id: string): EvidenceEntry | null {
		const db = getAppDb(dataDir);
		const row = db.prepare("SELECT payload_json FROM evidence WHERE id = ?").get(id) as
			| { payload_json: string }
			| undefined;
		return row ? (JSON.parse(row.payload_json) as EvidenceEntry) : null;
	}

	function appendEvidence(entry: EvidenceEntry): { entry: EvidenceEntry; created: boolean } {
		return withAppTransaction((db) => {
			const existing = db.prepare("SELECT payload_json FROM evidence WHERE dedupe_key = ?").get(entry.dedupeKey) as
				| { payload_json: string }
				| undefined;
			if (existing) {
				return { entry: JSON.parse(existing.payload_json) as EvidenceEntry, created: false };
			}
			insertEvidenceRow(db, entry);
			return { entry, created: true };
		}, dataDir);
	}

	function appendEvidenceBatch(entries: readonly EvidenceEntry[]): { created: EvidenceEntry[]; total: number } {
		if (entries.length === 0) return { created: [], total: 0 };
		return withAppTransaction((db) => {
			const existsStmt = db.prepare("SELECT 1 FROM evidence WHERE dedupe_key = ?");
			const seenInBatch = new Set<string>();
			const created: EvidenceEntry[] = [];

			for (const entry of entries) {
				if (seenInBatch.has(entry.dedupeKey)) continue;
				seenInBatch.add(entry.dedupeKey);
				if (existsStmt.get(entry.dedupeKey)) continue;
				insertEvidenceRow(db, entry);
				created.push(entry);
			}

			const countRow = db.prepare("SELECT COUNT(*) AS c FROM evidence").get() as { c: number };
			return { created, total: Number(countRow.c) };
		}, dataDir);
	}

	function saveEvidenceAll(entries: readonly EvidenceEntry[]): void {
		withAppTransaction((db) => {
			db.prepare("DELETE FROM evidence").run();
			const seen = new Set<string>();
			for (const entry of entries) {
				if (seen.has(entry.dedupeKey)) continue;
				seen.add(entry.dedupeKey);
				insertEvidenceRow(db, entry);
			}
		}, dataDir);
	}

	function appendEvidenceAdjustment(
		evidenceId: string,
		adjustment: EvidenceAdjustment,
	): EvidenceEntry | null {
		return withAppTransaction((db) => {
			const row = db.prepare("SELECT payload_json FROM evidence WHERE id = ?").get(evidenceId) as
				| { payload_json: string }
				| undefined;
			if (!row) return null;
			const current = JSON.parse(row.payload_json) as EvidenceEntry;
			// Immutable audit rule: `original` is NEVER mutated; only `adjustments[]` grows.
			const updated: EvidenceEntry = {
				...current,
				original: current.original,
				adjustments: [...current.adjustments, adjustment],
			};
			db.prepare("UPDATE evidence SET payload_json = ? WHERE id = ?").run(JSON.stringify(updated), evidenceId);
			return updated;
		}, dataDir);
	}

	function listWatchpoints(): Watchpoint[] {
		const db = getAppDb(dataDir);
		const rows = db
			.prepare("SELECT payload_json FROM watchpoints ORDER BY rowid ASC")
			.all() as Array<{ payload_json: string }>;
		return rows.map((r) => JSON.parse(r.payload_json) as Watchpoint);
	}

	function saveWatchpoints(watchpoints: Watchpoint[]): void {
		withAppTransaction((db) => {
			db.prepare("DELETE FROM watchpoints").run();
			const stmt = db.prepare(
				"INSERT INTO watchpoints (id, subject, status, updated_at, payload_json) VALUES (?, ?, ?, ?, ?)",
			);
			for (const wp of watchpoints) {
				stmt.run(wp.id, wp.subject, wp.status, wp.updatedAt, JSON.stringify(wp));
			}
		}, dataDir);
	}

	function listObservations(): LearnerObservation[] {
		const db = getAppDb(dataDir);
		const rows = db
			.prepare("SELECT payload_json FROM observations ORDER BY rowid ASC")
			.all() as Array<{ payload_json: string }>;
		return rows.map((r) => JSON.parse(r.payload_json) as LearnerObservation);
	}

	function saveObservations(observations: LearnerObservation[]): void {
		withAppTransaction((db) => {
			db.prepare("DELETE FROM observations").run();
			const stmt = db.prepare(
				"INSERT INTO observations (id, status, updated_at, payload_json) VALUES (?, ?, ?, ?)",
			);
			for (const obs of observations) {
				stmt.run(obs.id, obs.status, obs.updatedAt, JSON.stringify(obs));
			}
		}, dataDir);
	}

	function readCuratorState(): CuratorRunState {
		const db = getAppDb(dataDir);
		const row = db.prepare("SELECT payload_json FROM kv_state WHERE key = ?").get(CURATOR_STATE_KEY) as
			| { payload_json: string }
			| undefined;
		if (!row) return {};
		try {
			const parsed = JSON.parse(row.payload_json) as unknown;
			return parsed && typeof parsed === "object" && !Array.isArray(parsed)
				? (parsed as CuratorRunState)
				: {};
		} catch {
			return {};
		}
	}

	function writeCuratorState(state: CuratorRunState): void {
		withAppTransaction((db) => {
			db.prepare(
				`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
				ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
			).run(CURATOR_STATE_KEY, new Date().toISOString(), JSON.stringify(state));
		}, dataDir);
	}

	return {
		listCompetencies,
		getCompetency,
		upsertCompetency,
		saveCompetencies,
		readEvidence,
		getEvidence,
		appendEvidence,
		appendEvidenceBatch,
		saveEvidenceAll,
		appendEvidenceAdjustment,
		listWatchpoints,
		saveWatchpoints,
		listObservations,
		saveObservations,
		readCuratorState,
		writeCuratorState,
	};
}

/** Serialize multi-step async read-modify-write pipelines against LearnerStore via globalThis. */
export function enqueueSqliteLearnerWork<T>(fn: () => Promise<T> | T): Promise<T> {
	return enqueueNamedSerialWork("learner", fn);
}
