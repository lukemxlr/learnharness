/** Browser-safe learner submission contracts and immutable preparation boundaries. */
import type { ImageContent } from "@earendil-works/pi-ai";
import type { LhMessage } from "./native-messages.ts";
import type { PluginQuestionOccurrence, PluginQuestionSnapshot } from "./plugin-questions.ts";
import type { PluginProblemSnapshot } from "./plugin-problems.ts";
import type { AnswerRequest, ClientQuestion, QuestionData, QuizQuestionType } from "./question-core.ts";
import { clonePluginQuestionJson } from "./plugin-questions.ts";
import { interimCheckIntents, type InterimCheckIntent } from "./practice-progress.ts";
import type { PluginSurfaceTarget } from "./plugin-ui.ts";

type Immutable<T> = T extends (...args: never[]) => unknown ? T : T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T;
type ImmutableJson = null | boolean | number | string | ImmutableJsonArray | ImmutableJsonObject;
interface ImmutableJsonArray extends ReadonlyArray<ImmutableJson> {}
interface ImmutableJsonObject { readonly [key: string]: ImmutableJson }

/** Exact native tool occurrence, never merely a potentially reused tool-call ID. */
export type PluginSubmissionOccurrence = Readonly<PluginQuestionOccurrence>;
export type PluginSubmissionChannel = "content" | "answer" | "submission" | "thinking" | "readingThinking";
export interface PluginSubmissionContent {
	readonly text: string;
	readonly images: readonly Readonly<ImageContent>[];
}
/** Optional native image channels alongside the existing text authorities. */
export interface PluginSubmissionImages {
	readonly answer?: readonly Readonly<ImageContent>[];
	readonly thinking?: readonly Readonly<ImageContent>[];
	readonly readingThinking?: readonly Readonly<ImageContent>[];
}
export interface PluginProblemSubmissionImages {
	readonly submission?: readonly Readonly<ImageContent>[];
	readonly thinking?: readonly Readonly<ImageContent>[];
}
export interface PluginBuiltinSubmissionAnswer {
	readonly dontKnow?: boolean;
	readonly values?: readonly string[];
	readonly other?: string;
	readonly text?: string;
	readonly confidence?: number;
	readonly confidenceTouched?: boolean;
	readonly images: readonly Readonly<ImageContent>[];
}
export type PluginSubmission =
	| { readonly type: "text"; readonly content: PluginSubmissionContent }
	| { readonly type: "thinking"; readonly content: PluginSubmissionContent }
	| { readonly type: "answer"; readonly answer: PluginBuiltinSubmissionAnswer; readonly thinking: PluginSubmissionContent; readonly readingThinking: PluginSubmissionContent }
	| { readonly type: "plugin-problem-submission"; readonly submission: ImmutableJson; readonly submissionImages: readonly Readonly<ImageContent>[]; readonly thinking: PluginSubmissionContent }
	| { readonly type: "plugin-question-answer"; readonly answer: ImmutableJson; readonly answerImages: readonly Readonly<ImageContent>[]; readonly thinking: PluginSubmissionContent; readonly readingThinking: PluginSubmissionContent };

type SubmissionTargetBase = {
	readonly sessionId: string;
	readonly sessionKind: "teaching" | "practice";
	readonly surfaceTarget: PluginSurfaceTarget;
	/** Frozen IDs of host attachments currently staged on this target, if any. */
	readonly stagedAttachmentIds?: readonly string[];
};
export type PluginSubmissionTarget = SubmissionTargetBase & (
	| { readonly type: "text"; readonly channels: readonly ["content"] }
	| { readonly type: "thinking"; readonly channels: readonly ["content"]; readonly problem: { readonly occurrence: PluginSubmissionOccurrence; readonly statement: string } }
	| { readonly type: "answer"; readonly channels: readonly PluginSubmissionChannel[]; readonly question: Immutable<ClientQuestion & { occurrence: PluginSubmissionOccurrence; questionType?: QuizQuestionType }> }
	| { readonly type: "plugin-problem-submission"; readonly channels: readonly ["submission", "thinking"]; readonly problem: Immutable<Pick<PluginProblemSnapshot, "problemId" | "pluginId" | "typeId" | "contractVersion" | "label"> & { occurrence: PluginSubmissionOccurrence; statement: string }> }
	| { readonly type: "plugin-question-answer"; readonly channels: readonly PluginSubmissionChannel[]; readonly question: Immutable<Pick<PluginQuestionSnapshot, "questionId" | "occurrence" | "pluginId" | "typeId" | "contractVersion" | "label" | "variant" | "showThinking">> }
);
export type PluginSubmissionContext = PluginSubmissionTarget & {
	/** Detached current browser history, including potentially streamed content. */
	readonly messages: readonly Immutable<LhMessage>[];
	readonly signal: AbortSignal;
	/** Frozen IDs of host attachments included in this accepted request. Available inside onAccepted on supporting hosts. */
	readonly acceptedAttachmentIds?: readonly string[];
	/** Live, best-effort acknowledgment notification; not a durable event. */
	onAccepted(callback: () => void | Promise<void>): void;
};
/** Visible submission status, opt-out toggle, and byte-exact preview reported by a plugin interceptor. */
export interface PluginSubmissionItem {
	/** Short visible label, e.g. "Drawing sheet". */
	readonly label: string;
	/** Whether this item will be included automatically on the next submission. */
	readonly included: boolean;
	/** Optional status detail, e.g. "newer ink", "already sent", or "staged snapshot · newer ink on sheet". */
	readonly status?: string;
	/** Optional IDs of older staged attachments to remove when the learner switches to the latest live state. */
	readonly staleStagedAttachmentIds?: readonly string[];
	/** Toggle inclusion/exclusion without erasing the underlying draft. */
	setIncluded?(included: boolean): void;
	/** Capture the exact image bytes that intercept() will submit (null when excluded or not applicable). */
	previewImage?(signal: AbortSignal): Promise<Readonly<ImageContent> | null>;
	/** Capture the full current sheet image for an explicit on-demand interim check even when excluded from final submission. */
	captureFullSheet?(signal: AbortSignal): Promise<Readonly<ImageContent> | null>;
}
export interface PluginSubmissionInterceptor {
	id: string;
	priority?: number;
	hasPendingInput?(target: PluginSubmissionTarget): boolean;
	/** Optional visible summary, opt-out toggle, and preview capture for host submission chrome. */
	describePendingInput?(target: PluginSubmissionTarget): PluginSubmissionItem | null | undefined;
	/** Optional notification when the learner removes a staged attachment from the target tray. */
	onStagedAttachmentRemoved?(target: PluginSubmissionTarget, attachmentId: string): void;
	intercept(input: PluginSubmission, context: PluginSubmissionContext): PluginSubmission | null | void | Promise<PluginSubmission | null | void>;
}

const identifier = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const imageMimeTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
// Repeating four-character groups can exhaust the regexp stack on large PNGs.
const base64 = /^[A-Za-z0-9+/]+={0,2}$/;
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function object(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Submission must contain objects");
	return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: readonly string[], required: readonly string[] = allowed): void {
	if (Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(value, key))) throw new Error("Unexpected or missing submission fields");
}
function freeze<T>(value: T): T {
	if (value !== null && typeof value === "object") {
		for (const child of Object.values(value)) freeze(child);
		Object.freeze(value);
	}
	return value;
}
function content(value: unknown): PluginSubmissionContent {
	const item = object(value);
	keys(item, ["text", "images"]);
	if (typeof item.text !== "string") throw new Error("Submission text must be a string");
	return { text: item.text, images: imageList(item.images) };
}
/** Structural browser validation only. Byte sniffing/normalization belongs to server admission. */
export function preparePluginSubmissionImage(value: unknown): Readonly<ImageContent> {
	const item = object(clonePluginQuestionJson(value));
	keys(item, ["type", "data", "mimeType"]);
	if (item.type !== "image" || typeof item.mimeType !== "string" || !imageMimeTypes.has(item.mimeType) || typeof item.data !== "string" || item.data.length % 4 !== 0 || !base64.test(item.data)) throw new Error("Submission images require PNG, JPEG, WebP or GIF native base64 image blocks");
	// Padding bits must be zero; accepting a permissive decoder's truncated input
	// would hide malformed plugin output rather than validate native base64.
	if ((item.data.endsWith("==") && (alphabet.indexOf(item.data.at(-3)!) & 15) !== 0) || (item.data.endsWith("=") && !item.data.endsWith("==") && (alphabet.indexOf(item.data.at(-2)!) & 3) !== 0)) throw new Error("Submission image data must be canonical base64");
	return Object.freeze({ type: "image", data: item.data, mimeType: item.mimeType });
}
function imageList(value: unknown): readonly Readonly<ImageContent>[] {
	if (!Array.isArray(value)) throw new Error("Submission images must be an array");
	return value.map(preparePluginSubmissionImage);
}
/** Detached transport array; structural validation only, with server byte processing still required. */
export function validatePluginSubmissionImageArray(value: unknown): ImageContent[] {
	return imageList(clonePluginQuestionJson(value)).map(image => ({ ...image }));
}
export function validatePluginSubmissionImages(value: unknown): PluginSubmissionImages {
	return preparePluginSubmissionImages(value);
}
/** Validate optional transport channels and omit empty image arrays on write. */
export function preparePluginSubmissionImages(value: unknown): PluginSubmissionImages {
	const item = object(clonePluginQuestionJson(value));
	keys(item, ["answer", "thinking", "readingThinking"], []);
	const result: Record<string, readonly Readonly<ImageContent>[]> = {};
	for (const key of ["answer", "thinking", "readingThinking"] as const) {
		if (!Object.hasOwn(item, key)) continue;
		const images = imageList(item[key]);
		if (images.length) result[key] = images;
	}
	return freeze(result);
}
export function preparePluginProblemSubmissionImages(value: unknown): PluginProblemSubmissionImages {
	const item = object(clonePluginQuestionJson(value));
	keys(item, ["submission", "thinking"], []);
	const result: Record<string, readonly Readonly<ImageContent>[]> = {};
	for (const key of ["submission", "thinking"] as const) if (Object.hasOwn(item, key)) {
		const images = imageList(item[key]);
		if (images.length) result[key] = images;
	}
	return freeze(result);
}
function builtinAnswer(value: unknown): PluginBuiltinSubmissionAnswer {
	const item = object(value);
	keys(item, ["dontKnow", "values", "other", "text", "confidence", "confidenceTouched", "images"], ["images"]);
	if (Object.hasOwn(item, "dontKnow") && typeof item.dontKnow !== "boolean") throw new Error("dontKnow must be boolean");
	if (Object.hasOwn(item, "values") && (!Array.isArray(item.values) || item.values.some(value => typeof value !== "string"))) throw new Error("Answer values must be strings");
	for (const key of ["other", "text"] as const) if (Object.hasOwn(item, key) && typeof item[key] !== "string") throw new Error(`Answer ${key} must be a string`);
	if (Object.hasOwn(item, "confidence") && (typeof item.confidence !== "number" || !Number.isFinite(item.confidence))) throw new Error("Answer confidence must be finite");
	if (Object.hasOwn(item, "confidenceTouched") && typeof item.confidenceTouched !== "boolean") throw new Error("Answer confidenceTouched must be boolean");
	return { ...item, images: imageList(item.images) } as unknown as PluginBuiltinSubmissionAnswer;
}
function nonempty(value: PluginSubmissionContent): boolean { return !!value.text.trim() || value.images.length > 0; }
/** Strictly detach and freeze each hook's output; identity can never be returned as input. */
export function preparePluginSubmission(input: unknown, target: PluginSubmissionTarget): PluginSubmission {
	const item = object(clonePluginQuestionJson(input));
	if (item.type !== target.type) throw new Error("Submission type cannot change");
	if (item.type === "text" || item.type === "thinking") {
		keys(item, ["type", "content"]);
		return freeze({ type: item.type, content: content(item.content) });
	}
	if (item.type === "plugin-problem-submission") {
		keys(item, ["type", "submission", "submissionImages", "thinking"]);
		return freeze({ type: "plugin-problem-submission", submission: item.submission as ImmutableJson, submissionImages: imageList(item.submissionImages), thinking: content(item.thinking) });
	}
	keys(item, item.type === "answer" ? ["type", "answer", "thinking", "readingThinking"] : ["type", "answer", "answerImages", "thinking", "readingThinking"]);
	const thinking = content(item.thinking), readingThinking = content(item.readingThinking);
	const channels: readonly PluginSubmissionChannel[] = target.channels;
	if ((!channels.includes("thinking") && nonempty(thinking)) || (!channels.includes("readingThinking") && nonempty(readingThinking))) throw new Error("Submission channel is not applicable");
	if (item.type === "answer") return freeze({ type: "answer", answer: builtinAnswer(item.answer), thinking, readingThinking });
	return freeze({ type: "plugin-question-answer", answer: item.answer as ImmutableJson, answerImages: imageList(item.answerImages), thinking, readingThinking });
}

/** Validate raw fields against the private rendered question; buildAnswer remains the only grader. */
export function validatePluginBuiltinSubmissionAnswer(
	question: QuestionData,
	answer: PluginBuiltinSubmissionAnswer,
	options?: { hasAttachments?: boolean },
): AnswerRequest {
	const raw = builtinAnswer(object(clonePluginQuestionJson(answer)));
	const values = raw.values ?? [], other = raw.other?.trim() ?? "", text = raw.text?.trim() ?? "";
	if (new Set(values).size !== values.length || values.some(value => !question.options.some(option => option.value === value))) throw new Error("Answer contains duplicate or unknown option values");
	if ((raw.confidence !== undefined || raw.confidenceTouched !== undefined) && question.kind !== "quiz") throw new Error("Confidence is only applicable to quiz answers");
	if (question.mode === "text") {
		if (values.length || other || raw.dontKnow === true) throw new Error("Selection fields are not applicable to text answers");
		if (!text && !raw.images.length && !options?.hasAttachments) throw new Error("Answer text or answer images are required");
	} else {
		if (text || (other && question.kind !== "ask")) throw new Error("Answer field is not applicable to this question");
		if (raw.dontKnow && (values.length || other)) throw new Error("dontKnow cannot be combined with an answer selection");
		if (question.mode === "single-select" && values.length + (other ? 1 : 0) > 1) throw new Error("A single-select answer requires one selection");
		if (!raw.dontKnow && !values.length && !other) throw new Error("An answer selection is required");
	}
	// Preserve finite confidence even on dontKnow: existing buildAnswer deliberately
	// drops it there, and owns rounding/clamping for real quiz selections.
	return {
		...(raw.dontKnow !== undefined ? { dontKnow: raw.dontKnow } : {}),
		...(raw.values !== undefined ? { values: [...raw.values] } : {}),
		...(raw.other !== undefined ? { other: raw.other } : {}),
		...(raw.text !== undefined ? { text: raw.text } : {}),
		...(raw.confidence !== undefined ? { confidence: raw.confidence } : {}),
		...(raw.confidenceTouched !== undefined ? { confidenceTouched: raw.confidenceTouched } : {}),
	};
}

export function validatePluginStagedImageInput(value: unknown): {
	readonly mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
	readonly data: string;
	readonly filename?: string;
} {
	const item = object(clonePluginQuestionJson(value));
	keys(item, ["mimeType", "data", "filename"], ["mimeType", "data"]);
	const prepared = preparePluginSubmissionImage({ type: "image", mimeType: item.mimeType, data: item.data });
	if (item.filename !== undefined && (typeof item.filename !== "string" || !item.filename.trim())) {
		throw new Error("Staged image filename must be a nonempty string");
	}
	return Object.freeze({
		mimeType: prepared.mimeType as "image/png" | "image/jpeg" | "image/webp" | "image/gif",
		data: prepared.data,
		...(typeof item.filename === "string" ? { filename: item.filename.trim() } : {}),
	});
}

export function validatePluginInterimCheckInput(value: unknown): {
	readonly intent: InterimCheckIntent;
	readonly focusStep?: string;
	readonly image: {
		readonly mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
		readonly data: string;
		readonly filename?: string;
	};
	readonly occurrence?: PluginSubmissionOccurrence;
} {
	const item = object(clonePluginQuestionJson(value));
	keys(item, ["intent", "focusStep", "image", "occurrence"], ["intent", "image"]);
	if (typeof item.intent !== "string" || !Object.hasOwn(interimCheckIntents, item.intent)) {
		throw new Error("Interim check intent must be check-work, direction, hint, or explain-step");
	}
	if (item.focusStep !== undefined && typeof item.focusStep !== "string") {
		throw new Error("Interim check focusStep must be a string");
	}
	const focusStep = typeof item.focusStep === "string" ? item.focusStep.trim() : "";
	if (focusStep.length > 300) {
		throw new Error("Interim check focusStep must be at most 300 characters");
	}
	const image = validatePluginStagedImageInput(item.image);
	let occurrence: PluginSubmissionOccurrence | undefined;
	if (item.occurrence !== undefined) {
		const occ = object(item.occurrence);
		keys(occ, ["messageId", "contentIndex", "toolCallId", "toolName"], ["messageId", "contentIndex", "toolCallId", "toolName"]);
		if (
			typeof occ.messageId !== "string" || !occ.messageId.trim() ||
			typeof occ.contentIndex !== "number" || !Number.isInteger(occ.contentIndex) || occ.contentIndex < 0 ||
			typeof occ.toolCallId !== "string" || !occ.toolCallId.trim() ||
			typeof occ.toolName !== "string" || !occ.toolName.trim()
		) {
			throw new Error("Interim check occurrence must contain valid messageId, contentIndex, toolCallId, and toolName");
		}
		occurrence = Object.freeze({
			messageId: occ.messageId,
			contentIndex: occ.contentIndex,
			toolCallId: occ.toolCallId,
			toolName: occ.toolName,
		});
	}
	return Object.freeze({
		intent: item.intent as InterimCheckIntent,
		...(focusStep ? { focusStep } : {}),
		image,
		...(occurrence ? { occurrence } : {}),
	});
}

/** Capture validated callbacks and priority without freezing a plugin-owned definition. */
export function preparePluginSubmissionInterceptor(definition: PluginSubmissionInterceptor): Readonly<PluginSubmissionInterceptor> {
	const item = object(definition);
	if (typeof item.id !== "string" || !identifier.test(item.id)) throw new Error("Invalid submission interceptor id");
	if (item.priority !== undefined && (typeof item.priority !== "number" || !Number.isFinite(item.priority) || !Number.isInteger(item.priority))) throw new Error("Submission interceptor priority must be a finite integer");
	if (
		typeof item.intercept !== "function" ||
		(item.hasPendingInput !== undefined && typeof item.hasPendingInput !== "function") ||
		(item.describePendingInput !== undefined && typeof item.describePendingInput !== "function") ||
		(item.onStagedAttachmentRemoved !== undefined && typeof item.onStagedAttachmentRemoved !== "function")
	) throw new Error("Invalid submission interceptor callbacks");
	return Object.freeze({
		id: definition.id,
		priority: definition.priority ?? 0,
		intercept: definition.intercept,
		...(definition.hasPendingInput ? { hasPendingInput: definition.hasPendingInput } : {}),
		...(definition.describePendingInput ? { describePendingInput: definition.describePendingInput } : {}),
		...(definition.onStagedAttachmentRemoved ? { onStagedAttachmentRemoved: definition.onStagedAttachmentRemoved } : {}),
	});
}
export function comparePluginSubmissionInterceptors(left: { pluginId: string; definition: PluginSubmissionInterceptor }, right: { pluginId: string; definition: PluginSubmissionInterceptor }): number {
	const priority = (right.definition.priority ?? 0) - (left.definition.priority ?? 0);
	if (priority) return priority;
	const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
	return compare(left.pluginId, right.pluginId) || compare(left.definition.id, right.definition.id);
}
/** Preserve the opaque host reference, never clone/freeze the target token itself. */
export function copyPluginSubmissionTarget(target: PluginSubmissionTarget): PluginSubmissionTarget {
	const { surfaceTarget, ...data } = target;
	const copy = freeze(structuredClone(data));
	return Object.freeze({ ...copy, surfaceTarget }) as PluginSubmissionTarget;
}
/** Current native history is host-owned and may contain explicit undefined fields. */
export function copyPluginSubmissionHistory(messages: readonly LhMessage[]): PluginSubmissionContext["messages"] {
	return freeze(structuredClone(messages)) as unknown as PluginSubmissionContext["messages"];
}
