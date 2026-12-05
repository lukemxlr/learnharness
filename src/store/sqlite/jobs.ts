import type { JobRecord } from "../../core/contracts.ts";
import type { CreateJobInit, JobPatch, JobStore } from "../../core/ports.ts";
import { emitAppDbEvent, getAppDb, withAppTransaction } from "./db.ts";

const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/;

export function createSqliteJobStore(dataDir?: string): JobStore {
	function createJob(init: CreateJobInit): JobRecord {
		const now = new Date().toISOString();
		const record: JobRecord = {
			id: `job_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
			kind: init.kind,
			chatId: init.chatId,
			toolCallId: init.toolCallId,
			...(init.input !== undefined ? { input: init.input } : {}),
			status: "running",
			activity: init.activity ?? "starting",
			createdAt: now,
			updatedAt: now,
			...(init.plugin ? { plugin: init.plugin } : {}),
		};

		withAppTransaction((db) => {
			db.prepare(
				`INSERT INTO jobs (id, chat_id, tool_call_id, kind, status, created_at, updated_at, payload_json)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				record.id,
				record.chatId,
				record.toolCallId,
				record.kind,
				record.status,
				record.createdAt,
				record.updatedAt,
				JSON.stringify(record),
			);
		}, dataDir);

		emitAppDbEvent("jobs-changed", { chatId: init.chatId }, dataDir);
		return record;
	}

	function getJob(id: string): JobRecord | null {
		if (!SAFE_ID_RE.test(id)) return null;
		const db = getAppDb(dataDir);
		const row = db.prepare("SELECT payload_json FROM jobs WHERE id = ?").get(id) as
			| { payload_json: string }
			| undefined;
		if (!row) return null;
		try {
			return JSON.parse(row.payload_json) as JobRecord;
		} catch {
			return null;
		}
	}

	function updateJob(id: string, patch: JobPatch): JobRecord | null {
		if (!SAFE_ID_RE.test(id)) return null;
		const updated = withAppTransaction((db) => {
			const row = db.prepare("SELECT payload_json FROM jobs WHERE id = ?").get(id) as
				| { payload_json: string }
				| undefined;
			if (!row) return null;
			const record = JSON.parse(row.payload_json) as JobRecord;
			const next: JobRecord = {
				...record,
				...patch,
				id: record.id,
				kind: record.kind,
				chatId: record.chatId,
				toolCallId: record.toolCallId,
				createdAt: record.createdAt,
				updatedAt: patch.updatedAt ?? new Date().toISOString(),
			};
			db.prepare("UPDATE jobs SET status = ?, updated_at = ?, payload_json = ? WHERE id = ?").run(
				next.status,
				next.updatedAt,
				JSON.stringify(next),
				id,
			);
			return next;
		}, dataDir);

		if (updated) emitAppDbEvent("jobs-changed", { chatId: updated.chatId }, dataDir);
		return updated;
	}

	function listJobs(chatId: string): JobRecord[] {
		const db = getAppDb(dataDir);
		const rows = db
			.prepare("SELECT payload_json FROM jobs WHERE chat_id = ? ORDER BY updated_at DESC, id ASC")
			.all(chatId) as Array<{ payload_json: string }>;
		const out: JobRecord[] = [];
		for (const row of rows) {
			try {
				out.push(JSON.parse(row.payload_json) as JobRecord);
			} catch {
				/* skip malformed payload */
			}
		}
		return out;
	}

	function findJobByToolCallId(chatId: string, toolCallId: string): JobRecord | null {
		const db = getAppDb(dataDir);
		const row = db
			.prepare(
				"SELECT payload_json FROM jobs WHERE chat_id = ? AND tool_call_id = ? ORDER BY updated_at DESC, id ASC LIMIT 1",
			)
			.get(chatId, toolCallId) as { payload_json: string } | undefined;
		if (!row) return null;
		try {
			return JSON.parse(row.payload_json) as JobRecord;
		} catch {
			return null;
		}
	}

	function deleteJobsForChat(chatId: string): number {
		const removed = withAppTransaction((db) => {
			const result = db.prepare("DELETE FROM jobs WHERE chat_id = ?").run(chatId);
			return Number(result.changes);
		}, dataDir);

		if (removed > 0) emitAppDbEvent("jobs-changed", { chatId }, dataDir);
		return removed;
	}

	return {
		createJob,
		getJob,
		updateJob,
		listJobs,
		findJobByToolCallId,
		deleteJobsForChat,
	};
}
