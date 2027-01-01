/**
 * D02 · Read-only document snapshots for the local reading panel.
 * Reading is deliberately independent of tutor/session permissions: this
 * loader only resolves a source that exists in the learner's own Library or
 * attachment store and reports its current content version honestly.
 */

import fs from "node:fs";
import {
	isAttachmentSha256,
	isDocumentAttachmentMime,
	isTextAttachmentMime,
	type AttachmentMimeType,
} from "../core/contracts/attachments.ts";
import { isSourceTutorAccessAllowed, type SourceIdentity } from "../core/source-references.ts";
import type { SessionLibraryAccess } from "../core/contracts/library.ts";
import type {
	SourceDocumentMeta,
	SourceDocumentSnapshot,
	SourceDocumentUnavailable,
	SourceKind,
	SourcePage,
} from "../core/source-references.ts";
import { openPdfBytes } from "../agent/subagents/pdf-ops.ts";
import { readAttachmentBytes } from "./attachments.ts";
import { zipEntries } from "./bounded-zip.ts";
import { extractDocumentFromBytes } from "./document-extract.ts";
import { inspectPdfBytes, renderPdfPagesFromBytes } from "./pdf-page-inspector.ts";
import { libraryFilesDir, reconcileLibraryCatalog, resolveLibraryEntryById } from "./library.ts";
import { sha256Hex } from "./source-excerpts.ts";

export interface LoadSourceDocumentOptions {
	dataDir?: string;
}

interface ResolvedSourceFile {
	sourceKind: SourceKind;
	sourceId: string;
	displayName: string;
	name: string;
	mimeType: AttachmentMimeType | string;
	bytes: Uint8Array;
	libraryAncestorIds?: string[];
	contentUrl?: string;
}

type ResolvedSource =
	| { ok: true; file: ResolvedSourceFile }
	| { ok: false; unavailable: SourceDocumentUnavailable };

const snapshotCache = new Map<string, SourceDocumentSnapshot>();
const MAX_CACHED_SNAPSHOTS = 16;
const MAX_OFFICE_ZIP_ENTRIES = 1_500;
const MAX_OFFICE_PROBE_ENTRY_BYTES = 20 * 1024 * 1024;

function cacheGet(key: string): SourceDocumentSnapshot | undefined {
	const found = snapshotCache.get(key);
	if (found) {
		snapshotCache.delete(key);
		snapshotCache.set(key, found);
	}
	return found;
}

function cacheSet(key: string, value: SourceDocumentSnapshot): void {
	snapshotCache.delete(key);
	snapshotCache.set(key, value);
	while (snapshotCache.size > MAX_CACHED_SNAPSHOTS) {
		const oldest = snapshotCache.keys().next().value;
		if (oldest === undefined) break;
		snapshotCache.delete(oldest);
	}
}

export function clearSourceDocumentCache(): void {
	snapshotCache.clear();
}

function unavailable(sourceKind: SourceKind, sourceId: string, status: SourceDocumentUnavailable["status"], reason: string, displayName?: string): SourceDocumentUnavailable {
	return { version: 1, status, sourceKind, sourceId, ...(displayName ? { displayName } : {}), reason };
}

function sourceBase(file: ResolvedSourceFile, versionHash: string) {
	return {
		version: 1 as const,
		status: "ok" as const,
		sourceKind: file.sourceKind,
		sourceId: file.sourceId,
		displayName: file.displayName,
		name: file.name,
		mimeType: file.mimeType,
		versionHash,
		...(file.libraryAncestorIds?.length ? { libraryAncestorIds: [...file.libraryAncestorIds] } : {}),
		...(file.contentUrl ? { contentUrl: file.sourceKind === "library_file" && file.mimeType.startsWith("image/")
			? `${file.contentUrl}?version=${versionHash}` : file.contentUrl } : {}),
	};
}

function withCurrentEnvelope(cached: SourceDocumentSnapshot, file: ResolvedSourceFile, versionHash: string): SourceDocumentSnapshot {
	const { displayName: _displayName, name: _name, mimeType: _mimeType, libraryAncestorIds: _ancestors, contentUrl: _contentUrl, ...content } = cached;
	return { ...content, ...sourceBase(file, versionHash) };
}

async function imageMeta(file: ResolvedSourceFile, versionHash: string) {
	try {
		const { loadImage } = await import("@napi-rs/canvas");
		const image = await loadImage(file.bytes);
		if (image.width && image.height) {
			return { ...sourceBase(file, versionHash), unitKind: "images" as const, unitsTotal: 1, visual: true };
		}
	} catch { /* Report a failed decode like any other unreadable document. */ }
	return unavailable(file.sourceKind, file.sourceId, "unreadable", "The image could not be decoded.", file.displayName);
}

async function buildSnapshot(file: ResolvedSourceFile): Promise<SourceDocumentSnapshot | SourceDocumentUnavailable> {
	const versionHash = sha256Hex(file.bytes);
	// Content extraction may be reused for identical bytes, but the envelope
	// (path, name, ancestor grants, URL) always reflects the current entry.
	const cacheKey = `${file.sourceKind}:${file.sourceId}:${file.mimeType}:${versionHash}`;
	const cached = cacheGet(cacheKey);
	if (cached) {
		const current = withCurrentEnvelope(cached, file, versionHash);
		cacheSet(cacheKey, current);
		return current;
	}

	const base = sourceBase(file, versionHash);
	const mimeType = file.mimeType;

	if (mimeType === "application/pdf") {
		try {
			// read_material_pages can read any page, so verification must not stop at an arbitrary page cap.
			const inspected = await inspectPdfBytes(Uint8Array.from(file.bytes), { renderVision: false, maxPages: Number.MAX_SAFE_INTEGER });
			if (inspected.pageCount === 0) {
				return unavailable(file.sourceKind, file.sourceId, "unreadable", inspected.warnings[0] ?? "The PDF could not be opened.", file.displayName);
			}
			const pages: SourcePage[] = inspected.pages.map((page) => ({
				page: page.page,
				text: (inspected.pageMarkdown[page.page] ?? "").trim(),
				classification: page.classification,
				visual: page.classification === "scanned_image" || page.classification === "annotated_handwriting",
			}));
			const snapshot: SourceDocumentSnapshot = {
				...base,
				unitKind: "pages",
				unitsTotal: inspected.pageCount,
				text: "",
				pages,
				warnings: inspected.warnings,
			};
			cacheSet(cacheKey, snapshot);
			return snapshot;
		} catch (error) {
			return unavailable(file.sourceKind, file.sourceId, "unreadable", error instanceof Error ? error.message : "The PDF could not be read.", file.displayName);
		}
	}

	if (mimeType.startsWith("image/")) {
		const meta = await imageMeta(file, versionHash);
		if (meta.status !== "ok") return meta;
		const snapshot: SourceDocumentSnapshot = {
			...meta,
			text: "",
			pages: [{ page: 1, text: "", classification: "image", visual: true }],
			warnings: [],
		};
		cacheSet(cacheKey, snapshot);
		return snapshot;
	}

	try {
		const extracted = await extractDocumentFromBytes(Uint8Array.from(file.bytes), mimeType as AttachmentMimeType, file.name);
		if (extracted.unreadable) {
			return unavailable(file.sourceKind, file.sourceId, "unreadable", extracted.warnings[0] ?? "The document could not be read.", file.displayName);
		}
		if (extracted.unitsTotal === 0 && !extracted.text && extracted.warnings.some((warning) => /unsupported/i.test(warning))) {
			return unavailable(file.sourceKind, file.sourceId, "unsupported", extracted.warnings[0] ?? "Unsupported document format.", file.displayName);
		}
		const snapshot: SourceDocumentSnapshot = {
			...base,
			unitKind: extracted.unitKind,
			unitsTotal: extracted.unitsTotal,
			text: extracted.text,
			warnings: extracted.warnings,
		};
		cacheSet(cacheKey, snapshot);
		return snapshot;
	} catch (error) {
		return unavailable(file.sourceKind, file.sourceId, "unreadable", error instanceof Error ? error.message : "The document could not be read.", file.displayName);
	}
}

function isSafeZipEntryPath(name: string): boolean {
	if (!name || name.includes("\0") || name.startsWith("/") || name.startsWith("\\")) return false;
	return name.replace(/\\/g, "/").split("/").every((part) => part !== "..");
}

/** Shallow metadata probe: validates container facts without extracting document text. */
async function buildMeta(file: ResolvedSourceFile): Promise<SourceDocumentMeta> {
	const versionHash = sha256Hex(file.bytes);
	const base = sourceBase(file, versionHash);
	const mimeType = file.mimeType;

	if (mimeType === "application/pdf") {
		let opened: Awaited<ReturnType<typeof openPdfBytes>> | undefined;
		try {
			opened = await openPdfBytes(Uint8Array.from(file.bytes));
			const pageCount = opened.doc.numPages;
			if (pageCount === 0) {
				return unavailable(file.sourceKind, file.sourceId, "unreadable", "The PDF has no pages.", file.displayName);
			}
			return { ...base, unitKind: "pages", unitsTotal: pageCount };
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			return unavailable(file.sourceKind, file.sourceId, "unreadable", `Could not open PDF (${detail}). File may be encrypted or corrupted.`, file.displayName);
		} finally {
			await opened?.task.destroy().catch(() => {});
		}
	}

	if (mimeType.startsWith("image/")) {
		return imageMeta(file, versionHash);
	}

	if (mimeType === "application/x-ipynb+json") {
		try {
			const parsed = JSON.parse(Buffer.from(file.bytes).toString("utf8").replace(/^\uFEFF/, "")) as { cells?: unknown } | null;
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid notebook");
			const cells = Array.isArray(parsed.cells) ? parsed.cells.length : 0;
			return { ...base, unitKind: "cells", unitsTotal: cells };
		} catch {
			return unavailable(file.sourceKind, file.sourceId, "unreadable", `Could not parse Jupyter notebook "${file.name}" as JSON.`, file.displayName);
		}
	}

	if (isTextAttachmentMime(mimeType) || mimeType === "text/html") {
		const text = Buffer.from(file.bytes).toString("utf8");
		const lines = text ? text.replace(/\r\n?/g, "\n").split("\n").length : 0;
		return { ...base, unitKind: "lines", unitsTotal: lines };
	}

	if (isDocumentAttachmentMime(mimeType)) {
		try {
			const names = new Set<string>();
			let encryptionXml = "";
			for (const entry of zipEntries(file.bytes, MAX_OFFICE_ZIP_ENTRIES)) {
				if (!isSafeZipEntryPath(entry.name) || entry.symlink) throw new Error("Unsafe archive entry path.");
				if (entry.name.endsWith("/")) continue;
				if (entry.size > MAX_OFFICE_PROBE_ENTRY_BYTES) throw new Error(`Archive entry "${entry.name}" exceeds the 20 MB per-entry limit.`);
				if (names.has(entry.name)) throw new Error("Duplicate document archive path.");
				names.add(entry.name);
				if (entry.name === "META-INF/encryption.xml" && entry.size <= 1_000_000) {
					encryptionXml = Buffer.from(entry.read(1_000_000)).toString("utf8");
				}
			}
			if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" && !names.has("word/document.xml")) {
				return unavailable(file.sourceKind, file.sourceId, "unreadable", `Could not find word/document.xml in "${file.name}".`, file.displayName);
			}
			if (mimeType === "application/epub+zip" && /EncryptedData/i.test(encryptionXml) && !/font/i.test(encryptionXml)) {
				return unavailable(file.sourceKind, file.sourceId, "unreadable", `"${file.name}" appears to be DRM-protected and cannot be extracted.`, file.displayName);
			}
			return base;
		} catch (error) {
			return unavailable(file.sourceKind, file.sourceId, "unreadable", error instanceof Error ? error.message : "The document could not be read.", file.displayName);
		}
	}

	return unavailable(file.sourceKind, file.sourceId, "unsupported", `Unsupported text extraction format for "${file.name}" (${mimeType}).`, file.displayName);
}

function libraryAncestors(fileId: string, entries: ReadonlyArray<{ id: string; parentId: string | null }>): string[] {
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	const out: string[] = [];
	const seen = new Set<string>();
	let current = byId.get(fileId);
	while (current && !seen.has(current.id) && out.length < 64) {
		seen.add(current.id);
		out.push(current.id);
		current = current.parentId ? byId.get(current.parentId) : undefined;
	}
	return out;
}

function resolveSourceFile(kind: SourceKind, id: string, options: LoadSourceDocumentOptions): ResolvedSource {
	if (!id || typeof id !== "string") {
		return { ok: false, unavailable: unavailable(kind, String(id ?? ""), "missing", "No source id was provided.") };
	}
	if (kind === "library_file") {
		const resolved = resolveLibraryEntryById(id, options.dataDir);
		if (!resolved) {
			return { ok: false, unavailable: unavailable("library_file", id, "missing", "The file is no longer in the Study Library.") };
		}
		const { entry, absPath } = resolved;
		if (entry.kind !== "file" || !entry.mimeType) {
			return { ok: false, unavailable: unavailable("library_file", id, "unsupported", "This Library entry is not a readable file.", `library://${entry.relPath}`) };
		}
		let bytes: Uint8Array;
		try {
			bytes = new Uint8Array(fs.readFileSync(/* turbopackIgnore: true */ absPath));
		} catch (error) {
			return { ok: false, unavailable: unavailable("library_file", id, "unreadable", error instanceof Error ? error.message : "The file could not be read.", `library://${entry.relPath}`) };
		}
		const catalog = reconcileLibraryCatalog(options.dataDir);
		return {
			ok: true,
			file: {
				sourceKind: "library_file",
				sourceId: id,
				displayName: `library://${entry.relPath}`,
				name: entry.name,
				mimeType: entry.mimeType,
				bytes,
				libraryAncestorIds: libraryAncestors(entry.id, catalog.entries),
				contentUrl: `/api/library/${encodeURIComponent(entry.id)}/content`,
			},
		};
	}
	if (kind === "attachment") {
		if (!isAttachmentSha256(id)) {
			return { ok: false, unavailable: unavailable("attachment", id, "missing", "Invalid attachment id.") };
		}
		let loaded: ReturnType<typeof readAttachmentBytes>;
		try {
			loaded = readAttachmentBytes(id, options.dataDir);
		} catch (error) {
			return { ok: false, unavailable: unavailable("attachment", id, "unreadable", error instanceof Error ? error.message : "The attachment could not be read.") };
		}
		if (!loaded) return { ok: false, unavailable: unavailable("attachment", id, "missing", "The attached file is no longer available.") };
		return {
			ok: true,
			file: {
				sourceKind: "attachment",
				sourceId: id,
				displayName: loaded.meta.filename,
				name: loaded.meta.filename,
				mimeType: loaded.meta.mimeType,
				bytes: new Uint8Array(loaded.bytes),
				contentUrl: `/api/attachments/${encodeURIComponent(id)}`,
			},
		};
	}
	return { ok: false, unavailable: unavailable(kind, id, "unreadable", "Unknown source kind.") };
}

/** Keep this synchronous with the session read and side-thread registration. */
export function canSendSource(source: SourceIdentity, access: SessionLibraryAccess | undefined): boolean {
	const resolved = resolveSourceFile(source.sourceKind, source.sourceId, {});
	if (!resolved.ok) return false;
	const meta = sourceBase(resolved.file, sha256Hex(resolved.file.bytes));
	return isSourceTutorAccessAllowed({ ...source, meta, access });
}

/** Only text present in the file, never headings or warnings added for the reader. */
export async function loadLiteralSource(kind: SourceKind, id: string) {
	const resolved = resolveSourceFile(kind, id, {});
	if (!resolved.ok) return null;
	const { bytes, mimeType } = resolved.file;
	const units: { text: string; page?: number; cell?: number }[] = [];
	try {
		if (mimeType === "application/x-ipynb+json") {
			const notebook = JSON.parse(Buffer.from(bytes).toString("utf8").replace(/^\uFEFF/, ""));
			if (!Array.isArray(notebook.cells)) return null;
			for (const [index, cell] of notebook.cells.entries()) {
				const source: unknown = cell?.source;
				if (typeof source === "string") units.push({ text: source, cell: index + 1 });
				else if (Array.isArray(source) && source.every(line => typeof line === "string")) {
					units.push({ text: source.join(""), cell: index + 1 });
				}
			}
		} else if (mimeType === "application/pdf") {
			const opened = await openPdfBytes(Uint8Array.from(bytes));
			try {
				for (let page = 1; page <= opened.doc.numPages; page++) {
					const pdfPage = await opened.doc.getPage(page);
					const { items } = await pdfPage.getTextContent();
					const text = items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("");
					units.push({ text, page });
				}
			} finally { await opened.task.destroy().catch(() => {}); }
		} else if (isTextAttachmentMime(mimeType)) {
			units.push({ text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) });
		}
	} catch { return null; }
	if (!units.some(unit => unit.text.trim())) return null;
	return { sourceKind: kind, sourceId: id, versionHash: sha256Hex(bytes), units };
}

export async function loadSourceDocument(
	kind: SourceKind,
	id: string,
	options: LoadSourceDocumentOptions = {},
): Promise<SourceDocumentSnapshot | SourceDocumentUnavailable> {
	const resolved = resolveSourceFile(kind, id, options);
	if (!resolved.ok) return resolved.unavailable;
	return buildSnapshot(resolved.file);
}

export function toSourceDocumentMeta(document: SourceDocumentSnapshot | SourceDocumentUnavailable): SourceDocumentMeta {
	if (document.status !== "ok") return document;
	const { text: _text, pages: _pages, warnings: _warnings, ...meta } = document;
	return meta;
}

export async function loadSourceDocumentMeta(
	kind: SourceKind,
	id: string,
	options: LoadSourceDocumentOptions = {},
): Promise<SourceDocumentMeta> {
	const resolved = resolveSourceFile(kind, id, options);
	if (!resolved.ok) return resolved.unavailable;
	return buildMeta(resolved.file);
}

export interface SourcePageImage {
	mimeType: "image/png";
	png: Uint8Array;
}

export async function renderSourceDocumentPage(
	kind: SourceKind,
	id: string,
	page: number,
	options: LoadSourceDocumentOptions & { versionHash?: string } = {},
): Promise<SourcePageImage | null> {
	if (!Number.isSafeInteger(page) || page < 1) return null;
	const resolved = resolveSourceFile(kind, id, options);
	if (!resolved.ok || resolved.file.mimeType !== "application/pdf") return null;
	try {
		if (options.versionHash !== undefined && options.versionHash !== sha256Hex(resolved.file.bytes)) return null;
		const rendered = await renderPdfPagesFromBytes(Uint8Array.from(resolved.file.bytes), [page]);
		const match = rendered.renderedPages.find((item) => item.page === page);
		if (!match) return null;
		return { mimeType: match.mimeType, png: new Uint8Array(Buffer.from(match.data, "base64")) };
	} catch {
		return null;
	}
}

export function libraryFilesRootForTests(dataDir = process.env.LH_DATA_DIR): string | undefined {
	return dataDir ? libraryFilesDir(dataDir) : undefined;
}
