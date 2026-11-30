/**
 * M5 Safe Markdown + KaTeX Math HTML Renderer (Zone-3 pure, browser-safe).
 *
 * Shared by:
 * - Clean A4 Exam Paper HTML & PDF Export (`paper-html.ts`)
 * - Exam Runner prompt & live Markdown/LaTeX answer preview (`exam-runner.tsx`)
 * - Practice Exam Results view (`exam-results-view.tsx`)
 *
 * Security: Escapes all raw HTML before formatting; KaTeX runs with `trust: false`
 * and `throwOnError: false` so malformed LaTeX degrades gracefully without throwing.
 */

import katex from "katex";

export function escapeHtmlText(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function renderTex(expr: string, displayMode: boolean): string {
	try {
		return katex.renderToString(expr.trim(), {
			displayMode,
			throwOnError: false,
			strict: "ignore",
			trust: false,
			output: "htmlAndMathml",
		});
	} catch {
		return `<code>${escapeHtmlText(expr)}</code>`;
	}
}

interface TokenStore {
	items: string[];
	put(html: string): string;
	restore(text: string): string;
}

function createTokenStore(): TokenStore {
	const items: string[] = [];
	return {
		items,
		put(html: string) {
			const idx = items.length;
			items.push(html);
			return `\uE000LHTOK${idx}\uE001`;
		},
		restore(text: string) {
			return text.replace(/\uE000LHTOK(\d+)\uE001/g, (_m, idx) => items[Number(idx)] ?? "");
		},
	};
}

/** Extract math spans (`$$...$$`, `\[...\]`, `\(...\)`, `$...$`) and inline code into tokens, escaping everything else. */
function formatInlineWithMath(raw: string, store: TokenStore): string {
	// 1. Protect inline code spans first so `$` inside code is untouched
	let work = raw.replace(/`([^`\n]+)`/g, (_m, code: string) =>
		store.put(`<code class="lh-inline-code">${escapeHtmlText(code)}</code>`),
	);

	// 2. Display math: $$...$$ and \[...\]
	work = work.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr: string) =>
		store.put(`<div class="lh-math-block">${renderTex(expr, true)}</div>`),
	);
	work = work.replace(/\\\[([\s\S]+?)\\\]/g, (_m, expr: string) =>
		store.put(`<div class="lh-math-block">${renderTex(expr, true)}</div>`),
	);

	// 3. Inline math: \(...\) and $...$ (avoid currency like "$5 and $10" by disallowing space after opening/before closing $)
	work = work.replace(/\\\(([\s\S]+?)\\\)/g, (_m, expr: string) => store.put(renderTex(expr, false)));
	work = work.replace(
		/(?<!\\)\$(?!\s)((?:\\\$|[^$\n])+?)(?<!\s)\$/g,
		(match, expr: string) => {
			// Skip pure currency numbers like "$12" or "$12.50" when no math operators are present
			if (/^\d+(?:[.,]\d+)?$/.test(expr.trim())) return match;
			return store.put(renderTex(expr, false));
		},
	);

	// 4. Escape all remaining raw HTML so untrusted text can never inject tags
	let escaped = escapeHtmlText(work);

	// 5. Safe inline Markdown emphasis (**bold**, __bold__, *italic*)
	escaped = escaped.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
	escaped = escaped.replace(/__([^_\n]+?)__/g, "<strong>$1</strong>");
	escaped = escaped.replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, "<em>$1</em>");

	return store.restore(escaped);
}

/**
 * Lightly wrap common bare TeX math fragments inside recognized handwritten work
 * (e.g. `e^{2x}`, `]_0^1`, `\frac{1}{2}`, `\int_0^1`) when the OCR/grader omitted `$...$` delimiters,
 * while preserving already-delimited math untouched.
 */
export function normalizeBareMathText(input: string): string {
	if (!input) return "";
	// Split on already-delimited math ($...$, $$...$$, \(...\), \[...\]) so we only touch plain segments.
	const parts = input.split(/(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(?<!\\)\$(?!\s)(?:\\\$|[^$\n])+?(?<!\s)\$)/g);
	return parts
		.map((part, idx) => {
			if (idx % 2 === 1) return part; // already delimited math
			const store = createTokenStore();
			let s = part;
			// 1. Wrap bracketed evaluation bounds like `[1/2 x e^{2x} - 1/4 e^{2x}]_0^1`
			s = s.replace(
				/\[([^\[\]\n]{2,80})\]_([0-9a-zA-Z{}-]+)\^([0-9a-zA-Z{}-]+)/g,
				(_m, inner: string, lo: string, hi: string) =>
					store.put(`$\\left[${inner}\\right]_{${lo.replace(/^\{|\}$/g, "")}}^{${hi.replace(/^\{|\}$/g, "")}}$`),
			);
			// 2. Wrap absolute-value ratio/math expressions containing subscripts/superscripts like `|a_{n+1}/a_n|`
			s = s.replace(
				/\|([a-zA-Z0-9_^{}+\-*/() ]{2,40}(?:_|\^)[a-zA-Z0-9_^{}+\-*/() ]{1,40})\|/g,
				(_m, inner: string) => store.put(`$\\left|${inner}\\right|$`),
			);
			// 3. Wrap standalone bare LaTeX commands (\frac{...}{...}, \int..., \sum..., \sqrt{...}, \lim...)
			s = s.replace(
				/(\\(?:frac\{[^{}]+\}\{[^{}]+\}|sqrt\{[^{}]+\}|int(?:_\{?[^{}\s]+\}?)?(?:\^\{?[^{}\s]+\}?)?|sum(?:_\{?[^{}\s]+\}?)?(?:\^\{?[^{}\s]+\}?)?|lim(?:_\{?[^{}\s]+\}?)?))/g,
				(_m, expr: string) => store.put(`$${expr}$`),
			);
			// 4. Wrap parenthesized powers with optional `/ sqrt(...)` like `(-1)^n / sqrt(n)` or `(-1)^n`
			s = s.replace(
				/(\([^()\n]{1,20}\)\^(?:\{[^{}]+\}|[a-zA-Z0-9]))(?:\s*\/\s*sqrt\(([a-zA-Z0-9+\- ]{1,12})\))?/g,
				(_m, expr: string, rad?: string) =>
					rad ? store.put(`$\\frac{${expr}}{\\sqrt{${rad}}}$`) : store.put(`$${expr}$`),
			);
			// 5. Wrap standalone `sqrt(x)` outside already-tokenized math
			s = s.replace(/\bsqrt\(([a-zA-Z0-9+\- ]{1,12})\)/g, (_m, rad: string) => store.put(`$\\sqrt{${rad}}$`));
			// 6. Wrap bare braced OR single-char exponents/subscripts like `e^{2x}`, `a_{n+1}`, `a_n`, `x^2`
			s = s.replace(
				/(?<![a-zA-Z0-9_])([a-zA-Z](?:(?:\^\{[^{}]+\}|_\{[^{}]+\}|\^[a-zA-Z0-9]|_[a-zA-Z0-9])+))(?![a-zA-Z0-9_])/g,
				(_m, expr: string) => store.put(`$${expr}$`),
			);
			return store.restore(s);
		})
		.join("");
}

/** Render inline-only Markdown + KaTeX math (suitable for task titles & single-line headings). */
export function renderInlineMarkdownMathHtml(input: string): string {
	if (!input) return "";
	const store = createTokenStore();
	return formatInlineWithMath(input, store);
}

function isTableSeparatorLine(line: string): boolean {
	const trimmed = line.trim();
	if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
	return /^\|?[\s:|-]+\|?$/.test(trimmed);
}

function splitTableRow(line: string): string[] {
	return line
		.trim()
		.replace(/^\|/, "")
		.replace(/\|$/, "")
		.split("|")
		.map((cell) => cell.trim());
}

/** Render full block Markdown (headings, lists, tables, code blocks, blockquotes, paragraphs) + KaTeX math. */
export function renderMarkdownMathHtml(input: string): string {
	if (!input || !input.trim()) return "";
	const blockStore = createTokenStore();

	// 1. Extract fenced code blocks before line-based Markdown parsing
	let normalized = input.replace(/\r\n/g, "\n");
	normalized = normalized.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_m, lang: string, code: string) => {
		const langAttr = lang ? ` data-lang="${escapeHtmlText(lang)}"` : "";
		return `\n\n${blockStore.put(`<pre class="lh-code-block"${langAttr}><code>${escapeHtmlText(code.replace(/\n$/, ""))}</code></pre>`)}\n\n`;
	});

	// 2. Extract multi-line display math blocks (`$$ ... $$` or `\[ ... \]`) so inner newlines stay intact
	normalized = normalized.replace(/(?:^|\n)\$\$\s*\n([\s\S]*?)\n\$\$(?=\n|$)/g, (_m, expr: string) =>
		`\n\n${blockStore.put(`<div class="lh-math-block">${renderTex(expr, true)}</div>`)}\n\n`,
	);
	normalized = normalized.replace(/(?:^|\n)\\\[\s*\n([\s\S]*?)\n\\\](?=\n|$)/g, (_m, expr: string) =>
		`\n\n${blockStore.put(`<div class="lh-math-block">${renderTex(expr, true)}</div>`)}\n\n`,
	);

	const lines = normalized.split("\n");
	const htmlBlocks: string[] = [];
	let i = 0;

	while (i < lines.length) {
		const line = lines[i]!;
		const trimmed = line.trim();

		if (!trimmed) {
			i++;
			continue;
		}

		// Standalone placeholder block (code or display math)
		if (/^\uE000LHTOK\d+\uE001$/.test(trimmed)) {
			htmlBlocks.push(blockStore.restore(trimmed));
			i++;
			continue;
		}

		// Heading (# .. ####)
		const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
		if (headingMatch) {
			const level = Math.min(6, headingMatch[1]!.length + 2); // h3..h6 inside task body
			const inlineStore = createTokenStore();
			htmlBlocks.push(`<h${level} class="lh-md-h">${formatInlineWithMath(headingMatch[2]!, inlineStore)}</h${level}>`);
			i++;
			continue;
		}

		// Markdown table (header + separator + body rows)
		if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]!)) {
			const headerCells = splitTableRow(trimmed);
			i += 2;
			const rows: string[][] = [];
			while (i < lines.length && lines[i]!.trim().includes("|")) {
				rows.push(splitTableRow(lines[i]!));
				i++;
			}
			const thead = `<thead><tr>${headerCells
				.map((c) => `<th>${formatInlineWithMath(c, createTokenStore())}</th>`)
				.join("")}</tr></thead>`;
			const tbody =
				rows.length > 0
					? `<tbody>${rows
							.map(
								(r) =>
									`<tr>${r
										.map((c) => `<td>${formatInlineWithMath(c, createTokenStore())}</td>`)
										.join("")}</tr>`,
							)
							.join("")}</tbody>`
					: "";
			htmlBlocks.push(`<table class="lh-md-table">${thead}${tbody}</table>`);
			continue;
		}

		// Blockquote (> ...)
		if (/^>\s?/.test(trimmed)) {
			const quoteLines: string[] = [];
			while (i < lines.length && /^>\s?/.test(lines[i]!.trim())) {
				quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
				i++;
			}
			const content = quoteLines
				.map((ql) => formatInlineWithMath(ql, createTokenStore()))
				.join("<br/>");
			htmlBlocks.push(`<blockquote class="lh-md-quote">${content}</blockquote>`);
			continue;
		}

		// Unordered list (- or *)
		if (/^[-*]\s+/.test(trimmed)) {
			const listItems: string[] = [];
			while (i < lines.length && /^[-*]\s+/.test(lines[i]!.trim())) {
				const itemText = lines[i]!.trim().replace(/^[-*]\s+/, "");
				listItems.push(`<li>${formatInlineWithMath(itemText, createTokenStore())}</li>`);
				i++;
			}
			htmlBlocks.push(`<ul class="lh-md-list">${listItems.join("")}</ul>`);
			continue;
		}

		// Ordered list (1. ...)
		if (/^\d+\.\s+/.test(trimmed)) {
			const listItems: string[] = [];
			while (i < lines.length && /^\d+\.\s+/.test(lines[i]!.trim())) {
				const itemText = lines[i]!.trim().replace(/^\d+\.\s+/, "");
				listItems.push(`<li>${formatInlineWithMath(itemText, createTokenStore())}</li>`);
				i++;
			}
			htmlBlocks.push(`<ol class="lh-md-list lh-md-ol">${listItems.join("")}</ol>`);
			continue;
		}

		// Regular paragraph until blank line or next block construct
		const paraLines: string[] = [];
		while (i < lines.length) {
			const cur = lines[i]!;
			const curTrim = cur.trim();
			if (
				!curTrim ||
				/^\uE000LHTOK\d+\uE001$/.test(curTrim) ||
				/^(#{1,4})\s+/.test(curTrim) ||
				/^[-*]\s+/.test(curTrim) ||
				/^\d+\.\s+/.test(curTrim) ||
				/^>\s?/.test(curTrim) ||
				(curTrim.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]!))
			) {
				break;
			}
			paraLines.push(cur);
			i++;
		}
		if (paraLines.length > 0) {
			const rendered = formatInlineWithMath(paraLines.join("\n"), createTokenStore()).replace(/\n/g, "<br/>");
			htmlBlocks.push(`<p>${rendered}</p>`);
		}
	}

	return blockStore.restore(htmlBlocks.join("\n"));
}
