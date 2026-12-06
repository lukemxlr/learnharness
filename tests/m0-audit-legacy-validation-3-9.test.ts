import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";

// Isolate LH_DATA_DIR BEFORE importing config / db so real profiles are never touched.
const ROOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-audit-3-9-"));
process.env.LH_DATA_DIR = ROOT_DIR;

const { closeAllAppDbs, closeAppDb, getAppDb, resolveAppDbPath } = await import("../src/store/sqlite/db.ts");
const { LegacyMigrationError, importLegacyJsonToSqlite, migrateLegacyProfileToSqlite } = await import(
	"../src/store/sqlite/migrate-legacy.ts"
);
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");

const createdDirs: string[] = [ROOT_DIR];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	createdDirs.push(dir);
	return dir;
}

const bootstrappedDirs = new Set<string>();

function ensureProfileBootstrapped(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) result.lease.release();
	bootstrappedDirs.add(dir);
}

const SNAPSHOT_BYTES = Buffer.from("t7-legacy-snapshot-bytes", "utf8");
const SNAPSHOT_ID = createHash("sha256").update(SNAPSHOT_BYTES).digest("hex");
const SNAPSHOT_DATA = SNAPSHOT_BYTES.toString("base64");
const WRONG_SNAPSHOT_ID = createHash("sha256").update("different-bytes").digest("hex");

interface ProfileOverrides {
	chatTitle?: string;
	jobStatus?: string;
	competencyTitle?: string;
	evidenceSubject?: string;
	watchpointStatus?: string;
	observationStatus?: string;
	curatorStatus?: string;
	activityUpdatedAt?: string;
	goalTitle?: string;
	examSimTitle?: string;
}

/** Writes a fully valid synthetic v0.8.2 profile covering all 6 legacy domains. */
function writeProfile(dir: string, overrides: ProfileOverrides = {}, snapshotId = SNAPSHOT_ID): void {
	const ts = "2026-01-01T00:00:00.000Z";
	const write = (rel: string, value: unknown): void => {
		const file = path.join(dir, rel);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, JSON.stringify(value), "utf8");
	};

	write("chats/chat_1.json", {
		id: "chat_1",
		title: overrides.chatTitle ?? "Legacy Chat",
		createdAt: ts,
		updatedAt: ts,
		messages: [],
		imageSnapshots: {
			[snapshotId]: { mimeType: "image/png", data: SNAPSHOT_DATA, width: 10, height: 20 },
		},
	});

	write("jobs/job_1.json", {
		id: "job_1",
		chatId: "chat_1",
		toolCallId: "tc_1",
		kind: "research",
		status: overrides.jobStatus ?? "done",
		createdAt: ts,
		updatedAt: ts,
	});

	write("learner/competencies.json", [
		{
			id: "comp_1",
			subject: "Mathematics",
			topic: "Eigenvalues",
			title: overrides.competencyTitle ?? "Compute eigenvalues",
			createdAt: ts,
			updatedAt: ts,
		},
	]);

	const evidence = {
		id: "ev_1",
		dedupeKey: "chat:chat_1:m_1",
		at: ts,
		sourceKind: "quiz",
		chatId: "chat_1",
		subject: overrides.evidenceSubject ?? "Mathematics",
		competencyIds: ["comp_1"],
		original: { outcome: "solved", rung: "R0", missClass: null, score: 1, verdict: "ok", gradingMethod: "ai_assessment" },
		adjustments: [],
	};
	const evidenceFile = path.join(dir, "learner", "evidence.jsonl");
	fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
	fs.writeFileSync(evidenceFile, `${JSON.stringify(evidence)}\n`, "utf8");

	write("learner/watchpoints.json", [
		{ id: "wp_1", subject: "Mathematics", status: overrides.watchpointStatus ?? "active", updatedAt: ts },
	]);
	write("learner/observations.json", [
		{ id: "obs_1", status: overrides.observationStatus ?? "confirmed", updatedAt: ts },
	]);
	write("learner/curator-state.json", {
		lastRunAt: ts,
		lastStatus: overrides.curatorStatus ?? "ok",
		lastContentFingerprint: "fp_1",
	});
	write("activity-index.json", {
		version: 1,
		updatedAt: overrides.activityUpdatedAt ?? ts,
		days: {},
		sessionWatermarks: {},
	});

	write("goals/goal_1.json", {
		id: "goal_1",
		kind: "exam",
		status: "active",
		subject: "Mathematics",
		title: overrides.goalTitle ?? "Midterm",
		examDate: "2026-02-01",
		updatedAt: ts,
	});

	write("exams-sim/sim_1.json", {
		id: "sim_1",
		title: overrides.examSimTitle ?? "Mock #1",
		subject: "Mathematics",
		status: "draft",
		durationMinutes: null,
		tasks: [],
		createdAt: ts,
		updatedAt: ts,
	});
}

const DOMAIN_TABLES = [
	"chats",
	"chat_messages",
	"chat_image_snapshots",
	"jobs",
	"competencies",
	"evidence",
	"evidence_competencies",
	"watchpoints",
	"observations",
	"kv_state",
	"goals",
	"exam_simulations",
] as const;

function dumpDb(db: DatabaseSync): Record<string, unknown[]> {
	const out: Record<string, unknown[]> = {};
	for (const table of DOMAIN_TABLES) {
		out[table] = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
	}
	return out;
}

function isLegacyErrorWithCode(err: unknown, code: string): boolean {
	return err instanceof LegacyMigrationError && err.issues.some((issue) => issue.code === code);
}

describe("M0 audit 3.9: legacy snapshot digest & target-id conflict validation", () => {
	it("rejects a v0.8.2 migration whose image snapshot id is not the SHA-256 of its decoded bytes", () => {
		const variants: Array<[string, string]> = [
			["digest mismatch", WRONG_SNAPSHOT_ID],
			["uppercase digest", SNAPSHOT_ID.toUpperCase()],
			["too short", "abc"],
		];
		for (const [label, snapshotId] of variants) {
			const dir = makeTempDir(`lh-t7-digest-${label.replace(/\s+/g, "-")}-`);
			writeProfile(dir, {}, snapshotId);

			assert.throws(
				() => migrateLegacyProfileToSqlite(dir),
				(err: unknown) => isLegacyErrorWithCode(err, "invalid_digest"),
				label,
			);
			assert.equal(fs.existsSync(resolveAppDbPath(dir)), false, `${label}: no target DB may be activated`);
		}
	});

	it("rejects a conflicting direct import atomically for every domain and allows identical re-import", () => {
		const baseDir = makeTempDir("lh-t7-conflict-base-");
		writeProfile(baseDir);
		const dbDir = makeTempDir("lh-t7-conflict-db-");
		ensureProfileBootstrapped(dbDir);
		const db = getAppDb(dbDir);

		try {
			const first = importLegacyJsonToSqlite(baseDir, db);
			assert.equal(first.counts.chats, 1);
			assert.equal(first.counts.chatImageSnapshots, 1);
			assert.equal(first.counts.jobs, 1);
			assert.equal(first.counts.competencies, 1);
			assert.equal(first.counts.evidence, 1);
			assert.equal(first.counts.watchpoints, 1);
			assert.equal(first.counts.observations, 1);
			assert.equal(first.counts.goals, 1);
			assert.equal(first.counts.examSimulations, 1);
			const afterFirst = dumpDb(db);

			// Identical source content under the same ids is idempotent.
			assert.doesNotThrow(() => importLegacyJsonToSqlite(baseDir, db));
			assert.deepEqual(dumpDb(db), afterFirst);

			const mutations: Array<[string, ProfileOverrides]> = [
				["chats", { chatTitle: "Changed Chat" }],
				["jobs", { jobStatus: "error" }],
				["competencies", { competencyTitle: "Changed Competency" }],
				["evidence", { evidenceSubject: "Physics" }],
				["watchpoints", { watchpointStatus: "resolved" }],
				["observations", { observationStatus: "dismissed" }],
				["curator-state", { curatorStatus: "error" }],
				["activity-index", { activityUpdatedAt: "2026-09-09T00:00:00.000Z" }],
				["goals", { goalTitle: "Changed Goal" }],
				["exam-sim", { examSimTitle: "Changed Simulation" }],
			];

			for (const [domain, overrides] of mutations) {
				const mutatedDir = makeTempDir(`lh-t7-conflict-${domain}-`);
				writeProfile(mutatedDir, overrides);
				assert.throws(
					() => importLegacyJsonToSqlite(mutatedDir, db),
					(err: unknown) => isLegacyErrorWithCode(err, "target_conflict"),
					`${domain}: a same-id row with different content must be rejected`,
				);
				assert.deepEqual(dumpDb(db), afterFirst, `${domain}: conflict must roll back every domain`);
			}

			// The handle stays usable and the original content can still be re-imported idempotently.
			assert.doesNotThrow(() => importLegacyJsonToSqlite(baseDir, db));
			assert.deepEqual(dumpDb(db), afterFirst);
		} finally {
			closeAppDb(dbDir);
		}
	});
});

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of createdDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
