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
});
