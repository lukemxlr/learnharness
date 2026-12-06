import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import type { MockExamSimulation } from "../src/core/contracts/exam-sim.ts";
import type { LearningGoal } from "../src/core/contracts/goals.ts";
import type { CompetencyRecord, EvidenceEntry, LearnerObservation, Watchpoint } from "../src/core/contracts/learner.ts";

// Isolate LH_DATA_DIR BEFORE dynamic imports so real profiles are never touched.
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-audit-3-9-semantic-"));
process.env.LH_DATA_DIR = path.join(ROOT, "boot");

const { closeAllAppDbs, closeAppDb, resolveAppDbPath, verifyDbIntegrity } = await import("../src/store/sqlite/db.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { createSqliteChatStore } = await import("../src/store/sqlite/chats.ts");
const { createSqliteJobStore } = await import("../src/store/sqlite/jobs.ts");
const { createSqliteLearnerStore } = await import("../src/store/sqlite/learner.ts");
const { createSqliteGoalsStore } = await import("../src/store/sqlite/goals.ts");
const { createSqliteExamSimStore } = await import("../src/store/sqlite/exam-sim.ts");
const {
	EXAM_SIM_SUMMARY_PROJECTION_META_KEY,
	EXAM_SIM_SUMMARY_PROJECTION_VERSION,
} = await import("../src/store/exam-sim-summary.ts");
const { createBackupSnapshotV2Async, restoreFromArchiveSourceV2Async } = await import("../src/server/backups-v2.ts");

const CREATED_DIRS: string[] = [ROOT];

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of CREATED_DIRS.reverse()) {
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			/* best-effort cleanup */
		}
	}
});

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(ROOT, prefix));
	CREATED_DIRS.push(dir);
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

function identitySha256(bytes: Buffer | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function fingerprintTree(root: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (dir: string, rel: string): void => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			if (entry.name === ".profile.lock") continue;
			const relPath = rel ? `${rel}/${entry.name}` : entry.name;
			const absPath = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(absPath, relPath);
			} else {
				out[relPath] = identitySha256(fs.readFileSync(absPath));
			}
		}
	};
	walk(root, "");
	return out;
}

function makeGoal(id: string, title: string, updatedAt: string): LearningGoal {
	return {
		id,
		kind: "exam",
		title,
		subject: "Mathematics",
		examDate: "2026-07-15",
		status: "active",
		materials: [],
		scopeContract: {
			summary: title,
			includedTopics: ["Algebra"],
			excludedTopics: [],
			permittedAids: [],
			sourceAnchors: [],
		},
		modules: [{ id: "m1", title: "Module 1", order: 1 }],
		nodes: [
			{
				id: "n1",
				moduleId: "m1",
				title: "Linear equations",
				description: "Solve for x",
				operators: ["solve"],
				prerequisites: [],
				competencyIds: ["comp_in"],
				estimatedMinutes: 20,
			},
		],
		architectRounds: [],
		advisoryPivots: [],
		linkedSessionIds: [],
		linkedExamSimIds: [],
		createdAt: "2026-05-01T00:00:00.000Z",
		updatedAt,
	};
}

function makeExamSim(id: string, goalId: string, updatedAt: string): MockExamSimulation {
	return {
		id,
		title: "Semantic validation simulation",
		subject: "Mathematics",
		goalId,
		sourceMode: "goal_scope",
		status: "graded",
		durationMinutes: 60,
		permittedAids: [],
		instructions: "Show all work.",
		tasks: [
			{
				id: "t1",
				number: 1,
				title: "Solve",
				prompt: "Solve x + 1 = 2.",
				maxPoints: 10,
				estimatedMinutes: 30,
				operators: ["solve"],
				competencyIds: ["comp_in"],
			},
		],
		answers: {},
		submittedAt: updatedAt,
		elapsedSeconds: 600,
		grading: {
			gradedAt: updatedAt,
			model: "openai:gpt-4.1",
			totalMaxPoints: 10,
			totalAwardedPoints: 8,
			provisionalRatio: 0.8,
			needsReviewCount: 0,
			overallFeedback: "Good.",
			taskResults: [
				{
					taskId: "t1",
					maxPoints: 10,
					awardedPoints: 8,
					errorSplit: { conceptual: 0, execution: 2, careless: 0, omitted: 0 },
					needsReview: false,
					criteria: [],
					summaryFeedback: "Solid.",
					clarifications: [],
				},
			],
		},
		createdAt: "2026-05-01T00:00:00.000Z",
		updatedAt,
	};
}

function seedProfile(dataDir: string, marker: string): void {
	fs.mkdirSync(dataDir, { recursive: true });
	ensureProfileBootstrapped(dataDir);
	fs.writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ version: 1, marker }), "utf8");

	const goalId = `goal_${marker}`;
	const competencyId = `comp_${marker}`;
	const evidenceId = `ev_${marker}`;
	const watchpointId = `wp_${marker}`;
	const observationId = `obs_${marker}`;
	const simId = `sim_${marker}`;
	const at = "2026-05-01T10:00:00.000Z";

	const chat = createSqliteChatStore(dataDir).createChat(`Chat ${marker}`, undefined, {
		goalId,
		subject: "Mathematics",
		topic: "Algebra",
	});
	const chatId = chat.id;
	createSqliteJobStore(dataDir).createJob({
		kind: "research",
		chatId,
		toolCallId: `tc_${marker}`,
		activity: `activity_${marker}`,
	});

	const competency: CompetencyRecord = {
		id: competencyId,
		subject: "Mathematics",
		topic: "Algebra",
		title: `Competency ${marker}`,
		aliases: [],
		goalIds: [goalId],
		roadmapNodeIds: ["n1"],
		createdAt: at,
		updatedAt: at,
	};
	const learner = createSqliteLearnerStore(dataDir);
	learner.upsertCompetency(competency);

	const evidence: EvidenceEntry = {
		id: evidenceId,
		dedupeKey: `dedupe:${marker}`,
		at,
		sourceKind: "quiz",
		chatId,
		goalId,
		subject: "Mathematics",
		topic: "Algebra",
		competencyIds: [competencyId],
		promptSummary: `Prompt ${marker}`,
		original: {
			outcome: "solved",
			rung: "R0",
			missClass: null,
			score: 1,
			verdict: "Correct",
			gradingMethod: "ai_assessment",
		},
		adjustments: [],
	};
	learner.appendEvidence(evidence);

	const watchpoint: Watchpoint = {
		id: watchpointId,
		subject: "Mathematics",
		topic: "Algebra",
		competencyIds: [competencyId],
		title: `Watchpoint ${marker}`,
		pattern: "Drops a sign",
		missClass: "careless",
		status: "active",
		evidenceIds: [evidenceId],
		createdAt: at,
		updatedAt: at,
		source: "deterministic",
	};
	learner.saveWatchpoints([watchpoint]);

	const observation: LearnerObservation = {
		id: observationId,
		kind: "observed_pattern",
		scope: "topic",
		subject: "Mathematics",
		topic: "Algebra",
		competencyIds: [competencyId],
		statement: `Observation ${marker}`,
		falsificationCondition: "Give a correct independent answer",
		evidenceIds: [evidenceId],
		status: "unconfirmed",
		createdAt: at,
		updatedAt: at,
	};
	learner.saveObservations([observation]);
	learner.writeCuratorState({ lastRunAt: at, lastStatus: "ok" });

	createSqliteGoalsStore(dataDir).saveGoal(makeGoal(goalId, `Goal ${marker}`, at));
	createSqliteExamSimStore(dataDir).saveSimulation(makeExamSim(simId, goalId, at));

	closeAppDb(dataDir);
}

function mutateDb(dataDir: string, mutate: (db: DatabaseSync) => void): void {
	closeAppDb(dataDir);
	const db = new DatabaseSync(resolveAppDbPath(dataDir));
	try {
		mutate(db);
	} finally {
		db.close();
	}
}

async function archiveWithMutation(
	prefix: string,
	mutate: (db: DatabaseSync) => void,
): Promise<string> {
	const incomingDir = makeTempDir(prefix);
	seedProfile(incomingDir, "in");
	mutateDb(incomingDir, mutate);
	const integrity = verifyDbIntegrity(resolveAppDbPath(incomingDir));
	assert.equal(integrity.ok, true, `corrupt fixture must stay physically intact: ${integrity.details.join("; ")}`);
	const snapshot = await createBackupSnapshotV2Async({ dataDir: incomingDir, reason: "manual", includeLibrary: false });
	return path.join(incomingDir, ".backups", `${snapshot.id}.tar.gz`);
}

function makeTarget(marker: string): string {
	const targetDir = makeTempDir(`target-${marker}-`);
	seedProfile(targetDir, marker);
	fs.writeFileSync(path.join(targetDir, "target-marker.txt"), marker, "utf8");
	return targetDir;
}

type RestoreMode = "replace" | "merge";
type RestoreVariant = "replace-live" | "merge-live" | "merge-dry-run";

function variantSpec(variant: RestoreVariant): { mode: RestoreMode; dryRun: boolean } {
	if (variant === "replace-live") return { mode: "replace", dryRun: false };
	if (variant === "merge-live") return { mode: "merge", dryRun: false };
	return { mode: "merge", dryRun: true };
}

async function assertIncomingRejected(
	archivePath: string,
	variant: RestoreVariant,
	targetLabel: string,
): Promise<void> {
	const { mode, dryRun } = variantSpec(variant);
	const targetDir = makeTarget(targetLabel);
	const before = fingerprintTree(targetDir);
	await assert.rejects(
		restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir,
			mode,
			dryRun,
			safetyReason: "pre-restore",
		}),
		/semantic validation/,
		`${targetLabel} must reject the semantically invalid archive`,
	);
	assert.deepEqual(fingerprintTree(targetDir), before, `${targetLabel} must leave the live target unchanged`);
}

const ALL_VARIANTS: RestoreVariant[] = ["replace-live", "merge-live", "merge-dry-run"];

async function assertRejectedForAllVariants(prefix: string, mutate: (db: DatabaseSync) => void): Promise<void> {
	const archivePath = await archiveWithMutation(prefix, mutate);
	for (const variant of ALL_VARIANTS) {
		await assertIncomingRejected(archivePath, variant, `${prefix}-${variant}`);
	}
}

describe("M0 Audit 3.9: semantic JSON payload validation before activation", () => {
	it("rejects unreadable grading errorSplit with a current consistent summary before activation", async () => {
		for (const value of [null, { conceptual: "0", execution: 2, careless: 0, omitted: 0 }, { conceptual: 0, execution: 2, careless: 0 }]) {
			await assertRejectedForAllVariants("grading-error-split", (db) => {
				db.prepare("UPDATE exam_simulations SET payload_json = json_set(payload_json, '$.grading.taskResults[0].errorSplit', json(?)) WHERE id = 'sim_in'")
					.run(JSON.stringify(value));
			});
		}
	});

	it("rejects unreadable grading criteria and clarifications before activation", async () => {
		for (const field of ["criteria", "clarifications"]) {
			for (const value of [null, [null]]) {
				await assertRejectedForAllVariants(`grading-${field}-${value === null ? "null" : "entry"}`, (db) => {
					db.prepare("UPDATE exam_simulations SET payload_json = json_set(payload_json, ?, json(?)) WHERE id = 'sim_in'")
						.run(`$.grading.taskResults[0].${field}`, JSON.stringify(value));
				});
			}
		}
	});

	it("rejects invalid JSON syntax in goals for replace, merge and merge dry-run without touching the target", async () => {
		await assertRejectedForAllVariants("invalid-json", (db) => {
			db.prepare("UPDATE goals SET payload_json = ? WHERE id = 'goal_in'").run("{not-valid-json");
		});
	});

	it("rejects null, array and missing-required-field payloads for goals, exam sims, evidence and competencies", async () => {
		await assertRejectedForAllVariants("goals-null", (db) => {
			db.prepare("UPDATE goals SET payload_json = 'null' WHERE id = 'goal_in'").run();
		});
		await assertRejectedForAllVariants("sims-array", (db) => {
			db.prepare("UPDATE exam_simulations SET payload_json = '[]' WHERE id = 'sim_in'").run();
		});
		await assertRejectedForAllVariants("evidence-missing", (db) => {
			db.prepare("UPDATE evidence SET payload_json = ? WHERE id = 'ev_in'").run(JSON.stringify({ id: "ev_in" }));
		});
		await assertRejectedForAllVariants("competency-missing", (db) => {
			db.prepare("UPDATE competencies SET payload_json = ? WHERE id = 'comp_in'").run(
				JSON.stringify({ id: "comp_in" }),
			);
		});
	});

	it("rejects unreadable nested arrays/objects and payload IDs that do not match the row", async () => {
		await assertRejectedForAllVariants("goal-nested-null", (db) => {
			const row = db.prepare("SELECT payload_json FROM goals WHERE id = 'goal_in'").get() as { payload_json: string };
			const payload = JSON.parse(row.payload_json) as LearningGoal;
			(payload.nodes as unknown[]) = [null];
			db.prepare("UPDATE goals SET payload_json = ? WHERE id = 'goal_in'").run(JSON.stringify(payload));
		});
		await assertRejectedForAllVariants("sim-nested-null", (db) => {
			const row = db.prepare("SELECT payload_json FROM exam_simulations WHERE id = 'sim_in'").get() as {
				payload_json: string;
			};
			const payload = JSON.parse(row.payload_json) as MockExamSimulation;
			(payload.tasks as unknown[]) = [null];
			db.prepare("UPDATE exam_simulations SET payload_json = ? WHERE id = 'sim_in'").run(JSON.stringify(payload));
		});
		await assertRejectedForAllVariants("competency-id-mismatch", (db) => {
			const row = db.prepare("SELECT payload_json FROM competencies WHERE id = 'comp_in'").get() as {
				payload_json: string;
			};
			const payload = JSON.parse(row.payload_json) as CompetencyRecord;
			payload.id = "comp_other";
			db.prepare("UPDATE competencies SET payload_json = ? WHERE id = 'comp_in'").run(JSON.stringify(payload));
		});
	});

	it("rejects an inconsistent stored ExamSim summary against the single payload projection", async () => {
		await assertRejectedForAllVariants("summary-mismatch", (db) => {
			db.prepare(
				"UPDATE exam_simulations SET summary_json = json_set(summary_json, '$.needsReviewCount', 7) WHERE id = 'sim_in'",
			).run();
		});
	});

	it("validates chats, chat messages, jobs, watchpoints, observations and kv_state JSON columns", async () => {
		const cases: Array<{ name: string; mutate: (db: DatabaseSync) => void }> = [
			{
				name: "chat-learning-context",
				mutate: (db) => {
					const chat = db.prepare("SELECT id FROM chats LIMIT 1").get() as { id: string };
					db.prepare("UPDATE chats SET learning_context_json = ? WHERE id = ?").run("[]", chat.id);
				},
			},
			{
				name: "chat-tree-nested-null",
				mutate: (db) => {
					const chat = db.prepare("SELECT id FROM chats LIMIT 1").get() as { id: string };
					db.prepare("UPDATE chats SET tree_json = ? WHERE id = ?").run(
						JSON.stringify({ nodes: [null], edges: [], version: 1 }),
						chat.id,
					);
				},
			},
			{
				name: "chat-messages-invalid-json",
				mutate: (db) => {
					const chat = db.prepare("SELECT id FROM chats LIMIT 1").get() as { id: string };
					db.prepare("UPDATE chat_messages SET messages_json = ? WHERE chat_id = ?").run("{bad", chat.id);
				},
			},
			{
				name: "job-missing-activity",
				mutate: (db) => {
					const row = db.prepare("SELECT id, payload_json FROM jobs LIMIT 1").get() as
						| { id: string; payload_json: string }
						| undefined;
					assert.ok(row, "seeded job row must exist");
					const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
					delete payload.activity;
					db.prepare("UPDATE jobs SET payload_json = ? WHERE id = ?").run(JSON.stringify(payload), row.id);
				},
			},
			{
				name: "watchpoint-null",
				mutate: (db) =>
					db.prepare("UPDATE watchpoints SET payload_json = 'null' WHERE id = 'wp_in'").run(),
			},
			{
				name: "observation-array",
				mutate: (db) =>
					db.prepare("UPDATE observations SET payload_json = '[]' WHERE id = 'obs_in'").run(),
			},
			{
				name: "kv-state-invalid-json",
				mutate: (db) =>
					db.prepare("UPDATE kv_state SET payload_json = '{oops' WHERE key = 'curator_state'").run(),
			},
		];
		for (const testCase of cases) {
			await assertRejectedForAllVariants(testCase.name, testCase.mutate);
		}
	});

	it("rejects a corrupt live target on merge instead of hiding it by overwriting", async () => {
		const validIncomingDir = makeTempDir("target-corrupt-incoming-");
		seedProfile(validIncomingDir, "in");
		const snapshot = await createBackupSnapshotV2Async({
			dataDir: validIncomingDir,
			reason: "manual",
			includeLibrary: false,
		});
		const archivePath = path.join(validIncomingDir, ".backups", `${snapshot.id}.tar.gz`);

		for (const dryRun of [true, false] as const) {
			const targetMarker = `corrupt-target-${dryRun ? "dry" : "live"}`;
			const targetDir = makeTarget(targetMarker);
			const targetGoalId = `goal_${targetMarker}`;
			mutateDb(targetDir, (db) => {
				db.prepare("UPDATE goals SET payload_json = 'null' WHERE id = ?").run(targetGoalId);
			});

			await assert.rejects(
				restoreFromArchiveSourceV2Async({
					source: archivePath,
					targetDir,
					mode: "merge",
					dryRun,
					safetyReason: "pre-restore",
				}),
				/semantic validation/,
				"merge must reject a semantically corrupt live target",
			);

			const db = new DatabaseSync(resolveAppDbPath(targetDir), { readOnly: true });
			try {
				const row = db.prepare("SELECT payload_json FROM goals WHERE id = ?").get(targetGoalId) as {
					payload_json: string;
				};
				assert.equal(row.payload_json, "null", "merge must not overwrite the corrupt target record");
			} finally {
				db.close();
			}
			assert.equal(fs.readFileSync(path.join(targetDir, "target-marker.txt"), "utf8"), targetMarker);
		}
	});

	it("accepts valid profiles through replace, merge and merge dry-run", async () => {
		const validIncomingDir = makeTempDir("valid-incoming-");
		seedProfile(validIncomingDir, "in");
		const snapshot = await createBackupSnapshotV2Async({
			dataDir: validIncomingDir,
			reason: "manual",
			includeLibrary: false,
		});
		const archivePath = path.join(validIncomingDir, ".backups", `${snapshot.id}.tar.gz`);

		const replaceTarget = makeTarget("valid-replace");
		const replaceResult = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir: replaceTarget,
			mode: "replace",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		assert.equal(replaceResult.mode, "replace");
		assert.equal(createSqliteGoalsStore(replaceTarget).listGoals().length, 1);

		const mergeTarget = makeTarget("valid-merge");
		await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir: mergeTarget,
			mode: "merge",
			dryRun: false,
			safetyReason: "pre-restore",
		});
		assert.ok(createSqliteGoalsStore(mergeTarget).listGoals().some((goal) => goal.id === "goal_in"));

		const dryTarget = makeTarget("valid-dry");
		const dryResult = await restoreFromArchiveSourceV2Async({
			source: archivePath,
			targetDir: dryTarget,
			mode: "merge",
			dryRun: true,
			safetyReason: "pre-restore",
		});
		assert.equal(dryResult.dryRun, true);
	});

	it("keeps missing or stale ExamSim summary projection markers compatible with the T10 rebuild contract", async () => {
		for (const markerMode of ["missing", "stale"] as const) {
			const incomingDir = makeTempDir(`summary-marker-${markerMode}-`);
			seedProfile(incomingDir, "in");
			mutateDb(incomingDir, (db) => {
				// Stale/missing markers make the stored summary untrusted derived data; the T10
				// reader rebuilds it from payload_json without parsing the old value.
				db.prepare("UPDATE exam_simulations SET summary_json = '{stale-summary' WHERE id = 'sim_in'").run();
				if (markerMode === "missing") {
					db.prepare("DELETE FROM schema_meta WHERE key = ?").run(EXAM_SIM_SUMMARY_PROJECTION_META_KEY);
				} else {
					db.prepare("UPDATE schema_meta SET value = ? WHERE key = ?").run(
						String(EXAM_SIM_SUMMARY_PROJECTION_VERSION - 1),
						EXAM_SIM_SUMMARY_PROJECTION_META_KEY,
					);
				}
			});
			const snapshot = await createBackupSnapshotV2Async({
				dataDir: incomingDir,
				reason: "manual",
				includeLibrary: false,
			});
			const archivePath = path.join(incomingDir, ".backups", `${snapshot.id}.tar.gz`);

			const targetDir = makeTarget(`marker-${markerMode}`);
			await restoreFromArchiveSourceV2Async({
				source: archivePath,
				targetDir,
				mode: "replace",
				dryRun: false,
				safetyReason: "pre-restore",
			});
			// A stale/missing marker means the stored summary is derived cache data; the
			// reader rebuilds it from payload_json instead of the restore rejecting it.
			const summaries = createSqliteExamSimStore(targetDir).listSimulations();
			assert.equal(summaries.length, 1);
			assert.equal(summaries[0]!.needsReviewCount, 0);
		}
	});
});
