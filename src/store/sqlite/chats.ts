import { defaultStyle } from "../../core/lesson-controls.ts";
import { readPersonalProfile } from "./personal-profile.ts";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
	CURRENT_CHAT_VERSION,
	type ChatRecord,
	type ChatSettings,
	type ChatSummary,
	type ExtractionRunUsage,
	type ImageSnapshot,
	type PlanTree,
	type SessionLearningContext,
	type SideChatThread,
	type TurnUsage,
} from "../../core/contracts.ts";
import { activeProblemOf, danglingQuestionOf, type LhMessage } from "../../core/native-messages.ts";
import { phaseAt3Lh, type Phase3 } from "../../core/phases.ts";
import { sameAntigravityResume, validAntigravityResume, type AntigravityResumeReference, type StoredChatRecord } from "../../core/antigravity-resume.ts";
import type { ChatStore, ChatWriteOptions } from "../../core/ports.ts";
import { emitAppDbEvent, getAppDb, withAppReadTransaction, withAppTransaction } from "./db.ts";

const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const AGY_RESUME_PREFIX = "antigravity_resume:";
const AGY_SIDE_RESUME_PREFIX = "antigravity_side_resume:";

/**
 * The JSON adapter persists `modifiedAt` alongside the contract record. The SQLite
 * adapter only keeps it in the `modified_at` column, so every observable read/write
 * result must project it back for adapter parity.
 */
type PersistedChatRecord = StoredChatRecord & { modifiedAt?: string };

function readKvJson<T>(db: DatabaseSync, key: string): T | undefined {
	const row = db.prepare("SELECT payload_json FROM kv_state WHERE key = ?").get(key) as { payload_json: string } | undefined;
	if (!row) return undefined;
	try { return JSON.parse(row.payload_json) as T; } catch { return undefined; }
}

function writeKvJson(db: DatabaseSync, key: string, value: unknown, now: string): void {
	db.prepare(
		`INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json`,
	).run(key, now, JSON.stringify(value));
}

function deleteKvKey(db: DatabaseSync, key: string): void {
	db.prepare("DELETE FROM kv_state WHERE key = ?").run(key);
}

function readMainResume(db: DatabaseSync, id: string, messageCount: number): AntigravityResumeReference | undefined {
	const raw = readKvJson<unknown>(db, `${AGY_RESUME_PREFIX}${id}`);
	return validAntigravityResume(raw, messageCount) ? raw : undefined;
}

function readSideResumes(db: DatabaseSync, id: string, threads: readonly SideChatThread[] | undefined): Record<string, AntigravityResumeReference> {
	const raw = readKvJson<unknown>(db, `${AGY_SIDE_RESUME_PREFIX}${id}`);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const byId = new Map((threads ?? []).map(t => [t.id, t]));
	const out: Record<string, AntigravityResumeReference> = {};
	for (const [threadId, ref] of Object.entries(raw as Record<string, unknown>)) {
		const thread = byId.get(threadId);
		if (thread && validAntigravityResume(ref, thread.messages.length)) out[threadId] = ref;
	}
	return out;
}

function parseOptionalJson<T>(raw: string | null): T | undefined {
	if (raw === null || raw === undefined) return undefined;
	return JSON.parse(raw) as T;
}

interface ChatRow {
	id: string;
	version: number;
	title: string;
	kind: string;
	auto_title_pending: number;
	created_at: string;
	updated_at: string;
	modified_at: string;
	message_count: number;
	phase: string;
	pending_question: number;
	pending_problem: number;
	goal_id: string | null;
	roadmap_node_id: string | null;
	subject: string | null;
	topic: string | null;
	learning_context_json: string | null;
	settings_json: string | null;
	tree_json: string | null;
	turns_json: string | null;
	extractions_json: string | null;
	side_chats_json: string | null;
}

interface ChatSummaryRow {
	id: string;
	version: number;
	title: string;
	kind: string;
	auto_title_pending: number;
	created_at: string;
	updated_at: string;
	message_count: number;
	phase: string;
	pending_question: number;
	pending_problem: number;
	learning_context_json: string | null;
	settings_json: string | null;
}

interface ImageSnapshotRow {
	snapshot_id: string;
	mime_type: "image/png" | "image/jpeg";
	data: string;
	width: number;
	height: number;
}

function readChatRow(db: DatabaseSync, id: string): ChatRow | null {
	if (!SAFE_ID_RE.test(id)) return null;
	const row = db.prepare("SELECT * FROM chats WHERE id = ?").get(id) as ChatRow | undefined;
	if (!row) return null;
	if (row.version > CURRENT_CHAT_VERSION) {
		console.error(
			`[chat ${id}] record stamped with schema version ${row.version} > ${CURRENT_CHAT_VERSION} — this app build is older; refusing to read it`,
		);
		return null;
	}
	return row;
}

function requireChatRow(db: DatabaseSync, id: string): ChatRow {
	const row = readChatRow(db, id);
	if (!row) throw new Error(`Chat not found: ${id}`);
	return row;
}

function hydrateChatRecord(db: DatabaseSync, row: ChatRow): PersistedChatRecord {
	const msgRow = db.prepare("SELECT messages_json FROM chat_messages WHERE chat_id = ?").get(row.id) as
		| { messages_json: string }
		| undefined;
	const messages = msgRow ? (JSON.parse(msgRow.messages_json) as LhMessage[]) : [];

	const snapRows = db
		.prepare("SELECT snapshot_id, mime_type, data, width, height FROM chat_image_snapshots WHERE chat_id = ?")
		.all(row.id) as unknown as ImageSnapshotRow[];
	let imageSnapshots: Record<string, ImageSnapshot> | undefined;
	if (snapRows.length > 0) {
		imageSnapshots = {};
		for (const s of snapRows) {
			imageSnapshots[s.snapshot_id] = {
				mimeType: s.mime_type,
				data: s.data,
				width: s.width,
				height: s.height,
			};
		}
	}

	const tree = parseOptionalJson<PlanTree>(row.tree_json);
	const turns = parseOptionalJson<TurnUsage[]>(row.turns_json);
	const extractions = parseOptionalJson<ExtractionRunUsage[]>(row.extractions_json);
	const settings = parseOptionalJson<ChatSettings>(row.settings_json);
	const learningContext = parseOptionalJson<SessionLearningContext>(row.learning_context_json);
	const sideChats = parseOptionalJson<SideChatThread[]>(row.side_chats_json);
	const antigravityResume = readMainResume(db, row.id, messages.length);

	const record: PersistedChatRecord = {
		id: row.id,
		title: row.title,
		...(row.auto_title_pending === 1 ? { autoTitlePending: true as const } : {}),
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		...(row.modified_at ? { modifiedAt: row.modified_at } : {}),
		messages,
		...(imageSnapshots ? { imageSnapshots } : {}),
		...(row.kind === "practice" ? { kind: "practice" as const } : {}),
		...(tree ? { tree } : {}),
		...(turns ? { turns } : {}),
		...(extractions ? { extractions } : {}),
		...(settings ? { settings } : {}),
		...(learningContext ? { learningContext } : {}),
		...(sideChats && sideChats.length > 0 ? { sideChats } : {}),
		...(antigravityResume ? { antigravityResume } : {}),
		version: row.version,
	};
	return record;
}

/** Read within the caller's existing SQLite snapshot. */
export function readChatInTransaction(db: DatabaseSync, id: string): StoredChatRecord | null {
	const row = readChatRow(db, id);
	if (!row) return null;
	try {
		return hydrateChatRecord(db, row);
	} catch {
		return null;
	}
}

export function createSqliteChatStore(dataDir?: string): ChatStore {
	function createChat(
		title: string,
		kind?: "practice",
		learningContext?: SessionLearningContext,
		autoTitlePending = false,
	): ChatRecord {
		const now = new Date().toISOString();
		const id = `chat_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`;
		const normalizedTitle = title.trim() || "Untitled session";
		const dbKind = kind === "practice" ? "practice" : "teach";
		const initialPhase = phaseAt3Lh([]);
		let settings: ChatSettings | undefined;
		withAppTransaction((db) => {
			if (!kind) {
				const style = defaultStyle(readPersonalProfile(db).preferences.lessonStyles, learningContext?.subject);
				// Absence always means adaptive, including chats predating style controls.
				if (style !== "adaptive") settings = { lesson: { style } };
			}
			db.prepare(
				`INSERT INTO chats (
					id, version, title, kind, auto_title_pending,
					created_at, updated_at, modified_at,
					message_count, phase, pending_question, pending_problem,
					goal_id, roadmap_node_id, subject, topic,
					learning_context_json, settings_json
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 0, ?, ?, ?, ?, ?, ?)`,
			).run(
				id,
				CURRENT_CHAT_VERSION,
				normalizedTitle,
				dbKind,
				autoTitlePending ? 1 : 0,
				now,
				now,
				now,
				initialPhase,
				learningContext?.goalId ?? null,
				learningContext?.roadmapNodeId ?? null,
				learningContext?.subject ?? null,
				learningContext?.topic ?? null,
				learningContext ? JSON.stringify(learningContext) : null,
				settings ? JSON.stringify(settings) : null,
			);
			db.prepare("INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, '[]')").run(id);
		}, dataDir);

		emitAppDbEvent("chats-changed", {}, dataDir);

		const created: PersistedChatRecord = {
			...(settings ? { settings } : {}),
			id,
			title: normalizedTitle,
			...(autoTitlePending ? { autoTitlePending: true as const } : {}),
			createdAt: now,
			updatedAt: now,
			modifiedAt: now,
			messages: [],
			...(kind === "practice" ? { kind: "practice" as const } : {}),
			...(learningContext ? { learningContext } : {}),
			version: CURRENT_CHAT_VERSION,
		};
		return created;
	}

	function getChat(id: string): StoredChatRecord | null {
		if (!SAFE_ID_RE.test(id)) return null;
		try {
			// Header, messages and image snapshots must share one SQLite read
			// snapshot; otherwise a second connection can commit a delete or
			// message update between our individual SELECTs.
			return withAppReadTransaction((db) => readChatInTransaction(db, id), dataDir);
		} catch {
			return null;
		}
	}

	function getChatMessages(id: string): LhMessage[] | null {
		if (!SAFE_ID_RE.test(id)) return null;
		try {
			return withAppReadTransaction((db) => {
				const row = db.prepare("SELECT version FROM chats WHERE id = ?").get(id) as { version: number } | undefined;
				if (!row || row.version > CURRENT_CHAT_VERSION) return null;
				const msgRow = db.prepare("SELECT messages_json FROM chat_messages WHERE chat_id = ?").get(id) as
					| { messages_json: string }
					| undefined;
				return msgRow ? (JSON.parse(msgRow.messages_json) as LhMessage[]) : [];
			}, dataDir);
		} catch {
			return null;
		}
	}

	/**
	 * Reads ONLY the lightweight `chats` metadata table unless `projectMessages`
	 * is provided (e.g. live native pose failure projection for the sidebar).
	 */
	function listChats(projectMessages?: (record: StoredChatRecord) => readonly LhMessage[]): ChatSummary[] {
		const db = getAppDb(dataDir);
		const rows = db
			.prepare(
				`SELECT
					id, version, title, kind, auto_title_pending,
					created_at, updated_at, message_count, phase,
					pending_question, pending_problem,
					learning_context_json, settings_json
				FROM chats
				WHERE version <= ?
				ORDER BY updated_at DESC`,
			)
			.all(CURRENT_CHAT_VERSION) as unknown as ChatSummaryRow[];

		const summaries: ChatSummary[] = [];
		for (const row of rows) {
			try {
				const settings = parseOptionalJson<ChatSettings>(row.settings_json);
				const learningContext = parseOptionalJson<SessionLearningContext>(row.learning_context_json);
				let pendingQuestion = row.pending_question === 1;
				let pendingProblem = row.pending_problem === 1;
				if (projectMessages && (pendingQuestion || pendingProblem)) {
					const full = getChat(row.id);
					if (full) {
						const projected = projectMessages(full);
						if (projected !== full.messages) {
							pendingQuestion = danglingQuestionOf(projected) !== null;
							pendingProblem = activeProblemOf(projected) !== null;
						}
					}
				}
				const summary: ChatSummary = {
					id: row.id,
					title: row.title,
					createdAt: row.created_at,
					updatedAt: row.updated_at,
					kind: row.kind === "practice" ? "practice" : "teach",
					messageCount: row.message_count,
					phase: row.phase as Phase3,
					pendingQuestion,
					pendingProblem,
					...(settings ? { settings } : {}),
					...(learningContext ? { learningContext } : {}),
				};
				summaries.push(summary);
			} catch (err) {
				console.error(`[chat ${row.id}] summary projection failed:`, err);
			}
		}
		return summaries;
	}

	function saveMessages(id: string, messages: LhMessage[], _options?: ChatWriteOptions): void {
		withAppTransaction((db) => {
			requireChatRow(db, id);
			const prevRow = db.prepare("SELECT messages_json FROM chat_messages WHERE chat_id = ?").get(id) as
				| { messages_json: string }
				| undefined;
			const prevMessages = prevRow ? (JSON.parse(prevRow.messages_json) as LhMessage[]) : [];
			const existingRef = readMainResume(db, id, prevMessages.length);
			if (existingRef && (messages.length < existingRef.messageCount ||
				JSON.stringify(messages.slice(0, existingRef.messageCount)) !== JSON.stringify(prevMessages.slice(0, existingRef.messageCount)) ||
				messages.slice(existingRef.messageCount).some(m => m.role === "custom" && m.customType === "compaction"))) {
				deleteKvKey(db, `${AGY_RESUME_PREFIX}${id}`);
			}
			const hasSideResume = readKvJson<unknown>(db, `${AGY_SIDE_RESUME_PREFIX}${id}`) !== undefined;
			if (hasSideResume && (messages.length < prevMessages.length ||
				JSON.stringify(messages.slice(0, prevMessages.length)) !== JSON.stringify(prevMessages) ||
				messages.slice(prevMessages.length).some(m => m.role === "custom" && m.customType === "compaction"))) {
				deleteKvKey(db, `${AGY_SIDE_RESUME_PREFIX}${id}`);
			}
			const now = new Date().toISOString();
			const phase = phaseAt3Lh(messages);
			const pendingQuestion = danglingQuestionOf(messages) !== null ? 1 : 0;
			const pendingProblem = activeProblemOf(messages) !== null ? 1 : 0;

			db.prepare(
				`UPDATE chats
				SET version = ?, updated_at = ?, modified_at = ?,
					message_count = ?, phase = ?, pending_question = ?, pending_problem = ?
				WHERE id = ?`,
			).run(CURRENT_CHAT_VERSION, now, now, messages.length, phase, pendingQuestion, pendingProblem, id);

			db.prepare(
				`INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)
				ON CONFLICT(chat_id) DO UPDATE SET messages_json = excluded.messages_json`,
			).run(id, JSON.stringify(messages));
		}, dataDir);
	}

	function saveAntigravityResume(id: string, reference?: AntigravityResumeReference): void {
		withAppTransaction((db) => {
			requireChatRow(db, id);
			const msgRow = db.prepare("SELECT messages_json FROM chat_messages WHERE chat_id = ?").get(id) as
				| { messages_json: string }
				| undefined;
			const messageCount = msgRow ? (JSON.parse(msgRow.messages_json) as LhMessage[]).length : 0;
			const key = `${AGY_RESUME_PREFIX}${id}`;
			if (reference) {
				if (!validAntigravityResume(reference, messageCount)) throw new Error("Invalid Antigravity resume reference");
				writeKvJson(db, key, { sessionId: reference.sessionId, messageCount: reference.messageCount, fingerprint: reference.fingerprint }, new Date().toISOString());
			} else {
				deleteKvKey(db, key);
			}
		}, dataDir);
	}

	function saveImageSnapshot(id: string, snapshotId: string, image: ImageSnapshot): void {
		if (
			!SHA256_HEX_RE.test(snapshotId) ||
			createHash("sha256").update(Buffer.from(image.data, "base64")).digest("hex") !== snapshotId
		) {
			throw new Error("Invalid image snapshot identity");
		}
		withAppTransaction((db) => {
			requireChatRow(db, id);
			const existing = db
				.prepare("SELECT 1 FROM chat_image_snapshots WHERE chat_id = ? AND snapshot_id = ?")
				.get(id, snapshotId);
			if (existing) return;

			const now = new Date().toISOString();
			db.prepare(
				`INSERT INTO chat_image_snapshots (chat_id, snapshot_id, mime_type, data, width, height)
				VALUES (?, ?, ?, ?, ?, ?)`,
			).run(id, snapshotId, image.mimeType, image.data, image.width, image.height);
			db.prepare("UPDATE chats SET version = ?, modified_at = ? WHERE id = ?").run(CURRENT_CHAT_VERSION, now, id);
		}, dataDir);
	}

	function saveTree(id: string, tree: PlanTree): void {
		withAppTransaction((db) => {
			requireChatRow(db, id);
			const now = new Date().toISOString();
			db.prepare("UPDATE chats SET version = ?, tree_json = ?, modified_at = ? WHERE id = ?").run(
				CURRENT_CHAT_VERSION,
				JSON.stringify(tree),
				now,
				id,
			);
		}, dataDir);
	}

	function saveSettings(id: string, settings: ChatSettings): void {
		withAppTransaction((db) => {
			const row = requireChatRow(db, id);
			const lesson = parseOptionalJson<ChatSettings>(row.settings_json)?.lesson;
			if (lesson && !settings.lesson) settings = { ...settings, lesson };
			const now = new Date().toISOString();
			db.prepare("UPDATE chats SET version = ?, settings_json = ?, modified_at = ? WHERE id = ?").run(
				CURRENT_CHAT_VERSION,
				JSON.stringify(settings),
				now,
				id,
			);
		}, dataDir);
	}

	function saveLearningContext(id: string, learningContext: SessionLearningContext): void {
		withAppTransaction((db) => {
			requireChatRow(db, id);
			const now = new Date().toISOString();
			db.prepare(
				`UPDATE chats
				SET version = ?, goal_id = ?, roadmap_node_id = ?, subject = ?, topic = ?,
					learning_context_json = ?, modified_at = ?
				WHERE id = ?`,
			).run(
				CURRENT_CHAT_VERSION,
				learningContext.goalId ?? null,
				learningContext.roadmapNodeId ?? null,
				learningContext.subject ?? null,
				learningContext.topic ?? null,
				JSON.stringify(learningContext),
				now,
				id,
			);
		}, dataDir);
	}

	function appendTurnUsage(id: string, entry: TurnUsage, _options?: ChatWriteOptions): void {
		withAppTransaction((db) => {
			const row = requireChatRow(db, id);
			const turns = parseOptionalJson<TurnUsage[]>(row.turns_json) ?? [];
			if (turns.some((t) => t.id === entry.id)) return;
			turns.push(entry);
			const now = new Date().toISOString();
			db.prepare("UPDATE chats SET version = ?, turns_json = ?, modified_at = ? WHERE id = ?").run(
				CURRENT_CHAT_VERSION,
				JSON.stringify(turns),
				now,
				id,
			);
		}, dataDir);
	}

	function appendExtractionUsage(id: string, entry: ExtractionRunUsage): void {
		withAppTransaction((db) => {
			const row = requireChatRow(db, id);
			const extractions = parseOptionalJson<ExtractionRunUsage[]>(row.extractions_json) ?? [];
			if (extractions.some((r) => r.startedAt === entry.startedAt)) return;
			extractions.push(entry);
			const now = new Date().toISOString();
			db.prepare("UPDATE chats SET version = ?, extractions_json = ?, modified_at = ? WHERE id = ?").run(
				CURRENT_CHAT_VERSION,
				JSON.stringify(extractions),
				now,
				id,
			);
		}, dataDir);
	}

	function renameChat(id: string, title: string): ChatRecord {
		const updated = withAppTransaction((db) => {
			requireChatRow(db, id);
			const normalizedTitle = title.trim() || "Untitled session";
			const now = new Date().toISOString();
			db.prepare(
				"UPDATE chats SET version = ?, title = ?, auto_title_pending = 0, modified_at = ? WHERE id = ?",
			).run(CURRENT_CHAT_VERSION, normalizedTitle, now, id);
			const fresh = requireChatRow(db, id);
			return hydrateChatRecord(db, fresh);
		}, dataDir);

		emitAppDbEvent("chats-changed", {}, dataDir);
		return updated;
	}

	function deleteChat(id: string): boolean {
		if (!SAFE_ID_RE.test(id)) return false;
		const removed = withAppTransaction((db) => {
			const result = db.prepare("DELETE FROM chats WHERE id = ?").run(id);
			deleteKvKey(db, `${AGY_RESUME_PREFIX}${id}`);
			deleteKvKey(db, `${AGY_SIDE_RESUME_PREFIX}${id}`);
			deleteKvKey(db, `practice_review:${id}`);
			deleteKvKey(db, `tutor_requests:${id}`);
			return Number(result.changes) > 0;
		}, dataDir);

		if (removed) emitAppDbEvent("chats-changed", {}, dataDir);
		return removed;
	}

	function updateSideChats(
		id: string,
		update: (threads: SideChatThread[]) => SideChatThread[],
		_options?: ChatWriteOptions,
	): SideChatThread[] | null {
		if (!SAFE_ID_RE.test(id)) return null;
		return withAppTransaction((db) => {
			const row = readChatRow(db, id);
			if (!row) return null;
			const current = parseOptionalJson<SideChatThread[]>(row.side_chats_json) ?? [];
			const existingResumes = readSideResumes(db, id, current);
			const next = update(current.map(thread => structuredClone(thread)));
			const keptResumes: Record<string, AntigravityResumeReference> = {};
			for (const thread of next) {
				const old = current.find(entry => entry.id === thread.id);
				const ref = existingResumes[thread.id];
				if (ref && old && JSON.stringify(thread.anchor) === JSON.stringify(old.anchor) && thread.createdAt === old.createdAt && JSON.stringify(thread.messages.slice(0, ref.messageCount)) === JSON.stringify(old.messages.slice(0, ref.messageCount))) {
					keptResumes[thread.id] = ref;
				}
			}
			const now = new Date().toISOString();
			db.prepare("UPDATE chats SET version = ?, side_chats_json = ?, modified_at = ? WHERE id = ?").run(
				CURRENT_CHAT_VERSION,
				next.length > 0 ? JSON.stringify(next) : null,
				now,
				id,
			);
			const sideKey = `${AGY_SIDE_RESUME_PREFIX}${id}`;
			if (Object.keys(keptResumes).length > 0) writeKvJson(db, sideKey, keptResumes, now);
			else deleteKvKey(db, sideKey);
			return next;
		}, dataDir);
	}

	function getSideAntigravityResume(id: string, threadId: string): AntigravityResumeReference | undefined {
		if (!SAFE_ID_RE.test(id)) return undefined;
		try {
			return withAppReadTransaction((db) => {
				const row = readChatRow(db, id);
				if (!row) return undefined;
				const threads = parseOptionalJson<SideChatThread[]>(row.side_chats_json);
				return readSideResumes(db, id, threads)[threadId];
			}, dataDir);
		} catch {
			return undefined;
		}
	}

	function saveSideAntigravityResume(
		id: string,
		thread: SideChatThread,
		expected: AntigravityResumeReference | undefined,
		reference?: AntigravityResumeReference,
		messages?: SideChatThread["messages"],
	): void {
		withAppTransaction((db) => {
			const row = readChatRow(db, id);
			const threads = row ? (parseOptionalJson<SideChatThread[]>(row.side_chats_json) ?? []) : [];
			const stored = threads.find(entry => entry.id === thread.id);
			const resumes = row ? readSideResumes(db, id, threads) : {};
			if (!row || !stored || stored.createdAt !== thread.createdAt || JSON.stringify(stored.anchor) !== JSON.stringify(thread.anchor) || JSON.stringify(stored.messages) !== JSON.stringify(thread.messages) || !sameAntigravityResume(resumes[thread.id], expected)) {
				throw new Error("Native side thread or reference changed or was removed");
			}
			if (messages) stored.messages = messages;
			if (reference) {
				if (!validAntigravityResume(reference, stored.messages.length)) throw new Error("Invalid Antigravity resume reference");
				resumes[thread.id] = { sessionId: reference.sessionId, messageCount: reference.messageCount, fingerprint: reference.fingerprint };
			} else {
				delete resumes[thread.id];
			}
			const now = new Date().toISOString();
			db.prepare("UPDATE chats SET version = ?, side_chats_json = ?, modified_at = ? WHERE id = ?").run(
				CURRENT_CHAT_VERSION,
				threads.length > 0 ? JSON.stringify(threads) : null,
				now,
				id,
			);
			const sideKey = `${AGY_SIDE_RESUME_PREFIX}${id}`;
			if (Object.keys(resumes).length > 0) writeKvJson(db, sideKey, resumes, now);
			else deleteKvKey(db, sideKey);
		}, dataDir);
	}

	return {
		createChat,
		getChat,
		getChatMessages,
		listChats,
		saveAntigravityResume,
		saveMessages,
		saveImageSnapshot,
		saveTree,
		saveSettings,
		saveLearningContext,
		renameChat,
		deleteChat,
		appendTurnUsage,
		appendExtractionUsage,
		updateSideChats,
		getSideAntigravityResume,
		saveSideAntigravityResume,
	};
}
