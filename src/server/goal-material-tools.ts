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
import type { MaterialCoverageEntry } from "../core/contracts/goals.ts";
import type { PlannedSessionSource, PlannedSourceReadStatus } from "../core/contracts/learner.ts";
import type { MaterialBundleSource } from "./material-bundle.ts";
import { sectionAt, splitTextSections, type TextSection } from "../core/goals/text-sections.ts";
import { inspectPdfBytes, MAX_INSPECT_PDF_PAGES, type InspectedPdfDocument } from "./pdf-page-inspector.ts";

export interface OnDemandCoverageTracker {
	onMaterialInspected: NonNullable<GoalMaterialToolHooks["onMaterialInspected"]>;
	applyToCoverage: (coverage: readonly MaterialCoverageEntry[]) => MaterialCoverageEntry[];
}

/**
 * Shared tracker for Coach & Exam Generator: folds on-demand page, visual, AND
 * page-less text reads (`offsetChars`) back into transparent MaterialCoverageEntry records.
 */
export function createOnDemandCoverageTracker(): OnDemandCoverageTracker {
	const pagesBySource = new Map<string, Set<number>>();
	const visualsBySource = new Map<string, number>();
	const textBySource = new Map<string, { maxEnd: number; charsRead: number; totalChars: number; ranges: Array<[number, number]> }>();

	return {
		onMaterialInspected({ sourceId, pagesRead, visualsInspected, charsRead, offsetStart, offsetEnd, totalChars }) {
			if (pagesRead.length > 0) {
				const set = pagesBySource.get(sourceId) ?? new Set<number>();
				for (const p of pagesRead) set.add(p);
				pagesBySource.set(sourceId, set);
			}
			if (visualsInspected > 0) {
				visualsBySource.set(sourceId, (visualsBySource.get(sourceId) ?? 0) + visualsInspected);
			}
			if (typeof charsRead === "number" && charsRead > 0) {
				const prev = textBySource.get(sourceId) ?? { maxEnd: 0, charsRead: 0, totalChars: totalChars ?? 0, ranges: [] };
				const start = typeof offsetStart === "number" ? offsetStart : 0;
				const end = typeof offsetEnd === "number" ? offsetEnd : start + charsRead;
				prev.maxEnd = Math.max(prev.maxEnd, end);
				prev.charsRead += charsRead;
				if (typeof totalChars === "number" && totalChars > prev.totalChars) prev.totalChars = totalChars;
				prev.ranges.push([start, end]);
				textBySource.set(sourceId, prev);
			}
		},
		applyToCoverage(coverage) {
			return coverage.map((entry) => {
				const extraPages = pagesBySource.get(entry.sourceId);
				const extraVisuals = visualsBySource.get(entry.sourceId) ?? 0;
				const extraText = textBySource.get(entry.sourceId);
				if (!extraPages?.size && extraVisuals === 0 && !extraText) return entry;

				const nextVisuals = Math.min(entry.visualAssetsTotal, entry.visualAssetsInspected + extraVisuals);
				const nextCharsTotal = Math.max(entry.charsTotal, extraText?.totalChars ?? 0);
				const nextCharsIncluded = extraText
					? Math.min(
							nextCharsTotal || Math.max(entry.charsIncluded, extraText.maxEnd),
							Math.max(entry.charsIncluded, extraText.maxEnd, entry.charsIncluded + extraText.charsRead),
						)
					: entry.charsIncluded;

				let nextUnits = entry.unitsIncluded;
				if (extraPages && extraPages.size > 0) {
					nextUnits = entry.unitsTotal > 0
						? Math.min(entry.unitsTotal, Math.max(entry.unitsIncluded, extraPages.size))
						: Math.max(entry.unitsIncluded, extraPages.size);
				} else if (extraText && nextCharsTotal > 0 && entry.unitsTotal > 0) {
					nextUnits = Math.min(
						entry.unitsTotal,
						Math.max(entry.unitsIncluded, Math.round(entry.unitsTotal * (nextCharsIncluded / nextCharsTotal))),
					);
				} else if (extraText && entry.unitsTotal === 0 && nextCharsIncluded > 0) {
					nextUnits = 1;
				}

				const notes: string[] = [];
				if (extraPages && extraPages.size > 0) {
					notes.push(
						`Inspected page${extraPages.size === 1 ? "" : "s"} ${[...extraPages].sort((a, b) => a - b).join(", ")} on demand.`,
					);
				}
				if (extraText && extraText.charsRead > 0) {
					const lastRange = extraText.ranges.at(-1);
					notes.push(
						lastRange
							? `Inspected text section (chars ${lastRange[0]}–${lastRange[1]}) on demand.`
							: `Inspected ${extraText.charsRead} additional characters on demand.`,
					);
				}
				if (extraVisuals > 0 && (!extraPages || extraPages.size === 0)) {
					notes.push(
						`Inspected ${extraVisuals} additional visual item${extraVisuals === 1 ? "" : "s"} on demand.`,
					);
				}

				let nextStatus = entry.status;
				if (
					entry.status !== "unreadable" &&
					(nextCharsTotal === 0 || nextCharsIncluded >= nextCharsTotal) &&
					nextVisuals >= entry.visualAssetsTotal &&
					(entry.unitsTotal === 0 || nextUnits >= entry.unitsTotal)
				) {
					nextStatus = "full";
				}

				return {
					...entry,
					status: nextStatus,
					unitsIncluded: nextUnits,
					charsTotal: nextCharsTotal,
					charsIncluded: nextCharsIncluded,
					visualAssetsInspected: nextVisuals,
					warnings: [...entry.warnings, ...notes],
				};
			});
		},
	};
}

export interface PlannedSourceReadTracker {
	/** Pass to createGoalMaterialTools. Also feeds `coverage`. */
	hooks: Required<Pick<GoalMaterialToolHooks, "onMaterialInspected" | "onMaterialReadFailed">>;
	coverage: OnDemandCoverageTracker;
	statuses: () => PlannedSourceReadStatus[];
}

const READ_FAILED_PREFIX = "Reading failed: ";
/** Whether a stored status came from a failed tool read (kept until a read succeeds). */
export function isToolReadFailure(status: Pick<PlannedSourceReadStatus, "state" | "reason">) {
	return status.state === "unavailable" && !!status.reason?.startsWith(READ_FAILED_PREFIX);
}

/**
 * Records whether the tutor actually read each planned source, on top of the shared
 * on-demand coverage tracker. A planned source is "read" once all its planned pages
 * (or any part of a page-less document) were read, "partial" when only some were,
 * and "unavailable" when reading failed or every planned page was unreadable.
 */
export function createPlannedSourceReadTracker(
	planned: readonly PlannedSessionSource[],
	initial: readonly PlannedSourceReadStatus[] = [],
	onChange?: (statuses: PlannedSourceReadStatus[]) => void,
	coverage: OnDemandCoverageTracker = createOnDemandCoverageTracker(),
): PlannedSourceReadTracker {
	const byId = new Map(planned.map((p) => [p.sourceId, p]));
	const state = new Map<string, PlannedSourceReadStatus>();
	const okPages = new Map<string, Set<number>>();
	const badPages = new Map<string, Set<number>>();
	for (const p of planned) {
		const prior = initial.find((s) => s.sourceId === p.sourceId);
		state.set(p.sourceId, prior ? { ...prior } : { sourceId: p.sourceId, state: "pending", updatedAt: new Date().toISOString() });
		okPages.set(p.sourceId, new Set(prior?.pagesRead ?? []));
		badPages.set(p.sourceId, new Set(prior?.unreadablePages ?? []));
	}
	const list = () => planned.map((p) => state.get(p.sourceId)!);
	const update = (sourceId: string, next: Omit<PlannedSourceReadStatus, "sourceId" | "updatedAt">) => {
		const prev = state.get(sourceId)!;
		const merged: PlannedSourceReadStatus = { sourceId, ...next, updatedAt: new Date().toISOString() };
		const same = JSON.stringify({ ...prev, updatedAt: "" }) === JSON.stringify({ ...merged, updatedAt: "" });
		if (same) return;
		state.set(sourceId, merged);
		onChange?.(list());
	};
	return {
		coverage,
		statuses: list,
		hooks: {
			onMaterialInspected(info) {
				coverage.onMaterialInspected(info);
				const plan = byId.get(info.sourceId);
				if (!plan) return;
				const ok = okPages.get(info.sourceId)!;
				const bad = badPages.get(info.sourceId)!;
				const unreadable = new Set(info.unreadablePages ?? []);
				for (const pg of info.pagesRead) {
					if (unreadable.has(pg)) { if (!ok.has(pg)) bad.add(pg); }
					else { ok.add(pg); bad.delete(pg); }
				}
				const pagesRead = [...ok].sort((a, b) => a - b);
				const unreadablePages = [...bad].sort((a, b) => a - b);
				const extra = { ...(pagesRead.length ? { pagesRead } : {}), ...(unreadablePages.length ? { unreadablePages } : {}) };
				const anyText = (info.charsRead ?? 0) > 0 || info.visualsInspected > 0;
				if (!plan.pages?.length) {
					if (pagesRead.length || anyText) update(info.sourceId, { state: "read", ...extra });
					else if (unreadablePages.length) update(info.sourceId, { state: "unavailable", ...extra,
						reason: `Pages ${unreadablePages.join(", ")} have no readable text and could not be viewed as images.` });
					return;
				}
				if ((info.charsRead ?? 0) > 0 && !info.pagesRead.length) {
					update(info.sourceId, { state: "read", ...extra });
					return;
				}
				const done = plan.pages.filter((pg) => ok.has(pg));
				const failed = plan.pages.filter((pg) => bad.has(pg));
				if (done.length === plan.pages.length) update(info.sourceId, { state: "read", ...extra });
				else if (failed.length === plan.pages.length) update(info.sourceId, { state: "unavailable", ...extra,
					reason: `Planned page${failed.length === 1 ? "" : "s"} ${failed.join(", ")} ${failed.length === 1 ? "has" : "have"} no readable text and could not be viewed as ${failed.length === 1 ? "an image" : "images"}.` });
				else if (done.length || failed.length) update(info.sourceId, { state: "partial", ...extra,
					...(failed.length ? { reason: `Planned page${failed.length === 1 ? "" : "s"} ${failed.join(", ")} could not be read.` } : {}) });
				else update(info.sourceId, { state: state.get(info.sourceId)!.state === "unavailable" ? "pending" : state.get(info.sourceId)!.state, ...extra });
			},
			onMaterialReadFailed({ sourceId, reason }) {
				const prev = state.get(sourceId);
				if (!prev || prev.state === "read" || prev.state === "partial") return;
				update(sourceId, { state: "unavailable", reason: READ_FAILED_PREFIX + reason,
					...(prev.pagesRead ? { pagesRead: prev.pagesRead } : {}), ...(prev.unreadablePages ? { unreadablePages: prev.unreadablePages } : {}) });
			},
		},
	};
}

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
	/** Optional pre-populated caches (from assembleMaterialBundle) to avoid re-parsing PDFs/docs in the same turn. */
	initialCaches?: {
		pdfTriage?: Map<string, InspectedPdfDocument>;
		docText?: Map<string, string>;
	};
	onMaterialInspected?: (info: {
		sourceId: string;
		pagesRead: number[];
		visualsInspected: number;
		charsRead?: number;
		offsetStart?: number;
		offsetEnd?: number;
		totalChars?: number;
		/** Requested PDF pages with no extractable text that were not rendered for visual reading. */
		unreadablePages?: number[];
	}) => void;
	/** A read of a known source failed (missing file, unreadable format, no image support). */
	onMaterialReadFailed?: (info: { sourceId: string; reason: string }) => void;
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
	const pdfTriageCache = new Map<string, InspectedPdfDocument>(hooks.initialCaches?.pdfTriage);
	const docTextCache = new Map<string, string>(hooks.initialCaches?.docText);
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

	const sectionCache = new Map<string, TextSection[]>();
	/** Sections of a text document, numbered exactly as the study index and session plans number them. */
	async function getDocumentSections(loaded: LoadedSource): Promise<TextSection[]> {
		const cached = sectionCache.get(loaded.source.sourceId);
		if (cached) return cached;
		const sections = splitTextSections(await getDocumentText(loaded));
		sectionCache.set(loaded.source.sourceId, sections);
		return sections;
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
					"For PDFs: 1-indexed page spec such as '2-6', '1,3,5', or '7'. Max 10 text pages or 4 vision-rendered pages per call. " +
					"For Markdown/text documents: section numbers in the same syntax, as given by the session plan (sections follow the document's headings).",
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
				"Read specific pages of an attached or Library PDF (extracting text and optionally rendering scanned/diagram pages as images), inspect an attached image, or read numbered sections or a character range of a text/Office/EPUB study document.",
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
				const failed = (reason: string, text: string, isError = true) => {
					hooks.onMaterialReadFailed?.({ sourceId: matched.sourceId, reason });
					return textResult(text, isError);
				};
				if ("error" in loaded) return failed(loaded.error, `Could not read "${matched.displayName}": ${loaded.error}`);

				if (loaded.mimeType.startsWith("image/")) {
					if (!hooks.supportsVision) {
						return failed("It is an image and the current model cannot read images.",
							`"${loaded.displayName}" is an image, but the currently selected model does not support visual input.`, false);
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
						return failed("The image could not be prepared for viewing.", `Could not prepare image "${loaded.displayName}" for visual inspection.`);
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
						const cachedTriage = pdfTriageCache.get(loaded.source.sourceId);
						const spec = typeof input?.pages === "string" && input.pages.trim() ? input.pages.trim() : "1-5";
						let totalPages: number;
						let selected: number[];
						let truncatedSpec: boolean;
						const mdByPage = new Map<number, { kind: "text" | "scanned_image" | "annotated_handwriting" | "empty" | "unreadable"; markdown: string; needsVision: boolean }>();

						if (cachedTriage && cachedTriage.pageCount > 0) {
							totalPages = cachedTriage.pageCount;
							const parsed = parsePageSpec(spec, totalPages);
							if (parsed.length === 0) {
								return textResult(
									`No valid pages matched "${spec}" for "${loaded.displayName}" (total pages: ${totalPages}).`,
									true,
								);
							}
							selected = parsed.slice(0, MAX_TEXT_PAGES_PER_CALL);
							truncatedSpec = parsed.length > selected.length;
							const visualSet = new Set(cachedTriage.visualPages);
							const missingFromTriage: number[] = [];
							for (const pg of selected) {
								const pageEntry = cachedTriage.pages.find((p) => p.page === pg);
								if (pageEntry) {
									mdByPage.set(pg, {
										kind: pageEntry.classification,
										markdown: (cachedTriage.pageMarkdown[pg] ?? "").trim(),
										needsVision: visualSet.has(pg) || pageEntry.classification === "scanned_image" || pageEntry.classification === "annotated_handwriting",
									});
								} else {
									missingFromTriage.push(pg);
								}
							}
							if (missingFromTriage.length > 0) {
								opened = await openPdfBytes(Uint8Array.from(loaded.bytes), signal);
								const mdPages = await documentToMarkdown(opened.doc, missingFromTriage, signal);
								for (const p of mdPages) {
									const isImg = p.kind === "image-only";
									mdByPage.set(p.number, {
										kind: isImg ? "scanned_image" : p.kind === "text" && p.markdown.trim() ? "text" : "empty",
										markdown: p.kind === "text" ? p.markdown.trim() : "",
										needsVision: isImg,
									});
								}
							}
						} else {
							opened = await openPdfBytes(Uint8Array.from(loaded.bytes), signal);
							totalPages = opened.doc.numPages;
							if (totalPages === 0) {
								return failed("The PDF has no pages.", `PDF "${loaded.displayName}" has 0 pages.`);
							}
							const parsed = parsePageSpec(spec, totalPages);
							if (parsed.length === 0) {
								return textResult(
									`No valid pages matched "${spec}" for "${loaded.displayName}" (total pages: ${totalPages}).`,
									true,
								);
							}
							selected = parsed.slice(0, MAX_TEXT_PAGES_PER_CALL);
							truncatedSpec = parsed.length > selected.length;

							// Extract markdown + detect embedded images/scans ONLY for the requested pages.
							const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
							const mdPages = await documentToMarkdown(opened.doc, selected, signal);
							for (const p of mdPages) {
								const text = p.kind === "text" ? p.markdown.trim() : "";
								let isVisual = p.kind === "image-only";
								if (!isVisual && text.length < 40) {
									try {
										const pdfPage = await opened.doc.getPage(p.number);
										const ops = await pdfPage.getOperatorList();
										if (ops.fnArray.some((fn: number) => fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject)) {
											isVisual = true;
										}
									} catch { /* ignore operator scan error */ }
								}
								mdByPage.set(p.number, {
									kind: isVisual ? "scanned_image" : text ? "text" : "empty",
									markdown: text,
									needsVision: isVisual,
								});
							}
						}

						const visualRequested = selected.filter((pg) => {
							if (input?.renderVision === true) return true;
							const entry = mdByPage.get(pg);
							return Boolean(entry?.needsVision);
						});
						const remainingVisionSlots = Math.max(0, MAX_TOOL_VISION_IMAGES_PER_TURN - visionImagesUsed);
						const toRender = hooks.supportsVision
							? visualRequested.slice(0, Math.min(MAX_VISION_PAGES_PER_CALL, remainingVisionSlots))
							: [];

						const renderedImages: Array<{ page: number; data: string; mimeType: string }> = [];
						if (toRender.length > 0 && !opened) {
							opened = await openPdfBytes(Uint8Array.from(loaded.bytes), signal);
						}
						for (const pg of toRender) {
							signal?.throwIfAborted();
							try {
								const page = await opened!.doc.getPage(pg);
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
							const kind = info?.kind ?? "empty";
							const md = info?.markdown ?? "";
							const body =
								md.length > 0
									? md.slice(0, Math.max(0, charBudget))
									: kind === "empty"
										? "(empty page)"
										: kind === "unreadable"
											? "(unreadable page)"
											: "(no extractable text — see rendered image if available)";
							if (md.length > 0) {
								charBudget = Math.max(0, charBudget - body.length);
								textCharsUsed += body.length;
							}
							textChunks.push(`--- Page ${pg} (${kind}) ---\n${body}`);
						}

						const renderedPages = new Set(renderedImages.map((img) => img.page));
						const unreadablePages = selected.filter((pg) => {
							const kind = mdByPage.get(pg)?.kind;
							return (kind === "unreadable" || kind === "scanned_image" || kind === "annotated_handwriting") &&
								!mdByPage.get(pg)?.markdown && !renderedPages.has(pg);
						});
						hooks.onMaterialInspected?.({
							sourceId: loaded.source.sourceId,
							pagesRead: selected,
							visualsInspected: renderedImages.length,
							...(unreadablePages.length ? { unreadablePages } : {}),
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
						const reason = err instanceof Error ? err.message : String(err);
						return failed(reason, `Could not read pages of "${loaded.displayName}": ${reason}`);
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
						const spec = typeof input?.pages === "string" && input.pages.trim() && input?.offsetChars === undefined ? input.pages.trim() : "";
						if (spec) {
							// Numbered sections, as the study index and the session plan number them.
							const sections = await getDocumentSections(loaded);
							const parsed = parsePageSpec(spec, sections.length);
							if (!parsed.length) {
								return textResult(`No valid sections matched "${spec}" for "${loaded.displayName}" (total sections: ${sections.length}).`, true);
							}
							const selected = parsed.slice(0, MAX_TEXT_PAGES_PER_CALL);
							let budget = Math.min(remainingTextBudget, MAX_EXTRACT_CHARS_PER_CALL);
							const chunks = [`Document: ${loaded.displayName} (${sections.length} sections; showing section${selected.length === 1 ? "" : "s"} ${selected.join(", ")})`];
							if (parsed.length > selected.length) chunks.push(`Note: Limited to ${MAX_TEXT_PAGES_PER_CALL} sections per call. Call read_material_pages again for further sections.`);
							let chars = 0;
							for (const n of selected) {
								const section = sections[n - 1]!;
								const body = section.text.slice(0, Math.max(0, budget));
								budget = Math.max(0, budget - body.length);
								chars += body.length;
								const title = section.path.length ? " · " + section.path.join(" › ") : "";
								chunks.push(`--- Section ${n}${title} (chars ${section.start}–${section.start + section.text.length}) ---\n${body || "(text budget reached)"}` +
									(body.length < section.text.length ? `\n[Section truncated. Call read_material_pages with offsetChars=${section.start + body.length} to continue.]` : ""));
							}
							textCharsUsed += chars;
							const first = sections[selected[0]! - 1]!, last = sections[selected.at(-1)! - 1]!;
							hooks.onMaterialInspected?.({
								sourceId: loaded.source.sourceId, pagesRead: selected, visualsInspected: 0, charsRead: chars,
								offsetStart: first.start, offsetEnd: last.start + last.text.length,
								totalChars: (await getDocumentText(loaded)).length,
							});
							return textResult(chunks.join("\n\n"));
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
							charsRead: slice.length,
							offsetStart: offset,
							offsetEnd: end,
							totalChars: fullText.length,
						});
						return textResult(`${header}\n\n${slice || "(end of document)"}${footer}`);
					} catch (err) {
						const reason = err instanceof Error ? err.message : String(err);
						return failed(reason, `Could not read "${loaded.displayName}": ${reason}`);
					}
				}

				return failed("Unsupported file format.", `Unsupported material format for "${loaded.displayName}" (${loaded.mimeType}).`);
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
				const visualHints: string[] = [];
				for (const src of targets) {
					if (hits.length >= MAX_SEARCH_HITS) break;
					const loaded = loadSource(src);
					if ("error" in loaded) continue;

					if (loaded.mimeType === "application/pdf") {
						try {
							const triage = await getPdfTriage(loaded, signal);
							if (triage.visualPages.length > 0) {
								visualHints.push(`${loaded.displayName} (id: ${src.sourceId}): scanned/visual pages ${triage.visualPages.slice(0, 12).join(", ")}${triage.visualPages.length > 12 ? "…" : ""}`);
							}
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
							const sections = await getDocumentSections(loaded);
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
								const section = sections.length > 1 ? sectionAt(sections, idx) : undefined;
								const where = section ? ` · section ${section.number}${section.heading ? ` (${section.heading.slice(0, 80)})` : ""}` : "";
								hits.push(`- ${loaded.displayName} (id: ${src.sourceId})${where} · offset ${idx}: …${snippet}…`);
								from = idx + needle.length;
								fileHits++;
							}
						} catch {
							// Skip unreadable doc
						}
					}
				}

				const visualFooter = visualHints.length > 0
					? `\nNote: Text search cannot read scanned/image-only pages. Inspect visually via read_material_pages:\n${visualHints.map((v) => `- ${v}`).join("\n")}`
					: "";
				if (hits.length === 0) {
					return textResult(`No text matches for "${query}".${visualFooter || " (Scanned/image-only pages can be inspected visually via read_material_pages.)"}`);
				}
				return textResult(`Search results for "${query}" (${hits.length} hit${hits.length === 1 ? "" : "s"}):\n${hits.join("\n")}${visualFooter}`);
			},
		},
	};
}
