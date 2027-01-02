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

function buildReviewForWindow(
	window: CompletedReviewWindow,
	state: JournalReviewsState,
	now: Date,
): PeriodReviewRecord | null {
	const nowMs = now.getTime();
	const nowIso = now.toISOString();
	const dailyState = projectionState(window.to);
	const activity = collectActivityEstimate();
	const goalMinutesForDate = dailyGoalTargetForDateResolver();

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

	const memory = getLearnerMemorySnapshot(now);
	const canonical = new Map(Object.entries(memory.canonicalCompetencyIds ?? {}));
	const gapHours = resolveLearnerSettings(effectiveSettings().learner).consolidationMinGapHours;

	const inWindow = (iso: string) => {
		const dk = iso.slice(0, 10);
		return dk >= window.from && dk <= window.to;
	};

	const independentSuccesses: PeriodReviewProofItem[] = memory.evidence
		.filter((ev) => isIndependentUnassistedProof(ev) && inWindow(ev.at))
		.sort((a, b) => b.at.localeCompare(a.at))
		.slice(0, 25)
		.map((ev) => ({
			id: ev.id,
			subject: ev.subject,
			topic: ev.topic,
			at: ev.at,
		}));

	// Confirmed progress on later review (2nd separated independent proof falling inside this period)
	const confirmedProgress: PeriodReviewProofItem[] = [];
	const seenConfirmed = new Set<string>();
	const origins = new Set(listErrorNotes().map((n) => n.evidenceId).filter(Boolean));
	for (const source of [
		...memory.watchpoints.filter((w) => w.status !== "dismissed"),
		...memory.evidence.filter((e) => origins.has(e.id)),
	]) {
		const rec = errorRecovery(source, memory.evidence, gapHours, canonical);
		if (rec && rec.proofs.length >= 2) {
			const second = rec.proofs[1]!;
			if (inWindow(second.at) && !seenConfirmed.has(second.id)) {
				seenConfirmed.add(second.id);
				const ev = memory.evidence.find((e) => e.id === second.id);
				if (ev) {
					confirmedProgress.push({ id: ev.id, subject: ev.subject, topic: ev.topic, at: ev.at });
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
			confirmedProgress.push({
				id: `comp:${comp.id}`,
				subject: comp.subject,
				topic: comp.title,
				at: comp.state.lastIndependentProofAt,
			});
		}
	}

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

	const sharedReflections = selectJournalReflectionsForReview(state.entries, window.from, window.to);

	// Avoid spamming cold-start users with empty reviews when nothing happened in that period
	if (
		totalMinutes === 0 &&
		independentSuccesses.length === 0 &&
		confirmedProgress.length === 0 &&
		sharedReflections.length === 0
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
			independentProofCount: independentSuccesses.length,
			confirmedProgressCount: confirmedProgress.length,
			activeWeakSpotCount: stillNeedsPractice.length,
		},
		independentSuccesses,
		confirmedProgress: confirmedProgress.slice(0, 25),
		stillNeedsPractice,
		sharedReflections,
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
		const newlyBuilt: PeriodReviewRecord[] = [];
		for (const win of missingWindows) {
			const built = buildReviewForWindow(win, state, now);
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

	// Project sharedReflections live from current entry sharing flags so revoking text or attachment sharing
	// takes effect immediately even on previously generated reviews!
	const projectedReviews = state.reviews
		.map((r) => ({
			...r,
			sharedReflections: selectJournalReflectionsForReview(state.entries, r.from, r.to),
		}))
		.sort((a, b) => b.to.localeCompare(a.to) || b.periodKey.localeCompare(a.periodKey));

	const sortedEntries = [...state.entries].sort(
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
		state,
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
			const id =
				typeof candidate.id === "string" && candidate.id.trim()
					? candidate.id.trim()
					: `jrn_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
			const existing = state.entries.find((e) => e.id === id);
			if (!existing && state.entries.length >= JOURNAL_ENTRIES_MAX) {
				throw new JournalReviewError(`At most ${JOURNAL_ENTRIES_MAX} journal entries are supported.`);
			}

			// Normalize attachments: default `shared: false` on new attachments so nothing is ever shared by accident
			let rawAttachments: unknown = [];
			if (candidate.attachments !== undefined) {
				if (!Array.isArray(candidate.attachments)) {
					throw new JournalReviewError("attachments must be an array.");
				}
				rawAttachments = candidate.attachments.map((att) => {
					if (!att || typeof att !== "object" || Array.isArray(att)) return att;
					const a = att as Record<string, unknown>;
					return {
						...a,
						id: typeof a.id === "string" && a.id.trim() ? a.id.trim() : `att_${randomUUID().replace(/-/g, "").slice(0, 10)}`,
						shared: a.shared === undefined ? false : a.shared,
					};
				});
			}

			const parsed = parseJournalEntry({
				...candidate,
				id,
				linkedChatIds: candidate.linkedChatIds ?? [],
				reflectionAnswers: candidate.reflectionAnswers ?? [],
				attachments: rawAttachments,
				// New entries default strictly to private (both flags false)
				sharing: candidate.sharing ?? existing?.sharing ?? { shareTextWithReviews: false, shareTextWithTutor: false },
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
