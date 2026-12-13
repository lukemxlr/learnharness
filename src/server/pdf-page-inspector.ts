/**
 * Per-Page PDF Inspector & Chunked Vision Renderer (Wave 0 — M3 Scope Architect & M5 GoodNotes).
 *
 * Fixes the document-level text short-circuit in attachment-delivery.ts:
 * every page is classified individually (`text | scanned_image | annotated_handwriting | empty | unreadable`)
 * so mixed PDFs (typed lecture slides with scanned diagrams, or GoodNotes exports containing
 * printed exam text + Apple Pencil ink paths/annotations) are rendered accurately for Vision models
 * and report honest page-by-page coverage to the UI.
 */

import * as fs from "node:fs";
import type { PdfPageClassification, PdfPageCoverageEntry } from "../core/contracts/goals.ts";
import { openPdfBytes } from "../agent/subagents/pdf-ops.ts";
import { documentToMarkdown } from "../agent/subagents/pdf-markdown.ts";
import { renderOpenPdfPage } from "../agent/subagents/headless.ts";

export const MAX_INSPECT_PDF_PAGES = 200;
export const DEFAULT_MAX_VISION_RENDER_PAGES = 24;

export interface RenderedVisionPage {
	page: number;
	mimeType: "image/png";
	/** Base64-encoded PNG bytes (without data URL prefix). */
	data: string;
}

export interface InspectedPdfDocument {
	pageCount: number;
	pages: PdfPageCoverageEntry[];
	/** Extracted markdown keyed by 1-indexed page number. */
	pageMarkdown: Record<number, string>;
	/** Combined text markdown across text-bearing pages, `--- Page N ---` headed. */
	combinedMarkdown: string;
	/** Rendered PNG pages for Vision analysis (scanned, annotated/handwritten, math-heavy, or forced). */
	renderedPages: RenderedVisionPage[];
	visualPages: number[];
	summary: {
		textPages: number;
		scannedPages: number;
		annotatedPages: number;
		emptyPages: number;
		unreadablePages: number;
	};
	warnings: string[];
}

export interface InspectPdfOptions {
	maxPages?: number;
	maxRenderPages?: number;
	dpi?: number;
	fitLongSide?: number;
	/** When true (e.g. GoodNotes solved exam upload), render every non-empty page for Vision even if text exists. */
	renderAllNonEmpty?: boolean;
	/** Explicit subset of 1-indexed pages to render for Vision (overrides automatic selection). */
	renderPages?: number[];
	/** Skip rendering PNGs (fast triage / coverage manifest only). */
	renderVision?: boolean;
	signal?: AbortSignal;
}

export interface PageSignals {
	page: number;
	textLength: number;
	imageCount: number;
	annotationCount: number;
	inkStrokeCount: number;
	mathDensity: number;
	unreadable?: boolean;
}

/** Pure per-page classifier (exported for unit tests). */
export function classifyPdfPage(signals: PageSignals): PdfPageClassification {
	if (signals.unreadable) return "unreadable";
	const hasMeaningfulText = signals.textLength >= 40;
	const hasInkOrAnnotations = signals.annotationCount > 0 || signals.inkStrokeCount >= 40;

	if (hasInkOrAnnotations && (hasMeaningfulText || signals.imageCount > 0 || signals.inkStrokeCount >= 15)) {
		return "annotated_handwriting";
	}
	if (!hasMeaningfulText && (signals.imageCount > 0 || signals.inkStrokeCount >= 15)) {
		return "scanned_image";
	}
	if (hasMeaningfulText) {
		return "text";
	}
	return "empty";
}

function computeMathDensity(text: string): number {
	if (!text.length) return 0;
	let mathChars = 0;
	for (const c of text) {
		const code = c.codePointAt(0)!;
		if (
			(code >= 0x2200 && code <= 0x22ff) ||
			(code >= 0x2100 && code <= 0x214f) ||
			(code >= 0x2190 && code <= 0x21ff) ||
			(code >= 0x27c0 && code <= 0x27ef) ||
			(code >= 0x2980 && code <= 0x29ff) ||
			(code >= 0x2a00 && code <= 0x2aff) ||
			(code >= 0x0370 && code <= 0x03ff) ||
			(code >= 0x1d400 && code <= 0x1d7ff) ||
			"∫∑∏√∂∇∞≈≠≤≥±×÷∈∉⊂⊃∪∩∧∨¬∀∃∅".includes(c)
		) {
			mathChars++;
		}
	}
	return Math.round((mathChars / text.length) * 10000) / 10000;
}

function itemsToRawText(items: unknown[]): string {
	let out = "";
	for (const it of items) {
		if (it && typeof it === "object" && "str" in (it as Record<string, unknown>)) {
			const str = (it as { str?: unknown }).str;
			if (typeof str === "string") out += str;
		}
	}
	return out;
}

const NON_INK_ANNOTATION_SUBTYPES = new Set(["Link", "Widget", "Popup"]);

export async function inspectPdfBytes(
	bytes: Uint8Array,
	options: InspectPdfOptions = {},
): Promise<InspectedPdfDocument> {
	const maxPages = options.maxPages ?? MAX_INSPECT_PDF_PAGES;
	const maxRenderPages = options.maxRenderPages ?? DEFAULT_MAX_VISION_RENDER_PAGES;
	const dpi = options.dpi ?? 150;
	const fitLongSide = options.fitLongSide ?? 1600;
	const renderVision = options.renderVision ?? true;
	const warnings: string[] = [];

	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	let opened: Awaited<ReturnType<typeof openPdfBytes>> | undefined;
	try {
		opened = await openPdfBytes(bytes, options.signal);
	} catch (err) {
		const detail = err instanceof Error ? err.message : String(err);
		return {
			pageCount: 0,
			pages: [],
			pageMarkdown: {},
			combinedMarkdown: "",
			renderedPages: [],
			visualPages: [],
			summary: {
				textPages: 0,
				scannedPages: 0,
				annotatedPages: 0,
				emptyPages: 0,
				unreadablePages: 1,
			},
			warnings: [`Could not open PDF (${detail}). File may be encrypted or corrupted.`],
		};
	}

	try {
		const doc = opened.doc;
		const totalPages = doc.numPages;
		const inspectCount = Math.min(totalPages, maxPages);
		if (totalPages > maxPages) {
			warnings.push(`PDF has ${totalPages} pages; inspected the first ${maxPages} pages.`);
		}

		const inspectedNumbers = Array.from({ length: inspectCount }, (_, i) => i + 1);
		let markdownByPage = new Map<number, string>();
		try {
			const mdPages = await documentToMarkdown(doc, inspectedNumbers, options.signal);
			for (const p of mdPages) {
				if (p.kind === "text" && p.markdown.trim()) {
					markdownByPage.set(p.number, p.markdown.trim());
				}
			}
		} catch {
			markdownByPage = new Map();
		}

		const pages: PdfPageCoverageEntry[] = [];
		const pageMarkdown: Record<number, string> = {};
		const visionCandidates: number[] = [];

		for (let i = 1; i <= inspectCount; i++) {
			options.signal?.throwIfAborted();
			try {
				const page = await doc.getPage(i);
				let rawText = markdownByPage.get(i) ?? "";
				if (!rawText) {
					const content = await page.getTextContent();
					rawText = itemsToRawText(content.items as unknown[]).trim();
				}
				const md = markdownByPage.get(i) ?? rawText;
				if (md.length > 0) pageMarkdown[i] = md;

				const ops = await page.getOperatorList();
				let imageCount = 0;
				let inkStrokeCount = 0;
				for (const fn of ops.fnArray) {
					if (fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject) {
						imageCount++;
					} else if (
						fn === pdfjs.OPS.stroke ||
						fn === pdfjs.OPS.closeStroke ||
						fn === pdfjs.OPS.fill ||
						fn === pdfjs.OPS.eoFill
					) {
						inkStrokeCount++;
					}
				}

				let annotationCount = 0;
				try {
					const annots = (await page.getAnnotations()) as Array<{ subtype?: string }>;
					for (const annot of annots) {
						if (annot && typeof annot.subtype === "string" && !NON_INK_ANNOTATION_SUBTYPES.has(annot.subtype)) {
							annotationCount++;
						}
					}
				} catch {
					/* ignore annotation read failure */
				}

				const mathDensity = computeMathDensity(rawText);
				const classification = classifyPdfPage({
					page: i,
					textLength: rawText.length,
					imageCount,
					annotationCount,
					inkStrokeCount,
					mathDensity,
				});

				pages.push({
					page: i,
					classification,
					textLength: rawText.length,
					imageCount,
					annotationCount,
					mathDensity,
				});

				const needsVision =
					classification === "scanned_image" ||
					classification === "annotated_handwriting" ||
					mathDensity >= 0.08 ||
					(options.renderAllNonEmpty === true && classification !== "empty");
				if (needsVision) {
					visionCandidates.push(i);
				}
			} catch {
				pages.push({
					page: i,
					classification: "unreadable",
					textLength: 0,
					imageCount: 0,
					annotationCount: 0,
					mathDensity: 0,
				});
				warnings.push(`Page ${i} could not be parsed and was marked unreadable.`);
			}
		}

		const renderedPages: RenderedVisionPage[] = [];
		if (renderVision) {
			const requested = options.renderPages
				? options.renderPages.filter((n) => n >= 1 && n <= inspectCount)
				: visionCandidates;
			const toRender = requested.slice(0, maxRenderPages);
			if (requested.length > maxRenderPages) {
				warnings.push(
					`${requested.length} pages require visual inspection; rendered the first ${maxRenderPages} pages for Vision analysis.`,
				);
			}
			for (const pageNo of toRender) {
				options.signal?.throwIfAborted();
				try {
					const page = await doc.getPage(pageNo);
					const png = await renderOpenPdfPage(page, { dpi, fitLongSide }, options.signal);
					renderedPages.push({
						page: pageNo,
						mimeType: "image/png",
						data: png.toString("base64"),
					});
					const entry = pages.find((p) => p.page === pageNo);
					if (entry) entry.renderedForVision = true;
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					warnings.push(`Page ${pageNo} could not be rendered to PNG (${msg}).`);
				}
			}
		}

		const summary = {
			textPages: pages.filter((p) => p.classification === "text").length,
			scannedPages: pages.filter((p) => p.classification === "scanned_image").length,
			annotatedPages: pages.filter((p) => p.classification === "annotated_handwriting").length,
			emptyPages: pages.filter((p) => p.classification === "empty").length,
			unreadablePages: pages.filter((p) => p.classification === "unreadable").length,
		};

		const combinedMarkdown = Object.entries(pageMarkdown)
			.sort(([a], [b]) => Number(a) - Number(b))
			.map(([pg, text]) => `--- Page ${pg} ---\n${text}`)
			.join("\n\n");

		return {
			pageCount: totalPages,
			pages,
			pageMarkdown,
			combinedMarkdown,
			renderedPages,
			visualPages: visionCandidates,
			summary,
			warnings,
		};
	} finally {
		await opened.task.destroy().catch(() => {});
	}
}

export async function renderPdfPagesFromBytes(
	bytes: Uint8Array,
	pageNumbers: readonly number[],
	options: { dpi?: number; fitLongSide?: number; signal?: AbortSignal } = {},
): Promise<{ renderedPages: RenderedVisionPage[]; warnings: string[] }> {
	const dpi = options.dpi ?? 150;
	const fitLongSide = options.fitLongSide ?? 1600;
	const uniquePages = Array.from(new Set(pageNumbers.filter((n) => Number.isInteger(n) && n >= 1))).sort((a, b) => a - b);
	if (uniquePages.length === 0) return { renderedPages: [], warnings: [] };

	const opened = await openPdfBytes(bytes, options.signal);
	const renderedPages: RenderedVisionPage[] = [];
	const warnings: string[] = [];
	try {
		for (const pageNo of uniquePages) {
			if (pageNo > opened.doc.numPages) continue;
			options.signal?.throwIfAborted();
			try {
				const page = await opened.doc.getPage(pageNo);
				const png = await renderOpenPdfPage(page, { dpi, fitLongSide }, options.signal);
				renderedPages.push({
					page: pageNo,
					mimeType: "image/png",
					data: png.toString("base64"),
				});
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				warnings.push(`Page ${pageNo} could not be rendered to PNG (${msg}).`);
			}
		}
		return { renderedPages, warnings };
	} finally {
		await opened.task.destroy().catch(() => {});
	}
}

export async function inspectPdfFile(
	filePath: string,
	options: InspectPdfOptions = {},
): Promise<InspectedPdfDocument> {
	const bytes = new Uint8Array(fs.readFileSync(filePath));
	return inspectPdfBytes(bytes, options);
}
