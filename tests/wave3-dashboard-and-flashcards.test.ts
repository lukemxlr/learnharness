import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { resolveSettings } from "../src/core/index.ts";

// Isolate LH_DATA_DIR BEFORE importing server modules.
const isolatedDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-wave3-test-"));
process.env.LH_DATA_DIR = isolatedDataDir;

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const boot = bootstrapProfileStorage(isolatedDataDir);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed (${boot.code}): ${boot.error}`);

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(isolatedDataDir, { recursive: true, force: true });
});

describe("Wave 3 — M4 Dashboard, Start Page & Read-Only Flashcards FSRS-6 Bridge", () => {
	it("defaults general.startPage to dashboard and switches cleanly to graph", () => {
		assert.equal(resolveSettings(null).general.startPage, "dashboard");
		assert.equal(resolveSettings({ version: 1, general: { startPage: "graph" } }).general.startPage, "graph");
	});

	it("returns a clean Cold-Start dashboard snapshot on an empty data directory", async () => {
		const { getDashboardSnapshot } = await import("../src/server/dashboard.ts");
		const snap = getDashboardSnapshot(new Date("2026-11-24T12:00:00Z"));
		assert.equal(snap.isColdStart, true);
		assert.equal(snap.exams.length, 0);
		assert.equal(snap.learningGoals.length, 0);
		assert.equal(snap.heatmap12Weeks.length, 84);
		assert.equal(snap.flashcards.dueNow, 0);
		assert.ok(snap.recommendationsByBudget["10"].length >= 1);
		assert.ok(snap.recommendationsByBudget["25"].length >= 1);
		assert.ok(snap.recommendationsByBudget["45"].length >= 1);
	});

	it("reads Flashcards FSRS-6 due counts fault-tolerantly across missing, disabled, corrupt, and valid states", async () => {
		const { readFlashcardsDueSummary } = await import("../src/server/flashcards-summary.ts");
		const now = Date.parse("2026-11-24T12:00:00Z");

		fs.writeFileSync(path.join(isolatedDataDir, "plugins-state.json"), JSON.stringify({ version: 1, enabled: { flashcards: true } }));
		// 1. Missing files → never throws
		const missing = readFlashcardsDueSummary(isolatedDataDir, now);
		assert.equal(missing.dueNow, 0);
		assert.equal(missing.totalCards, 0);

		const fcDir = path.join(isolatedDataDir, "core-plugin-data", "flashcards");
		fs.mkdirSync(fcDir, { recursive: true });
		const fcFile = path.join(fcDir, "flashcards.json");
		const stateFile = path.join(isolatedDataDir, "plugins-state.json");

		// 2. Corrupt flashcards.json → fault-tolerant degradation
		fs.writeFileSync(fcFile, "{not valid json", "utf8");
		const corrupt = readFlashcardsDueSummary(isolatedDataDir, now);
		assert.equal(corrupt.available, false);
		assert.equal(corrupt.dueNow, 0);

		// 3. Valid FSRS-6 data with plugin explicitly disabled
		const dueYesterday = Date.parse("2026-11-23T10:00:00Z");
		const dueToday = Date.parse("2026-11-24T08:00:00Z");
		const dueNextWeek = Date.parse("2026-12-02T10:00:00Z");
		fs.writeFileSync(
			fcFile,
			JSON.stringify({
				version: 1,
				decks: [{ id: "d1", name: "Physics Core", propositionIds: ["p1", "p2", "p3"] }],
				propositions: {
					p1: { id: "p1", origin: "manual", cues: [{ id: "c1" }], schedule: { due: dueYesterday, state: 2 } },
					p2: { id: "p2", origin: "manual", cues: [{ id: "c2" }], schedule: { due: dueToday, state: 2 } },
					p3: { id: "p3", origin: "manual", cues: [{ id: "c3" }], schedule: { due: dueNextWeek, state: 2 } },
				},
			}),
			"utf8",
		);
		fs.writeFileSync(
			stateFile,
			JSON.stringify({ version: 1, enabled: { flashcards: false } }),
			"utf8",
		);
		const disabled = readFlashcardsDueSummary(isolatedDataDir, now);
		assert.equal(disabled.enabled, false);
		assert.equal(disabled.dueNow, 0);

		// 4. Valid FSRS-6 data with plugin enabled → accurate due counts
		fs.writeFileSync(
			stateFile,
			JSON.stringify({ version: 1, enabled: { flashcards: true } }),
			"utf8",
		);
		const live = readFlashcardsDueSummary(isolatedDataDir, now);
		assert.equal(live.enabled, true);
		assert.equal(live.available, true);
		assert.equal(live.totalCards, 3);
		assert.equal(live.dueNow, 2);
		assert.equal(live.overdueCount, 1);
		assert.equal(live.decks.length, 1);
		assert.equal(live.decks[0]!.due, 2);
	});

	it("aggregates active exams, goals, sessions, and budget recommendations into a live DashboardSnapshot", async () => {
		const { createGoal } = await import("../src/server/goals.ts");
		const { getDashboardSnapshot } = await import("../src/server/dashboard.ts");

		const now = new Date();
		const examDate = new Date(
			Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 10),
		)
			.toISOString()
			.slice(0, 10);
		createGoal({
			kind: "exam",
			title: "Thermodynamics Final",
			subject: "Physics",
			examDate,
			topics: ["First Law", "Entropy", "Carnot Cycle"],
		});
		createGoal({
			kind: "learning_goal",
			title: "Python Async Patterns",
			subject: "Computer Science",
			topics: ["Event Loop", "Coroutines"],
		});

		const snap = getDashboardSnapshot(now);
		assert.equal(snap.isColdStart, false);
		assert.equal(snap.exams.length, 1);
		assert.equal(snap.learningGoals.length, 1);
		assert.equal(snap.exams[0]!.readiness.daysRemaining, 10);
		assert.ok(snap.recommendationsByBudget["25"].length >= 1);
	});

	it("A01.5: resolves the Today subject motif exclusively from an explicit allowlisted subject", async () => {
		const { subjectMotifFor } = await import("../components/dashboard/subject-motif.ts");

		// Exact allowlist after trim + lowercase
		for (const valid of ["Mathematik", "mathematik", "  MATHEMATIK  ", "Mathematics", "mathematics", "Math", " math\t"]) {
			assert.equal(subjectMotifFor(valid), "math", `expected math motif for ${JSON.stringify(valid)}`);
		}

		// Empty, missing, mixed, or non-allowlisted subjects must return null
		for (const invalid of [
			undefined,
			null,
			"",
			"   ",
			"General",
			"Physik",
			"Physics",
			"Chemie",
			"Mathematik & Physik",
			"Mathematik / Informatik",
			"Applied Mathematics",
			"Higher Math",
			"Algebra",
			"Analysis",
		]) {
			assert.equal(subjectMotifFor(invalid), null, `expected null motif for ${JSON.stringify(invalid)}`);
		}

		// A title containing "Mathematik" with empty/missing subject must never activate the motif
		const heroWithMathTitleOnly = {
			title: "Mathematik: Lineare Algebra",
			subject: "",
		};
		assert.equal(subjectMotifFor(heroWithMathTitleOnly.subject), null);
		assert.equal(subjectMotifFor(undefined), null);
	});
});
