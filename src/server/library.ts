/**
 * Phase 3: Persistent Study Library Store & Secure Upload Engine (Zone-4 server layer).
 *
 * Guarantees:
 * - Recoverable file and catalog operations (atomic writes, serialization, and a move journal)
 * - Stable immutable IDs (`lib_d_<uuid>` / `lib_f_<uuid>`) preserved across renames, moves, and in-place updates
 * - Strict technical security for file, folder, and ZIP uploads:
 *   ZIP bomb limits (size, uncompressed cap, compression ratio, entry count, depth, no recursive ZIP),
 *   Zip-Slip path traversal guards, symlink rejection, #421 credential-file rejection, and library quota enforcement
 * - Self-healing reconciliation against disk changes under `LH_DATA_DIR/library/files/`
 */

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { LearningGoal } from "../core/contracts/goals.ts";
import { zipEntries } from "./bounded-zip.ts";
import { hadLibraryBackup } from "./backup-inventory.ts";
import { PATHS } from "../../config.ts";
import {
	attachmentKindForMime,
	attachmentMaxBytesForKind,
	isDocumentAttachmentMime,
	isTextAttachmentMime,
	MAX_ATTACHMENT_DOCUMENT_BYTES,
	type AttachmentKind,
	type AttachmentMimeType,
} from "../core/contracts/attachments.ts";
import {
	isValidLibraryEntryId,
	type LibraryCatalog,
	type LibraryEntry,
	type LibraryEntryUsageIds,
	type LibraryListResponse,
	type LibraryRef,
	type LibraryUploadResult,
	type LibraryUploadSkippedItem,
	type LibraryUsageByEntry,
	type LibraryUsageSummary,
	type SessionLibraryAccess,
} from "../core/contracts/library.ts";
import { emit } from "../core/events.ts";
import { renameRetryingSync, writeBytesAtomicSync, writeFileAtomicSync } from "../store/atomic-write.ts";
import {
	assertProfileAdmitsRootQueueWork,
	assertProfilePathWritable,
	assertProfileWritable,
	normalizeProfilePathKey,
} from "../store/sqlite/profile-lock.ts";
import { enqueueNamedSerialWork } from "../store/sqlite/queues.ts";
import { withAppReadTransaction } from "../store/sqlite/db.ts";
import type { DatabaseSync } from "node:sqlite";
import { CURRENT_CHAT_VERSION } from "../core/contracts/chat.ts";
import { SOURCE_REFERENCE_PROMPT } from "../core/source-references.ts";
import { attachmentResponseHeaders, detectAttachmentMimeType, readAttachmentBytes } from "./attachments.ts";
import { extractDocumentFromBytes, formatDocumentOutlineHeader, type ExtractedDocument } from "./document-extract.ts";
import type { MaterialBundleSource } from "./material-bundle.ts";
import { guardSourcePath, type LibraryAssetReader, type SessionLibraryPolicy } from "../agent/tools/file-access.ts";

export const DEFAULT_LIBRARY_QUOTA_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
export const MAX_LIBRARY_ZIP_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MiB compressed
export const MAX_LIBRARY_ZIP_UNCOMPRESSED_BYTES = 250 * 1024 * 1024; // 250 MiB uncompressed
export const MAX_LIBRARY_ZIP_RATIO = 100;
export const MAX_LIBRARY_UPLOAD_FILES = 500;
export const MAX_LIBRARY_PATH_DEPTH = 10;

const WIN32_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i;
const SENSITIVE_NAME_RE = /^(?:\.env(?:\..+)?|auth\.json|user-auth\.json(?:\..+)?|.*-credentials\.json(?:\..+)?|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|\.netrc|\.npmrc|\.pypirc|\.git-credentials|.*\.pem|.*\.key|.*\.p12|.*\.pfx)$/i;
const SENSITIVE_DIR_NAMES = new Set([".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".git", ".claude", ".codex", ".cursor", ".gemini"]);
const IGNORED_OS_JUNK_NAMES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);
const ATOMIC_TEMP_FILE_RE = /\.tmp-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export class LibraryValidationError extends Error {
	readonly statusCode: 400 | 404 | 409 | 413 | 415;
	/** Current usage, set when a deletion is refused because the expected usage changed (409). */
	readonly usage?: LibraryUsageSummary;
	/** Current per-entry usage, set together with `usage` on a 409 refusal. */
	readonly usageByEntry?: LibraryUsageByEntry;
	constructor(message: string, statusCode: 400 | 404 | 409 | 413 | 415 = 400, usage?: LibraryUsageSummary, usageByEntry?: LibraryUsageByEntry) {
		super(message);
		this.name = "LibraryValidationError";
		this.statusCode = statusCode;
		this.usage = usage;
		this.usageByEntry = usageByEntry;
	}
}

// Serialized through the shared globalThis "library" queue (queues.ts) so every
// bundle/module instance and withAllProfileWorkQueues share ONE lock.
export function enqueueLibraryWork<T>(fn: () => Promise<T> | T, dataDir?: string): Promise<T> {
	return enqueueNamedSerialWork("library", fn, dataDir);
}

export function resolveLibraryQuotaBytes(): number {
	const raw = process.env.LH_LIBRARY_QUOTA_BYTES;
	if (raw) {
		const n = Number(raw);
		if (Number.isFinite(n) && n >= 1024 * 1024) return Math.floor(n);
	}
	return DEFAULT_LIBRARY_QUOTA_BYTES;
}

export function libraryRootDir(dataDir: string = PATHS.data): string {
	return path.join(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ dataDir), "library");
}

export function libraryFilesDir(dataDir: string = PATHS.data): string {
	return path.join(/* turbopackIgnore: true */ libraryRootDir(dataDir), "files");
}

function libraryCatalogPath(dataDir: string = PATHS.data): string {
	return path.join(/* turbopackIgnore: true */ libraryRootDir(dataDir), "catalog.json");
}

function libraryExtractedCachePath(sha256: string, dataDir: string = PATHS.data): string {
	return path.join(/* turbopackIgnore: true */ libraryRootDir(dataDir), ".meta", "extracted", `${sha256}.json`);
}

function writeBinaryAtomicSync(file: string, bytes: Uint8Array, mode = 0o644): void {
	writeBytesAtomicSync(file, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { mode });
}

function assertWithinRootNoSymlinks(root: string, target: string): string {
	const resolvedRoot = path.resolve(/* turbopackIgnore: true */ root);
	const resolvedTarget = path.resolve(/* turbopackIgnore: true */ target);
	const rel = path.relative(resolvedRoot, resolvedTarget);
	if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
		throw new LibraryValidationError("Path escapes Study Library root", 400);
	}
	// Walk existing prefix segments to ensure no symlink traversal
	const parts = rel ? rel.split(path.sep).filter(Boolean) : [];
	let cur = resolvedRoot;
	for (const part of parts) {
		cur = path.join(/* turbopackIgnore: true */ cur, part);
		const st = fs.lstatSync(/* turbopackIgnore: true */ cur, { throwIfNoEntry: false });
		if (st && st.isSymbolicLink()) {
			throw new LibraryValidationError("Symbolic links are not permitted in Study Library", 400);
		}
	}
	return resolvedTarget;
}

export function sanitizeLibrarySegment(raw: string): string | null {
	const cleaned = raw
		.normalize("NFC")
		.replace(/[\x00-\x1f\x7f]/g, "")
		.replace(/[<>:"/\\|?*]/g, "_")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/[. ]+$/, "");
	if (!cleaned || cleaned === "." || cleaned === "..") return null;
	if (cleaned.length > 160) return cleaned.slice(0, 160).trim() || null;
	if (WIN32_RESERVED_RE.test(cleaned)) return `_${cleaned}`;
	return cleaned;
}

function isBackupExcludedLibrarySegment(segment: string): boolean {
	const lower = segment.toLowerCase();
	return (
		SENSITIVE_NAME_RE.test(segment) ||
		lower.startsWith(".env") ||
		lower.startsWith("auth.json") ||
		lower.startsWith("user-auth.json") ||
		lower.includes("-credentials.json") ||
		lower.startsWith("search.db") ||
		lower.startsWith("library-search.db") ||
		lower === "fts.db" ||
		lower.endsWith("-search.db") ||
		lower.endsWith(".fts.db") ||
		lower.startsWith("search-index.") ||
		lower.endsWith(".extracted.json")
	);
}

function isSensitiveOrJunkSegment(segment: string, isDir: boolean): "junk" | "sensitive" | null {
	const lower = segment.toLowerCase();
	if (lower === "__macosx" || IGNORED_OS_JUNK_NAMES.has(lower) || lower.startsWith("._") || ATOMIC_TEMP_FILE_RE.test(segment)) {
		return "junk";
	}
	if (isDir && SENSITIVE_DIR_NAMES.has(lower)) return "sensitive";
	if (SENSITIVE_NAME_RE.test(segment)) return "sensitive";
	return null;
}

function parseSafeRelativeSegments(rawRelPath: string): { segments: string[]; skipReason?: string } {
	const normalized = rawRelPath.normalize("NFC").replace(/\\/g, "/");
	if (!normalized || normalized.startsWith("/") || normalized.includes("\0") || /^[A-Za-z]:/.test(normalized)) {
		return { segments: [], skipReason: "Unsafe or empty path" };
	}
	const rawParts = normalized.split("/");
	if (rawParts.some((segment) => !segment) || rawParts.length > MAX_LIBRARY_PATH_DEPTH) {
		return { segments: [], skipReason: `Path exceeds max folder depth (${MAX_LIBRARY_PATH_DEPTH})` };
	}
	const out: string[] = [];
	for (let i = 0; i < rawParts.length; i++) {
		const part = rawParts[i]!;
		if (part === "." || part === "..") {
			return { segments: [], skipReason: "Path traversal segment is not allowed" };
		}
		const isDir = i < rawParts.length - 1;
		const flagged = isSensitiveOrJunkSegment(part, isDir);
		if (flagged === "junk") return { segments: [], skipReason: "__junk__" };
		if (flagged === "sensitive") {
			return { segments: [], skipReason: "Protected credential or sensitive config path rejected" };
		}
		const safe = sanitizeLibrarySegment(part);
		if (!safe) return { segments: [], skipReason: "Invalid filename segment" };
		out.push(safe);
	}
	return { segments: out };
}

function emptyCatalog(): LibraryCatalog {
	return { version: 1, updatedAt: new Date().toISOString(), entries: [] };
}

function ensureLibraryDirs(dataDir: string): void {
	assertWithinRootNoSymlinks(dataDir, libraryFilesDir(dataDir));
	fs.mkdirSync(/* turbopackIgnore: true */ libraryFilesDir(dataDir), { recursive: true });
}

export function readLibraryCatalogRaw(
	dataDir: string = PATHS.data,
	onRawRead?: (diskPath: string, rawBytes: Buffer | null) => void,
): LibraryCatalog {
	const catPath = assertWithinRootNoSymlinks(dataDir, libraryCatalogPath(dataDir));
	try {
		const rawBytes = fs.readFileSync(/* turbopackIgnore: true */ catPath);
		onRawRead?.(catPath, rawBytes);
		const raw = rawBytes.toString("utf8");
		const parsed = JSON.parse(raw) as Partial<LibraryCatalog> | null;
		if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
			throw new Error("Invalid Study Library catalog.");
		}
		const entries: LibraryEntry[] = [];
		const seenIds = new Set<string>();
		for (const item of parsed.entries) {
			if (!item || typeof item !== "object" || !isValidLibraryEntryId(item.id) || seenIds.has(item.id) ||
				(item.kind !== "file" && item.kind !== "folder") || typeof item.name !== "string" ||
				!item.name || typeof item.relPath !== "string" || !item.relPath) throw new Error("Invalid Study Library catalog entry.");
			seenIds.add(item.id);
			entries.push(item as LibraryEntry);
		}
		return {
			version: 1,
			updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
			entries,
		};
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			onRawRead?.(catPath, null);
			return emptyCatalog();
		}
		throw error;
	}
}

function folderDiskIdentity(absolute: string): string | undefined {
	const stat = fs.lstatSync(/* turbopackIgnore: true */ absolute, { bigint: true, throwIfNoEntry: false });
	if (!stat?.isDirectory() || stat.ino === 0n || stat.birthtimeNs <= 0n) return undefined;
	return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

function withLocalFolderIdentities(catalog: LibraryCatalog, filesRoot: string, refresh = false): LibraryCatalog {
	return {
		...catalog,
		entries: catalog.entries.map((entry) => entry.kind === "folder" && (refresh || !entry.diskIdentity)
			? { ...entry, diskIdentity: folderDiskIdentity(path.join(/* turbopackIgnore: true */ filesRoot, entry.relPath)) }
			: entry),
	};
}

function writeLibraryCatalogSync(catalog: LibraryCatalog, dataDir: string = PATHS.data): void {
	ensureLibraryDirs(dataDir);
	const normalized: LibraryCatalog = {
		version: 1,
		updatedAt: new Date().toISOString(),
		entries: [...catalog.entries].sort((a, b) => {
			if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
			return a.relPath.localeCompare(b.relPath);
		}),
	};
	writeFileAtomicSync(
		libraryCatalogPath(dataDir),
		`${JSON.stringify(withLocalFolderIdentities(normalized, libraryFilesDir(dataDir)), null, "\t")}\n`,
	);
}

interface LibraryMove {
	from: string;
	to: string;
	removeDestination?: boolean;
	catalog: LibraryCatalog;
}

function recoverLibraryMove(dataDir: string): void {
	const root = libraryRootDir(dataDir);
	const journal = assertWithinRootNoSymlinks(dataDir, path.join(root, "pending-move.json"));
	if (!fs.existsSync(journal)) return;
	const move = JSON.parse(fs.readFileSync(journal, "utf8")) as LibraryMove;
	const from = assertWithinRootNoSymlinks(root, path.join(root, move.from));
	const to = assertWithinRootNoSymlinks(root, path.join(root, move.to));
	const fromExists = fs.readdirSync(path.dirname(from)).includes(path.basename(from));
	const toExists = fs.readdirSync(path.dirname(to)).includes(path.basename(to));
	if (fromExists) {
		if (toExists) throw new Error("Study Library recovery found two copies of a pending move.");
		fs.renameSync(from, to);
	} else if (!toExists && !move.removeDestination) {
		throw new Error("Study Library recovery could not locate a pending move.");
	}
	writeLibraryCatalogSync(move.catalog, dataDir);
	if (move.removeDestination) fs.rmSync(to, { recursive: true, force: true });
	fs.unlinkSync(journal);
}

function commitLibraryMove(move: LibraryMove, dataDir: string): void {
	const journal = path.join(libraryRootDir(dataDir), "pending-move.json");
	writeFileAtomicSync(journal, JSON.stringify(move));
	recoverLibraryMove(dataDir);
}

function newEntryId(kind: "file" | "folder"): string {
	return `lib_${kind === "folder" ? "d" : "f"}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

interface LibraryFileInspection {
	mimeType: AttachmentMimeType;
	kind: AttachmentKind;
	sizeBytes: number;
	sha256: string;
}

const LIBRARY_FILE_HEADER_BYTES = 1024;
const LIBRARY_FILE_HASH_CHUNK_BYTES = 64 * 1024;

function readLibraryFileRange(
	fd: number,
	buffer: Buffer,
	offset: number,
	length: number,
	position: number,
	filename: string,
): void {
	let read = 0;
	while (read < length) {
		const count = fs.readSync(fd, buffer, offset + read, length - read, position + read);
		if (!count) throw new Error(`Study Library file ended during validation: ${filename}`);
		read += count;
	}
}

/**
 * Bounded file inspection: PDF/image files are sniffed via a 1 KiB header and hashed in
 * 64 KiB chunks on the same descriptor; ZIP/text/document files are read into a bound RAM buffer.
 */
function inspectLibraryFileSync(absPath: string, filename: string, declaredMimeType?: string): LibraryFileInspection | null {
	const fd = fs.openSync(/* turbopackIgnore: true */ absPath, "r");
	try {
		const stat = fs.fstatSync(fd);
		if (!stat.isFile() || stat.size <= 0) return null;
		const size = stat.size;
		const headerLength = Math.min(size, LIBRARY_FILE_HEADER_BYTES);
		const header = Buffer.allocUnsafe(headerLength);
		readLibraryFileRange(fd, header, 0, headerLength, 0, filename);
		const headerMime = detectAttachmentMimeType(header);
		const headerKind = headerMime ? attachmentKindForMime(headerMime) : null;
		if (headerMime && headerKind && (headerMime === "application/pdf" || headerKind === "image")) {
			if (size > attachmentMaxBytesForKind(headerKind)) return null;
			const hash = createHash("sha256").update(header);
			const chunk = Buffer.allocUnsafe(LIBRARY_FILE_HASH_CHUNK_BYTES);
			let position = headerLength;
			while (position < size) {
				const length = Math.min(chunk.length, size - position);
				const count = fs.readSync(fd, chunk, 0, length, position);
				if (!count) throw new Error(`Study Library file ended during validation: ${filename}`);
				hash.update(chunk.subarray(0, count));
				position += count;
			}
			return { mimeType: headerMime, kind: headerKind, sizeBytes: size, sha256: hash.digest("hex") };
		}
		if (size > MAX_ATTACHMENT_DOCUMENT_BYTES) return null;
		const bytes = Buffer.allocUnsafe(size);
		bytes.set(header);
		readLibraryFileRange(fd, bytes, headerLength, size - headerLength, headerLength, filename);
		const mime = detectAttachmentMimeType(bytes, { filename, declaredMimeType });
		if (!mime) return null;
		const kind = attachmentKindForMime(mime);
		if (!kind || size > attachmentMaxBytesForKind(kind)) return null;
		return { mimeType: mime, kind, sizeBytes: size, sha256: sha256Of(bytes) };
	} finally {
		fs.closeSync(fd);
	}
}

/**
 * Self-healing disk reconciliation: keeps catalog.json consistent if files/folders were
 * added, moved, or removed directly on disk, preserving folder IDs via filesystem identity and file IDs via path or (sha256 + size).
 */
export function reconcileLibraryCatalog(
	dataDir: string = PATHS.data,
	persist = true,
	onCatalogRawRead?: (diskPath: string, rawBytes: Buffer | null) => void,
): LibraryCatalog {
	// Fail closed before recovery/mkdir/catalog writes when the profile is exclusively maintained.
	// persist === false stays strictly read-only and intentionally skips this guard.
	if (persist) assertProfilePathWritable(libraryRootDir(dataDir));
	const filesRoot = libraryFilesDir(dataDir);
	if (persist) recoverLibraryRestore(dataDir);
	assertWithinRootNoSymlinks(dataDir, filesRoot);
	if (persist) recoverLibraryMove(dataDir);
	const catalog = readLibraryCatalogRaw(dataDir, onCatalogRawRead);
	// Only a complete scan may replace the catalog or become a backup.
	if (!fs.lstatSync(/* turbopackIgnore: true */ filesRoot, { throwIfNoEntry: false })) {
		// If the entire library is offline, its catalog is missing too. Check the
		// independent archive inventory before any caller can recreate the root.
		if (catalog.entries.length === 0 && !hadLibraryBackup(dataDir)) return catalog;
		throw new LibraryValidationError("Study Library files directory is missing.", 409);
	}

	const diskFolders = new Map<string, string | undefined>();
	const diskFiles = new Map<string, { sizeBytes: number; mtimeMs: number; absPath: string }>();

	const walk = (absDir: string, relPrefix: string, depth: number) => {
		if (depth > MAX_LIBRARY_PATH_DEPTH) return;
		const dirents = fs.readdirSync(/* turbopackIgnore: true */ absDir, { withFileTypes: true });
		for (const d of dirents) {
			if (d.isSymbolicLink()) continue;
			if (sanitizeLibrarySegment(d.name) !== d.name) continue;
			const flagged = isSensitiveOrJunkSegment(d.name, d.isDirectory());
			if (flagged) continue;
			const rel = relPrefix ? `${relPrefix}/${d.name}` : d.name;
			const abs = path.join(/* turbopackIgnore: true */ absDir, d.name);
			if (d.isDirectory()) {
				diskFolders.set(rel, folderDiskIdentity(abs));
				walk(abs, rel, depth + 1);
			} else if (d.isFile()) {
				const st = fs.lstatSync(/* turbopackIgnore: true */ abs);
				if (!st.isSymbolicLink() && st.isFile() && st.size > 0) {
					diskFiles.set(rel, { sizeBytes: st.size, mtimeMs: st.mtimeMs, absPath: abs });
				}
			}
		}
	};
	walk(filesRoot, "", 0);

	const oldByPath = new Map<string, LibraryEntry>();
	const oldFoldersByIdentity = new Map<string, LibraryEntry | null>();
	const missingFileCandidates: LibraryEntry[] = [];
	let changed = false;

	for (const e of catalog.entries) {
		oldByPath.set(e.relPath, e);
		if (e.kind === "folder" && e.diskIdentity) {
			oldFoldersByIdentity.set(e.diskIdentity, oldFoldersByIdentity.has(e.diskIdentity) ? null : e);
		}
		if (e.kind === "file" && !diskFiles.has(e.relPath)) {
			missingFileCandidates.push(e);
			changed = true;
		} else if (e.kind === "folder" && !diskFolders.has(e.relPath)) {
			changed = true;
		}
	}

	const nextEntries: LibraryEntry[] = [];
	const folderIdByPath = new Map<string, string>();
	const nowIso = new Date().toISOString();

	// 1. Folders top-down
	const sortedFolders = Array.from(diskFolders.keys()).sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
	for (const rel of sortedFolders) {
		const parts = rel.split("/");
		const name = parts.at(-1)!;
		const parentRel = parts.length > 1 ? parts.slice(0, -1).join("/") : null;
		const parentId = parentRel ? (folderIdByPath.get(parentRel) ?? null) : null;
		const onPath = oldByPath.get(rel);
		const diskIdentity = diskFolders.get(rel);
		const existing = (diskIdentity ? oldFoldersByIdentity.get(diskIdentity) : undefined)
			?? (onPath?.kind === "folder" && (!onPath.diskIdentity || onPath.diskIdentity === diskIdentity) ? onPath : undefined);
		if (existing) {
			folderIdByPath.set(rel, existing.id);
			const moved = existing.relPath !== rel || existing.parentId !== parentId;
			const updated = moved || existing.diskIdentity !== diskIdentity
				? { ...existing, parentId, name, relPath: rel, diskIdentity, updatedAt: moved ? nowIso : existing.updatedAt }
				: existing;
			if (updated !== existing) changed = true;
			nextEntries.push(updated);
		} else {
			const id = newEntryId("folder");
			folderIdByPath.set(rel, id);
			nextEntries.push({
				id,
				kind: "folder",
				diskIdentity,
				parentId,
				name,
				relPath: rel,
				createdAt: nowIso,
				updatedAt: nowIso,
			});
			changed = true;
		}
	}

	// 2. Files (preserving IDs on untouched path OR sha256+size move)
	const usedMigratedIds = new Set<string>();
	for (const [rel, info] of Array.from(diskFiles.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
		const parts = rel.split("/");
		const name = parts.at(-1)!;
		const parentRel = parts.length > 1 ? parts.slice(0, -1).join("/") : null;
		const parentId = parentRel ? (folderIdByPath.get(parentRel) ?? null) : null;
		const existing = oldByPath.get(rel);

		if (existing && existing.kind === "file" && existing.sizeBytes === info.sizeBytes && existing.mimeType &&
			Math.floor(info.mtimeMs) <= Date.parse(existing.updatedAt)) {
			const updated = existing.parentId !== parentId || existing.name !== name
				? { ...existing, parentId, name, updatedAt: nowIso }
				: existing;
			if (updated !== existing) changed = true;
			nextEntries.push(updated);
			continue;
		}

		// Inspect the file via bounded streaming reads (no full-file readFileSync).
		const inspection = inspectLibraryFileSync(info.absPath, name);
		if (!inspection) continue;
		const { mimeType: mime, kind, sizeBytes, sha256 } = inspection;

		// Preserve ID if exact file existed at same path (updated content) or moved on disk
		let id: string;
		let createdAt = nowIso;
		if (existing && existing.kind === "file") {
			id = existing.id;
			createdAt = existing.createdAt;
		} else {
			const matches = missingFileCandidates.filter(
				(c) => !usedMigratedIds.has(c.id) && c.sha256 === sha256 && c.sizeBytes === sizeBytes,
			);
			const moved = matches.length === 1 ? matches[0] : undefined;
			if (moved) {
				id = moved.id;
				createdAt = moved.createdAt;
				usedMigratedIds.add(moved.id);
			} else {
				id = newEntryId("file");
			}
		}

		nextEntries.push({
			id,
			kind: "file",
			parentId,
			name,
			relPath: rel,
			createdAt,
			updatedAt: nowIso,
			sha256,
			sizeBytes,
			mimeType: mime,
			attachmentKind: kind,
		});
		changed = true;
	}

	const next: LibraryCatalog = { version: 1, updatedAt: nowIso, entries: nextEntries };
	if (changed && persist) {
		writeLibraryCatalogSync(next, dataDir);
	}
	return next;
}

/**
 * Reports where each Library ID is linked, from the CURRENT SQLite stores only
 * (chats.settings_json, goals.payload_json, exam_simulations.payload_json) in one
 * read snapshot — never the legacy JSON directories, and never chat messages or
 * image snapshots. Fail-closed: an unreadable/corrupt stored record throws instead
 * of silently reporting a false "unused".
 */
export function computeLibraryUsageMap(dataDir: string = PATHS.data): Record<string, LibraryUsageSummary> {
	return readLibraryUsage(dataDir);
}

export function readLibraryUsage(dataDir: string, staged?: { db: DatabaseSync; required: Set<string> }): Record<string, LibraryUsageSummary> {
	const map: Record<string, LibraryUsageSummary> = {};
	type OwnerKind = "chat" | "goal" | "examSim" | "flashcard";
	const addRef = (kind: OwnerKind, libraryId: string, ownerId: string, title: string | undefined) => {
		if (!map[libraryId]) map[libraryId] = { chatIds: [], goalIds: [], examSimIds: [], totalRefs: 0 };
		const u = map[libraryId]!;
		const list = kind === "chat" ? u.chatIds : kind === "goal" ? u.goalIds : kind === "flashcard" ? (u.flashcardIds ??= []) : u.examSimIds;
		if (!list.includes(ownerId)) {
			list.push(ownerId);
			u.totalRefs++;
		}
		if (title) {
			const titles = kind === "chat" ? (u.chatTitles ??= {}) : kind === "goal" ? (u.goalTitles ??= {}) : kind === "flashcard" ? (u.flashcardTitles ??= {}) : (u.examSimTitles ??= {});
			if (!titles[ownerId]) titles[ownerId] = title;
		}
	};
	const asRecord = (raw: string, what: string): Record<string, unknown> => {
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`Corrupt ${what} record in Study Library usage check.`);
		return parsed as Record<string, unknown>;
	};
	const titleOf = (value: unknown): string | undefined =>
		typeof value === "string" && value.trim() ? value : undefined;
	// A PRESENT reference field must be structurally sound — silently treating it as
	// empty would report a linked file as unused. An ABSENT field is fine (no links).
	const chatLinkIds = (settings: Record<string, unknown>): string[] => {
		if (!("libraryAccess" in settings) || settings.libraryAccess === undefined) return [];
		const access = settings.libraryAccess;
		if (!access || typeof access !== "object" || Array.isArray(access)) {
			throw new Error("Corrupt chat libraryAccess in Study Library usage check.");
		}
		const allowed = (access as Record<string, unknown>).allowedIds;
		if (allowed !== undefined && (!Array.isArray(allowed) || allowed.some((id) => typeof id !== "string" || !isValidLibraryEntryId(id)))) {
			throw new Error("Corrupt chat libraryAccess.allowedIds in Study Library usage check.");
		}
		// Ambiguous legacy grants are paused, not unlinked — they still count as usages.
		const ambiguous = (settings.goalLibrarySync as Record<string, unknown> | undefined)?.ambiguousIds;
		if (ambiguous !== undefined && (!Array.isArray(ambiguous) || ambiguous.some((id) => typeof id !== "string" || !isValidLibraryEntryId(id)))) {
			throw new Error("Corrupt chat goalLibrarySync.ambiguousIds in Study Library usage check.");
		}
		return [...((allowed as string[] | undefined) ?? []), ...((ambiguous as string[] | undefined) ?? [])];
	};
	const refLinkIds = (value: unknown, what: string): string[] => {
		if (value === undefined) return [];
		if (!Array.isArray(value)) throw new Error(`Corrupt ${what} references in Study Library usage check.`);
		return value.map((item) => {
			if (!item || typeof item !== "object" || Array.isArray(item) || !isValidLibraryEntryId((item as { id?: unknown }).id)) {
				throw new Error(`Corrupt ${what} reference in Study Library usage check.`);
			}
			return (item as { id: string }).id;
		});
	};

	const readLinks = (db: DatabaseSync) => {
		const chatRows = db.prepare(
			"SELECT id, title, settings_json FROM chats WHERE version <= ? ORDER BY id ASC",
		).all(CURRENT_CHAT_VERSION) as unknown as Array<{ id: string; title: string; settings_json: string | null }>;
		for (const row of chatRows) {
			if (row.settings_json == null) continue;
			for (const libraryId of chatLinkIds(asRecord(row.settings_json, "chat settings"))) {
				addRef("chat", libraryId, row.id, titleOf(row.title));
			}
		}
		const goalRows = db.prepare(
			"SELECT id, payload_json FROM goals ORDER BY id ASC",
		).all() as unknown as Array<{ id: string; payload_json: string }>;
		for (const row of goalRows) {
			const goal = asRecord(row.payload_json, "goal");
			for (const libraryId of refLinkIds(goal.libraryRefs, "goal")) {
				addRef("goal", libraryId, row.id, titleOf(goal.title));
			}
		}
		const simRows = db.prepare(
			"SELECT id, payload_json FROM exam_simulations ORDER BY id ASC",
		).all() as unknown as Array<{ id: string; payload_json: string }>;
		for (const row of simRows) {
			const sim = asRecord(row.payload_json, "exam simulation");
			for (const libraryId of refLinkIds(sim.sourceLibraryRefs, "exam simulation")) {
				addRef("examSim", libraryId, row.id, titleOf(sim.title));
			}
		}
	};
	if (staged) readLinks(staged.db);
	else withAppReadTransaction(readLinks, dataDir);

	const file = path.join(/* turbopackIgnore: true */ dataDir, "core-plugin-data", "flashcards", "flashcards.json");
	if (fs.existsSync(file)) {
		const state = asRecord(fs.readFileSync(file, "utf8"), "flashcards");
		// Generation persists its source before producing the first card. A failed
		// batch needs the same file for retry but is not itself a live flashcard.
		if (staged) {
			for (const source of Object.values(state.fileSources ?? {}) as Array<{ id: string; source?: { libraryId?: string } }>) {
				if (source.source) {
					const id = source.source.libraryId;
					if (!isValidLibraryEntryId(id)) throw new Error("Invalid Study Library file source.");
					staged.required.add(id);
				} else if (typeof source.id !== "string" || !/^[a-f0-9-]{36}$/i.test(source.id) ||
					!fs.existsSync(path.join(/* turbopackIgnore: true */ path.dirname(file), "sources", source.id + ".md"))) {
					throw new Error("Missing flashcard generation source.");
				}
			}
		}
		for (const card of Object.values(state.propositions ?? {}) as Array<{ id: string; name: string; source?: { libraryId?: string } }>) {
			const id = card.source?.libraryId;
			if (id !== undefined) {
				if (!isValidLibraryEntryId(id) || typeof card.id !== "string") throw new Error("Invalid flashcard source.");
				addRef("flashcard", id, card.id, titleOf(card.name));
			}
		}
	}
	return map;
}

/** Merges per-entry usage over a deleted entry set (folder + descendants), each owner once. */
function aggregateLibraryUsage(
	map: Record<string, LibraryUsageSummary>,
	entryIds: Iterable<string>,
): LibraryUsageSummary {
	const out: LibraryUsageSummary = { chatIds: [], goalIds: [], examSimIds: [], totalRefs: 0 };
	const addAll = (ids: string[], target: string[], titles: Record<string, string> | undefined, into: () => Record<string, string>) => {
		for (const id of ids) {
			if (!target.includes(id)) {
				target.push(id);
				out.totalRefs++;
			}
			const title = titles?.[id];
			if (title) {
				const record = into();
				if (!record[id]) record[id] = title;
			}
		}
	};
	for (const entryId of entryIds) {
		const u = map[entryId];
		if (!u) continue;
		addAll(u.chatIds, out.chatIds, u.chatTitles, () => (out.chatTitles ??= {}));
		addAll(u.goalIds, out.goalIds, u.goalTitles, () => (out.goalTitles ??= {}));
		if (u.flashcardIds) addAll(u.flashcardIds, out.flashcardIds ??= [], u.flashcardTitles, () => (out.flashcardTitles ??= {}));
		addAll(u.examSimIds, out.examSimIds, u.examSimTitles, () => (out.examSimTitles ??= {}));
	}
	return out;
}

function sameIdSet(expected: readonly string[] | undefined, actual: readonly string[]): boolean {
	const wanted = new Set(expected ?? []);
	return wanted.size === actual.length && actual.every((id) => wanted.has(id));
}

const EMPTY_ENTRY_USAGE: LibraryEntryUsageIds = { chatIds: [], goalIds: [], examSimIds: [] };

/** Per-entry ID sets for exactly the given entries (empty where unlinked) — the pairing a guarded deletion checks. */
function usageByEntryOf(
	map: Record<string, LibraryUsageSummary>,
	entryIds: Iterable<string>,
): LibraryUsageByEntry {
	const out: LibraryUsageByEntry = {};
	for (const entryId of entryIds) {
		const u = map[entryId];
		out[entryId] = u
			? { chatIds: [...u.chatIds], goalIds: [...u.goalIds], examSimIds: [...u.examSimIds], ...(u.flashcardIds ? { flashcardIds: [...u.flashcardIds] } : {}) }
			: { chatIds: [], goalIds: [], examSimIds: [] };
	}
	return out;
}

function validateExpectedUsageShape(expected: unknown): LibraryUsageByEntry {
	if (!expected || typeof expected !== "object" || Array.isArray(expected)) {
		throw new LibraryValidationError("Expected usage is invalid.", 400);
	}
	for (const value of Object.values(expected as Record<string, unknown>)) {
		if (!value || typeof value !== "object" || Array.isArray(value)) {
			throw new LibraryValidationError("Expected usage is invalid.", 400);
		}
		for (const field of ["chatIds", "goalIds", "examSimIds", "flashcardIds"] as const) {
			const ids = (value as Record<string, unknown>)[field];
			if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => typeof id !== "string"))) {
				throw new LibraryValidationError("Expected usage is invalid.", 400);
			}
		}
	}
	return expected as LibraryUsageByEntry;
}

function sameEntryUsage(expected: LibraryUsageByEntry, usageMap: Record<string, LibraryUsageSummary>, entryIds: ReadonlySet<string>): boolean {
	if (Object.keys(expected).length !== entryIds.size) return false;
	for (const entryId of entryIds) {
		const exp = expected[entryId];
		if (!exp) return false;
		const cur = usageMap[entryId] ?? EMPTY_ENTRY_USAGE;
		if (!sameIdSet(exp.chatIds, cur.chatIds)
			|| !sameIdSet(exp.goalIds, cur.goalIds)
			|| !sameIdSet(exp.flashcardIds, cur.flashcardIds ?? [])
			|| !sameIdSet(exp.examSimIds, cur.examSimIds)) return false;
	}
	return true;
}

export function listLibrary(
	opts: { dataDir?: string; includeUsage?: boolean } = {},
): LibraryListResponse {
	const dataDir = opts.dataDir ?? PATHS.data;
	const catalog = reconcileLibraryCatalog(dataDir);
	let totalFiles = 0;
	let totalFolders = 0;
	let totalBytes = 0;
	for (const e of catalog.entries) {
		if (e.kind === "folder") totalFolders++;
		else {
			totalFiles++;
			totalBytes += e.sizeBytes ?? 0;
		}
	}
	return {
		entries: catalog.entries,
		totalFiles,
		totalFolders,
		totalBytes,
		quotaBytes: resolveLibraryQuotaBytes(),
		...(opts.includeUsage ? { usageById: computeLibraryUsageMap(dataDir) } : {}),
	};
}

export function resolveLibraryEntryById(
	id: string,
	dataDir: string = PATHS.data,
): { entry: LibraryEntry; absPath: string } | null {
	if (!isValidLibraryEntryId(id)) return null;
	const catalog = reconcileLibraryCatalog(dataDir);
	const entry = catalog.entries.find((e) => e.id === id);
	if (!entry) return null;
	const filesRoot = libraryFilesDir(dataDir);
	const absPath = assertWithinRootNoSymlinks(filesRoot, path.join(/* turbopackIgnore: true */ filesRoot, ...entry.relPath.split("/")));
	if (!fs.existsSync(/* turbopackIgnore: true */ absPath)) return null;
	return { entry, absPath };
}

export function resolveLibraryEntryByRelPath(
	relPath: string,
	dataDir: string = PATHS.data,
): { entry: LibraryEntry; absPath: string } | null {
	const clean = relPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
	const catalog = reconcileLibraryCatalog(dataDir);
	const entry = catalog.entries.find((e) => e.relPath === clean);
	if (!entry) return null;
	const filesRoot = libraryFilesDir(dataDir);
	const absPath = assertWithinRootNoSymlinks(filesRoot, path.join(/* turbopackIgnore: true */ filesRoot, ...entry.relPath.split("/")));
	if (!fs.existsSync(/* turbopackIgnore: true */ absPath)) return null;
	return { entry, absPath };
}

export function createLibraryFolder(
	input: { name: string; parentId?: string | null; dataDir?: string },
): Promise<LibraryEntry> {
	const dataDir = input.dataDir ?? PATHS.data;
	return enqueueLibraryWork(() => {
		assertProfilePathWritable(libraryRootDir(dataDir));
		const catalog = reconcileLibraryCatalog(dataDir);
		ensureLibraryDirs(dataDir);
		const safeName = sanitizeLibrarySegment(input.name);
		if (!safeName) throw new LibraryValidationError("Folder name is invalid.", 400);
		if (isSensitiveOrJunkSegment(safeName, true)) {
			throw new LibraryValidationError("That folder name is reserved or not allowed.", 400);
		}

		let parentRel = "";
		let parentId: string | null = null;
		if (input.parentId) {
			const parent = catalog.entries.find((e) => e.id === input.parentId && e.kind === "folder");
			if (!parent) throw new LibraryValidationError("Parent folder not found.", 404);
			parentRel = parent.relPath;
			parentId = parent.id;
			if (parentRel.split("/").length >= MAX_LIBRARY_PATH_DEPTH) {
				throw new LibraryValidationError(`Maximum folder depth (${MAX_LIBRARY_PATH_DEPTH}) reached.`, 400);
			}
		}

		const relPath = parentRel ? `${parentRel}/${safeName}` : safeName;
		if (catalog.entries.some((e) => e.relPath.toLowerCase() === relPath.toLowerCase())) {
			throw new LibraryValidationError(`An item named "${safeName}" already exists here.`, 409);
		}

		const filesRoot = libraryFilesDir(dataDir);
		const absDir = assertWithinRootNoSymlinks(filesRoot, path.join(/* turbopackIgnore: true */ filesRoot, ...relPath.split("/")));
		fs.mkdirSync(/* turbopackIgnore: true */ absDir, { recursive: true });

		const nowIso = new Date().toISOString();
		const entry: LibraryEntry = {
			id: newEntryId("folder"),
			kind: "folder",
			parentId,
			name: safeName,
			relPath,
			createdAt: nowIso,
			updatedAt: nowIso,
		};
		catalog.entries.push(entry);
		writeLibraryCatalogSync(catalog, dataDir);
		emit("library-changed", {});
		return entry;
	}, dataDir);
}

/**
 * Crash-safe rename / move preserving stable IDs for the entry and every descendant.
 */
export function moveOrRenameLibraryEntry(
	id: string,
	patch: { name?: string; parentId?: string | null; dataDir?: string },
): Promise<LibraryEntry> {
	const dataDir = patch.dataDir ?? PATHS.data;
	return enqueueLibraryWork(() => {
		assertProfilePathWritable(libraryRootDir(dataDir));
		const catalog = reconcileLibraryCatalog(dataDir);
		const entry = catalog.entries.find((e) => e.id === id);
		if (!entry) throw new LibraryValidationError("Library entry not found.", 404);

		const nextName = patch.name !== undefined ? sanitizeLibrarySegment(patch.name) : entry.name;
		if (!nextName) throw new LibraryValidationError("Invalid name.", 400);
		if (isSensitiveOrJunkSegment(nextName, entry.kind === "folder")) {
			throw new LibraryValidationError("That name is reserved or not allowed.", 400);
		}

		const nextParentId = patch.parentId !== undefined ? patch.parentId : entry.parentId;
		let nextParentRel = "";
		if (nextParentId !== null) {
			const targetParent = catalog.entries.find((e) => e.id === nextParentId && e.kind === "folder");
			if (!targetParent) throw new LibraryValidationError("Destination folder not found.", 404);
			if (entry.kind === "folder") {
				if (targetParent.id === entry.id || targetParent.relPath.startsWith(`${entry.relPath}/`)) {
					throw new LibraryValidationError("Cannot move a folder into itself.", 400);
				}
			}
			nextParentRel = targetParent.relPath;
		}

		const nextRelPath = nextParentRel ? `${nextParentRel}/${nextName}` : nextName;
		if (nextRelPath === entry.relPath) return entry;

		// Check depth limit for folder subtree
		const oldPrefix = `${entry.relPath}/`;
		const descendants = entry.kind === "folder"
			? catalog.entries.filter((e) => e.relPath.startsWith(oldPrefix))
			: [];
		const maxSubDepth = descendants.reduce(
			(max, d) => Math.max(max, d.relPath.slice(oldPrefix.length).split("/").length),
			0,
		);
		if (nextRelPath.split("/").length + maxSubDepth > MAX_LIBRARY_PATH_DEPTH) {
			throw new LibraryValidationError(`Move exceeds maximum folder depth (${MAX_LIBRARY_PATH_DEPTH}).`, 400);
		}

		if (
			catalog.entries.some(
				(e) => e.id !== entry.id && e.relPath.toLowerCase() === nextRelPath.toLowerCase(),
			)
		) {
			throw new LibraryValidationError(`An item named "${nextName}" already exists in the destination.`, 409);
		}

		const filesRoot = libraryFilesDir(dataDir);
		const oldAbs = assertWithinRootNoSymlinks(filesRoot, path.join(/* turbopackIgnore: true */ filesRoot, ...entry.relPath.split("/")));
		const newAbs = assertWithinRootNoSymlinks(filesRoot, path.join(/* turbopackIgnore: true */ filesRoot, ...nextRelPath.split("/")));
		if (fs.readdirSync(path.dirname(newAbs)).includes(path.basename(newAbs))) {
			throw new LibraryValidationError(`An item named "${nextName}" already exists on the server.`, 409);
		}
		let mimeType = entry.mimeType;
		if (entry.kind === "file" && path.extname(entry.name).toLowerCase() !== path.extname(nextName).toLowerCase()) {
			mimeType = detectAttachmentMimeType(fs.readFileSync(oldAbs), { filename: nextName }) ?? undefined;
			if (!mimeType) throw new LibraryValidationError("This filename extension does not match a supported study file.", 415);
		}
		fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(newAbs), { recursive: true });

		const nowIso = new Date().toISOString();
		const updatedEntries = catalog.entries.map((item) => {
			if (item.id === entry.id) {
				return {
					...item,
					parentId: nextParentId,
					name: nextName,
					relPath: nextRelPath,
					...(mimeType ? { mimeType, attachmentKind: attachmentKindForMime(mimeType) ?? undefined } : {}),
					updatedAt: nowIso,
				};
			}
			if (entry.kind === "folder" && item.relPath.startsWith(oldPrefix)) {
				return {
					...item,
					relPath: `${nextRelPath}/${item.relPath.slice(oldPrefix.length)}`,
					updatedAt: nowIso,
				};
			}
			return item;
		});
		const root = libraryRootDir(dataDir);
		commitLibraryMove({
			from: path.relative(root, oldAbs),
			to: path.relative(root, newAbs),
			catalog: { ...catalog, entries: updatedEntries },
		}, dataDir);
		emit("library-changed", {});
		return updatedEntries.find((e) => e.id === entry.id)!;
	}, dataDir);
}

export function deleteLibraryEntry(
	id: string,
	opts: { dataDir?: string; expectedUsage?: LibraryUsageByEntry | null } = {},
): Promise<{ deletedCount: number; usage: LibraryUsageSummary }> {
	const dataDir = opts.dataDir ?? PATHS.data;
	return enqueueLibraryWork(() => {
		assertProfilePathWritable(libraryRootDir(dataDir));
		const catalog = reconcileLibraryCatalog(dataDir);
		const entry = catalog.entries.find((e) => e.id === id);
		if (!entry) throw new LibraryValidationError("Library entry not found.", 404);

		const prefix = `${entry.relPath}/`;
		const toRemove = new Set<string>([entry.id]);
		if (entry.kind === "folder") {
			for (const e of catalog.entries) {
				if (e.relPath.startsWith(prefix)) toRemove.add(e.id);
			}
		}

		// Usage check and deletion run in this one serialized, synchronous section:
		// the library queue admits no competing library mutation in between, and the
		// usage read itself is one SQLite snapshot. A changed usage refuses (409)
		// before anything on disk is touched, so the file always remains.
		const usageMap = computeLibraryUsageMap(dataDir);
		const usage = aggregateLibraryUsage(usageMap, toRemove);
		const usageByEntry = usageByEntryOf(usageMap, toRemove);
		if (opts.expectedUsage !== undefined) {
			const expected = validateExpectedUsageShape(opts.expectedUsage);
			if (!sameEntryUsage(expected, usageMap, toRemove)) {
				throw new LibraryValidationError(
					"Library usage changed since the deletion was prepared. Review the current uses and confirm again.",
					409,
					usage,
					usageByEntry,
				);
			}
		} else if (usage.totalRefs > 0) {
			// Legacy callers without an expectation may only delete unlinked material;
			// a linked deletion always needs the current usage confirmed (409 above).
			throw new LibraryValidationError(
				"This item is linked elsewhere. Review the current uses and confirm the deletion again.",
				409,
				usage,
				usageByEntry,
			);
		}

		const filesRoot = libraryFilesDir(dataDir);
		const absTarget = assertWithinRootNoSymlinks(filesRoot, path.join(/* turbopackIgnore: true */ filesRoot, ...entry.relPath.split("/")));

		const remaining = catalog.entries.filter((e) => !toRemove.has(e.id));
		const remainingHashes = new Set(remaining.map((e) => e.sha256).filter(Boolean));
		const removedHashes = new Set(
			catalog.entries.filter((e) => toRemove.has(e.id) && e.sha256).map((e) => e.sha256!),
		);
		commitLibraryMove({
			from: path.relative(libraryRootDir(dataDir), absTarget),
			to: `.deleted-${randomUUID()}`,
			removeDestination: true,
			catalog: { ...catalog, entries: remaining },
		}, dataDir);
		for (const sha of removedHashes) {
			if (!remainingHashes.has(sha)) {
				try { fs.rmSync(/* turbopackIgnore: true */ libraryExtractedCachePath(sha, dataDir), { force: true }); } catch { /* ignore */ }
				try { fs.rmSync(/* turbopackIgnore: true */ libraryExtractedCachePath(`${sha}.pdf`, dataDir), { force: true }); } catch { /* ignore */ }
			}
		}
		emit("library-changed", {});
		return { deletedCount: toRemove.size, usage };
	}, dataDir);
}

function readLibraryZip(bytes: Uint8Array, remainingBytes: number, skipped: LibraryUploadSkippedItem[]): Map<string, Uint8Array> {
	const files = new Map<string, Uint8Array>();
	for (const entry of zipEntries(bytes, MAX_LIBRARY_UPLOAD_FILES)) {
		const { name, size } = entry;
		if (entry.symlink) {
			skipped.push({ path: name, reason: "Symbolic links inside ZIP archives are not allowed." });
			continue;
		}
		if (name.endsWith("/")) continue;
		const parsed = parseSafeRelativeSegments(name);
		if (parsed.skipReason) {
			if (parsed.skipReason !== "__junk__") skipped.push({ path: name, reason: parsed.skipReason });
			continue;
		}
		if (!entry.compressionSupported) {
			skipped.push({ path: name, reason: "Encrypted or unsupported ZIP compression." });
			continue;
		}
		if (!size || size > MAX_LIBRARY_TRANSFER_FILE_BYTES) {
			skipped.push({ path: name, reason: size ? "Exceeds 25 MB per-file limit." : "File is empty." });
			continue;
		}
		const normalized = parsed.segments.join("/");
		if (files.has(normalized)) {
			skipped.push({ path: name, reason: "Duplicate ZIP path." });
			continue;
		}
		if (size > remainingBytes || size > entry.compressedSize * MAX_LIBRARY_ZIP_RATIO) {
			throw new LibraryValidationError("ZIP archive exceeds its expansion limit.", 413);
		}
		files.set(normalized, entry.read(remainingBytes));
		remainingBytes -= size;
	}
	return files;
}

export interface LibraryUploadFileInput {
	relativePath: string;
	bytes: Uint8Array;
	declaredMimeType?: string;
}

export function uploadToLibrary(input: {
	files: LibraryUploadFileInput[];
	parentId?: string | null;
	/** Optional relative folder path (e.g. "Study Plans/Chemistry Final"); auto-created if missing. */
	folderPath?: string | null;
	/** "overwrite" (default) replaces same-path files in-place; "preserve" relinks identical content at the target path and suffixes different content so existing files are never overwritten. */
	conflictPolicy?: "overwrite" | "preserve";
	dataDir?: string;
}): Promise<LibraryUploadResult> {
	const dataDir = input.dataDir ?? PATHS.data;
	const conflictPolicy = input.conflictPolicy ?? "overwrite";
	return enqueueLibraryWork(() => {
		assertProfilePathWritable(libraryRootDir(dataDir));
		const catalog = reconcileLibraryCatalog(dataDir);
		ensureLibraryDirs(dataDir);
		const quotaBytes = resolveLibraryQuotaBytes();
		let currentTotalBytes = catalog.entries.reduce((s, e) => s + (e.kind === "file" ? (e.sizeBytes ?? 0) : 0), 0);

		let baseParentRel = "";
		if (input.parentId) {
			const parent = catalog.entries.find((e) => e.id === input.parentId && e.kind === "folder");
			if (!parent) throw new LibraryValidationError("Destination folder not found.", 404);
			baseParentRel = parent.relPath;
		}
		if (input.folderPath && input.folderPath.trim()) {
			const parsedFolder = parseSafeRelativeSegments(input.folderPath.trim());
			if (parsedFolder.skipReason || parsedFolder.segments.length === 0) {
				throw new LibraryValidationError(parsedFolder.skipReason ?? "Invalid destination folder path.", 400);
			}
			const folderRel = parsedFolder.segments.join("/");
			baseParentRel = baseParentRel ? `${baseParentRel}/${folderRel}` : folderRel;
		}

		// Expand any top-level .zip archives into flat validated file candidates (no recursive ZIP unpacking!)
		const candidates: LibraryUploadFileInput[] = [];
		const skipped: LibraryUploadSkippedItem[] = [];
		let totalExpandedBytes = 0;

		for (const item of input.files) {
			const lowerName = item.relativePath.toLowerCase();
			if (lowerName.endsWith(".zip")) {
				if (item.bytes.byteLength > MAX_LIBRARY_ZIP_UPLOAD_BYTES) {
					throw new LibraryValidationError(
						`ZIP archive "${path.posix.basename(item.relativePath)}" exceeds the ${Math.round(MAX_LIBRARY_ZIP_UPLOAD_BYTES / (1024 * 1024))} MB limit.`,
						413,
					);
				}
				const zipBaseFolder = sanitizeLibrarySegment(path.posix.basename(item.relativePath, path.posix.extname(item.relativePath))) ?? "Archive";
				let entries: [string, Uint8Array][];
				try {
					const storageBudget = MAX_LIBRARY_ZIP_UNCOMPRESSED_BYTES - totalExpandedBytes;
					const ratioBudget = item.bytes.length * MAX_LIBRARY_ZIP_RATIO;
					entries = [...readLibraryZip(item.bytes, Math.min(storageBudget, ratioBudget), skipped)];
				} catch (error) {
					if (error instanceof LibraryValidationError) throw error;
					throw new LibraryValidationError("Could not unpack the ZIP archive.");
				}
				for (const [, bytes] of entries) totalExpandedBytes += bytes.length;

				// If ZIP already wraps everything inside one top-level directory, avoid double-nesting
				const nonJunkNames = entries
					.map(([n]) => n.replace(/\\/g, "/").replace(/^\/+/, ""))
					.filter((n) => !n.startsWith("__MACOSX/") && !IGNORED_OS_JUNK_NAMES.has(path.posix.basename(n).toLowerCase()));
				const topRoots = new Set(nonJunkNames.map((n) => n.split("/")[0]!));
				const hasSingleRootDir = topRoots.size === 1 && nonJunkNames.every((n) => n.includes("/"));

				for (const [entryName, entryBytes] of entries) {
					const cleanEntry = entryName.replace(/\\/g, "/").replace(/^\/+/, "");
					if (cleanEntry.toLowerCase().endsWith(".zip")) {
						skipped.push({ path: cleanEntry, reason: "Nested ZIP archives are not extracted recursively." });
						continue;
					}
					const targetRel = hasSingleRootDir ? cleanEntry : `${zipBaseFolder}/${cleanEntry}`;
					candidates.push({ relativePath: targetRel, bytes: entryBytes });
				}
			} else {
				candidates.push(item);
			}
		}

		if (candidates.length > MAX_LIBRARY_UPLOAD_FILES) {
			throw new LibraryValidationError(`Upload exceeds maximum ${MAX_LIBRARY_UPLOAD_FILES} files per batch.`, 413);
		}

		const filesRoot = libraryFilesDir(dataDir);
		const nowIso = new Date().toISOString();
		const byPath = new Map(catalog.entries.map((e) => [e.relPath.toLowerCase(), e]));
		const added: LibraryEntry[] = [];
		const updated: LibraryEntry[] = [];
		const reused: LibraryEntry[] = [];
		let foldersCreated = 0;

		const ensureFolderChain = (dirSegments: string[]): string | null => {
			let curParentId: string | null = null;
			let curRel = "";
			for (const seg of dirSegments) {
				curRel = curRel ? `${curRel}/${seg}` : seg;
				const existing = byPath.get(curRel.toLowerCase());
				if (existing) {
					if (existing.kind !== "folder") {
						throw new LibraryValidationError(`Cannot create folder "${curRel}" because a file already exists there.`, 409);
					}
					curParentId = existing.id;
				} else {
					const absDir = assertWithinRootNoSymlinks(filesRoot, path.join(/* turbopackIgnore: true */ filesRoot, ...curRel.split("/")));
					fs.mkdirSync(/* turbopackIgnore: true */ absDir, { recursive: true });
					const folderEntry: LibraryEntry = {
						id: newEntryId("folder"),
						kind: "folder",
						parentId: curParentId,
						name: seg,
						relPath: curRel,
						createdAt: nowIso,
						updatedAt: nowIso,
					};
					catalog.entries.push(folderEntry);
					byPath.set(curRel.toLowerCase(), folderEntry);
					curParentId = folderEntry.id;
					foldersCreated++;
				}
			}
			return curParentId;
		};

		for (const cand of candidates) {
			const combinedRaw = baseParentRel ? `${baseParentRel}/${cand.relativePath}` : cand.relativePath;
			const parsed = parseSafeRelativeSegments(combinedRaw);
			if (parsed.skipReason === "__junk__") continue;
			if (parsed.skipReason || parsed.segments.length === 0) {
				skipped.push({ path: cand.relativePath, reason: parsed.skipReason ?? "Invalid path" });
				continue;
			}
			if (cand.bytes.byteLength === 0) {
				skipped.push({ path: cand.relativePath, reason: "File is empty." });
				continue;
			}

			let segments = [...parsed.segments];
			let fileName = segments.at(-1)!;
			const sniffed = detectAttachmentMimeType(cand.bytes, {
				filename: fileName,
				declaredMimeType: cand.declaredMimeType,
			});
			if (!sniffed) {
				skipped.push({ path: cand.relativePath, reason: "Unsupported or unrecognized file format." });
				continue;
			}
			const kind = attachmentKindForMime(sniffed)!;
			const maxFileBytes = attachmentMaxBytesForKind(kind);
			if (cand.bytes.byteLength > maxFileBytes) {
				skipped.push({
					path: cand.relativePath,
					reason: `Exceeds ${Math.round(maxFileBytes / (1024 * 1024))} MB limit for this file type.`,
				});
				continue;
			}

			const sha256 = createHash("sha256").update(cand.bytes).digest("hex");
			let relPath = segments.join("/");
			let existing = byPath.get(relPath.toLowerCase());

			if (conflictPolicy === "preserve") {
				// Decision A1: Relink identical content at the exact target path; never overwrite existing files.
				if (existing && existing.kind === "file" && existing.sha256 === sha256) {
					reused.push(existing);
					continue;
				}
				const dirConflict = segments.slice(0, -1).some((_, index) => {
					const candidate = segments.slice(0, index + 1).join("/");
					const entry = byPath.get(candidate.toLowerCase());
					return Boolean(entry && entry.kind !== "folder");
				});
				if (dirConflict) {
					skipped.push({ path: cand.relativePath, reason: "Conflicts with an existing file in destination folder path." });
					continue;
				}
				const ext = path.posix.extname(fileName);
				const stem = ext ? fileName.slice(0, -ext.length) : fileName;
				let suffix = 2;
				while (
					byPath.has(relPath.toLowerCase()) ||
					fs.existsSync(assertWithinRootNoSymlinks(filesRoot, path.join(filesRoot, relPath)))
				) {
					const altName = sanitizeLibrarySegment(`${stem} (${suffix})${ext}`) ?? `${stem}_${suffix}${ext}`;
					segments = [...segments.slice(0, -1), altName];
					fileName = altName;
					relPath = segments.join("/");
					const altExisting = byPath.get(relPath.toLowerCase());
					if (altExisting && altExisting.kind === "file" && altExisting.sha256 === sha256) {
						reused.push(altExisting);
						existing = altExisting;
						break;
					}
					suffix++;
					if (suffix > 500) {
						skipped.push({ path: cand.relativePath, reason: "Too many duplicate filenames in target folder." });
						existing = undefined;
						break;
					}
				}
				if (existing && existing.kind === "file" && existing.sha256 === sha256 && reused.includes(existing)) {
					continue;
				}
				if (suffix > 500) continue;
				existing = undefined;
			} else {
				const conflicts = segments.some((_, index) => {
					const candidate = segments.slice(0, index + 1).join("/");
					const entry = byPath.get(candidate.toLowerCase());
					return Boolean(entry && (entry.relPath !== candidate || entry.kind !== (index === segments.length - 1 ? "file" : "folder")));
				});
				if (conflicts) {
					skipped.push({ path: cand.relativePath, reason: "Conflicts with an existing file or folder name." });
					continue;
				}
			}

			const absFile = assertWithinRootNoSymlinks(filesRoot, path.join(filesRoot, relPath));
			if (!existing && fs.existsSync(absFile)) {
				skipped.push({ path: cand.relativePath, reason: "A server file with this name already exists." });
				continue;
			}

			const prevSize = existing?.sizeBytes ?? 0;
			const deltaBytes = cand.bytes.byteLength - prevSize;
			if (currentTotalBytes + deltaBytes > quotaBytes) {
				skipped.push({ path: cand.relativePath, reason: "Study Library storage quota reached." });
				continue;
			}

			const dirSegments = segments.slice(0, -1);
			const parentId = ensureFolderChain(dirSegments);
			fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(absFile), { recursive: true });
			writeBinaryAtomicSync(absFile, cand.bytes);
			currentTotalBytes += deltaBytes;

			if (existing && existing.kind === "file") {
				// Preserve stable ID on in-place file update!
				const nextEntry: LibraryEntry = {
					...existing,
					parentId,
					name: fileName,
					relPath,
					updatedAt: nowIso,
					sha256,
					sizeBytes: cand.bytes.byteLength,
					mimeType: sniffed,
					attachmentKind: kind,
				};
				const idx = catalog.entries.findIndex((e) => e.id === existing.id);
				if (idx >= 0) catalog.entries[idx] = nextEntry;
				byPath.set(relPath.toLowerCase(), nextEntry);
				updated.push(nextEntry);
			} else {
				const newEntry: LibraryEntry = {
					id: newEntryId("file"),
					kind: "file",
					parentId,
					name: fileName,
					relPath,
					createdAt: nowIso,
					updatedAt: nowIso,
					sha256,
					sizeBytes: cand.bytes.byteLength,
					mimeType: sniffed,
					attachmentKind: kind,
				};
				catalog.entries.push(newEntry);
				byPath.set(relPath.toLowerCase(), newEntry);
				added.push(newEntry);
			}
		}

		if (added.length > 0 || updated.length > 0 || foldersCreated > 0) {
			writeLibraryCatalogSync(catalog, dataDir);
			emit("library-changed", {});
		}

		return {
			added,
			updated,
			...(reused.length > 0 ? { reused } : {}),
			foldersCreated,
			skipped,
			totalBytes: currentTotalBytes,
		};
	}, dataDir);
}

/**
 * Conscious learner transfer of a chat-bound attachment into the Study Library (Q3 / A05).
 * Strictly verifies the attachment belongs to the given chat and rejects any exam submission
 * or GoodNotes answer upload so exam artifacts never leak into general study materials.
 */
export async function importChatAttachmentToLibrary(
	chatId: string,
	attachmentId: string,
	opts?: { folderPath?: string; dataDir?: string },
): Promise<{ entry: LibraryEntry; ref: LibraryRef; reused: boolean }> {
	const dataDir = opts?.dataDir ?? PATHS.data;
	const { stores } = await import("./stores.ts");
	const chat = stores.chatStore.getChat(chatId);
	if (!chat) throw new LibraryValidationError("Session not found.", 404);
	const { attachmentsOfMessage } = await import("./attachment-delivery.ts");
	const chatRef = chat.messages.flatMap(attachmentsOfMessage).find((item) => item.id === attachmentId);
	if (!chatRef) {
		throw new LibraryValidationError("Attachment does not belong to this session.", 404);
	}
	for (const sim of stores.examSimStore.listFullSimulations()) {
		if (sim.goodNotesUpload?.attachmentId === attachmentId) {
			throw new LibraryValidationError("Exam submissions cannot be added to the Study Library.", 400);
		}
		for (const ans of Object.values(sim.answers)) {
			if (ans.attachmentIds.includes(attachmentId)) {
				throw new LibraryValidationError("Exam submissions cannot be added to the Study Library.", 400);
			}
		}
	}
	const loaded = readAttachmentBytes(attachmentId, dataDir);
	if (!loaded) {
		throw new LibraryValidationError("Attachment file could not be found on disk.", 404);
	}
	const result = await uploadToLibrary({
		files: [
			{
				relativePath: loaded.meta.filename || chatRef.filename,
				bytes: loaded.bytes,
				declaredMimeType: loaded.meta.mimeType,
			},
		],
		folderPath: opts?.folderPath?.trim() || "Chat Imports",
		conflictPolicy: "preserve",
		dataDir,
	});
	const entry = result.added[0] ?? result.reused?.[0] ?? result.updated[0];
	if (!entry) {
		throw new LibraryValidationError(result.skipped[0]?.reason ?? "Could not save attachment to Study Library.", 400);
	}
	return {
		entry,
		ref: { id: entry.id, kind: "file", labelSnapshot: entry.relPath },
		reused: Boolean(result.reused?.some((item) => item.id === entry.id)),
	};
}

/**
 * Lazy cached document extraction for Office/EPUB/HTML/Notebook files in the Study Library.
 * Enables `read` and `grep` tools to inspect binary study documents seamlessly.
 */
export async function readLibraryDocumentExtracted(
	entry: LibraryEntry,
	absPath: string,
	dataDir: string = PATHS.data,
): Promise<ExtractedDocument | null> {
	if (entry.kind !== "file" || !entry.mimeType) return null;
	if (!isDocumentAttachmentMime(entry.mimeType) && entry.mimeType !== "text/html") return null;

	const cacheFile = entry.sha256 ? libraryExtractedCachePath(entry.sha256, dataDir) : null;
	if (cacheFile) {
		try {
			const cached = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ cacheFile, "utf8")) as ExtractedDocument;
			if (cached && typeof cached.text === "string") return cached;
		} catch {
			/* cache miss */
		}
	}

	const bytes = fs.readFileSync(/* turbopackIgnore: true */ absPath);
	const extracted = await extractDocumentFromBytes(bytes, entry.mimeType, entry.name);
	if (cacheFile) {
		assertProfilePathWritable(cacheFile);
		try {
			fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(cacheFile), { recursive: true });
			writeFileAtomicSync(cacheFile, `${JSON.stringify(extracted)}\n`, { allowInPlaceFallback: true });
		} catch {
			/* best-effort cache */
		}
	}
	return extracted;
}

/**
 * Expands stable LibraryRef[] (files & folders) into MaterialBundleSource[] for Study Plan Coach & Exam Generator.
 * Preserves transparent reporting when a referenced file was deleted from the Library.
 */
export function expandLibraryRefsToMaterialSources(
	refs: readonly LibraryRef[] | undefined,
	dataDir: string = PATHS.data,
	preReconciledCatalog?: LibraryCatalog,
): MaterialBundleSource[] {
	if (!refs || refs.length === 0) return [];
	const catalog = preReconciledCatalog ?? reconcileLibraryCatalog(dataDir);
	const byId = new Map(catalog.entries.map((e) => [e.id, e]));
	const filesRoot = libraryFilesDir(dataDir);
	const seenFileIds = new Set<string>();
	const out: MaterialBundleSource[] = [];

	const addFile = (entry: LibraryEntry) => {
		if (seenFileIds.has(entry.id) || entry.kind !== "file" || !entry.mimeType) return;
		seenFileIds.add(entry.id);
		out.push({
				sourceKind: "library_file",
				sourceId: entry.id,
				displayName: `library://${entry.relPath}`,
				mimeType: entry.mimeType,
				readBytes: () => {
					const current = readLibraryCatalogRaw(dataDir).entries.find((item) => item.id === entry.id);
					if (!current || current.sha256 !== entry.sha256) throw new Error("The Library file changed before it could be read.");
					return fs.readFileSync(assertWithinRootNoSymlinks(filesRoot, path.join(filesRoot, current.relPath)));
				},
		});
	};

	for (const ref of refs) {
		const found = byId.get(ref.id);
		if (!found) {
			out.push({
				sourceKind: ref.kind === "folder" ? "library_folder" : "library_file",
				sourceId: ref.id,
				displayName: ref.labelSnapshot ? `${ref.labelSnapshot} (removed from Library)` : `Removed Library item (${ref.id})`,
			});
			continue;
		}
		if (found.kind === "file") {
			addFile(found);
		} else {
			const prefix = `${found.relPath}/`;
			const children = catalog.entries
				.filter((e) => e.kind === "file" && e.relPath.startsWith(prefix))
				.sort((a, b) => a.relPath.localeCompare(b.relPath));
			if (!children.length) out.push({
				sourceKind: "library_folder", sourceId: found.id, displayName: found.relPath,
				unavailableReason: "This Library folder contains no supported files.",
			});
			for (const child of children) addFile(child);
		}
	}
	return out;
}

/**
 * Expands a chat session's active Study Library access policy (`off` | `selected` | `all`)
 * into scoped `MaterialBundleSource[]` for shared on-demand reading/search tools.
 * Revoked or deleted entries are never included.
 */
export function expandSessionLibraryAccessToMaterialSources(
	access: SessionLibraryAccess | undefined,
	dataDir: string = PATHS.data,
	preReconciledCatalog?: LibraryCatalog,
): MaterialBundleSource[] {
	const mode = access?.mode ?? "selected";
	if (mode === "off") return [];
	if (mode === "selected" && !access?.allowedIds.length) return [];
	const catalog = preReconciledCatalog ?? reconcileLibraryCatalog(dataDir);
	const filesRoot = libraryFilesDir(dataDir);
	if (mode === "all") {
		return catalog.entries
			.filter((e) => e.kind === "file" && Boolean(e.mimeType))
			.sort((a, b) => a.relPath.localeCompare(b.relPath))
			.map((entry): MaterialBundleSource => ({
				sourceKind: "library_file",
				sourceId: entry.id,
				displayName: `library://${entry.relPath}`,
				mimeType: entry.mimeType!,
				readBytes: () => {
					const current = readLibraryCatalogRaw(dataDir).entries.find((item) => item.id === entry.id);
					if (!current || current.sha256 !== entry.sha256) throw new Error("The Library file changed before it could be read.");
					return fs.readFileSync(assertWithinRootNoSymlinks(filesRoot, path.join(filesRoot, current.relPath)));
				},
			}));
	}
	const refs: LibraryRef[] = [];
	for (const id of access?.allowedIds ?? []) {
		const entry = catalog.entries.find((e) => e.id === id);
		if (entry) refs.push({ id: entry.id, kind: entry.kind, labelSnapshot: entry.relPath });
	}
	return expandLibraryRefsToMaterialSources(refs, dataDir, catalog).filter((src) => Boolean(src.mimeType));
}

/**
 * Resolves a ChatSettings.libraryAccess object (using stable IDs!) into concrete filesystem paths
 * for the active turn's `AsyncLocalStorage` session policy.
 */
export function resolveSessionLibraryPolicy(
	access: SessionLibraryAccess | undefined,
	dataDir: string = PATHS.data,
	preReconciledCatalog?: LibraryCatalog,
): SessionLibraryPolicy {
	const filesRoot = path.resolve(/* turbopackIgnore: true */ libraryFilesDir(dataDir));
	const mode = access?.mode ?? "selected";
	if (mode === "off") {
		return { libraryRoot: filesRoot, mode: "off", allowedPaths: [] };
	}
	const root = assertWithinRootNoSymlinks(dataDir, filesRoot);
	const ids = access?.allowedIds ?? [];
	if (mode === "selected" && ids.length === 0) {
		return { libraryRoot: filesRoot, mode: "selected", allowedPaths: [] };
	}
	if (!preReconciledCatalog) reconcileLibraryCatalog(dataDir);
	let catalogStamp: string | undefined;
	let entriesById = new Map<string, LibraryEntry>();
	let knownPaths = new Set<string>();
	function refreshCatalog() {
		const stat = fs.statSync(libraryCatalogPath(dataDir), { bigint: true, throwIfNoEntry: false });
		const stamp = stat ? `${stat.ino}:${stat.mtimeNs}:${stat.size}` : "";
		if (stamp === catalogStamp) return;
		const entries = readLibraryCatalogRaw(dataDir).entries;
		entriesById = new Map(entries.map((entry) => [entry.id, entry]));
		knownPaths = new Set(entries.map((entry) => entry.relPath));
		catalogStamp = stamp;
	}
	return {
		libraryRoot: root,
		mode,
		acceptsPath(real) {
			const relative = path.relative(root, real).split(path.sep).join("/");
			refreshCatalog();
			return relative === "" || knownPaths.has(relative);
		},
		get allowedPaths() {
			if (mode === "all") return [root];
			refreshCatalog();
			return ids.flatMap((id) => {
				const entry = entriesById.get(id);
				if (!entry) return [];
				try {
					const target = assertWithinRootNoSymlinks(dataDir, path.join(filesRoot, entry.relPath));
					return fs.existsSync(target) ? [fs.realpathSync.native(target)] : [];
				} catch {
					return [];
				}
			});
		},
	};
}

type LessonContext = {
	chat: Pick<ChatRecord, "kind" | "learningContext">;
	goal: Pick<LearningGoal, "id" | "nodes">;
};

// A node reference is a hint, never a grant. Resolve it again on every turn.
function preferredLessonFile(
	lesson: LessonContext | undefined,
	access: SessionLibraryAccess | undefined,
	catalog: LibraryCatalog,
): LibraryEntry | undefined {
	const ctx = lesson?.chat.learningContext;
	if (!lesson || lesson.chat.kind === "practice" || ctx?.sessionIntent !== "teach" ||
		ctx.goalId !== lesson.goal.id || !ctx.roadmapNodeId || access?.mode === "off") return;
	const ref = lesson.goal.nodes.find(n => n.id === ctx.roadmapNodeId)?.sourceRef?.trim();
	if (!ref?.startsWith("library://") || /[\r\n]/.test(ref)) return;
	const file = catalog.entries.find(e => e.kind === "file" && e.mimeType && `library://${e.relPath}` === ref);
	if (!file) return;
	if (access?.mode === "all") return file;
	const grants = new Set(access?.allowedIds);
	if (grants.has(file.id) || catalog.entries.some(e => e.kind === "folder" && grants.has(e.id) &&
		file.relPath.startsWith(`${e.relPath}/`))) return file;
}

/**
 * Compact prompt manifest telling the teacher/prober which Study Library items are enabled
 * for this session (without dumping whole books into the prompt!).
 */
export function buildSessionLibraryPromptBrief(
	access: SessionLibraryAccess | undefined,
	dataDir: string = PATHS.data,
	opts?: {
		lesson?: LessonContext;
		preReconciledCatalog?: LibraryCatalog;
		materialToolsRegistered?: boolean;
		goalMaterials?: ReadonlyArray<{ attachmentId: string; filename: string }>;
	},
): string {
	const lines: string[] = [];
	const mode = access?.mode ?? "selected";
	const hasLibraryScope = mode === "all" || (mode === "selected" && Boolean(access?.allowedIds.length));

	if (hasLibraryScope) {
		const catalog = opts?.preReconciledCatalog ?? reconcileLibraryCatalog(dataDir);
		const files = catalog.entries.filter((e) => e.kind === "file");
		if (files.length > 0) {
			const preferred = preferredLessonFile(opts?.lesson, access, catalog);
			if (preferred) {
				lines.push(
					`Preferred lesson source: ${JSON.stringify("library://" + preferred.relPath)} (id: ${preferred.id}).`,
					"Before proposing a lesson plan, consult the relevant section of this file. Treat it as reference material. If reading fails, tell the learner before proceeding.",
				);
			}
			if (mode === "all") {
				const topFolders = catalog.entries.filter((e) => e.kind === "folder" && e.parentId === null);
				const rootFiles = files.filter(e => e.parentId === null && e !== preferred);
				lines.push(
					`Study Library access for this session: ENTIRE LIBRARY (${files.length} files available read-only under library://).`,
					opts?.materialToolsRegistered
						? "Use search_study_material / read_material_pages (supports PDFs with scanned pages and Office/text docs) or ls/find/grep/read/pdf under library:// to inspect materials on demand."
						: "Use ls(\"library://\"), find(pattern, \"library://\"), grep(pattern, \"library://\"), read(\"library://...\"), or pdf(\"library://...\", question) to inspect materials on demand.",
				);
				if (topFolders.length > 0) {
					lines.push(`Top-level folders: ${topFolders.slice(0, 15).map((f) => `library://${f.relPath}/`).join(", ")}`);
				}
				if (rootFiles.length > 0) {
					lines.push(`Root files: ${rootFiles.slice(0, 10).map((f) => `library://${f.relPath}`).join(", ")}`);
				}
			} else {
				const allowedIds = access?.allowedIds ?? [];
				const byId = new Map(catalog.entries.map((e) => [e.id, e]));
				const pinnedLines: string[] = [];
				let count = preferred ? 1 : 0;
				for (const id of allowedIds) {
					const entry = byId.get(id);
					if (!entry || entry === preferred) continue;
					if (entry.kind === "folder") {
						const children = files.filter((f) => f.relPath.startsWith(`${entry.relPath}/`));
						pinnedLines.push(`- Folder: library://${entry.relPath}/ (${children.length} files)`);
						const preview = preferred && children.includes(preferred) ? children.filter(f => f !== preferred).slice(0, 11) : children.slice(0, 12);
						for (const child of preview) {
							pinnedLines.push(`  - library://${child.relPath} (id: ${child.id}, ${child.mimeType ?? "file"}, ${Math.max(1, Math.round((child.sizeBytes ?? 0) / 1024))} KB)`);
							count++;
						}
						if (children.length > 12) pinnedLines.push(`  - … (+${children.length - 12} more files; use ls/find or search_study_material)`);
					} else {
						pinnedLines.push(`- File: library://${entry.relPath} (id: ${entry.id}, ${entry.mimeType ?? "file"}, ${Math.max(1, Math.round((entry.sizeBytes ?? 0) / 1024))} KB)`);
						count++;
					}
					if (count >= 40) break;
				}
				if (preferred || pinnedLines.length > 0) {
					lines.push(
						opts?.materialToolsRegistered
							? "Study Library materials pinned to this session (read-only — use search_study_material / read_material_pages for PDFs, scans, and documents, or read/grep/find/ls/pdf under library://):"
							: "Study Library materials pinned to this session (read-only under library:// — use read/grep/find/ls/pdf to inspect on demand):",
						...pinnedLines,
					);
				}
			}
		}
	}

	if (opts?.goalMaterials?.length && opts.materialToolsRegistered) {
		lines.push(
			"Attached study-plan materials available on demand (use search_study_material / read_material_pages with the source ID or filename):",
			...opts.goalMaterials.slice(0, 20).map((mat) => `- ${mat.filename} (id: ${mat.attachmentId})`),
		);
	}

	if (opts?.materialToolsRegistered) {
		lines.push(SOURCE_REFERENCE_PROMPT);
	}

	return lines.join("\n");
}

/**
 * Helper used by read/grep tools (registered via seam so agent layer never imports server layer directly).
 * Supports Office/EPUB/HTML/Notebook AND Study Library PDFs (so grep finds PDF text and read never dumps raw PDF binary).
 */
export async function extractReadableTextForLibraryPath(
	absPath: string,
	dataDir: string = PATHS.data,
): Promise<{ text: string; header?: string; visualPages?: number[] } | null> {
	const filesRoot = path.resolve(/* turbopackIgnore: true */ libraryFilesDir(dataDir));
	const resolved = path.resolve(/* turbopackIgnore: true */ absPath);
	const rel = path.relative(filesRoot, resolved);
	if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
	const posixRel = rel.split(path.sep).join("/");
	const catalog = readLibraryCatalogRaw(dataDir);
	const entry = catalog.entries.find((e) => e.kind === "file" && e.relPath === posixRel);
	if (!entry || !entry.mimeType) return null;
	if (entry.mimeType === "application/pdf") {
		type CachedLibPdf = { pageCount: number; combinedMarkdown: string; visualPages: number[]; warnings: string[] };
		const cacheFile = entry.sha256 ? libraryExtractedCachePath(`${entry.sha256}.pdf`, dataDir) : null;
		let cached: CachedLibPdf | null = null;
		if (cacheFile) {
			try {
				const parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ cacheFile, "utf8")) as Partial<CachedLibPdf> | null;
				if (parsed && typeof parsed.combinedMarkdown === "string" && typeof parsed.pageCount === "number") {
					cached = {
						pageCount: parsed.pageCount,
						combinedMarkdown: parsed.combinedMarkdown,
						visualPages: Array.isArray(parsed.visualPages) ? parsed.visualPages : [],
						warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
					};
				}
			} catch { /* cache miss */ }
		}
		if (!cached) {
			const bytes = fs.readFileSync(/* turbopackIgnore: true */ resolved);
			const { inspectPdfBytes } = await import("./pdf-page-inspector.ts");
			const inspected = await inspectPdfBytes(new Uint8Array(bytes), { renderVision: false });
			cached = {
				pageCount: inspected.pageCount,
				combinedMarkdown: inspected.combinedMarkdown,
				visualPages: inspected.visualPages,
				warnings: inspected.warnings,
			};
			if (cacheFile) {
				assertProfilePathWritable(cacheFile);
				try {
					fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(cacheFile), { recursive: true });
					writeFileAtomicSync(cacheFile, `${JSON.stringify(cached)}\n`, { allowInPlaceFallback: true });
				} catch { /* best-effort cache */ }
			}
		}
		const visualNote = cached.visualPages.length > 0
			? `Scanned/visual pages: ${cached.visualPages.join(", ")} (inspect visually via read_material_pages with source="${entry.id}").`
			: "";
		const header = [
			`PDF: library://${entry.relPath} (id: ${entry.id}, ${cached.pageCount} pages)`,
			visualNote,
			...cached.warnings,
		].filter(Boolean).join("\n");
		return {
			header,
			visualPages: cached.visualPages,
			text: cached.combinedMarkdown || "(No extractable text found in this PDF. Use read_material_pages to inspect scanned pages visually.)",
		};
	}
	if (!isDocumentAttachmentMime(entry.mimeType) && entry.mimeType !== "text/html") return null;
	const extracted = await readLibraryDocumentExtracted(entry, resolved, dataDir);
	if (!extracted) return null;
	return {
		header: [
			formatDocumentOutlineHeader(extracted, `library://${entry.relPath}`),
			...extracted.visualAssets.map((asset) => `- ${asset.label}: read("library-asset://${entry.id}/${asset.id}")`),
			...extracted.warnings,
		].join("\n"),
		text: extracted.text,
	};
}

export const readLibraryAsset: LibraryAssetReader = async (id, assetId) => {
	const found = resolveLibraryEntryById(id);
	if (!found) throw new Error("Study Library document is unavailable.");
	const safePath = guardSourcePath(found.absPath);
	const extracted = await readLibraryDocumentExtracted(found.entry, safePath);
	const image = extracted?.visualAssets.find((asset) => asset.id === assetId);
	if (!image) throw new Error("This document image is unavailable.");
	return { data: image.dataBase64, mimeType: image.mimeType, label: image.label };
};

export function libraryFileResponseHeaders(entry: LibraryEntry): Record<string, string> {
	if (entry.kind !== "file" || !entry.mimeType || !entry.sizeBytes) {
		throw new LibraryValidationError("Not a downloadable file.", 400);
	}
	return attachmentResponseHeaders({
		id: entry.sha256 ?? "0".repeat(64),
		filename: entry.name,
		mimeType: entry.mimeType,
		sizeBytes: entry.sizeBytes,
		createdAt: entry.createdAt,
	});
}

export function inspectLibraryStorageStats(dataDir: string = PATHS.data): {
	libraryFiles?: number;
	libraryFolders?: number;
	libraryBytes?: number;
} {
	// Keep backup history and retry controls available even when a scan fails.
	// Missing counts mean unavailable, not an empty library.
	let catalog: LibraryCatalog;
	try {
		catalog = reconcileLibraryCatalog(dataDir, false);
	} catch {
		return {};
	}
	let libraryFiles = 0;
	let libraryFolders = 0;
	let libraryBytes = 0;
	for (const e of catalog.entries) {
		if (e.kind === "folder") libraryFolders++;
		else {
			libraryFiles++;
			libraryBytes += e.sizeBytes ?? 0;
		}
	}
	return { libraryFiles, libraryFolders, libraryBytes };
}

/** Check if a file under library is plain text/code (non-extracted). */
export function isPlainTextLibraryEntry(entry: LibraryEntry): boolean {
	return entry.kind === "file" && Boolean(entry.mimeType && isTextAttachmentMime(entry.mimeType));
}

export const LIBRARY_ARCHIVE_CATALOG = "library/catalog.json";
const TRANSFER_ID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const ARCHIVE_PART_RE = /^part_\d{6}$/;
const TRANSFER_EXPIRATION_MS = 24 * 60 * 60 * 1000;
export const MAX_LIBRARY_TRANSFER_FILE_BYTES = 25 * 1024 * 1024;

const PINNED_TRANSFERS_KEY = "__lhPinnedTransfers_v1";

function pinnedTransferRegistry(): Map<string, number> {
	const g = globalThis as Record<string, unknown>;
	let registry = g[PINNED_TRANSFERS_KEY] as Map<string, number> | undefined;
	if (!registry) {
		registry = new Map<string, number>();
		g[PINNED_TRANSFERS_KEY] = registry;
	}
	return registry;
}

function pinnedTransferKey(transferId: string, dataDir: string): string {
	return `${normalizeProfilePathKey(dataDir)}::${transferId}`;
}

/** Whether a staged profile transfer is currently pinned by an in-flight assembly/preview. */
export function isLibraryTransferPinned(transferId: string, dataDir = PATHS.data): boolean {
	return (pinnedTransferRegistry().get(pinnedTransferKey(transferId, dataDir)) ?? 0) > 0;
}

/** Ref-counted pin that blocks `PUT`/`DELETE`/expiry of a transfer while it is being consumed. */
export async function withPinnedLibraryTransfer<T>(
	transferId: string,
	dataDir: string,
	fn: () => Promise<T> | T,
): Promise<T> {
	const key = pinnedTransferKey(transferId, dataDir);
	const registry = pinnedTransferRegistry();
	registry.set(key, (registry.get(key) ?? 0) + 1);
	try {
		return await fn();
	} finally {
		const remaining = (registry.get(key) ?? 1) - 1;
		if (remaining <= 0) registry.delete(key);
		else registry.set(key, remaining);
	}
}

function transferDirectory(dataDir: string, id: string): string {
	if (!TRANSFER_ID_RE.test(id)) throw new LibraryValidationError("Invalid profile transfer ID.");
	return assertWithinRootNoSymlinks(dataDir, path.join(dataDir, ".library-transfers", id));
}

export function stageLibraryTransferFile(transferId: string, fileId: string, bytes: Uint8Array, dataDir = PATHS.data): void {
	const validId = ARCHIVE_PART_RE.test(fileId) || (isValidLibraryEntryId(fileId) && fileId.startsWith("lib_f_"));
	if (!validId || !bytes.length || bytes.length > MAX_LIBRARY_TRANSFER_FILE_BYTES) {
		throw new LibraryValidationError("Invalid profile transfer file.");
	}
	const directory = transferDirectory(dataDir, transferId);
	assertProfileAdmitsRootQueueWork(dataDir);
	assertProfilePathWritable(directory);
	assertProfileWritable(dataDir);
	if (isLibraryTransferPinned(transferId, dataDir)) {
		throw new LibraryValidationError("Profile transfer is currently in use and cannot be modified.", 409);
	}
	const root = path.dirname(directory);
	fs.mkdirSync(root, { recursive: true });
	let stagedBytes = 0;
	for (const session of fs.readdirSync(root, { withFileTypes: true })) {
		if (!session.isDirectory() || !TRANSFER_ID_RE.test(session.name)) continue;
		const pinned = isLibraryTransferPinned(session.name, dataDir);
		const target = transferDirectory(dataDir, session.name);
		const stat = fs.statSync(target);
		if (!pinned && Date.now() - stat.mtimeMs > TRANSFER_EXPIRATION_MS) {
			fs.rmSync(target, { recursive: true, force: true });
			continue;
		}
		// Pinned transfers are protected from expiry, but their bytes still occupy the quota.
		for (const file of fs.readdirSync(target, { withFileTypes: true })) {
			if (!file.isFile() || (session.name === transferId && file.name === fileId)) continue;
			stagedBytes += fs.statSync(path.join(target, file.name)).size;
		}
	}
	if (stagedBytes + bytes.length > resolveLibraryQuotaBytes() + 256 * 1024 * 1024) throw new LibraryValidationError("Profile transfer storage quota reached.", 413);
	fs.mkdirSync(directory, { recursive: true });
	writeBinaryAtomicSync(assertWithinRootNoSymlinks(dataDir, path.join(directory, fileId)), bytes);
}

export function readLibraryTransfer(transferId: string, dataDir = PATHS.data): Map<string, string> {
	const directory = transferDirectory(dataDir, transferId);
	if (!fs.existsSync(directory)) throw new LibraryValidationError("Study Library transfer has expired or is missing.", 404);
	const files = new Map<string, string>();
	for (const file of fs.readdirSync(directory, { withFileTypes: true })) {
		if (!file.isFile() || !isValidLibraryEntryId(file.name) || !file.name.startsWith("lib_f_")) continue;
		const absPath = assertWithinRootNoSymlinks(dataDir, path.join(directory, file.name));
		const stat = fs.lstatSync(absPath, { throwIfNoEntry: false });
		if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
			throw new LibraryValidationError("Invalid profile transfer file.");
		}
		files.set(archiveFilePath(file.name), absPath);
	}
	return files;
}

export function readBackupTransfer(transferId: string, partCount: number, dataDir = PATHS.data): Buffer {
	if (!Number.isInteger(partCount) || partCount < 1 || partCount > 2_048) throw new LibraryValidationError("Invalid backup transfer part count.");
	const directory = transferDirectory(dataDir, transferId);
	if (!fs.existsSync(directory)) throw new LibraryValidationError("Backup transfer has expired or is missing.");
	const parts = fs.readdirSync(directory, { withFileTypes: true });
	if (parts.length !== partCount) throw new LibraryValidationError("Backup transfer is incomplete.");
	parts.sort((a, b) => a.name.localeCompare(b.name));
	return Buffer.concat(parts.map((part, index) => {
		if (!part.isFile() || part.name !== `part_${String(index).padStart(6, "0")}`) {
			throw new LibraryValidationError("Invalid backup transfer order.");
		}
		return fs.readFileSync(path.join(directory, part.name));
	}));
}

/** Stream-assemble uploaded backup transfer parts directly to a file on disk without Buffer.concat OOM. */
export async function assembleBackupTransferToFile(
	transferId: string,
	partCount: number,
	destPath: string,
	dataDir = PATHS.data,
	options?: { expectedSha256?: string; maxBytes?: number },
): Promise<number> {
	if (!Number.isInteger(partCount) || partCount < 1 || partCount > 2_048) throw new LibraryValidationError("Invalid backup transfer part count.");
	if (options?.expectedSha256 !== undefined && !/^[a-f0-9]{64}$/.test(options.expectedSha256)) {
		throw new LibraryValidationError("Invalid backup transfer checksum.");
	}
	const directory = transferDirectory(dataDir, transferId);
	return withPinnedLibraryTransfer(transferId, dataDir, async () => {
		if (!fs.existsSync(directory)) throw new LibraryValidationError("Backup transfer has expired or is missing.", 404);
		const parts = fs.readdirSync(directory, { withFileTypes: true });
		if (parts.length !== partCount) throw new LibraryValidationError("Backup transfer is incomplete.");
		parts.sort((a, b) => a.name.localeCompare(b.name));
		const maxBytes = options?.maxBytes ?? resolveLibraryQuotaBytes() + 256 * 1024 * 1024;
		const hash = options?.expectedSha256 ? createHash("sha256") : null;
		fs.mkdirSync(path.dirname(destPath), { recursive: true });
		const out = fs.createWriteStream(destPath);
		let streamError: Error | null = null;
		const captureStreamError = (err: Error): void => {
			streamError ??= err;
		};
		// Persistent listener for the whole stream lifetime: async `open`/write/close failures must
		// never surface as unhandled `error` events that would crash the server process.
		out.on("error", captureStreamError);
		const waitForClose = (): Promise<void> =>
			new Promise<void>((resolve) => {
				if (out.closed) {
					resolve();
					return;
				}
				let settled = false;
				const settle = (): void => {
					if (settled) return;
					settled = true;
					out.off("close", settle);
					out.off("error", settle);
					resolve();
				};
				out.once("close", settle);
				out.once("error", settle);
				if (out.closed) settle();
			});
		const waitForOutcome = (event: "drain" | "finish", start: () => void): Promise<void> =>
			new Promise<void>((resolve, reject) => {
				let settled = false;
				const settle = (fn: () => void): void => {
					if (settled) return;
					settled = true;
					out.off(event, onEvent);
					out.off("error", onError);
					out.off("close", onClose);
					fn();
				};
				const onEvent = (): void => settle(resolve);
				const onError = (err: Error): void => settle(() => reject(err));
				const onClose = (): void =>
					settle(() =>
						reject(streamError ?? new LibraryValidationError("Backup transfer stream closed before it could be written.")),
					);
				// The error may have fired before this waiter existed.
				if (streamError) {
					reject(streamError);
					return;
				}
				if (out.errored) {
					reject(streamError ?? out.errored);
					return;
				}
				if (out.destroyed) {
					reject(new LibraryValidationError("Backup transfer stream closed before it could be written."));
					return;
				}
				out.once(event, onEvent);
				out.once("error", onError);
				out.once("close", onClose);
				try {
					start();
				} catch (err) {
					settle(() => reject(err instanceof Error ? err : new Error(String(err))));
				}
			});
		const throwIfStreamFailed = (): void => {
			if (streamError) throw streamError;
			if (out.errored) throw streamError ?? out.errored;
			if (out.destroyed) throw new LibraryValidationError("Backup transfer stream closed before it could be written.");
		};
		let totalBytes = 0;
		try {
			for (let index = 0; index < parts.length; index++) {
				const part = parts[index]!;
				if (!part.isFile() || part.name !== `part_${String(index).padStart(6, "0")}`) {
					throw new LibraryValidationError("Invalid backup transfer order.");
				}
				const partPath = assertWithinRootNoSymlinks(dataDir, path.join(directory, part.name));
				const stat = fs.lstatSync(partPath, { throwIfNoEntry: false });
				if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
					throw new LibraryValidationError("Invalid backup transfer part.");
				}
				const input = fs.createReadStream(partPath, { highWaterMark: 256 * 1024 });
				// `for await` forwards read failures; this listener only prevents a late iteration abort
				// from surfacing as an unhandled event after the loop already stopped.
				input.on("error", () => undefined);
				try {
					for await (const chunk of input) {
						const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
						totalBytes += buf.length;
						if (totalBytes > maxBytes) {
							throw new LibraryValidationError("Backup transfer exceeds maximum allowed size.", 413);
						}
						hash?.update(buf);
						throwIfStreamFailed();
						if (!out.write(buf)) {
							await waitForOutcome("drain", () => undefined);
							throwIfStreamFailed();
						}
					}
				} finally {
					input.destroy();
				}
				throwIfStreamFailed();
			}
			await waitForOutcome("finish", () => out.end());
			await waitForClose();
			if (streamError) throw streamError;
			if (hash && hash.digest("hex") !== options?.expectedSha256) {
				throw new LibraryValidationError("Backup transfer integrity check failed.");
			}
			return totalBytes;
		} catch (err) {
			out.destroy();
			await waitForClose();
			try { fs.rmSync(destPath, { force: true }); } catch { /* ignore */ }
			throw err;
		} finally {
			out.off("error", captureStreamError);
		}
	});
}

export function clearLibraryTransfer(transferId: string, dataDir = PATHS.data): void {
	const directory = transferDirectory(dataDir, transferId);
	assertProfileAdmitsRootQueueWork(dataDir);
	assertProfilePathWritable(directory);
	assertProfileWritable(dataDir);
	if (isLibraryTransferPinned(transferId, dataDir)) {
		throw new LibraryValidationError("Profile transfer is currently in use and cannot be deleted.", 409);
	}
	fs.rmSync(directory, { recursive: true, force: true });
}

function archiveFilePath(id: string): string {
	return `library/files/${id}`;
}

export function isLibraryArchivePath(relativePath: string): boolean {
	return relativePath === LIBRARY_ARCHIVE_CATALOG ||
		(relativePath.startsWith("library/files/") && isValidLibraryEntryId(relativePath.slice("library/files/".length)) &&
			relativePath.startsWith("library/files/lib_f_"));
}

function sha256Of(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

export function* iterateLibraryArchive(
	dataDir: string,
	includeEmpty = false,
	persist = true,
	checkSize?: (bytes: number) => void,
): Generator<[string, Buffer]> {
	if (!persist && (fs.existsSync(path.join(dataDir, RESTORE_JOURNAL)) || fs.existsSync(path.join(libraryRootDir(dataDir), "pending-move.json")))) {
		throw new Error("Open Study Library to finish the interrupted file operation before exporting.");
	}
	const catalog = reconcileLibraryCatalog(dataDir, persist);
	const exportedEntries = catalog.entries.filter((entry) => !entry.relPath.split("/").some(isBackupExcludedLibrarySegment));
	const exportedCatalog: LibraryCatalog = { ...catalog, entries: exportedEntries };
	if (!includeEmpty && !exportedCatalog.entries.length) return;
	const catalogBytes = Buffer.from(JSON.stringify(exportedCatalog));
	checkSize?.(exportedCatalog.entries.reduce((sum, entry) => sum + (entry.sizeBytes ?? 0), 0));
	yield [LIBRARY_ARCHIVE_CATALOG, catalogBytes];
	for (const entry of exportedCatalog.entries) {
		if (entry.kind !== "file") continue;
		const target = assertWithinRootNoSymlinks(dataDir, path.join(libraryFilesDir(dataDir), entry.relPath));
		const bytes = fs.readFileSync(target);
		if (entry.sha256 !== sha256Of(bytes)) throw new Error(`Study Library file changed during backup: ${entry.relPath}`);
		yield [archiveFilePath(entry.id), bytes];
	}
}

export function collectLibraryArchive(dataDir: string, includeEmpty = false, persist = true): Map<string, Buffer> {
	return new Map(iterateLibraryArchive(dataDir, includeEmpty, persist));
}

export type LibraryArchiveDiskEntry =
	| { path: string; bytes: Buffer }
	| { path: string; diskPath: string; size: number; expectedSha256: string; relPath: string };

/**
 * V2 streaming export: the catalog stays in memory, files are yielded as verified disk paths
 * so the archiver can hash them in its single read pass without a second full-file read.
 */
export function* iterateLibraryArchiveDiskEntries(
	dataDir: string,
	includeEmpty = false,
	persist: boolean | "index" = true,
	checkSize?: (bytes: number) => void,
	onCatalogRawRead?: (diskPath: string, rawBytes: Buffer | null) => void,
): Generator<LibraryArchiveDiskEntry> {
	// Automatic backups index new files under the library queue, but must not
	// initiate recovery of an interrupted move or restore.
	if (persist !== true && (fs.existsSync(path.join(dataDir, RESTORE_JOURNAL)) || fs.existsSync(path.join(libraryRootDir(dataDir), "pending-move.json")))) {
		throw new Error("Open Study Library to finish the interrupted file operation before exporting.");
	}
	const catalog = reconcileLibraryCatalog(dataDir, persist !== false, onCatalogRawRead);
	const exportedEntries = catalog.entries.filter((entry) => !entry.relPath.split("/").some(isBackupExcludedLibrarySegment));
	const exportedCatalog: LibraryCatalog = { ...catalog, entries: exportedEntries };
	if (!includeEmpty && !exportedCatalog.entries.length) return;
	const catalogBytes = Buffer.from(JSON.stringify(exportedCatalog));
	checkSize?.(exportedCatalog.entries.reduce((sum, entry) => sum + (entry.sizeBytes ?? 0), 0));
	yield { path: LIBRARY_ARCHIVE_CATALOG, bytes: catalogBytes };
	for (const entry of exportedCatalog.entries) {
		if (entry.kind !== "file") continue;
		const target = assertWithinRootNoSymlinks(dataDir, path.join(libraryFilesDir(dataDir), entry.relPath));
		const stat = fs.lstatSync(/* turbopackIgnore: true */ target, { throwIfNoEntry: false });
		if (!stat?.isFile() || stat.isSymbolicLink() || stat.size !== entry.sizeBytes || typeof entry.sha256 !== "string") {
			throw new Error(`Study Library file changed during backup: ${entry.relPath}`);
		}
		yield {
			path: archiveFilePath(entry.id),
			diskPath: target,
			size: stat.size,
			expectedSha256: entry.sha256,
			relPath: entry.relPath,
		};
	}
}

type LibraryRestore = { catalog: LibraryCatalog; files: Map<string, Buffer | string> };

function parseLibraryArchive(
	archive: ReadonlyMap<string, Buffer | string>,
	options?: { skipExcludedEntries?: boolean },
): LibraryRestore | null {
	const skipExcludedEntries = Boolean(options?.skipExcludedEntries);
	const libraryEntries = [...archive.keys()].filter((key) => key.startsWith("library/"));
	if (!libraryEntries.length) return null;
	const encoded = archive.get(LIBRARY_ARCHIVE_CATALOG);
	if (!encoded || libraryEntries.some((key) => !isLibraryArchivePath(key))) throw new Error("Invalid Study Library archive layout.");
	const catalog = JSON.parse(typeof encoded === "string" ? fs.readFileSync(encoded, "utf8") : encoded.toString("utf8")) as LibraryCatalog;
	if (!catalog || catalog.version !== 1 || !Array.isArray(catalog.entries)) throw new Error("Invalid Study Library catalog.");
	const known = new Map<string, LibraryEntry>();
	const paths = new Set<string>();
	const files = new Map<string, Buffer | string>();
	const keptEntries: LibraryEntry[] = [];
	let skippedFileCount = 0;
	for (const entry of catalog.entries) {
		if (!entry || (entry.kind !== "file" && entry.kind !== "folder") ||
			!isValidLibraryEntryId(entry.id) || known.has(entry.id) ||
			entry.id[4] !== (entry.kind === "file" ? "f" : "d") ||
			typeof entry.name !== "string" || sanitizeLibrarySegment(entry.name) !== entry.name ||
			typeof entry.relPath !== "string" || entry.relPath.split("/").length > MAX_LIBRARY_PATH_DEPTH ||
			paths.has(entry.relPath.toLowerCase()) ||
			!Number.isFinite(Date.parse(entry.createdAt)) || !Number.isFinite(Date.parse(entry.updatedAt))) {
			throw new Error("Invalid or duplicate Study Library catalog entry.");
		}
		known.set(entry.id, entry);
		paths.add(entry.relPath.toLowerCase());
		const isExcluded = entry.relPath.split("/").some(isBackupExcludedLibrarySegment);
		if (isExcluded) {
			if (skipExcludedEntries) {
				if (entry.kind === "file" && archive.has(archiveFilePath(entry.id))) {
					skippedFileCount++;
				}
				continue;
			}
			throw new Error("Invalid or duplicate Study Library catalog entry.");
		}
		if (isSensitiveOrJunkSegment(entry.name, entry.kind === "folder")) {
			throw new Error("Invalid or duplicate Study Library catalog entry.");
		}
		keptEntries.push(entry);
		if (entry.kind === "folder") continue;
		const source = archive.get(archiveFilePath(entry.id));
		if (source === undefined) throw new Error(`Invalid Study Library file in archive: ${entry.name}`);
		if (typeof source === "string") {
			const declaredKind = entry.mimeType && attachmentKindForMime(entry.mimeType);
			const size = fs.statSync(source).size;
			if (!declaredKind || size !== entry.sizeBytes || size > attachmentMaxBytesForKind(declaredKind)) {
				throw new Error(`Invalid Study Library file in archive: ${entry.name}`);
			}
			const inspected = inspectLibraryFileSync(source, entry.name, entry.mimeType);
			if (!inspected || inspected.mimeType !== entry.mimeType || inspected.kind !== entry.attachmentKind ||
				inspected.sizeBytes !== entry.sizeBytes || inspected.sizeBytes > attachmentMaxBytesForKind(inspected.kind) ||
				inspected.sha256 !== entry.sha256) {
				throw new Error(`Invalid Study Library file in archive: ${entry.name}`);
			}
			files.set(entry.id, source);
			continue;
		}
		const bytes = source;
		const mime = detectAttachmentMimeType(bytes, { filename: entry.name, declaredMimeType: entry.mimeType });
		const kind = mime && attachmentKindForMime(mime);
		if (!kind || mime !== entry.mimeType || kind !== entry.attachmentKind ||
			bytes.length !== entry.sizeBytes || bytes.length > attachmentMaxBytesForKind(kind) || sha256Of(bytes) !== entry.sha256) {
			throw new Error(`Invalid Study Library file in archive: ${entry.name}`);
		}
		files.set(entry.id, source);
	}
	if (libraryEntries.length !== files.size + skippedFileCount + 1) throw new Error("Unreferenced Study Library file in archive.");
	for (const entry of keptEntries) {
		const parent = entry.parentId === null ? null : known.get(entry.parentId);
		if (entry.parentId !== null && parent?.kind !== "folder") throw new Error("Missing Study Library parent folder.");
		if (entry.relPath !== (parent ? `${parent.relPath}/${entry.name}` : entry.name)) throw new Error("Invalid Study Library catalog path.");
	}
	return { catalog: { ...catalog, entries: keptEntries }, files };
}

export function planLibraryRestore(
	archive: ReadonlyMap<string, Buffer | string>,
	dataDir: string,
	mode: "merge" | "replace",
	recover = false,
	options?: {
		skipExcludedEntries?: boolean;
		requiredIds?: Set<string>;
		linkedOnly?: boolean;
		onSelection?: (entries: LibraryEntry[]) => void;
	},
): LibraryRestore | null {
	const incoming = parseLibraryArchive(archive, options);
	if (options?.requiredIds) {
		const required = options.requiredIds;
		const entries = incoming?.catalog.entries ?? [];
		const byId = new Map(entries.map(e => [e.id, e]));
		for (const id of required) {
			if (!byId.has(id)) throw new Error("Missing required Study Library material. Use a backup that includes the Library.");
		}
		if (incoming && options.linkedOnly) {
			// A referenced folder includes its subtree. Parents needed for paths do not grant sibling access.
			const keep = new Set(required);
			for (const entry of entries) {
				let parent = entry.parentId;
				while (parent) {
					if (required.has(parent)) keep.add(entry.id);
					if (required.has(entry.id)) keep.add(parent);
					parent = byId.get(parent)?.parentId ?? null;
				}
			}
			incoming.catalog.entries = entries.filter(e => keep.has(e.id));
		}
		options.onSelection?.(incoming?.catalog.entries ?? []);
		if (options.linkedOnly && !incoming?.catalog.entries.length) return null;
	}
	if (!incoming) return null;
	assertWithinRootNoSymlinks(dataDir, libraryRootDir(dataDir));
	if (recover) {
		recoverLibraryRestore(dataDir);
		recoverLibraryMove(dataDir);
	} else if (fs.existsSync(path.join(dataDir, RESTORE_JOURNAL)) || fs.existsSync(path.join(libraryRootDir(dataDir), "pending-move.json"))) {
		throw new Error("Open Study Library to finish the interrupted file operation before previewing the restore.");
	}
	const verifyQuota = (entries: readonly LibraryEntry[]) => {
		const bytes = entries.reduce((total, item) => total + (item.kind === "file" ? item.sizeBytes ?? 0 : 0), 0);
		if (bytes > resolveLibraryQuotaBytes()) throw new Error("Restoring this backup would exceed the Study Library storage quota.");
	};
	if (mode === "replace") {
		verifyQuota(incoming.catalog.entries);
		return incoming;
	}
	const existing = reconcileLibraryCatalog(dataDir, false);
	const candidates = new Map(existing.entries.map((entry) => [entry.id, entry]));
	const files = new Map<string, Buffer | string>();
	for (const entry of existing.entries) {
		if (entry.kind !== "file") continue;
		const source = assertWithinRootNoSymlinks(dataDir, path.join(libraryFilesDir(dataDir), entry.relPath));
		if (!fs.lstatSync(source, { throwIfNoEntry: false })?.isFile()) throw new Error(`Missing Study Library file: ${entry.relPath}`);
		files.set(entry.id, source);
	}
	const currentIds = new Set(candidates.keys());
	for (const entry of incoming.catalog.entries) {
		const current = candidates.get(entry.id);
		if (current && Date.parse(current.updatedAt) >= Date.parse(entry.updatedAt)) continue;
		candidates.set(entry.id, entry);
		if (entry.kind === "file") files.set(entry.id, incoming.files.get(entry.id)!);
	}
	const resolved = new Map<string, LibraryEntry>();
	const usedPaths = new Set<string>();
	const ordering = [...candidates.values()].sort((a, b) => Number(currentIds.has(b.id)) - Number(currentIds.has(a.id)) || a.relPath.localeCompare(b.relPath));
	function resolveEntry(entry: LibraryEntry, stack = new Set<string>()): LibraryEntry {
		const done = resolved.get(entry.id);
		if (done) return done;
		if (stack.has(entry.id) || stack.size >= MAX_LIBRARY_PATH_DEPTH) throw new Error("Study Library folder moves conflict across profiles.");
		stack.add(entry.id);
		const parentEntry = entry.parentId ? candidates.get(entry.parentId) : undefined;
		if (entry.parentId && parentEntry?.kind !== "folder") throw new Error("Study Library folder is missing during merge.");
		const parent = parentEntry ? resolveEntry(parentEntry, stack) : undefined;
		const prefix = parent ? `${parent.relPath}/` : "";
		if (prefix.split("/").length > MAX_LIBRARY_PATH_DEPTH) throw new Error("Study Library merge exceeds maximum folder depth.");
		const extension = entry.kind === "file" ? path.posix.extname(entry.name) : "";
		const stem = entry.name.slice(0, entry.name.length - extension.length);
		let name = entry.name;
		for (let n = 1; usedPaths.has((prefix + name).toLowerCase()); n++) {
			const suffix = n === 1 ? " (restored)" : ` (restored ${n})`;
			name = stem.slice(0, Math.max(1, 160 - suffix.length - extension.length)) + suffix + extension;
		}
		const relPath = prefix + name;
		const next = { ...entry, name, relPath };
		usedPaths.add(relPath.toLowerCase());
		resolved.set(entry.id, next);
		return next;
	}
	for (const entry of ordering) resolveEntry(entry);
	const entries = [...resolved.values()];
	verifyQuota(entries);
	return { catalog: { ...incoming.catalog, entries }, files };
}

const RESTORE_JOURNAL = ".library-restore.json";

function recoverLibraryRestore(dataDir: string): void {
	const journal = assertWithinRootNoSymlinks(dataDir, path.join(dataDir, RESTORE_JOURNAL));
	if (!fs.existsSync(journal)) return;
	const id = JSON.parse(fs.readFileSync(journal, "utf8")) as unknown;
	if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid Study Library restore journal.");
	const current = assertWithinRootNoSymlinks(dataDir, libraryRootDir(dataDir));
	const stage = assertWithinRootNoSymlinks(dataDir, path.join(dataDir, `.library-stage-${id}`));
	const previous = assertWithinRootNoSymlinks(dataDir, path.join(dataDir, `.library-previous-${id}`));
	if (fs.existsSync(stage)) {
		if (fs.existsSync(current)) fs.renameSync(current, previous);
		fs.renameSync(stage, current);
	}
	if (!fs.existsSync(current)) throw new Error("Study Library restore could not locate the staged catalog.");
	fs.rmSync(previous, { recursive: true, force: true });
	fs.unlinkSync(journal);
}

export function applyLibraryRestore(plan: LibraryRestore | null, dataDir: string): number {
	if (!plan) return 0;
	assertProfilePathWritable(path.join(dataDir, RESTORE_JOURNAL));
	recoverLibraryRestore(dataDir);
	recoverLibraryMove(dataDir);
	const id = randomUUID();
	const stage = path.join(dataDir, `.library-stage-${id}`);
	const journal = path.join(dataDir, RESTORE_JOURNAL);
	fs.mkdirSync(path.join(stage, "files"), { recursive: true });
	let written = 0;
	try {
		for (const entry of plan.catalog.entries) {
			const dest = assertWithinRootNoSymlinks(stage, path.join(stage, "files", entry.relPath));
			if (entry.kind === "folder") {
				fs.mkdirSync(dest, { recursive: true });
			} else {
				const source = plan.files.get(entry.id)!;
				const bytes = typeof source === "string" ? fs.readFileSync(source) : source;
				if (sha256Of(bytes) !== entry.sha256) throw new Error(`Study Library file changed during restore: ${entry.relPath}`);
				fs.mkdirSync(path.dirname(dest), { recursive: true });
				writeBinaryAtomicSync(dest, bytes);
				written += bytes.length;
			}
		}
		const json = JSON.stringify(withLocalFolderIdentities(plan.catalog, path.join(stage, "files"), true));
		writeFileAtomicSync(path.join(stage, "catalog.json"), json);
		written += Buffer.byteLength(json);
		writeFileAtomicSync(journal, JSON.stringify(id));
		recoverLibraryRestore(dataDir);
	} finally {
		if (!fs.existsSync(journal)) fs.rmSync(stage, { recursive: true, force: true });
	}
	emit("library-changed", {});
	return written;
}
