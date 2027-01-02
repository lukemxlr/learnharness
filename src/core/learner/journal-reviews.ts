/**
 * E09 Weekly & Monthly Learning Reviews and Private Learning Journal (Zone-3 pure).
 *
 * Privacy & architecture guarantees:
 * - Every new journal entry and every attachment starts strictly PRIVATE (shareTextWithReviews=false,
 *   shareTextWithTutor=false, attachment.shared=false).
 * - Sharing an entry's text for reviews or tutor NEVER automatically shares any attachment;
 *   only attachments individually opted in (`shared: true`) share the text's visibility.
 * - Private attachments NEVER appear in generated reviews, tutor briefs, shared searches, or default exports.
 * - Weekly and monthly reviews are generated deterministically from real learning data so the entire
 *   feature works 100% when AI/tutor is disabled.
 */

import { weekStartMon } from "../activity/index-model.ts";
import { addDailyGoalDays, isValidDailyGoalDateKey } from "../daily-goal.ts";
import type { TutorField } from "./tutor-context.ts";

export const JOURNAL_REVIEWS_VERSION = 1 as const;
export const JOURNAL_ENTRIES_MAX = 500;
export const JOURNAL_ENTRIES_STORAGE_MAX = 2000;
export const PERIOD_REVIEWS_MAX = 200;
export const PERIOD_REVIEWS_STORAGE_MAX = 500;
export const JOURNAL_ATTACHMENTS_MAX = 12;

export const JOURNAL_REFLECTION_PROMPTS = [
	"What clicked well during this study period?",
	"Where did you still hesitate or need help?",
	"What is one concrete goal for next week?",
] as const;

export type JournalAttachmentKind = "image" | "handwriting" | "document";

export interface JournalAttachment {
	id: string;
	kind: JournalAttachmentKind;
	label: string;
	attachmentId?: string;
	libraryId?: string;
	mimeType?: string;
	/** Strictly false by default; only shared when BOTH entry text is shared AND this flag is true. */
	shared: boolean;
}

export interface JournalEntrySharing {
	shareTextWithReviews: boolean;
	shareTextWithTutor: boolean;
}

export interface JournalReflectionAnswer {
	prompt: string;
	answer: string;
}

export interface JournalEntry {
	id: string;
	date: string;
	title?: string;
	body: string;
	subject?: string;
	goalId?: string;
	linkedChatIds: string[];
	insights?: string;
	difficulties?: string;
	concentration?: number;
	motivation?: number;
	nextGoals?: string;
	reflectionAnswers: JournalReflectionAnswer[];
	attachments: JournalAttachment[];
	sharing: JournalEntrySharing;
	createdAt: string;
	updatedAt: string;
}

export type ReviewPeriodKind = "week" | "month";

export interface PeriodReviewMetrics {
	totalMinutes: number;
	activeDays: number;
	prevTotalMinutes: number;
	prevActiveDays: number;
	independentProofCount: number;
	confirmedProgressCount: number;
	activeWeakSpotCount: number;
}

export interface PeriodReviewProofItem {
	id: string;
	subject: string;
	topic: string;
	at: string;
}

export interface PeriodReviewPracticeItem {
	id: string;
	subject: string;
	title: string;
	reason: string;
}

export interface PeriodReviewSharedReflection {
	entryId: string;
	date: string;
	title?: string;
	subject?: string;
	excerpt: string;
	sharedAttachments: Array<{
		id: string;
		kind: JournalAttachmentKind;
		label: string;
	}>;
}

export interface PeriodReviewRecord {
	id: string;
	periodKind: ReviewPeriodKind;
	periodKey: string;
	from: string;
	to: string;
	label: string;
	generatedAt: string;
	readAt?: string;
	snoozedUntilDate?: string;
	metrics: PeriodReviewMetrics;
	independentSuccesses: PeriodReviewProofItem[];
	confirmedProgress: PeriodReviewProofItem[];
	stillNeedsPractice: PeriodReviewPracticeItem[];
	sharedReflections: PeriodReviewSharedReflection[];
}

export interface JournalReviewsState {
	version: typeof JOURNAL_REVIEWS_VERSION;
	entries: JournalEntry[];
	reviews: PeriodReviewRecord[];
	updatedAt: string;
}

export interface JournalReviewsOverview {
	today: string;
	state: JournalReviewsState;
	reviews: PeriodReviewRecord[];
	entries: JournalEntry[];
	unreadNoticeReview: PeriodReviewRecord | null;
	availableGoals: Array<{ id: string; title: string; subject: string }>;
	availableChats: Array<{ id: string; title: string; subject?: string }>;
}

export function createDefaultJournalReviewsState(nowIso = "1970-01-01T00:00:00.000Z"): JournalReviewsState {
	return {
		version: JOURNAL_REVIEWS_VERSION,
		entries: [],
		reviews: [],
		updatedAt: nowIso,
	};
}

const STRICT_ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const ATTACHMENT_KINDS = new Set<string>(["image", "handwriting", "document"]);
const REVIEW_KINDS = new Set<string>(["week", "month"]);
const SHA256_RE = /^[a-f0-9]{64}$/i;
const ID_RE = /^[a-zA-Z0-9_:-]{1,96}$/;

const ALLOWED_STATE_KEYS = new Set(["version", "entries", "reviews", "updatedAt"]);
const ALLOWED_ENTRY_KEYS = new Set([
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
	"sharing",
	"createdAt",
	"updatedAt",
]);
const ALLOWED_ATTACHMENT_KEYS = new Set(["id", "kind", "label", "attachmentId", "libraryId", "mimeType", "shared"]);
const ALLOWED_SHARING_KEYS = new Set(["shareTextWithReviews", "shareTextWithTutor"]);
const ALLOWED_REFLECTION_KEYS = new Set(["prompt", "answer"]);
const ALLOWED_REVIEW_KEYS = new Set([
	"id",
	"periodKind",
	"periodKey",
	"from",
	"to",
	"label",
	"generatedAt",
	"readAt",
	"snoozedUntilDate",
	"metrics",
	"independentSuccesses",
	"confirmedProgress",
	"stillNeedsPractice",
	"sharedReflections",
]);
const ALLOWED_METRICS_KEYS = new Set([
	"totalMinutes",
	"activeDays",
	"prevTotalMinutes",
	"prevActiveDays",
	"independentProofCount",
	"confirmedProgressCount",
	"activeWeakSpotCount",
]);

function unknownKey(obj: Record<string, unknown>, allowed: ReadonlySet<string>): string | null {
	for (const key of Object.keys(obj)) {
		if (!allowed.has(key)) return key;
	}
	return null;
}

function isIsoUtc(value: unknown): value is string {
	if (typeof value !== "string" || !STRICT_ISO_UTC_RE.test(value)) return false;
	const ms = Date.parse(value);
	if (!Number.isFinite(ms)) return false;
	return new Date(ms).toISOString().startsWith(value.slice(0, 19));
}

function optionalText(value: unknown, field: string, maxLen: number): { ok: true; value?: string } | { ok: false; error: string } {
	if (value === undefined) return { ok: true, value: undefined };
	if (typeof value !== "string") return { ok: false, error: `${field} must be a string.` };
	const trimmed = value.trim();
	if (!trimmed) return { ok: true, value: undefined };
	if (trimmed.length > maxLen) return { ok: false, error: `${field} must be at most ${maxLen} characters.` };
	return { ok: true, value: trimmed };
}

export function parseJournalAttachment(
	raw: unknown,
): { ok: true; attachment: JournalAttachment } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "Attachment must be an object." };
	}
	const obj = raw as Record<string, unknown>;
	const extra = unknownKey(obj, ALLOWED_ATTACHMENT_KEYS);
	if (extra !== null) return { ok: false, error: `Unknown attachment field: ${JSON.stringify(extra)}` };

	if (typeof obj.id !== "string" || !ID_RE.test(obj.id.trim())) {
		return { ok: false, error: "Invalid attachment id." };
	}
	if (typeof obj.kind !== "string" || !ATTACHMENT_KINDS.has(obj.kind)) {
		return { ok: false, error: "Invalid attachment kind." };
	}
	if (typeof obj.label !== "string" || !obj.label.trim() || obj.label.trim().length > 200) {
		return { ok: false, error: "Attachment label must be 1–200 characters." };
	}
	const kind = obj.kind as JournalAttachmentKind;
	let attachmentId: string | undefined;
	let libraryId: string | undefined;
	if (obj.attachmentId !== undefined) {
		if (typeof obj.attachmentId !== "string" || !SHA256_RE.test(obj.attachmentId.trim())) {
			return { ok: false, error: "attachmentId must be a 64-char hex sha256." };
		}
		attachmentId = obj.attachmentId.trim().toLowerCase();
	}
	if (obj.libraryId !== undefined) {
		if (typeof obj.libraryId !== "string" || !obj.libraryId.trim() || obj.libraryId.trim().length > 128) {
			return { ok: false, error: "Invalid libraryId." };
		}
		libraryId = obj.libraryId.trim();
	}
	if (kind === "document" && !libraryId && !attachmentId) {
		return { ok: false, error: "Document attachments require a libraryId or attachmentId." };
	}
	if ((kind === "image" || kind === "handwriting") && !attachmentId && !libraryId) {
		return { ok: false, error: "Image and handwriting attachments require an attachmentId." };
	}
	const mimeTypeRes = optionalText(obj.mimeType, "mimeType", 100);
	if (!mimeTypeRes.ok) return mimeTypeRes;

	if (typeof obj.shared !== "boolean") {
		return { ok: false, error: "attachment.shared must be a boolean." };
	}

	return {
		ok: true,
		attachment: {
			id: obj.id.trim(),
			kind,
			label: obj.label.trim(),
			...(attachmentId ? { attachmentId } : {}),
			...(libraryId ? { libraryId } : {}),
			...(mimeTypeRes.value ? { mimeType: mimeTypeRes.value } : {}),
			shared: obj.shared,
		},
	};
}

export function parseJournalEntry(
	raw: unknown,
): { ok: true; entry: JournalEntry } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "Journal entry must be an object." };
	}
	const obj = raw as Record<string, unknown>;
	const extra = unknownKey(obj, ALLOWED_ENTRY_KEYS);
	if (extra !== null) return { ok: false, error: `Unknown journal entry field: ${JSON.stringify(extra)}` };

	if (typeof obj.id !== "string" || !ID_RE.test(obj.id.trim())) {
		return { ok: false, error: "Invalid journal entry id." };
	}
	if (typeof obj.date !== "string" || !isValidDailyGoalDateKey(obj.date.trim())) {
		return { ok: false, error: "Journal entry date must be YYYY-MM-DD." };
	}
	if (typeof obj.body !== "string" || !obj.body.trim() || obj.body.trim().length > 30_000) {
		return { ok: false, error: "Journal entry text must be 1–30000 characters." };
	}

	const titleRes = optionalText(obj.title, "title", 120);
	if (!titleRes.ok) return titleRes;
	const subjectRes = optionalText(obj.subject, "subject", 120);
	if (!subjectRes.ok) return subjectRes;
	const goalIdRes = optionalText(obj.goalId, "goalId", 128);
	if (!goalIdRes.ok) return goalIdRes;
	const insightsRes = optionalText(obj.insights, "insights", 4000);
	if (!insightsRes.ok) return insightsRes;
	const difficultiesRes = optionalText(obj.difficulties, "difficulties", 4000);
	if (!difficultiesRes.ok) return difficultiesRes;
	const nextGoalsRes = optionalText(obj.nextGoals, "nextGoals", 4000);
	if (!nextGoalsRes.ok) return nextGoalsRes;

	let concentration: number | undefined;
	if (obj.concentration !== undefined) {
		if (typeof obj.concentration !== "number" || !Number.isInteger(obj.concentration) || obj.concentration < 1 || obj.concentration > 5) {
			return { ok: false, error: "Concentration must be an integer from 1 to 5." };
		}
		concentration = obj.concentration;
	}
	let motivation: number | undefined;
	if (obj.motivation !== undefined) {
		if (typeof obj.motivation !== "number" || !Number.isInteger(obj.motivation) || obj.motivation < 1 || obj.motivation > 5) {
			return { ok: false, error: "Motivation must be an integer from 1 to 5." };
		}
		motivation = obj.motivation;
	}

	if (!Array.isArray(obj.linkedChatIds) || obj.linkedChatIds.length > 20) {
		return { ok: false, error: "linkedChatIds must be an array of at most 20 ids." };
	}
	const linkedChatIds: string[] = [];
	const seenChats = new Set<string>();
	for (const c of obj.linkedChatIds) {
		if (typeof c !== "string" || !c.trim() || c.trim().length > 128) {
			return { ok: false, error: "Invalid linkedChatIds entry." };
		}
		const trimmed = c.trim();
		if (!seenChats.has(trimmed)) {
			seenChats.add(trimmed);
			linkedChatIds.push(trimmed);
		}
	}

	if (!Array.isArray(obj.reflectionAnswers) || obj.reflectionAnswers.length > 10) {
		return { ok: false, error: "reflectionAnswers must be an array of at most 10 items." };
	}
	const reflectionAnswers: JournalReflectionAnswer[] = [];
	for (const item of obj.reflectionAnswers) {
		if (!item || typeof item !== "object" || Array.isArray(item)) {
			return { ok: false, error: "Invalid reflection answer." };
		}
		const rObj = item as Record<string, unknown>;
		const extraR = unknownKey(rObj, ALLOWED_REFLECTION_KEYS);
		if (extraR !== null) return { ok: false, error: `Unknown reflectionAnswers field: ${JSON.stringify(extraR)}` };
		if (typeof rObj.prompt !== "string" || !rObj.prompt.trim() || rObj.prompt.trim().length > 240) {
			return { ok: false, error: "Reflection prompt must be 1–240 characters." };
		}
		if (typeof rObj.answer !== "string" || !rObj.answer.trim() || rObj.answer.trim().length > 4000) {
			return { ok: false, error: "Reflection answer must be 1–4000 characters." };
		}
		reflectionAnswers.push({ prompt: rObj.prompt.trim(), answer: rObj.answer.trim() });
	}

	if (!Array.isArray(obj.attachments) || obj.attachments.length > JOURNAL_ATTACHMENTS_MAX) {
		return { ok: false, error: `At most ${JOURNAL_ATTACHMENTS_MAX} attachments per entry are supported.` };
	}
	const attachments: JournalAttachment[] = [];
	const seenAttIds = new Set<string>();
	for (const rawAtt of obj.attachments) {
		const parsedAtt = parseJournalAttachment(rawAtt);
		if (!parsedAtt.ok) return parsedAtt;
		if (seenAttIds.has(parsedAtt.attachment.id)) {
			return { ok: false, error: `Duplicate attachment id: ${parsedAtt.attachment.id}` };
		}
		seenAttIds.add(parsedAtt.attachment.id);
		attachments.push(parsedAtt.attachment);
	}

	if (!obj.sharing || typeof obj.sharing !== "object" || Array.isArray(obj.sharing)) {
		return { ok: false, error: "sharing must be an object." };
	}
	const sObj = obj.sharing as Record<string, unknown>;
	const extraS = unknownKey(sObj, ALLOWED_SHARING_KEYS);
	if (extraS !== null) return { ok: false, error: `Unknown sharing field: ${JSON.stringify(extraS)}` };
	if (typeof sObj.shareTextWithReviews !== "boolean" || typeof sObj.shareTextWithTutor !== "boolean") {
		return { ok: false, error: "sharing flags must be booleans." };
	}

	if (!isIsoUtc(obj.createdAt) || !isIsoUtc(obj.updatedAt)) {
		return { ok: false, error: "createdAt and updatedAt must be ISO UTC timestamps." };
	}

	return {
		ok: true,
		entry: {
			id: obj.id.trim(),
			date: obj.date.trim(),
			...(titleRes.value ? { title: titleRes.value } : {}),
			body: obj.body.trim(),
			...(subjectRes.value ? { subject: subjectRes.value } : {}),
			...(goalIdRes.value ? { goalId: goalIdRes.value } : {}),
			linkedChatIds,
			...(insightsRes.value ? { insights: insightsRes.value } : {}),
			...(difficultiesRes.value ? { difficulties: difficultiesRes.value } : {}),
			...(concentration !== undefined ? { concentration } : {}),
			...(motivation !== undefined ? { motivation } : {}),
			...(nextGoalsRes.value ? { nextGoals: nextGoalsRes.value } : {}),
			reflectionAnswers,
			attachments,
			sharing: {
				shareTextWithReviews: sObj.shareTextWithReviews,
				shareTextWithTutor: sObj.shareTextWithTutor,
			},
			createdAt: obj.createdAt,
			updatedAt: obj.updatedAt,
		},
	};
}

export function parsePeriodReview(
	raw: unknown,
): { ok: true; review: PeriodReviewRecord } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "Review must be an object." };
	}
	const obj = raw as Record<string, unknown>;
	const extra = unknownKey(obj, ALLOWED_REVIEW_KEYS);
	if (extra !== null) return { ok: false, error: `Unknown review field: ${JSON.stringify(extra)}` };

	if (typeof obj.id !== "string" || !ID_RE.test(obj.id.trim())) return { ok: false, error: "Invalid review id." };
	if (typeof obj.periodKind !== "string" || !REVIEW_KINDS.has(obj.periodKind)) {
		return { ok: false, error: "Invalid review periodKind." };
	}
	if (typeof obj.from !== "string" || !isValidDailyGoalDateKey(obj.from) || typeof obj.to !== "string" || !isValidDailyGoalDateKey(obj.to) || obj.from > obj.to) {
		return { ok: false, error: "Invalid review date range." };
	}
	if (typeof obj.periodKey !== "string") {
		return { ok: false, error: "Invalid review periodKey." };
	}
	const periodKey = obj.periodKey.trim();
	if (obj.periodKind === "week") {
		const m = /^week:(\d{4}-\d{2}-\d{2})$/.exec(periodKey);
		if (!m || !isValidDailyGoalDateKey(m[1]!) || weekStartMon(m[1]!) !== m[1]! || obj.from !== m[1]! || obj.to !== addDailyGoalDays(m[1]!, 6)) {
			return { ok: false, error: "Invalid weekly review periodKey or bounds." };
		}
	} else {
		const m = /^month:(\d{4})-(\d{2})$/.exec(periodKey);
		const yr = m ? Number(m[1]) : NaN;
		const mo = m ? Number(m[2]) : NaN;
		if (!m || !Number.isInteger(mo) || mo < 1 || mo > 12) {
			return { ok: false, error: "Invalid monthly review periodKey." };
		}
		const expected = monthBounds(yr, mo);
		if (obj.from !== expected.from || obj.to !== expected.to) {
			return { ok: false, error: "Monthly review bounds disagree with periodKey." };
		}
	}
	if (typeof obj.label !== "string" || !obj.label.trim() || obj.label.trim().length > 160) {
		return { ok: false, error: "Invalid review label." };
	}
	if (!isIsoUtc(obj.generatedAt)) return { ok: false, error: "review.generatedAt must be an ISO UTC timestamp." };
	if (obj.readAt !== undefined && !isIsoUtc(obj.readAt)) {
		return { ok: false, error: "review.readAt must be an ISO UTC timestamp." };
	}
	if (obj.snoozedUntilDate !== undefined && (typeof obj.snoozedUntilDate !== "string" || !isValidDailyGoalDateKey(obj.snoozedUntilDate))) {
		return { ok: false, error: "review.snoozedUntilDate must be YYYY-MM-DD." };
	}

	if (!obj.metrics || typeof obj.metrics !== "object" || Array.isArray(obj.metrics)) {
		return { ok: false, error: "review.metrics must be an object." };
	}
	const mObj = obj.metrics as Record<string, unknown>;
	const extraM = unknownKey(mObj, ALLOWED_METRICS_KEYS);
	if (extraM !== null) return { ok: false, error: `Unknown review.metrics field: ${JSON.stringify(extraM)}` };
	for (const k of ALLOWED_METRICS_KEYS) {
		const v = mObj[k];
		if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
			return { ok: false, error: `review.metrics.${k} must be a non-negative integer.` };
		}
	}

	if (!Array.isArray(obj.independentSuccesses) || !Array.isArray(obj.confirmedProgress) || !Array.isArray(obj.stillNeedsPractice) || !Array.isArray(obj.sharedReflections)) {
		return { ok: false, error: "Review detail arrays must be arrays." };
	}

	const ALLOWED_PROOF_KEYS = new Set(["id", "subject", "topic", "at"]);
	const ALLOWED_PRACTICE_KEYS = new Set(["id", "subject", "title", "reason"]);
	const ALLOWED_SHARED_REF_KEYS = new Set(["entryId", "date", "title", "subject", "excerpt", "sharedAttachments"]);
	const ALLOWED_SHARED_ATT_KEYS = new Set(["id", "kind", "label"]);

	const parseProofList = (arr: unknown[]): PeriodReviewProofItem[] | null => {
		if (arr.length > 50) return null;
		const out: PeriodReviewProofItem[] = [];
		for (const item of arr) {
			if (!item || typeof item !== "object" || Array.isArray(item)) return null;
			const r = item as Record<string, unknown>;
			if (unknownKey(r, ALLOWED_PROOF_KEYS) !== null) return null;
			if (typeof r.id !== "string" || typeof r.subject !== "string" || typeof r.topic !== "string" || !isIsoUtc(r.at)) return null;
			out.push({ id: r.id, subject: r.subject, topic: r.topic, at: r.at });
		}
		return out;
	};
	const independentSuccesses = parseProofList(obj.independentSuccesses);
	const confirmedProgress = parseProofList(obj.confirmedProgress);
	if (!independentSuccesses || !confirmedProgress) {
		return { ok: false, error: "Invalid review proof list." };
	}

	if (obj.stillNeedsPractice.length > 50) return { ok: false, error: "Too many practice items." };
	const stillNeedsPractice: PeriodReviewPracticeItem[] = [];
	for (const item of obj.stillNeedsPractice) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, error: "Invalid practice item." };
		const r = item as Record<string, unknown>;
		if (unknownKey(r, ALLOWED_PRACTICE_KEYS) !== null) return { ok: false, error: "Unknown practice item field." };
		if (typeof r.id !== "string" || typeof r.subject !== "string" || typeof r.title !== "string" || typeof r.reason !== "string") {
			return { ok: false, error: "Invalid practice item fields." };
		}
		stillNeedsPractice.push({ id: r.id, subject: r.subject, title: r.title, reason: r.reason });
	}

	if (obj.sharedReflections.length > JOURNAL_ENTRIES_STORAGE_MAX) return { ok: false, error: "Too many shared reflections." };
	const sharedReflections: PeriodReviewSharedReflection[] = [];
	for (const item of obj.sharedReflections) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, error: "Invalid shared reflection." };
		const r = item as Record<string, unknown>;
		if (unknownKey(r, ALLOWED_SHARED_REF_KEYS) !== null) return { ok: false, error: "Unknown shared reflection field." };
		if (typeof r.entryId !== "string" || typeof r.date !== "string" || !isValidDailyGoalDateKey(r.date) || typeof r.excerpt !== "string" || !Array.isArray(r.sharedAttachments)) {
			return { ok: false, error: "Invalid shared reflection fields." };
		}
		if (r.title !== undefined && typeof r.title !== "string") return { ok: false, error: "Invalid shared reflection title." };
		if (r.subject !== undefined && typeof r.subject !== "string") return { ok: false, error: "Invalid shared reflection subject." };
		const sharedAttachments: PeriodReviewSharedReflection["sharedAttachments"] = [];
		for (const att of r.sharedAttachments) {
			if (!att || typeof att !== "object" || Array.isArray(att)) return { ok: false, error: "Invalid shared attachment." };
			const a = att as Record<string, unknown>;
			if (unknownKey(a, ALLOWED_SHARED_ATT_KEYS) !== null) return { ok: false, error: "Unknown shared attachment field." };
			if (typeof a.id !== "string" || typeof a.kind !== "string" || !ATTACHMENT_KINDS.has(a.kind) || typeof a.label !== "string") {
				return { ok: false, error: "Invalid shared attachment fields." };
			}
			sharedAttachments.push({ id: a.id, kind: a.kind as JournalAttachmentKind, label: a.label });
		}
		sharedReflections.push({
			entryId: r.entryId,
			date: r.date,
			...(typeof r.title === "string" ? { title: r.title } : {}),
			...(typeof r.subject === "string" ? { subject: r.subject } : {}),
			excerpt: r.excerpt,
			sharedAttachments,
		});
	}

	return {
		ok: true,
		review: {
			id: obj.id.trim(),
			periodKind: obj.periodKind as ReviewPeriodKind,
			periodKey: obj.periodKey.trim(),
			from: obj.from,
			to: obj.to,
			label: obj.label.trim(),
			generatedAt: obj.generatedAt,
			...(typeof obj.readAt === "string" ? { readAt: obj.readAt } : {}),
			...(typeof obj.snoozedUntilDate === "string" ? { snoozedUntilDate: obj.snoozedUntilDate } : {}),
			metrics: {
				totalMinutes: mObj.totalMinutes as number,
				activeDays: mObj.activeDays as number,
				prevTotalMinutes: mObj.prevTotalMinutes as number,
				prevActiveDays: mObj.prevActiveDays as number,
				independentProofCount: mObj.independentProofCount as number,
				confirmedProgressCount: mObj.confirmedProgressCount as number,
				activeWeakSpotCount: mObj.activeWeakSpotCount as number,
			},
			independentSuccesses,
			confirmedProgress,
			stillNeedsPractice,
			sharedReflections,
		},
	};
}

export function parseJournalReviewsState(
	raw: unknown,
): { ok: true; state: JournalReviewsState } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "learning_journal must be an object." };
	}
	const obj = raw as Record<string, unknown>;
	const extra = unknownKey(obj, ALLOWED_STATE_KEYS);
	if (extra !== null) return { ok: false, error: `Unknown learning_journal field: ${JSON.stringify(extra)}` };

	if (obj.version !== JOURNAL_REVIEWS_VERSION) {
		return { ok: false, error: `learning_journal.version must be ${JOURNAL_REVIEWS_VERSION}.` };
	}
	if (!Array.isArray(obj.entries) || obj.entries.length > JOURNAL_ENTRIES_STORAGE_MAX) {
		return { ok: false, error: "Invalid journal entries list." };
	}
	const entries: JournalEntry[] = [];
	const seenEntryIds = new Set<string>();
	for (const rawEntry of obj.entries) {
		const parsed = parseJournalEntry(rawEntry);
		if (!parsed.ok) return parsed;
		if (seenEntryIds.has(parsed.entry.id)) {
			return { ok: false, error: `Duplicate journal entry id: ${parsed.entry.id}` };
		}
		seenEntryIds.add(parsed.entry.id);
		entries.push(parsed.entry);
	}

	if (!Array.isArray(obj.reviews) || obj.reviews.length > PERIOD_REVIEWS_STORAGE_MAX) {
		return { ok: false, error: "Invalid reviews list." };
	}
	const reviews: PeriodReviewRecord[] = [];
	const seenKeys = new Set<string>();
	for (const rawRev of obj.reviews) {
		const parsed = parsePeriodReview(rawRev);
		if (!parsed.ok) return parsed;
		if (seenKeys.has(parsed.review.periodKey)) {
			return { ok: false, error: `Duplicate review periodKey: ${parsed.review.periodKey}` };
		}
		seenKeys.add(parsed.review.periodKey);
		reviews.push(parsed.review);
	}

	if (!isIsoUtc(obj.updatedAt)) {
		return { ok: false, error: "learning_journal.updatedAt must be an ISO UTC timestamp." };
	}

	return {
		ok: true,
		state: {
			version: JOURNAL_REVIEWS_VERSION,
			entries,
			reviews,
			updatedAt: obj.updatedAt,
		},
	};
}

export function sanitizeJournalReviewsState(raw: unknown): JournalReviewsState {
	const parsed = parseJournalReviewsState(raw);
	if (parsed.ok) return parsed.state;
	const fallback = createDefaultJournalReviewsState();
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
	const obj = raw as Record<string, unknown>;
	const entries: JournalEntry[] = [];
	const seenEntries = new Set<string>();
	if (Array.isArray(obj.entries)) {
		for (const rawEntry of obj.entries) {
			const e = parseJournalEntry(rawEntry);
			if (e.ok && !seenEntries.has(e.entry.id) && entries.length < JOURNAL_ENTRIES_STORAGE_MAX) {
				seenEntries.add(e.entry.id);
				entries.push(e.entry);
			}
		}
	}
	const reviews: PeriodReviewRecord[] = [];
	const seenKeys = new Set<string>();
	if (Array.isArray(obj.reviews)) {
		for (const rawRev of obj.reviews) {
			const r = parsePeriodReview(rawRev);
			if (r.ok && !seenKeys.has(r.review.periodKey) && reviews.length < PERIOD_REVIEWS_STORAGE_MAX) {
				seenKeys.add(r.review.periodKey);
				reviews.push(r.review);
			}
		}
	}
	return {
		version: JOURNAL_REVIEWS_VERSION,
		entries,
		reviews,
		updatedAt: isIsoUtc(obj.updatedAt) ? obj.updatedAt : fallback.updatedAt,
	};
}

export function mergeJournalReviewsStates(
	current: JournalReviewsState,
	incoming: JournalReviewsState,
): JournalReviewsState {
	const entryMap = new Map<string, JournalEntry>();
	for (const e of current.entries) entryMap.set(e.id, e);
	for (const e of incoming.entries) {
		const ex = entryMap.get(e.id);
		if (!ex || Date.parse(e.updatedAt) > Date.parse(ex.updatedAt)) {
			entryMap.set(e.id, e);
		}
	}

	const stripPersistedReflections = (r: PeriodReviewRecord): PeriodReviewRecord =>
		r.sharedReflections.length > 0 ? { ...r, sharedReflections: [] } : r;

	const reviewMap = new Map<string, PeriodReviewRecord>();
	for (const r of current.reviews) reviewMap.set(r.periodKey, stripPersistedReflections(r));
	for (const r of incoming.reviews) {
		const cleanIncoming = stripPersistedReflections(r);
		const ex = reviewMap.get(cleanIncoming.periodKey);
		if (!ex) {
			reviewMap.set(cleanIncoming.periodKey, cleanIncoming);
		} else {
			// Preserve readAt if either side read it so merging never resurfaces an already-read notice
			const readAt = ex.readAt ?? cleanIncoming.readAt;
			const snoozedUntilDate =
				ex.snoozedUntilDate && cleanIncoming.snoozedUntilDate
					? ex.snoozedUntilDate > cleanIncoming.snoozedUntilDate
						? ex.snoozedUntilDate
						: cleanIncoming.snoozedUntilDate
					: (ex.snoozedUntilDate ?? cleanIncoming.snoozedUntilDate);
			reviewMap.set(cleanIncoming.periodKey, {
				...(Date.parse(cleanIncoming.generatedAt) > Date.parse(ex.generatedAt) ? cleanIncoming : ex),
				...(readAt ? { readAt } : {}),
				...(snoozedUntilDate ? { snoozedUntilDate } : {}),
				sharedReflections: [],
			});
		}
	}

	const updatedAt =
		Date.parse(incoming.updatedAt) > Date.parse(current.updatedAt) ? incoming.updatedAt : current.updatedAt;

	return {
		version: JOURNAL_REVIEWS_VERSION,
		entries: [...entryMap.values()].sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt)),
		reviews: [...reviewMap.values()].sort((a, b) => b.to.localeCompare(a.to) || b.periodKey.localeCompare(a.periodKey)),
		updatedAt,
	};
}

export interface CompletedReviewWindow {
	periodKind: ReviewPeriodKind;
	periodKey: string;
	from: string;
	to: string;
	prevFrom: string;
	prevTo: string;
	label: string;
}

const MONTH_NAMES = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
] as const;

function monthBounds(year: number, month1Based: number): { from: string; to: string; key: string; label: string } {
	const mm = String(month1Based).padStart(2, "0");
	const lastDay = new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
	const dd = String(lastDay).padStart(2, "0");
	return {
		from: `${year}-${mm}-01`,
		to: `${year}-${mm}-${dd}`,
		key: `month:${year}-${mm}`,
		label: `Monthly review · ${MONTH_NAMES[month1Based - 1]} ${year}`,
	};
}

/**
 * Returns completed calendar weeks (Mon–Sun) and calendar months strictly before `today`,
 * covering recent lookback windows so learners returning after a longer absence still receive
 * missed reviews for every period that had activity or shared reflections.
 */
export function completedReviewPeriodsForDate(
	today: string,
	lookbackWeeks = 12,
	lookbackMonths = 12,
): CompletedReviewWindow[] {
	if (!isValidDailyGoalDateKey(today)) return [];
	const windows: CompletedReviewWindow[] = [];
	const thisWeekMon = weekStartMon(today);
	for (let w = 1; w <= Math.max(1, lookbackWeeks); w++) {
		const from = addDailyGoalDays(thisWeekMon, -7 * w);
		const to = addDailyGoalDays(from, 6);
		const prevFrom = addDailyGoalDays(from, -7);
		const prevTo = addDailyGoalDays(from, -1);
		windows.push({
			periodKind: "week",
			periodKey: `week:${from}`,
			from,
			to,
			prevFrom,
			prevTo,
			label: `Weekly review · ${from} – ${to}`,
		});
	}

	let curYear = Number(today.slice(0, 4));
	let curMonth = Number(today.slice(5, 7));
	for (let m = 1; m <= Math.max(1, lookbackMonths); m++) {
		const year = curMonth === 1 ? curYear - 1 : curYear;
		const month = curMonth === 1 ? 12 : curMonth - 1;
		const bounds = monthBounds(year, month);
		const priorYear = month === 1 ? year - 1 : year;
		const priorMonth = month === 1 ? 12 : month - 1;
		const priorBounds = monthBounds(priorYear, priorMonth);
		windows.push({
			periodKind: "month",
			periodKey: bounds.key,
			from: bounds.from,
			to: bounds.to,
			prevFrom: priorBounds.from,
			prevTo: priorBounds.to,
			label: bounds.label,
		});
		curYear = year;
		curMonth = month;
	}

	return windows;
}

/** STRICT PRIVACY FILTER: Returns ONLY review-shared journal texts and ONLY individually shared attachments. */
export function selectJournalReflectionsForReview(
	entries: readonly JournalEntry[],
	from: string,
	to: string,
): PeriodReviewSharedReflection[] {
	return entries
		.filter((e) => e.sharing.shareTextWithReviews && e.date >= from && e.date <= to)
		.sort((a, b) => b.date.localeCompare(a.date))
		.map((entry) => {
			const parts = [entry.body.trim()];
			if (entry.insights) parts.push(`Insight: ${entry.insights}`);
			if (entry.nextGoals) parts.push(`Next goal: ${entry.nextGoals}`);
			const excerpt = parts.join(" · ").slice(0, 500);
			// Only attachments explicitly toggled `shared: true` are included — private attachments are NEVER exposed.
			const sharedAttachments = entry.attachments
				.filter((att) => att.shared === true)
				.map((att) => ({ id: att.id, kind: att.kind, label: att.label }));
			return {
				entryId: entry.id,
				date: entry.date,
				...(entry.title ? { title: entry.title } : {}),
				...(entry.subject ? { subject: entry.subject } : {}),
				excerpt,
				sharedAttachments,
			};
		});
}

/** STRICT PRIVACY FILTER: Returns ONLY tutor-shared journal texts and ONLY individually shared attachment labels. */
export function selectJournalFieldsForTutor(
	entries: readonly JournalEntry[],
	subjectFilter?: string,
): TutorField[] {
	const wantedSubject = subjectFilter?.trim().toLowerCase();
	return entries
		.filter((e) => {
			if (!e.sharing.shareTextWithTutor) return false;
			if (!wantedSubject || !e.subject) return true;
			return e.subject.trim().toLowerCase() === wantedSubject;
		})
		.sort((a, b) => b.date.localeCompare(a.date))
		.slice(0, 5)
		.map((entry) => {
			const parts: string[] = [entry.body.trim().slice(0, 320)];
			if (entry.insights) parts.push(`Insight: ${entry.insights.slice(0, 160)}`);
			if (entry.difficulties) parts.push(`Difficulty: ${entry.difficulties.slice(0, 160)}`);
			if (entry.nextGoals) parts.push(`Next goal: ${entry.nextGoals.slice(0, 160)}`);
			const sharedAttLabels = entry.attachments.filter((a) => a.shared === true).map((a) => a.label);
			if (sharedAttLabels.length > 0) {
				parts.push(`Shared attachments: ${sharedAttLabels.join(", ")}`);
			}
			return {
				key: `journal.entry.${entry.id}`,
				label: entry.title ? `Journal · ${entry.title}` : `Journal · ${entry.date}`,
				value: parts.join(" | "),
			};
		});
}

export type JournalSearchScope = "private_owner" | "shared_reviews" | "shared_tutor";

/**
 * Privacy-scoped search: shared scopes NEVER search private entries or private attachments,
 * AND strip private attachments from every returned entry so filenames & SHA-IDs cannot leak.
 */
export function filterJournalForSearch(
	entries: readonly JournalEntry[],
	query: string,
	scope: JournalSearchScope,
): JournalEntry[] {
	const q = query.trim().toLowerCase();
	const out: JournalEntry[] = [];
	for (const entry of entries) {
		if (scope === "shared_reviews" && !entry.sharing.shareTextWithReviews) continue;
		if (scope === "shared_tutor" && !entry.sharing.shareTextWithTutor) continue;
		const visibleAttachments =
			scope === "private_owner"
				? entry.attachments
				: entry.attachments.filter((a) => a.shared === true);
		if (q) {
			const haystack = [
				entry.title ?? "",
				entry.body,
				entry.subject ?? "",
				entry.insights ?? "",
				entry.difficulties ?? "",
				entry.nextGoals ?? "",
				...entry.reflectionAnswers.map((r) => `${r.prompt} ${r.answer}`),
				...visibleAttachments.map((a) => a.label),
			]
				.join("\n")
				.toLowerCase();
			if (!haystack.includes(q)) continue;
		}
		out.push(scope === "private_owner" ? entry : { ...entry, attachments: visibleAttachments });
	}
	return out;
}

export function selectUnreadReviewNotice(
	reviews: readonly PeriodReviewRecord[],
	today: string,
): PeriodReviewRecord | null {
	const candidates = reviews
		.filter((r) => !r.readAt && (!r.snoozedUntilDate || r.snoozedUntilDate < today))
		.sort((a, b) => b.to.localeCompare(a.to) || b.generatedAt.localeCompare(a.generatedAt));
	return candidates[0] ?? null;
}

/** Private-by-default journal & reviews exporter: excludes private entries & private attachments unless opted in. */
export function buildJournalExport(
	reviews: readonly PeriodReviewRecord[],
	entries: readonly JournalEntry[],
	options: {
		format: "markdown" | "json";
		includePrivateEntries?: boolean;
		includePrivateAttachments?: boolean;
	},
): { content: string; contentType: string; filename: string } {
	const includePrivateEntries = options.includePrivateEntries === true;
	const includePrivateAttachments = options.includePrivateAttachments === true;

	const safeReviews = reviews.map((r) => ({
		...r,
		sharedReflections: selectJournalReflectionsForReview(entries, r.from, r.to),
	}));

	const exportedEntries = entries
		.filter((e) => includePrivateEntries || e.sharing.shareTextWithReviews)
		.map((e) => ({
			id: e.id,
			date: e.date,
			...(e.title ? { title: e.title } : {}),
			...(e.subject ? { subject: e.subject } : {}),
			body: e.body,
			...(e.insights ? { insights: e.insights } : {}),
			...(e.difficulties ? { difficulties: e.difficulties } : {}),
			...(e.nextGoals ? { nextGoals: e.nextGoals } : {}),
			attachments: e.attachments
				.filter((a) => includePrivateAttachments || a.shared === true)
				.map((a) => ({ id: a.id, kind: a.kind, label: a.label, shared: a.shared })),
		}));

	if (options.format === "json") {
		return {
			content: JSON.stringify({ reviews: safeReviews, entries: exportedEntries }, null, 2),
			contentType: "application/json; charset=utf-8",
			filename: "learnharness-reviews-journal.json",
		};
	}

	const lines: string[] = ["# Learning Reviews & Journal", ""];
	if (safeReviews.length > 0) {
		lines.push("## Weekly & Monthly Reviews", "");
		for (const r of safeReviews) {
			lines.push(`### ${r.label}`);
			lines.push(
				`- Study time: ${r.metrics.totalMinutes} min across ${r.metrics.activeDays} active days (previous period: ${r.metrics.prevTotalMinutes} min / ${r.metrics.prevActiveDays} days)`,
			);
			lines.push(
				`- Independent successes: ${r.metrics.independentProofCount} · Confirmed progress: ${r.metrics.confirmedProgressCount} · Still needs practice: ${r.metrics.activeWeakSpotCount}`,
			);
			if (r.sharedReflections.length > 0) {
				lines.push("- Shared reflections:");
				for (const ref of r.sharedReflections) {
					const attSuffix =
						ref.sharedAttachments.length > 0
							? ` [Shared attachments: ${ref.sharedAttachments.map((a) => a.label).join(", ")}]`
							: "";
					lines.push(`  - (${ref.date}) ${ref.title ? `${ref.title}: ` : ""}${ref.excerpt}${attSuffix}`);
				}
			}
			lines.push("");
		}
	}

	if (exportedEntries.length > 0) {
		lines.push("## Shared Journal Entries", "");
		for (const e of exportedEntries) {
			lines.push(`### ${e.date}${e.title ? ` · ${e.title}` : ""}${e.subject ? ` (${e.subject})` : ""}`);
			lines.push(e.body);
			if (e.attachments.length > 0) {
				lines.push(`- Attachments: ${e.attachments.map((a) => a.label).join(", ")}`);
			}
			lines.push("");
		}
	}

	return {
		content: lines.join("\n"),
		contentType: "text/markdown; charset=utf-8",
		filename: "learnharness-reviews-journal.md",
	};
}
