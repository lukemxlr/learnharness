/**
 * Controlled, goal-scoped on-demand reading tools for the Study Plan Coach.
 *
 * Instead of blindly injecting entire textbooks or dropping pages beyond a fixed
 * initial budget, these tools let the coach inspect specific PDF pages (text +
 * vision-rendered scans), standalone images, or document sections strictly within
 * the current goal's attached materials and linked Study Library references.
 */

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import {
	isDocumentAttachmentMime,
	isTextAttachmentMime,
	type AttachmentMimeType,
} from "../core/contracts/attachments.ts";
import { processImage, type ModelImageResizeOptions } from "../agent/image-processing/index.ts";
import { openPdfBytes, parsePageSpec } from "../agent/subagents/pdf-ops.ts";
import { documentToMarkdown } from "../agent/subagents/pdf-markdown.ts";
import { renderOpenPdfPage } from "../agent/subagents/headless.ts";
import { readAttachmentBytes } from "./attachments.ts";
import { extractDocumentFromBytes } from "./document-extract.ts";
import type { MaterialBundleSource } from "./material-bundle.ts";
import { inspectPdfBytes, MAX_INSPECT_PDF_PAGES, type InspectedPdfDocument } from "./pdf-page-inspector.ts";

const MAX_TEXT_PAGES_PER_CALL = 10;
const MAX_VISION_PAGES_PER_CALL = 4;
const MAX_EXTRACT_CHARS_PER_CALL = 24_000;
const DEFAULT_EXTRACT_CHARS = 12_000;
const MAX_SEARCH_HITS = 20;
export const MAX_TOOL_CALLS_PER_TURN = 10;
export const MAX_TOOL_VISION_IMAGES_PER_TURN = 8;
export const MAX_TOOL_TEXT_CHARS_PER_TURN = 48_000;

export interface GoalMaterialToolHooks {
	supportsVision: boolean;
	imageResizeOptions?: ModelImageResizeOptions;
	dataDir?: string;
	onMaterialInspected?: (info: {
		sourceId: string;
		pagesRead: number[];
		visualsInspected: number;
	}) => void;
}

interface LoadedSource {
	source: MaterialBundleSource;
	bytes: Uint8Array;
	mimeType: AttachmentMimeType;
	displayName: string;
}

function textResult(text: string, isError = false): AgentToolResult<{ ok: boolean }> {
	return {
		content: [{ type: "text", text } satisfies TextContent],
		details: { ok: !isError },
	};
}

function matchSource(
	sources: readonly MaterialBundleSource[],
	query: string,
): MaterialBundleSource | null {
	const needle = query.trim().toLowerCase();
	if (!needle) return null;
	// 1. Exact sourceId or displayName match
	for (const src of sources) {
		if (src.sourceId.toLowerCase() === needle || src.displayName.toLowerCase() === needle) {
			return src;
		}
	}
	// 2. Basename match (e.g. "review1.pdf" matches "library://folder/review1.pdf")
	for (const src of sources) {
		const base = src.displayName.split("/").pop()?.toLowerCase() ?? "";
		if (base === needle) return src;
	}
	// 3. Unique substring match
	const partial = sources.filter(
		(src) =>
			src.displayName.toLowerCase().includes(needle) || src.sourceId.toLowerCase().includes(needle),
	);
	return partial.length === 1 ? partial[0]! : null;
}

export function createGoalMaterialTools(
	sources: readonly MaterialBundleSource[],
	hooks: GoalMaterialToolHooks,
): Record<string, AgentTool<any>> {
	const loadedCache = new Map<string, LoadedSource | { error: string }>();
	const pdfTriageCache = new Map<string, InspectedPdfDocument>();
	const docTextCache = new Map<string, string>();
	let toolCallsUsed = 0;
	let visionImagesUsed = 0;
	let textCharsUsed = 0;

	function consumeToolCall(): string | null {
		if (toolCallsUsed >= MAX_TOOL_CALLS_PER_TURN) {
			return `Material inspection call limit (${MAX_TOOL_CALLS_PER_TURN}) reached for this turn. Reply to the student or submit your draft study plan using what you have already read.`;
		}
		toolCallsUsed++;
		return null;
	}

	function loadSource(src: MaterialBundleSource): LoadedSource | { error: string } {
		const cached = loadedCache.get(src.sourceId);
		if (cached) return cached;

		let bytes: Uint8Array | null = src.bytes ?? null;
		let mimeType: AttachmentMimeType | null = src.mimeType ?? null;
		let displayName = src.displayName;

		if (src.readBytes) {
			try {
				bytes = src.readBytes();
			} catch (err) {
				const out = { error: err instanceof Error ? err.message : `Could not read "${displayName}".` };
				loadedCache.set(src.sourceId, out);
				return out;
			}
		} else if (!bytes && src.sourceKind === "attachment") {
			const loaded = readAttachmentBytes(src.sourceId, hooks.dataDir);
			if (!loaded) {
				const out = { error: `Attachment "${displayName}" could not be found on disk.` };
				loadedCache.set(src.sourceId, out);
				return out;
			}
			bytes = loaded.bytes;
			mimeType = loaded.meta.mimeType;
			displayName = loaded.meta.filename;
		}

		if (!bytes || !mimeType) {
			const out = { error: src.unavailableReason ?? `Material "${displayName}" is not readable.` };
			loadedCache.set(src.sourceId, out);
			return out;
		}

		const result: LoadedSource = { source: src, bytes, mimeType, displayName };
		loadedCache.set(src.sourceId, result);
		return result;
	}

	async function getPdfTriage(loaded: LoadedSource, signal?: AbortSignal): Promise<InspectedPdfDocument> {
		const cached = pdfTriageCache.get(loaded.source.sourceId);
		if (cached) return cached;
		const inspected = await inspectPdfBytes(Uint8Array.from(loaded.bytes), {
			renderVision: false,
			maxPages: MAX_INSPECT_PDF_PAGES,
			signal,
		});
		pdfTriageCache.set(loaded.source.sourceId, inspected);
		return inspected;
	}

	async function getDocumentText(loaded: LoadedSource): Promise<string> {
		const cached = docTextCache.get(loaded.source.sourceId);
		if (cached !== undefined) return cached;
		const doc = await extractDocumentFromBytes(loaded.bytes, loaded.mimeType, loaded.displayName);
		docTextCache.set(loaded.source.sourceId, doc.text);
		return doc.text;
	}

	const availableList = () =>
		sources.map((s) => `${s.displayName} (id: ${s.sourceId})`).join(", ") || "(none)";

	const readParams = Type.Object({
		source: Type.String({
			description: "Source ID or filename from the attached study materials / coverage summary.",
		}),
		pages: Type.Optional(
			Type.String({
				description:
					"For PDFs: 1-indexed page spec such as '2-6', '1,3,5', or '7'. Max 10 text pages or 4 vision-rendered pages per call.",
			}),
		),
		renderVision: Type.Optional(
			Type.Boolean({
				description:
					"For PDFs: render requested pages as images for visual reading (handwriting, scans, diagrams, dense math). Automatically enabled for scanned pages when vision is available.",
			}),
		),
		offsetChars: Type.Optional(
			Type.Integer({
				minimum: 0,
				description: "For non-PDF text/Office/EPUB documents: character offset to start reading from.",
			}),
		),
		maxChars: Type.Optional(
			Type.Integer({
				minimum: 500,
				maximum: MAX_EXTRACT_CHARS_PER_CALL,
				description: "For non-PDF documents: max characters to return (default 12000, max 24000).",
			}),
		),
	});

	const searchParams = Type.Object({
		query: Type.String({
			description: "Case-insensitive keyword or phrase to find inside the attached study materials.",
		}),
		source: Type.Optional(
			Type.String({
				description: "Optional source ID or filename to restrict search to one file. Omit to search all materials.",
			}),
		),
	});

	return {
		read_material_pages: {
			name: "read_material_pages",
			label: "read_material_pages",
			description:
				"Read specific pages of an attached or Library PDF (extracting text and optionally rendering scanned/diagram pages as images), inspect an attached image, or read a character range of a text/Office/EPUB study document.",
			parameters: readParams,
			execute: async (_toolCallId, input, signal) => {
				const limitMsg = consumeToolCall();
				if (limitMsg) return textResult(limitMsg);

				const matched = matchSource(sources, String(input?.source ?? ""));
				if (!matched) {
					return textResult(
						`Material "${String(input?.source ?? "")}" was not found. Available materials: ${availableList()}`,
						true,
					);
				}
				const loaded = loadSource(matched);
				if ("error" in loaded) return textResult(`Could not read "${matched.displayName}": ${loaded.error}`, true);

				if (loaded.mimeType.startsWith("image/")) {
					if (!hooks.supportsVision) {
						return textResult(
							`"${loaded.displayName}" is an image, but the currently selected model does not support visual input.`,
						);
					}
					if (visionImagesUsed >= MAX_TOOL_VISION_IMAGES_PER_TURN) {
						return textResult(
							`Vision inspection limit (${MAX_TOOL_VISION_IMAGES_PER_TURN} images) reached for this turn. Reply using the materials already inspected.`,
						);
					}
					const processed = await processImage(loaded.bytes, loaded.mimeType, {
						resizeOptions: hooks.imageResizeOptions,
					});
					if (!processed.ok) {
						return textResult(`Could not prepare image "${loaded.displayName}" for visual inspection.`, true);
					}
					visionImagesUsed++;
					hooks.onMaterialInspected?.({
						sourceId: loaded.source.sourceId,
						pagesRead: [1],
						visualsInspected: 1,
					});
					return {
						content: [
							{ type: "text", text: `Image material: ${loaded.displayName}` } satisfies TextContent,
							{ type: "image", data: processed.data, mimeType: processed.mimeType } satisfies ImageContent,
						],
						details: { ok: true },
					};
				}

				if (loaded.mimeType === "application/pdf") {
					let opened: Awaited<ReturnType<typeof openPdfBytes>> | undefined;
					try {
						opened = await openPdfBytes(Uint8Array.from(loaded.bytes), signal);
						const totalPages = opened.doc.numPages;
						if (totalPages === 0) {
							return textResult(`PDF "${loaded.displayName}" has 0 pages.`, true);
						}
						const spec = typeof input?.pages === "string" && input.pages.trim() ? input.pages.trim() : "1-5";
						const parsed = parsePageSpec(spec, totalPages);
						if (parsed.length === 0) {
							return textResult(
								`No valid pages matched "${spec}" for "${loaded.displayName}" (total pages: ${totalPages}).`,
								true,
							);
						}
						const selected = parsed.slice(0, MAX_TEXT_PAGES_PER_CALL);
						const truncatedSpec = parsed.length > selected.length;

						// Extract markdown ONLY for the requested pages (avoids parsing 500-page books into RAM)
						const mdPages = await documentToMarkdown(opened.doc, selected, signal);
						const mdByPage = new Map<number, { kind: string; markdown: string }>();
						for (const p of mdPages) {
							mdByPage.set(p.number, {
								kind: p.kind,
								markdown: p.kind === "text" ? p.markdown.trim() : "",
							});
						}

						const visualRequested = selected.filter((pg) => {
							if (input?.renderVision === true) return true;
							const entry = mdByPage.get(pg);
							return entry?.kind === "image-only";
						});
						const remainingVisionSlots = Math.max(0, MAX_TOOL_VISION_IMAGES_PER_TURN - visionImagesUsed);
						const toRender = hooks.supportsVision
							? visualRequested.slice(0, Math.min(MAX_VISION_PAGES_PER_CALL, remainingVisionSlots))
							: [];

						const renderedImages: Array<{ page: number; data: string; mimeType: string }> = [];
						for (const pg of toRender) {
							signal?.throwIfAborted();
							try {
								const page = await opened.doc.getPage(pg);
								const png = await renderOpenPdfPage(page, { dpi: 150, fitLongSide: 1600 }, signal);
								const processed = await processImage(png, "image/png", {
									resizeOptions: hooks.imageResizeOptions,
								});
								if (processed.ok) {
									renderedImages.push({
										page: pg,
										data: processed.data,
										mimeType: processed.mimeType,
									});
									visionImagesUsed++;
								}
							} catch {
								// Skip individual page render error and report in text below
							}
						}

						const remainingTextBudget = Math.max(0, MAX_TOOL_TEXT_CHARS_PER_TURN - textCharsUsed);
						let charBudget = Math.min(MAX_EXTRACT_CHARS_PER_CALL, remainingTextBudget);

						const textChunks: string[] = [
							`PDF: ${loaded.displayName} (total ${totalPages} pages; showing pages ${selected.join(", ")})`,
						];
						if (truncatedSpec) {
							textChunks.push(
								`Note: Limited to ${MAX_TEXT_PAGES_PER_CALL} pages per call. Call read_material_pages again for further pages.`,
							);
						}
						if (visualRequested.length > toRender.length && hooks.supportsVision) {
							textChunks.push(
								remainingVisionSlots === 0
									? `Note: Vision image budget (${MAX_TOOL_VISION_IMAGES_PER_TURN} images/turn) reached; returning text summary only.`
									: `Note: Rendered ${toRender.length} of ${visualRequested.length} visual pages (max ${MAX_VISION_PAGES_PER_CALL} per call).`,
							);
						} else if (visualRequested.length > 0 && !hooks.supportsVision) {
							textChunks.push(
								`Note: Pages ${visualRequested.join(", ")} are scanned/visual, but the selected model does not support image input.`,
							);
						}
						if (remainingTextBudget === 0) {
							textChunks.push(
								`Note: Text extraction budget (${MAX_TOOL_TEXT_CHARS_PER_TURN} chars/turn) reached.`,
							);
						}

						for (const pg of selected) {
							const info = mdByPage.get(pg);
							const kind = info?.kind === "image-only" ? "scanned_image" : info?.markdown ? "text" : "empty";
							const md = info?.markdown ?? "";
							const body =
								md.length > 0
									? md.slice(0, Math.max(0, charBudget))
									: kind === "empty"
										? "(empty page)"
										: "(no extractable text — see rendered image if available)";
							if (md.length > 0) {
								charBudget = Math.max(0, charBudget - body.length);
								textCharsUsed += body.length;
							}
							textChunks.push(`--- Page ${pg} (${kind}) ---\n${body}`);
						}

						hooks.onMaterialInspected?.({
							sourceId: loaded.source.sourceId,
							pagesRead: selected,
							visualsInspected: renderedImages.length,
						});

						const content: Array<TextContent | ImageContent> = [
							{ type: "text", text: textChunks.join("\n\n") },
						];
						for (const img of renderedImages) {
							content.push({ type: "text", text: `[Rendered visual: ${loaded.displayName} — Page ${img.page}]` });
							content.push({ type: "image", data: img.data, mimeType: img.mimeType });
						}
						return { content, details: { ok: true } };
					} catch (err) {
						return textResult(
							`Could not read pages of "${loaded.displayName}": ${err instanceof Error ? err.message : String(err)}`,
							true,
						);
					} finally {
						await opened?.task.destroy().catch(() => {});
					}
				}

				if (isTextAttachmentMime(loaded.mimeType) || isDocumentAttachmentMime(loaded.mimeType)) {
					try {
						const remainingTextBudget = Math.max(0, MAX_TOOL_TEXT_CHARS_PER_TURN - textCharsUsed);
						if (remainingTextBudget === 0) {
							return textResult(
								`Text extraction budget (${MAX_TOOL_TEXT_CHARS_PER_TURN} chars/turn) reached. Reply using the excerpts already read.`,
							);
						}
						const fullText = await getDocumentText(loaded);
						const offset = Math.max(0, Math.floor(Number(input?.offsetChars ?? 0) || 0));
						const maxChars = Math.min(
							remainingTextBudget,
							MAX_EXTRACT_CHARS_PER_CALL,
							Math.max(500, Math.floor(Number(input?.maxChars ?? DEFAULT_EXTRACT_CHARS) || DEFAULT_EXTRACT_CHARS)),
						);
						const slice = fullText.slice(offset, offset + maxChars);
						textCharsUsed += slice.length;
						const end = offset + slice.length;
						const header = `Document: ${loaded.displayName} (chars ${offset}–${end} of ${fullText.length})`;
						const footer =
							end < fullText.length
								? `\n\n[${fullText.length - end} remaining characters. Call read_material_pages with offsetChars=${end} to continue.]`
								: "";
						hooks.onMaterialInspected?.({
							sourceId: loaded.source.sourceId,
							pagesRead: [],
							visualsInspected: 0,
						});
						return textResult(`${header}\n\n${slice || "(end of document)"}${footer}`);
					} catch (err) {
						return textResult(
							`Could not read "${loaded.displayName}": ${err instanceof Error ? err.message : String(err)}`,
							true,
						);
					}
				}

				return textResult(`Unsupported material format for "${loaded.displayName}" (${loaded.mimeType}).`, true);
			},
		},

		search_study_material: {
			name: "search_study_material",
			label: "search_study_material",
			description:
				"Search for a keyword or phrase across one or all attached/Library study materials to find relevant PDF page numbers or document sections before reading them.",
			parameters: searchParams,
			execute: async (_toolCallId, input, signal) => {
				const limitMsg = consumeToolCall();
				if (limitMsg) return textResult(limitMsg);

				const query = String(input?.query ?? "").trim();
				if (!query) return textResult("Provide a non-empty search query.", true);
				const needle = query.toLowerCase();

				const targets =
					typeof input?.source === "string" && input.source.trim()
						? (() => {
								const m = matchSource(sources, input.source);
								return m ? [m] : [];
							})()
						: [...sources];

				if (targets.length === 0) {
					return textResult(
						`Source "${String(input?.source ?? "")}" not found. Available materials: ${availableList()}`,
						true,
					);
				}

				const hits: string[] = [];
				for (const src of targets) {
					if (hits.length >= MAX_SEARCH_HITS) break;
					const loaded = loadSource(src);
					if ("error" in loaded) continue;

					if (loaded.mimeType === "application/pdf") {
						try {
							const triage = await getPdfTriage(loaded, signal);
							for (const [pgStr, md] of Object.entries(triage.pageMarkdown)) {
								if (hits.length >= MAX_SEARCH_HITS) break;
								const idx = md.toLowerCase().indexOf(needle);
								if (idx === -1) continue;
								const snippet = md
									.slice(Math.max(0, idx - 80), Math.min(md.length, idx + needle.length + 140))
									.replace(/\s+/g, " ")
									.trim();
								hits.push(`- ${loaded.displayName} (id: ${src.sourceId}) · Page ${pgStr}: …${snippet}…`);
							}
						} catch {
							// Skip unreadable PDF in multi-source search
						}
					} else if (isTextAttachmentMime(loaded.mimeType) || isDocumentAttachmentMime(loaded.mimeType)) {
						try {
							const text = await getDocumentText(loaded);
							const lower = text.toLowerCase();
							let from = 0;
							let fileHits = 0;
							while (hits.length < MAX_SEARCH_HITS && fileHits < 5) {
								const idx = lower.indexOf(needle, from);
								if (idx === -1) break;
								const snippet = text
									.slice(Math.max(0, idx - 80), Math.min(text.length, idx + needle.length + 140))
									.replace(/\s+/g, " ")
									.trim();
								hits.push(`- ${loaded.displayName} (id: ${src.sourceId}) · offset ${idx}: …${snippet}…`);
								from = idx + needle.length;
								fileHits++;
							}
						} catch {
							// Skip unreadable doc
						}
					}
				}

				if (hits.length === 0) {
					return textResult(`No text matches for "${query}". (Scanned/image-only pages can be inspected visually via read_material_pages.)`);
				}
				return textResult(`Search results for "${query}" (${hits.length} hit${hits.length === 1 ? "" : "s"}):\n${hits.join("\n")}`);
			},
		},
	};
}
