import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { strToU8, zipSync } from "fflate";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-d02-docs-"));
process.env.LH_DATA_DIR = tempDir;
process.env.LH_AUTH_FILE = path.join(tempDir, "auth.json");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
bootstrapProfileStorage(tempDir);

const { createLibraryFolder, deleteLibraryEntry, moveOrRenameLibraryEntry, uploadToLibrary } = await import("../src/server/library.ts");
const { storeAttachment } = await import("../src/server/attachments.ts");
const { loadSourceDocument, loadSourceDocumentMeta, renderSourceDocumentPage } = await import("../src/server/source-documents.ts");
const { createGoalMaterialTools } = await import("../src/server/goal-material-tools.ts");
const { evaluateSourceReference, serializeSourceReference, collectSourceReferences } = await import("../src/core/source-references.ts");

function storeRawAttachment(bytes: Uint8Array, filename: string, mimeType: string): string {
	const id = createHash("sha256").update(bytes).digest("hex");
	const root = path.join(tempDir, "attachments");
	const dir = path.join(root, id);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, filename), bytes);
	fs.writeFileSync(path.join(root, `${id}.meta.json`), JSON.stringify({
		id,
		filename,
		mimeType,
		sizeBytes: bytes.byteLength,
		createdAt: new Date().toISOString(),
	}));
	return id;
}

const PNG_1X1 = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
	"base64",
);

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("D02: document snapshots for local reading and excerpt verification", () => {
	it("reads literal PDF page text without formatting markers and declines generated office text", async () => {
		const { loadLiteralSource } = await import("../src/server/source-documents.ts");
		const pdf = tinyPdf([{ runs: [{ text: "Alpha", x: 50, y: 700 }] }, { runs: [{ text: "Beta", x: 50, y: 700 }] }]);
		const id = storeRawAttachment(pdf, "notes.pdf", "application/pdf");
		const literal = await loadLiteralSource("attachment", id);
		assert.deepEqual(literal?.units.map(u => [u.page, u.text.trim()]), [[1, "Alpha"], [2, "Beta"]]);
		const slides = storeRawAttachment(strToU8("Slide 1"), "lesson.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation");
		assert.equal(await loadLiteralSource("attachment", slides), null);
	});

	it("rejects a broken image in both metadata and snapshot reads", async () => {
		const id = storeRawAttachment(PNG_1X1.subarray(0, 20), "broken.png", "image/png");
		assert.equal((await loadSourceDocumentMeta("attachment", id)).status, "unreadable");
		assert.equal((await loadSourceDocument("attachment", id)).status, "unreadable");
	});

	it("loads a library PDF as page snapshots with version, ancestor grants and page text", async () => {
		const folder = await createLibraryFolder({ name: "Physics", dataDir: tempDir });
		const pdf = tinyPdf([
			{ runs: [{ text: "Warmup page.", x: 50, y: 700 }] },
			{ runs: [{ text: "Energy is conserved in a closed system.", x: 50, y: 700 }] },
			{ runs: [{ text: "Entropy grows.", x: 50, y: 700 }] },
		]);
		const { added } = await uploadToLibrary({
			files: [{ relativePath: "script.pdf", bytes: pdf }],
			parentId: folder.id,
			dataDir: tempDir,
		});
		const entry = added[0]!;
		const meta = await loadSourceDocumentMeta("library_file", entry.id, { dataDir: tempDir });
		assert.equal(meta.status, "ok");
		if (meta.status !== "ok") return;
		assert.equal(meta.sourceId, entry.id);
		assert.equal(meta.name, "script.pdf");
		assert.equal(meta.displayName, "library://Physics/script.pdf");
		assert.equal(meta.mimeType, "application/pdf");
		assert.equal(meta.versionHash, createHash("sha256").update(pdf).digest("hex"));
		assert.equal(meta.unitKind, "pages");
		assert.equal(meta.unitsTotal, 3);
		assert.deepEqual(meta.libraryAncestorIds, [entry.id, folder.id]);

		const snapshot = await loadSourceDocument("library_file", entry.id, { dataDir: tempDir });
		assert.equal(snapshot.status, "ok");
		if (snapshot.status !== "ok" || !snapshot.pages) return;
		assert.equal(snapshot.pages.length, 3);
		assert.match(snapshot.pages[1]!.text, /Energy is conserved/);
		const receipt = {
			version: 1 as const,
			id: "src_0123456789abcdef",
			sourceKind: "library_file" as const,
			sourceId: entry.id,
			displayName: snapshot.displayName,
			mimeType: snapshot.mimeType,
			versionHash: snapshot.versionHash,
			unit: "page" as const,
			page: 2,
			charStart: 0,
			charEnd: "Energy is conserved".length,
			text: "Energy is conserved",
		};
		const resolved = evaluateSourceReference({
			excerpt: receipt,
			meta,
			snapshot,
			access: { mode: "selected", allowedIds: [folder.id] },
		});
		assert.equal(resolved.status, "ready");
		assert.deepEqual(resolved.match, {
			status: "exact",
			page: 2,
			start: 0,
			end: "Energy is conserved".length,
			text: "Energy is conserved",
		});
		assert.ok(serializeSourceReference(receipt.id).startsWith("[Source](lh-source://v1/src_"));
		assert.equal(collectSourceReferences(`Claim ${serializeSourceReference(receipt.id)}`).length, 1);
	});

	it("loads a text library file without page numbers and detects replaced versions", async () => {
		const v1 = Buffer.from("Line one.\nThe mitochondrion is the powerhouse of the cell.\n", "utf8");
		const first = await uploadToLibrary({
			files: [{ relativePath: "bio.md", bytes: v1 }],
			dataDir: tempDir,
		});
		const entry = first.added[0]!;
		const snapshot = await loadSourceDocument("library_file", entry.id, { dataDir: tempDir });
		assert.equal(snapshot.status, "ok");
		if (snapshot.status !== "ok") return;
		assert.equal(snapshot.text, v1.toString("utf8"));
		assert.equal(snapshot.unitKind, "lines");
		assert.equal(snapshot.versionHash, createHash("sha256").update(v1).digest("hex"));
		const excerpt = {
			version: 1 as const,
			id: "src_0123456789abcdef",
			sourceKind: "library_file" as const,
			sourceId: entry.id,
			displayName: snapshot.displayName,
			mimeType: snapshot.mimeType,
			versionHash: snapshot.versionHash,
			unit: "text" as const,
			charStart: 10,
			charEnd: 10 + "The mitochondrion is the powerhouse of the cell.".length,
			text: "The mitochondrion is the powerhouse of the cell.",
		};
		const exact = evaluateSourceReference({
			excerpt,
			meta: snapshot,
			snapshot,
			access: { mode: "all", allowedIds: [] },
		});
		assert.equal(exact.status, "ready");
		assert.equal(exact.match?.status, "exact");
		assert.equal(exact.match && "page" in exact.match, false);

		const v2 = Buffer.from("Line one.\nThe mitochondrion is the powerhouse of the cell.\nNew ending.\n", "utf8");
		const replaced = await uploadToLibrary({
			files: [{ relativePath: "bio.md", bytes: v2 }],
			dataDir: tempDir,
		});
		assert.equal(replaced.updated[0]?.id, entry.id);
		const changedMeta = await loadSourceDocumentMeta("library_file", entry.id, { dataDir: tempDir });
		assert.equal(changedMeta.status, "ok");
		if (changedMeta.status !== "ok") return;
		assert.notEqual(changedMeta.versionHash, excerpt.versionHash);
		const changedSnapshot = await loadSourceDocument("library_file", entry.id, { dataDir: tempDir });
		const changed = evaluateSourceReference({
			excerpt,
			meta: changedMeta,
			snapshot: changedSnapshot.status === "ok" ? changedSnapshot : null,
			access: { mode: "all", allowedIds: [] },
		});
		assert.equal(changed.status, "version_changed");
		assert.equal(changed.canReadLocally, true);
		assert.equal(changed.canUseTutor, false);
		assert.equal(changed.match, null);
	});

	it("reports deleted library files as missing/unreadable and loads attachments independently", async () => {
		const { added } = await uploadToLibrary({
			files: [{ relativePath: "gone.txt", bytes: Buffer.from("soon gone", "utf8") }],
			dataDir: tempDir,
		});
		const id = added[0]!.id;
		await deleteLibraryEntry(id, { dataDir: tempDir });
		const missing = await loadSourceDocumentMeta("library_file", id, { dataDir: tempDir });
		assert.notEqual(missing.status, "ok");
		assert.equal(missing.status === "missing" || missing.status === "unreadable", true);

		const text = "Attached notes with an exact sentence.";
		const stored = storeAttachment({
			bytes: Buffer.from(text, "utf8"),
			filename: "attached.txt",
			mimeType: "text/plain",
			dataDir: tempDir,
		});
		const attachment = await loadSourceDocument("attachment", stored.ref.id, { dataDir: tempDir });
		assert.equal(attachment.status, "ok");
		if (attachment.status !== "ok") return;
		assert.equal(attachment.sourceKind, "attachment");
		assert.equal(attachment.displayName, "attached.txt");
		assert.equal(attachment.text, text);
		assert.equal(attachment.versionHash, createHash("sha256").update(text).digest("hex"));
		assert.equal(attachment.libraryAncestorIds, undefined);
	});

	it("refreshes cached snapshots with current library ancestors, displayName and name after rename/move", async () => {
		const sourceFolder = await createLibraryFolder({ name: "SharedSource", dataDir: tempDir });
		const targetFolder = await createLibraryFolder({ name: "PrivateTarget", dataDir: tempDir });
		const { added } = await uploadToLibrary({
			files: [{ relativePath: "note.md", bytes: Buffer.from("Unique cached passage about thermodynamics.", "utf8") }],
			parentId: sourceFolder.id,
			dataDir: tempDir,
		});
		const entry = added[0]!;
		const first = await loadSourceDocument("library_file", entry.id, { dataDir: tempDir });
		assert.equal(first.status, "ok");
		if (first.status !== "ok") return;
		assert.equal(first.displayName, "library://SharedSource/note.md");

		const renamedFolder = await moveOrRenameLibraryEntry(sourceFolder.id, { name: "SharedRenamed", dataDir: tempDir });
		const afterFolderRename = await loadSourceDocument("library_file", entry.id, { dataDir: tempDir });
		assert.equal(afterFolderRename.status, "ok");
		if (afterFolderRename.status !== "ok") return;
		assert.equal(afterFolderRename.displayName, "library://SharedRenamed/note.md");
		assert.equal(afterFolderRename.name, "note.md");
		assert.deepEqual(afterFolderRename.libraryAncestorIds, [entry.id, renamedFolder.id]);

		const moved = await moveOrRenameLibraryEntry(entry.id, { parentId: targetFolder.id, name: "moved.md", dataDir: tempDir });
		const meta = await loadSourceDocumentMeta("library_file", entry.id, { dataDir: tempDir });
		assert.equal(meta.status, "ok");
		if (meta.status !== "ok") return;
		assert.equal(meta.displayName, "library://PrivateTarget/moved.md");
		assert.equal(meta.name, "moved.md");
		assert.deepEqual(meta.libraryAncestorIds, [moved.id, targetFolder.id]);

		const movedSnapshot = await loadSourceDocument("library_file", entry.id, { dataDir: tempDir });
		assert.equal(movedSnapshot.status, "ok");
		if (movedSnapshot.status !== "ok") return;
		assert.equal(movedSnapshot.displayName, "library://PrivateTarget/moved.md");
		assert.equal(movedSnapshot.name, "moved.md");
		assert.deepEqual(movedSnapshot.libraryAncestorIds, [moved.id, targetFolder.id]);

		const receipt = {
			version: 1 as const,
			id: "src_0123456789abcdef",
			sourceKind: "library_file" as const,
			sourceId: entry.id,
			displayName: movedSnapshot.displayName,
			mimeType: movedSnapshot.mimeType,
			versionHash: movedSnapshot.versionHash,
			unit: "text" as const,
			charStart: 0,
			charEnd: "Unique cached passage about thermodynamics.".length,
			text: "Unique cached passage about thermodynamics.",
		};
		const revoked = evaluateSourceReference({
			excerpt: receipt,
			meta,
			snapshot: movedSnapshot,
			access: { mode: "selected", allowedIds: [sourceFolder.id] },
		});
		assert.equal(revoked.status, "revoked");
		assert.equal(revoked.canUseTutor, false);
		const allowed = evaluateSourceReference({
			excerpt: receipt,
			meta,
			snapshot: movedSnapshot,
			access: { mode: "selected", allowedIds: [targetFolder.id] },
		});
		assert.equal(allowed.status, "ready");
		assert.equal(allowed.canUseTutor, true);
	});

	it("reports corrupt notebooks, DRM EPUBs and broken DOCX files as unreadable with a reason", async () => {
		const drmEpub = zipSync({
			mimetype: strToU8("application/epub+zip"),
			"META-INF/container.xml": strToU8("<container/>"),
			"META-INF/encryption.xml": strToU8("<encryption><EncryptedData/></encryption>"),
		});
		const brokenDocx = zipSync({
			"[Content_Types].xml": strToU8("<Types/>"),
			"word/styles.xml": strToU8("<w:styles/>"),
		});
		const cases = [
			{ bytes: Buffer.from("{not valid notebook json"), filename: "broken.ipynb", mimeType: "application/x-ipynb+json", reason: /Could not parse Jupyter notebook/i },
			{ bytes: drmEpub, filename: "locked.epub", mimeType: "application/epub+zip", reason: /DRM-protected/i },
			{ bytes: brokenDocx, filename: "broken.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", reason: /word\/document\.xml/i },
		];
		for (const item of cases) {
			const id = storeRawAttachment(item.bytes, item.filename, item.mimeType);
			const meta = await loadSourceDocumentMeta("attachment", id, { dataDir: tempDir });
			assert.equal(meta.status, "unreadable", item.filename);
			if (meta.status === "unreadable") assert.match(meta.reason, item.reason);
			const snapshot = await loadSourceDocument("attachment", id, { dataDir: tempDir });
			assert.equal(snapshot.status, "unreadable", item.filename);
			if (snapshot.status === "unreadable") assert.match(snapshot.reason, item.reason);
		}
	});

	it("loads PDF pages beyond 500 so a receipt for page 501 resolves to its highlight", async () => {
		const pageCount = 501;
		const pdf = tinyPdf(Array.from({ length: pageCount }, (_, index) => (
			index === pageCount - 1
				? { runs: [{ text: "Page five hundred one unique passage.", x: 50, y: 700 }] }
				: {}
		)));
		const { added } = await uploadToLibrary({
			files: [{ relativePath: "long-reader.pdf", bytes: pdf }],
			dataDir: tempDir,
		});
		const entry = added[0]!;
		const meta = await loadSourceDocumentMeta("library_file", entry.id, { dataDir: tempDir });
		assert.equal(meta.status, "ok");
		if (meta.status !== "ok") return;
		assert.equal(meta.unitKind, "pages");
		assert.equal(meta.unitsTotal, pageCount);
		assert.equal("text" in meta, false, "meta probes do not extract document text");
		assert.equal("pages" in meta, false, "meta probes do not parse every page");
		const snapshot = await loadSourceDocument("library_file", entry.id, { dataDir: tempDir });
		assert.equal(snapshot.status, "ok");
		if (snapshot.status !== "ok") return;
		assert.equal(snapshot.pages?.length, pageCount);
		assert.match(snapshot.pages?.find((page) => page.page === pageCount)?.text ?? "", /Page five hundred one unique passage/);

		const tools = createGoalMaterialTools([{
			sourceKind: "library_file",
			sourceId: entry.id,
			displayName: meta.displayName,
			mimeType: "application/pdf",
			bytes: pdf,
		}], { supportsVision: false });
		const result = await (tools.read_material_pages as { execute: (id: string, input: Record<string, unknown>) => Promise<{ content: unknown[]; details: unknown }> })
			.execute("tc_read_501", { source: entry.id, pages: String(pageCount) });
		const details = result.details as { ok?: boolean; sourceExcerpts?: Array<{ page?: number; text: string }> };
		assert.equal(details.ok, true);
		const receipt = details.sourceExcerpts?.[0];
		assert.ok(receipt, "page 501 returns a receipt");
		assert.equal(receipt.page, pageCount);
		assert.match(receipt.text, /Page five hundred one unique passage/);
		const resolved = evaluateSourceReference({
			excerpt: receipt as never,
			meta,
			snapshot,
			access: { mode: "all", allowedIds: [] },
		});
		assert.equal(resolved.status, "ready");
		assert.equal(resolved.match?.status, "exact");
		assert.equal(resolved.match?.page, pageCount);
	});

	it("serves only the library image version bound to the displayed snapshot", async () => {
		const { GET } = await import("../app/api/library/[id]/content/route.ts");
		const { added } = await uploadToLibrary({ files: [{ relativePath: "visual.png", bytes: PNG_1X1 }], dataDir: tempDir });
		const id = added[0]!.id;
		const snapshot = await loadSourceDocument("library_file", id);
		assert.equal(snapshot.status, "ok");
		if (snapshot.status !== "ok") return;
		const url = new URL(snapshot.contentUrl!, "http://localhost");
		assert.equal(url.searchParams.get("version"), snapshot.versionHash);
		const params = Promise.resolve({ id });
		assert.equal((await GET(new Request(url), { params })).status, 200);
		url.searchParams.set("version", "0".repeat(64));
		assert.equal((await GET(new Request(url), { params })).status, 409);
	});

	it("marks image documents visual and renders visual PDF pages to PNG", async () => {
		const image = storeAttachment({ bytes: PNG_1X1, filename: "scan.png", mimeType: "image/png", dataDir: tempDir });
		const imageMeta = await loadSourceDocumentMeta("attachment", image.ref.id, { dataDir: tempDir });
		assert.equal(imageMeta.status, "ok");
		if (imageMeta.status !== "ok") return;
		assert.equal(imageMeta.visual, true);
		assert.equal(imageMeta.unitKind, "images");
		const imageSnapshot = await loadSourceDocument("attachment", image.ref.id, { dataDir: tempDir });
		assert.equal(imageSnapshot.status, "ok");
		if (imageSnapshot.status !== "ok") return;
		assert.equal(imageSnapshot.visual, true);
		assert.equal(imageSnapshot.contentUrl, `/api/attachments/${image.ref.id}`);

		const pdf = tinyPdf([
			{ runs: [{ text: "Typed page one with enough words for a text page classification.", x: 50, y: 700 }] },
			{ image: true },
		]);
		const { added } = await uploadToLibrary({
			files: [{ relativePath: "hybrid.pdf", bytes: pdf }],
			dataDir: tempDir,
		});
		const entry = added[0]!;
		const snapshot = await loadSourceDocument("library_file", entry.id, { dataDir: tempDir });
		assert.equal(snapshot.status, "ok");
		if (snapshot.status !== "ok") return;
		const scanned = snapshot.pages?.find((page) => page.page === 2);
		assert.equal(scanned?.visual, true);
		assert.equal(scanned?.classification, "scanned_image");
		assert.equal(await renderSourceDocumentPage("library_file", entry.id, 2, { dataDir: tempDir, versionHash: "0".repeat(64) }), null);
		const rendered = await renderSourceDocumentPage("library_file", entry.id, 2, { dataDir: tempDir, versionHash: snapshot.versionHash });
		assert.ok(rendered, "scanned PDF page renders");
		assert.equal(rendered.mimeType, "image/png");
		assert.deepEqual(Array.from(rendered.png.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		assert.equal(await renderSourceDocumentPage("library_file", entry.id, 99, { dataDir: tempDir }), null);
	});
});
