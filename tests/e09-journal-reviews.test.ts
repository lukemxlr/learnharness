import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-e09-journal-"));
const dataDir = path.join(tempRoot, "profile");
const authFile = path.join(tempRoot, "auth.json");
fs.mkdirSync(dataDir, { recursive: true });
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
const { stores } = await import("../src/server/stores.ts");
const { JOURNAL_REVIEWS_KV_KEY } = await import("../src/store/sqlite/journal-reviews.ts");
const { DAILY_GOAL_KV_KEY } = await import("../src/core/contracts/daily-goal.ts");

function resetAll() {
	withAppTransaction((db) => {
		db.prepare("DELETE FROM kv_state WHERE key IN (?, ?)").run(JOURNAL_REVIEWS_KV_KEY, DAILY_GOAL_KV_KEY);
	});
	server.clearPersonalProfile("all");
}

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe("E09 automatic reviews, private journal, separated text/attachment sharing, and V2 backup", () => {
	beforeEach(() => {
		resetAll();
	});

	it("generates weekly and monthly reviews once on first open after period end (even without AI) and clears Today notice once read", () => {
		// Log activity inside completed week (2026-12-21..2026-12-27) and completed month (2026-12)
		const jan02 = new Date("2027-01-02T10:00:00.000Z");
		server.addDailyGoalExternalEntry(
			{ date: "2026-12-22", minutes: 45, subject: "Physics", activity: "Problem set" },
			jan02,
		);
		server.addDailyGoalExternalEntry(
			{ date: "2026-12-24", minutes: 30, subject: "Physics", activity: "Summary" },
			jan02,
		);

		// First open on 2027-01-02 generates completed weekly (2026-12-21..2026-12-27) and monthly (2026-12) reviews once
		const first = server.getJournalReviewsOverview(jan02);
		assert.equal(first.reviews.length, 2, "Should generate one weekly review and one monthly review");
		const weekReview = first.reviews.find((r) => r.periodKind === "week");
		const monthReview = first.reviews.find((r) => r.periodKind === "month");
		assert.ok(weekReview);
		assert.ok(monthReview);
		assert.equal(weekReview.periodKey, "week:2026-12-21");
		assert.equal(monthReview.periodKey, "month:2026-12");
		assert.equal(weekReview.metrics.totalMinutes, 75);
		assert.equal(weekReview.metrics.activeDays, 2);
		assert.ok(first.unreadNoticeReview, "Unread review should surface a subtle Today notice");

		// Re-opening must NEVER create duplicate reviews
		const second = server.getJournalReviewsOverview(jan02);
		assert.equal(second.reviews.length, 2);

		// Snoozing ("Later") hides Today notice for today, while marking read clears it permanently
		const afterSnooze = server.mutateJournalReviews(
			{ action: "snooze_review_notice", reviewId: first.unreadNoticeReview.id },
			jan02,
		);
		assert.notEqual(afterSnooze.unreadNoticeReview?.id, first.unreadNoticeReview.id);

		// Mark both reviews read -> Today notice is permanently gone even on the next day
		for (const rev of first.reviews) {
			server.mutateJournalReviews({ action: "mark_review_read", reviewId: rev.id }, jan02);
		}
		const jan03 = new Date("2027-01-03T10:00:00.000Z");
		const nextDay = server.getJournalReviewsOverview(jan03);
		assert.equal(nextDay.unreadNoticeReview, null, "Read reviews must not reappear on Today");
		assert.equal(nextDay.reviews.length, 2, "Reviews remain accessible chronologically under Progress");
	});

	it("keeps attachments strictly private when sharing journal text for reviews or tutor, across reviews, tutor brief, search, and exports", () => {
		const jan02 = new Date("2027-01-02T10:00:00.000Z");
		server.changeTutorContext({ action: "share", enabled: true });

		// Create entry inside completed Dec 2026 week with TWO attachments (both private by default)
		const created = server.mutateJournalReviews(
			{
				action: "save_entry",
				entry: {
					date: "2026-12-23",
					title: "Kinematics reflection",
					body: "Vector projection insight finally clicked today.",
					subject: "Physics",
					insights: "Drawing axes first avoids sign mistakes.",
					concentration: 4,
					motivation: 5,
					attachments: [
						{ id: "att_priv", kind: "image", label: "SECRET_PRIVATE_SCAN.png", attachmentId: "a".repeat(64) },
						{ id: "att_pub", kind: "handwriting", label: "SHARED_DIAGRAM.png", attachmentId: "b".repeat(64) },
					],
				},
			},
			jan02,
		);

		const entry = created.entries[0]!;
		assert.equal(entry.sharing.shareTextWithReviews, false, "New entries must be private by default");
		assert.equal(entry.sharing.shareTextWithTutor, false, "New entries must be private by default");
		assert.equal(entry.attachments.every((a) => a.shared === false), true, "All new attachments must be private by default");

		// Share ONLY text for reviews (and explicitly share att_pub only, leaving att_priv private!)
		const afterReviewShare = server.mutateJournalReviews(
			{
				action: "update_sharing",
				entryId: entry.id,
				shareTextWithReviews: true,
				shareTextWithTutor: false,
				attachmentShares: { att_pub: true, att_priv: false },
			},
			jan02,
		);

		// 1. Review includes shared text + explicitly shared attachment, NEVER private attachment
		const weekReview = afterReviewShare.reviews.find((r) => r.periodKind === "week");
		assert.ok(weekReview);
		const reviewJson = JSON.stringify(weekReview);
		assert.match(reviewJson, /Vector projection insight/);
		assert.match(reviewJson, /SHARED_DIAGRAM\.png/);
		assert.doesNotMatch(reviewJson, /SECRET_PRIVATE_SCAN\.png/, "Private attachment must NEVER enter a review");

		// 2. Tutor brief receives NEITHER text NOR private attachment while shareTextWithTutor=false
		const chat = stores.chatStore.createChat("Physics Practice", "practice", { subject: "Physics" });
		const briefBeforeTutorShare = server.buildTutorMemoryBriefForChat(chat) ?? "";
		assert.doesNotMatch(briefBeforeTutorShare, /Vector projection insight/, "Review-only text must NOT reach tutor");
		assert.doesNotMatch(briefBeforeTutorShare, /SECRET_PRIVATE_SCAN\.png/);

		// 3. Shared search NEVER returns private attachments
		assert.equal(
			core.filterJournalForSearch(afterReviewShare.entries, "SECRET_PRIVATE_SCAN", "shared_reviews").length,
			0,
			"Shared review search must never match private attachments",
		);
		assert.equal(
			core.filterJournalForSearch(afterReviewShare.entries, "SECRET_PRIVATE_SCAN", "shared_tutor").length,
			0,
			"Shared tutor search must never match private attachments",
		);

		// 4. Default export (Markdown & JSON) NEVER includes private attachments
		const mdExport = server.exportJournalData({ format: "markdown", now: jan02 });
		const jsonExport = server.exportJournalData({ format: "json", now: jan02 });
		assert.match(mdExport.content, /Vector projection insight/);
		assert.doesNotMatch(mdExport.content, /SECRET_PRIVATE_SCAN\.png/, "Default Markdown export must never leak private attachment");
		assert.doesNotMatch(jsonExport.content, /SECRET_PRIVATE_SCAN\.png/, "Default JSON export must never leak private attachment");

		// 5. Enabling shareTextWithTutor shares text + explicitly shared attachment ONLY, STILL excluding private attachment
		server.mutateJournalReviews(
			{
				action: "update_sharing",
				entryId: entry.id,
				shareTextWithReviews: true,
				shareTextWithTutor: true,
				attachmentShares: { att_pub: true, att_priv: false },
			},
			jan02,
		);
		const briefAfterTutorShare = server.buildTutorMemoryBriefForChat(chat) ?? "";
		assert.match(briefAfterTutorShare, /Vector projection insight/, "Tutor-shared text should reach tutor context");
		assert.match(briefAfterTutorShare, /SHARED_DIAGRAM\.png/);
		assert.doesNotMatch(
			briefAfterTutorShare,
			/SECRET_PRIVATE_SCAN\.png/,
			"Private attachment must NEVER reach tutor even when text is shared with tutor",
		);

		// 6. Revoking review sharing removes reflection immediately from already-generated review
		const afterRevoke = server.mutateJournalReviews(
			{
				action: "update_sharing",
				entryId: entry.id,
				shareTextWithReviews: false,
				shareTextWithTutor: false,
			},
			jan02,
		);
		const revokedReview = afterRevoke.reviews.find((r) => r.periodKind === "week")!;
		assert.doesNotMatch(JSON.stringify(revokedReview), /Vector projection insight/);
	});

	it("validates strictly (including unknown and empty-string keys) and preserves journal entries, privacy flags, and reviews across V2 backup merge", async () => {
		const jan02 = new Date("2027-01-02T10:00:00.000Z");

		// Reject invalid inputs strictly
		assert.throws(() =>
			server.mutateJournalReviews({ action: "save_entry", entry: { date: "not-a-date", body: "Hi" } }, jan02),
		);
		assert.throws(() =>
			server.mutateJournalReviews({ action: "save_entry", entry: { date: "2026-12-23", body: "   " } }, jan02),
		);
		assert.throws(() =>
			server.mutateJournalReviews(
				{ action: "save_entry", entry: { date: "2026-12-23", body: "Hi", concentration: 6 } },
				jan02,
			),
		);
		assert.throws(() =>
			server.mutateJournalReviews(
				{ action: "save_entry", entry: { date: "2026-12-23", body: "Hi", unknownField: 1 } },
				jan02,
			),
		);
		assert.equal(
			core.parseJournalReviewsState({ "": 1, ...core.createDefaultJournalReviewsState("2027-01-02T10:00:00.000Z") }).ok,
			false,
			"Strict parser must reject empty-string extra keys",
		);

		// Create entry + generate review + mark read, then verify genuine V2 backup merge recovery
		server.addDailyGoalExternalEntry({ date: "2026-12-22", minutes: 30, subject: "Math" }, jan02);
		const saved = server.mutateJournalReviews(
			{
				action: "save_entry",
				entry: {
					date: "2026-12-22",
					title: "Private note",
					body: "Keep this completely private.",
					attachments: [{ id: "att_1", kind: "document", label: "PrivateSheet.pdf", libraryId: "lib_1" }],
				},
			},
			jan02,
		);
		const rev = saved.reviews[0]!;
		server.mutateJournalReviews({ action: "mark_review_read", reviewId: rev.id }, jan02);

		const backup = await server.createBackupSnapshotV2Async({ dataDir, reason: "manual", includeLibrary: false });
		assert.ok(backup.id);

		// Delete learning_journal from SQLite before merge-restore to prove real recovery
		withAppTransaction((db) => {
			db.prepare("DELETE FROM kv_state WHERE key = ?").run(JOURNAL_REVIEWS_KV_KEY);
		});
		assert.equal(server.getJournalReviewsState().entries.length, 0);

		const restored = await server.restoreBackupSnapshotV2Async({ id: backup.id, dataDir, mode: "merge" });
		assert.equal(restored.dryRun, false);

		const afterRestore = server.getJournalReviewsState();
		assert.equal(afterRestore.entries.length, 1);
		assert.equal(afterRestore.entries[0]!.sharing.shareTextWithReviews, false);
		assert.equal(afterRestore.entries[0]!.sharing.shareTextWithTutor, false);
		assert.equal(afterRestore.entries[0]!.attachments[0]!.shared, false);
		const restoredRev = afterRestore.reviews.find((r) => r.periodKey === rev.periodKey);
		assert.ok(restoredRev?.readAt, "Review readAt state must survive V2 backup merge");
	});
});
