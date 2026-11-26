import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { strToU8, zipSync } from "fflate";
import { storeAttachment, attachmentResponseHeaders } from "../src/server/attachments.ts";
import { extractDocumentFromBytes } from "../src/server/document-extract.ts";
import { assembleMaterialBundle } from "../src/server/material-bundle.ts";
import "../src/server/office-extract.ts";

// Valid PNG padded above MIN_VISUAL_ASSET_BYTES (2048 B)
const PNG_1X1 = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
	"base64",
);
function makeSubstantialPng(tagByte: number): Uint8Array {
	return new Uint8Array(Buffer.concat([PNG_1X1, Buffer.alloc(2_500, tagByte)]));
}

const tempDirs: string[] = [];
function mkTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-office-p2-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

function buildSampleDocx(): Uint8Array {
	return zipSync({
		"[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
		"word/_rels/document.xml.rels": strToU8(
			`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
				<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/diagram1.png"/>
				<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/legacy.emf"/>
			</Relationships>`,
		),
		"word/media/diagram1.png": makeSubstantialPng(0x31),
		"word/media/legacy.emf": new Uint8Array(3000),
		"word/document.xml": strToU8(
			`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
				<w:body>
					<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Thermodynamics</w:t></w:r></w:p>
					<w:p><w:r><w:t>First law: dU = dQ - dW.</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>HIDDEN_NOTE</w:t></w:r></w:p>
					<w:p><a:blip r:embed="rId1"/><a:blip r:embed="rId2"/></w:p>
					<w:tbl>
						<w:tr><w:tc><w:p><w:r><w:t>Symbol</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Meaning</w:t></w:r></w:p></w:tc></w:tr>
						<w:tr><w:tc><w:p><w:r><w:t>S</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Entropy</w:t></w:r></w:p></w:tc></w:tr>
					</w:tbl>
				</w:body>
			</w:document>`,
		),
	});
}

function buildSamplePptx(): Uint8Array {
	const logoPng = makeSubstantialPng(0xaa);
	const circuitPng = makeSubstantialPng(0xbb);
	const files: Record<string, Uint8Array> = {
		"[Content_Types].xml": strToU8("<Types/>"),
		"ppt/presentation.xml": strToU8(
			`<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
				<p:sldIdLst>
					<p:sldId id="256" r:id="rId1"/>
					<p:sldId id="257" r:id="rId2"/>
					<p:sldId id="258" r:id="rId3"/>
					<p:sldId id="259" r:id="rId4"/>
				</p:sldIdLst>
			</p:presentation>`,
		),
		"ppt/_rels/presentation.xml.rels": strToU8(
			`<Relationships>
				<Relationship Id="rId1" Target="slides/slide1.xml"/>
				<Relationship Id="rId2" Target="slides/slide2.xml"/>
				<Relationship Id="rId3" Target="slides/slide3.xml"/>
				<Relationship Id="rId4" Target="slides/slide4.xml"/>
			</Relationships>`,
		),
		"ppt/media/logo.png": logoPng,
		"ppt/media/circuit.png": circuitPng,
		"ppt/notesSlides/notesSlide2.xml": strToU8(
			`<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
				<p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
				<p:txBody><a:p><a:r><a:t>Remember Kirchhoff voltage law for the exam.</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
			</p:notes>`,
		),
	};
	for (let s = 1; s <= 4; s++) {
		files[`ppt/slides/slide${s}.xml`] = strToU8(
			`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
				<p:cSld><p:spTree>
					<p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Slide Title ${s}</a:t></a:r></a:p></p:txBody></p:sp>
					<p:sp><p:txBody><a:p><a:r><a:t>Key concept ${s}</a:t></a:r></a:p></p:txBody></p:sp>
					<a:blip r:embed="rIdLogo"/>
					${s === 2 ? '<a:blip r:embed="rIdCircuit"/>' : ""}
				</p:spTree></p:cSld>
			</p:sld>`,
		);
		files[`ppt/slides/_rels/slide${s}.xml.rels`] = strToU8(
			`<Relationships>
				<Relationship Id="rIdLogo" Target="../media/logo.png"/>
				${s === 2 ? '<Relationship Id="rIdCircuit" Target="../media/circuit.png"/><Relationship Id="rIdNote" Target="../notesSlides/notesSlide2.xml"/>' : ""}
			</Relationships>`,
		);
	}
	return zipSync(files);
}

function buildSampleXlsx(extraRows = 0): Uint8Array {
	return zipSync({
		"[Content_Types].xml": strToU8("<Types/>"),
		"xl/workbook.xml": strToU8(
			`<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="LabData" sheetId="1" r:id="rId1"/></sheets></workbook>`,
		),
		"xl/_rels/workbook.xml.rels": strToU8(
			`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
		),
		"xl/sharedStrings.xml": strToU8(`<sst><si><t>Time</t></si><si><t>Velocity</t></si></sst>`),
		"xl/worksheets/sheet1.xml": strToU8(
			`<worksheet><sheetData>
				<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
				<row r="2"><c r="A2"><v>2</v></c><c r="B2"><v>9.81</v></c></row>
				${Array.from({ length: extraRows }, (_, i) => `<row r="${i + 3}"><c r="A${i + 3}"><v>${i + 3}</v></c></row>`).join("")}
			</sheetData></worksheet>`,
		),
	});
}

function buildSampleEpub(): Uint8Array {
	return zipSync({
		mimetype: strToU8("application/epub+zip"),
		"META-INF/container.xml": strToU8(
			`<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
		),
		"OEBPS/content.opf": strToU8(
			`<package>
				<manifest>
					<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
					<item id="fig1" href="images/fig1.png" media-type="image/png"/>
				</manifest>
				<spine><itemref idref="ch1"/></spine>
			</package>`,
		),
		"OEBPS/ch1.xhtml": strToU8(
			`<html><body><h1>Graph Theory</h1><p>Euler proved the Konigsberg bridges theorem.</p><img src="images/fig1.png"/></body></html>`,
		),
		"OEBPS/images/fig1.png": makeSubstantialPng(0xcc),
	});
}

describe("Phase 2: Office & E-Book extraction, embedded visual assets, and transparent Vision coverage", () => {
	it("sniffs, stores, and extracts DOCX with headings, Markdown tables, visual assets, and EMF warnings while skipping hidden w:vanish runs", async () => {
		const dataDir = mkTempDir();
		const docx = buildSampleDocx();
		const stored = storeAttachment({ bytes: docx, filename: "thermo.docx", dataDir });
		assert.equal(stored.ref.kind, "document");
		assert.equal(stored.ref.mimeType, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
		assert.match(attachmentResponseHeaders(stored.meta)["Content-Disposition"] ?? "", /^attachment;/);

		const doc = await extractDocumentFromBytes(docx, stored.ref.mimeType, "thermo.docx");
		assert.equal(doc.format, "docx");
		assert.match(doc.text, /# Thermodynamics/);
		assert.match(doc.text, /First law: dU = dQ - dW/);
		assert.doesNotMatch(doc.text, /HIDDEN_NOTE/);
		assert.match(doc.text, /\| Symbol \| Meaning \|/);
		assert.match(doc.text, /\| S \| Entropy \|/);
		assert.equal(doc.visualAssets.length, 1);
		assert.equal(doc.unsupportedVisualCount, 1);
		assert(doc.warnings.some((w) => /EMF\/WMF/i.test(w)));
	});

	it("extracts PPTX slides in order with speaker notes, deduplicates repeated master logos, and anchors diagrams to their slide", async () => {
		const dataDir = mkTempDir();
		const pptx = buildSamplePptx();
		const stored = storeAttachment({ bytes: pptx, filename: "circuits.pptx", dataDir });
		assert.equal(stored.ref.mimeType, "application/vnd.openxmlformats-officedocument.presentationml.presentation");

		const doc = await extractDocumentFromBytes(pptx, stored.ref.mimeType, "circuits.pptx");
		assert.equal(doc.format, "pptx");
		assert.equal(doc.unitKind, "slides");
		assert.equal(doc.unitsTotal, 4);
		assert.match(doc.text, /## Slide 2: Slide Title 2/);
		assert.match(doc.text, /\[Speaker Notes\]\nRemember Kirchhoff voltage law/);
		// Logo appeared on all 4 slides -> skipped! Only circuit.png on Slide 2 is extracted!
		assert.equal(doc.visualAssets.length, 1);
		assert.match(doc.visualAssets[0]!.label, /Slide 2/);

		// Check transparent coverage with and without Vision model
		const withVision = await assembleMaterialBundle(
			[{ sourceKind: "attachment", sourceId: stored.ref.id, displayName: stored.ref.filename }],
			{ maxTextChars: 30_000, maxImages: 8, supportsVision: true, dataDir },
		);
		assert.equal(withVision.images.length, 1);
		assert.equal(withVision.coverage[0]!.status, "full");
		assert.equal(withVision.coverage[0]!.visualAssetsInspected, 1);

		const withoutVision = await assembleMaterialBundle(
			[{ sourceKind: "attachment", sourceId: stored.ref.id, displayName: stored.ref.filename }],
			{ maxTextChars: 30_000, maxImages: 8, supportsVision: false, dataDir },
		);
		assert.equal(withoutVision.images.length, 0);
		assert.equal(withoutVision.coverage[0]!.status, "text_only_no_vision");
		assert.equal(withoutVision.coverage[0]!.visualSkippedReason, "no_vision_model");
	});

	it("extracts XLSX tables and EPUB chapters + images, and reports DRM EPUBs honestly", async () => {
		const dataDir = mkTempDir();
		const xlsx = buildSampleXlsx();
		const storedXlsx = storeAttachment({ bytes: xlsx, filename: "lab.xlsx", dataDir });
		const xDoc = await extractDocumentFromBytes(xlsx, storedXlsx.ref.mimeType, "lab.xlsx");
		assert.equal(xDoc.unitKind, "sheets");
		assert.match(xDoc.text, /## Sheet: LabData/);
		assert.match(xDoc.text, /\| Time \| Velocity \|/);
		assert.match(xDoc.text, /\| 2 \| 9\.81 \|/);

		const epub = buildSampleEpub();
		const storedEpub = storeAttachment({ bytes: epub, filename: "graphs.epub", dataDir });
		const eDoc = await extractDocumentFromBytes(epub, storedEpub.ref.mimeType, "graphs.epub");
		assert.equal(eDoc.unitKind, "chapters");
		assert.equal(eDoc.unitsTotal, 1);
		assert.match(eDoc.text, /Konigsberg bridges/);
		assert.equal(eDoc.visualAssets.length, 1);

		const drmEpub = zipSync({
			mimetype: strToU8("application/epub+zip"),
			"META-INF/container.xml": strToU8("<container/>"),
			"META-INF/encryption.xml": strToU8("<encryption><EncryptedData/></encryption>"),
		});
		const drmDoc = await extractDocumentFromBytes(drmEpub, "application/epub+zip", "locked.epub");
		assert.equal(drmDoc.unitsTotal, 0);
		assert(drmDoc.warnings.some((w) => /DRM/i.test(w)));
	});
});

it("material coverage reports an extraction-capped spreadsheet as partial", async () => {
	const bytes = buildSampleXlsx(199);
	const bundle = await assembleMaterialBundle(
		[{ sourceKind: "attachment", sourceId: "sheet", displayName: "sheet.xlsx", bytes,
			mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }],
		{ maxTextChars: 100_000, maxImages: 0, supportsVision: false },
	);
	assert.equal(bundle.coverage[0]?.status, "partial_budget");
	assert.match(bundle.coverage[0]?.warnings.join(" ") ?? "", /201 rows/);
});
