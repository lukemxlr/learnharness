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

	it("redacts private attachments from shared search results, blocks stale-tab share resurrection and pre-shared creation, removes revoked reflections from overview.state, handles 101 shared entries + V2 backup, validates periodKey/at/save_entry strictly, and uses local dates + uncapped counts + catch-up weeks", async () => {
		const jan02 = new Date("2027-01-02T10:00:00.000Z");

		// Finding 2b (P1): save_entry must reject creating a new entry with sharing pre-enabled or shared attachments
		assert.throws(
			() =>
				server.mutateJournalReviews(
					{
						action: "save_entry",
						entry: {
							date: "2026-12-23",
							body: "Pre-shared attempt",
							sharing: { shareTextWithReviews: true, shareTextWithTutor: true },
						},
					},
					jan02,
				),
			"New entries must not bypass privacy default via save_entry",
		);
		assert.throws(
			() =>
				server.mutateJournalReviews(
					{
						action: "save_entry",
						entry: {
							date: "2026-12-23",
							body: "Pre-shared attachment attempt",
							attachments: [{ id: "att_x", kind: "image", label: "x.png", attachmentId: "a".repeat(64), shared: true }],
						},
					},
					jan02,
				),
			"New entries must not allow pre-shared attachments via save_entry",
		);

		// Create entry with one private attachment + one attachment to share, then test Finding 1, 2a, 3
		const created = server.mutateJournalReviews(
			{
				action: "save_entry",
				entry: {
					date: "2026-12-23",
					title: "Optics note",
					body: "Snell law reflection works well.",
					attachments: [
						{ id: "att_priv", kind: "image", label: "PRIVATE_ONLY.png", attachmentId: "a".repeat(64) },
						{ id: "att_pub", kind: "image", label: "OPTICS_FIG.png", attachmentId: "b".repeat(64) },
					],
				},
			},
			jan02,
		);
		const entry = created.entries[0]!;
		const afterShare = server.mutateJournalReviews(
			{
				action: "update_sharing",
				entryId: entry.id,
				shareTextWithReviews: true,
				shareTextWithTutor: false,
				attachmentShares: { att_pub: true, att_priv: false },
			},
			jan02,
		);

		// Finding 1 (P1): shared search matching shared text must strip private attachments from returned entry objects!
		const sharedHits = core.filterJournalForSearch(afterShare.entries, "Snell law", "shared_reviews");
		assert.equal(sharedHits.length, 1);
		assert.equal(sharedHits[0]!.attachments.length, 1, "Private attachment must be stripped from shared search results");
		assert.equal(sharedHits[0]!.attachments[0]!.label, "OPTICS_FIG.png");
		assert.doesNotMatch(JSON.stringify(sharedHits), /PRIVATE_ONLY\.png/);

		// Finding 2a (P1): Tab A stale draft with att_pub.shared=true saved AFTER Tab B revokes all sharing
		// must NOT resurrect att_pub.shared!
		server.mutateJournalReviews(
			{
				action: "update_sharing",
				entryId: entry.id,
				shareTextWithReviews: false,
				shareTextWithTutor: false,
			},
			jan02,
		);
		// Finding 3 (P1): After revoke, NEITHER overview.reviews NOR overview.state.reviews may retain revoked reflection text!
		const afterRevokeView = server.getJournalReviewsOverview(jan02);
		assert.doesNotMatch(JSON.stringify(afterRevokeView.reviews), /Snell law/);
		assert.doesNotMatch(JSON.stringify(afterRevokeView.state.reviews), /Snell law/, "overview.state.reviews must not retain revoked text");

		// Now Tab A saves stale draft (attempting to keep old body edit without changing sharing via update_sharing)
		server.mutateJournalReviews(
			{
				action: "save_entry",
				entry: {
					id: entry.id,
					date: "2026-12-23",
					title: "Optics note edited",
					body: "Snell law reflection edited from Tab A.",
					attachments: [
						{ id: "att_priv", kind: "image", label: "PRIVATE_ONLY.png", attachmentId: "a".repeat(64) },
						{ id: "att_pub", kind: "image", label: "OPTICS_FIG.png", attachmentId: "b".repeat(64) },
					],
				},
			},
			jan02,
		);
		// Re-enable text sharing ONLY -> OPTICS_FIG.png must stay PRIVATE (never resurrected!)
		server.mutateJournalReviews(
			{
				action: "update_sharing",
				entryId: entry.id,
				shareTextWithReviews: true,
			},
			jan02,
		);
		const exportedAfter = server.exportJournalData({ format: "markdown", now: jan02 });
		assert.doesNotMatch(exportedAfter.content, /OPTICS_FIG\.png/, "Previously revoked attachment must never be resurrected by stale edit");

		// Swapping a shared attachment's file SHA under the SAME attachment ID must NEVER inherit shared=true!
		server.mutateJournalReviews(
			{
				action: "update_sharing",
				entryId: entry.id,
				shareTextWithReviews: true,
				attachmentShares: { att_pub: true },
			},
			jan02,
		);
		server.mutateJournalReviews(
			{
				action: "save_entry",
				entry: {
					id: entry.id,
					date: "2026-12-23",
					title: "Optics note swapped",
					body: "Snell law reflection with swapped file.",
					attachments: [
						{ id: "att_priv", kind: "image", label: "PRIVATE_ONLY.png", attachmentId: "a".repeat(64) },
						{ id: "att_pub", kind: "image", label: "NEW_PRIVATE_FILE.png", attachmentId: "c".repeat(64) },
					],
				},
			},
			jan02,
		);
		const afterSwap = server.getJournalReviewsOverview(jan02);
		const swappedAtt = afterSwap.entries.find((e) => e.id === entry.id)!.attachments.find((a) => a.id === "att_pub")!;
		assert.equal(swappedAtt.shared, false, "Swapping file SHA under same attachment ID must reset shared to false");
		assert.doesNotMatch(JSON.stringify(afterSwap.reviews), /NEW_PRIVATE_FILE\.png/);

		// V2 merge of a legacy backup containing persisted sharedReflections must strip them to [] in merged state
		const legacyIncoming: ReturnType<typeof core.createDefaultJournalReviewsState> = {
			...core.createDefaultJournalReviewsState("2027-01-01T10:00:00.000Z"),
			reviews: [
				{
					id: "rev_legacy_1",
					periodKind: "week",
					periodKey: "week:2026-12-14",
					from: "2026-12-14",
					to: "2026-12-20",
					label: "Weekly review · 2026-12-14 – 2026-12-20",
					generatedAt: "2027-01-01T10:00:00.000Z",
					metrics: {
						totalMinutes: 30,
						activeDays: 1,
						prevTotalMinutes: 0,
						prevActiveDays: 0,
						independentProofCount: 0,
						confirmedProgressCount: 0,
						activeWeakSpotCount: 0,
					},
					independentSuccesses: [],
					confirmedProgress: [],
					stillNeedsPractice: [],
					sharedReflections: [
						{
							entryId: entry.id,
							date: "2026-12-15",
							excerpt: "UNIQUE_LEGACY_REFLECTION",
							sharedAttachments: [],
						},
					],
				},
			],
		};
		const mergedLegacy = core.mergeJournalReviewsStates(afterSwap.state, legacyIncoming);
		assert.doesNotMatch(
			JSON.stringify(mergedLegacy.reviews),
			/UNIQUE_LEGACY_REFLECTION/,
			"mergeJournalReviewsStates must strip legacy persisted sharedReflections on merge",
		);

		// Finding 4 (P1): 101 review-shared entries in one completed week must produce stable review IDs & valid V2 backup!
		resetAll();
		for (let i = 0; i < 101; i++) {
			const res = server.mutateJournalReviews(
				{
					action: "save_entry",
					entry: {
						date: "2026-12-23",
						body: `Shared reflection #${i + 1}`,
					},
				},
				jan02,
			);
			const createdId = res.entries[0]!.id;
			server.mutateJournalReviews(
				{ action: "update_sharing", entryId: createdId, shareTextWithReviews: true },
				jan02,
			);
		}
		const open1 = server.getJournalReviewsOverview(jan02);
		const open2 = server.getJournalReviewsOverview(jan02);
		const w1 = open1.reviews.find((r) => r.periodKey === "week:2026-12-21");
		const w2 = open2.reviews.find((r) => r.periodKey === "week:2026-12-21");
		assert.ok(w1 && w2);
		assert.equal(w1.id, w2.id, "Repeated opens with 101 shared entries must keep the same stable review ID");
		assert.equal(core.parseJournalReviewsState(open1.state).ok, true, "101 shared entries must produce a valid V2 state");
		const b101 = await server.createBackupSnapshotV2Async({ dataDir, reason: "manual", includeLibrary: false });
		const dry101 = await server.restoreBackupSnapshotV2Async({ id: b101.id, dataDir, mode: "merge", dryRun: true });
		assert.equal(dry101.dryRun, true);

		// Finding 5 (P2): Strict validation of proof `at`, semantic `periodKey`, and non-silent `save_entry` errors
		const badProofRev = {
			...w1,
			independentSuccesses: [{ id: "ev_1", subject: "Math", topic: "Limits", at: "invalid" }],
		};
		assert.equal(core.parsePeriodReview(badProofRev).ok, false, "parsePeriodReview must reject invalid proof.at");
		const badMonthKey = {
			...w1,
			periodKind: "month" as const,
			periodKey: "month:2026-99",
			from: "2026-12-01",
			to: "2026-12-31",
		};
		assert.equal(core.parsePeriodReview(badMonthKey).ok, false, "parsePeriodReview must reject invalid month:2026-99");
		assert.throws(
			() => server.mutateJournalReviews({ action: "save_entry", entry: { id: "bad id!", date: "2026-12-23", body: "Hi" } }, jan02),
			"save_entry must reject invalid entry.id instead of silently replacing it",
		);
		assert.throws(
			() =>
				server.mutateJournalReviews(
					{ action: "save_entry", entry: { date: "2026-12-23", body: "Hi", createdAt: "invalid" } },
					jan02,
				),
			"save_entry must reject caller-supplied createdAt",
		);

		// Finding 6 (P2):
		// 6a: Uncapped independentProofCount (26 proofs -> metrics.independentProofCount === 26, preview capped at 25)
		// 6b: Local date assignment (proof at 2026-12-28 00:30 local time belongs to week:2026-12-28, NOT week:2026-12-21!)
		// 6c: Catch-up after longer absence (activity 3 weeks ago generates review for that missed week too!)
		resetAll();
		const localMon0030 = new Date(2026, 11, 28, 0, 30, 0); // 2026-12-28 00:30 local time!
		stores.learnerStore.appendEvidence({
			id: "ev_local_mon",
			dedupeKey: "ev_local_mon",
			at: localMon0030.toISOString(),
			sourceKind: "practice",
			subject: "Math",
			topic: "Integrals",
			competencyIds: ["c_int"],
			promptSummary: "Local Monday 00:30 proof",
			original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Correct", gradingMethod: "ai_assessment" },
			adjustments: [],
		});
		// 26 independent proofs in week 2026-12-07..2026-12-13 (3 weeks before Jan 2 -> tests BOTH uncapped count AND absence catch-up!)
		for (let i = 0; i < 26; i++) {
			const at = new Date(2026, 11, 9, 10, i, 0).toISOString();
			stores.learnerStore.appendEvidence({
				id: `ev_bulk_${i}`,
				dedupeKey: `ev_bulk_${i}`,
				at,
				sourceKind: "practice",
				subject: "Math",
				topic: `Topic ${i}`,
				competencyIds: [`c_${i}`],
				promptSummary: `Proof ${i}`,
				original: { outcome: "solved", rung: "R0", missClass: null, verdict: "Correct", gradingMethod: "ai_assessment" },
				adjustments: [],
			});
		}
		const jan05 = new Date(2027, 0, 5, 10, 0, 0); // Tue Jan 5 -> weeks 2026-12-07 and 2026-12-28 are both completed!
		const catchup = server.getJournalReviewsOverview(jan05);
		const wkDec07 = catchup.reviews.find((r) => r.periodKey === "week:2026-12-07");
		const wkDec21 = catchup.reviews.find((r) => r.periodKey === "week:2026-12-21");
		const wkDec28 = catchup.reviews.find((r) => r.periodKey === "week:2026-12-28");
		assert.ok(wkDec07, "Catch-up after absence must generate review for missed active week 2026-12-07");
		assert.equal(wkDec07.metrics.independentProofCount, 26, "independentProofCount must report all 26 proofs, not capped 25");
		assert.equal(wkDec07.independentSuccesses.length, 25, "Display list stays capped at 25");
		assert.equal(wkDec21, undefined, "Local Mon 2026-12-28 00:30 proof must NOT be attributed to previous week 2026-12-21");
		assert.ok(wkDec28, "Local Mon 2026-12-28 00:30 proof must appear in week 2026-12-28");
		assert.equal(wkDec28.metrics.independentProofCount, 1);
	});
});
