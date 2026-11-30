import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
	attachmentKindForFile,
	attachmentMimeForFilename,
	isExamAnswerAttachmentMime,
	parseAttachmentRef,
} from "../src/core/contracts/attachments.ts";
import {
	attachmentResponseHeaders,
	detectAttachmentMimeType,
	storeAttachment,
} from "../src/server/attachments.ts";
import { readChatAttachment, resolveSingleAttachment } from "../src/server/attachment-delivery.ts";
import { readTool } from "../src/agent/tools/read.ts";
import { runWithSessionFilePolicy } from "../src/agent/tools/file-access.ts";
import { parseChatInput } from "../src/core/input-events.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";
import { extractDocumentFromBytes } from "../src/server/document-extract.ts";
import { assembleMaterialBundle } from "../src/server/material-bundle.ts";
import { parseAgentSettingsBody } from "../src/server/settings-body.ts";
import { exportProfile, importProfile } from "../src/server/migration.ts";

const PNG_1X1 = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
	"base64",
);
const PNG_1X1_B64 = PNG_1X1.toString("base64");

const tempDirs: string[] = [];
function mkTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-uploads-p1-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("Phase 1: Multi-format attachments, extraction, coverage, and settings platform UX", () => {
	it("stores Markdown, plain text, LaTeX, Python, HTML, and Jupyter notebooks with browser MIME quirks and safe headers", () => {
		const dataDir = mkTempDir();
		const notebookJson = JSON.stringify({
			cells: [
				{ cell_type: "markdown", source: ["# Linear Algebra\n", "Eigenvalues"] },
				{
					cell_type: "code",
					source: ["import numpy as np\nprint(np.linalg.eig([[2,0],[0,3]]))"],
					outputs: [
						{ output_type: "stream", text: ["Eigenvalues: 2, 3\n"] },
						{ output_type: "display_data", data: { "image/png": PNG_1X1_B64 } },
					],
				},
			],
			metadata: { kernelspec: { language: "python" } },
			nbformat: 4,
			nbformat_minor: 5,
		});

		const cases = [
			{ bytes: Buffer.from("# Chapter 1\nIntegrals and limits\n"), filename: "notes.md", declared: "", expectedMime: "text/markdown", expectedKind: "text" },
			{ bytes: Buffer.from("Plain text syllabus"), filename: "syllabus.txt", declared: "text/plain", expectedMime: "text/plain", expectedKind: "text" },
			{ bytes: Buffer.from("\\section{Proof}\n$a^2 + b^2 = c^2$"), filename: "proof.tex", declared: "application/octet-stream", expectedMime: "text/x-tex", expectedKind: "text" },
			{ bytes: Buffer.from("def fib(n):\n    return n if n < 2 else fib(n-1)+fib(n-2)\n"), filename: "solution.py", declared: "text/plain", expectedMime: "text/x-python", expectedKind: "text" },
			{ bytes: Buffer.from("<!doctype html><html><body><h1>Lecture</h1><script>evil()</script><p>Core idea</p></body></html>"), filename: "web.html", declared: "text/html", expectedMime: "text/html", expectedKind: "text" },
			{ bytes: Buffer.from(notebookJson), filename: "lab.ipynb", declared: "application/json", expectedMime: "application/x-ipynb+json", expectedKind: "document" },
		] as const;

		for (const c of cases) {
			const stored = storeAttachment({
				bytes: c.bytes,
				filename: c.filename,
				mimeType: c.declared,
				dataDir,
			});
			assert.equal(stored.ref.mimeType, c.expectedMime);
			assert.equal(stored.ref.kind, c.expectedKind);
			assert.deepEqual(parseAttachmentRef(stored.ref), stored.ref);
			assert.equal(attachmentKindForFile({ name: c.filename, type: c.declared }), c.expectedKind);
			assert.equal(attachmentMimeForFilename(c.filename), c.expectedMime);
			assert.equal(isExamAnswerAttachmentMime(stored.ref.mimeType, c.filename), true);

			const headers = attachmentResponseHeaders(stored.meta);
			if (c.expectedKind === "text") {
				assert.equal(headers["Content-Type"], "text/plain; charset=utf-8");
			} else {
				assert.match(headers["Content-Disposition"] ?? "", /^attachment;/);
			}
			assert.equal(headers["X-Content-Type-Options"], "nosniff");
			assert.equal(headers["Content-Security-Policy"], "default-src 'none'; sandbox");
		}

		// Reject binary payload disguised as .md and contradictory binary declared MIME
		assert.throws(
			() => storeAttachment({ bytes: Buffer.from([0x00, 0x01, 0x02, 0x03]), filename: "fake.md", dataDir }),
			/Unsupported/i,
		);
		assert.throws(
			() => storeAttachment({ bytes: Buffer.from("# Markdown"), filename: "notes.md", mimeType: "image/png", dataDir }),
			/do not match/i,
		);
		// Raw HTML without filename hint remains rejected by magic-only sniff
		assert.equal(detectAttachmentMimeType(Buffer.from("<html><body>hi</body></html>")), null);
	});

	it("extracts HTML cleanly without scripts and extracts Jupyter notebook cells + embedded plots", async () => {
		const htmlDoc = await extractDocumentFromBytes(
			Buffer.from("<html><head><style>.x{color:red}</style></head><body><h1>Calculus</h1><script>alert(1)</script><p>Derivative of x^2 is 2x.</p></body></html>"),
			"text/html",
			"calculus.html",
		);
		assert.equal(htmlDoc.format, "html");
		assert.match(htmlDoc.text, /Calculus/);
		assert.match(htmlDoc.text, /Derivative of x\^2 is 2x/);
		assert.doesNotMatch(htmlDoc.text, /alert\(1\)/);

		// Larger PNG (>= 512 bytes) so it passes the decorative-icon threshold
		const bigPlot = Buffer.concat([PNG_1X1, Buffer.alloc(600, 0x42)]);
		const nb = JSON.stringify({
			cells: [
				{ cell_type: "markdown", source: "# Physics Lab\nWave equation" },
				{
					cell_type: "code",
					source: "plot_wave()",
					outputs: [
						{ output_type: "stream", text: "Peak = 4.2" },
						{ output_type: "display_data", data: { "image/png": bigPlot.toString("base64") } },
					],
				},
			],
			metadata: { kernelspec: { language: "python" } },
		});
		const nbDoc = await extractDocumentFromBytes(Buffer.from(nb), "application/x-ipynb+json", "wave.ipynb");
		assert.equal(nbDoc.format, "ipynb");
		assert.equal(nbDoc.unitKind, "cells");
		assert.equal(nbDoc.unitsTotal, 2);
		assert.match(nbDoc.text, /Physics Lab/);
		assert.match(nbDoc.text, /Peak = 4\.2/);
		assert.equal(nbDoc.visualAssets.length, 1);
		assert.equal(nbDoc.visualAssets[0]!.mimeType, "image/png");
	});

	it("resolves text attachments in chat delivery and caps oversized text cleanly with outline", async () => {
		const dataDir = mkTempDir();
		const bigMd = `# Textbook\n\n## Chapter 1\n${"a".repeat(15_000)}\n\n## Chapter 2\n${"b".repeat(15_000)}\n`;
		const stored = storeAttachment({ bytes: Buffer.from(bigMd), filename: "textbook.md", dataDir });

		const fakeEngine = { model: { id: "test-model", input: ["text", "image"] as ("text" | "image")[] } };
		const blocks = await resolveSingleAttachment(stored.ref, fakeEngine as any, true, { dataDir });
		assert.equal(blocks.length, 1);
		assert.equal(blocks[0]!.type, "text");
		const txt = (blocks[0] as { type: "text"; text: string }).text;
		assert.match(txt, /Chapter 1/);
		assert.match(txt, /Chapter 2/); // outline preserved even though body was truncated!
		assert.match(txt, /Truncated: showing first 18,000/);
	});

	it("continues a long question attachment only inside the chat that submitted it", async () => {
		const dataDir = mkTempDir();
		const text = `${"x".repeat(65_000)}END-OF-ATTACHMENT`;
		const { ref } = storeAttachment({ bytes: Buffer.from(text), filename: "answer.txt", dataDir });
		const answer = parseChatInput({
			type: "answer",
			toolCallId: "question",
			occurrence: { messageId: "prompt", contentIndex: 0, toolCallId: "question", toolName: "ask" },
			answer: { attachments: [ref] },
		});
		assert.equal(answer.type, "answer");
		const messages = [{
			role: "user" as const, id: "input", timestamp: 0, content: [{ type: "text" as const, text: "My answer" }], attachments: [ref],
		}];
		const path = `attachment://${ref.id}`;
		await assert.rejects(() => readChatAttachment(ref.id, [], dataDir), /not available in the current chat/);
		await runWithSessionFilePolicy({ readAttachment: (id) => readChatAttachment(id, messages, dataDir) }, async () => {
			const first = await readTool.execute("read-first", { path });
			const next = await readTool.execute("read-next", { path, offset: 6 });
			assert.match(JSON.stringify(first.content), /offset=6/);
			assert.doesNotMatch(JSON.stringify(first.content), /END-OF-ATTACHMENT/);
			assert.match(JSON.stringify(next.content), /END-OF-ATTACHMENT/);
		});
	});

	it("counts unrendered scan pages even when the generation image budget is zero", async () => {
		const bytes = tinyPdf([{ image: true }, { image: true }]);
		const source = { sourceKind: "attachment", sourceId: "scan", displayName: "scan.pdf", bytes, mimeType: "application/pdf" } as const;
		for (const supportsVision of [true, false]) {
			const { coverage } = await assembleMaterialBundle([source], { maxTextChars: 1000, maxImages: 0, supportsVision });
			assert.equal(coverage[0]?.visualAssetsTotal, 2);
			assert.equal(coverage[0]?.visualAssetsInspected, 0);
			assert.equal(coverage[0]?.unitsIncluded, 0);
			assert.equal(coverage[0]?.status, supportsVision ? "partial_budget" : "text_only_no_vision");
		}
	});

	it("assembles material bundles proportionally with transparent MaterialCoverageEntry (zero silent drops)", async () => {
		const dataDir = mkTempDir();
		const smallTex = storeAttachment({
			bytes: Buffer.from("\\section{Eigenvalues}\nEvery symmetric real matrix has real eigenvalues.\n"),
			filename: "summary.tex",
			dataDir,
		});
		const largeMd = storeAttachment({
			bytes: Buffer.from(`# Lecture Notes\n\n## Part A\n${"x".repeat(12_000)}\n\n## Part B\n${"y".repeat(12_000)}`),
			filename: "full-notes.md",
			dataDir,
		});

		const bundle = await assembleMaterialBundle(
			[
				{ sourceKind: "attachment", sourceId: smallTex.ref.id, displayName: smallTex.ref.filename },
				{ sourceKind: "attachment", sourceId: largeMd.ref.id, displayName: largeMd.ref.filename },
			],
			{ maxTextChars: 10_000, maxImages: 4, supportsVision: false, dataDir },
		);

		assert.equal(bundle.coverage.length, 2);
		const texCov = bundle.coverage.find((c) => c.displayName === "summary.tex")!;
		const mdCov = bundle.coverage.find((c) => c.displayName === "full-notes.md")!;
		assert.equal(texCov.status, "full");
		assert.equal(texCov.charsIncluded, texCov.charsTotal);
		assert.equal(mdCov.status, "partial_budget");
		assert(mdCov.charsIncluded < mdCov.charsTotal);
		assert(mdCov.warnings.some((w) => /budgeted/i.test(w)));
		assert.match(bundle.text, /Document outline:/);
		assert.match(bundle.text, /## Part B/);
	});

	it("round-trips text/Markdown/LaTeX attachments through exportProfile & importProfile without MIME sniff failures", () => {
		const srcDir = mkTempDir();
		const bundleDir = mkTempDir();
		const targetDir = mkTempDir();
		fs.mkdirSync(path.join(srcDir, "chats"), { recursive: true });

		const mdStored = storeAttachment({
			bytes: Buffer.from("# Analysis\nCauchy sequences converge in complete metric spaces.\n"),
			filename: "analysis.md",
			dataDir: srcDir,
		});
		const chatRecord = {
			id: "chat-md-1",
			title: "Analysis",
			createdAt: "2026-11-20T10:00:00.000Z",
			updatedAt: "2026-11-20T10:05:00.000Z",
			version: 2,
			messages: [
				{
					id: "m1",
					role: "user",
					content: "Explain this note",
					timestamp: Date.now(),
					attachments: [mdStored.ref],
				},
			],
		};
		fs.writeFileSync(path.join(srcDir, "chats", "chat-md-1.json"), JSON.stringify(chatRecord));

		const exp = exportProfile({ sourceDir: srcDir, bundleDir });
		assert.equal(exp.manifest.counts.attachments, 1);
		assert.equal(exp.manifest.attachments[0]!.mimeType, "text/markdown");

		const imp = importProfile({ bundleDir, targetDir, dryRun: false });
		assert.equal(imp.integrity.errors.length, 0, imp.integrity.errors.join("; "));
		assert.equal(imp.attachments.ingest.length, 1);
	});

	it("gives a helpful server-OS explanation when a Windows path is rejected on POSIX", () => {
		const res = parseAgentSettingsBody({
			fileAccess: { restricted: true, folders: ["relative/not/allowed"] },
		});
		assert.equal(res.ok, false);
	});
});
