import type { ImageContent } from "@earendil-works/pi-ai";
import { ATTACHMENT_IMAGE_MIME_TYPES, type AttachmentRef } from "../core/contracts/attachments.ts";
import { escapeHtmlText as escape, renderInlineMarkdownMathHtml } from "../core/exams-sim/markdown-math.ts";
import type { PracticeReportGroup, PracticeReportItem, PracticeReportSummary, PracticeReportView } from "../core/practice-report.ts";
import { readAttachmentBytes } from "./attachments.ts";
import { loadInlineKatexCss } from "./print-pdf.ts";

const groups: Record<PracticeReportGroup, string> = {
	independent: "Solved independently", assisted: "Solved with help", corrected: "Solved after correction",
	open: "Open", unsolved: "Unsolved", uncertain: "Unclear", excluded: "Excluded",
};

function summary(s: PracticeReportSummary) {
	const results = Object.entries(groups).map(([key, label]) =>
		`<li>${label}: <b>${s.counts[key as PracticeReportGroup]}</b></li>`).join("");
	return `<h2>${escape(s.title)}</h2>
		<p>${escape(s.createdAt)} · ${escape(s.subject)} · ${escape(s.topic)} · ${escape(s.difficulty || "Unknown difficulty")} · Tasks: ${s.total}</p>
		<ul>${results}</ul>
		${s.spanMs === null ? "" : `<p>Time span including breaks: ${Math.round(s.spanMs / 1000)} s</p>`}`;
}

function image({ mimeType, data }: ImageContent) {
	if (!ATTACHMENT_IMAGE_MIME_TYPES.some(type => type === mimeType) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
		return "<p>Image unavailable</p>";
	}
	return `<img alt="Submitted work" src="data:${mimeType};base64,${data}">`;
}

function attachment(ref: AttachmentRef, missing?: string[]) {
	const name = escape(ref.filename);
	try {
		const file = missing?.includes(ref.id) ? null : readAttachmentBytes(ref.id);
		if (file && file.meta.mimeType === ref.mimeType && file.bytes.length === ref.sizeBytes) {
			return ref.kind === "image"
				? `<p>${name}</p>` + image({ type: "image", mimeType: ref.mimeType, data: file.bytes.toString("base64") })
				: `<p>${name} · available</p>`;
		}
	} catch {
		// A historical file may have disappeared since the report was opened.
	}
	return `<p>${name} · unavailable</p>`;
}

function text(value: string) {
	return `<div class="text">${renderInlineMarkdownMathHtml(value)}</div>`;
}

function task(item: PracticeReportItem) {
	const status = item.status === "concluded" ? "" : ` · ${item.status}`;
	return `<article><h2>Task ${item.index} · ${groups[item.group]}${status}</h2>
		${text(item.statement)}
		${item.choices ? `<ol>${item.choices.map(c => `<li>${text(c)}</li>`).join("")}</ol>` : ""}
		${item.answers.map((answer, i) => `<h3>Submission ${i + 1}</h3>
			${text(answer.text)}${answer.images.map(image).join("")}${answer.attachments.map(ref => attachment(ref, answer.missingAttachmentIds)).join("")}`).join("") || "<p>No submission recorded.</p>"}
		${item.help.map(h => `<h3>${escape(h.label)}</h3>${text(h.text)}${h.images.map(image).join("")}`).join("")}
		${item.assisted ? "<p>Help received</p>" : ""}
		${item.verdict ? "<h3>Feedback</h3>" + text(item.verdict) : ""}
		${item.adjusted ? "<p>Assessment revised without a new submission</p>" : ""}
		${item.missClass ? `<p>Error type: ${escape(item.missClass)}</p>` : ""}
		${item.activeMs === null ? "" : `<p>Active time: ${Math.round(item.activeMs / 1000)} s</p>`}
		${item.status === "concluded" && item.solution ? "<h3>Solution</h3>" + text(item.solution) : ""}
	</article>`;
}

export function renderPracticeReportHtml({ report, comparison, review }: PracticeReportView, includeNote: boolean): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">
	<title>Practice report</title><style>
	${loadInlineKatexCss() ?? ""}
	@page { size: A4; margin: 14mm 15mm 16mm }
	body { margin: auto; max-width: 180mm; color: #172433; font: 11pt/1.5 system-ui,sans-serif; overflow-wrap: anywhere }
	h1,h2,h3 { line-height: 1.25; break-after: avoid; margin-bottom: 0.4em }
	h2 { font-size: 15pt } h3 { font-size: 12pt; color: #225850 }
	article, section { border-top: 1px solid #aac3bf; margin-top: 6mm }
	ul { columns: 2; padding-left: 1.4em }
	li { break-inside: avoid }
	.text { white-space: pre-wrap }
	img { display: block; width: 100%; max-height: 250mm; object-fit: contain; break-inside: avoid }
	.katex-display > .katex, .katex-display > .katex > .katex-html { white-space: normal }
	.katex .base { max-width: 100% }
	@media screen { body { padding: 1rem } }
	@media print { aside { display: none } }
	</style></head><body>
	<aside>Print view · Use Print to save as PDF.</aside>
	<h1>Practice report</h1>${summary(report)}
	${report.strengths.length ? `<p>Strengths: ${escape(report.strengths.join(", "))}</p>` : ""}
	${report.difficulties.length ? `<p>Recurring difficulties: ${report.difficulties.map(d => `${escape(d.missClass)} (${d.count})`).join(", ")}</p>` : ""}
	${comparison ? `<section><h2>Comparison</h2>${summary(comparison)}</section>` : ""}
	${includeNote === true && review.note ? `<section><h2>Personal note</h2><div class="text">${escape(review.note)}</div></section>` : ""}
	${report.items.map(task).join("")}</body></html>`;
}
