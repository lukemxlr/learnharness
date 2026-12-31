/**
 * D02 · Read-only document snapshots for the local reading panel.
 * Reading is deliberately independent of tutor/session permissions: this
 * loader only resolves a source that exists in the learner's own Library or
 * attachment store and reports its current content version honestly.
 */

import fs from "node:fs";
import type { AttachmentMimeType } from "../core/contracts/attachments.ts";
import { isAttachmentSha256 } from "../core/contracts/attachments.ts";
import type {
	SourceDocumentMeta,
	SourceDocumentSnapshot,
	SourceDocumentUnavailable,
	SourceKind,
	SourcePage,
} from "../core/source-references.ts";
import { readAttachmentBytes } from "./attachments.ts";
import { extractDocumentFromBytes } from "./document-extract.ts";
import { inspectPdfBytes } from "./pdf-page-inspector.ts";
import { libraryFilesDir, reconcileLibraryCatalog, resolveLibraryEntryById } from "./library.ts";
import { sha256Hex } from "./source-excerpts.ts";

export interface LoadSourceDocumentOptions {
	dataDir?: string;
}

const snapshotCache = new Map<string, SourceDocumentSnapshot>();
const MAX_CACHED_SNAPSHOTS = 16;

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

async function buildSnapshot(input: {
	sourceKind: SourceKind;
	sourceId: string;
	displayName: string;
	name: string;
	mimeType: AttachmentMimeType | string;
	bytes: Uint8Array;
	libraryAncestorIds?: string[];
	contentUrl?: string;
}): Promise<SourceDocumentSnapshot | SourceDocumentUnavailable> {
	const versionHash = sha256Hex(input.bytes);
	const cacheKey = `${input.sourceKind}:${input.sourceId}:${versionHash}`;
	const cached = cacheGet(cacheKey);
	if (cached) return cached;

	const mimeType = input.mimeType;
	const base = {
		version: 1 as const,
		status: "ok" as const,
		sourceKind: input.sourceKind,
		sourceId: input.sourceId,
		displayName: input.displayName,
		name: input.name,
		mimeType,
		versionHash,
		...(input.libraryAncestorIds?.length ? { libraryAncestorIds: input.libraryAncestorIds } : {}),
		...(input.contentUrl ? { contentUrl: input.contentUrl } : {}),
	};

	if (mimeType === "application/pdf") {
		try {
			const inspected = await inspectPdfBytes(Uint8Array.from(input.bytes), { renderVision: false, maxPages: 500 });
			if (inspected.pageCount === 0) {
				return unavailable(input.sourceKind, input.sourceId, "unreadable", inspected.warnings[0] ?? "The PDF could not be opened.", input.displayName);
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
			return unavailable(input.sourceKind, input.sourceId, "unreadable", error instanceof Error ? error.message : "The PDF could not be read.", input.displayName);
		}
	}

	if (mimeType.startsWith("image/")) {
		const snapshot: SourceDocumentSnapshot = {
			...base,
			unitKind: "images",
			unitsTotal: 1,
			visual: true,
			text: "",
			pages: [{ page: 1, text: "", classification: "image", visual: true }],
			warnings: [],
		};
		cacheSet(cacheKey, snapshot);
		return snapshot;
	}

	try {
		const extracted = await extractDocumentFromBytes(Uint8Array.from(input.bytes), mimeType as AttachmentMimeType, input.name);
		if (extracted.unitsTotal === 0 && !extracted.text && extracted.warnings.some((warning) => /unsupported/i.test(warning))) {
			return unavailable(input.sourceKind, input.sourceId, "unsupported", extracted.warnings[0] ?? "Unsupported document format.", input.displayName);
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
		return unavailable(input.sourceKind, input.sourceId, "unreadable", error instanceof Error ? error.message : "The document could not be read.", input.displayName);
	}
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

async function loadLibraryDocument(sourceId: string, dataDir?: string): Promise<SourceDocumentSnapshot | SourceDocumentUnavailable> {
	const resolved = resolveLibraryEntryById(sourceId, dataDir);
	if (!resolved) {
		return unavailable("library_file", sourceId, "missing", "The file is no longer in the Study Library.");
	}
	const { entry, absPath } = resolved;
	if (entry.kind !== "file" || !entry.mimeType) {
		return unavailable("library_file", sourceId, "unsupported", "This Library entry is not a readable file.", `library://${entry.relPath}`);
	}
	let bytes: Uint8Array;
	try {
		bytes = new Uint8Array(fs.readFileSync(/* turbopackIgnore: true */ absPath));
	} catch (error) {
		return unavailable("library_file", sourceId, "unreadable", error instanceof Error ? error.message : "The file could not be read.", `library://${entry.relPath}`);
	}
	const catalog = reconcileLibraryCatalog(dataDir);
	return buildSnapshot({
		sourceKind: "library_file",
		sourceId,
		displayName: `library://${entry.relPath}`,
		name: entry.name,
		mimeType: entry.mimeType,
		bytes,
		libraryAncestorIds: libraryAncestors(entry.id, catalog.entries),
		contentUrl: `/api/library/${encodeURIComponent(entry.id)}/content`,
	});
}

async function loadAttachmentDocument(sourceId: string, dataDir?: string): Promise<SourceDocumentSnapshot | SourceDocumentUnavailable> {
	if (!isAttachmentSha256(sourceId)) {
		return unavailable("attachment", sourceId, "missing", "Invalid attachment id.");
	}
	let loaded: ReturnType<typeof readAttachmentBytes>;
	try {
		loaded = readAttachmentBytes(sourceId, dataDir);
	} catch (error) {
		return unavailable("attachment", sourceId, "unreadable", error instanceof Error ? error.message : "The attachment could not be read.");
	}
	if (!loaded) return unavailable("attachment", sourceId, "missing", "The attached file is no longer available.");
	return buildSnapshot({
		sourceKind: "attachment",
		sourceId,
		displayName: loaded.meta.filename,
		name: loaded.meta.filename,
		mimeType: loaded.meta.mimeType,
		bytes: new Uint8Array(loaded.bytes),
		contentUrl: `/api/attachments/${encodeURIComponent(sourceId)}`,
	});
}

export async function loadSourceDocument(
	kind: SourceKind,
	id: string,
	options: LoadSourceDocumentOptions = {},
): Promise<SourceDocumentSnapshot | SourceDocumentUnavailable> {
	if (!id || typeof id !== "string") return unavailable(kind, String(id ?? ""), "missing", "No source id was provided.");
	if (kind === "library_file") return loadLibraryDocument(id, options.dataDir);
	if (kind === "attachment") return loadAttachmentDocument(id, options.dataDir);
	return unavailable(kind, id, "unreadable", "Unknown source kind.");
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
	return toSourceDocumentMeta(await loadSourceDocument(kind, id, options));
}

export function libraryFilesRootForTests(dataDir = process.env.LH_DATA_DIR): string | undefined {
	return dataDir ? libraryFilesDir(dataDir) : undefined;
}
