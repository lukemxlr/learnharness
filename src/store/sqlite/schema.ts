import type { DatabaseSync } from "node:sqlite";

/**
 * Schema version for `learnharness.db` (tracked via SQLite `PRAGMA user_version`).
 * - Version 1: 13 M0 core tables.
 * - Version 2: adds normalized `background_usage_events` table (C05).
 */
export const CURRENT_DB_SCHEMA_VERSION = 2;

/** All 13 mandatory M0 schema v1 tables. */
export const REQUIRED_APP_DB_TABLES_V1 = [
	"schema_meta",
	"chats",
	"chat_messages",
	"chat_image_snapshots",
	"jobs",
	"competencies",
	"evidence",
	"evidence_competencies",
	"watchpoints",
	"observations",
	"goals",
	"exam_simulations",
	"kv_state",
] as const;

/** All 14 mandatory schema v2 tables that must exist in a current `learnharness.db`. */
export const REQUIRED_APP_DB_TABLES = [
	...REQUIRED_APP_DB_TABLES_V1,
	"background_usage_events",
] as const;

const SCHEMA_V1_DDL = `
CREATE TABLE IF NOT EXISTS schema_meta (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chats (
	id TEXT PRIMARY KEY,
	version INTEGER NOT NULL,
	title TEXT NOT NULL,
	kind TEXT NOT NULL DEFAULT 'teach',
	auto_title_pending INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	modified_at TEXT NOT NULL,
	message_count INTEGER NOT NULL DEFAULT 0,
	phase TEXT NOT NULL DEFAULT 'probe',
	pending_question INTEGER NOT NULL DEFAULT 0,
	pending_problem INTEGER NOT NULL DEFAULT 0,
	goal_id TEXT,
	roadmap_node_id TEXT,
	subject TEXT,
	topic TEXT,
	learning_context_json TEXT,
	settings_json TEXT,
	tree_json TEXT,
	turns_json TEXT,
	extractions_json TEXT,
	side_chats_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_chats_updated ON chats(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_chats_goal ON chats(goal_id) WHERE goal_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS chat_messages (
	chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
	messages_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_image_snapshots (
	chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
	snapshot_id TEXT NOT NULL,
	mime_type TEXT NOT NULL,
	data TEXT NOT NULL,
	width INTEGER,
	height INTEGER,
	PRIMARY KEY (chat_id, snapshot_id)
);

CREATE TABLE IF NOT EXISTS jobs (
	id TEXT PRIMARY KEY,
	chat_id TEXT NOT NULL,
	tool_call_id TEXT NOT NULL,
	kind TEXT NOT NULL,
	status TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_chat ON jobs(chat_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_tool_call ON jobs(chat_id, tool_call_id);

CREATE TABLE IF NOT EXISTS competencies (
	id TEXT PRIMARY KEY,
	subject TEXT NOT NULL,
	topic TEXT NOT NULL,
	title TEXT NOT NULL,
	archived INTEGER NOT NULL DEFAULT 0,
	merged_into_id TEXT,
	updated_at TEXT NOT NULL,
	payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comp_subject ON competencies(subject COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS evidence (
	id TEXT PRIMARY KEY,
	dedupe_key TEXT NOT NULL UNIQUE,
	at TEXT NOT NULL,
	source_kind TEXT NOT NULL,
	chat_id TEXT,
	exam_sim_id TEXT,
	goal_id TEXT,
	roadmap_node_id TEXT,
	subject TEXT NOT NULL,
	payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_evidence_at ON evidence(at ASC);
CREATE INDEX IF NOT EXISTS idx_evidence_chat ON evidence(chat_id) WHERE chat_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_evidence_goal ON evidence(goal_id) WHERE goal_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS evidence_competencies (
	evidence_id TEXT NOT NULL REFERENCES evidence(id) ON DELETE CASCADE,
	competency_id TEXT NOT NULL,
	PRIMARY KEY (evidence_id, competency_id)
);
CREATE INDEX IF NOT EXISTS idx_ev_comp_cid ON evidence_competencies(competency_id);

CREATE TABLE IF NOT EXISTS watchpoints (
	id TEXT PRIMARY KEY,
	subject TEXT NOT NULL,
	status TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wp_status ON watchpoints(status, subject COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS observations (
	id TEXT PRIMARY KEY,
	status TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS goals (
	id TEXT PRIMARY KEY,
	kind TEXT NOT NULL,
	status TEXT NOT NULL,
	subject TEXT NOT NULL,
	exam_date TEXT,
	updated_at TEXT NOT NULL,
	payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_goals_status ON goals(status, exam_date);

CREATE TABLE IF NOT EXISTS exam_simulations (
	id TEXT PRIMARY KEY,
	goal_id TEXT,
	status TEXT NOT NULL,
	subject TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	summary_json TEXT NOT NULL,
	payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exam_sims_goal ON exam_simulations(goal_id) WHERE goal_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS kv_state (
	key TEXT PRIMARY KEY,
	updated_at TEXT NOT NULL,
	payload_json TEXT NOT NULL
);
`;

const SCHEMA_V2_DDL = `
CREATE TABLE IF NOT EXISTS background_usage_events (
	id TEXT PRIMARY KEY,
	at TEXT NOT NULL,
	day TEXT NOT NULL,
	role TEXT NOT NULL,
	category TEXT NOT NULL,
	model TEXT NOT NULL,
	automatic INTEGER NOT NULL CHECK (automatic IN (0, 1)),
	fallback_from TEXT,
	outcome TEXT CHECK (outcome IS NULL OR outcome IN ('ok', 'error', 'aborted')),
	billing TEXT NOT NULL CHECK (billing IN ('api', 'subscription', 'cli', 'local_or_unpriced')),
	known_api_usd REAL NOT NULL DEFAULT 0 CHECK (known_api_usd >= 0),
	provider_label TEXT,
	input_tokens INTEGER CHECK (input_tokens IS NULL OR input_tokens >= 0),
	output_tokens INTEGER CHECK (output_tokens IS NULL OR output_tokens >= 0),
	cache_read_tokens INTEGER CHECK (cache_read_tokens IS NULL OR cache_read_tokens >= 0),
	cache_write_tokens INTEGER CHECK (cache_write_tokens IS NULL OR cache_write_tokens >= 0),
	cache_write_1h_tokens INTEGER CHECK (cache_write_1h_tokens IS NULL OR cache_write_1h_tokens >= 0),
	reasoning_tokens INTEGER CHECK (reasoning_tokens IS NULL OR reasoning_tokens >= 0)
);
CREATE INDEX IF NOT EXISTS idx_bg_usage_day ON background_usage_events(day);
CREATE INDEX IF NOT EXISTS idx_bg_usage_at ON background_usage_events(at DESC, id DESC);
`;

export function readDbSchemaVersion(db: DatabaseSync): number {
	const row = db.prepare("PRAGMA user_version").get() as { user_version?: unknown } | undefined;
	return typeof row?.user_version === "number" ? row.user_version : 0;
}

/** Required columns of the v2 `background_usage_events` table. */
export const REQUIRED_BACKGROUND_USAGE_COLUMNS = [
	"id",
	"at",
	"day",
	"role",
	"category",
	"model",
	"automatic",
	"fallback_from",
	"outcome",
	"billing",
	"known_api_usd",
	"provider_label",
	"input_tokens",
	"output_tokens",
	"cache_read_tokens",
	"cache_write_tokens",
	"cache_write_1h_tokens",
	"reasoning_tokens",
] as const;

/** Verify that `background_usage_events` has all required columns and a single-column PRIMARY KEY on `id`. */
export function assertBackgroundUsageTableSchema(db: DatabaseSync): void {
	const colRows = db
		.prepare("PRAGMA table_info(background_usage_events)")
		.all() as Array<{ name?: unknown; pk?: unknown }>;
	const colNames = new Set<string>();
	const pkCols: string[] = [];
	for (const c of colRows) {
		if (typeof c.name === "string") {
			colNames.add(c.name);
			if (typeof c.pk === "number" && c.pk > 0) pkCols.push(c.name);
		}
	}
	const missingCols = REQUIRED_BACKGROUND_USAGE_COLUMNS.filter((col) => !colNames.has(col));
	if (missingCols.length > 0) {
		throw new Error(
			`learnharness.db table background_usage_events is missing required column(s): ${missingCols.join(", ")}.`,
		);
	}
	if (pkCols.length !== 1 || pkCols[0] !== "id") {
		throw new Error(
			"learnharness.db table background_usage_events must have a single-column PRIMARY KEY on id.",
		);
	}
}

/** Verify that all mandatory tables (and v2 event columns) for `version` exist in `db`. */
export function assertAppDbTablesExistForVersion(db: DatabaseSync, version: number): void {
	const required = version <= 1 ? REQUIRED_APP_DB_TABLES_V1 : REQUIRED_APP_DB_TABLES;
	const rows = db
		.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
		.all() as Array<{ name?: unknown }>;
	const existing = new Set<string>();
	for (const row of rows) {
		if (typeof row.name === "string") existing.add(row.name);
	}
	const missing = required.filter((table) => !existing.has(table));
	if (missing.length > 0) {
		throw new Error(
			`learnharness.db is missing required table(s): ${missing.join(", ")}. Refusing to open incomplete or corrupted database.`,
		);
	}
	if (version >= 2) {
		assertBackgroundUsageTableSchema(db);
	}
}

/** Verify that all mandatory tables for the current schema exist in `db`. */
export function assertAppDbTablesExist(db: DatabaseSync): void {
	assertAppDbTablesExistForVersion(db, CURRENT_DB_SCHEMA_VERSION);
}

/**
 * Initialize or migrate `learnharness.db` to `CURRENT_DB_SCHEMA_VERSION`.
 * Refuses to open databases stamped with a newer schema version (downgrade protection)
 * and verifies that all mandatory tables exist before and after migration.
 */
export function ensureAppDbSchema(db: DatabaseSync): void {
	const current = readDbSchemaVersion(db);
	if (current > CURRENT_DB_SCHEMA_VERSION) {
		throw new Error(
			`learnharness.db uses newer schema version ${current} (this build supports up to ${CURRENT_DB_SCHEMA_VERSION}). Refusing to open to avoid data corruption.`,
		);
	}
	if (current === CURRENT_DB_SCHEMA_VERSION) {
		assertAppDbTablesExist(db);
		return;
	}
	if (current === 1) {
		// Fail closed if an existing v1 database is missing mandatory M0 tables before migrating.
		assertAppDbTablesExistForVersion(db, 1);
	}

	db.exec("BEGIN IMMEDIATE;");
	try {
		if (current < 1) {
			db.exec(SCHEMA_V1_DDL);
		}
		if (current < 2) {
			db.exec(SCHEMA_V2_DDL);
		}
		db.exec(`PRAGMA user_version = ${CURRENT_DB_SCHEMA_VERSION};`);
		db.exec("COMMIT;");
	} catch (err) {
		try {
			db.exec("ROLLBACK;");
		} catch {
			/* ignore rollback error if SQLite already rolled back */
		}
		throw err;
	}
	assertAppDbTablesExist(db);
}
