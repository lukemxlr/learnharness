import { randomUUID } from "node:crypto";
import { toDateKey } from "../core/activity/index-model.ts";
import { projectDailyLearningTimeSeries } from "../core/daily-goal.ts";
import { errorRecovery, isIndependentUnassistedProof, resolveLearnerSettings } from "../core/learner/status.ts";
import {
	buildJournalExport,
	completedReviewPeriodsForDate,
	JOURNAL_ENTRIES_MAX,
	parseJournalEntry,
	selectJournalReflectionsForReview,
	selectUnreadReviewNotice,
	type CompletedReviewWindow,
	type JournalReviewsOverview,
	type JournalReviewsState,
	type PeriodReviewProofItem,
	type PeriodReviewRecord,
} from "../core/learner/journal-reviews.ts";
import { emitAppDbEvent, withAppReadTransaction, withAppTransaction } from "../store/sqlite/db.ts";
import { readJournalReviews, writeJournalReviews } from "../store/sqlite/journal-reviews.ts";
import { collectActivityEstimate, dailyGoalTargetForDateResolver, projectionState } from "./daily-goal.ts";
import { listErrorNotes } from "./error-notes.ts";
import { getLearnerMemorySnapshot } from "./learner-memory.ts";
import { effectiveSettings, stores } from "./stores.ts";

export class JournalReviewError extends Error {
	constructor(
		message: string,
		readonly status: 400 | 404 = 400,
	) {
		super(message);
		this.name = "JournalReviewError";
	}
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ID_RE = /^[a-zA-Z0-9_:-]{1,96}$/;
const ALLOWED_SAVE_ENTRY_KEYS = new Set([
	"id",
	"date",
	"title",
	"body",
	"subject",
	"goalId",
	"linkedChatIds",
	"insights",
	"difficulties",
	"concentration",
	"motivation",
	"nextGoals",
	"reflectionAnswers",
	"attachments",
]);

function assertAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, context: string) {
	for (const key of Object.keys(obj)) {
		if (!allowed.has(key)) {
			throw new JournalReviewError(`Unknown ${context} field: ${JSON.stringify(key)}`);
		}
	}
}

export function getJournalReviewsState(): JournalReviewsState {
	return withAppReadTransaction((db) => readJournalReviews(db));
}

interface ReviewGenerationContext {
	now: Date;
	nowIso: string;
	dailyState: ReturnType<typeof projectionState>;
	activity: ReturnType<typeof collectActivityEstimate>;
	goalMinutesForDate: ReturnType<typeof dailyGoalTargetForDateResolver>;
	memory: ReturnType<typeof getLearnerMemorySnapshot>;
	canonical: Map<string, string>;
	gapHours: number;
	errorOrigins: Set<string>;
	stillNeedsPractice: PeriodReviewRecord["stillNeedsPractice"];
	activeDates: Set<string>;
}

function createReviewGenerationContext(now: Date, state: JournalReviewsState): ReviewGenerationContext {
	const today = toDateKey(now);
	const dailyState = projectionState(today);
	const activity = collectActivityEstimate();
	const goalMinutesForDate = dailyGoalTargetForDateResolver();
	const memory = getLearnerMemorySnapshot(now);
	const canonical = new Map(Object.entries(memory.canonicalCompetencyIds ?? {}));
	const gapHours = resolveLearnerSettings(effectiveSettings().learner).consolidationMinGapHours;
	const errorOrigins = new Set(listErrorNotes().map((n) => n.evidenceId).filter((id): id is string => Boolean(id)));
	const stillNeedsPractice = [
		...memory.watchpoints
			.filter((w) => w.status === "active")
			.slice(0, 10)
			.map((w) => ({
				id: w.id,
				subject: w.subject,
				title: w.title,
				reason: "Active difficulty to practise again.",
			})),
		...memory.competencies
			.filter((c) => !c.archived && !c.mergedIntoId && c.state.dueState !== "none")
			.slice(0, 10)
			.map((c) => ({
				id: c.id,
				subject: c.subject,
				title: c.title,
				reason: c.state.dueReason || "Due for a refresh check.",
			})),
	].slice(0, 15);

	// Fast date index so empty lookback windows skip projection in O(1)
	const activeDates = new Set<string>();
	for (const entry of dailyState.entries) {
		if (entry.kind === "timer") {
			for (const seg of entry.segments) {
				activeDates.add(toDateKey(new Date(seg.startAt)));
				if (seg.endAt) activeDates.add(toDateKey(new Date(seg.endAt)));
			}
		} else {
			activeDates.add(entry.date);
		}
	}
	for (const interval of activity.intervals) {
		activeDates.add(toDateKey(new Date(interval.startMs)));
		activeDates.add(toDateKey(new Date(interval.endMs)));
	}
	for (const untimed of activity.untimed) {
		activeDates.add(untimed.date);
	}
	for (const ev of memory.evidence) {
		const ms = Date.parse(ev.at);
		if (Number.isFinite(ms)) activeDates.add(toDateKey(new Date(ms)));
	}
	for (const e of state.entries) {
		if (e.sharing.shareTextWithReviews) activeDates.add(e.date);
	}

	return {
		now,
		nowIso: now.toISOString(),
		dailyState,
		activity,
		goalMinutesForDate,
		memory,
		canonical,
		gapHours,
		errorOrigins,
		stillNeedsPractice,
		activeDates,
	};
}

function windowHasAnyActivity(window: CompletedReviewWindow, activeDates: ReadonlySet<string>): boolean {
	for (const dk of activeDates) {
		if (dk >= window.from && dk <= window.to) return true;
	}
	return false;
}

function buildReviewForWindow(
	window: CompletedReviewWindow,
	state: JournalReviewsState,
	ctx: ReviewGenerationContext,
): PeriodReviewRecord | null {
	if (!windowHasAnyActivity(window, ctx.activeDates)) return null;
	const nowMs = ctx.now.getTime();
	const { nowIso, dailyState, activity, goalMinutesForDate, memory, canonical, gapHours, errorOrigins, stillNeedsPractice } = ctx;

	const currentSeries = projectDailyLearningTimeSeries({
		from: window.from,
		to: window.to,
		state: dailyState,
		activity,
		nowMs,
		goalMinutesForDate,
	});
	const prevSeries = projectDailyLearningTimeSeries({
		from: window.prevFrom,
		to: window.prevTo,
		state: dailyState,
		activity,
		nowMs,
		goalMinutesForDate,
	});

	const totalMinutes = currentSeries.reduce((s, d) => s + d.totalMinutes, 0);
	const activeDays = currentSeries.filter((d) => d.totalMinutes > 0).length;
	const prevTotalMinutes = prevSeries.reduce((s, d) => s + d.totalMinutes, 0);
	const prevActiveDays = prevSeries.filter((d) => d.totalMinutes > 0).length;

	// Use local calendar date (matching daily-goal & activity-index) so midnight-crossing timestamps stay in the right period
	const inWindow = (iso: string) => {
		const ms = Date.parse(iso);
		if (!Number.isFinite(ms)) return false;
		const dk = toDateKey(new Date(ms));
		return dk >= window.from && dk <= window.to;
	};

	const allIndependentSuccesses: PeriodReviewProofItem[] = memory.evidence
		.filter((ev) => isIndependentUnassistedProof(ev) && inWindow(ev.at))
		.sort((a, b) => b.at.localeCompare(a.at))
		.map((ev) => ({
			id: ev.id,
			subject: ev.subject,
			topic: ev.topic,
			at: ev.at,
		}));

	// Confirmed progress on later review (2nd separated independent proof falling inside this period)
	const allConfirmedProgress: PeriodReviewProofItem[] = [];
	const seenConfirmed = new Set<string>();
	for (const source of [
		...memory.watchpoints.filter((w) => w.status !== "dismissed"),
		...memory.evidence.filter((e) => errorOrigins.has(e.id)),
	]) {
		const rec = errorRecovery(source, memory.evidence, gapHours, canonical);
		if (rec && rec.proofs.length >= 2) {
			const second = rec.proofs[1]!;
			if (inWindow(second.at) && !seenConfirmed.has(second.id)) {
				seenConfirmed.add(second.id);
				const ev = memory.evidence.find((e) => e.id === second.id);
				if (ev) {
					allConfirmedProgress.push({ id: ev.id, subject: ev.subject, topic: ev.topic, at: ev.at });
				}
			}
		}
	}
	for (const comp of memory.competencies) {
		if (comp.archived || comp.mergedIntoId) continue;
		if (
			comp.state.masteryStatus === "consolidated" &&
			comp.state.lastIndependentProofAt &&
			inWindow(comp.state.lastIndependentProofAt) &&
			!seenConfirmed.has(`comp:${comp.id}`)
		) {
			seenConfirmed.add(`comp:${comp.id}`);
			allConfirmedProgress.push({
				id: `comp:${comp.id}`,
				subject: comp.subject,
				topic: comp.title,
				at: comp.state.lastIndependentProofAt,
			});
		}
	}

	const hasSharedReflections = selectJournalReflectionsForReview(state.entries, window.from, window.to).length > 0;

	// Avoid spamming cold-start users with empty reviews when nothing happened in that period
	if (
		totalMinutes === 0 &&
		allIndependentSuccesses.length === 0 &&
		allConfirmedProgress.length === 0 &&
		!hasSharedReflections
	) {
		return null;
	}

	return {
		id: `rev_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
		periodKind: window.periodKind,
		periodKey: window.periodKey,
		from: window.from,
		to: window.to,
		label: window.label,
		generatedAt: nowIso,
		metrics: {
			totalMinutes,
			activeDays,
			prevTotalMinutes,
			prevActiveDays,
			independentProofCount: allIndependentSuccesses.length,
			confirmedProgressCount: allConfirmedProgress.length,
			activeWeakSpotCount: stillNeedsPractice.length,
		},
		independentSuccesses: allIndependentSuccesses.slice(0, 25),
		confirmedProgress: allConfirmedProgress.slice(0, 25),
		stillNeedsPractice,
		// Never persist copied journal reflection text in SQLite reviews — always project live from state.entries
		// so revoking sharing or deleting an entry immediately leaves zero stale copies anywhere!
		sharedReflections: [],
	};
}

/** Ensures completed weekly/monthly reviews exist once per periodKey (idempotent) and projects live sharing. */
export function getJournalReviewsOverview(now = new Date()): JournalReviewsOverview {
	const today = toDateKey(now);
	const nowIso = now.toISOString();
	let state = getJournalReviewsState();
	const existingKeys = new Set(state.reviews.map((r) => r.periodKey));
	const windows = completedReviewPeriodsForDate(today);
	const missingWindows = windows.filter((w) => !existingKeys.has(w.periodKey));

	if (missingWindows.length > 0) {
		const ctx = createReviewGenerationContext(now, state);
		const newlyBuilt: PeriodReviewRecord[] = [];
		for (const win of missingWindows) {
			const built = buildReviewForWindow(win, state, ctx);
			if (built) newlyBuilt.push(built);
		}
		if (newlyBuilt.length > 0) {
			state = withAppTransaction((db) => {
				const fresh = readJournalReviews(db);
				const freshKeys = new Set(fresh.reviews.map((r) => r.periodKey));
				const toInsert = newlyBuilt.filter((r) => !freshKeys.has(r.periodKey));
				if (toInsert.length === 0) return fresh;
				const nextReviews = [...fresh.reviews, ...toInsert].sort(
					(a, b) => b.to.localeCompare(a.to) || b.periodKey.localeCompare(a.periodKey),
				);
				return writeJournalReviews(db, { ...fresh, reviews: nextReviews }, nowIso);
			});
		}
	}

	// Strip any legacy persisted reflection copies on state.reviews so overview.state never leaks revoked/deleted text,
	// while overview.reviews projects current shared reflections live from state.entries.
	const cleanState: JournalReviewsState = {
		...state,
		reviews: state.reviews.map((r) => (r.sharedReflections.length > 0 ? { ...r, sharedReflections: [] } : r)),
	};

	const projectedReviews = cleanState.reviews
		.map((r) => ({
			...r,
			sharedReflections: selectJournalReflectionsForReview(cleanState.entries, r.from, r.to),
		}))
		.sort((a, b) => b.to.localeCompare(a.to) || b.periodKey.localeCompare(a.periodKey));

	const sortedEntries = [...cleanState.entries].sort(
		(a, b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt),
	);

	const availableGoals = stores.goalsStore
		.listGoals()
		.filter((g) => g.status !== "archived")
		.map((g) => ({ id: g.id, title: g.title, subject: g.subject }));

	const availableChats = stores.chatStore
		.listChats()
		.slice(0, 30)
		.map((c) => ({ id: c.id, title: c.title }));

	return {
		today,
		state: cleanState,
		reviews: projectedReviews,
		entries: sortedEntries,
		unreadNoticeReview: selectUnreadReviewNotice(projectedReviews, today),
		availableGoals,
		availableChats,
	};
}

export function getUnreadPeriodReviewForDashboard(now = new Date()): PeriodReviewRecord | null {
	return getJournalReviewsOverview(now).unreadNoticeReview;
}

export function exportJournalData(options: {
	format: "markdown" | "json";
	includePrivateEntries?: boolean;
	includePrivateAttachments?: boolean;
	now?: Date;
}) {
	const overview = getJournalReviewsOverview(options.now ?? new Date());
	return buildJournalExport(overview.reviews, overview.entries, {
		format: options.format,
		includePrivateEntries: options.includePrivateEntries === true,
		includePrivateAttachments: options.includePrivateAttachments === true,
	});
}

export function mutateJournalReviews(raw: unknown, now = new Date()): JournalReviewsOverview {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new JournalReviewError("Invalid journal request.");
	}
	const data = raw as Record<string, unknown>;
	const action = data.action;
	const today = toDateKey(now);
	const nowIso = now.toISOString();

	withAppTransaction((db) => {
		const state = readJournalReviews(db);

		if (action === "save_entry") {
			assertAllowedKeys(data, new Set(["action", "entry"]), "request");
			if (!data.entry || typeof data.entry !== "object" || Array.isArray(data.entry)) {
				throw new JournalReviewError("entry object is required.");
			}
			const candidate = data.entry as Record<string, unknown>;
			assertAllowedKeys(candidate, ALLOWED_SAVE_ENTRY_KEYS, "entry");

			let id: string;
			if (candidate.id !== undefined) {
				if (typeof candidate.id !== "string" || !ID_RE.test(candidate.id.trim())) {
					throw new JournalReviewError("Invalid journal entry id.");
				}
				id = candidate.id.trim();
			} else {
				id = `jrn_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
			}

			const existing = state.entries.find((e) => e.id === id);
			if (!existing && state.entries.length >= JOURNAL_ENTRIES_MAX) {
				throw new JournalReviewError(`At most ${JOURNAL_ENTRIES_MAX} journal entries are supported.`);
			}

			// Sharing is strictly controlled via `update_sharing` only:
			// - New entries & new attachments ALWAYS start private (`false`).
			// - Editing an existing entry preserves server-side sharing flags ONLY when the attachment file reference
			//   (kind, attachmentId, libraryId) is unchanged — swapping a file under the same ID resets `shared: false`.
			const existingAttById = new Map(existing?.attachments.map((a) => [a.id, a]) ?? []);
			let rawAttachments: unknown = [];
			if (candidate.attachments !== undefined) {
				if (!Array.isArray(candidate.attachments)) {
					throw new JournalReviewError("attachments must be an array.");
				}
				rawAttachments = candidate.attachments.map((att) => {
					if (!att || typeof att !== "object" || Array.isArray(att)) {
						throw new JournalReviewError("Attachment must be an object.");
					}
					const a = att as Record<string, unknown>;
					if (a.shared !== undefined) {
						throw new JournalReviewError("Use update_sharing to change attachment sharing.");
					}
					let attId: string;
					if (a.id !== undefined) {
						if (typeof a.id !== "string" || !ID_RE.test(a.id.trim())) {
							throw new JournalReviewError("Invalid attachment id.");
						}
						attId = a.id.trim();
					} else {
						attId = `att_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
					}
					const prevAtt = existingAttById.get(attId);
					const nextAttachmentId =
						typeof a.attachmentId === "string" && a.attachmentId.trim() ? a.attachmentId.trim().toLowerCase() : undefined;
					const nextLibraryId =
						typeof a.libraryId === "string" && a.libraryId.trim() ? a.libraryId.trim() : undefined;
					const sameFileRef =
						Boolean(prevAtt) &&
						prevAtt!.kind === a.kind &&
						prevAtt!.attachmentId === nextAttachmentId &&
						prevAtt!.libraryId === nextLibraryId;
					return {
						...a,
						id: attId,
						shared: sameFileRef ? prevAtt!.shared : false,
					};
				});
			}

			const parsed = parseJournalEntry({
				...candidate,
				id,
				linkedChatIds: candidate.linkedChatIds ?? [],
				reflectionAnswers: candidate.reflectionAnswers ?? [],
				attachments: rawAttachments,
				sharing: existing?.sharing ?? { shareTextWithReviews: false, shareTextWithTutor: false },
				createdAt: existing?.createdAt ?? nowIso,
				updatedAt: nowIso,
			});
			if (!parsed.ok) throw new JournalReviewError(parsed.error);

			const nextEntries = existing
				? state.entries.map((e) => (e.id === id ? parsed.entry : e))
				: [parsed.entry, ...state.entries];
			writeJournalReviews(db, { ...state, entries: nextEntries }, nowIso);
		} else if (action === "delete_entry") {
			assertAllowedKeys(data, new Set(["action", "entryId"]), "request");
			const entryId = typeof data.entryId === "string" ? data.entryId.trim() : "";
			if (!entryId || !state.entries.some((e) => e.id === entryId)) {
				throw new JournalReviewError("Journal entry not found.", 404);
			}
			writeJournalReviews(
				db,
				{ ...state, entries: state.entries.filter((e) => e.id !== entryId) },
				nowIso,
			);
		} else if (action === "update_sharing") {
			assertAllowedKeys(
				data,
				new Set(["action", "entryId", "shareTextWithReviews", "shareTextWithTutor", "attachmentShares"]),
				"request",
			);
			const entryId = typeof data.entryId === "string" ? data.entryId.trim() : "";
			const existing = state.entries.find((e) => e.id === entryId);
			if (!existing) throw new JournalReviewError("Journal entry not found.", 404);

			if (data.shareTextWithReviews !== undefined && typeof data.shareTextWithReviews !== "boolean") {
				throw new JournalReviewError("shareTextWithReviews must be a boolean.");
			}
			if (data.shareTextWithTutor !== undefined && typeof data.shareTextWithTutor !== "boolean") {
				throw new JournalReviewError("shareTextWithTutor must be a boolean.");
			}
			const nextSharing = {
				shareTextWithReviews:
					data.shareTextWithReviews !== undefined
						? (data.shareTextWithReviews as boolean)
						: existing.sharing.shareTextWithReviews,
				shareTextWithTutor:
					data.shareTextWithTutor !== undefined
						? (data.shareTextWithTutor as boolean)
						: existing.sharing.shareTextWithTutor,
			};

			const textShared = nextSharing.shareTextWithReviews || nextSharing.shareTextWithTutor;
			let nextAttachments = existing.attachments;
			if (data.attachmentShares !== undefined) {
				if (!data.attachmentShares || typeof data.attachmentShares !== "object" || Array.isArray(data.attachmentShares)) {
					throw new JournalReviewError("attachmentShares must be an object.");
				}
				const shareMap = data.attachmentShares as Record<string, unknown>;
				const knownIds = new Set(existing.attachments.map((a) => a.id));
				for (const [attId, val] of Object.entries(shareMap)) {
					if (FORBIDDEN_KEYS.has(attId) || !knownIds.has(attId)) {
						throw new JournalReviewError(`Unknown attachment id: ${attId}`);
					}
					if (typeof val !== "boolean") {
						throw new JournalReviewError(`Attachment share flag for ${attId} must be a boolean.`);
					}
					if (val === true && !textShared) {
						throw new JournalReviewError("Share entry text before sharing individual attachments.");
					}
				}
				nextAttachments = existing.attachments.map((att) =>
					Object.prototype.hasOwnProperty.call(shareMap, att.id)
						? { ...att, shared: shareMap[att.id] as boolean }
						: att,
				);
			}
			if (!textShared) {
				// Revoking all text sharing resets attachment shares so re-sharing text later never silently re-shares old attachments.
				nextAttachments = nextAttachments.map((att) => (att.shared ? { ...att, shared: false } : att));
			}

			const updatedEntry = {
				...existing,
				sharing: nextSharing,
				attachments: nextAttachments,
				updatedAt: nowIso,
			};
			writeJournalReviews(
				db,
				{
					...state,
					entries: state.entries.map((e) => (e.id === entryId ? updatedEntry : e)),
				},
				nowIso,
			);
		} else if (action === "mark_review_read") {
			assertAllowedKeys(data, new Set(["action", "reviewId"]), "request");
			const reviewId = typeof data.reviewId === "string" ? data.reviewId.trim() : "";
			const existing = state.reviews.find((r) => r.id === reviewId);
			if (!existing) throw new JournalReviewError("Review not found.", 404);
			if (!existing.readAt) {
				writeJournalReviews(
					db,
					{
						...state,
						reviews: state.reviews.map((r) => (r.id === reviewId ? { ...r, readAt: nowIso } : r)),
					},
					nowIso,
				);
			}
		} else if (action === "snooze_review_notice") {
			assertAllowedKeys(data, new Set(["action", "reviewId"]), "request");
			const reviewId = typeof data.reviewId === "string" ? data.reviewId.trim() : "";
			const existing = state.reviews.find((r) => r.id === reviewId);
			if (!existing) throw new JournalReviewError("Review not found.", 404);
			writeJournalReviews(
				db,
				{
					...state,
					reviews: state.reviews.map((r) => (r.id === reviewId ? { ...r, snoozedUntilDate: today } : r)),
				},
				nowIso,
			);
		} else {
			throw new JournalReviewError("Unknown journal action.");
		}

		emitAppDbEvent("learner-memory-changed", {});
	});

	return getJournalReviewsOverview(now);
}
