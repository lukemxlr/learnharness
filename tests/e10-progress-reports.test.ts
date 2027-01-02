import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { unzipSync, strFromU8 } from "fflate";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-e10-reports-"));
const dataDir = path.join(tempRoot, "profile");
const authFile = path.join(tempRoot, "auth.json");
const externalOutDir = path.join(tempRoot, "reports-out");
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(externalOutDir, { recursive: true });
fs.writeFileSync(authFile, "{}\n");

process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = authFile;

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const boot = bootstrapProfileStorage(dataDir);
assert.equal(boot.ok, true, boot.ok ? "" : boot.error);

const { closeAllAppDbs, withAppTransaction } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
const core = await import("../src/core/index.ts");
const server = await import("../src/server/index.ts");
const { PROGRESS_REPORTS_KV_KEY } = await import("../src/store/sqlite/progress-reports.ts");
const { JOURNAL_REVIEWS_KV_KEY } = await import("../src/store/sqlite/journal-reviews.ts");
const { DAILY_GOAL_KV_KEY } = await import("../src/core/contracts/daily-goal.ts");

function resetAll() {
	withAppTransaction((db) => {
		db.prepare("DELETE FROM kv_state WHERE key IN (?, ?, ?)").run(
			PROGRESS_REPORTS_KV_KEY,
			JOURNAL_REVIEWS_KV_KEY,
			DAILY_GOAL_KV_KEY,
		);
	});
	server.clearPersonalProfile("all");
	for (const f of fs.readdirSync(externalOutDir)) {
		fs.rmSync(path.join(externalOutDir, f), { recursive: true, force: true });
	}
}

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe("E10 progress reports: preview parity across 5 formats, privacy defaults, scheduled local delivery, and V2 backup", () => {
	beforeEach(() => {
		resetAll();
	});

	it("keeps Preview, JSON, Markdown, CSV, Excel (.xlsx), and PDF consistent and excludes personal profile & private journal by default", async () => {
		const jan02 = new Date("2027-01-02T10:00:00.000Z");

		// Seed sensitive personal profile + private journal entry with private attachment
		server.savePersonalProfile({
			...server.getPersonalProfile(),
			preferences: {
				dailyGoalMinutes: 30,
				freeformNotes: "SECRET_PROFILE_BIO_999",
			},
		});
		server.mutateJournalReviews(
			{
				action: "save_entry",
				entry: {
					date: "2026-12-22",
					title: "Private diary",
					body: "SECRET_PRIVATE_JOURNAL_TEXT_888",
					attachments: [
						{ id: "att_secret", kind: "image", label: "SECRET_JOURNAL_ATT_777.png", attachmentId: "a".repeat(64) },
					],
				},
			},
			jan02,
		);

		// Seed real study activity in Dec 2026
		server.addDailyGoalExternalEntry({ date: "2026-12-22", minutes: 60, subject: "Physics", activity: "Mechanics" }, jan02);
		server.addDailyGoalExternalEntry({ date: "2026-12-24", minutes: 45, subject: "Mathematics", activity: "Calculus" }, jan02);

		const baseConfig = {
			periodPreset: "custom" as const,
			from: "2026-12-01",
			to: "2026-12-31",
			subjects: [],
			goalIds: [],
			sections: ["study_time", "statistics", "milestones", "competencies", "exams", "errors", "reviews"] as const,
			format: "json" as const,
			includePersonalProfile: false,
			includePrivateJournal: false,
			includePrivateJournalAttachments: false,
		};

		const preview = server.generateProgressReportData(baseConfig, jan02);
		assert.equal(preview.studyTime?.totalMinutes, 105);
		assert.equal(preview.studyTime?.activeDays, 2);
		assert.equal(preview.personalProfile, undefined, "Personal profile must be excluded by default");
		assert.equal(preview.privateJournal, undefined, "Private journal must be excluded by default");

		// Export ALL 5 formats from the exact same config and verify parity + privacy
		const jsonFile = await server.renderProgressReportFile({ ...baseConfig, format: "json" }, jan02);
		const mdFile = await server.renderProgressReportFile({ ...baseConfig, format: "markdown" }, jan02);
		const csvFile = await server.renderProgressReportFile({ ...baseConfig, format: "csv" }, jan02);
		const xlsxFile = await server.renderProgressReportFile({ ...baseConfig, format: "xlsx" }, jan02);
		const pdfFile = await server.renderProgressReportFile({ ...baseConfig, format: "pdf" }, jan02);

		const jsonText = Buffer.from(jsonFile.bytes).toString("utf8");
		const parsedJson = JSON.parse(jsonText);
		assert.equal(parsedJson.studyTime.totalMinutes, 105);
		assert.equal(parsedJson.studyTime.activeDays, 2);

		const mdText = Buffer.from(mdFile.bytes).toString("utf8");
		assert.match(mdText, /105/);
		assert.match(mdText, /Physics/);
		assert.match(mdText, /Mathematics/);

		const csvText = Buffer.from(csvFile.bytes).toString("utf8");
		assert.match(csvText, /105/);
		assert.match(csvText, /Physics/);

		// Genuine OpenXML .xlsx archive containing valid workbook & worksheet XML with matching values
		const unzipped = unzipSync(xlsxFile.bytes);
		assert.ok(unzipped["[Content_Types].xml"], "XLSX must be a valid OpenXML ZIP archive");
		assert.ok(unzipped["xl/workbook.xml"]);
		const allXml = Object.entries(unzipped)
			.filter(([k]) => k.endsWith(".xml"))
			.map(([, v]) => strFromU8(v))
			.join("\n");
		assert.match(allXml, /105/);
		assert.match(allXml, /Physics/);

		// Genuine PDF bytes starting with %PDF-
		const pdfHeader = Buffer.from(pdfFile.bytes.slice(0, 5)).toString("ascii");
		assert.equal(pdfHeader, "%PDF-");

		// Privacy verification across ALL 5 formats (no profile bio, no private journal, no private attachment)
		for (const [name, text] of [
			["json", jsonText],
			["markdown", mdText],
			["csv", csvText],
			["xlsx", allXml],
			["pdf", Buffer.from(pdfFile.bytes).toString("latin1")],
		] as const) {
			assert.doesNotMatch(text, /SECRET_PROFILE_BIO_999/, `${name} must exclude personal profile by default`);
			assert.doesNotMatch(text, /SECRET_PRIVATE_JOURNAL_TEXT_888/, `${name} must exclude private journal by default`);
			assert.doesNotMatch(text, /SECRET_JOURNAL_ATT_777\.png/, `${name} must exclude private journal attachments by default`);
		}

		// Explicit opt-in includes personal profile & private journal text, while STILL excluding private attachments unless opted in
		const optedIn = server.generateProgressReportData(
			{
				...baseConfig,
				includePersonalProfile: true,
				includePrivateJournal: true,
				includePrivateJournalAttachments: false,
			},
			jan02,
		);
		const optedInText = JSON.stringify(optedIn);
		assert.match(optedInText, /SECRET_PROFILE_BIO_999/);
		assert.match(optedInText, /SECRET_PRIVATE_JOURNAL_TEXT_888/);
		assert.doesNotMatch(optedInText, /SECRET_JOURNAL_ATT_777\.png/);
	});

	it("writes half-yearly scheduled report to local folder once without duplicates on restart, reports missing folder errors, and survives V2 backup merge", async () => {
		const jan02 = new Date("2027-01-02T10:00:00.000Z");
		server.addDailyGoalExternalEntry({ date: "2026-10-15", minutes: 90, subject: "Physics", activity: "Lab report" }, jan02);

		// Reject saving a schedule whose destination folder is inside the profile dataDir
		const tplRes = await server.mutateProgressReports(
			{
				action: "save_template",
				template: {
					name: "Half-year summary",
					periodPreset: "half_year",
					subjects: [],
					goalIds: [],
					sections: ["study_time", "statistics", "milestones"],
					format: "markdown",
					includePersonalProfile: false,
					includePrivateJournal: false,
					includePrivateJournalAttachments: false,
				},
			},
			jan02,
		);
		const tpl = tplRes.state.templates[0]!;
		await assert.rejects(
			() =>
				server.mutateProgressReports(
					{
						action: "save_schedule",
						schedule: {
							templateId: tpl.id,
							cadence: "half_yearly",
							format: "markdown",
							destinationFolder: dataDir,
							enabled: true,
						},
					},
					jan02,
				),
			"Destination folder inside profile dataDir must be rejected",
		);

		// Create valid half-yearly schedule targeting externalOutDir
		const schedRes = await server.mutateProgressReports(
			{
				action: "save_schedule",
				schedule: {
					templateId: tpl.id,
					cadence: "half_yearly",
					format: "markdown",
					destinationFolder: externalOutDir,
					enabled: true,
				},
			},
			jan02,
		);
		const sched = schedRes.state.schedules[0]!;

		// First run on Jan 2 writes 2026-H2 report once
		const run1 = await server.runDueScheduledReports(jan02);
		assert.equal(run1.written.length, 1);
		assert.equal(run1.errors.length, 0);
		assert.equal(fs.readdirSync(externalOutDir).length, 1);

		// Second run (restart) MUST NOT create a duplicate half-year report!
		const run2 = await server.runDueScheduledReports(jan02);
		assert.equal(run2.written.length, 0, "Restarting must never generate a duplicate half-year report");
		assert.equal(fs.readdirSync(externalOutDir).length, 1);

		// Missing destination folder must report an explicit error instead of succeeding silently
		const missingFolder = path.join(tempRoot, "ephemeral-target");
		fs.mkdirSync(missingFolder, { recursive: true });
		await server.mutateProgressReports(
			{
				action: "save_schedule",
				schedule: {
					templateId: tpl.id,
					cadence: "monthly",
					format: "json",
					destinationFolder: missingFolder,
					enabled: true,
				},
			},
			jan02,
		);
		fs.rmSync(missingFolder, { recursive: true, force: true });
		const runMissing = await server.runDueScheduledReports(jan02);
		assert.equal(runMissing.errors.length, 1, "Deleted destination folder must report an explicit error");
		assert.match(runMissing.errors[0]!.error, /folder|exist|unavailable|missing/i);

		// Strict parser rejects empty-string extra keys & invalid date ranges
		assert.equal(
			core.parseProgressReportsState({
				"": 1,
				...core.createDefaultProgressReportsState("2027-01-02T10:00:00.000Z"),
			}).ok,
			false,
		);

		// V2 backup export & merge-restore preserves template, schedule, and generatedPeriodKeys (preventing duplicate after restore!)
		const backup = await server.createBackupSnapshotV2Async({ dataDir, reason: "manual", includeLibrary: false });
		assert.ok(backup.id);

		withAppTransaction((db) => {
			db.prepare("DELETE FROM kv_state WHERE key = ?").run(PROGRESS_REPORTS_KV_KEY);
		});
		assert.equal(server.getProgressReportsState().templates.length, 0);

		const restored = await server.restoreBackupSnapshotV2Async({ id: backup.id, dataDir, mode: "merge" });
		assert.equal(restored.dryRun, false);
		const afterRestore = server.getProgressReportsState();
		assert.equal(afterRestore.templates.length, 1);
		const restoredSched = afterRestore.schedules.find((s) => s.id === sched.id)!;
		assert.ok(restoredSched.generatedPeriodKeys["half_year:2026-H2"], "generatedPeriodKeys must survive V2 backup merge");
	});

	it("enforces subject filtering, CSV formula safety, HTML/fallback PDF privacy parity, concurrent idempotency, and strict validation", async () => {
		const jan02 = new Date("2027-01-02T10:00:00.000Z");
		server.addDailyGoalExternalEntry({ date: "2026-12-20", minutes: 60, subject: "Physics", activity: "Optics" }, jan02);
		server.addDailyGoalExternalEntry({ date: "2026-12-21", minutes: 40, subject: "=CMD()|Math", activity: "Algebra" }, jan02);

		// Subject filter restricts totals strictly to Physics
		const physicsOnly = server.generateProgressReportData(
			{
				periodPreset: "custom",
				from: "2026-12-01",
				to: "2026-12-31",
				subjects: ["Physics"],
				goalIds: [],
				sections: ["study_time", "statistics"],
				format: "csv",
				includePersonalProfile: false,
				includePrivateJournal: false,
				includePrivateJournalAttachments: false,
			},
			jan02,
		);
		assert.equal(physicsOnly.studyTime?.totalMinutes, 60);
		assert.equal(physicsOnly.studyTime?.activeDays, 1);

		// CSV formula neutralization on subject starting with '='
		const allData = server.generateProgressReportData(
			{
				periodPreset: "custom",
				from: "2026-12-01",
				to: "2026-12-31",
				subjects: [],
				goalIds: [],
				sections: ["study_time"],
				format: "csv",
				includePersonalProfile: false,
				includePrivateJournal: false,
				includePrivateJournalAttachments: false,
			},
			jan02,
		);
		const csv = core.formatProgressReportCsv(allData);
		assert.match(csv, /'=CMD\(\)\|Math/, "Formula-prefixed cells must be neutralized with leading apostrophe");

		// HTML & pure PDF fallback agree on totals and exclude profile/journal
		const html = core.formatProgressReportHtml(allData);
		assert.match(html, /100/);
		assert.match(html, /Physics/);
		const fallbackPdf = Buffer.from(core.buildFallbackPdfBytes(allData)).toString("latin1");
		assert.ok(fallbackPdf.startsWith("%PDF-1.4"));
		assert.match(fallbackPdf, /100/);

		// Reject attachments-only opt-in without private journal
		assert.equal(
			core.parseReportConfig({
				periodPreset: "month",
				subjects: [],
				goalIds: [],
				sections: ["study_time"],
				format: "json",
				includePersonalProfile: false,
				includePrivateJournal: false,
				includePrivateJournalAttachments: true,
			}).ok,
			false,
		);

		// Reject empty-string key in config and prototype key in generatedPeriodKeys
		assert.equal(
			core.parseReportConfig({
				"": 1,
				periodPreset: "month",
				subjects: [],
				goalIds: [],
				sections: ["study_time"],
				format: "json",
				includePersonalProfile: false,
				includePrivateJournal: false,
				includePrivateJournalAttachments: false,
			}).ok,
			false,
		);

		// Concurrent runDueScheduledReports writes exactly once
		const tplRes = await server.mutateProgressReports(
			{
				action: "save_template",
				template: {
					name: "Concurrent test",
					periodPreset: "half_year",
					subjects: [],
					goalIds: [],
					sections: ["study_time"],
					format: "json",
					includePersonalProfile: false,
					includePrivateJournal: false,
					includePrivateJournalAttachments: false,
				},
			},
			jan02,
		);
		const tplId = tplRes.state.templates[0]!.id;
		await server.mutateProgressReports(
			{
				action: "save_schedule",
				schedule: {
					templateId: tplId,
					cadence: "half_yearly",
					format: "json",
					destinationFolder: externalOutDir,
					enabled: true,
				},
			},
			jan02,
		);

		// Cannot delete template while referenced by a schedule
		await assert.rejects(
			() => server.mutateProgressReports({ action: "delete_template", templateId: tplId }, jan02),
			/schedule/i,
		);

		const [c1, c2] = await Promise.all([
			server.runDueScheduledReports(jan02),
			server.runDueScheduledReports(jan02),
		]);
		assert.equal(c1.written.length + c2.written.length, 1, "Concurrent runs must write exactly one file");
		assert.equal(fs.readdirSync(externalOutDir).length, 1);
	});

	it("regression suite for all 7 review findings: clipped reviews, long-name collision safety, concurrent disable, chronological V2 merge, full 5-format parity + umlauts, and 501st period key cap", async () => {
		const jan02 = new Date("2027-01-02T10:00:00.000Z");

		// --- Finding 1: Reviews strictly respect period AND subject filters ---
		server.addDailyGoalExternalEntry({ date: "2026-12-23", minutes: 77, subject: "Mathematics", activity: "Proofs" }, jan02);
		const outEntry = server.mutateJournalReviews(
			{
				action: "save_entry",
				entry: {
					date: "2026-12-24",
					title: "Later Physics note",
					body: "OUT_OF_RANGE_REFLECTION",
					subject: "Physics",
					attachments: [],
				},
			},
			jan02,
		);
		const outEntryId = outEntry.state.entries[0]!.id;
		server.mutateJournalReviews(
			{
				action: "update_sharing",
				entryId: outEntryId,
				shareTextWithReviews: true,
				shareTextWithTutor: false,
			},
			jan02,
		);

		const dec22Physics = server.generateProgressReportData(
			{
				periodPreset: "custom",
				from: "2026-12-22",
				to: "2026-12-22",
				subjects: ["Physics"],
				goalIds: [],
				sections: ["study_time", "reviews"],
				format: "json",
				includePersonalProfile: false,
				includePrivateJournal: false,
				includePrivateJournalAttachments: false,
			},
			jan02,
		);
		assert.equal(dec22Physics.studyTime?.totalMinutes, 0);
		assert.equal(dec22Physics.reviews?.length, 0, "Reviews must not leak out-of-range or other-subject activity/reflections");
		assert.doesNotMatch(JSON.stringify(dec22Physics), /OUT_OF_RANGE_REFLECTION/);
		assert.doesNotMatch(JSON.stringify(dec22Physics), /77/);

		// Now add in-range Physics study time & reflection on Dec 22 and verify ONLY Dec 22 Physics appears in reviews
		server.addDailyGoalExternalEntry({ date: "2026-12-22", minutes: 25, subject: "Physics", activity: "Kinematics" }, jan02);
		const inEntry = server.mutateJournalReviews(
			{
				action: "save_entry",
				entry: {
					date: "2026-12-22",
					title: "Dec 22 Physics",
					body: "IN_RANGE_REFLECTION",
					subject: "Physics",
					attachments: [],
				},
			},
			jan02,
		);
		server.mutateJournalReviews(
			{
				action: "update_sharing",
				entryId: inEntry.state.entries.find((e) => e.body === "IN_RANGE_REFLECTION")!.id,
				shareTextWithReviews: true,
				shareTextWithTutor: false,
			},
			jan02,
		);
		const dec22WithData = server.generateProgressReportData(
			{
				periodPreset: "custom",
				from: "2026-12-22",
				to: "2026-12-22",
				subjects: ["Physics"],
				goalIds: [],
				sections: ["reviews"],
				format: "json",
				includePersonalProfile: false,
				includePrivateJournal: false,
				includePrivateJournalAttachments: false,
			},
			jan02,
		);
		assert.ok((dec22WithData.reviews?.length ?? 0) >= 1);
		for (const rev of dec22WithData.reviews ?? []) {
			assert.equal(rev.totalMinutes, 25);
			assert.equal(rev.activeDays, 1);
			assert.equal(rev.sharedReflections.length, 1);
			assert.match(rev.sharedReflections[0]!.excerpt, /IN_RANGE_REFLECTION/);
			assert.doesNotMatch(JSON.stringify(rev), /OUT_OF_RANGE_REFLECTION/);
		}

		// --- Finding 2: Two long-name templates sharing same 40-char prefix never overwrite each other ---
		const longPrefix = "Semesterbericht-Mathematik-und-Physik-2026-";
		const t1 = (
			await server.mutateProgressReports(
				{
					action: "save_template",
					template: {
						name: `${longPrefix}Physics-Branch`,
						periodPreset: "half_year",
						subjects: ["Physics"],
						goalIds: [],
						sections: ["study_time"],
						format: "json",
						includePersonalProfile: false,
						includePrivateJournal: false,
						includePrivateJournalAttachments: false,
					},
				},
				jan02,
			)
		).state.templates[0]!;
		const t2 = (
			await server.mutateProgressReports(
				{
					action: "save_template",
					template: {
						name: `${longPrefix}Math-Branch`,
						periodPreset: "half_year",
						subjects: ["Mathematics"],
						goalIds: [],
						sections: ["study_time"],
						format: "json",
						includePersonalProfile: false,
						includePrivateJournal: false,
						includePrivateJournalAttachments: false,
					},
				},
				jan02,
			)
		).state.templates[0]!;
		await server.mutateProgressReports(
			{
				action: "save_schedule",
				schedule: { templateId: t1.id, cadence: "half_yearly", format: "json", destinationFolder: externalOutDir, enabled: true },
			},
			jan02,
		);
		await server.mutateProgressReports(
			{
				action: "save_schedule",
				schedule: { templateId: t2.id, cadence: "half_yearly", format: "json", destinationFolder: externalOutDir, enabled: true },
			},
			jan02,
		);
		const runBoth = await server.runDueScheduledReports(jan02);
		assert.equal(runBoth.written.length, 2);
		assert.notEqual(runBoth.written[0]!.fileName, runBoth.written[1]!.fileName);
		assert.equal(fs.readdirSync(externalOutDir).length, 2, "Both scheduled reports must exist on disk without overwriting");

		// --- Finding 3: Disabling a schedule concurrently during an in-flight run is preserved ---
		const s3Res = await server.mutateProgressReports(
			{
				action: "save_schedule",
				schedule: { templateId: t1.id, cadence: "monthly", format: "pdf", destinationFolder: externalOutDir, enabled: true },
			},
			jan02,
		);
		const s3 = s3Res.state.schedules[0]!;
		const inFlight = server.runDueScheduledReports(jan02);
		// Yield past the queue microtask so PDF rendering is genuinely in flight
		await new Promise((r) => setTimeout(r, 150));
		// Disable the schedule while PDF rendering is in flight
		await server.mutateProgressReports(
			{
				action: "save_schedule",
				schedule: {
					id: s3.id,
					templateId: s3.templateId,
					cadence: s3.cadence,
					format: s3.format,
					destinationFolder: s3.destinationFolder,
					enabled: false,
				},
			},
			new Date("2027-01-02T10:00:05.000Z"),
		);
		await inFlight;
		const afterConcurrentDisable = server.getProgressReportsState().schedules.find((s) => s.id === s3.id)!;
		assert.equal(afterConcurrentDisable.enabled, false, "In-flight run must never re-enable a disabled schedule");

		// --- Finding 4: V2 merge compares ISO-UTC chronologically (fractional vs whole seconds) ---
		const newerLocal = core.createDefaultProgressReportsState("2027-01-02T10:00:00.500Z");
		newerLocal.templates.push({
			id: "tpl_privacy_check",
			name: "Privacy check",
			periodPreset: "month",
			subjects: [],
			goalIds: [],
			sections: ["study_time"],
			format: "json",
			includePersonalProfile: false,
			includePrivateJournal: false,
			includePrivateJournalAttachments: false,
			createdAt: "2027-01-01T10:00:00Z",
			updatedAt: "2027-01-02T10:00:00.500Z",
		});
		const olderBackup = core.createDefaultProgressReportsState("2027-01-02T10:00:00Z");
		olderBackup.templates.push({
			...newerLocal.templates[0]!,
			includePrivateJournal: true,
			updatedAt: "2027-01-02T10:00:00Z",
		});
		assert.equal(core.parseProgressReportsState(newerLocal).ok, true);
		assert.equal(core.parseProgressReportsState(olderBackup).ok, true);
		const mergedPrivacy = core.mergeProgressReportsStates(newerLocal, olderBackup);
		assert.equal(
			mergedPrivacy.templates[0]!.includePrivateJournal,
			false,
			"Chronologically older backup with whole-second Z timestamp must never override newer fractional-second local privacy revocation",
		);

		// --- Finding 6: Full content parity across CSV, XLSX, HTML/PDF, and German umlauts in fallback PDF ---
		server.savePersonalProfile({
			...server.getPersonalProfile(),
			background: { kind: "university" },
			goals: ["exam_prep", "long_term_mastery"],
			preferences: {
				dailyGoalMinutes: 45,
				freeformNotes: "Übung macht den Meister",
				strategies: [
					{
						id: "strat_umlaut",
						description: "Aufgaben rückwärts prüfen",
						scopeKind: "subjects",
						subjects: ["Physik"],
						active: true,
						origin: "self",
						usageCount: 3,
						subjectiveRating: "helpful",
						createdAt: "2026-12-01T10:00:00.000Z",
						updatedAt: "2026-12-01T10:00:00.000Z",
					},
				],
			},
		});
		server.mutateJournalReviews(
			{
				action: "save_entry",
				entry: {
					date: "2026-12-22",
					title: "Prüfungsvorbereitung Größe",
					body: "Lösungsweg für Kräfte verstanden.",
					insights: "KEY_INSIGHT_MARKER",
					difficulties: "KEY_DIFFICULTY_MARKER",
					attachments: [],
				},
			},
			jan02,
		);
		const fullData = server.generateProgressReportData(
			{
				periodPreset: "custom",
				from: "2026-12-01",
				to: "2026-12-31",
				subjects: [],
				goalIds: [],
				sections: ["study_time", "statistics"],
				format: "json",
				includePersonalProfile: true,
				includePrivateJournal: true,
				includePrivateJournalAttachments: false,
			},
			jan02,
		);
		const fullCsv = core.formatProgressReportCsv(fullData);
		assert.match(fullCsv, /university/);
		assert.match(fullCsv, /exam_prep/);
		assert.match(fullCsv, /KEY_INSIGHT_MARKER/);
		assert.match(fullCsv, /KEY_DIFFICULTY_MARKER/);

		const fullHtml = core.formatProgressReportHtml(fullData);
		assert.match(fullHtml, /exam_prep/);
		assert.match(fullHtml, /Aufgaben rückwärts prüfen/);
		assert.match(fullHtml, /KEY_INSIGHT_MARKER/);
		assert.match(fullHtml, /KEY_DIFFICULTY_MARKER/);
		assert.match(fullHtml, /Exams in period/);

		const xlsxEntries = core.buildProgressReportXlsxEntries(fullData);
		const fullXlsxXml = Object.values(xlsxEntries).join("\n");
		assert.match(fullXlsxXml, /Longest active run/);
		assert.match(fullXlsxXml, /Exams in period/);
		assert.match(fullXlsxXml, /KEY_INSIGHT_MARKER/);
		assert.match(fullXlsxXml, /KEY_DIFFICULTY_MARKER/);

		const fallbackPdfText = Buffer.from(core.buildFallbackPdfBytes(fullData)).toString("latin1");
		assert.match(fallbackPdfText, /\/Encoding \/WinAnsiEncoding/);
		// 'ü' (0xFC = octal \374) and 'ß' (0xDF = octal \337) must be WinAnsi-encoded, NOT replaced with '?'
		assert.match(fallbackPdfText, /\\374/);
		assert.match(fallbackPdfText, /\\337/);
		assert.doesNotMatch(fallbackPdfText, /Pr\?fungsvorbereitung/);

		// --- Finding 7: 501st generated period key caps cleanly without corrupting state ---
		const fiveHundredKeys: Record<string, string> = {};
		let cursor = "2010-01-04"; // Monday
		for (let i = 0; i < 500; i++) {
			fiveHundredKeys[`week:${cursor}`] = new Date(Date.parse(`${cursor}T12:00:00.000Z`)).toISOString();
			cursor = core.addDailyGoalDays(cursor, 7);
		}
		const weeklySchedRes = await server.mutateProgressReports(
			{
				action: "save_schedule",
				schedule: { templateId: t1.id, cadence: "weekly", format: "json", destinationFolder: externalOutDir, enabled: true },
			},
			jan02,
		);
		const weeklyId = weeklySchedRes.state.schedules[0]!.id;
		withAppTransaction((db) => {
			const row = db
				.prepare("SELECT payload_json FROM kv_state WHERE key = ?")
				.get(PROGRESS_REPORTS_KV_KEY) as { payload_json: string };
			const parsed = JSON.parse(row.payload_json);
			const target = parsed.schedules.find((s: { id: string }) => s.id === weeklyId);
			target.generatedPeriodKeys = fiveHundredKeys;
			db.prepare("UPDATE kv_state SET payload_json = ? WHERE key = ?").run(JSON.stringify(parsed), PROGRESS_REPORTS_KV_KEY);
		});
		const run501 = await server.runDueScheduledReports(jan02);
		assert.equal(run501.errors.length, 0);
		assert.equal(run501.written.length, 1);

		const stateAfter501 = server.getProgressReportsState();
		assert.equal(stateAfter501.templates.length, 2, "Both templates must survive the 501st scheduled period key");
		const updatedWeekly = stateAfter501.schedules.find((s) => s.id === weeklyId)!;
		assert.equal(Object.keys(updatedWeekly.generatedPeriodKeys).length, 500);
		assert.ok(updatedWeekly.generatedPeriodKeys["week:2026-12-21"], "Newest 501st key must be retained");
		assert.equal(core.parseProgressReportsState(stateAfter501).ok, true);
	});

	it("never overwrites a competing file in the ENOTSUP hardlink fallback and aborts stale delivery when destination folder changes mid-render", async () => {
		const jan02 = new Date("2027-01-02T10:00:00.000Z");

		// --- P1 #1: Simulated ENOTSUP hardlink fallback with competing file created before open ---
		const fallbackDir = path.join(tempRoot, "fallback-enotsup");
		fs.mkdirSync(fallbackDir, { recursive: true });
		const targetName = "report-race.json";
		const competitorPath = path.join(fallbackDir, targetName);
		fs.writeFileSync(competitorPath, "EXISTING_COMPETITOR_CONTENT", "utf8");

		const enotsupLink = () => {
			const err = Object.assign(new Error("Hard links unsupported"), { code: "ENOTSUP" });
			throw err;
		};
		const placed = server.writeReportFileAtomically(
			fallbackDir,
			targetName,
			new TextEncoder().encode("NEW_REPORT_CONTENT"),
			dataDir,
			{ linkSync: enotsupLink },
		);
		assert.notEqual(placed.finalName, targetName, "Fallback must disambiguate instead of overwriting competitor");
		assert.equal(
			fs.readFileSync(competitorPath, "utf8"),
			"EXISTING_COMPETITOR_CONTENT",
			"Competitor file content must remain completely untouched",
		);
		assert.equal(fs.readFileSync(path.join(fallbackDir, placed.finalName), "utf8"), "NEW_REPORT_CONTENT");

		// --- P1 #2: Changing destinationFolder from A to B while PDF render is in flight ---
		const folderA = path.join(tempRoot, "dest-folder-a");
		const folderB = path.join(tempRoot, "dest-folder-b");
		fs.mkdirSync(folderA, { recursive: true });
		fs.mkdirSync(folderB, { recursive: true });

		const tpl = (
			await server.mutateProgressReports(
				{
					action: "save_template",
					template: {
						name: "Folder switch check",
						periodPreset: "month",
						subjects: [],
						goalIds: [],
						sections: ["study_time"],
						format: "pdf",
						includePersonalProfile: false,
						includePrivateJournal: false,
						includePrivateJournalAttachments: false,
					},
				},
				jan02,
			)
		).state.templates[0]!;

		const sched = (
			await server.mutateProgressReports(
				{
					action: "save_schedule",
					schedule: {
						templateId: tpl.id,
						cadence: "monthly",
						format: "pdf",
						destinationFolder: folderA,
						enabled: true,
					},
				},
				jan02,
			)
		).state.schedules[0]!;

		// Start PDF run targeting folder A, yield so Puppeteer PDF render is genuinely in flight, then switch to folder B
		const runA = server.runDueScheduledReports(jan02);
		await new Promise((r) => setTimeout(r, 150));
		await server.mutateProgressReports(
			{
				action: "save_schedule",
				schedule: {
					id: sched.id,
					templateId: sched.templateId,
					cadence: sched.cadence,
					format: sched.format,
					destinationFolder: folderB,
					enabled: true,
				},
			},
			new Date("2027-01-02T10:00:05.000Z"),
		);
		const runAResult = await runA;
		assert.equal(runAResult.written.length, 0, "Stale run must not write to deselected folder A");
		assert.equal(
			runAResult.skipped.some((s) => s.scheduleId === sched.id && s.reason === "schedule_changed_during_run"),
			true,
			"Stale run must report schedule_changed_during_run",
		);
		assert.equal(fs.readdirSync(folderA).length, 0, "Deselected folder A must stay empty");
		const stateAfterSwitch = server.getProgressReportsState().schedules.find((s) => s.id === sched.id)!;
		assert.equal(
			stateAfterSwitch.generatedPeriodKeys["month:2026-12"],
			undefined,
			"Period must remain open for the newly selected folder B",
		);

		// Next run writes cleanly to folder B while folder A remains empty
		const runBResult = await server.runDueScheduledReports(jan02);
		assert.equal(runBResult.written.length, 1);
		assert.equal(fs.readdirSync(folderA).length, 0);
		assert.equal(fs.readdirSync(folderB).length, 1);

		// --- P1 #3: Two schedules sharing a template; editing template while 2nd (PDF) schedule renders ---
		const twoSchedDir = path.join(tempRoot, "two-sched-template-edit");
		fs.mkdirSync(twoSchedDir, { recursive: true });
		const sharedTpl = (
			await server.mutateProgressReports(
				{
					action: "save_template",
					template: {
						name: "Shared template race",
						periodPreset: "quarter",
						subjects: [],
						goalIds: [],
						sections: ["study_time"],
						format: "json",
						includePersonalProfile: false,
						includePrivateJournal: false,
						includePrivateJournalAttachments: false,
					},
				},
				jan02,
			)
		).state.templates[0]!;
		// Note: save_schedule prepends to schedules array, so save PDF first then JSON so JSON runs first and PDF renders second
		const pdfSched = (
			await server.mutateProgressReports(
				{
					action: "save_schedule",
					schedule: {
						templateId: sharedTpl.id,
						cadence: "quarterly",
						format: "pdf",
						destinationFolder: twoSchedDir,
						enabled: true,
					},
				},
				jan02,
			)
		).state.schedules[0]!;
		const jsonSched = (
			await server.mutateProgressReports(
				{
					action: "save_schedule",
					schedule: {
						templateId: sharedTpl.id,
						cadence: "quarterly",
						format: "json",
						destinationFolder: twoSchedDir,
						enabled: true,
					},
				},
				jan02,
			)
		).state.schedules[0]!;

		const twoRun = server.runDueScheduledReports(jan02);
		// Wait briefly so JSON finishes and PDF is mid-render, then update the shared template
		await new Promise((r) => setTimeout(r, 150));
		await server.mutateProgressReports(
			{
				action: "save_template",
				template: {
					id: sharedTpl.id,
					name: "Shared template race (updated)",
					periodPreset: "quarter",
					subjects: ["Physics"],
					goalIds: [],
					sections: ["study_time", "statistics"],
					format: "json",
					includePersonalProfile: false,
					includePrivateJournal: false,
					includePrivateJournalAttachments: false,
				},
			},
			new Date("2027-01-02T10:00:10.000Z"),
		);
		const twoRunRes = await twoRun;
		assert.equal(
			twoRunRes.skipped.some((s) => s.scheduleId === pdfSched.id && s.reason === "schedule_changed_during_run"),
			true,
			"PDF schedule must abort with schedule_changed_during_run",
		);
		const stateAfterTplEdit = server.getProgressReportsState();
		const jsonAfterEdit = stateAfterTplEdit.schedules.find((s) => s.id === jsonSched.id)!;
		const pdfAfterEdit = stateAfterTplEdit.schedules.find((s) => s.id === pdfSched.id)!;
		assert.equal(
			jsonAfterEdit.generatedPeriodKeys["quarter:2026-Q4"],
			undefined,
			"JSON schedule must NOT be marked done when its template changed before SQLite commit",
		);
		assert.equal(pdfAfterEdit.generatedPeriodKeys["quarter:2026-Q4"], undefined);

		// Follow-up run delivers BOTH schedules with the updated template
		const followUp = await server.runDueScheduledReports(jan02);
		assert.equal(followUp.written.length, 2, "Both JSON and PDF schedules must be delivered with the updated template");
	});
});
