import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-d02-tools-"));
process.env.LH_DATA_DIR = tempDir;
process.env.LH_AUTH_FILE = path.join(tempDir, "auth.json");

const { createGoalMaterialTools } = await import("../src/server/goal-material-tools.ts");
const { collectSourceExcerptsFromMessages, evaluateSourceReference, serializeSourceReference } = await import("../src/core/source-references.ts");
type SourceExcerpt = import("../src/core/source-references.ts").SourceExcerpt;
type AgentTool = { execute: (id: string, input: Record<string, unknown>, signal?: AbortSignal) => Promise<{ content: unknown[]; details: unknown }> };

after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

const textOf = (result: { content: unknown[] }) =>
	(result.content as Array<{ type: string; text?: string }>).filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n");

describe("D02: read_material_pages creates receipts only for the excerpt actually returned", () => {
	it("records a PDF page receipt pinned to the bytes read, with a canonical source link", async () => {
		const pdf = tinyPdf([
			{ runs: [{ text: "First page hidden fact.", x: 50, y: 700 }] },
			{ runs: [{ text: "Energy is conserved in a closed system.", x: 50, y: 700 }] },
			{ runs: [{ text: "Third page extra.", x: 50, y: 700 }] },
		]);
		const inspected: unknown[] = [];
		const tools = createGoalMaterialTools([{
			sourceKind: "library_file",
			sourceId: "lib_f_pdfreader01",
			displayName: "library://notes/script.pdf",
			mimeType: "application/pdf",
			bytes: pdf,
		}], {
			supportsVision: false,
			onMaterialInspected: (info) => inspected.push(info),
		});
		const result = await (tools.read_material_pages as AgentTool).execute("tc_read_pdf", { source: "lib_f_pdfreader01", pages: "2" });
		const details = result.details as { ok?: boolean; sourceExcerpts?: SourceExcerpt[] };
		assert.equal(details.ok, true);
		assert.equal(details.sourceExcerpts?.length, 1);
		const receipt = details.sourceExcerpts![0]!;
		assert.equal(receipt.unit, "page");
		assert.equal(receipt.page, 2);
		assert.equal(receipt.sourceKind, "library_file");
		assert.equal(receipt.sourceId, "lib_f_pdfreader01");
		assert.equal(receipt.displayName, "library://notes/script.pdf");
		assert.match(receipt.id, /^src_[a-f0-9]{16,64}$/);
		assert.equal(receipt.versionHash, createHash("sha256").update(pdf).digest("hex"));
		assert.match(receipt.text, /Energy is conserved/);
		assert.equal(receipt.charStart, 0);
		assert.equal(receipt.charEnd, receipt.text.length);
		assert.ok(!receipt.text.includes("First page hidden fact"));
		assert.ok(!receipt.text.includes("Third page extra"));
		const text = textOf(result);
		assert.match(text, /--- Page 2 \(text\) ---/);
		assert.ok(text.includes(serializeSourceReference(receipt.id)), "tool text carries the exact canonical source link");
		assert.ok(text.includes("First") === false);
		assert.equal(inspected.length, 1);

		const fromMessages = collectSourceExcerptsFromMessages([
			{ role: "toolResult", toolName: "read_material_pages", isError: false, details },
		] as never);
		assert.deepEqual(fromMessages, [receipt]);
	});

	it("records only the returned slice of a text document, including offset and version", async () => {
		const content = `0123456789${"A".repeat(500)}${"TAIL-SECRET".repeat(100)}`;
		const bytes = new TextEncoder().encode(content);
		const tools = createGoalMaterialTools([{
			sourceKind: "attachment",
			sourceId: "e".repeat(64),
			displayName: "notes.txt",
			mimeType: "text/plain",
			bytes,
		}], { supportsVision: false });
		const result = await (tools.read_material_pages as AgentTool).execute("tc_read_text", {
			source: "notes.txt",
			offsetChars: 10,
			maxChars: 500,
		});
		const details = result.details as { ok?: boolean; sourceExcerpts?: SourceExcerpt[] };
		const receipt = details.sourceExcerpts?.[0];
		assert.ok(receipt, "a text slice produces a receipt");
		assert.equal(receipt.unit, "text");
		assert.equal(receipt.page, undefined);
		assert.equal(receipt.charStart, 10);
		assert.equal(receipt.charEnd, 510);
		assert.equal(receipt.text, "A".repeat(500));
		assert.equal(receipt.text.length, 500);
		assert.equal(receipt.versionHash, createHash("sha256").update(bytes).digest("hex"));
		assert.ok(!receipt.text.includes("TAIL-SECRET"));
		assert.ok(textOf(result).includes(serializeSourceReference(receipt.id)));
	});

	it("records an image receipt without inventing a page number", async () => {
		const png = Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
			"base64",
		);
		const tools = createGoalMaterialTools([{
			sourceKind: "library_file",
			sourceId: "lib_f_imagereader01",
			displayName: "library://notes/scan.png",
			mimeType: "image/png",
			bytes: png,
		}], { supportsVision: true });
		const result = await (tools.read_material_pages as AgentTool).execute("tc_read_image", { source: "lib_f_imagereader01" });
		const details = result.details as { ok?: boolean; sourceExcerpts?: SourceExcerpt[] };
		assert.equal(details.ok, true);
		const receipt = details.sourceExcerpts?.[0];
		assert.ok(receipt, "image read returns a receipt");
		assert.equal(receipt.unit, "image");
		assert.equal(receipt.visual, true);
		assert.equal(receipt.page, undefined);
		assert.equal("page" in receipt, false, "images have no page number");
		assert.equal(receipt.text, "");
		assert.ok(textOf(result).includes(serializeSourceReference(receipt.id)));

		const versionHash = createHash("sha256").update(png).digest("hex");
		const imageSnapshot = {
			version: 1 as const,
			status: "ok" as const,
			sourceKind: "library_file" as const,
			sourceId: "lib_f_imagereader01",
			displayName: "library://notes/scan.png",
			name: "scan.png",
			mimeType: "image/png",
			versionHash,
			unitKind: "images" as const,
			unitsTotal: 1,
			visual: true,
			text: "",
			pages: [{ page: 1, text: "", classification: "image", visual: true }],
			warnings: [],
		};
		const resolved = evaluateSourceReference({
			excerpt: receipt,
			meta: imageSnapshot,
			snapshot: imageSnapshot,
			access: { mode: "all", allowedIds: [] },
		});
		assert.equal(resolved.status, "ready");
		assert.equal(resolved.match?.status, "exact");
		assert.equal(resolved.match && "page" in resolved.match, false);
	});

	it("does not create receipts or links for search results or failed reads", async () => {
		const bytes = new TextEncoder().encode("Searchable sentence about entropy.");
		const tools = createGoalMaterialTools([{
			sourceKind: "library_file",
			sourceId: "lib_f_textsearch01",
			displayName: "library://notes/entropy.md",
			mimeType: "text/markdown",
			bytes,
		}], { supportsVision: false });
		const search = await (tools.search_study_material as AgentTool).execute("tc_search", { query: "entropy" });
		const searchDetails = search.details as { ok?: boolean; sourceExcerpts?: unknown };
		assert.equal(searchDetails.ok, true);
		assert.equal(searchDetails.sourceExcerpts, undefined);
		assert.doesNotMatch(textOf(search), /lh-source:/);
		const denied = await (tools.read_material_pages as AgentTool).execute("tc_denied", { source: "unknown-file" });
		const deniedDetails = denied.details as { ok?: boolean; sourceExcerpts?: unknown };
		assert.equal(deniedDetails.ok, false);
		assert.equal(deniedDetails.sourceExcerpts, undefined);
		assert.doesNotMatch(textOf(denied), /lh-source:/);
	});
});
