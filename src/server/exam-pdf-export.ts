/**
 * M5 Server-Side Clean A4 Exam PDF Export with Graceful Printable-HTML Fallback.
 *
 * Uses detected system Chrome/Chromium via puppeteer-core (zero bundled browser bloat).
 * When no Chromium executable is available (e.g. minimal Proxmox LXC), falls back cleanly
 * to printable A4 HTML (`renderExamPaperHtml(..., { showPrintToolbar: true })`).
 */

import { renderExamPaperHtml, type ExamPaperGridStyle, type MockExamSimulation } from "../core/index.ts";
import { loadInlineKatexCss, renderHtmlToPdfBuffer } from "./print-pdf.ts";

export interface ExamPaperExportResult {
	mode: "pdf" | "html_fallback";
	pdfBytes?: Buffer;
	html: string;
	fallbackReason?: string;
}

/** Test seam for deterministic unit testing without launching Chromium. */
export const examPdfRendererOverride: {
	current?: (html: string) => Promise<Buffer | null>;
} = {};

export async function exportExamPaper(
	sim: MockExamSimulation,
	options: { gridStyle?: ExamPaperGridStyle; compact?: boolean; forceHtml?: boolean } = {},
): Promise<ExamPaperExportResult> {
	const extraHeadCss = loadInlineKatexCss();
	const printableHtml = renderExamPaperHtml(sim, {
		gridStyle: options.gridStyle ?? "squared",
		compact: options.compact === true,
		showPrintToolbar: true,
		extraHeadCss,
	});
	if (options.forceHtml) {
		return {
			mode: "html_fallback",
			html: printableHtml,
			fallbackReason: "Printable HTML format requested.",
		};
	}

	const pdfHtml = renderExamPaperHtml(sim, {
		gridStyle: options.gridStyle ?? "squared",
		compact: options.compact === true,
		showPrintToolbar: false,
		extraHeadCss,
	});

	try {
		const pdfBytes = await (examPdfRendererOverride.current ?? renderHtmlToPdfBuffer)(pdfHtml);
		if (pdfBytes && pdfBytes.length > 0) {
			return { mode: "pdf", pdfBytes, html: printableHtml };
		}
		return {
			mode: "html_fallback",
			html: printableHtml,
			fallbackReason: "No Chrome/Chromium browser was found on this server. Use Print → Save as PDF instead.",
		};
	} catch (err) {
		return {
			mode: "html_fallback",
			html: printableHtml,
			fallbackReason:
				err instanceof Error
					? `PDF renderer unavailable (${err.message}). Use Print → Save as PDF instead.`
					: "PDF renderer unavailable. Use Print → Save as PDF instead.",
		};
	}
}
