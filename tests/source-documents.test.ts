import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-d02-docs-"));
process.env.LH_DATA_DIR = tempDir;
process.env.LH_AUTH_FILE = path.join(tempDir, "auth.json");

const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");
bootstrapProfileStorage(tempDir);

const { createLibraryFolder, deleteLibraryEntry, uploadToLibrary } = await import("../src/server/library.ts");
const { storeAttachment } = await import("../src/server/attachments.ts");
const { loadSourceDocument, loadSourceDocumentMeta } = await import("../src/server/source-documents.ts");
const { evaluateSourceReference, serializeSourceReference, collectSourceReferences } = await import("../src/core/source-references.ts");

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("D02: document snapshots for local reading and excerpt verification", () => {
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
		assert.equal(changed.canReadLocally, false);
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
});
