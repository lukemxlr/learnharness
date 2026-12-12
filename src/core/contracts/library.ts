/**
 * Study Library contracts — browser-safe pure types & helpers for persistent
 * files, folders, stable references, and per-session agent access policies.
 * Re-exported via `@/src/core`.
 */

import type { AttachmentKind, AttachmentMimeType } from "./attachments.ts";

export type LibraryEntryKind = "folder" | "file";

export const LIBRARY_ENTRY_ID_RE = /^lib_[df]_[a-zA-Z0-9_-]{8,64}$/;

export function isValidLibraryEntryId(id: unknown): id is string {
	return typeof id === "string" && LIBRARY_ENTRY_ID_RE.test(id);
}

export interface LibraryEntry {
	/** Immutable stable ID (`lib_d_<id>` for folders, `lib_f_<id>` for files). Never changes on rename or move. */
	id: string;
	kind: LibraryEntryKind;
	/** Parent folder ID, or null for root-level entries. */
	parentId: string | null;
	/** Single validated filename or folder name segment. */
	name: string;
	/** Canonical POSIX relative path under library/files/ (derived from tree; updated on rename/move). */
	relPath: string;
	createdAt: string;
	updatedAt: string;
	/** Local filesystem identity for a folder; regenerated when restoring a profile. */
	diskIdentity?: string;
	/** File-only metadata. */
	sha256?: string;
	sizeBytes?: number;
	mimeType?: AttachmentMimeType;
	attachmentKind?: AttachmentKind;
	/** Cached extraction hints (populated lazily when inspected). */
	unitCount?: number;
	unitKind?: "pages" | "slides" | "sheets" | "chapters" | "lines" | "cells" | "images";
	visualAssetCount?: number;
}

/**
 * Stable reference stored in Chats, Learning Goals, Practice Exams, and messages.
 * Always resolves via `id` so renames/moves in the Study Library never break links.
 */
export interface LibraryRef {
	id: string;
	kind: LibraryEntryKind;
	/** Human-readable fallback shown if the target was deleted from the Library. */
	labelSnapshot?: string;
}

export interface LibraryCatalog {
	version: 1;
	updatedAt: string;
	entries: LibraryEntry[];
}

export interface LibraryUsageSummary {
	chatIds: string[];
	goalIds: string[];
	examSimIds: string[];
	/** Display titles keyed by the IDs above, when the owning record has one. Absent title = caller fallback. */
	chatTitles?: Record<string, string>;
	goalTitles?: Record<string, string>;
	examSimTitles?: Record<string, string>;
	totalRefs: number;
}

/** IDs linked to ONE library entry — the pairing a deletion expectation must preserve. */
export interface LibraryEntryUsageIds {
	chatIds: string[];
	goalIds: string[];
	examSimIds: string[];
}

/** Per-entry usage keyed by library entry ID; the expectation a guarded deletion is checked against. */
export type LibraryUsageByEntry = Record<string, LibraryEntryUsageIds>;

export interface LibraryListResponse {
	entries: LibraryEntry[];
	totalFiles: number;
	totalFolders: number;
	totalBytes: number;
	quotaBytes: number;
	usageById?: Record<string, LibraryUsageSummary>;
}

export interface LibraryUploadSkippedItem {
	path: string;
	reason: string;
}

export interface LibraryUploadResult {
	added: LibraryEntry[];
	updated: LibraryEntry[];
	foldersCreated: number;
	skipped: LibraryUploadSkippedItem[];
	totalBytes: number;
}

export type SessionLibraryAccessMode = "selected" | "all" | "off";

export interface SessionLibraryAccess {
	mode: SessionLibraryAccessMode;
	/** Stable library file/folder IDs permitted when mode === "selected" (also pinned when mode === "all"). */
	allowedIds: string[];
}

export const DEFAULT_SESSION_LIBRARY_ACCESS: SessionLibraryAccess = {
	mode: "selected",
	allowedIds: [],
};

export function normalizeLibraryRef(raw: unknown): LibraryRef | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const rec = raw as Record<string, unknown>;
	if (!isValidLibraryEntryId(rec.id)) return null;
	const kind = rec.kind === "folder" || rec.kind === "file"
		? rec.kind
		: rec.id.startsWith("lib_d_")
			? "folder"
			: "file";
	const labelSnapshot = typeof rec.labelSnapshot === "string" && rec.labelSnapshot.trim()
		? rec.labelSnapshot.trim().slice(0, 240)
		: undefined;
	return { id: rec.id, kind, ...(labelSnapshot ? { labelSnapshot } : {}) };
}

export function parseLibraryRefArray(raw: unknown): LibraryRef[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: LibraryRef[] = [];
	for (const item of raw) {
		const ref = normalizeLibraryRef(item);
		if (!ref || seen.has(ref.id)) continue;
		seen.add(ref.id);
		out.push(ref);
	}
	return out;
}

export function normalizeSessionLibraryAccess(raw: unknown): SessionLibraryAccess | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const rec = raw as Record<string, unknown>;
	const mode: SessionLibraryAccessMode | null =
		rec.mode === "selected" || rec.mode === "all" || rec.mode === "off"
			? rec.mode
			: null;
	if (!mode) return null;
	const allowedIds = Array.isArray(rec.allowedIds)
		? Array.from(new Set(rec.allowedIds.filter((id): id is string => isValidLibraryEntryId(id))))
		: [];
	return { mode, allowedIds };
}
