import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-03-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;

import type {
	ActivityIndex,
	CompetencyRecord,
	CuratorRunState,
	EvidenceAdjustment,
	EvidenceEntry,
	LearnerObservation,
	Watchpoint,
} from "../src/core/contracts.ts";
import type { ActivityIndexStore, LearnerStore } from "../src/core/ports.ts";

const { createLearnerStore } = await import("../src/store/learner.ts");
const { createActivityIndexStore } = await import("../src/store/activity-index.ts");
const { closeAllAppDbs, getAppDb } = await import("../src/store/sqlite/db.ts");
const { createSqliteLearnerStore, enqueueSqliteLearnerWork } = await import("../src/store/sqlite/learner.ts");
const { createSqliteActivityIndexStore, enqueueSqliteActivityWork } = await import("../src/store/sqlite/activity-index.ts");
const { enqueueNamedSerialWork } = await import("../src/store/sqlite/queues.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");

const tempDirs: string[] = [BOOT_DATA_DIR];
const bootstrappedDirs = new Set<string>();

function ensureProfileBootstrapped(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) result.lease.release();
	bootstrappedDirs.add(dir);
}

function makeTempDir(prefix = "lh-m0-03-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function makeCompetency(id: string, subject = "Math", topic = "Algebra"): CompetencyRecord {
	const now = "2026-12-03T10:00:00.000Z";
	return {
		id,
		subject,
		topic,
		title: `${topic} (${id})`,
		aliases: [topic.toLowerCase()],
		goalIds: ["goal_1"],
		roadmapNodeIds: ["node_1"],
		createdAt: now,
		updatedAt: now,
	};
}

function makeEvidence(id: string, dedupeKey: string, competencyIds: string[] = ["comp_1"]): EvidenceEntry {
	return {
		id,
		dedupeKey,
		at: "2026-12-03T10:05:00.000Z",
		sourceKind: "practice",
		chatId: "chat_1",
		subject: "Math",
		topic: "Algebra",
		competencyIds,
		promptSummary: `Solve problem ${id}`,
		learnerAnswerSummary: "x = 2",
		original: {
			outcome: "solved",
			rung: "R0",
			missClass: null,
			verdict: "Solved independently",
			gradingMethod: "ai_assessment",
		},
		adjustments: [],
	};
}

function makeActivityIndex(updatedAt = "2026-12-03T10:00:00.000Z"): ActivityIndex {
	return {
		version: 1,
		rebuiltAt: "2026-12-03T09:00:00.000Z",
		updatedAt,
		sessionWatermarks: {
			chat_1: {
				updatedAt,
				messageCount: 4,
				subject: "Math",
				dayContributions: {
					"2026-12-03": {
						focusedMinutes: 12,
						turns: 2,
						practiceSolved: 1,
						practiceAttempts: 1,
						hours: { "10": 12 },
					},
				},
			},
		},
		examSimWatermarks: {},
		days: {
			"2026-12-03": {
				date: "2026-12-03",
				focusedMinutes: 12,
				turns: 2,
				practiceSolved: 1,
				practiceAttempts: 1,
				flashcardReviews: 0,
				examSimMinutes: 0,
				bySubjectMinutes: { Math: 12 },
				sessionIds: ["chat_1"],
			},
		},
		weekdayMinutes: [0, 0, 0, 12, 0, 0, 0],
		hourMinutes: Array.from({ length: 24 }, (_, h) => (h === 10 ? 12 : 0)),
	};
}

interface BackendFixture {
	name: "json" | "sqlite";
	setup: () => {
		learnerStore: LearnerStore;
		activityIndexStore: ActivityIndexStore;
		seedMalformedActivityIndex: () => void;
	};
}

const backends: BackendFixture[] = [
	{
		name: "json",
		setup: () => {
			const dir = makeTempDir("lh-m0-03-json-");
			const activityFile = path.join(dir, "activity-index.json");
			return {
				learnerStore: createLearnerStore(path.join(dir, "learner")),
				activityIndexStore: createActivityIndexStore(activityFile),
				seedMalformedActivityIndex: () => {
					fs.writeFileSync(activityFile, JSON.stringify({ version: 99, broken: true }), "utf8");
				},
			};
		},
	},
	{
		name: "sqlite",
		setup: () => {
			const dir = makeTempDir("lh-m0-03-sqlite-");
			ensureProfileBootstrapped(dir);
			return {
				learnerStore: createSqliteLearnerStore(dir),
				activityIndexStore: createSqliteActivityIndexStore(dir),
				seedMalformedActivityIndex: () => {
					const db = getAppDb(dir);
					db.prepare(
						"INSERT OR REPLACE INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)",
					).run("activity_index", new Date().toISOString(), JSON.stringify({ version: 99, broken: true }));
				},
			};
		},
	},
];

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of tempDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

for (const backend of backends) {
	describe(`M0-03 LearnerStore parity (${backend.name})`, () => {
		it("supports competency upsert, get, list, and full replacement", () => {
			const { learnerStore } = backend.setup();
			assert.deepEqual(learnerStore.listCompetencies(), []);
			assert.equal(learnerStore.getCompetency("missing"), null);

			const c1 = makeCompetency("comp_1", "Math", "Vectors");
			learnerStore.upsertCompetency(c1);
			assert.deepEqual(learnerStore.getCompetency("comp_1"), c1);

			const c1Updated: CompetencyRecord = {
				...c1,
				title: "Vector Spaces",
				updatedAt: "2026-12-03T11:00:00.000Z",
			};
			learnerStore.upsertCompetency(c1Updated);
			assert.equal(learnerStore.listCompetencies().length, 1);
			assert.equal(learnerStore.getCompetency("comp_1")?.title, "Vector Spaces");

			const c2 = makeCompetency("comp_2", "Physics", "Optics");
			const c3 = makeCompetency("comp_3", "Biology", "Cells");
			learnerStore.saveCompetencies([c2, c3]);
			assert.deepEqual(
				learnerStore.listCompetencies().map((c) => c.id),
				["comp_2", "comp_3"],
			);
			assert.equal(learnerStore.getCompetency("comp_1"), null);
		});

		it("deduplicates evidence strictly by dedupeKey on single append and batch append", () => {
			const { learnerStore } = backend.setup();
			assert.deepEqual(learnerStore.readEvidence(), []);
			assert.equal(learnerStore.getEvidence("ev_missing"), null);

			const ev1 = makeEvidence("ev_1", "chat_1:tc_1");
			const first = learnerStore.appendEvidence(ev1);
			assert.equal(first.created, true);
			assert.equal(first.entry.id, "ev_1");

			// Duplicate dedupeKey with different id MUST NOT create a second row
			const ev1Dup = makeEvidence("ev_1_dup", "chat_1:tc_1");
			const second = learnerStore.appendEvidence(ev1Dup);
			assert.equal(second.created, false);
			assert.equal(second.entry.id, "ev_1");
			assert.equal(learnerStore.readEvidence().length, 1);
			assert.equal(learnerStore.getEvidence("ev_1_dup"), null);

			// Empty batch is a safe no-op
			const emptyBatch = learnerStore.appendEvidenceBatch!([]);
			assert.deepEqual(emptyBatch, { created: [], total: 0 });

			// Batch containing existing key + intra-batch duplicate + two fresh entries
			const ev2 = makeEvidence("ev_2", "chat_1:tc_2", ["comp_1", "comp_2"]);
			const ev2IntraDup = makeEvidence("ev_2_dup", "chat_1:tc_2", ["comp_2"]);
			const ev3 = makeEvidence("ev_3", "chat_1:tc_3", ["comp_2"]);
			const batch = learnerStore.appendEvidenceBatch!([ev1Dup, ev2, ev2IntraDup, ev3]);
			assert.deepEqual(
				batch.created.map((e) => e.id),
				["ev_2", "ev_3"],
			);
			assert.equal(batch.total, 3);
			assert.deepEqual(
				learnerStore.readEvidence().map((e) => e.id),
				["ev_1", "ev_2", "ev_3"],
			);
		});

		it("appends immutable adjustments without ever mutating original assessment", () => {
			const { learnerStore } = backend.setup();
			const ev = makeEvidence("ev_adj_1", "chat_1:adj_1");
			learnerStore.appendEvidence(ev);

			const originalSnapshot = structuredClone(ev.original);

			const adj1: EvidenceAdjustment = {
				id: "adj_1",
				at: "2026-12-03T10:15:00.000Z",
				action: "override",
				reasonCategory: "unfair_grading",
				note: "Alternative method was valid",
				actor: "learner",
				isManualOverride: true,
				newAssessment: {
					outcome: "partial",
					rung: "R1",
					missClass: "execution",
					verdict: "Overridden",
					gradingMethod: "manual",
				},
			};
			const adj2: EvidenceAdjustment = {
				id: "adj_2",
				at: "2026-12-03T10:20:00.000Z",
				action: "exclude",
				reasonCategory: "typo",
				actor: "learner",
				isManualOverride: true,
			};

			const after1 = learnerStore.appendEvidenceAdjustment(ev.id, adj1);
			assert.ok(after1);
			assert.deepEqual(after1.original, originalSnapshot);
			assert.equal(after1.adjustments.length, 1);

			const after2 = learnerStore.appendEvidenceAdjustment(ev.id, adj2);
			assert.ok(after2);
			assert.deepEqual(after2.original, originalSnapshot);
			assert.deepEqual(
				after2.adjustments.map((a) => a.id),
				["adj_1", "adj_2"],
			);

			const reloaded = learnerStore.getEvidence(ev.id);
			assert.deepEqual(reloaded?.original, originalSnapshot);
			assert.equal(reloaded?.adjustments.length, 2);

			// Unknown evidence id returns null without disturbing existing entries
			assert.equal(learnerStore.appendEvidenceAdjustment("ev_unknown", adj1), null);
			assert.equal(learnerStore.readEvidence().length, 1);
		});

		it("supports saveEvidenceAll, watchpoints, observations, and curator state", () => {
			const { learnerStore } = backend.setup();
			assert.deepEqual(learnerStore.listWatchpoints(), []);
			assert.deepEqual(learnerStore.listObservations(), []);
			assert.deepEqual(learnerStore.readCuratorState(), {});

			const evA = makeEvidence("ev_a", "dk_a", ["comp_a"]);
			const evB = makeEvidence("ev_b", "dk_b", ["comp_b"]);
			learnerStore.appendEvidence(evA);
			learnerStore.saveEvidenceAll!([evB]);
			assert.deepEqual(
				learnerStore.readEvidence().map((e) => e.id),
				["ev_b"],
			);

			const wp: Watchpoint = {
				id: "wp_1",
				subject: "Math",
				topic: "Algebra",
				competencyIds: ["comp_b"],
				title: "Sign error",
				pattern: "Drops minus sign when distributing",
				missClass: "execution",
				status: "active",
				evidenceIds: ["ev_b"],
				createdAt: "2026-12-03T10:00:00.000Z",
				updatedAt: "2026-12-03T10:00:00.000Z",
				source: "deterministic",
			};
			learnerStore.saveWatchpoints([wp]);
			assert.deepEqual(learnerStore.listWatchpoints(), [wp]);
			learnerStore.saveWatchpoints([]);
			assert.deepEqual(learnerStore.listWatchpoints(), []);

			const obs: LearnerObservation = {
				id: "obs_1",
				kind: "effective_scaffold",
				scope: "topic",
				subject: "Math",
				topic: "Algebra",
				competencyIds: ["comp_b"],
				statement: "Short intermediate check reduces sign slips",
				falsificationCondition: "Sign slips persist even with intermediate checks",
				evidenceIds: ["ev_b"],
				status: "unconfirmed",
				createdAt: "2026-12-03T10:00:00.000Z",
				updatedAt: "2026-12-03T10:00:00.000Z",
			};
			learnerStore.saveObservations([obs]);
			assert.deepEqual(learnerStore.listObservations(), [obs]);

			const curator: CuratorRunState = {
				lastRunAt: "2026-12-03T10:30:00.000Z",
				lastContentFingerprint: "fp_123",
				lastStatus: "ok",
				lastSummary: "1 watchpoint updated",
				legacyRepairV080At: "2026-12-01T00:00:00.000Z",
			};
			learnerStore.writeCuratorState(curator);
			assert.deepEqual(learnerStore.readCuratorState(), curator);
		});
	});

	describe(`M0-03 ActivityIndexStore parity (${backend.name})`, () => {
		it("reads null when absent, round-trips valid index, clears cleanly, and ignores malformed payloads", () => {
			const { activityIndexStore, seedMalformedActivityIndex } = backend.setup();

			assert.equal(activityIndexStore.readIndex(), null);

			const idx1 = makeActivityIndex("2026-12-03T10:00:00.000Z");
			activityIndexStore.writeIndex(idx1);
			assert.deepEqual(activityIndexStore.readIndex(), idx1);

			const idx2 = makeActivityIndex("2026-12-03T11:30:00.000Z");
			activityIndexStore.writeIndex(idx2);
			assert.equal(activityIndexStore.readIndex()?.updatedAt, "2026-12-03T11:30:00.000Z");

			activityIndexStore.clearIndex();
			assert.equal(activityIndexStore.readIndex(), null);
			// Clearing an absent index must not throw
			activityIndexStore.clearIndex();

			seedMalformedActivityIndex();
			assert.equal(activityIndexStore.readIndex(), null);
		});
	});
}

describe("M0-03 SQLite-specific atomicity & evidence_competencies invariants", () => {
	it("rolls back both evidence and evidence_competencies cleanly when appendEvidenceBatch or saveEvidenceAll fails mid-batch", () => {
		const dir = makeTempDir("lh-m0-03-atomic-");
		ensureProfileBootstrapped(dir);
		const store = createSqliteLearnerStore(dir);
		const db = getAppDb(dir);

		// Seed initial evidence with two linked competencies (plus duplicate competency id to verify dedup)
		const seedEv = makeEvidence("ev_seed", "dk_seed", ["comp_seed_1", "comp_seed_2", "comp_seed_1"]);
		store.appendEvidence(seedEv);

		const seedLinks = (
			db.prepare("SELECT competency_id FROM evidence_competencies WHERE evidence_id = ? ORDER BY competency_id").all("ev_seed") as Array<{
				competency_id: string;
			}>
		).map((r) => r.competency_id);
		assert.deepEqual(seedLinks, ["comp_seed_1", "comp_seed_2"]);

		// Install real SQLite trigger that aborts on the 2nd item in a batch
		db.exec(`
			CREATE TEMP TRIGGER fail_on_boom_evidence
			BEFORE INSERT ON evidence
			WHEN NEW.id = 'ev_boom'
			BEGIN
				SELECT RAISE(ABORT, 'simulated-batch-crash');
			END;
		`);

		const evGood = makeEvidence("ev_good_1", "dk_good_1", ["comp_x", "comp_y"]);
		const evBoom = makeEvidence("ev_boom", "dk_boom", ["comp_z"]);

		// 1. appendEvidenceBatch failure leaves ZERO rows for ev_good_1 in evidence OR evidence_competencies
		assert.throws(() => store.appendEvidenceBatch!([evGood, evBoom]), /simulated-batch-crash/);
		assert.deepEqual(
			store.readEvidence().map((e) => e.id),
			["ev_seed"],
		);
		const allLinksAfterBatchFail = (
			db.prepare("SELECT evidence_id, competency_id FROM evidence_competencies ORDER BY evidence_id, competency_id").all() as Array<{
				evidence_id: string;
				competency_id: string;
			}>
		).map((r) => `${r.evidence_id}:${r.competency_id}`);
		assert.deepEqual(allLinksAfterBatchFail, ["ev_seed:comp_seed_1", "ev_seed:comp_seed_2"]);

		// 2. saveEvidenceAll failure preserves original ev_seed and its competency links intact
		assert.throws(() => store.saveEvidenceAll!([evGood, evBoom]), /simulated-batch-crash/);
		assert.deepEqual(
			store.readEvidence().map((e) => e.id),
			["ev_seed"],
		);
		const allLinksAfterReplaceFail = (
			db.prepare("SELECT evidence_id, competency_id FROM evidence_competencies ORDER BY evidence_id, competency_id").all() as Array<{
				evidence_id: string;
				competency_id: string;
			}>
		).map((r) => `${r.evidence_id}:${r.competency_id}`);
		assert.deepEqual(allLinksAfterReplaceFail, ["ev_seed:comp_seed_1", "ev_seed:comp_seed_2"]);

		// Drop trigger and confirm normal batch + saveEvidenceAll succeed cleanly afterward
		db.exec("DROP TRIGGER temp.fail_on_boom_evidence;");
		store.saveEvidenceAll!([evGood]);
		const finalLinks = (
			db.prepare("SELECT evidence_id, competency_id FROM evidence_competencies ORDER BY competency_id").all() as Array<{
				evidence_id: string;
				competency_id: string;
			}>
		).map((r) => `${r.evidence_id}:${r.competency_id}`);
		assert.deepEqual(finalLinks, ["ev_good_1:comp_x", "ev_good_1:comp_y"]);
	});
});

describe("M0-03 globalThis serial queues", () => {
	it("serializes concurrent async jobs strictly in FIFO order and keeps working after a rejected job", async () => {
		const trace: string[] = [];
		const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

		const p1 = enqueueSqliteLearnerWork(async () => {
			trace.push("start:1");
			await delay(35);
			trace.push("end:1");
			return "r1";
		});

		const p2 = enqueueSqliteLearnerWork(async () => {
			trace.push("start:2");
			await delay(5);
			trace.push("fail:2");
			throw new Error("job-2-failed");
		});

		const p3 = enqueueSqliteLearnerWork(async () => {
			trace.push("start:3");
			await delay(20);
			trace.push("end:3");
			return "r3";
		});

		const p4 = enqueueSqliteLearnerWork(async () => {
			trace.push("start:4");
			await delay(1);
			trace.push("end:4");
			return "r4";
		});

		assert.equal(await p1, "r1");
		await assert.rejects(p2, /job-2-failed/);
		assert.equal(await p3, "r3");
		assert.equal(await p4, "r4");

		assert.deepEqual(trace, [
			"start:1",
			"end:1",
			"start:2",
			"fail:2",
			"start:3",
			"end:3",
			"start:4",
			"end:4",
		]);
	});

	it("shares named queues via globalThis and recovers enqueueSqliteActivityWork after sync throw", async () => {
		const order: string[] = [];

		const qA = enqueueNamedSerialWork("learner", async () => {
			order.push("named:start");
			await new Promise((r) => setTimeout(r, 20));
			order.push("named:end");
		});
		const qB = enqueueSqliteLearnerWork(() => {
			order.push("helper:ran");
		});
		await Promise.all([qA, qB]);
		assert.deepEqual(order, ["named:start", "named:end", "helper:ran"]);

		const failedAct = enqueueSqliteActivityWork(() => {
			throw new Error("sync-boom");
		});
		const nextAct = enqueueSqliteActivityWork(() => "recovered");
		await assert.rejects(failedAct, /sync-boom/);
		assert.equal(await nextAct, "recovered");
	});
});
