import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import {
	STUDY_CALENDAR_MAX_COMPLETIONS, defaultStudyCalendar, mergeBrowserStudyCalendar, mergeStudyCalendarRecords,
	parseStudyCalendarSettings, readBrowserStudyCalendar, type StudyCalendarSettings,
} from "../src/core/goals/study-calendar.ts";

// Isolate LH_DATA_DIR BEFORE importing store modules so real profiles are never touched.
const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-calendar-store-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;

const { closeAllAppDbs, resolveAppDbPath } = await import("../src/store/sqlite/db.ts");
const { createSqliteStudyCalendarStore, STUDY_CALENDAR_KEY } = await import("../src/store/sqlite/study-calendar.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const { readDbSchemaVersion, CURRENT_DB_SCHEMA_VERSION } = await import("../src/store/sqlite/schema.ts");
const { createBackupSnapshotV2Async, restoreFromArchiveSourceV2Async } = await import("../src/server/backups-v2.ts");

const dirs: string[] = [BOOT_DATA_DIR];
function profile(prefix: string) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	dirs.push(dir);
	const boot = bootstrapProfileStorage(dir);
	assert.equal(boot.ok, true, boot.ok ? "" : `${boot.code}: ${boot.error}`);
	if (boot.ok) boot.lease.release();
	return dir;
}
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

const sample = (over: Partial<StudyCalendarSettings> = {}): StudyCalendarSettings => ({
	...defaultStudyCalendar("2026-12-10T10:00:00.000Z"),
	weekly: [60, 60, 45, 60, 60, 30, 0],
	daysOff: ["2026-12-24"],
	dateMinutes: { "2026-12-20": 180 },
	subjects: { goal_a: { included: true, priority: "high", droppedNodeIds: ["n3"], shortenedNodeIds: ["n1"] },
		goal_b: { included: false, priority: "normal", droppedNodeIds: [], shortenedNodeIds: [] } },
	done: { '["goal_a","n2","teach",0,"untested",null,null]': { date: "2026-12-09", minutes: 30, subject: "Algebra", title: "Groups" } },
	...over,
});

describe("study calendar settings validation", () => {
	it("accepts a full record and normalizes order", () => {
		const parsed = parseStudyCalendarSettings({ ...sample(), daysOff: ["2026-12-31", "2026-12-24", "2026-12-24"] });
		assert.ok(parsed.ok);
		assert.deepEqual(parsed.settings.daysOff, ["2026-12-24", "2026-12-31"]);
		assert.equal(parsed.settings.subjects.goal_a?.priority, "high");
	});

	it("refuses bad shapes with a message naming the field", () => {
		const cases: [unknown, RegExp][] = [
			[null, /settings must be an object/],
			[{ ...sample(), weekly: [60, 60] }, /weekly must list 7/],
			[{ ...sample(), weekly: [60, 60, 60, 60, 60, 60, 1441] }, /weekly/],
			[{ ...sample(), weekly: [60, 60, 60, 60, 60, 60, 1.5] }, /weekly/],
			[{ ...sample(), daysOff: ["2026-02-30"] }, /daysOff/],
			[{ ...sample(), dateMinutes: { "2026-12-01": -5 } }, /dateMinutes\.2026-12-01/],
			[{ ...sample(), dateMinutes: { tomorrow: 30 } }, /dateMinutes\.tomorrow/],
			[{ ...sample(), subjects: { "../x": {} } }, /subjects\.\.\.\/x/],
			[{ ...sample(), subjects: { g: { priority: "urgent" } } }, /priority must be high, normal or low/],
			[{ ...sample(), subjects: { g: { droppedNodeIds: [3] } } }, /droppedNodeIds/],
			[{ ...sample(), done: { x: { date: "2026-12-01", minutes: 10, subject: "S" } } }, /done entry/],
			[{ ...sample(), version: 2 }, /version must be 1/],
		];
		for (const [raw, error] of cases) {
			const parsed = parseStudyCalendarSettings(raw);
			assert.equal(parsed.ok, false, JSON.stringify(raw));
			if (!parsed.ok) assert.match(parsed.error, error);
		}
		const tooMany = Object.fromEntries(Array.from({ length: STUDY_CALENDAR_MAX_COMPLETIONS + 1 }, (_, i) =>
			[`t${i}`, { date: "2026-12-01", minutes: 10, subject: "S", title: "T" }]));
		assert.equal(parseStudyCalendarSettings({ ...sample(), done: tooMany }).ok, false);
	});
});

describe("browser migration", () => {
	const legacy = { weekly: [90, 90, 90, 90, 90, 60, 0], daysOff: ["2026-12-25", "not-a-date"],
		done: { a: { date: "2026-12-01", minutes: 25, subject: "Redes", title: "TCP" }, broken: { date: "nope" } } };

	it("reads the localStorage record of earlier versions, keeping every valid entry", () => {
		const read = readBrowserStudyCalendar(legacy);
		assert.ok(read);
		assert.deepEqual(read.daysOff, ["2026-12-25"]);
		assert.deepEqual(Object.keys(read.done), ["a"]);
		assert.deepEqual(read.dateMinutes, {});
		assert.equal(readBrowserStudyCalendar({ weekly: "x" }), null);
		assert.equal(readBrowserStudyCalendar("junk"), null);
	});

	it("first migration takes the browser copy whole; later ones never drop either side", () => {
		const browser = readBrowserStudyCalendar(legacy)!;
		const first = mergeBrowserStudyCalendar(null, browser, "2026-12-14T09:00:00.000Z");
		assert.deepEqual(first.done, browser.done);
		assert.equal(first.migratedFromBrowserAt, "2026-12-14T09:00:00.000Z");
		// Server is newer: the server keeps its availability and gains the browser's checkmarks and days off.
		const server = sample({ updatedAt: "2026-12-14T10:00:00.000Z" });
		const merged = mergeBrowserStudyCalendar(server, browser, "2026-12-14T11:00:00.000Z");
		assert.deepEqual(merged.weekly, server.weekly);
		assert.deepEqual(Object.keys(merged.done).sort(), [...Object.keys(server.done), "a"].sort());
		assert.deepEqual(merged.daysOff, ["2026-12-24", "2026-12-25"]);
		// Browser edited later (offline): its availability wins, checkmarks are still unioned.
		const offline = { ...browser, weekly: [10, 10, 10, 10, 10, 10, 10], updatedAt: "2026-12-14T12:00:00.000Z" };
		const later = mergeBrowserStudyCalendar(server, offline, "2026-12-14T13:00:00.000Z");
		assert.deepEqual(later.weekly, offline.weekly);
		assert.equal(Object.keys(later.done).length, 2);
	});

	it("backup merge keeps the newer record and unions checkmarks", () => {
		const a = sample({ updatedAt: "2026-12-01T00:00:00.000Z" });
		const b = sample({ updatedAt: "2026-12-02T00:00:00.000Z", weekly: [1, 2, 3, 4, 5, 6, 7],
			done: { other: { date: "2026-12-02", minutes: 5, subject: "S", title: "T" } } });
		const merged = mergeStudyCalendarRecords(a, b);
		assert.deepEqual(merged.weekly, b.weekly);
		assert.equal(Object.keys(merged.done).length, 2);
	});
});

describe("SQLite study calendar store", () => {
	it("round-trips the record in kv_state without a schema version bump", () => {
		const dir = profile("lh-calendar-roundtrip-");
		const store = createSqliteStudyCalendarStore(dir);
		assert.equal(store.readCalendar(), null);
		store.writeCalendar(sample());
		assert.deepEqual(store.readCalendar(), sample());
		const db = new DatabaseSync(resolveAppDbPath(dir), { readOnly: true });
		try {
			assert.equal(readDbSchemaVersion(db), CURRENT_DB_SCHEMA_VERSION);
			const row = db.prepare("SELECT updated_at FROM kv_state WHERE key = ?").get(STUDY_CALENDAR_KEY) as { updated_at: string };
			assert.equal(row.updated_at, "2026-12-10T10:00:00.000Z");
		} finally {
			db.close();
		}
		assert.throws(() => store.writeCalendar({ ...sample(), weekly: [1] }), /Invalid study calendar: weekly/);
		assert.deepEqual(store.readCalendar()?.weekly, sample().weekly, "a refused write leaves the record intact");
	});

	it("reads corrupt stored data as absent instead of crashing", () => {
		const dir = profile("lh-calendar-corrupt-");
		const store = createSqliteStudyCalendarStore(dir);
		store.writeCalendar(sample());
		closeAllAppDbs();
		const db = new DatabaseSync(resolveAppDbPath(dir));
		db.prepare("UPDATE kv_state SET payload_json = ? WHERE key = ?").run('{"weekly":"x"}', STUDY_CALENDAR_KEY);
		db.close();
		assert.equal(createSqliteStudyCalendarStore(dir).readCalendar(), null);
	});

	it("travels in backups: replace restores it, merge unions checkmarks, a corrupt record is refused", async () => {
		const source = profile("lh-calendar-backup-src-");
		createSqliteStudyCalendarStore(source).writeCalendar(sample({ updatedAt: "2026-12-12T00:00:00.000Z" }));
		const snap = await createBackupSnapshotV2Async({ dataDir: source, reason: "manual", includeLibrary: false });
		const archive = path.join(source, ".backups", `${snap.id}.tar.gz`);

		const replaced = profile("lh-calendar-backup-replace-");
		await restoreFromArchiveSourceV2Async({ source: archive, targetDir: replaced, mode: "replace", dryRun: false, safetyReason: "pre-restore" });
		assert.deepEqual(createSqliteStudyCalendarStore(replaced).readCalendar()?.dateMinutes, { "2026-12-20": 180 });

		const merged = profile("lh-calendar-backup-merge-");
		createSqliteStudyCalendarStore(merged).writeCalendar(sample({ updatedAt: "2026-12-01T00:00:00.000Z", weekly: [5, 5, 5, 5, 5, 5, 5],
			done: { local: { date: "2026-12-01", minutes: 20, subject: "Redes", title: "IP" } } }));
		await restoreFromArchiveSourceV2Async({ source: archive, targetDir: merged, mode: "merge", dryRun: false, safetyReason: "pre-restore" });
		const after = createSqliteStudyCalendarStore(merged).readCalendar()!;
		assert.deepEqual(after.weekly, sample().weekly, "the newer (incoming) availability wins");
		assert.ok(after.done.local, "local checkmarks survive the merge");
		assert.equal(Object.keys(after.done).length, 2);

		closeAllAppDbs();
		const db = new DatabaseSync(resolveAppDbPath(source));
		db.prepare("UPDATE kv_state SET payload_json = ? WHERE key = ?").run('{"weekly":[1]}', STUDY_CALENDAR_KEY);
		db.close();
		const bad = await createBackupSnapshotV2Async({ dataDir: source, reason: "manual", includeLibrary: false });
		const target = profile("lh-calendar-backup-bad-");
		await assert.rejects(restoreFromArchiveSourceV2Async({ source: path.join(source, ".backups", `${bad.id}.tar.gz`), targetDir: target,
			mode: "replace", dryRun: false, safetyReason: "pre-restore" }), /semantic validation \(kv_state\[study_calendar\]\): weekly/);
	});
});
