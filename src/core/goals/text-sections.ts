/**
 * Splits a Markdown or plain-text document into logical sections, the text
 * counterpart of PDF pages. Pure and browser-safe.
 *
 * Sections start at every Markdown heading (`#` … `######`, never inside a
 * fenced code block). A heading with (almost) no text of its own is folded
 * into the next section, so a sitting title and its first exercise read
 * together. Sections longer than `maxChars` continue in further sections at
 * paragraph (else line) breaks; a document without headings is cut the same
 * way. Numbering starts at 1 and depends only on the text and the options,
 * so the study index, the session plan and `read_material_pages` agree on
 * what "section 12" is.
 */

export type TextSection = {
	/** 1-based section number, used like a PDF page number. */
	number: number;
	/** The section's own heading, without `#` and emphasis markup. Absent before the first heading. */
	heading?: string;
	/** Headings from the outermost to this section's own one. */
	path: string[];
	/** GitHub-style anchor of the own heading, made unique within the document. */
	anchor?: string;
	/** Character offset of the section in the document. */
	start: number;
	text: string;
};

export type TextSectionOptions = {
	/** Longest section; longer ones continue in further sections. */
	maxChars?: number;
	/** A heading whose own body is shorter than this is folded into the next section. */
	minBodyChars?: number;
};

export const TEXT_SECTION_MAX_CHARS = 12_000;
export const TEXT_SECTION_MIN_BODY_CHARS = 40;

const HEADING_LINE = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** The heading text without Markdown markup: `**E12**` → `E12`, `[E119]` stays. */
export function headingTitle(raw: string) {
	return raw.replace(/[*_`]+/g, "").replace(/\s+/g, " ").trim();
}

/** GitHub-style anchor slug of a heading ("Ejercicio 3 (1.5 ptos.) · [E119]" → "ejercicio-3-15-ptos--e119"). */
export function headingAnchor(title: string) {
	return title.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").trim().replace(/\s/g, "-");
}

type Raw = { level: number; heading?: string; path: string[]; start: number; lines: string[]; bodyChars: number };

/** Markdown headings outside fenced code: level, title and line index. */
export function markdownHeadings(text: string) {
	const out: { level: number; title: string; line: number }[] = [];
	let fence: string | undefined;
	for (const [i, line] of text.split("\n").entries()) {
		const f = line.match(FENCE)?.[1];
		if (f) {
			if (!fence) fence = f[0]!;
			else if (f[0] === fence) fence = undefined;
			continue;
		}
		if (fence) continue;
		const m = line.match(HEADING_LINE);
		if (m) out.push({ level: m[1]!.length, title: headingTitle(m[2]!), line: i });
	}
	return out;
}

export function splitTextSections(input: string, opts: TextSectionOptions = {}): TextSection[] {
	const maxChars = Math.max(500, opts.maxChars ?? TEXT_SECTION_MAX_CHARS);
	const minBody = opts.minBodyChars ?? TEXT_SECTION_MIN_BODY_CHARS;
	const text = input.replace(/\r\n?/g, "\n");
	const lines = text.split("\n");
	const headingAt = new Map(markdownHeadings(text).map(h => [h.line, h]));
	const raws: Raw[] = [];
	const stack: { level: number; title: string }[] = [];
	let offset = 0;
	let current: Raw = { level: 0, path: [], start: 0, lines: [], bodyChars: 0 };
	raws.push(current);
	for (const [i, line] of lines.entries()) {
		const h = headingAt.get(i);
		if (h) {
			while (stack.length && stack.at(-1)!.level >= h.level) stack.pop();
			stack.push({ level: h.level, title: h.title });
			current = { level: h.level, heading: h.title, path: stack.map(s => s.title), start: offset, lines: [line], bodyChars: 0 };
			raws.push(current);
		} else {
			current.lines.push(line);
			current.bodyChars += line.trim().length;
		}
		offset += line.length + 1;
	}
	// Fold headings without a body of their own into the next section ("# Sitting" right before "## Exercise 1").
	const folded: Raw[] = [];
	let carry: Raw | undefined;
	for (const raw of raws) {
		if (!raw.heading && !raw.bodyChars) { carry = undefined; continue; }
		if (carry) {
			raw.lines = [...carry.lines, ...raw.lines];
			raw.start = carry.start;
			raw.bodyChars += carry.bodyChars;
			carry = undefined;
		}
		if (raw.heading && raw.bodyChars < minBody && raw !== raws.at(-1)) { carry = raw; continue; }
		folded.push(raw);
	}
	if (carry) folded.push(carry);
	const anchors = new Map<string, number>();
	const out: TextSection[] = [];
	for (const raw of folded) {
		let anchor: string | undefined;
		if (raw.heading) {
			const base = headingAnchor(raw.heading);
			const seen = anchors.get(base) ?? 0;
			anchors.set(base, seen + 1);
			anchor = seen ? `${base}-${seen}` : base;
		}
		const body = raw.lines.join("\n");
		const parts = body.length > maxChars ? chunk(body, maxChars) : [body];
		let start = raw.start;
		for (const [j, part] of parts.entries()) {
			if (part.trim()) {
				out.push({ number: out.length + 1, ...(raw.heading ? { heading: j ? `${raw.heading} (cont. ${j + 1})` : raw.heading } : {}),
					path: raw.path, ...(anchor ? { anchor } : {}), start, text: part });
			}
			start += part.length;
		}
	}
	return out;
}

/** Cuts `text` into pieces of at most `max` characters, at a blank line, else a line break, else anywhere. */
function chunk(text: string, max: number) {
	const parts: string[] = [];
	let rest = text;
	while (rest.length > max) {
		const window = rest.slice(0, max);
		let cut = window.lastIndexOf("\n\n");
		if (cut < max / 2) cut = window.lastIndexOf("\n");
		if (cut < max / 2) cut = max;
		else cut += 1;
		parts.push(rest.slice(0, cut));
		rest = rest.slice(cut);
	}
	parts.push(rest);
	return parts;
}

/** The section that contains character `offset`, if any. */
export function sectionAt(sections: readonly TextSection[], offset: number) {
	let found: TextSection | undefined;
	for (const s of sections) {
		if (s.start > offset) break;
		found = s;
	}
	return found;
}
