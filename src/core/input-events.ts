/**
 * THE INPUT-EVENTS CONTRACT (Wave B, owner ruling 2026-09-26: "input
 * events now, in the same pass"): POST /api/chat carries `{chatId, input}`
 * — ONE explicit event, never a client transcript. The server owns the
 * record; a send tells it what HAPPENED, not what the client's list looks
 * like. The 409 merge-retry died with the full-list body (an input event
 * retries idempotently: nothing was appended when a POST is refused).
 *
 * The four events (the complete client-originated input taxonomy):
 *   text    — a learner-authored user message (composer send, initial
 *             topic, the demo error-fix loop)
 *   answer  — the pending question's graded result (QuestionAnswerData,
 *             built client-side exactly as today; a dismissal is an answer
 *             carrying its flag). Server-side this becomes the call's
 *             native tool result — fork 1's normal agent history.
 *   continue — run the next turn on the current record (mount
 *             continuations, job-settle re-syncs: the record ends at an
 *             answered question with no teacher reaction yet).
 *   retry   — retry a failed model response (issue #110), without new
 *             input. Failed attempts stay in the record; only the retry's
 *             temporary agent history omits the trailing failures.
 *
 * (The plan verdict input died 2026-09-26 with the verdict itself — the
 * learner's post-plan reply is a natural text message.)
 *
 * Server-originated delivery (the wake pipeline's steers) is NOT a client
 * input — the handler accepts it on the same path (TurnInput) so every
 * turn rides one composition.
 */

import type { QuestionAnswerData } from "./question-core.ts";
import { INTERIM_CHECK_LABELS, interimCheckIntents, practiceProgress, support, type InterimCheckIntent, type Support } from "./practice-progress.ts";
import type { ImageContent } from "@earendil-works/pi-ai";
import { parseAttachmentRefArray, type AttachmentRef } from "./contracts/attachments.ts";
import { validatePluginSubmissionImageArray, validatePluginSubmissionImages, type PluginSubmissionImages, type PluginSubmissionOccurrence } from "./plugin-submissions.ts";
import type { LhMessage } from "./native-messages.ts";
import {
	activeProblemOf,
	activeProblemOccurrenceOf,
	concludedByDismissalPair,
	isSideQuestionMarker,
	danglingQuestionOf,
	newAnswerResult,
	newNextMessage, pendingRetest, type ProblemSkipReason,
	newProblemDismissedMarker,
	newThinkingMessage,
	newUserMessage,
	newMessageId,
	openProblemsOf,
	questionCallsOf,
	pluginQuestionCallsOf,
	pendingProblemDismissalOf,
} from "./native-messages.ts";
import { QUESTION_TOOLS, toolQuestionKind } from "./pending.ts";
import { isPluginQuestionJson, type JsonValue, type PluginQuestionOccurrence } from "./plugin-questions.ts";
import { preparePluginProblemSubmissionImages, type PluginProblemSubmissionImages } from "./plugin-submissions.ts";

export type PluginQuestionAnswerInput = { type: "plugin-question-answer"; questionId: string; occurrence: PluginQuestionOccurrence; answer: JsonValue; thinking?: string; readingThinking?: string; images?: PluginSubmissionImages };
export type PluginProblemSubmissionInput = { type: "plugin-problem-submission"; problemId: string; occurrence: PluginSubmissionOccurrence; submission: JsonValue; thinking?: string; images?: PluginProblemSubmissionImages };
export type DismissPluginQuestionInput = { type: "dismiss-plugin-question"; questionId?: string; occurrence: PluginQuestionOccurrence };

export const MAX_WORKSHEET_OPEN = 8;

export interface ThinkingBatchItem {
	attemptId?: string;
	problemCallId: string;
	occurrence: PluginSubmissionOccurrence;
	text: string;
	images?: ImageContent[];
	attachments?: AttachmentRef[];
}

/** One client-originated input event (the POST body's `input`). */
export type ChatInput =
	| { type: "practice-help"; problemCallId: string; activity: Support; reply?: string }
	| { type: "interim-check"; problemCallId: string; occurrence: PluginSubmissionOccurrence; intent: InterimCheckIntent; focusStep?: string; images: ImageContent[] }
	| { type: "worksheet-populate"; count?: number }
	| { type: "thinking-batch"; batchId: string; items: ThinkingBatchItem[]; protectedProblemIds?: string[] }
	| PluginQuestionAnswerInput
	| PluginProblemSubmissionInput
	| { type: "text"; text: string; images?: ImageContent[]; attachments?: AttachmentRef[] }
	| { type: "answer"; toolCallId: string; answer: QuestionAnswerData; occurrence?: PluginSubmissionOccurrence }
	| { type: "continue" }
	/** The failed-turn retry (issue #110): the banner's Retry button. */
	| { type: "retry" }
	/** Explicit replacement of the current malformed question batch. */
	| { type: "retry-question"; messageId: string; contentIndex: number; toolCallId: string }
	/** The practice dock's two buttons (owner, 2026-10-04): the learner's
	 *  thinking on the ACTIVE problem — one lane (owner 2026-10-05):
	 *  whether it claims an answer is read from the text. One
	 *  problem may carry many submissions; each is its own turn. */
	| { type: "thinking"; attemptId?: string; problemCallId: string; text: string; images?: ImageContent[]; attachments?: AttachmentRef[]; occurrence?: PluginSubmissionOccurrence; protectedProblemIds?: string[] }
	/** The practice move-on signal (owner round 16): the learner's
	 *  explicit go-ahead during the between-problems pause — the Next
	 *  chip or Enter on an empty composer. Practice sessions only, and
	 *  only with nothing active (mid-problem input rides the dock). */
	| { type: "next" };

/** A wake-pipeline steer delivery — same turn composition, server-origin.
 *  Wave C (2026-09-26): the idle wake carries EVERY queued marker as its
 *  input appends — with claimSteers deleted, the pump's wake is the only
 *  steer appender left (the in-run path hands markers to pi's own
 *  follow-up queue instead, so it never builds an input event). */
export type SteerInput = { type: "steers"; steers: LhMessage[] };

/** Every input the turn composition accepts. */
export type TurnInput = ChatInput | SteerInput;

/** The dismissal event (owner design 2026-10-03, "A2"): NEVER composes a
 *  turn — the silent route appends + persists and wakes nothing. The
 *  answer rides the event (mirroring the answer event) but must actually
 *  BE a dismissal: the silent path must never inject a live answer
 *  wake-free. Parallel question calls each get their own dismiss event;
 *  results reference their calls by id, so the appends stay independent. */
export type DismissInput =
	| DismissPluginQuestionInput
	| { type: "dismiss"; toolCallId: string; answer: QuestionAnswerData }
	/** The problem discard (practice, owner 2026-10-04): ask-style — the
	 *  silent route appends the UI-only marker and wakes nothing; the
	 *  conclude pair rides the user's NEXT input (inputAppends). */
	| { type: "dismiss-problem"; problemCallId: string; reason?: ProblemSkipReason };

/** Parse and validate a dismissal event off a request body. */
export function parseDismissInput(input: unknown): DismissInput {
	if (typeof input !== "object" || input === null) throw new ChatInputError("input must be an object");
	const i = input as Record<string, unknown>;
	if (i.type === "dismiss-plugin-question") {
		if (i.questionId !== undefined && (typeof i.questionId !== "string" || !i.questionId)) throw new ChatInputError("dismiss-plugin-question requires a valid questionId");
		return { type: "dismiss-plugin-question", ...(i.questionId !== undefined ? { questionId: i.questionId as string } : {}), occurrence: parsePluginQuestionOccurrence(i.occurrence) };
	}
	if (i.type === "dismiss-problem") {
		if (typeof i.problemCallId !== "string" || i.problemCallId.length === 0) {
			throw new ChatInputError("dismiss-problem input requires problemCallId");
		}
		const reason = i.reason;
		if (reason !== undefined && reason !== "later" && reason !== "unclear" && reason !== "stuck") throw new ChatInputError("Invalid skip reason");
		return { type: "dismiss-problem", problemCallId: i.problemCallId, ...(reason ? { reason } : {}) };
	}
	if (i.type !== "dismiss") throw new ChatInputError(`unknown input type: ${String(i.type)}`);
	if (typeof i.toolCallId !== "string" || i.toolCallId.length === 0) {
		throw new ChatInputError("dismiss input requires toolCallId");
	}
	const answer = i.answer as QuestionAnswerData | undefined;
	if (typeof answer !== "object" || answer === null) {
		throw new ChatInputError("dismiss input requires the dismissal answer object");
	}
	if (answer.dismissed !== true) {
		throw new ChatInputError("dismiss input's answer must be a dismissal (dismissed: true)");
	}
	return { type: "dismiss", toolCallId: i.toolCallId, answer };
}

/** A mid-turn steer (owner arc 2026-10-03): the learner's composer message
 *  for a RUNNING turn — queued on pi's steering rail (agent.steer, drained
 *  at the next response boundary INSIDE the same run). NOT a follow-up:
 *  it never extends an ended run, and it never composes a turn of its own
 *  (a send with no live turn is a plain text send, which already exists).
 *  The id is client-minted (steer_<localid>): the queued indicator keys on
 *  it, and the drain's message events upsert the real card by the same id. */
export type UserSteerInput = { type: "steer"; id: string; text: string; images?: ImageContent[]; attachments?: AttachmentRef[] };

/** Parse and validate a steer event off a request body. */
export function parseUserSteerInput(input: unknown): UserSteerInput {
	if (typeof input !== "object" || input === null) throw new ChatInputError("input must be an object");
	const i = input as Record<string, unknown>;
	if (i.type !== "steer") throw new ChatInputError(`unknown input type: ${String(i.type)}`);
	if (typeof i.id !== "string" || i.id.length === 0) {
		throw new ChatInputError("steer input requires a client-minted id");
	}
	const images = parseImages(i.images);
	const attachments = parseAttachments(i.attachments);
	if (typeof i.text !== "string" || (!i.text.trim() && !images && !attachments)) {
		throw new ChatInputError("steer input requires non-empty text, images, or attachments");
	}
	return { type: "steer", id: i.id, text: i.text, ...(images ? { images } : {}), ...(attachments ? { attachments } : {}) };
}

/** The native appends a dismissal makes (pure — same orphan discipline
 *  as answers: the call must be a DANGLING question call, or — the
 *  practice variant — the ACTIVE problem). */
export function dismissAppends(record: { messages: LhMessage[] }, input: DismissInput): LhMessage[] {
	assertPluginQuestionInputAllowed(record.messages, input);
	if (input.type === "dismiss-plugin-question") throw new ChatInputError("Plugin question dismissal requires canonical server validation");
	if (input.type === "dismiss-problem") {
		const active = activeProblemOf(record.messages, false, input.problemCallId);
		if (!active || active.toolCallId !== input.problemCallId) {
			throw new ChatInputError("dismiss-problem input targets no active problem");
		}
		return [newProblemDismissedMarker(input.problemCallId, input.reason)];
	}
	const pending = danglingQuestionOf(record.messages);
	if (!pending || pending.toolCallId !== input.toolCallId) {
		throw new ChatInputError("dismiss input targets no pending question call");
	}
	if (input.answer.kind !== toolQuestionKind(pending.tool)) {
		throw new ChatInputError("dismiss input's answer kind does not match the question");
	}
	return [newAnswerResult(input.toolCallId, pending.tool, input.answer)];
}

/** A malformed input event (the honest 400 — the orphan-trap discipline). */
export class ChatInputError extends Error {}

/** New-question gate only: builtin semantics/settings are unchanged. Call
 * before effects and again against saved truth. New protocol requests still
 * require canonical server validation; this guard is not answer validation. */
export function assertPluginQuestionInputAllowed(messages: readonly LhMessage[], input: unknown): void {
	const type = input && typeof input === "object" ? (input as { type?: unknown }).type : undefined;
	if (type === "plugin-question-answer" || type === "dismiss-plugin-question") return;
	if (pluginQuestionCallsOf(messages).some(call => call.status === "answerable" || call.status === "unreadable")) {
		throw new ChatInputError("Answer or dismiss the pending plugin question first");
	}
}

function parsePluginQuestionOccurrence(value: unknown): PluginQuestionOccurrence {
	if (!value || typeof value !== "object") throw new ChatInputError("Plugin question input requires an exact occurrence");
	const o = value as Record<string, unknown>;
	if (typeof o.messageId !== "string" || !o.messageId || typeof o.toolCallId !== "string" || !o.toolCallId || typeof o.toolName !== "string" || !o.toolName || typeof o.contentIndex !== "number" || !Number.isSafeInteger(o.contentIndex) || o.contentIndex < 0) throw new ChatInputError("Plugin question input requires an exact occurrence");
	return { messageId: o.messageId, contentIndex: o.contentIndex, toolCallId: o.toolCallId, toolName: o.toolName };
}

function parseImages(value: unknown): ImageContent[] | undefined {
	if (value === undefined) return undefined;
	try {
		const images = validatePluginSubmissionImageArray(value);
		return images.length ? images : undefined;
	} catch (error) { throw new ChatInputError(error instanceof Error ? error.message : "Invalid submission images"); }
}
function parseAttachments(value: unknown): AttachmentRef[] | undefined {
	if (value === undefined) return undefined;
	try {
		const attachments = parseAttachmentRefArray(value);
		return attachments.length ? attachments : undefined;
	} catch (error) { throw new ChatInputError(error instanceof Error ? error.message : "Invalid submission attachments"); }
}
function parseImageChannels(value: unknown): PluginSubmissionImages | undefined {
	if (value === undefined) return undefined;
	try {
		const images = validatePluginSubmissionImages(value);
		return Object.keys(images).length ? images : undefined;
	} catch (error) { throw new ChatInputError(error instanceof Error ? error.message : "Invalid submission image channels"); }
}
function parseOptionalOccurrence(value: unknown, hasMedia: unknown): PluginSubmissionOccurrence | undefined {
	if (value !== undefined) return parsePluginQuestionOccurrence(value);
	if (hasMedia) throw new ChatInputError("Image-bearing submissions require an exact occurrence");
	return undefined;
}

/** Parse and validate an input event off a request body. */
export function parseChatInput(input: unknown): ChatInput {
	if (typeof input !== "object" || input === null) throw new ChatInputError("input must be an object");
	const i = input as Record<string, unknown>;
	switch (i.type) {
		case "practice-help": {
			if (typeof i.activity !== "string" || !Object.hasOwn(support, i.activity) || typeof i.problemCallId !== "string")
				throw new ChatInputError("Invalid practice activity");
			const reply = typeof i.reply === "string" ? i.reply.trim() : "";
			if (i.activity === "Follow-up" && !reply) throw new ChatInputError("Missing practice reply");
			return { type: "practice-help", problemCallId: i.problemCallId, activity: i.activity as Support, ...(reply ? {reply} : {}) };
		}
		case "interim-check": {
			if (typeof i.problemCallId !== "string" || i.problemCallId.length === 0)
				throw new ChatInputError("interim-check requires problemCallId");
			if (typeof i.intent !== "string" || !Object.hasOwn(interimCheckIntents, i.intent))
				throw new ChatInputError("Invalid interim-check intent");
			const occurrence = parsePluginQuestionOccurrence(i.occurrence);
			const images = parseImages(i.images);
			if (!images || images.length === 0)
				throw new ChatInputError("Interim check requires the current sheet image");
			if (i.focusStep !== undefined && typeof i.focusStep !== "string")
				throw new ChatInputError("focusStep must be a string");
			const focusStep = typeof i.focusStep === "string" ? i.focusStep.trim() : "";
			if (focusStep.length > 300)
				throw new ChatInputError("focusStep must be at most 300 characters");
			return {
				type: "interim-check",
				problemCallId: i.problemCallId,
				occurrence,
				intent: i.intent as InterimCheckIntent,
				...(focusStep ? { focusStep } : {}),
				images,
			};
		}
		case "plugin-problem-submission": {
			if (typeof i.problemId !== "string" || !i.problemId) throw new ChatInputError("plugin-problem-submission requires problemId");
			if (!isPluginQuestionJson(i.submission)) throw new ChatInputError("plugin-problem-submission requires finite JSON submission");
			if (i.thinking !== undefined && typeof i.thinking !== "string") throw new ChatInputError("Problem thinking must be text");
			let images;
			try { images = i.images === undefined ? undefined : preparePluginProblemSubmissionImages(i.images); }
			catch { throw new ChatInputError("Invalid problem submission images"); }
			return { type: "plugin-problem-submission", problemId: i.problemId, occurrence: parsePluginQuestionOccurrence(i.occurrence), submission: i.submission, ...(i.thinking !== undefined ? { thinking: i.thinking as string } : {}), ...(images ? { images } : {}) };
		}
		case "plugin-question-answer": {
			if (typeof i.questionId !== "string" || !i.questionId) throw new ChatInputError("plugin-question-answer requires questionId");
			if (!isPluginQuestionJson(i.answer)) throw new ChatInputError("plugin-question-answer requires finite JSON answer");
			if ((i.thinking !== undefined && typeof i.thinking !== "string") || (i.readingThinking !== undefined && typeof i.readingThinking !== "string")) throw new ChatInputError("Plugin question thinking must be text");
			const images = parseImageChannels(i.images);
			return { type: "plugin-question-answer", questionId: i.questionId, occurrence: parsePluginQuestionOccurrence(i.occurrence), answer: i.answer, ...(i.thinking !== undefined ? { thinking: i.thinking as string } : {}), ...(i.readingThinking !== undefined ? { readingThinking: i.readingThinking as string } : {}), ...(images ? { images } : {}) };
		}
		case "text": {
			const images = parseImages(i.images);
			const attachments = parseAttachments(i.attachments);
			if (typeof i.text !== "string" || (!i.text.trim() && !images && !attachments)) {
				throw new ChatInputError("text input requires non-empty text, images, or attachments");
			}
			return { type: "text", text: i.text, ...(images ? { images } : {}), ...(attachments ? { attachments } : {}) };
		}
		case "answer": {
			if (typeof i.toolCallId !== "string" || i.toolCallId.length === 0) {
				throw new ChatInputError("answer input requires toolCallId");
			}
			if (typeof i.answer !== "object" || i.answer === null) {
				throw new ChatInputError("answer input requires the graded answer object");
			}
			const answer = i.answer as QuestionAnswerData;
			if (answer.confidence !== undefined && (typeof answer.confidence !== "number" || !Number.isFinite(answer.confidence))) {
				throw new ChatInputError("answer confidence must be a finite number");
			}
			if (answer.confidenceTouched !== undefined && typeof answer.confidenceTouched !== "boolean") {
				throw new ChatInputError("answer confidenceTouched must be a boolean");
			}
			const images = parseImageChannels(answer.images);
			const attachments = parseAttachments(answer.attachments);
			const occurrence = parseOptionalOccurrence(i.occurrence, Boolean(images || attachments));
			const { images: _images, attachments: _attachments, confidence, confidenceTouched, ...fields } = answer;
			return {
				type: "answer",
				toolCallId: i.toolCallId,
				answer: {
					...fields,
					...(answer.dontKnow === true ? {} : {
						...(confidence !== undefined ? { confidence } : {}),
						...(confidenceTouched !== undefined ? { confidenceTouched } : {}),
					}),
					...(images ? { images } : {}),
					...(attachments ? { attachments } : {}),
				},
				...(occurrence ? { occurrence } : {}),
			};
		}
		case "continue":
			return { type: "continue" };
		case "retry":
			return { type: "retry" };
		case "retry-question":
			if (typeof i.messageId !== "string" || !i.messageId || typeof i.toolCallId !== "string" || !i.toolCallId ||
				typeof i.contentIndex !== "number" || !Number.isSafeInteger(i.contentIndex) || i.contentIndex < 0) {
				throw new ChatInputError("retry-question input requires an exact question occurrence");
			}
			return { type: "retry-question", messageId: i.messageId, contentIndex: i.contentIndex, toolCallId: i.toolCallId };
		case "thinking": {
			if (i.attemptId !== undefined && (typeof i.attemptId !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(i.attemptId))) {
				throw new ChatInputError("Invalid thinking attemptId");
			}
			if (typeof i.problemCallId !== "string" || i.problemCallId.length === 0) {
				throw new ChatInputError("thinking input requires problemCallId");
			}
			const images = parseImages(i.images);
			const attachments = parseAttachments(i.attachments);
			const occurrence = parseOptionalOccurrence(i.occurrence, Boolean(images || attachments));
			if (typeof i.text !== "string" || (!i.text.trim() && !images && !attachments)) {
				throw new ChatInputError("thinking input requires non-empty text, images, or attachments");
			}
			const protectedProblemIds = parseProtectedProblemIds(i.protectedProblemIds);
			return {
				type: "thinking",
				...(typeof i.attemptId === "string" ? { attemptId: i.attemptId } : {}),
				problemCallId: i.problemCallId,
				text: i.text,
				...(images ? { images } : {}),
				...(attachments ? { attachments } : {}),
				...(occurrence ? { occurrence } : {}),
				...(protectedProblemIds ? { protectedProblemIds } : {}),
			};
		}
		case "thinking-batch": {
			if (typeof i.batchId !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(i.batchId.trim())) {
				throw new ChatInputError("thinking-batch requires a valid batchId");
			}
			if (!Array.isArray(i.items) || i.items.length === 0 || i.items.length > 12) {
				throw new ChatInputError("thinking-batch requires between 1 and 12 problem items");
			}
			const seen = new Set<string>();
			const items: ThinkingBatchItem[] = [];
			for (const rawItem of i.items) {
				if (!rawItem || typeof rawItem !== "object") {
					throw new ChatInputError("Each thinking-batch item must be an object");
				}
				const entry = rawItem as Record<string, unknown>;
				if (typeof entry.problemCallId !== "string" || !entry.problemCallId) {
					throw new ChatInputError("Each thinking-batch item requires problemCallId");
				}
				if (seen.has(entry.problemCallId)) {
					throw new ChatInputError("Duplicate problemCallId in thinking-batch");
				}
				seen.add(entry.problemCallId);
				if (entry.attemptId !== undefined && (typeof entry.attemptId !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(entry.attemptId))) {
					throw new ChatInputError("Invalid thinking-batch attemptId");
				}
				const occurrence = parsePluginQuestionOccurrence(entry.occurrence);
				if (occurrence.toolCallId !== entry.problemCallId) {
					throw new ChatInputError("thinking-batch item occurrence must match problemCallId");
				}
				const images = parseImages(entry.images);
				const attachments = parseAttachments(entry.attachments);
				const text = typeof entry.text === "string" ? entry.text : "";
				if (!text.trim() && !images && !attachments) {
					throw new ChatInputError("Each thinking-batch item requires text, images, or attachments");
				}
				items.push({
					...(typeof entry.attemptId === "string" ? { attemptId: entry.attemptId } : {}),
					problemCallId: entry.problemCallId,
					occurrence,
					text,
					...(images ? { images } : {}),
					...(attachments ? { attachments } : {}),
				});
			}
			const protectedProblemIds = parseProtectedProblemIds(i.protectedProblemIds);
			return {
				type: "thinking-batch",
				batchId: i.batchId.trim(),
				items,
				...(protectedProblemIds ? { protectedProblemIds } : {}),
			};
		}
		case "worksheet-populate": {
			let count: number | undefined;
			if (i.count !== undefined) {
				if (typeof i.count !== "number" || !Number.isSafeInteger(i.count) || i.count < 1 || i.count > MAX_WORKSHEET_OPEN) {
					throw new ChatInputError(`worksheet-populate count must be an integer between 1 and ${MAX_WORKSHEET_OPEN}`);
				}
				count = i.count;
			}
			return { type: "worksheet-populate", ...(count !== undefined ? { count } : {}) };
		}
		case "next":
			return { type: "next" };
		default:
			throw new ChatInputError(`unknown input type: ${String(i.type)}`);
	}
}

/**
 * The native appends an input event makes to the record (pure). The caller
 * persists them write-ahead; the agent's context is the record plus these.
 *
 * Answer validation is the orphan-400 discipline: the call must be a
 * DANGLING QUESTION call in the record (posed, never answered) — anything
 * else 400s honestly instead of silently interrupting a question or
 * double-answering.
 */
export function inputAppends(
	record: { messages: LhMessage[]; kind?: string },
	input: ChatInput,
): LhMessage[] {
	assertPluginQuestionInputAllowed(record.messages, input);
	assertNativeSubmissionTarget(record.messages, input, record.kind);
	switch (input.type) {
		case "practice-help": {
			const active = activeProblemOf(record.messages, false, input.problemCallId);
			if (record.kind !== "practice" || !active || active.toolCallId !== input.problemCallId)
				throw new ChatInputError("This practice problem is no longer active.");
			return [{ id: newMessageId(), role: "custom", customType: "practice-action", timestamp: Date.now(),
				details: { type: "help", value: input.activity, problemCallId: active.toolCallId },
				display: true, content: "[Practice help] " + (openProblemsOf(record.messages).length > 1 ? `(${active.toolCallId}) ` : "") + support[input.activity] + " Keep the main problem open. Reply in text." +
					(input.reply ? "\n" + input.reply : "") }];
		}
		case "interim-check": {
			const active = activeProblemOf(record.messages, false, input.problemCallId);
			if (record.kind !== "practice" || !active || active.toolCallId !== input.problemCallId || active.pluginProblem)
				throw new ChatInputError("Interim check is only available on an active native practice problem.");
			const label = INTERIM_CHECK_LABELS[input.intent];
			const focusLine = input.focusStep ? `\nFocus step: ${input.focusStep}` : "";
			return [{
				id: newMessageId(),
				role: "custom",
				customType: "practice-action",
				timestamp: Date.now(),
				details: {
					type: "interim-check",
					intent: input.intent,
					...(input.focusStep ? { focusStep: input.focusStep } : {}),
					problemCallId: active.toolCallId,
					images: input.images.map(img => ({ ...img })),
				},
				display: true,
				content: `[Interim sheet check · ${label}] ${openProblemsOf(record.messages).length > 1 ? `(${active.toolCallId}) ` : ""}${interimCheckIntents[input.intent]} Keep the problem open and do not conclude or grade it. Reply in text.${focusLine}`,
			}];
		}
		case "worksheet-populate": {
			if (record.kind !== "practice") {
				throw new ChatInputError("Worksheet mode is only available in practice sessions.");
			}
			const count = input.count ?? MAX_WORKSHEET_OPEN;
			return [...dismissalConclusion(record), {
				id: newMessageId(),
				role: "custom",
				customType: "practice-action",
				timestamp: Date.now(),
				details: { type: "worksheet-populate", count, problemCallId: "" },
				display: true,
				content: `[Worksheet] Pose up to ${count} additional open practice problems using the problem tool so the learner can work through the worksheet in any order. Keep already open problems untouched and do not conclude any problem.`,
			}];
		}
		case "thinking-batch": {
			if (record.kind !== "practice") {
				throw new ChatInputError("Batch submission is only available in practice sessions.");
			}
			const persisted = batchPersistedProblemIds(record.messages, input.batchId, input.items);
			const open = openProblemsOf(record.messages);
			const openById = new Map(open.map(entry => [entry.toolCallId, entry]));
			const toAppend: LhMessage[] = [];
			for (const item of input.items) {
				if (persisted.has(item.problemCallId)) continue;
				const match = openById.get(item.problemCallId);
				if (!match || match.pluginProblem) {
					throw new ChatInputError("One or more batch items target no open native practice problem.");
				}
				toAppend.push(newThinkingMessage(
					item.problemCallId,
					item.text,
					item.images,
					item.attachments,
					{ batchId: input.batchId, attemptId: item.attemptId, protectedProblemIds: input.protectedProblemIds },
				));
			}
			return toAppend.length ? [...dismissalConclusion(record), ...toAppend] : [];
		}
		case "plugin-problem-submission":
			throw new ChatInputError("Plugin problem submissions require canonical server validation");
		case "plugin-question-answer":
			throw new ChatInputError("Plugin question answers require canonical server validation");
		case "text":
			return [...dismissalConclusion(record), newUserMessage(input.text, input.images, input.attachments)];
		case "answer": {
			const pending = danglingQuestionOf(record.messages);
			if (!pending || pending.toolCallId !== input.toolCallId) {
				throw new ChatInputError("answer input targets no pending question call");
			}
			return [newAnswerResult(input.toolCallId, pending.tool, input.answer)];
		}
		case "continue":
			return dismissalConclusion(record);
		case "retry":
			// The input already landed write-ahead. retryDrops affects only
			// the temporary agent history — nothing new appends here.
			return [];
		case "retry-question":
			return questionRecoveryAppends(record.messages, input);
		case "thinking": {
			if (isDuplicateThinking(record.messages, input)) return [];
			const active = activeProblemOf(record.messages, false, input.problemCallId);
			if (!active || active.toolCallId !== input.problemCallId) {
				throw new ChatInputError("thinking input targets no active problem");
			}
			if (active.pluginProblem) throw new ChatInputError("This problem requires its registered submission editor");
			return [
				...dismissalConclusion(record),
				newThinkingMessage(
					input.problemCallId,
					input.text,
					input.images,
					input.attachments,
					{ worksheet: openProblemsOf(record.messages).length > 1, attemptId: input.attemptId, protectedProblemIds: input.protectedProblemIds },
				),
			];
		}
		case "next": {
			// Honest 400s, the thinking gate's discipline: the signal is a
			// between-problems affordance — practice sessions only, nothing
			// active (mid-problem input rides the dock), and the client gates
			// make violations unreachable in practice anyway.
			if (record.kind !== "practice") {
				throw new ChatInputError("next input is a practice-session affordance");
			}
			if (activeProblemOf(record.messages)) {
				throw new ChatInputError("next input requires no active problem");
			}
			return [...dismissalConclusion(record), newNextMessage(pendingRetest(record.messages))];
		}
	}
}

function parseProtectedProblemIds(raw: unknown): string[] | undefined {
	if (raw === undefined) return undefined;
	if (!Array.isArray(raw) || raw.length > 32 || !raw.every(item => typeof item === "string" && item.trim().length > 0)) {
		throw new ChatInputError("protectedProblemIds must be an array of non-empty strings");
	}
	const unique = [...new Set(raw.map(item => item.trim()))];
	return unique.length ? unique : undefined;
}

// A replay acknowledges saved work. Only an explicit retry resumes a failed tutor turn.
export function isDuplicateThinking(messages: readonly LhMessage[], input: ChatInput): boolean {
	if (input.type === "thinking") {
		return !!input.attemptId && batchPersistedProblemIds(messages, undefined, [input]).has(input.problemCallId);
	}
	if (input.type !== "thinking-batch") return false;
	const persisted = batchPersistedProblemIds(messages, input.batchId, input.items);
	return input.items.every(item => persisted.has(item.problemCallId));
}

export function batchPersistedProblemIds(messages: readonly LhMessage[], batchId: string | undefined, items: readonly Omit<ThinkingBatchItem, "occurrence">[] = []): Set<string> {
	const ids = new Set<string>();
	const pending = new Map(items.filter(item => item.attemptId).map(item => [item.problemCallId, item]));
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role !== "custom" || m.customType !== "practice-thinking") continue;
		const details = m.details as (Partial<ThinkingBatchItem> & { batchId?: string }) | undefined;
		if (!details?.problemCallId) continue;
		const id = details.problemCallId;
		if (batchId && details.batchId === batchId) ids.add(id);
		// A lost receipt may be retried in a different selection after reload.
		// Only the latest answer can be a retry. Edited work is a new revision.
		const item = pending.get(id);
		if (!item) continue;
		pending.delete(id);
		if (details.attemptId === item.attemptId && details.text === item.text &&
			(details.attachments?.length ?? 0) === (item.attachments?.length ?? 0) &&
			!item.attachments?.some((a, j) => a.id !== details.attachments?.[j]?.id) &&
			(details.images?.length ?? 0) === (item.images?.length ?? 0) &&
			!item.images?.some((img, j) => img.mimeType !== details.images?.[j]?.mimeType || img.data !== details.images?.[j]?.data)) ids.add(id);
	}
	return ids;
}

function sameOccurrence(a: PluginSubmissionOccurrence, b: PluginSubmissionOccurrence): boolean {
	return a.messageId === b.messageId && a.contentIndex === b.contentIndex && a.toolCallId === b.toolCallId && a.toolName === b.toolName;
}

/** Reusable post-await guard against canonical saved truth. Legacy text-only
 * callers retain their existing ID-based contract; fresh images require binding. */
export function assertNativeSubmissionTarget(messages: readonly LhMessage[], input: ChatInput, kind?: string): void {
	if (input.type === "worksheet-populate") {
		if (kind !== undefined && kind !== "practice") {
			throw new ChatInputError("Worksheet mode is only available in practice sessions.");
		}
		const progress = practiceProgress(messages);
		if (progress.help || progress.anyHelp || progress.interimPending) {
			throw new ChatInputError("Return to the problem before loading more worksheet problems.");
		}
		const open = openProblemsOf(messages);
		if (open.some(entry => entry.pluginProblem)) throw new ChatInputError("Finish the plugin problem before loading worksheet problems.");
		if (open.length >= MAX_WORKSHEET_OPEN) {
			throw new ChatInputError("The worksheet is already full.");
		}
		return;
	}
	if (input.type === "thinking-batch") {
		if (kind !== undefined && kind !== "practice") {
			throw new ChatInputError("Batch submission is only available in practice sessions.");
		}
		const progress = practiceProgress(messages);
		if (progress.help || progress.anyHelp || progress.interimPending) {
			throw new ChatInputError("Return to the problem before submitting.");
		}
		const persisted = batchPersistedProblemIds(messages, input.batchId, input.items);
		const open = openProblemsOf(messages);
		for (const item of input.items) {
			if (persisted.has(item.problemCallId)) continue;
			const match = open.find(entry => entry.toolCallId === item.problemCallId);
			if (!match || match.pluginProblem || !sameOccurrence(match.occurrence, item.occurrence)) {
				throw new ChatInputError("Submission target is no longer active. Refresh the session.");
			}
		}
		return;
	}
	if (input.type !== "answer" && input.type !== "thinking" && input.type !== "interim-check") return;
	if (input.type === "interim-check") {
		if (kind !== undefined && kind !== "practice") {
			throw new ChatInputError("Interim check is only available on an active native practice problem.");
		}
		const activeProblem = activeProblemOf(messages, false, input.problemCallId);
		if (!activeProblem || activeProblem.toolCallId !== input.problemCallId || activeProblem.pluginProblem) {
			throw new ChatInputError("Interim check is only available on an active native practice problem.");
		}
		if (practiceProgress(messages, undefined, input.problemCallId).help) {
			throw new ChatInputError("Return to the problem before requesting an interim check.");
		}
	}
	const hasImages = input.type === "answer"
		? Object.values(input.answer.images ?? {}).some(images => images?.length) || !!input.answer.attachments?.length
		: input.type === "interim-check"
			? input.images.length > 0
			: !!input.images?.length || !!input.attachments?.length;
	if (!input.occurrence) {
		if (hasImages) throw new ChatInputError("Image-bearing submissions require an exact occurrence");
		return;
	}
	let occurrence: PluginSubmissionOccurrence | undefined;
	if (input.type === "answer") {
		const pending = questionCallsOf(messages).find(call => call.status === "answerable");
		if (pending && pending.toolCallId === input.toolCallId) occurrence = {
			messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool,
		};
	} else {
		const active = activeProblemOccurrenceOf(messages, input.problemCallId);
		if (active?.toolCallId === input.problemCallId) occurrence = active;
	}
	if (!occurrence || !sameOccurrence(occurrence, input.occurrence)) {
		throw new ChatInputError("Submission target is no longer active. Refresh the session.");
	}
}

/** Validate before any turn effects, then again against current saved truth.
 * Never accepts a failed/aborted generation (the existing Retry/new-message
 * paths own those), a stale occurrence, or an answerable sibling. */
export function questionRecoveryAppends(
	messages: readonly LhMessage[],
	input: Extract<ChatInput, { type: "retry-question" }>,
): LhMessage[] {
	assertPluginQuestionInputAllowed(messages, input);
	const calls = questionCallsOf(messages);
	const target = calls.find(call => call.messageId === input.messageId && call.contentIndex === input.contentIndex && call.toolCallId === input.toolCallId);
	if (!target || target.status !== "malformed") throw new ChatInputError("This malformed question is no longer available to retry. Refresh the session.");
	if (calls.some(call => call.status === "answerable")) throw new ChatInputError("Answer or discard the remaining question before retrying this one.");
	return calls.filter(call => call.status === "malformed").map(call => ({
		id: newMessageId(), role: "toolResult", toolCallId: call.toolCallId, toolName: call.tool,
		content: [{ type: "text", text: `Tool call "${call.tool}" could not be displayed as a complete question. The learner requested a replacement, not an answer. Re-issue the question with complete, valid arguments.` }],
		details: { questionRecovery: true }, isError: true, timestamp: Date.now(),
	}));
}

/** The failure owning the ephemeral banner. Plan presentation and
 * compaction do not resolve an error; substantive later input/output does.
 * This is deliberately broader than Retry eligibility below. */
export function failedResponseAtEnd(messages: readonly LhMessage[]): Extract<LhMessage, { role: "assistant" }> | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role === "custom" && (m.customType === "plan-block" || m.customType === "compaction" || isSideQuestionMarker(m))) continue;
		return m.role === "assistant" && m.stopReason === "error" ? m : undefined;
	}
	return undefined;
}

/** Does the record end in a failure with input that can be retried?
 * Aborts are deliberate stops; compaction after a failure requires new
 * learner input rather than a retry using a changed context. */
export function endsInFailedTurn(messages: readonly LhMessage[]): boolean {
	const { ids, before } = failedTail(messages);
	return ids.size > 0 && before !== undefined && before.role !== "assistant";
}

/** The ids omitted ONLY from the retry's temporary agent history.
 * Failed attempts (including partial text and their ids) stay on disk.
 * Pi's provider conversion already skips error/aborted responses, but
 * continue() rejects an assistant tail BEFORE conversion. Omitting the
 * trailing failures lets that continuation start from the saved input or
 * completed tool results without replaying tools or resubmitting input.
 * Plan blocks may follow the failure and stay; later compaction blocks
 * Retry without changing compaction itself. */
export function retryDrops(messages: readonly LhMessage[]): Set<string> {
	const { ids, before } = failedTail(messages);
	if (ids.size === 0) {
		const failure = failedResponseAtEnd(messages);
		if (failure) {
			throw new ChatInputError(`${failure.errorMessage ?? "An error occurred."}\n\nThis response cannot be retried after compaction. Send a new message to continue.`);
		}
		throw new ChatInputError("retry input requires a failed turn to retry");
	}
	if (!before || before.role === "assistant") throw new ChatInputError("retry input leaves no input to continue from");
	return ids;
}

/** Walk back over failed assistants and UI-only plan blocks. A compaction
 * is a boundary, not a marker Retry may cross. A failure AFTER a compaction
 * can still retry: that compacted context was already its starting state. */
function failedTail(messages: readonly LhMessage[]): { ids: Set<string>; before: LhMessage | undefined } {
	const ids = new Set<string>();
	let i = messages.length - 1;
	for (; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role === "assistant" && m.stopReason === "error") ids.add(m.id);
		else if (!(m.role === "custom" && (m.customType === "plan-block" || isSideQuestionMarker(m)))) break;
	}
	return { ids, before: messages[i] };
}

/** The deferred conclude synthesis (owner ruling, 2026-10-04): a
 *  problem-dismissal marker waits for the user's next input — the pair
 *  (synthetic conclude call + ack) rides ahead of it, so the agent reads
 *  the dismissal through its own vocabulary and the slot frees. Pure;
 *  empty when nothing dismissals pend. */
function dismissalConclusion(record: { messages: LhMessage[] }): LhMessage[] {
	const problemCallId = pendingProblemDismissalOf(record.messages);
	return problemCallId ? concludedByDismissalPair(problemCallId) : [];
}

/** Is this tool name a question tool (dock-owned, answer-gated)? */
export function isQuestionTool(name: string): boolean {
	return (QUESTION_TOOLS as readonly string[]).includes(name);
}
