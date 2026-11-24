import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	createBackupSnapshot,
	inspectDataDirCounts,
	readBackupArchive,
	restoreBackupSnapshot,
} from "../src/server/backups.ts";
import { unpackTarGz } from "../src/server/backup-archive.ts";

describe("Wave 5 — Full M1-M5 Backup/Restore Roundtrip (Replace & Merge, Secret Exclusion)", () => {
	it("round-trips M1 learner/, M2 activity-index.json, M3 goals/, and M5 exams-sim/ across replace and dedupe merge restores", () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-wave5-backup-"));
		try {
			fs.mkdirSync(path.join(tmpDir, "learner"), { recursive: true });
			fs.mkdirSync(path.join(tmpDir, "goals"), { recursive: true });
			fs.mkdirSync(path.join(tmpDir, "exams-sim"), { recursive: true });

			const ev1 = { id: "e1", dedupeKey: "chat:c1:t1", at: "2026-11-20T10:00:00Z", topic: "Limits" };
			const ev2 = { id: "e2", dedupeKey: "chat:c2:t2", at: "2026-11-22T10:00:00Z", topic: "Derivatives" };
			fs.writeFileSync(path.join(tmpDir, "learner", "competencies.json"), JSON.stringify([{ id: "c1", title: "Limits" }]));
			fs.writeFileSync(path.join(tmpDir, "learner", "watchpoints.json"), JSON.stringify([{ id: "w1", title: "Sign error" }]));
			fs.writeFileSync(path.join(tmpDir, "learner", "observations.json"), JSON.stringify([{ id: "o1", statement: "Table helps" }]));
			fs.writeFileSync(path.join(tmpDir, "learner", "evidence.jsonl"), `${JSON.stringify(ev1)}\n${JSON.stringify(ev2)}\n`);
			fs.writeFileSync(path.join(tmpDir, "goals", "g1.json"), JSON.stringify({ id: "g1", title: "Calculus Final" }));
			fs.writeFileSync(path.join(tmpDir, "exams-sim", "s1.json"), JSON.stringify({ id: "s1", title: "Mock 1" }));
			fs.writeFileSync(path.join(tmpDir, "activity-index.json"), JSON.stringify({ version: 1, days: { "2026-11-22": { focusedMinutes: 35 } } }));

			// Secret files MUST NEVER enter backup archive
			fs.writeFileSync(path.join(tmpDir, "auth.json"), JSON.stringify({ ANTHROPIC_API_KEY: "sk-ant-secret" }));
			fs.writeFileSync(path.join(tmpDir, "users.json"), JSON.stringify({ users: [] }));

			const counts = inspectDataDirCounts(tmpDir);
			assert.equal(counts.competencies, 1);
			assert.equal(counts.evidenceEntries, 2);
			assert.equal(counts.goals, 1);
			assert.equal(counts.examSims, 1);

			const snap = createBackupSnapshot({ dataDir: tmpDir, reason: "manual", label: "Wave 5 full M1-M5" });
			const archive = readBackupArchive(snap.id, tmpDir);
			assert.ok(archive);
			const entries = unpackTarGz(archive!.bytes);
			const paths = new Set(entries.map((e) => e.path));

			// Verify secrets excluded
			assert.equal(paths.has("auth.json"), false);
			assert.equal(paths.has("users.json"), false);
			// Verify M1-M5 files included
			assert.ok(paths.has("learner/competencies.json"));
			assert.ok(paths.has("learner/evidence.jsonl"));
			assert.ok(paths.has("learner/watchpoints.json"));
			assert.ok(paths.has("learner/observations.json"));
			assert.ok(paths.has("goals/g1.json"));
			assert.ok(paths.has("exams-sim/s1.json"));

			// 1. Replace restore after wiping M1-M5 data
			fs.rmSync(path.join(tmpDir, "learner"), { recursive: true, force: true });
			fs.rmSync(path.join(tmpDir, "goals"), { recursive: true, force: true });
			fs.rmSync(path.join(tmpDir, "exams-sim"), { recursive: true, force: true });

			restoreBackupSnapshot({ id: snap.id, mode: "replace", dataDir: tmpDir });
			assert.equal(inspectDataDirCounts(tmpDir).evidenceEntries, 2);
			assert.equal(inspectDataDirCounts(tmpDir).goals, 1);
			assert.equal(inspectDataDirCounts(tmpDir).examSims, 1);

			// 2. Merge restore: add a 3rd new evidence entry locally, then merge backup (which has e1 & e2) → union = 3, zero duplicates!
			const ev3 = { id: "e3", dedupeKey: "chat:c3:t3", at: "2026-11-24T10:00:00Z", topic: "Integrals" };
			fs.appendFileSync(path.join(tmpDir, "learner", "evidence.jsonl"), `${JSON.stringify(ev3)}\n`);
			restoreBackupSnapshot({ id: snap.id, mode: "merge", dataDir: tmpDir });

			const mergedLines = fs
				.readFileSync(path.join(tmpDir, "learner", "evidence.jsonl"), "utf8")
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l) as { dedupeKey: string });
			const uniqueKeys = new Set(mergedLines.map((l) => l.dedupeKey));
			assert.equal(mergedLines.length, 3, "Merge restore must deduplicate evidence.jsonl by dedupeKey");
			assert.equal(uniqueKeys.size, 3);
			assert.ok(uniqueKeys.has("chat:c1:t1"));
			assert.ok(uniqueKeys.has("chat:c2:t2"));
			assert.ok(uniqueKeys.has("chat:c3:t3"));
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
