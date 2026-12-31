/**
 * Unified server-side document extraction for text, markup, code, HTML, Jupyter notebooks (.ipynb),
 * and (Phase 2) Office/EPUB ZIP containers — including embedded visual asset extraction.
 */

import { createHash } from "node:crypto";
import path from "node:path";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import {
	attachmentExtensionOf,
	isDocumentAttachmentMime,
	isTextAttachmentMime,
	normalizeAttachmentMimeType,
	type AttachmentMimeType,
} from "../core/contracts/attachments.ts";
import type { MaterialCoverageUnitKind } from "../core/contracts/goals.ts";

export interface ExtractedVisualAsset {
	id: string;
	label: string;
	mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
	dataBase64: string;
	sha256: string;
}

export interface ExtractedDocument {
	format: string;
	unitKind: MaterialCoverageUnitKind;
	unitsTotal: number;
	/** Extraction stopped before all source content was represented. */
	partial?: boolean;
	/** The source itself could not be parsed/decrypted; it is not an empty document. */
	unreadable?: boolean;
	text: string;
	outline: string[];
	charsTotal: number;
	visualAssets: ExtractedVisualAsset[];
	unsupportedVisualCount: number;
	warnings: string[];
}

export type OfficeDocumentExtractor = (
	bytes: Uint8Array,
	mimeType: AttachmentMimeType,
	filename: string,
) => Promise<ExtractedDocument>;

let officeExtractor: OfficeDocumentExtractor | null = null;

/** Registered by Phase 2 (`src/server/office-extract.ts`) without circular imports. */
export function registerOfficeDocumentExtractor(fn: OfficeDocumentExtractor): void {
	officeExtractor = fn;
}

const MAX_OUTLINE_ENTRIES = 60;
const MAX_IPYNB_CELL_OUTPUT_CHARS = 2_000;
const MAX_IPYNB_VISUAL_ASSETS = 16;

function stripBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function normalizeNewlines(text: string): string {
	return stripBom(text).replace(/\r\n?/g, "\n");
}

function extractTextOutline(text: string, ext: string): string[] {
	const outline: string[] = [];
	const lines = text.split("\n");
	for (let i = 0; i < lines.length && outline.length < MAX_OUTLINE_ENTRIES; i++) {
		const line = lines[i]!.trim();
		if (!line) continue;
		if (ext === "md" || ext === "markdown" || ext === "html" || ext === "htm") {
			const m = /^(#{1,4})\s+(.+)$/.exec(line);
			if (m) outline.push(`${m[1]} ${m[2]!.trim().slice(0, 120)}`);
		} else if (ext === "tex" || ext === "sty" || ext === "cls") {
			const m = /^\\(part|chapter|section|subsection|subsubsection)\*?\{([^}]{1,120})\}/.exec(line);
			if (m) outline.push(`${m[1]}: ${m[2]!.trim()}`);
		} else if (ext === "org") {
			const m = /^(\*{1,4})\s+(.+)$/.exec(line);
			if (m) outline.push(`${m[1]} ${m[2]!.trim().slice(0, 120)}`);
		} else if (ext === "adoc" || ext === "asciidoc") {
			const m = /^(={1,4})\s+(.+)$/.exec(line);
			if (m) outline.push(`${m[1]} ${m[2]!.trim().slice(0, 120)}`);
		} else if (ext === "rst") {
			const next = lines[i + 1]?.trim() ?? "";
			if (line.length >= 2 && next.length >= line.length && /^[=\-~^+#]+$/.test(next)) {
				outline.push(line.slice(0, 120));
			}
		} else if (
			["py", "ts", "tsx", "js", "jsx", "mjs", "cjs", "java", "c", "h", "cpp", "hpp", "cs", "go", "rs"].includes(ext)
		) {
			const m = /^(?:export\s+)?(?:async\s+)?(?:class|interface|type|function|def|fn|func|struct|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
			if (m) outline.push(`L${i + 1}: ${m[0].slice(0, 100)}`);
		}
	}
	return outline;
}

function extractHtmlDocument(rawHtml: string, filename: string): ExtractedDocument {
	const warnings: string[] = [];
	let markdown = "";
	try {
		const { document } = parseHTML(rawHtml);
		for (const el of Array.from(document.querySelectorAll("script, style, noscript, iframe, object, embed"))) {
			el.remove();
		}
		const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
		const article = new Readability(document.cloneNode(true) as Document).parse();
		const title = article?.title?.trim();
		const bodyHtml = article?.content || document.body?.innerHTML || rawHtml;
		const bodyMd = turndown.turndown(bodyHtml).trim();
		markdown = title && !bodyMd.startsWith(`# ${title}`) ? `# ${title}\n\n${bodyMd}` : bodyMd;
	} catch {
		warnings.push(`HTML parsing fell back to plain text for "${filename}".`);
		markdown = rawHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
	}
	const text = normalizeNewlines(markdown);
	const lines = text ? text.split("\n") : [];
	return {
		format: "html",
		unitKind: "lines",
		unitsTotal: lines.length,
		text,
		outline: extractTextOutline(text, "md"),
		charsTotal: text.length,
		visualAssets: [],
		unsupportedVisualCount: 0,
		warnings,
	};
}

function extractIpynbDocument(rawJson: string, filename: string): ExtractedDocument {
	const warnings: string[] = [];
	let partial = false;
	const visualAssets: ExtractedVisualAsset[] = [];
	const seenAssetHashes = new Set<string>();
	const outline: string[] = [];

	let parsed: {
		metadata?: { kernelspec?: { language?: string }; language_info?: { name?: string } };
		cells?: Array<{
			cell_type?: string;
			source?: string | string[];
			outputs?: Array<{
				output_type?: string;
				text?: string | string[];
				ename?: string;
				evalue?: string;
				data?: Record<string, string | string[]>;
			}>;
		}>;
	};
	try {
		parsed = JSON.parse(stripBom(rawJson));
	} catch {
		return {
			format: "ipynb",
			unitKind: "cells",
			unitsTotal: 0,
			unreadable: true,
			text: "",
			outline: [],
			charsTotal: 0,
			visualAssets: [],
			unsupportedVisualCount: 0,
			warnings: [`Could not parse Jupyter notebook "${filename}" as JSON.`],
		};
	}

	const cells = Array.isArray(parsed.cells) ? parsed.cells : [];
	const lang = parsed.metadata?.kernelspec?.language || parsed.metadata?.language_info?.name || "python";
	const parts: string[] = [];

	const joinSource = (src: string | string[] | undefined): string =>
		Array.isArray(src) ? src.join("") : typeof src === "string" ? src : "";

	for (let idx = 0; idx < cells.length; idx++) {
		const cell = cells[idx]!;
		const cellNum = idx + 1;
		const src = normalizeNewlines(joinSource(cell.source)).trim();
		if (cell.cell_type === "markdown") {
			if (src) {
				parts.push(`<!-- Cell ${cellNum} (markdown) -->\n${src}`);
				for (const h of extractTextOutline(src, "md")) {
					if (outline.length < MAX_OUTLINE_ENTRIES) outline.push(`Cell ${cellNum}: ${h}`);
				}
			}
			continue;
		}
		if (cell.cell_type === "code") {
			const blockLines: string[] = [`### Cell ${cellNum} (${lang})`, `\`\`\`${lang}`, src, "\`\`\`"];
			if (outline.length < MAX_OUTLINE_ENTRIES && src) {
				const firstLine = src.split("\n").find((l) => l.trim().length > 0)?.trim() ?? "";
				if (firstLine) outline.push(`Cell ${cellNum} (code): ${firstLine.slice(0, 80)}`);
			}
			const outputs = Array.isArray(cell.outputs) ? cell.outputs : [];
			const textOutParts: string[] = [];
			for (const out of outputs) {
				if (out.output_type === "stream" && out.text) {
					textOutParts.push(joinSource(out.text));
				} else if (out.output_type === "error") {
					textOutParts.push(`${out.ename ?? "Error"}: ${out.evalue ?? ""}`);
				} else if (out.data) {
					const plain = out.data["text/plain"];
					if (plain) textOutParts.push(joinSource(plain));
					const png = out.data["image/png"];
					const jpeg = out.data["image/jpeg"];
					const rawImg = png ? joinSource(png) : jpeg ? joinSource(jpeg) : "";
					const imgMime = png ? ("image/png" as const) : jpeg ? ("image/jpeg" as const) : null;
					if (rawImg && imgMime && visualAssets.length >= MAX_IPYNB_VISUAL_ASSETS) partial = true;
					if (rawImg && imgMime && visualAssets.length < MAX_IPYNB_VISUAL_ASSETS) {
						const cleanedB64 = rawImg.replace(/\s+/g, "");
						const imgBuf = Buffer.from(cleanedB64, "base64");
						if (imgBuf.byteLength >= 512) {
							const hash = createHash("sha256").update(imgBuf).digest("hex");
							if (!seenAssetHashes.has(hash)) {
								seenAssetHashes.add(hash);
								const assetId = `img-${visualAssets.length + 1}`;
								visualAssets.push({
									id: assetId,
									label: `${filename} — Cell ${cellNum} output plot`,
									mimeType: imgMime,
									dataBase64: cleanedB64,
									sha256: hash,
								});
								blockLines.push(`[Cell ${cellNum} embedded output image: ${assetId}]`);
							}
						}
					}
				}
			}
			const joinedOut = normalizeNewlines(textOutParts.join("\n")).trim();
			if (joinedOut) {
				if (joinedOut.length > MAX_IPYNB_CELL_OUTPUT_CHARS) partial = true;
				const clipped = joinedOut.length > MAX_IPYNB_CELL_OUTPUT_CHARS
					? `${joinedOut.slice(0, MAX_IPYNB_CELL_OUTPUT_CHARS)}\n… (cell output truncated from ${joinedOut.length} chars)`
					: joinedOut;
				blockLines.push("Output:", "```text", clipped, "```");
			}
			parts.push(blockLines.join("\n"));
		} else if (src) {
			parts.push(`<!-- Cell ${cellNum} (${cell.cell_type ?? "raw"}) -->\n${src}`);
		}
	}

	const text = parts.join("\n\n");
	return {
		format: "ipynb",
		unitKind: "cells",
		unitsTotal: cells.length,
		partial,
		text,
		outline,
		charsTotal: text.length,
		visualAssets,
		unsupportedVisualCount: 0,
		warnings,
	};
}

export async function extractDocumentFromBytes(
	bytes: Uint8Array,
	mimeType: AttachmentMimeType,
	filename: string,
): Promise<ExtractedDocument> {
	const norm = normalizeAttachmentMimeType(mimeType) ?? mimeType;
	const ext = attachmentExtensionOf(filename) || path.extname(filename).replace(/^\./, "").toLowerCase();

	if (norm === "application/x-ipynb+json") {
		return extractIpynbDocument(Buffer.from(bytes).toString("utf8"), filename);
	}

	if (norm === "text/html") {
		return extractHtmlDocument(Buffer.from(bytes).toString("utf8"), filename);
	}

	if (isTextAttachmentMime(norm)) {
		const text = normalizeNewlines(Buffer.from(bytes).toString("utf8"));
		const lines = text ? text.split("\n") : [];
		return {
			format: ext || "txt",
			unitKind: "lines",
			unitsTotal: lines.length,
			text,
			outline: extractTextOutline(text, ext || "txt"),
			charsTotal: text.length,
			visualAssets: [],
			unsupportedVisualCount: 0,
			warnings: [],
		};
	}

	if (isDocumentAttachmentMime(norm)) {
		if (!officeExtractor) {
			const mod = await import("./office-extract.ts");
			officeExtractor = mod.extractOfficeOrEpubDocument;
		}
		return officeExtractor(bytes, norm, filename);
	}

	return {
		format: ext || "unknown",
		unitKind: "lines",
		unitsTotal: 0,
		text: "",
		outline: [],
		charsTotal: 0,
		visualAssets: [],
		unsupportedVisualCount: 0,
		warnings: [`Unsupported text extraction format for "${filename}" (${norm}).`],
	};
}

/**
 * Formats a concise outline + bounded body block for chat or tool presentation.
 */
export function formatDocumentOutlineHeader(doc: ExtractedDocument, displayName: string): string {
	const stats = [
		`${doc.format.toUpperCase()}`,
		`${doc.unitsTotal} ${doc.unitKind}`,
		`${doc.charsTotal.toLocaleString("en-US")} chars`,
		...(doc.visualAssets.length > 0 ? [`${doc.visualAssets.length} embedded image${doc.visualAssets.length === 1 ? "" : "s"}`] : []),
	].join(" · ");
	const outlineBlock = doc.outline.length > 0
		? `\nOutline:\n${doc.outline.slice(0, 25).map((h) => `- ${h}`).join("\n")}${doc.outline.length > 25 ? `\n- … (+${doc.outline.length - 25} more)` : ""}`
		: "";
	return `[Document: ${displayName} (${stats})]${outlineBlock}`;
}
