import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { PracticeReportView } from "../src/core/practice-report.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-practice-pdf-"));
process.env.LH_DATA_DIR = dir;
process.env.LH_AUTH_FILE = path.join(dir, "auth.json");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(dir, { recursive: true, force: true });
});
assert.equal(bootstrapProfileStorage(dir).ok, true);

const { renderPracticeReportHtml } = await import("../src/server/practice-report-pdf.ts");
const { storeAttachment } = await import("../src/server/attachments.ts");

const ALT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const NEU = Buffer.from("NEU").toString("base64");

function fixture(): PracticeReportView {
	const summary = {
		chatId: "current", title: "Today's work", createdAt: "2026-12-30", difficulty: "Easy",
		subject: "Math", topic: "Algebra", spanMs: null, total: 2,
		counts: { corrected: 1, open: 1, independent: 0, assisted: 0, unsolved: 0, uncertain: 0, excluded: 0 },
	};
	const common = { assisted: false, adjusted: false, competencyIds: [], activeMs: null };
	const image = storeAttachment({ bytes: Buffer.from(ALT, "base64"), filename: "sent.png" });
	return {
		revision: "r1", review: { note: "Private reflection", markedKeys: [] },
		comparison: { ...summary, title: "Earlier session", chatId: "previous" },
		report: {
			...summary, strengths: [], difficulties: [], priorityKey: null, next: null,
			items: [{
				...common, key: "a", problemCallId: "a", index: 1, group: "corrected", status: "concluded",
				statement: "$$" + "x+".repeat(70) + "x=71$$",
				answers: [
					{ messageId: "1", text: 'First <img src="https://invalid/" onerror="alert()">', images: [{ type: "image", mimeType: "image/png", data: ALT }], attachments: [] },
					{ messageId: "2", text: "Revised", images: [], attachments: [image.ref, { ...image.ref, id: "0".repeat(64), filename: "lost.png" }] },
				],
				help: [{ label: "Hint", text: "Collect terms", images: [] }], solution: "Released solution",
			}, {
				...common, key: "b", problemCallId: "b", index: 2, group: "open", status: "open",
				statement: "Still open", answers: [], help: [], solution: "SECRET",
			}],
		},
	};
}

test("print uses only historical submissions, released corrections and explicitly selected notes", () => {
	const view = { ...fixture(), localSheet: NEU };
	const html = renderPracticeReportHtml(view, false);
	assert.equal(html.split("data:image/png;base64," + ALT).length, 3);
	assert.ok(!html.includes("base64," + NEU));
	assert.ok(!/SECRET|Private reflection|<img src="https|<script/i.test(html));
	assert.ok(html.includes("&lt;img") && html.includes("lost.png") && html.includes("unavailable"));
	assert.ok(html.includes("Earlier session") && html.includes('class="katex"') && html.includes("data:font/woff2"));
	assert.ok(/First[\s\S]*Revised[\s\S]*Collect terms[\s\S]*Released solution[\s\S]*Still open/.test(html));
	assert.ok(renderPracticeReportHtml(view, true).includes("Private reflection"));
});

test("Chromium prints the confirmed images and long answers on A4 with the formula inside the margins", async t => {
	const { resolveChromeExecutablePath } = await import("../src/agent/subagents/headless.ts");
	if (!resolveChromeExecutablePath()) return t.skip("No system Chromium");
	const { renderHtmlToPdfBuffer } = await import("../src/server/print-pdf.ts");
	const view = fixture();
	view.report.items[0]!.answers[1]!.text += "\nWorking".repeat(90) + "\nLast line";
	const pdf = await renderHtmlToPdfBuffer(renderPracticeReportHtml(view, false));
	assert.ok(pdf);
	const { getDocument, OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const loading = getDocument({ data: new Uint8Array(pdf) });
	try {
		const doc = await loading.promise;
		assert.ok(doc.numPages > 1);
		let images = 0;
		let content = "";
		for (let n = 1; n <= doc.numPages; n++) {
			const page = await doc.getPage(n);
			const { width, height } = page.getViewport({ scale: 1 });
			assert.ok(Math.abs(width - 595) < 2 && Math.abs(height - 842) < 2);
			for (const item of (await page.getTextContent()).items) {
				if (!("str" in item)) continue;
				content += item.str;
				if (item.str.trim()) assert.ok(item.transform[4] + item.width < width - 35, item.str);
			}
			const ops = await page.getOperatorList();
			images += ops.fnArray.filter(op => op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject).length;
		}
		assert.equal(images, 2);
		assert.match(content, /71.*Last line.*Released solution.*Still open/s);
		assert.doesNotMatch(content, /SECRET|Private reflection/);
	} finally {
		await loading.destroy();
	}
});

test("a file confirmed unavailable stays unavailable even if present at print time", () => {
	const view = fixture();
	const answer = view.report.items[0]!.answers[1]!;
	answer.missingAttachmentIds = [answer.attachments[0]!.id];
	const html = renderPracticeReportHtml(view, false);
	assert.ok(html.includes("sent.png · unavailable"));
	assert.equal(html.split("data:image/png;base64,").length, 2);
});

test("POST checks revision and serves only saved, opted-in notes in the printable fallback", async () => {
	const { POST } = await import("../app/api/chats/[id]/practice/report.pdf/route.ts");
	const { stores } = await import("../src/server/stores.ts");
	const { patchPracticeReport, readPracticeReport } = await import("../src/server/practice-report.ts");
	const { id } = stores.chatStore.createChat("Practice", "practice", { subject: "Math", topic: "Algebra" });
	const original = readPracticeReport(id);
	const { revision } = patchPracticeReport(id, { revision: original.revision, note: "Saved note" });
	const post = (body: object) => POST(new Request("http://localhost/report.pdf", {
		method: "POST", body: JSON.stringify(body),
	}), { params: Promise.resolve({ id }) });
	assert.equal((await post({ revision: original.revision })).status, 409);
	assert.equal((await post({ revision, includeNote: "true" })).status, 400);
	assert.equal((await post({ revision, compareId: id })).status, 404);
	const html = await post({ revision, format: "html" });
	assert.equal(html.status, 200);
	assert.equal(html.headers.get("Cache-Control"), "no-store");
	assert.equal(html.headers.get("X-LH-PDF-Fallback"), "html");
	assert.match(html.headers.get("Content-Type")!, /^text\/html/);
	assert.ok(!(await html.text()).includes("Saved note"));
	assert.ok((await (await post({ revision, format: "html", includeNote: true })).text()).includes("Saved note"));
	const { resolveChromeExecutablePath } = await import("../src/agent/subagents/headless.ts");
	const result = await post({ revision });
	if (resolveChromeExecutablePath()) {
		assert.equal(result.headers.get("Content-Type"), "application/pdf");
		assert.equal(Buffer.from(await result.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
	} else {
		assert.equal(result.headers.get("X-LH-PDF-Fallback"), "html");
	}
});
