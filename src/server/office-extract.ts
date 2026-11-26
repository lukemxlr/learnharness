/**
 * Phase 2: Lightweight, dependency-minimal Office & E-Book extraction
 * (.docx, .pptx, .xlsx, .odt, .odp, .epub) using `fflate`, `linkedom`,
 * `turndown`, and `@resvg/resvg-js` — zero LibreOffice required.
 *
 * Includes:
 * - ZIP bomb / traversal guards during extraction
 * - Slide/section-anchored text, tables, footnotes, speaker notes, and Office Math tokens
 * - Embedded visual asset extraction (PNG/JPEG/WebP/GIF + SVG rasterization)
 *   with small-icon filtering and SHA-256 master-logo deduplication
 * - Honest warnings for unsupported legacy vector graphics (EMF/WMF) and DRM EPUBs
 */

import { createHash } from "node:crypto";
import path from "node:path";
import { unzipSync } from "fflate";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import { Resvg } from "@resvg/resvg-js";
import { detectSupportedImageMimeType } from "../agent/image-processing/index.ts";
import {
	attachmentExtensionOf,
	type AttachmentMimeType,
} from "../core/contracts/attachments.ts";
import {
	registerOfficeDocumentExtractor,
	type ExtractedDocument,
	type ExtractedVisualAsset,
} from "./document-extract.ts";

const MAX_OFFICE_ZIP_ENTRIES = 1_500;
const MAX_OFFICE_UNCOMPRESSED_BYTES = 120 * 1024 * 1024;
const MAX_OFFICE_ENTRY_BYTES = 20 * 1024 * 1024;
const MAX_OFFICE_VISUAL_ASSETS = 20;
const MIN_VISUAL_ASSET_BYTES = 2_048; // skip tiny 16x16 icons / bullet spacers
const MAX_XLSX_ROWS_PER_SHEET = 200;
const MAX_XLSX_COLS_PER_SHEET = 30;
const MAX_OUTLINE_ENTRIES = 60;

type ZipFiles = Record<string, Uint8Array>;

function isSafeZipEntryPath(name: string): boolean {
	if (!name || name.includes("\0") || name.startsWith("/") || name.startsWith("\\")) return false;
	const parts = name.replace(/\\/g, "/").split("/");
	return parts.every((p) => p !== "..");
}

function safeUnzipOfficeContainer(bytes: Uint8Array): ZipFiles {
	let entryCount = 0;
	let totalUncompressed = 0;
	const unzipped = unzipSync(bytes, {
		filter(file) {
			entryCount++;
			if (entryCount > MAX_OFFICE_ZIP_ENTRIES) {
				throw new Error(`Document archive exceeds the ${MAX_OFFICE_ZIP_ENTRIES}-entry safety limit.`);
			}
			if (!isSafeZipEntryPath(file.name)) {
				throw new Error(`Unsafe archive entry path: ${file.name}`);
			}
			if (file.originalSize > MAX_OFFICE_ENTRY_BYTES) {
				throw new Error(`Archive entry "${file.name}" exceeds the 20 MB per-entry limit.`);
			}
			totalUncompressed += file.originalSize;
			if (totalUncompressed > MAX_OFFICE_UNCOMPRESSED_BYTES) {
				throw new Error("Document archive exceeds the 120 MB uncompressed safety limit.");
			}
			return true;
		},
	});
	// Double-check actual decompressed size (guards against forged ZIP headers)
	let actualTotal = 0;
	for (const data of Object.values(unzipped)) {
		actualTotal += data.byteLength;
		if (actualTotal > MAX_OFFICE_UNCOMPRESSED_BYTES) {
			throw new Error("Document archive decompressed beyond the 120 MB safety limit.");
		}
	}
	return unzipped;
}

function decodeXmlText(bytes: Uint8Array | undefined): string {
	if (!bytes) return "";
	return Buffer.from(bytes).toString("utf8");
}

function resolvePosixRelative(baseFile: string, target: string): string {
	const cleaned = target.replace(/\\/g, "/").replace(/^\/+/, "");
	if (target.startsWith("/")) return cleaned;
	const baseDir = path.posix.dirname(baseFile);
	const joined = baseDir === "." ? cleaned : path.posix.normalize(path.posix.join(baseDir, cleaned));
	return joined.replace(/^\/+/, "");
}

function parseRelsMap(files: ZipFiles, relsPath: string, ownerFilePath: string): Map<string, string> {
	const map = new Map<string, string>();
	const xml = decodeXmlText(files[relsPath]);
	if (!xml) return map;
	const { document } = parseHTML(xml);
	for (const rel of Array.from(document.querySelectorAll("Relationship, relationship"))) {
		const id = rel.getAttribute("Id") ?? rel.getAttribute("id");
		const target = rel.getAttribute("Target") ?? rel.getAttribute("target");
		const targetMode = (rel.getAttribute("TargetMode") ?? rel.getAttribute("targetmode") ?? "").toLowerCase();
		if (!id || !target || targetMode === "external") continue;
		map.set(id, resolvePosixRelative(ownerFilePath, target));
	}
	return map;
}

class VisualCollector {
	readonly assets: ExtractedVisualAsset[] = [];
	unsupportedCount = 0;
	private readonly seenHashes = new Set<string>();
	/** Track repeated occurrences of identical media files (e.g. slide master logos across >2 slides). */
	private readonly pathHits = new Map<string, number>();

	notePathHit(zipPath: string): void {
		this.pathHits.set(zipPath, (this.pathHits.get(zipPath) ?? 0) + 1);
	}

	isLikelyRepeatedLogo(zipPath: string): boolean {
		return (this.pathHits.get(zipPath) ?? 0) >= 4;
	}

	collectFromZip(files: ZipFiles, zipPath: string, label: string): ExtractedVisualAsset | null {
		const raw = files[zipPath];
		if (!raw || raw.byteLength === 0) return null;
		const ext = attachmentExtensionOf(zipPath);
		if (ext === "emf" || ext === "wmf") {
			this.unsupportedCount++;
			return null;
		}
		if (raw.byteLength < MIN_VISUAL_ASSET_BYTES) return null;

		let finalBytes: Uint8Array = raw;
		let mime: "image/png" | "image/jpeg" | "image/webp" | "image/gif" | null = null;

		if (ext === "svg") {
			try {
				const svgText = Buffer.from(raw).toString("utf8");
				const rendered = new Resvg(svgText, { fitTo: { mode: "width", value: 1200 } }).render().asPng();
				if (rendered.byteLength < MIN_VISUAL_ASSET_BYTES) return null;
				finalBytes = rendered;
				mime = "image/png";
			} catch {
				this.unsupportedCount++;
				return null;
			}
		} else {
			const detected = detectSupportedImageMimeType(raw);
			if (detected === "image/png" || detected === "image/jpeg" || detected === "image/webp" || detected === "image/gif") {
				mime = detected;
			} else {
				return null;
			}
		}

		const sha = createHash("sha256").update(finalBytes).digest("hex");
		if (this.seenHashes.has(sha)) {
			// Return already-collected asset reference without duplicating it
			return this.assets.find((a) => a.sha256 === sha) ?? null;
		}
		if (this.assets.length >= MAX_OFFICE_VISUAL_ASSETS) return null;

		this.seenHashes.add(sha);
		const asset: ExtractedVisualAsset = {
			id: `img-${this.assets.length + 1}`,
			label,
			mimeType: mime,
			dataBase64: Buffer.from(finalBytes).toString("base64"),
			sha256: sha,
		};
		this.assets.push(asset);
		return asset;
	}
}

function escapeMdCell(cell: string): string {
	return cell.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function formatMarkdownTable(rows: string[][]): string {
	const cleaned = rows.filter((r) => r.some((c) => c.trim().length > 0));
	if (cleaned.length === 0) return "";
	const colCount = Math.max(...cleaned.map((r) => r.length));
	if (colCount === 0) return "";
	const pad = (r: string[]) => Array.from({ length: colCount }, (_, i) => escapeMdCell(r[i] ?? ""));
	const header = pad(cleaned[0]!);
	const sep = Array.from({ length: colCount }, () => "---");
	const body = cleaned.slice(1).map(pad);
	return [
		`| ${header.join(" | ")} |`,
		`| ${sep.join(" | ")} |`,
		...body.map((r) => `| ${r.join(" | ")} |`),
	].join("\n");
}

function cleanInlineWhitespace(s: string): string {
	return s.replace(/[ \t\r\n]+/g, " ").trim();
}

function extractXmlNodeText(node: Element, skipTagNames: Set<string> = new Set()): string {
	const chunks: string[] = [];
	const walk = (n: Node) => {
		if (n.nodeType === 3) {
			if (n.nodeValue) chunks.push(n.nodeValue);
			return;
		}
		if (n.nodeType !== 1) return;
		const el = n as Element;
		const local = el.tagName.toLowerCase().split(":").pop() ?? "";
		if (skipTagNames.has(local)) return;
		if (local === "br" || local === "cr") {
			chunks.push("\n");
			return;
		}
		if (local === "tab") {
			chunks.push("\t");
			return;
		}
		for (const child of Array.from(el.childNodes)) walk(child);
	};
	walk(node);
	return chunks.join("");
}

// ─── DOCX ────────────────────────────────────────────────────────────────────

function extractDocx(files: ZipFiles, filename: string): ExtractedDocument {
	const warnings: string[] = [];
	const outline: string[] = [];
	const visuals = new VisualCollector();
	const rels = parseRelsMap(files, "word/_rels/document.xml.rels", "word/document.xml");
	const docXml = decodeXmlText(files["word/document.xml"]);
	if (!docXml) {
		return {
			format: "docx",
			unitKind: "pages",
			unitsTotal: 0,
			text: "",
			outline: [],
			charsTotal: 0,
			visualAssets: [],
			unsupportedVisualCount: 0,
			warnings: [`Could not find word/document.xml in "${filename}".`],
		};
	}

	const { document } = parseHTML(docXml);
	const body = document.querySelector("w\\:body, body");
	const blocks: string[] = [];
	let explicitPageBreaks = 0;

	const processParagraph = (p: Element): string => {
		const pStyle = p.querySelector("w\\:pStyle, pStyle, w\\:pstyle, pstyle")?.getAttribute("w:val") ?? "";
		const headingMatch = /^(?:Heading|Titel|Überschrift)\s*([1-6])$/i.exec(pStyle);
		const isTitle = /^Title$/i.test(pStyle);

		if (p.querySelector("w\\:lastRenderedPageBreak, lastRenderedPageBreak, w\\:lastrenderedpagebreak, lastrenderedpagebreak")) {
			explicitPageBreaks++;
		}
		for (const br of Array.from(p.querySelectorAll("w\\:br, br"))) {
			if ((br.getAttribute("w:type") ?? "").toLowerCase() === "page") explicitPageBreaks++;
		}

		// Collect embedded images anchored to this paragraph
		const imgNotes: string[] = [];
		for (const blip of Array.from(p.querySelectorAll("a\\:blip, blip"))) {
			const rId = blip.getAttribute("r:embed") ?? blip.getAttribute("r:link");
			if (!rId) continue;
			const target = rels.get(rId);
			if (!target) continue;
			const asset = visuals.collectFromZip(files, target, `${filename} — embedded image`);
			if (asset) imgNotes.push(`[Embedded image: ${asset.id}]`);
		}

		// Extract visible runs (skipping hidden w:vanish runs and deleted tracked changes w:del)
		const textParts: string[] = [];
		for (const child of Array.from(p.children)) {
			const local = child.tagName.toLowerCase().split(":").pop() ?? "";
			if (local === "del" || local === "ppr") continue;
			if (local === "r") {
				if (child.querySelector("w\\:vanish, vanish")) continue;
				textParts.push(extractXmlNodeText(child, new Set(["rpr", "instrtext", "deltext"])));
			} else if (local === "hyperlink" || local === "ins" || local === "sdt" || local === "omath" || local === "omathpara") {
				textParts.push(extractXmlNodeText(child, new Set(["rpr", "ppr", "del", "deltext", "instrtext"])));
			}
		}

		const line = cleanInlineWhitespace(textParts.join(""));
		const combined = [line, ...imgNotes].filter(Boolean).join(" ");
		if (!combined) return "";

		if (isTitle) {
			if (outline.length < MAX_OUTLINE_ENTRIES) outline.push(`# ${line.slice(0, 120)}`);
			return `# ${combined}`;
		}
		if (headingMatch) {
			const level = Math.min(6, Number(headingMatch[1]));
			const hashes = "#".repeat(level);
			if (outline.length < MAX_OUTLINE_ENTRIES) outline.push(`${hashes} ${line.slice(0, 120)}`);
			return `${hashes} ${combined}`;
		}
		if (p.querySelector("w\\:numPr, numPr, w\\:numpr, numpr")) {
			return `- ${combined}`;
		}
		return combined;
	};

	const rootEl = body ?? document.documentElement;
	if (rootEl) {
		for (const child of Array.from(rootEl.children)) {
			const local = child.tagName.toLowerCase().split(":").pop() ?? "";
			if (local === "p") {
				const txt = processParagraph(child);
				if (txt) blocks.push(txt);
			} else if (local === "tbl") {
				const rows: string[][] = [];
				for (const tr of Array.from(child.children)) {
					if ((tr.tagName.toLowerCase().split(":").pop() ?? "") !== "tr") continue;
					const row: string[] = [];
					for (const tc of Array.from(tr.children)) {
						if ((tc.tagName.toLowerCase().split(":").pop() ?? "") !== "tc") continue;
						const cellTexts = Array.from(tc.querySelectorAll("w\\:p, p"))
							.map((cp) => processParagraph(cp))
							.filter(Boolean);
						row.push(cellTexts.join(" "));
					}
					if (row.length > 0) rows.push(row);
				}
				const mdTbl = formatMarkdownTable(rows);
				if (mdTbl) blocks.push(mdTbl);
			}
		}
	}

	// Include footnotes if present
	const footnotesXml = decodeXmlText(files["word/footnotes.xml"]);
	if (footnotesXml) {
		const { document: fnDoc } = parseHTML(footnotesXml);
		const notes: string[] = [];
		for (const fn of Array.from(fnDoc.querySelectorAll("w\\:footnote, footnote"))) {
			const type = (fn.getAttribute("w:type") ?? "").toLowerCase();
			if (type === "separator" || type === "continuationseparator") continue;
			const id = fn.getAttribute("w:id") ?? "";
			const txt = cleanInlineWhitespace(extractXmlNodeText(fn, new Set(["rpr", "ppr"])));
			if (txt) notes.push(`[^${id}]: ${txt}`);
		}
		if (notes.length > 0) blocks.push(`## Footnotes\n${notes.join("\n")}`);
	}

	if (visuals.unsupportedCount > 0) {
		warnings.push(
			`${visuals.unsupportedCount} legacy EMF/WMF graphic(s) could not be rendered — export as PDF if diagrams are missing.`,
		);
	}

	const text = blocks.join("\n\n").trim();
	const estimatedPages = explicitPageBreaks > 0 ? explicitPageBreaks + 1 : Math.max(1, Math.ceil(text.length / 2600));
	return {
		format: "docx",
		unitKind: "pages",
		unitsTotal: text.length === 0 && visuals.assets.length === 0 ? 0 : estimatedPages,
		text,
		outline,
		charsTotal: text.length,
		visualAssets: visuals.assets,
		unsupportedVisualCount: visuals.unsupportedCount,
		warnings,
	};
}

// ─── PPTX ────────────────────────────────────────────────────────────────────

function orderedPptxSlidePaths(files: ZipFiles): string[] {
	const presXml = decodeXmlText(files["ppt/presentation.xml"]);
	const presRels = parseRelsMap(files, "ppt/_rels/presentation.xml.rels", "ppt/presentation.xml");
	const ordered: string[] = [];
	if (presXml) {
		const { document } = parseHTML(presXml);
		for (const sldId of Array.from(document.querySelectorAll("p\\:sldId, sldId, p\\:sldid, sldid"))) {
			const rId = sldId.getAttribute("r:id");
			const target = rId ? presRels.get(rId) : undefined;
			if (target && files[target]) ordered.push(target);
		}
	}
	if (ordered.length > 0) return ordered;
	return Object.keys(files)
		.filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
		.sort((a, b) => {
			const na = Number(/slide(\d+)\.xml$/i.exec(a)?.[1] ?? 0);
			const nb = Number(/slide(\d+)\.xml$/i.exec(b)?.[1] ?? 0);
			return na - nb;
		});
}

function extractPptx(files: ZipFiles, filename: string): ExtractedDocument {
	const warnings: string[] = [];
	const outline: string[] = [];
	const visuals = new VisualCollector();
	const slidePaths = orderedPptxSlidePaths(files);

	// Pre-scan slide image references to detect repeated master/header logos across >= 4 slides
	const slideRelsByPath = new Map<string, Map<string, string>>();
	for (const slidePath of slidePaths) {
		const base = path.posix.basename(slidePath);
		const relsPath = `ppt/slides/_rels/${base}.rels`;
		const rels = parseRelsMap(files, relsPath, slidePath);
		slideRelsByPath.set(slidePath, rels);
		const xml = decodeXmlText(files[slidePath]);
		const { document } = parseHTML(xml);
		const seenOnSlide = new Set<string>();
		for (const blip of Array.from(document.querySelectorAll("a\\:blip, blip"))) {
			const rId = blip.getAttribute("r:embed");
			const target = rId ? rels.get(rId) : undefined;
			if (target && !seenOnSlide.has(target)) {
				seenOnSlide.add(target);
				visuals.notePathHit(target);
			}
		}
	}

	const slideBlocks: string[] = [];
	let chartCount = 0;

	for (let i = 0; i < slidePaths.length; i++) {
		const slideNo = i + 1;
		const slidePath = slidePaths[i]!;
		const rels = slideRelsByPath.get(slidePath) ?? new Map<string, string>();
		const xml = decodeXmlText(files[slidePath]);
		const { document } = parseHTML(xml);

		const paragraphs: string[] = [];
		let slideTitle = "";

		for (const sp of Array.from(document.querySelectorAll("p\\:sp, sp"))) {
			const phType = (sp.querySelector("p\\:ph, ph")?.getAttribute("type") ?? "").toLowerCase();
			const spParas = Array.from(sp.querySelectorAll("a\\:p, p"))
				.map((p) => cleanInlineWhitespace(extractXmlNodeText(p, new Set(["apPr", "ppr", "rpr", "endpararpr"]))))
				.filter(Boolean);
			if (spParas.length === 0) continue;
			if (!slideTitle && (phType === "title" || phType === "ctrtitle")) {
				slideTitle = spParas[0]!;
				if (spParas.length > 1) paragraphs.push(...spParas.slice(1));
			} else {
				paragraphs.push(...spParas);
			}
		}

		// Tables on slide
		for (const tbl of Array.from(document.querySelectorAll("a\\:tbl, tbl"))) {
			const rows: string[][] = [];
			for (const tr of Array.from(tbl.querySelectorAll("a\\:tr, tr"))) {
				const row: string[] = [];
				for (const tc of Array.from(tr.querySelectorAll("a\\:tc, tc"))) {
					row.push(cleanInlineWhitespace(extractXmlNodeText(tc, new Set(["tcpr", "rpr", "ppr"]))));
				}
				if (row.length > 0) rows.push(row);
			}
			const mdTbl = formatMarkdownTable(rows);
			if (mdTbl) paragraphs.push(mdTbl);
		}

		// Detect embedded charts / SmartArt
		for (const target of rels.values()) {
			if (target.includes("ppt/charts/") || target.includes("ppt/diagrams/")) chartCount++;
		}

		// Embedded visual assets on this slide (skipping repeated master logos)
		const slideAssetRefs: string[] = [];
		for (const blip of Array.from(document.querySelectorAll("a\\:blip, blip"))) {
			const rId = blip.getAttribute("r:embed");
			if (!rId) continue;
			const target = rels.get(rId);
			if (!target || visuals.isLikelyRepeatedLogo(target)) continue;
			const asset = visuals.collectFromZip(files, target, `${filename} — Slide ${slideNo}${slideTitle ? ` (${slideTitle.slice(0, 60)})` : ""}`);
			if (asset && !slideAssetRefs.includes(asset.id)) {
				slideAssetRefs.push(asset.id);
			}
		}

		// Speaker notes
		let notesText = "";
		for (const target of rels.values()) {
			if (/^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(target) && files[target]) {
				const { document: noteDoc } = parseHTML(decodeXmlText(files[target]));
				const noteLines = Array.from(noteDoc.querySelectorAll("p\\:sp, sp"))
					.filter((sp) => {
						const ph = (sp.querySelector("p\\:ph, ph")?.getAttribute("type") ?? "").toLowerCase();
						return ph === "body" || ph === "";
					})
					.flatMap((sp) =>
						Array.from(sp.querySelectorAll("a\\:p, p"))
							.map((p) => cleanInlineWhitespace(extractXmlNodeText(p, new Set(["rpr", "ppr"]))))
							.filter((l) => l.length > 0 && l !== String(slideNo)),
					);
				notesText = noteLines.join("\n").trim();
				break;
			}
		}

		const heading = slideTitle ? `## Slide ${slideNo}: ${slideTitle}` : `## Slide ${slideNo}`;
		if (outline.length < MAX_OUTLINE_ENTRIES) {
			outline.push(slideTitle ? `Slide ${slideNo}: ${slideTitle.slice(0, 100)}` : `Slide ${slideNo}`);
		}
		const parts = [heading, ...paragraphs];
		if (slideAssetRefs.length > 0) {
			parts.push(`[Slide ${slideNo} embedded visual${slideAssetRefs.length === 1 ? "" : "s"}: ${slideAssetRefs.join(", ")}]`);
		}
		if (notesText) {
			parts.push(`[Speaker Notes]\n${notesText}`);
		}
		slideBlocks.push(parts.join("\n\n"));
	}

	if (visuals.unsupportedCount > 0) {
		warnings.push(
			`${visuals.unsupportedCount} legacy EMF/WMF graphic(s) could not be rendered — export as PDF if diagrams are missing.`,
		);
	}
	if (chartCount > 0) {
		warnings.push(
			`${chartCount} native PowerPoint chart/SmartArt object(s) detected; export to PDF for full visual fidelity if charts are critical.`,
		);
	}

	const text = slideBlocks.join("\n\n---\n\n").trim();
	return {
		format: "pptx",
		unitKind: "slides",
		unitsTotal: slidePaths.length,
		text,
		outline,
		charsTotal: text.length,
		visualAssets: visuals.assets,
		unsupportedVisualCount: visuals.unsupportedCount,
		warnings,
	};
}

// ─── XLSX ────────────────────────────────────────────────────────────────────

function excelColIndex(cellRef: string): number {
	const letters = /^[A-Z]+/i.exec(cellRef)?.[0]?.toUpperCase() ?? "";
	let idx = 0;
	for (let i = 0; i < letters.length; i++) {
		idx = idx * 26 + (letters.charCodeAt(i) - 64);
	}
	return Math.max(0, idx - 1);
}

function extractXlsx(files: ZipFiles, filename: string): ExtractedDocument {
	const warnings: string[] = [];
	const outline: string[] = [];
	const visuals = new VisualCollector();

	// Shared strings table
	const sharedStrings: string[] = [];
	const ssXml = decodeXmlText(files["xl/sharedStrings.xml"]);
	if (ssXml) {
		const { document: ssDoc } = parseHTML(ssXml);
		for (const si of Array.from(ssDoc.querySelectorAll("si"))) {
			sharedStrings.push(cleanInlineWhitespace(extractXmlNodeText(si, new Set(["rph", "phoneticpr"]))));
		}
	}

	// Sheet list
	const wbXml = decodeXmlText(files["xl/workbook.xml"]);
	const wbRels = parseRelsMap(files, "xl/_rels/workbook.xml.rels", "xl/workbook.xml");
	const sheets: Array<{ name: string; path: string }> = [];
	if (wbXml) {
		const { document: wbDoc } = parseHTML(wbXml);
		for (const sh of Array.from(wbDoc.querySelectorAll("sheet"))) {
			const name = sh.getAttribute("name") ?? `Sheet ${sheets.length + 1}`;
			const rId = sh.getAttribute("r:id");
			const target = rId ? wbRels.get(rId) : undefined;
			if (target && files[target]) sheets.push({ name, path: target });
		}
	}
	if (sheets.length === 0) {
		for (const k of Object.keys(files).filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(p)).sort()) {
			sheets.push({ name: path.posix.basename(k, ".xml"), path: k });
		}
	}

	const sheetBlocks: string[] = [];
	for (const sheet of sheets) {
		const shXml = decodeXmlText(files[sheet.path]);
		if (!shXml) continue;
		const { document: shDoc } = parseHTML(shXml);
		const rowEls = Array.from(shDoc.querySelectorAll("sheetData > row, sheetdata > row"));
		const rows: string[][] = [];
		let clippedRows = 0;
		let clippedCols = false;

		for (const rowEl of rowEls) {
			if (rows.length >= MAX_XLSX_ROWS_PER_SHEET) {
				clippedRows++;
				continue;
			}
			const cells: string[] = [];
			for (const c of Array.from(rowEl.querySelectorAll("c"))) {
				const ref = c.getAttribute("r") ?? "";
				const col = ref ? excelColIndex(ref) : cells.length;
				if (col >= MAX_XLSX_COLS_PER_SHEET) {
					clippedCols = true;
					continue;
				}
				const t = (c.getAttribute("t") ?? "").toLowerCase();
				let val = "";
				if (t === "s") {
					const idx = Number(c.querySelector("v")?.textContent ?? "");
					val = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : "";
				} else if (t === "inlinestr") {
					val = cleanInlineWhitespace(extractXmlNodeText(c));
				} else if (t === "b") {
					val = c.querySelector("v")?.textContent === "1" ? "TRUE" : "FALSE";
				} else {
					val = (c.querySelector("v")?.textContent ?? "").trim();
				}
				while (cells.length <= col) cells.push("");
				cells[col] = val;
			}
			if (cells.some((v) => v.length > 0)) rows.push(cells);
		}

		if (outline.length < MAX_OUTLINE_ENTRIES) {
			outline.push(`Sheet "${sheet.name}" (${rowEls.length} rows)`);
		}
		const mdTbl = formatMarkdownTable(rows);
		const note =
			clippedRows > 0 || clippedCols
				? `\n\n[Sheet "${sheet.name}" preview capped at ${MAX_XLSX_ROWS_PER_SHEET} rows × ${MAX_XLSX_COLS_PER_SHEET} cols; ${clippedRows} additional row(s) omitted.]`
				: "";
		if (clippedRows > 0 || clippedCols) {
			warnings.push(`Sheet "${sheet.name}" had ${rowEls.length} rows; showing first ${MAX_XLSX_ROWS_PER_SHEET} rows.`);
		}
		sheetBlocks.push(`## Sheet: ${sheet.name}\n\n${mdTbl || "(empty sheet)"}${note}`);
	}

	// Collect any embedded images under xl/media/
	for (const k of Object.keys(files).filter((p) => p.startsWith("xl/media/")).sort()) {
		visuals.collectFromZip(files, k, `${filename} — embedded chart/image`);
	}

	const text = sheetBlocks.join("\n\n").trim();
	return {
		format: "xlsx",
		unitKind: "sheets",
		unitsTotal: sheets.length,
		text,
		outline,
		charsTotal: text.length,
		visualAssets: visuals.assets,
		unsupportedVisualCount: visuals.unsupportedCount,
		warnings,
	};
}

// ─── ODT / ODP ───────────────────────────────────────────────────────────────

function extractOdf(files: ZipFiles, filename: string, kind: "odt" | "odp"): ExtractedDocument {
	const warnings: string[] = [];
	const outline: string[] = [];
	const visuals = new VisualCollector();
	const contentXml = decodeXmlText(files["content.xml"]);
	if (!contentXml) {
		return {
			format: kind,
			unitKind: kind === "odp" ? "slides" : "pages",
			unitsTotal: 0,
			text: "",
			outline: [],
			charsTotal: 0,
			visualAssets: [],
			unsupportedVisualCount: 0,
			warnings: [`Could not find content.xml in "${filename}".`],
		};
	}

	const { document } = parseHTML(contentXml);
	const blocks: string[] = [];
	let unitCount = 0;

	if (kind === "odp") {
		const pages = Array.from(document.querySelectorAll("draw\\:page, page"));
		unitCount = pages.length;
		for (let i = 0; i < pages.length; i++) {
			const page = pages[i]!;
			const slideNo = i + 1;
			const name = page.getAttribute("draw:name") ?? `Slide ${slideNo}`;
			const lines = Array.from(page.querySelectorAll("text\\:h, text\\:p, h, p"))
				.map((el) => cleanInlineWhitespace(el.textContent ?? ""))
				.filter(Boolean);
			const imgs: string[] = [];
			for (const imgEl of Array.from(page.querySelectorAll("draw\\:image, image"))) {
				const href = imgEl.getAttribute("xlink:href");
				if (!href) continue;
				const asset = visuals.collectFromZip(files, href.replace(/^\.\//, ""), `${filename} — ${name}`);
				if (asset) imgs.push(asset.id);
			}
			if (outline.length < MAX_OUTLINE_ENTRIES) {
				outline.push(`${name}${lines[0] ? `: ${lines[0].slice(0, 80)}` : ""}`);
			}
			blocks.push(
				[
					`## ${name}`,
					...lines,
					...(imgs.length > 0 ? [`[Slide ${slideNo} embedded visuals: ${imgs.join(", ")}]`] : []),
				].join("\n\n"),
			);
		}
	} else {
		for (const el of Array.from(document.querySelectorAll("text\\:h, text\\:p, table\\:table"))) {
			const local = el.tagName.toLowerCase().split(":").pop() ?? "";
			if (local === "h") {
				const lvl = Math.min(6, Math.max(1, Number(el.getAttribute("text:outline-level") ?? 2)));
				const txt = cleanInlineWhitespace(el.textContent ?? "");
				if (txt) {
					const h = `${"#".repeat(lvl)} ${txt}`;
					if (outline.length < MAX_OUTLINE_ENTRIES) outline.push(h.slice(0, 120));
					blocks.push(h);
				}
			} else if (local === "p") {
				if (el.closest("table\\:table")) continue;
				const txt = cleanInlineWhitespace(el.textContent ?? "");
				if (txt) blocks.push(txt);
			} else if (local === "table") {
				const rows: string[][] = [];
				for (const tr of Array.from(el.querySelectorAll("table\\:table-row"))) {
					const row = Array.from(tr.querySelectorAll("table\\:table-cell")).map((tc) =>
						cleanInlineWhitespace(tc.textContent ?? ""),
					);
					if (row.length > 0) rows.push(row);
				}
				const mdTbl = formatMarkdownTable(rows);
				if (mdTbl) blocks.push(mdTbl);
			}
		}
		for (const k of Object.keys(files).filter((p) => p.startsWith("Pictures/")).sort()) {
			visuals.collectFromZip(files, k, `${filename} — embedded image`);
		}
		unitCount = Math.max(1, Math.ceil(blocks.join("\n\n").length / 2600));
	}

	if (visuals.unsupportedCount > 0) {
		warnings.push(`${visuals.unsupportedCount} legacy graphic(s) could not be rendered.`);
	}

	const text = blocks.join("\n\n").trim();
	return {
		format: kind,
		unitKind: kind === "odp" ? "slides" : "pages",
		unitsTotal: text.length === 0 && visuals.assets.length === 0 ? 0 : unitCount,
		text,
		outline,
		charsTotal: text.length,
		visualAssets: visuals.assets,
		unsupportedVisualCount: visuals.unsupportedCount,
		warnings,
	};
}

// ─── EPUB ────────────────────────────────────────────────────────────────────

function extractEpub(files: ZipFiles, filename: string): ExtractedDocument {
	const warnings: string[] = [];
	const outline: string[] = [];
	const visuals = new VisualCollector();

	if (files["META-INF/encryption.xml"]) {
		const enc = decodeXmlText(files["META-INF/encryption.xml"]);
		if (/EncryptedData/i.test(enc) && !/font/i.test(enc)) {
			return {
				format: "epub",
				unitKind: "chapters",
				unitsTotal: 0,
				text: "",
				outline: [],
				charsTotal: 0,
				visualAssets: [],
				unsupportedVisualCount: 0,
				warnings: [`"${filename}" appears to be DRM-protected and cannot be extracted.`],
			};
		}
	}

	const containerXml = decodeXmlText(files["META-INF/container.xml"]);
	let opfPath = "";
	if (containerXml) {
		const { document } = parseHTML(containerXml);
		opfPath = document.querySelector("rootfile")?.getAttribute("full-path")?.replace(/^\/+/, "") ?? "";
	}
	if (!opfPath) {
		opfPath = Object.keys(files).find((k) => k.toLowerCase().endsWith(".opf")) ?? "";
	}

	const chapterPaths: string[] = [];
	if (opfPath && files[opfPath]) {
		const { document: opfDoc } = parseHTML(decodeXmlText(files[opfPath]));
		const manifestById = new Map<string, { href: string; mediaType: string }>();
		for (const item of Array.from(opfDoc.querySelectorAll("manifest > item, item"))) {
			const id = item.getAttribute("id");
			const href = item.getAttribute("href");
			const mediaType = (item.getAttribute("media-type") ?? "").toLowerCase();
			if (id && href) {
				manifestById.set(id, { href: resolvePosixRelative(opfPath, decodeURIComponent(href)), mediaType });
			}
		}
		for (const itemref of Array.from(opfDoc.querySelectorAll("spine > itemref, itemref"))) {
			const idref = itemref.getAttribute("idref");
			const entry = idref ? manifestById.get(idref) : undefined;
			if (entry && files[entry.href] && /(xhtml|html|xml)/i.test(entry.mediaType || entry.href)) {
				chapterPaths.push(entry.href);
			}
		}
	}
	if (chapterPaths.length === 0) {
		chapterPaths.push(
			...Object.keys(files)
				.filter((k) => /\.(?:xhtml|html|htm)$/i.test(k) && !/toc\./i.test(k))
				.sort(),
		);
	}

	const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
	const chapters: string[] = [];

	for (let i = 0; i < chapterPaths.length; i++) {
		const chPath = chapterPaths[i]!;
		const html = decodeXmlText(files[chPath]);
		if (!html) continue;
		const { document: chDoc } = parseHTML(html);
		for (const bad of Array.from(chDoc.querySelectorAll("script, style, noscript, iframe"))) bad.remove();

		const chTitle =
			cleanInlineWhitespace(chDoc.querySelector("h1, h2, title")?.textContent ?? "") || `Chapter ${i + 1}`;

		// Collect embedded chapter images
		const chImgs: string[] = [];
		for (const imgEl of Array.from(chDoc.querySelectorAll("img"))) {
			const src = imgEl.getAttribute("src");
			if (!src || /^https?:|^data:/i.test(src)) continue;
			const resolvedImg = resolvePosixRelative(chPath, decodeURIComponent(src.split("#")[0]!.split("?")[0]!));
			const asset = visuals.collectFromZip(files, resolvedImg, `${filename} — ${chTitle.slice(0, 60)}`);
			if (asset) chImgs.push(asset.id);
		}

		const bodyHtml = chDoc.body?.innerHTML || html;
		const md = turndown.turndown(bodyHtml).trim();
		if (!md && chImgs.length === 0) continue;

		if (outline.length < MAX_OUTLINE_ENTRIES) {
			outline.push(`Chapter ${chapters.length + 1}: ${chTitle.slice(0, 100)}`);
		}
		const imgLine = chImgs.length > 0 ? `\n\n[Chapter visuals: ${chImgs.join(", ")}]` : "";
		chapters.push(`## ${chTitle}\n\n${md}${imgLine}`);
	}

	const text = chapters.join("\n\n---\n\n").trim();
	return {
		format: "epub",
		unitKind: "chapters",
		unitsTotal: chapters.length,
		text,
		outline,
		charsTotal: text.length,
		visualAssets: visuals.assets,
		unsupportedVisualCount: visuals.unsupportedCount,
		warnings,
	};
}

export async function extractOfficeOrEpubDocument(
	bytes: Uint8Array,
	mimeType: AttachmentMimeType,
	filename: string,
): Promise<ExtractedDocument> {
	const files = safeUnzipOfficeContainer(bytes);
	switch (mimeType) {
		case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
			return extractDocx(files, filename);
		case "application/vnd.openxmlformats-officedocument.presentationml.presentation":
			return extractPptx(files, filename);
		case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
			return extractXlsx(files, filename);
		case "application/vnd.oasis.opendocument.text":
			return extractOdf(files, filename, "odt");
		case "application/vnd.oasis.opendocument.presentation":
			return extractOdf(files, filename, "odp");
		case "application/epub+zip":
			return extractEpub(files, filename);
		default:
			return {
				format: attachmentExtensionOf(filename) || "document",
				unitKind: "pages",
				unitsTotal: 0,
				text: "",
				outline: [],
				charsTotal: 0,
				visualAssets: [],
				unsupportedVisualCount: 0,
				warnings: [`Unsupported Office/E-Book MIME type: ${mimeType}`],
			};
	}
}

// Auto-register when module is imported
registerOfficeDocumentExtractor(extractOfficeOrEpubDocument);
