import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type {
	EvidenceAdjustment,
	EvidenceEntry,
	LearnerObservation,
	Watchpoint,
} from "../src/core/contracts/learner.ts";
import { effectiveAssessmentOf, isEvidenceExcluded } from "../src/core/contracts/learner.ts";

// Isolate LH_DATA_DIR BEFORE dynamic store imports so real profiles are never touched.
const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-audit-3-6-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;

const { closeAllAppDbs, closeAppDb } = await import("../src/store/sqlite/db.ts");
const { createSqliteLearnerStore } = await import("../src/store/sqlite/learner.ts");
const { createBackupSnapshotV2Async, restoreFromArchiveSourceV2Async } = await import("../src/server/backups-v2.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");

const createdDirs: string[] = [BOOT_DATA_DIR];
const bootstrappedDirs = new Set<string>();

function ensureProfileBootstrapped(dir: string): void {
	if (bootstrappedDirs.has(dir)) return;
	const result = bootstrapProfileStorage(dir);
	assert.equal(result.ok, true, result.ok ? "" : `bootstrap failed (${result.code}): ${result.error}`);
	if (result.ok) result.lease.release();
	bootstrappedDirs.add(dir);
}

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	createdDirs.push(dir);
	ensureProfileBootstrapped(dir);
	return dir;
}

function makeEvidence(overrides: Partial<EvidenceEntry> & Pick<EvidenceEntry, "id" | "dedupeKey">): EvidenceEntry {
	return {
		at: "2026-05-01T10:00:00.000Z",
		sourceKind: "quiz",
		subject: "Math",
		topic: "Algebra",
		competencyIds: [],
		promptSummary: "Solve x",
		original: {
			outcome: "solved",
			rung: "R0",
			missClass: null,
			score: 1,
			verdict: "ok",
			gradingMethod: "ai_assessment",
		},
		adjustments: [],
		...overrides,
	};
}

function makeAdjustment(
	overrides: Partial<EvidenceAdjustment> & Pick<EvidenceAdjustment, "id" | "action">,
): EvidenceAdjustment {
	return {
		at: "2026-05-10T00:00:00.000Z",
		reasonCategory: "other",
		actor: "learner",
		isManualOverride: true,
		...overrides,
	};
}

function makeWatchpoint(overrides: Partial<Watchpoint> & Pick<Watchpoint, "id">): Watchpoint {
	return {
		subject: "Math",
		topic: "Algebra",
		competencyIds: [],
		title: "Sign errors",
		pattern: "Drops negative root",
		missClass: "execution",
		status: "active",
		evidenceIds: [],
		createdAt: "2026-05-01T00:00:00.000Z",
		updatedAt: "2026-05-01T00:00:00.000Z",
		source: "deterministic",
		...overrides,
	};
}

function makeObservation(overrides: Partial<LearnerObservation> & Pick<LearnerObservation, "id">): LearnerObservation {
	return {
		kind: "effective_scaffold",
		scope: "subject",
		subject: "Math",
		competencyIds: [],
		statement: "Works better with a scaffold",
		falsificationCondition: "Solves it unaided",
		evidenceIds: [],
		status: "unconfirmed",
		createdAt: "2026-05-01T00:00:00.000Z",
		updatedAt: "2026-05-01T00:00:00.000Z",
		...overrides,
	};
}

async function createArchive(dataDir: string): Promise<string> {
	const snap = await createBackupSnapshotV2Async({ dataDir, reason: "manual", includeLibrary: false });
	return path.join(dataDir, ".backups", `${snap.id}.tar.gz`);
}

async function mergeArchive(archivePath: string, targetDir: string): Promise<void> {
	await restoreFromArchiveSourceV2Async({
		source: archivePath,
		targetDir,
		mode: "merge",
		dryRun: false,
		safetyReason: "pre-restore",
	});
}

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of createdDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("M0 Audit 3.6: evidence merge ID remapping and correction ordering", () => {
	it("preserves target references when an incoming evidence ID names different target evidence", async () => {
		const targetDir = makeTempDir("lh-m0-namespace-target-");
		const incomingDir = makeTempDir("lh-m0-namespace-incoming-");
		const target = createSqliteLearnerStore(targetDir);
		const incoming = createSqliteLearnerStore(incomingDir);
		target.appendEvidence(makeEvidence({ id: "collision", dedupeKey: "target-only" }));
		target.appendEvidence(makeEvidence({ id: "canonical", dedupeKey: "shared" }));
		target.saveWatchpoints([makeWatchpoint({ id: "wp", evidenceIds: ["collision"], status: "resolved", resolvedByEvidenceId: "collision", updatedAt: "2026-06-01T00:00:00.000Z" })]);
		target.saveObservations([makeObservation({ id: "obs", evidenceIds: ["collision"] })]);
		incoming.appendEvidence(makeEvidence({ id: "collision", dedupeKey: "shared" }));
		incoming.saveWatchpoints([makeWatchpoint({ id: "wp", evidenceIds: ["collision"] })]);
		incoming.saveObservations([makeObservation({ id: "obs", evidenceIds: ["collision"] })]);
		const archive = await createArchive(incomingDir);
		for (let pass = 0; pass < 2; pass++) {
			await mergeArchive(archive, targetDir);
			const merged = createSqliteLearnerStore(targetDir);
			const watchpoint = merged.listWatchpoints()[0];
			const observation = merged.listObservations()[0];
			assert.ok(watchpoint);
			assert.ok(observation);
			assert.deepEqual(watchpoint.evidenceIds, ["collision", "canonical"]);
			assert.equal(watchpoint.resolvedByEvidenceId, "collision");
			assert.deepEqual(observation.evidenceIds, ["collision", "canonical"]);
		}
		closeAppDb(targetDir);
		closeAppDb(incomingDir);
	});

	it("keeps the target evidence ID on dedupeKey matches and remaps every dependent evidenceId idempotently", async () => {
		const targetDir = makeTempDir("lh-m0-audit-3-6-remap-target-");
		const incomingDir = makeTempDir("lh-m0-audit-3-6-remap-incoming-");
		const target = createSqliteLearnerStore(targetDir);
		const incoming = createSqliteLearnerStore(incomingDir);

		target.appendEvidence(makeEvidence({ id: "ev_target", dedupeKey: "shared:1" }));
		target.appendEvidence(makeEvidence({ id: "ev_target_only", dedupeKey: "target-only:1" }));
		// Simulates a dependent record left behind by a pre-fix merge: it still points at the source ID.
		target.saveWatchpoints([makeWatchpoint({ id: "wp_shared", evidenceIds: ["ev_target", "ev_source"] })]);
		target.saveObservations([makeObservation({ id: "obs_shared", evidenceIds: ["ev_target", "ev_source"] })]);

		incoming.appendEvidence(
			makeEvidence({
				id: "ev_source",
				dedupeKey: "shared:1",
				original: {
					outcome: "incorrect",
					rung: "R1",
					missClass: "execution",
					score: 0,
					verdict: "incoming",
					gradingMethod: "ai_assessment",
				},
				adjustments: [
					{
						id: "adj_incoming",
						at: "2026-05-02T10:05:00.000Z",
						action: "re_evaluate",
						reasonCategory: "misinterpreted",
						actor: "ai_reevaluator",
						isManualOverride: false,
						newAssessment: {
							outcome: "solved",
							rung: "R0",
							missClass: null,
							score: 1,
							verdict: "fixed",
							gradingMethod: "ai_assessment",
						},
					},
				],
			}),
		);
		incoming.appendEvidence(makeEvidence({ id: "ev_source_only", dedupeKey: "incoming-only:1" }));
		incoming.saveWatchpoints([
			makeWatchpoint({
				id: "wp_shared",
				evidenceIds: ["ev_source", "ev_source_only"],
				updatedAt: "2026-05-02T00:00:00.000Z",
			}),
		]);
		incoming.saveObservations([
			makeObservation({
				id: "obs_shared",
				evidenceIds: ["ev_source", "ev_source_only"],
				updatedAt: "2026-05-02T00:00:00.000Z",
			}),
		]);

		const archivePath = await createArchive(incomingDir);
		await mergeArchive(archivePath, targetDir);

		const merged = createSqliteLearnerStore(targetDir);
		const resolvable = new Set(merged.readEvidence().map((entry) => entry.id));
		assert.deepEqual([...resolvable].sort(), ["ev_source_only", "ev_target", "ev_target_only"]);
		assert.equal(merged.getEvidence("ev_source"), null, "source evidence ID must not survive a dedupeKey match");

		const mergedEvidence = merged.getEvidence("ev_target");
		assert.equal(mergedEvidence?.original.outcome, "solved", "target original must stay immutable");
		assert.deepEqual(mergedEvidence?.adjustments.map((adj) => adj.id), ["adj_incoming"]);

		const mergedWatchpoint = merged.listWatchpoints().find((wp) => wp.id === "wp_shared");
		assert.deepEqual(mergedWatchpoint?.evidenceIds, ["ev_target", "ev_source_only"]);
		assert.ok(mergedWatchpoint?.evidenceIds.every((id) => resolvable.has(id)));

		const mergedObservation = merged.listObservations().find((obs) => obs.id === "obs_shared");
		assert.deepEqual(mergedObservation?.evidenceIds, ["ev_target", "ev_source_only"]);
		assert.ok(mergedObservation?.evidenceIds.every((id) => resolvable.has(id)));

		// Re-merging the exact same archive must be a no-op for evidence, adjustments, and remapped references.
		await mergeArchive(archivePath, targetDir);
		const mergedAgain = createSqliteLearnerStore(targetDir);
		const resolvableAgain = new Set(mergedAgain.readEvidence().map((entry) => entry.id));
		assert.deepEqual([...resolvableAgain].sort(), ["ev_source_only", "ev_target", "ev_target_only"]);
		assert.deepEqual(mergedAgain.getEvidence("ev_target")?.adjustments.map((adj) => adj.id), ["adj_incoming"]);
		assert.deepEqual(
			mergedAgain.listWatchpoints().find((wp) => wp.id === "wp_shared")?.evidenceIds,
			["ev_target", "ev_source_only"],
		);
		assert.deepEqual(
			mergedAgain.listObservations().find((obs) => obs.id === "obs_shared")?.evidenceIds,
			["ev_target", "ev_source_only"],
		);

		closeAppDb(targetDir);
		closeAppDb(incomingDir);
	});

	it("keeps a backdated restore correction effective after an exclude instead of sorting corrections by at", async () => {
		const targetDir = makeTempDir("lh-m0-audit-3-6-restore-target-");
		const incomingDir = makeTempDir("lh-m0-audit-3-6-restore-incoming-");
		const target = createSqliteLearnerStore(targetDir);
		const incoming = createSqliteLearnerStore(incomingDir);

		target.appendEvidence(
			makeEvidence({
				id: "ev_shared",
				dedupeKey: "shared:2",
				adjustments: [
					{
						id: "adj_exclude",
						at: "2026-05-10T00:00:00.000Z",
						action: "exclude",
						reasonCategory: "off_topic",
						actor: "learner",
						isManualOverride: true,
					},
				],
			}),
		);
		incoming.appendEvidence(
			makeEvidence({
				id: "ev_source",
				dedupeKey: "shared:2",
				adjustments: [
					{
						id: "adj_restore",
						// Deliberately backdated: sorting by `at` would put it before the exclude.
						at: "2026-05-01T00:00:00.000Z",
						action: "restore",
						reasonCategory: "other",
						actor: "learner",
						isManualOverride: true,
					},
				],
			}),
		);

		const archivePath = await createArchive(incomingDir);
		await mergeArchive(archivePath, targetDir);

		const merged = createSqliteLearnerStore(targetDir).getEvidence("ev_shared");
		assert.ok(merged);
		assert.deepEqual(merged.adjustments.map((adj) => adj.id), ["adj_exclude", "adj_restore"]);
		assert.equal(isEvidenceExcluded(merged), false, "restore must win over the preceding exclude");
		const effective = effectiveAssessmentOf(merged);
		assert.equal(effective.assessment.outcome, "solved");
		assert.equal(effective.wasAdjusted, true);

		await mergeArchive(archivePath, targetDir);
		const mergedAgain = createSqliteLearnerStore(targetDir).getEvidence("ev_shared");
		assert.ok(mergedAgain);
		assert.deepEqual(mergedAgain.adjustments.map((adj) => adj.id), ["adj_exclude", "adj_restore"]);
		assert.equal(isEvidenceExcluded(mergedAgain), false);

		closeAppDb(targetDir);
		closeAppDb(incomingDir);
	});

	it("rejects a same-ID correction with a different payload atomically and leaves the target profile unchanged", async () => {
		const targetDir = makeTempDir("lh-m0-audit-3-6-conflict-target-");
		const incomingDir = makeTempDir("lh-m0-audit-3-6-conflict-incoming-");
		const target = createSqliteLearnerStore(targetDir);
		const incoming = createSqliteLearnerStore(incomingDir);

		target.appendEvidence(
			makeEvidence({
				id: "ev_shared",
				dedupeKey: "shared:3",
				adjustments: [
					{
						id: "adj_conflict",
						at: "2026-05-10T00:00:00.000Z",
						action: "exclude",
						reasonCategory: "off_topic",
						note: "target payload",
						actor: "learner",
						isManualOverride: true,
					},
				],
			}),
		);
		target.saveWatchpoints([makeWatchpoint({ id: "wp_target", evidenceIds: ["ev_shared"] })]);
		incoming.appendEvidence(
			makeEvidence({
				id: "ev_source",
				dedupeKey: "shared:3",
				adjustments: [
					{
						id: "adj_conflict",
						at: "2026-05-10T00:00:00.000Z",
						action: "restore",
						reasonCategory: "other",
						note: "incoming payload",
						actor: "learner",
						isManualOverride: true,
					},
				],
			}),
		);

		const before = createSqliteLearnerStore(targetDir);
		const beforeEvidence = before.getEvidence("ev_shared");
		const beforeWatchpoints = before.listWatchpoints();

		const archivePath = await createArchive(incomingDir);
		await assert.rejects(
			() => mergeArchive(archivePath, targetDir),
			/adjustment.*conflict|conflict.*adjustment/i,
			"same correction ID with a different payload must be rejected",
		);

		const after = createSqliteLearnerStore(targetDir);
		assert.deepEqual(after.getEvidence("ev_shared"), beforeEvidence);
		assert.deepEqual(after.listWatchpoints(), beforeWatchpoints);
		assert.equal(after.readEvidence().length, 1);

		closeAppDb(targetDir);
		closeAppDb(incomingDir);
	});

	it("keeps a backdated restore effective when the merged profile is merged back", async () => {
		const dirA = makeTempDir("lh-m0-audit-3-6-direction-a-");
		const dirB = makeTempDir("lh-m0-audit-3-6-direction-b-");
		const a = createSqliteLearnerStore(dirA);
		const b = createSqliteLearnerStore(dirB);

		// A restored the shared logical evidence locally; B excluded it locally.
		a.appendEvidence(
			makeEvidence({
				id: "ev_a",
				dedupeKey: "shared:direction",
				adjustments: [makeAdjustment({ id: "adj_restore", at: "2026-05-01T00:00:00.000Z", action: "restore" })],
			}),
		);
		b.appendEvidence(
			makeEvidence({
				id: "ev_b",
				dedupeKey: "shared:direction",
				adjustments: [makeAdjustment({ id: "adj_exclude", action: "exclude" })],
			}),
		);

		const archiveA = await createArchive(dirA);

		const assertMerged = (evidence: EvidenceEntry | null, label: string): void => {
			assert.ok(evidence, label);
			assert.deepEqual(
				evidence.adjustments.map((adj) => adj.id),
				["adj_exclude", "adj_restore"],
				label,
			);
			assert.equal(isEvidenceExcluded(evidence), false, `${label}: restore must stay effective`);
		};

		await mergeArchive(archiveA, dirB);
		assertMerged(createSqliteLearnerStore(dirB).getEvidence("ev_b"), "A into B");

		// Merging the now-complete B history back into A must not move the shared restore before the exclude.
		const archiveBMerged = await createArchive(dirB);
		await mergeArchive(archiveBMerged, dirA);
		assertMerged(createSqliteLearnerStore(dirA).getEvidence("ev_a"), "merged B back into A");

		// Re-merging both directions must stay a no-op for order and effective status.
		await mergeArchive(archiveA, dirB);
		assertMerged(createSqliteLearnerStore(dirB).getEvidence("ev_b"), "A into B again");
		await mergeArchive(archiveBMerged, dirA);
		assertMerged(createSqliteLearnerStore(dirA).getEvidence("ev_a"), "merged B back into A again");

		closeAppDb(dirA);
		closeAppDb(dirB);
	});

	it("uses a shared correction ID as ordering anchor so a full history beats a shorter one", async () => {
		const dirA = makeTempDir("lh-m0-audit-3-6-anchor-a-");
		const dirB = makeTempDir("lh-m0-audit-3-6-anchor-b-");
		const a = createSqliteLearnerStore(dirA);
		const b = createSqliteLearnerStore(dirB);
		// A recorded restore-then-exclude; B only knows the shared exclude correction.
		const restore = makeAdjustment({ id: "adj_z_restore", action: "restore" });
		const exclude = makeAdjustment({ id: "adj_a_exclude", action: "exclude" });

		a.appendEvidence(makeEvidence({ id: "ev_a", dedupeKey: "shared:anchor", adjustments: [restore, exclude] }));
		b.appendEvidence(makeEvidence({ id: "ev_b", dedupeKey: "shared:anchor", adjustments: [exclude] }));

		const archiveA = await createArchive(dirA);
		const archiveB = await createArchive(dirB);

		const assertAnchored = (evidence: EvidenceEntry | null, label: string): void => {
			assert.ok(evidence, label);
			assert.deepEqual(
				evidence.adjustments.map((adj) => adj.id),
				["adj_z_restore", "adj_a_exclude"],
				`${label}: both histories must keep their order around the shared correction`,
			);
			assert.equal(isEvidenceExcluded(evidence), true, `${label}: the trailing exclude must stay effective`);
		};

		await mergeArchive(archiveA, dirB);
		assertAnchored(createSqliteLearnerStore(dirB).getEvidence("ev_b"), "A into B");

		await mergeArchive(archiveB, dirA);
		assertAnchored(createSqliteLearnerStore(dirA).getEvidence("ev_a"), "B into A");

		await mergeArchive(archiveA, dirB);
		assertAnchored(createSqliteLearnerStore(dirB).getEvidence("ev_b"), "A into B again");

		closeAppDb(dirA);
		closeAppDb(dirB);
	});

	it("rejects contradictory correction orders atomically and leaves the target profile unchanged", async () => {
		const targetDir = makeTempDir("lh-m0-audit-3-6-order-target-");
		const incomingDir = makeTempDir("lh-m0-audit-3-6-order-incoming-");
		const target = createSqliteLearnerStore(targetDir);
		const incoming = createSqliteLearnerStore(incomingDir);
		const restore = makeAdjustment({ id: "adj_x_restore", action: "restore" });
		const exclude = makeAdjustment({ id: "adj_y_exclude", action: "exclude" });

		target.appendEvidence(
			makeEvidence({ id: "ev_target", dedupeKey: "shared:contradiction", adjustments: [restore, exclude] }),
		);
		incoming.appendEvidence(
			makeEvidence({ id: "ev_source", dedupeKey: "shared:contradiction", adjustments: [exclude, restore] }),
		);
		const beforeEvidence = createSqliteLearnerStore(targetDir).getEvidence("ev_target");

		const archivePath = await createArchive(incomingDir);
		await assert.rejects(
			() => mergeArchive(archivePath, targetDir),
			/adjustment.*order|order.*adjustment/i,
			"opposite relative orders for shared corrections must be rejected",
		);

		assert.deepEqual(createSqliteLearnerStore(targetDir).getEvidence("ev_target"), beforeEvidence);

		closeAppDb(targetDir);
		closeAppDb(incomingDir);
	});
});
