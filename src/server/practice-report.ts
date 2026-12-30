import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ChatRecord } from "../core/contracts/chat.ts";
import { effectiveAssessmentOf, isEvidenceExcluded } from "../core/contracts/learner.ts";
import { canonicalJsonString } from "../core/contracts/migration.ts";
import { practiceProgress } from "../core/practice-progress.ts";
import {
	buildPracticeReport, type PracticeComparisonOption, type PracticeReportSummary, type PracticeReportView,
} from "../core/practice-report.ts";
import { readChatInTransaction } from "../store/sqlite/chats.ts";
import { withAppReadTransaction, withAppTransaction } from "../store/sqlite/db.ts";
import { practiceEvidence, readPracticeReview, writePracticeReview } from "../store/sqlite/practice-review.ts";
import { readAttachmentBytes } from "./attachments.ts";
import { resolveChatLibraryAccess } from "./create-configured-chat.ts";
import { stores } from "./stores.ts";

export class PracticeReportError extends Error {
	constructor(readonly status: 400 | 404 | 409, message: string) {
		super(message);
	}
}

function practice(db: DatabaseSync, id: string): ChatRecord {
	const chat = readChatInTransaction(db, id);
	if (chat?.kind !== "practice") throw new PracticeReportError(404, "Practice unavailable.");
	return chat;
}

type Context = Pick<ChatRecord, "createdAt" | "learningContext" | "id">;

function comparable(current: Context, candidate: Context): boolean {
	if (current.id === candidate.id || !(Date.parse(candidate.createdAt) < Date.parse(current.createdAt))) return false;
	return (["subject", "topic"] as const).every(field => {
		const value = current.learningContext?.[field]?.trim().toLowerCase();
		return !!value && value === candidate.learningContext?.[field]?.trim().toLowerCase();
	});
}

function option({ chatId, title, createdAt, difficulty }: PracticeReportSummary): PracticeComparisonOption {
	return { chatId, title, createdAt, difficulty };
}

export function listPracticeComparisons(id: string): PracticeComparisonOption[] {
	return withAppReadTransaction(db => {
		const current = practice(db, id);
		return stores.chatStore.listChats()
			.filter(row => row.kind === "practice" && comparable(current, row))
			.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
			.flatMap(row => {
				const chat = readChatInTransaction(db, row.id);
				if (!chat) return [];
				const { difficulty } = practiceProgress(chat.messages, chat.settings?.practice);
				return [{ chatId: chat.id, title: chat.title, createdAt: chat.createdAt, difficulty }];
			});
	});
}

function attachmentState(id: string) {
	let file;
	try {
		file = readAttachmentBytes(id);
	} catch {
		// The file can disappear or become unreadable after the metadata check.
		return null;
	}
	return file && {
		mimeType: file.meta.mimeType, sizeBytes: file.bytes.length,
		digest: createHash("sha256").update(file.bytes).digest("hex"),
	};
}

function snapshot(db: DatabaseSync, id: string, compareId?: string) {
	const current = practice(db, id);
	let comparison: PracticeReportSummary | undefined;
	if (compareId !== undefined) {
		const candidate = practice(db, compareId);
		if (!comparable(current, candidate)) throw new PracticeReportError(404, "Practice unavailable.");
		const prior = buildPracticeReport(candidate, practiceEvidence(db, compareId));
		const { subject, topic, spanMs, total, counts } = prior;
		comparison = { ...option(prior), subject, topic, spanMs, total, counts };
	}
	const evidence = practiceEvidence(db, id);
	const { hasMaterials } = resolveChatLibraryAccess(current);
	const report = buildPracticeReport(current, evidence, key => {
		const skill = stores.learnerStore.getCompetency(key);
		return !!skill && !skill.archived && !skill.mergedIntoId;
	}, hasMaterials);
	report.strengths = report.strengths.flatMap(key => {
		const title = stores.learnerStore.getCompetency(key)?.title;
		return title ? [title] : [];
	});
	const attachments = new Map<string, ReturnType<typeof attachmentState>>();
	for (const item of report.items) {
		for (const answer of item.answers) {
			for (const ref of answer.attachments) {
				if (!attachments.has(ref.id)) attachments.set(ref.id, attachmentState(ref.id));
				const file = attachments.get(ref.id);
				if (!file || file.mimeType !== ref.mimeType || file.sizeBytes !== ref.sizeBytes) {
					(answer.missingAttachmentIds ??= []).push(ref.id);
				}
			}
		}
	}
	const assessments = evidence.map(entry => ({
		id: entry.id, excluded: isEvidenceExcluded(entry), ...effectiveAssessmentOf(entry),
	}));
	const content = createHash("sha256").update(canonicalJsonString({
		report, comparison, assessments, attachments: [...attachments],
	}));
	const review = readPracticeReview(db, id);
	function view(): PracticeReportView {
		const revision = content.copy().update(canonicalJsonString(review)).digest("hex");
		return { report, review, revision, lastMessageId: current.messages.at(-1)?.id, ...(comparison ? { comparison } : {}) };
	}
	return { review, report, view };
}

export function readPracticeReport(id: string, compareId?: string): PracticeReportView {
	return withAppReadTransaction(db => snapshot(db, id, compareId).view());
}

export function patchPracticeReport(id: string, input: unknown): PracticeReportView {
	const invalid = new PracticeReportError(400, "Invalid practice review.");
	if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid;
	const { revision, compareId, note, markedKeys } = input as Record<string, unknown>;
	if (Object.keys(input).some(key => !["revision", "compareId", "note", "markedKeys"].includes(key)) ||
		typeof revision !== "string" || !revision ||
		(compareId !== undefined && (typeof compareId !== "string" || !compareId)) ||
		(note === undefined && markedKeys === undefined) ||
		(note !== undefined && typeof note !== "string") ||
		(markedKeys !== undefined && (!Array.isArray(markedKeys) || markedKeys.some(key => typeof key !== "string")))) throw invalid;

	return withAppTransaction(db => {
		const { report, review, view } = snapshot(db, id, compareId);
		if (revision !== view().revision) throw new PracticeReportError(409, "Practice changed. Reload the report.");
		if (markedKeys !== undefined) {
			const known = new Set(report.items.map(item => item.key));
			if (markedKeys.some(key => !known.has(key))) throw invalid;
			review.markedKeys = [...new Set(markedKeys)];
		}
		if (note !== undefined) review.note = note;
		writePracticeReview(db, id, review);
		return view();
	});
}
