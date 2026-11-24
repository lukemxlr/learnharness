/**
 * M5 Clean A4 Exam Paper HTML Generator (Zone-3 pure, browser-safe).
 *
 * Used both for server-side PDF rendering (via puppeteer-core / Chromium)
 * AND as the clean printable HTML fallback (`?format=html`) on minimal LXC
 * servers where Chromium is not installed.
 *
 * SECURITY / SPOILER LAW: NEVER renders `hiddenRubric` or `modelSolution`.
 */

import type { ExamPaperGridStyle, MockExamSimulation } from "../contracts/exam-sim.ts";
import { escapeHtmlText, renderInlineMarkdownMathHtml, renderMarkdownMathHtml } from "./markdown-math.ts";

function escapeHtml(text: string): string {
	return escapeHtmlText(text);
}

function formatParagraphs(text: string): string {
	return renderMarkdownMathHtml(text);
}

function gridCssForStyle(style: ExamPaperGridStyle): string {
	if (style === "squared") {
		return `
			background-image:
				linear-gradient(to right, rgba(120, 130, 145, 0.22) 1px, transparent 1px),
				linear-gradient(to bottom, rgba(120, 130, 145, 0.22) 1px, transparent 1px);
			background-size: 5mm 5mm;
		`;
	}
	if (style === "lined") {
		return `
			background-image: linear-gradient(to bottom, transparent 7.6mm, rgba(120, 130, 145, 0.28) 7.6mm, rgba(120, 130, 145, 0.28) 8mm);
			background-size: 100% 8mm;
		`;
	}
	return "background: #ffffff;";
}

export interface ExamPaperHtmlOptions {
	gridStyle?: ExamPaperGridStyle;
	compact?: boolean;
	showPrintToolbar?: boolean;
	/** Optional inlined KaTeX stylesheet injected by server-side export for crisp offline PDF/Print math rendering. */
	extraHeadCss?: string;
}

export function renderExamPaperHtml(
	sim: MockExamSimulation,
	options: ExamPaperHtmlOptions = {},
): string {
	const gridStyle: ExamPaperGridStyle = options.gridStyle ?? "squared";
	const compact = options.compact === true;
	const showPrintToolbar = options.showPrintToolbar === true;
	const totalPoints = sim.tasks.reduce((sum, t) => sum + t.maxPoints, 0);
	const aidsText =
		sim.permittedAids.length > 0
			? sim.permittedAids.join(", ")
			: "No additional aids specified";
	const durationLabel =
		sim.durationMinutes !== null ? `${sim.durationMinutes} minutes` : "Untimed practice";

	const tasksHtml = sim.tasks
		.map((task) => {
			const minBoxMm = compact
				? 48
				: Math.max(80, Math.min(185, Math.round(task.maxPoints * 12)));
			return `
		<section class="task${compact ? " task-compact" : ""}">
			<div class="task-header">
				<div>
					<span class="task-num">Task ${task.number}</span>
					<h2 class="task-title">${renderInlineMarkdownMathHtml(task.title)}</h2>
				</div>
				<div class="task-meta">
					<span class="points-pill">${task.maxPoints} pts</span>
					<span class="time-hint">~${task.estimatedMinutes} min</span>
				</div>
			</div>
			<div class="task-prompt">${formatParagraphs(task.prompt)}</div>
			<div class="answer-box" style="min-height: ${minBoxMm}mm;">
				<div class="answer-tag">Work &amp; Answer — Task ${task.number}</div>
			</div>
		</section>`;
		})
		.join("\n");

	const toolbar = showPrintToolbar
		? `
		<div class="print-toolbar no-print">
			<div>
				<strong>Printable Exam Sheet</strong>
				<span>Use your browser's Print → Save as PDF (A4) to import into GoodNotes.</span>
			</div>
			<button type="button" onclick="window.print()">Print / Save as PDF</button>
		</div>`
		: "";

	return `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1" />
	<title>${escapeHtml(sim.title)} — Practice Exam</title>
	<style>
		@page {
			size: A4 portrait;
			margin: 14mm 15mm 16mm 15mm;
		}
		* { box-sizing: border-box; }
		body {
			margin: 0;
			padding: ${showPrintToolbar ? "16px" : "0"};
			font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
			color: #14171c;
			background: ${showPrintToolbar ? "#f3f4f6" : "#ffffff"};
			font-size: 11pt;
			line-height: 1.5;
			-webkit-print-color-adjust: exact;
			print-color-adjust: exact;
		}
		.sheet {
			background: #ffffff;
			max-width: 210mm;
			margin: 0 auto;
			padding: ${showPrintToolbar ? "14mm 15mm" : "0"};
			${showPrintToolbar ? "box-shadow: 0 2px 16px rgba(0,0,0,0.08); border-radius: 6px;" : ""}
		}
		.print-toolbar {
			max-width: 210mm;
			margin: 0 auto 14px auto;
			padding: 12px 16px;
			border-radius: 8px;
			background: #18181b;
			color: #f4f4f5;
			display: flex;
			align-items: center;
			justify-content: space-between;
			gap: 12px;
			font-size: 13px;
		}
		.print-toolbar span { display: block; color: #a1a1aa; font-size: 12px; margin-top: 2px; }
		.print-toolbar button {
			background: #ffffff;
			color: #18181b;
			border: 0;
			border-radius: 6px;
			padding: 8px 14px;
			font-weight: 600;
			cursor: pointer;
		}
		.exam-header {
			border-bottom: 1.5pt solid #1f2937;
			padding-bottom: 10px;
			margin-bottom: 14px;
		}
		.exam-kicker {
			font-size: 9pt;
			text-transform: uppercase;
			letter-spacing: 0.08em;
			color: #4b5563;
			margin-bottom: 4px;
		}
		.exam-title {
			font-size: 18pt;
			margin: 0 0 8px 0;
			line-height: 1.2;
		}
		.exam-meta-grid {
			display: grid;
			grid-template-columns: repeat(3, minmax(0, 1fr));
			gap: 8px;
			font-size: 9.5pt;
			color: #374151;
			margin-top: 8px;
		}
		.meta-box {
			border: 0.75pt solid #d1d5db;
			border-radius: 4px;
			padding: 6px 8px;
		}
		.meta-label {
			display: block;
			font-size: 8pt;
			text-transform: uppercase;
			letter-spacing: 0.06em;
			color: #6b7280;
		}
		.instructions {
			margin: 10px 0 18px 0;
			padding: 9px 12px;
			background: #f9fafb;
			border: 0.75pt solid #e5e7eb;
			border-radius: 4px;
			font-size: 10pt;
			color: #374151;
		}
		.task {
			margin-bottom: 16px;
			page-break-inside: avoid;
			break-inside: avoid;
		}
		.task + .task {
			padding-top: 8px;
		}
		.task-header {
			display: flex;
			justify-content: space-between;
			align-items: baseline;
			gap: 12px;
			border-bottom: 0.75pt solid #d1d5db;
			padding-bottom: 4px;
			margin-bottom: 8px;
		}
		.task-num {
			font-size: 9pt;
			font-weight: 700;
			text-transform: uppercase;
			letter-spacing: 0.06em;
			color: #4b5563;
			margin-right: 8px;
		}
		.task-title {
			display: inline;
			font-size: 12.5pt;
			margin: 0;
		}
		.task-meta {
			white-space: nowrap;
			font-size: 9.5pt;
			color: #374151;
		}
		.points-pill {
			font-weight: 700;
			border: 0.75pt solid #9ca3af;
			border-radius: 999px;
			padding: 1px 8px;
			margin-right: 6px;
		}
		.time-hint { color: #6b7280; font-size: 9pt; }
		.task-prompt p { margin: 0 0 8px 0; }
		.task-prompt .lh-math-block { margin: 8px 0; text-align: center; overflow-x: auto; }
		.task-prompt .lh-md-h { font-size: 11pt; font-weight: 700; margin: 10px 0 4px 0; }
		.task-prompt .lh-md-list { margin: 4px 0 8px 20px; padding: 0; }
		.task-prompt .lh-md-list li { margin: 2px 0; }
		.task-prompt .lh-md-quote { margin: 6px 0; padding: 4px 10px; border-left: 2pt solid #9ca3af; color: #374151; }
		.task-prompt .lh-inline-code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 9.5pt; background: #f3f4f6; padding: 1px 4px; border-radius: 3px; }
		.task-prompt .lh-code-block { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 9pt; background: #f8fafc; border: 0.75pt solid #d1d5db; border-radius: 4px; padding: 8px 10px; overflow-x: auto; white-space: pre-wrap; margin: 8px 0; }
		.task-prompt .lh-md-table { width: 100%; border-collapse: collapse; margin: 8px 0; font-size: 9.5pt; }
		.task-prompt .lh-md-table th, .task-prompt .lh-md-table td { border: 0.75pt solid #cbd5e1; padding: 4px 8px; text-align: left; }
		.task-prompt .lh-md-table th { background: #f3f4f6; font-weight: 600; }
		.katex-mathml { position: absolute; clip: rect(1px, 1px, 1px, 1px); padding: 0; border: 0; height: 1px; width: 1px; overflow: hidden; }
		.answer-box {
			position: relative;
			margin-top: 8px;
			border: 0.85pt solid #cbd5e1;
			border-radius: 4px;
			padding: 6px 8px;
			${gridCssForStyle(gridStyle)}
		}
		.answer-tag {
			font-size: 8pt;
			color: #94a3b8;
			text-transform: uppercase;
			letter-spacing: 0.05em;
			background: rgba(255, 255, 255, 0.85);
			display: inline-block;
			padding: 1px 4px;
			border-radius: 2px;
		}
		.footer-note {
			margin-top: 18px;
			padding-top: 8px;
			border-top: 0.75pt solid #e5e7eb;
			font-size: 8.5pt;
			color: #6b7280;
			display: flex;
			justify-content: space-between;
		}
		@media print {
			body { background: #ffffff; padding: 0; }
			.sheet { box-shadow: none; padding: 0; max-width: none; }
			.no-print { display: none !important; }
		}
	</style>
	${options.extraHeadCss ? `<style>${options.extraHeadCss}</style>` : ""}
</head>
<body>
	${toolbar}
	<main class="sheet">
		<header class="exam-header">
			<div class="exam-kicker">LearnHarness Practice Exam · ${escapeHtml(sim.subject)}</div>
			<h1 class="exam-title">${escapeHtml(sim.title)}</h1>
			<div class="exam-meta-grid">
				<div class="meta-box"><span class="meta-label">Time Allowance</span>${escapeHtml(durationLabel)}</div>
				<div class="meta-box"><span class="meta-label">Total Points</span>${totalPoints} points (${sim.tasks.length} tasks)</div>
				<div class="meta-box"><span class="meta-label">Permitted Aids</span>${escapeHtml(aidsText)}</div>
			</div>
		</header>
		${sim.instructions ? `<div class="instructions"><strong>Instructions:</strong> ${formatParagraphs(sim.instructions)}</div>` : ""}
		${tasksHtml}
		<footer class="footer-note">
			<span>Exam ID: ${escapeHtml(sim.id)}</span>
			<span>Write clearly — re-upload your annotated PDF in LearnHarness for step-by-step review.</span>
		</footer>
	</main>
</body>
</html>`;
}
