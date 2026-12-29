import fs from "node:fs";
import path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { PATHS } from "../../config.ts";
import { processImage } from "../agent/image-processing/index.ts";
import type { PiEngine } from "../agent/models.ts";
import { realHeadless } from "../agent/subagents/headless.ts";
import { joinPages } from "../agent/subagents/pdf-markdown.ts";
import { convertPdf } from "../agent/subagents/pdf-ops.ts";
import { attachmentKindForMime, type AttachmentRef } from "../core/contracts/attachments.ts";
import type { TurnInput, UserSteerInput } from "../core/input-events.ts";
import { ChatInputError } from "../core/input-events.ts";
import type { LhMarkerMessage, LhMessage } from "../core/native-messages.ts";
import type { QuestionAnswerData } from "../core/question-core.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { readAttachmentBytes, resolveAttachmentFile } from "./attachments.ts";
import { extractDocumentFromBytes, formatDocumentOutlineHeader, type ExtractedVisualAsset } from "./document-extract.ts";
import { inspectPdfBytes } from "./pdf-page-inspector.ts";
import { submissionImagePolicyKey } from "./submission-images.ts";

export type ResolvedAttachmentBlocks = (TextContent | ImageContent)[];
export type ResolvedAttachmentMap = Map<string, ResolvedAttachmentBlocks>;

export const MAX_ATTACHMENT_PDF_PAGES = 200;
export const MAX_ATTACHMENT_PDF_RENDER_PAGES = 10;
export const MAX_INLINE_TEXT_ATTACHMENT_CHARS = 24_000;
export const MAX_INLINE_PDF_MARKDOWN_CHARS = 48_000;
export const MAX_HISTORICAL_TEXT_STUB_CHARS = 4_000;
export const HISTORICAL_TEXT_COMPACTION_THRESHOLD = 16_000;
export const MAX_INLINE_DOCUMENT_IMAGES = 4;

type ImageEngine = Pick<PiEngine, "model">;

interface CachedPdfExtraction {
	version: 1;
	id: string;
	kind: "text" | "mixed" | "image-only" | "empty";
	pageCount: number;
	markdown?: string;
	visualPages?: number[];
	renderedPages?: Array<{ page: number; mimeType: "image/png"; data: string }>;
}

export interface AttachmentDeliveryDeps {
	dataDir?: string;
	convertPdf?: typeof convertPdf;
	joinPages?: typeof joinPages;
	renderPdfPages?: typeof realHeadless.renderPdfPages;
	processImage?: typeof processImage;
}

const g = globalThis as typeof globalThis & {
	__lhLiveTurnAttachments?: Map<string, { policy: string; map: ResolvedAttachmentMap }>;
};

function liveTurnRegistry(): Map<string, { policy: string; map: ResolvedAttachmentMap }> {
	return (g.__lhLiveTurnAttachments ??= new Map());
}

export function setLiveTurnAttachments(chatId: string, engine: ImageEngine, map: ResolvedAttachmentMap): void {
	liveTurnRegistry().set(chatId, { policy: submissionImagePolicyKey(engine), map });
}

export function clearLiveTurnAttachments(chatId: string, map?: ResolvedAttachmentMap): void {
	const registry = liveTurnRegistry();
	const current = registry.get(chatId);
	if (!current) return;
	if (!map || current.map === map) registry.delete(chatId);
}

function pdfCachePath(dataDir: string, id: string): string {
	return path.join(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ dataDir), "attachments", id, `${id}.extracted.json`);
}

function readPdfCache(dataDir: string, id: string): CachedPdfExtraction | null {
	try {
		const raw = fs.readFileSync(pdfCachePath(dataDir, id), "utf8");
		const parsed = JSON.parse(raw) as Partial<CachedPdfExtraction> | null;
		if (!parsed || parsed.version !== 1 || parsed.id !== id) return null;
		if (parsed.kind !== "text" && parsed.kind !== "mixed" && parsed.kind !== "image-only" && parsed.kind !== "empty") return null;
		if (typeof parsed.pageCount !== "number") return null;
		return parsed as CachedPdfExtraction;
	} catch {
		return null;
	}
}

function writePdfCache(dataDir: string, cache: CachedPdfExtraction): void {
	try {
		const file = pdfCachePath(dataDir, cache.id);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		writeFileAtomicSync(file, `${JSON.stringify(cache)}\n`, { allowInPlaceFallback: true });
	} catch {
		// Cache writes are best-effort; extraction results are still returned.
	}
}

async function resolveImageAttachment(
	ref: AttachmentRef,
	engine: ImageEngine,
	strict: boolean,
	deps: AttachmentDeliveryDeps,
): Promise<ResolvedAttachmentBlocks> {
	const dataDir = deps.dataDir ?? PATHS.data;
	const processImg = deps.processImage ?? processImage;
	if (!engine.model.input.includes("image")) {
		if (strict) {
			throw new ChatInputError("The selected model does not support images. Your input has been kept.");
		}
		return [{ type: "text", text: `[Attached image omitted (${ref.filename}): selected model does not support image input.]` }];
	}
	const loaded = readAttachmentBytes(ref.id, dataDir);
	if (!loaded) {
		if (strict) {
			throw new ChatInputError(`Attachment "${ref.filename}" could not be found. Your input has been kept.`);
		}
		return [{ type: "text", text: `[Attached image unavailable: ${ref.filename}]` }];
	}
	if (loaded.meta.mimeType !== ref.mimeType || loaded.meta.sizeBytes !== ref.sizeBytes) {
		if (strict) {
			throw new ChatInputError(`Attachment "${ref.filename}" metadata does not match stored file. Your input has been kept.`);
		}
		return [{ type: "text", text: `[Attached image unavailable: ${ref.filename}]` }];
	}
	const resizeOptions = { ...engine.model.inputLimits?.images?.resize };
	try {
		const result = await processImg(loaded.bytes, loaded.meta.mimeType, { resizeOptions });
		if (!result.ok) {
			if (strict) {
				throw new ChatInputError(`Could not prepare the attached image "${ref.filename}". Your input has been kept.`);
			}
			return [{ type: "text", text: `[Attached image could not be processed: ${ref.filename}]` }];
		}
		return [{ type: "image", data: result.data, mimeType: result.mimeType }];
	} catch (error) {
		if (error instanceof ChatInputError) throw error;
		if (strict) {
			throw new ChatInputError(`Could not prepare the attached image "${ref.filename}". Your input has been kept.`);
		}
		return [{ type: "text", text: `[Attached image could not be processed: ${ref.filename}]` }];
	}
}

async function resolvePdfAttachment(
	ref: AttachmentRef,
	engine: ImageEngine,
	strict: boolean,
	deps: AttachmentDeliveryDeps,
): Promise<ResolvedAttachmentBlocks> {
	const dataDir = deps.dataDir ?? PATHS.data;
	const pdfConvert = deps.convertPdf ?? convertPdf;
	const pdfJoin = deps.joinPages ?? joinPages;
	const renderPages = deps.renderPdfPages ?? realHeadless.renderPdfPages;
	const processImg = deps.processImage ?? processImage;
	const canSeeImages = engine.model.input.includes("image");

	const resolved = resolveAttachmentFile(ref.id, dataDir);
	const loaded = resolved ? readAttachmentBytes(ref.id, dataDir) : null;
	if (!resolved || !loaded || loaded.meta.mimeType !== "application/pdf") {
		if (strict) {
			throw new ChatInputError(`PDF attachment "${ref.filename}" could not be found. Your input has been kept.`);
		}
		return [{ type: "text", text: `[Attached PDF unavailable: ${ref.filename}]` }];
	}

	let cache = readPdfCache(dataDir, ref.id);
	if (!cache) {
		let markdown = "";
		let pageCount = 0;
		let visualPages: number[] = [];

		if (deps.convertPdf) {
			let conversion: Awaited<ReturnType<typeof convertPdf>>;
			try {
				conversion = await pdfConvert(new Uint8Array(loaded.bytes), MAX_ATTACHMENT_PDF_PAGES);
			} catch (error) {
				const detail = error instanceof Error && error.message ? ` (${error.message})` : "";
				if (strict) {
					throw new ChatInputError(`Could not read PDF "${ref.filename}"${detail}. Your input has been kept.`);
				}
				return [{ type: "text", text: `[Attached PDF unreadable: ${ref.filename}]` }];
			}
			if (conversion.kind === "unreadable") {
				if (strict) {
					throw new ChatInputError(`Could not read PDF "${ref.filename}". The file may be corrupted or encrypted. Your input has been kept.`);
				}
				return [{ type: "text", text: `[Attached PDF unreadable: ${ref.filename}]` }];
			}
			if (conversion.kind === "too-long") {
				if (strict) {
					throw new ChatInputError(`PDF "${ref.filename}" has ${conversion.pageCount} pages, which exceeds the ${MAX_ATTACHMENT_PDF_PAGES}-page limit. Your input has been kept.`);
				}
				return [{ type: "text", text: `[Attached PDF omitted (${ref.filename}): ${conversion.pageCount} pages exceeds limit]` }];
			}
			markdown = pdfJoin(conversion.pages).trim();
			pageCount = conversion.pages.length;
			visualPages = conversion.pages.filter((p) => p.kind === "image-only").map((p) => p.number);
		} else {
			let inspected: Awaited<ReturnType<typeof inspectPdfBytes>>;
			try {
				inspected = await inspectPdfBytes(new Uint8Array(loaded.bytes), {
					renderVision: false,
					maxPages: MAX_ATTACHMENT_PDF_PAGES,
				});
			} catch (error) {
				const detail = error instanceof Error && error.message ? ` (${error.message})` : "";
				if (strict) {
					throw new ChatInputError(`Could not read PDF "${ref.filename}"${detail}. Your input has been kept.`);
				}
				return [{ type: "text", text: `[Attached PDF unreadable: ${ref.filename}]` }];
			}
			if (inspected.pageCount === 0 || (inspected.pages.length > 0 && inspected.summary.unreadablePages === inspected.pages.length)) {
				if (strict) {
					throw new ChatInputError(`Could not read PDF "${ref.filename}". The file may be corrupted or encrypted. Your input has been kept.`);
				}
				return [{ type: "text", text: `[Attached PDF unreadable: ${ref.filename}]` }];
			}
			if (inspected.pageCount > MAX_ATTACHMENT_PDF_PAGES) {
				if (strict) {
					throw new ChatInputError(`PDF "${ref.filename}" has ${inspected.pageCount} pages, which exceeds the ${MAX_ATTACHMENT_PDF_PAGES}-page limit. Your input has been kept.`);
				}
				return [{ type: "text", text: `[Attached PDF omitted (${ref.filename}): ${inspected.pageCount} pages exceeds limit]` }];
			}
			markdown = inspected.combinedMarkdown.trim();
			pageCount = inspected.pageCount;
			visualPages = inspected.visualPages;
		}

		if (markdown.length > 0 && visualPages.length > 0) {
			cache = { version: 1, id: ref.id, kind: "mixed", pageCount, markdown, visualPages };
			writePdfCache(dataDir, cache);
		} else if (markdown.length > 0) {
			cache = { version: 1, id: ref.id, kind: "text", pageCount, markdown };
			writePdfCache(dataDir, cache);
		} else if (visualPages.length > 0) {
			cache = { version: 1, id: ref.id, kind: "image-only", pageCount, visualPages };
			writePdfCache(dataDir, cache);
		} else {
			cache = { version: 1, id: ref.id, kind: "empty", pageCount };
			writePdfCache(dataDir, cache);
		}
	}

	if (cache.kind === "text") {
		const fullMarkdown = cache.markdown ?? "";
		if (fullMarkdown.length > MAX_INLINE_PDF_MARKDOWN_CHARS) {
			const excerpt = fullMarkdown.slice(0, MAX_INLINE_PDF_MARKDOWN_CHARS);
			return [{
				type: "text",
				text: `[Attached PDF: ${ref.filename} (id: ${ref.id}, ${cache.pageCount} pages — showing first ${excerpt.length.toLocaleString("en-US")} of ${fullMarkdown.length.toLocaleString("en-US")} extracted chars)]\n\n${excerpt}\n\n[Note: Remaining ${(fullMarkdown.length - excerpt.length).toLocaleString("en-US")} chars omitted to protect context budget. Use read_material_pages or search_study_material with source="${ref.id}" to inspect further pages.]`,
			}];
		}
		return [{ type: "text", text: `[Attached PDF: ${ref.filename} (id: ${ref.id})]\n\n${fullMarkdown}` }];
	}
	if (cache.kind === "empty") {
		return [{ type: "text", text: `[Attached PDF: ${ref.filename} — no text or image content was found.]` }];
	}

	// Mixed PDF (both text pages AND scanned/visual pages) or pure scanned/image-only PDF
	const visualPages = cache.visualPages?.length
		? cache.visualPages
		: Array.from({ length: Math.max(cache.pageCount, 1) }, (_, i) => i + 1);
	const blocks: ResolvedAttachmentBlocks = [];

	if (cache.kind === "mixed") {
		const fullMarkdown = cache.markdown ?? "";
		const truncated = fullMarkdown.length > MAX_INLINE_PDF_MARKDOWN_CHARS;
		const body = truncated ? fullMarkdown.slice(0, MAX_INLINE_PDF_MARKDOWN_CHARS) : fullMarkdown;
		const truncNote = truncated
			? `\n\n[Note: Remaining ${(fullMarkdown.length - body.length).toLocaleString("en-US")} chars omitted to protect context budget. Use read_material_pages or search_study_material with source="${ref.id}" to inspect further pages.]`
			: "";
		blocks.push({
			type: "text",
			text: `[Attached PDF (mixed text + scanned/visual pages): ${ref.filename} (id: ${ref.id}, ${cache.pageCount} pages; scanned/visual pages: ${visualPages.join(", ")})]\n\n${body}${truncNote}`,
		});
	}

	if (!canSeeImages) {
		if (cache.kind === "mixed") {
			blocks.push({
				type: "text",
				text: `[Note: Pages ${visualPages.join(", ")} in "${ref.filename}" are scanned/visual and cannot be viewed because the selected model (${engine.model.id}) does not support image input.]`,
			});
			return blocks;
		}
		return [{
			type: "text",
			text: `[Attached PDF: ${ref.filename} (${cache.pageCount} page${cache.pageCount === 1 ? "" : "s"}) — this PDF contains only scanned images and no extractable text, and the selected model (${engine.model.id}) does not support image input.]`,
		}];
	}

	let renderedPages = cache.renderedPages;
	if (!renderedPages || renderedPages.length === 0) {
		const pageNums = visualPages.slice(0, MAX_ATTACHMENT_PDF_RENDER_PAGES);
		try {
			const rendered = await renderPages(resolved.filePath, pageNums, { dpi: 150 });
			renderedPages = rendered.map((page) => ({
				page: page.page,
				mimeType: "image/png" as const,
				data: Buffer.from(page.png).toString("base64"),
			}));
			cache = { ...cache, renderedPages };
			writePdfCache(dataDir, cache);
		} catch (error) {
			const detail = error instanceof Error && error.message ? ` (${error.message})` : "";
			if (cache.kind === "mixed") {
				blocks.push({
					type: "text",
					text: `[Note: Scanned/visual pages (${pageNums.join(", ")}) in "${ref.filename}" could not be rendered${detail}.]`,
				});
				return blocks;
			}
			if (strict) {
				throw new ChatInputError(`Could not render scanned PDF "${ref.filename}"${detail}. Your input has been kept.`);
			}
			return [{ type: "text", text: `[Attached scanned PDF could not be rendered: ${ref.filename}]` }];
		}
	}

	const resizeOptions = { ...engine.model.inputLimits?.images?.resize };
	const imageBlocks: Array<TextContent | ImageContent> = [];
	let renderedCount = 0;
	for (const page of renderedPages) {
		const processed = await processImg(Buffer.from(page.data, "base64"), page.mimeType, { resizeOptions });
		if (processed.ok) {
			if (cache.kind === "mixed") {
				imageBlocks.push({ type: "text", text: `[Scanned/visual page ${page.page} of ${ref.filename}]` });
			}
			imageBlocks.push({ type: "image", data: processed.data, mimeType: processed.mimeType });
			renderedCount++;
		}
	}
	if (renderedCount === 0) {
		if (cache.kind === "mixed") {
			blocks.push({
				type: "text",
				text: `[Note: Scanned/visual pages in "${ref.filename}" could not be processed for vision.]`,
			});
			return blocks;
		}
		if (strict) {
			throw new ChatInputError(`Could not prepare rendered pages for PDF "${ref.filename}". Your input has been kept.`);
		}
		return [{ type: "text", text: `[Attached scanned PDF could not be processed: ${ref.filename}]` }];
	}
	if (cache.kind === "mixed") {
		const remainingVisual = visualPages.length - renderedCount;
		if (remainingVisual > 0) {
			blocks.push({
				type: "text",
				text: `[Showing ${renderedCount} of ${visualPages.length} scanned/visual pages from "${ref.filename}". Use read_material_pages with source="${ref.id}" to view other pages.]`,
			});
		}
		return [...blocks, ...imageBlocks];
	}
	return [
		{
			type: "text",
			text: `[Attached PDF (scanned/image-only): ${ref.filename} (id: ${ref.id}, ${cache.pageCount} page${cache.pageCount === 1 ? "" : "s"}, showing ${renderedCount})]`,
		},
		...imageBlocks,
	];
}

interface CachedDocumentExtraction {
	version: 1;
	id: string;
	format: string;
	unitKind: string;
	unitsTotal: number;
	text: string;
	outline: string[];
	charsTotal: number;
	visualAssets: ExtractedVisualAsset[];
	unsupportedVisualCount: number;
	warnings: string[];
}

function readDocumentCache(dataDir: string, id: string): CachedDocumentExtraction | null {
	try {
		const raw = fs.readFileSync(pdfCachePath(dataDir, id), "utf8");
		const parsed = JSON.parse(raw) as Partial<CachedDocumentExtraction> | null;
		if (!parsed || parsed.version !== 1 || parsed.id !== id || typeof parsed.text !== "string") return null;
		return parsed as CachedDocumentExtraction;
	} catch {
		return null;
	}
}

function writeDocumentCache(dataDir: string, cache: CachedDocumentExtraction): void {
	try {
		const file = pdfCachePath(dataDir, cache.id);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		writeFileAtomicSync(file, `${JSON.stringify(cache)}\n`, { allowInPlaceFallback: true });
	} catch {
		// Best-effort cache write
	}
}

async function extractChatDocument(
	ref: AttachmentRef,
	loaded: NonNullable<ReturnType<typeof readAttachmentBytes>>,
	dataDir: string,
): Promise<CachedDocumentExtraction> {
	let extracted: CachedDocumentExtraction | null = ref.kind === "document" ? readDocumentCache(dataDir, ref.id) : null;
	if (!extracted) {
		const doc = await extractDocumentFromBytes(loaded.bytes, loaded.meta.mimeType, loaded.meta.filename);
		extracted = {
			version: 1,
			id: ref.id,
			format: doc.format,
			unitKind: doc.unitKind,
			unitsTotal: doc.unitsTotal,
			text: doc.text,
			outline: doc.outline,
			charsTotal: doc.charsTotal,
			visualAssets: doc.visualAssets,
			unsupportedVisualCount: doc.unsupportedVisualCount,
			warnings: doc.warnings,
		};
		if (ref.kind === "document") {
			writeDocumentCache(dataDir, extracted);
		}
	}
	return extracted;
}

async function resolveTextOrDocumentAttachment(
	ref: AttachmentRef,
	engine: ImageEngine,
	strict: boolean,
	deps: AttachmentDeliveryDeps,
): Promise<ResolvedAttachmentBlocks> {
	const dataDir = deps.dataDir ?? PATHS.data;
	const processImg = deps.processImage ?? processImage;
	const canSeeImages = engine.model.input.includes("image");

	const loaded = readAttachmentBytes(ref.id, dataDir);
	if (!loaded) {
		if (strict) {
			throw new ChatInputError(`Attachment "${ref.filename}" could not be found. Your input has been kept.`);
		}
		return [{ type: "text", text: `[Attached file unavailable: ${ref.filename}]` }];
	}

	let extracted: CachedDocumentExtraction;
	try {
		extracted = await extractChatDocument(ref, loaded, dataDir);
	} catch (error) {
		const detail = error instanceof Error && error.message ? ` (${error.message})` : "";
		if (strict) {
			throw new ChatInputError(`Could not read "${ref.filename}"${detail}. Your input has been kept.`);
		}
		return [{ type: "text", text: `[Attached file unreadable: ${ref.filename}]` }];
	}

	const header = formatDocumentOutlineHeader(
		{
			format: extracted.format,
			unitKind: extracted.unitKind as "lines",
			unitsTotal: extracted.unitsTotal,
			text: extracted.text,
			outline: extracted.outline,
			charsTotal: extracted.charsTotal,
			visualAssets: extracted.visualAssets,
			unsupportedVisualCount: extracted.unsupportedVisualCount,
			warnings: extracted.warnings,
		},
		ref.filename,
	);

	const warningLine = extracted.warnings.length > 0 ? `\nNotes: ${extracted.warnings.join(" | ")}` : "";
	let body: string;
	if (extracted.text.length === 0 && extracted.visualAssets.length === 0) {
		body = "(No readable text was found in this file.)";
	} else if (extracted.text.length <= MAX_INLINE_TEXT_ATTACHMENT_CHARS) {
		body = extracted.text;
	} else {
		const previewLen = 18_000;
		body = `${extracted.text.slice(0, previewLen)}\n\n[Truncated: showing first ${previewLen.toLocaleString("en-US")} of ${extracted.text.length.toLocaleString("en-US")} characters to keep context bounded. Use read("attachment://${ref.id}") with line offsets to inspect more of this attachment.]`;
	}

	const blocks: ResolvedAttachmentBlocks = [
		{ type: "text", text: `${header}${warningLine}\n\n${body}` },
	];

	if (extracted.visualAssets.length > 0) {
		if (!canSeeImages) {
			blocks.push({
				type: "text",
				text: `[${extracted.visualAssets.length} embedded visual asset(s) in "${ref.filename}" were omitted because ${engine.model.id} does not support image input.]`,
			});
		} else {
			const resizeOptions = { ...engine.model.inputLimits?.images?.resize };
			const selected = extracted.visualAssets.slice(0, MAX_INLINE_DOCUMENT_IMAGES);
			for (const asset of selected) {
				try {
					const processed = await processImg(Buffer.from(asset.dataBase64, "base64"), asset.mimeType, { resizeOptions });
					if (processed.ok) {
						blocks.push({ type: "text", text: `[Embedded visual: ${asset.label}]` });
						blocks.push({ type: "image", data: processed.data, mimeType: processed.mimeType });
					}
				} catch {
					/* skip corrupt embedded image */
				}
			}
			if (extracted.visualAssets.length > selected.length) {
				blocks.push({
					type: "text",
					text: `[${extracted.visualAssets.length - selected.length} additional embedded image(s) in "${ref.filename}" omitted from inline preview.]`,
				});
			}
		}
	}

	return blocks;
}

export async function resolveSingleAttachment(
	ref: AttachmentRef,
	engine: ImageEngine,
	strict: boolean,
	deps: AttachmentDeliveryDeps = {},
): Promise<ResolvedAttachmentBlocks> {
	if (ref.kind === "image") {
		return resolveImageAttachment(ref, engine, strict, deps);
	}
	if (ref.kind === "pdf") {
		return resolvePdfAttachment(ref, engine, strict, deps);
	}
	if (ref.kind === "text" || ref.kind === "document") {
		return resolveTextOrDocumentAttachment(ref, engine, strict, deps);
	}
	if (strict) {
		throw new ChatInputError(`Unsupported attachment kind: ${String(ref.kind)}`);
	}
	return [];
}

export function attachmentsOfMessage(message: LhMessage): AttachmentRef[] {
	const refs: AttachmentRef[] = [];
	if (message.role === "user" && Array.isArray(message.attachments)) {
		refs.push(...message.attachments);
	} else if (message.role === "toolResult") {
		const details = message.details as Partial<QuestionAnswerData> | null | undefined;
		if (details && Array.isArray(details.attachments)) {
			refs.push(...details.attachments);
		}
	} else if (message.role === "custom" && message.customType === "practice-thinking") {
		const details = message.details as { attachments?: AttachmentRef[] } | null | undefined;
		if (details && Array.isArray(details.attachments)) {
			refs.push(...details.attachments);
		}
	}
	return refs;
}

/** Resolve only references present in this conversation, with the same extraction as inline delivery. */
export async function readChatAttachment(
	id: string,
	messages: readonly LhMessage[],
	dataDir: string = PATHS.data,
): Promise<string> {
	const ref = messages.flatMap(attachmentsOfMessage).find((item) => item.id === id);
	if (!ref || (ref.kind !== "text" && ref.kind !== "document")) {
		throw new Error("This text or document attachment is not available in the current chat.");
	}
	const loaded = readAttachmentBytes(ref.id, dataDir);
	if (!loaded || attachmentKindForMime(loaded.meta.mimeType) !== ref.kind) throw new Error("Chat attachment could not be read.");
	const doc = await extractChatDocument(ref, loaded, dataDir);
	return doc.warnings.length ? `${doc.text}\n\n[Extraction notes: ${doc.warnings.join(" | ")}]` : doc.text;
}

function attachmentsOfInput(input: TurnInput): AttachmentRef[] {
	switch (input.type) {
		case "text":
		case "thinking":
			return input.attachments ?? [];
		case "thinking-batch":
			return input.items.flatMap((item) => item.attachments ?? []);
		case "answer":
			return input.answer.attachments ?? [];
		case "steers":
			return input.steers.flatMap(attachmentsOfMessage);
		default:
			return [];
	}
}

/**
 * Resolve every AttachmentRef needed for a turn (incoming input strictly,
 * historical messages best-effort) into an immutable-keyed map.
 */
export async function resolveTurnAttachments(
	messages: readonly LhMessage[],
	input: TurnInput | null,
	engine: ImageEngine,
	deps: AttachmentDeliveryDeps = {},
): Promise<ResolvedAttachmentMap> {
	const map: ResolvedAttachmentMap = new Map();
	const strictRefs = input ? attachmentsOfInput(input) : [];
	const strictIds = new Set(strictRefs.map((ref) => ref.id));

	// Resolve strict current-turn inputs first so invalid/corrupt/unsupported
	// attachments fail loudly before persistence or turn start.
	for (const ref of strictRefs) {
		if (map.has(ref.id)) continue;
		const blocks = await resolveSingleAttachment(ref, engine, true, deps);
		map.set(ref.id, blocks);
	}

	// Hydrate historical attachments best-effort for multi-turn continuity.
	for (const message of messages) {
		for (const ref of attachmentsOfMessage(message)) {
			if (map.has(ref.id)) continue;
			const blocks = await resolveSingleAttachment(ref, engine, strictIds.has(ref.id), deps);
			map.set(ref.id, blocks);
		}
	}
	return map;
}

export async function prepareSteerAttachments(
	chatId: string,
	attachments: readonly AttachmentRef[] | undefined,
	engine: ImageEngine,
	deps: AttachmentDeliveryDeps = {},
): Promise<AttachmentRef[] | undefined> {
	if (!attachments?.length) return undefined;
	const resolved = new Map<string, ResolvedAttachmentBlocks>();
	for (const ref of attachments) {
		if (!resolved.has(ref.id)) {
			resolved.set(ref.id, await resolveSingleAttachment(ref, engine, true, deps));
		}
	}
	const entry = liveTurnRegistry().get(chatId);
	const policy = submissionImagePolicyKey(engine);
	if (entry && entry.policy === policy) {
		for (const [id, blocks] of resolved) entry.map.set(id, blocks);
	} else {
		liveTurnRegistry().set(chatId, { policy, map: resolved });
	}
	return attachments.map((a) => ({ ...a }));
}

function compactHistoricalBlocksIfLarge(
	ref: AttachmentRef,
	blocks: ResolvedAttachmentBlocks,
	isLatestUserTurn: boolean,
): ResolvedAttachmentBlocks {
	if (isLatestUserTurn || ref.kind === "image") return blocks;
	return blocks.map((block) => {
		if (block.type === "text" && block.text.length > HISTORICAL_TEXT_COMPACTION_THRESHOLD) {
			return {
				type: "text",
				text: `${block.text.slice(0, MAX_HISTORICAL_TEXT_STUB_CHARS)}\n\n[Earlier attachment "${ref.filename}" condensed to keep context bounded (${block.text.length.toLocaleString("en-US")} chars total). Use read_material_pages or search_study_material with source="${ref.id}" to read specific pages or sections on demand.]`,
			};
		}
		return block;
	});
}

export function hydrateMessagesSync(
	messages: readonly AgentMessage[],
	map: ResolvedAttachmentMap,
): AgentMessage[] {
	const hasAny = messages.some((m) => attachmentsOfMessage(m as LhMessage).length > 0);
	if (!hasAny) return messages as AgentMessage[];

	let lastUserIdx = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		if ((messages[i] as LhMessage).role === "user") {
			lastUserIdx = i;
			break;
		}
	}

	return messages.map((raw, idx) => {
		const m = raw as LhMessage;
		const isLatestUserTurn = idx === lastUserIdx;
		if (m.role === "user" && Array.isArray(m.attachments) && m.attachments.length > 0) {
			const user = m as LhMessage & UserMessage;
			const base: (TextContent | ImageContent)[] = typeof user.content === "string"
				? (user.content ? [{ type: "text", text: user.content }] : [])
				: [...user.content];
			for (const ref of m.attachments) {
				const blocks = map.get(ref.id);
				if (blocks) base.push(...compactHistoricalBlocksIfLarge(ref, blocks, isLatestUserTurn));
				else base.push({ type: "text", text: `[Attachment unavailable: ${ref.filename}]` });
			}
			return { ...user, content: base } as unknown as AgentMessage;
		}
		if (m.role === "toolResult") {
			const result = m as LhMessage & ToolResultMessage;
			const details = result.details as Partial<QuestionAnswerData> | null | undefined;
			if (details && Array.isArray(details.attachments) && details.attachments.length > 0) {
				const extra: (TextContent | ImageContent)[] = [];
				for (const ref of details.attachments) {
					const blocks = map.get(ref.id);
					if (blocks) extra.push(...blocks);
				}
				if (extra.length > 0) {
					return {
						...result,
						content: [...result.content, { type: "text", text: "Answer images:" }, ...extra],
					} as unknown as AgentMessage;
				}
			}
		}
		if (m.role === "custom" && m.customType === "practice-thinking") {
			const marker = m as LhMarkerMessage;
			const details = marker.details as { images?: ImageContent[]; attachments?: AttachmentRef[] } | null | undefined;
			if (details && Array.isArray(details.attachments) && details.attachments.length > 0) {
				const extraImages: ImageContent[] = [];
				const extraText: string[] = [];
				for (const ref of details.attachments) {
					const blocks = map.get(ref.id);
					if (!blocks) continue;
					for (const b of blocks) {
						if (b.type === "image") extraImages.push(b);
						else if (b.type === "text" && b.text) extraText.push(b.text);
					}
				}
				return {
					...marker,
					content: extraText.length ? `${marker.content}\n\n${extraText.join("\n\n")}` : marker.content,
					details: {
						...details,
						images: [...(details.images ?? []), ...extraImages],
					},
				} as unknown as AgentMessage;
			}
		}
		return raw;
	});
}
