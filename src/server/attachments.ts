import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { zipEntries } from "./bounded-zip.ts";
import { PATHS } from "../../config.ts";
import { detectSupportedImageMimeType } from "../agent/image-processing/index.ts";
import {
	attachmentKindForMime,
	attachmentMaxBytesForKind,
	attachmentMimeForFilename,
	attachmentUrl,
	isAttachmentSha256,
	isDocumentAttachmentMime,
	isTextAttachmentMime,
	isZipContainerAttachmentMime,
	normalizeAttachmentMimeType,
	parseAttachmentMetaRecord,
	sanitizeAttachmentFilename,
	type AttachmentMetaRecord,
	type AttachmentMimeType,
	type AttachmentRef,
} from "../core/contracts/attachments.ts";
import { writeBytesAtomicSync, writeFileAtomicSync } from "../store/atomic-write.ts";
import { assertProfilePathWritable } from "../store/sqlite/profile-lock.ts";

const PDF_MAGIC = Buffer.from("%PDF-", "ascii");
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

export class AttachmentValidationError extends Error {
	readonly statusCode: 400 | 413 | 415;
	constructor(message: string, statusCode: 400 | 413 | 415) {
		super(message);
		this.name = "AttachmentValidationError";
		this.statusCode = statusCode;
	}
}

export interface StoreAttachmentInput {
	bytes: Uint8Array;
	filename: string;
	mimeType?: string;
	dataDir?: string;
	createdAt?: string;
}

export interface StoredAttachmentResult {
	ref: AttachmentRef;
	meta: AttachmentMetaRecord;
	deduplicated: boolean;
	filePath: string;
	metaPath: string;
}

export interface DetectAttachmentHints {
	filename?: string;
	declaredMimeType?: string;
}

/**
 * Checks whether a byte buffer is valid UTF-8 text (no NUL bytes, no invalid UTF-8 sequences,
 * and low control-character density) — mirrors fs-shared.ts binary detection.
 */
export function isValidUtf8TextPayload(bytes: Uint8Array): boolean {
	if (bytes.byteLength === 0) return false;
	const sampleLen = Math.min(bytes.byteLength, 32 * 1024);
	let suspiciousControl = 0;
	for (let i = 0; i < sampleLen; i++) {
		const b = bytes[i]!;
		if (b === 0x00) return false;
		if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c) {
			suspiciousControl++;
		}
	}
	if (suspiciousControl / sampleLen > 0.05) return false;
	try {
		const decoder = new TextDecoder("utf-8", { fatal: true });
		decoder.decode(bytes.subarray(0, Math.min(bytes.byteLength, 256 * 1024)));
		return true;
	} catch {
		return false;
	}
}

function isZipHeader(bytes: Uint8Array): boolean {
	return (
		bytes.byteLength >= 4 &&
		bytes[0] === ZIP_MAGIC[0] &&
		bytes[1] === ZIP_MAGIC[1] &&
		bytes[2] === ZIP_MAGIC[2] &&
		bytes[3] === ZIP_MAGIC[3]
	);
}

/**
 * Safely inspect ZIP container central directory entry names (without decompressing file bodies!)
 * to identify OOXML (.docx/.pptx/.xlsx), ODF (.odt/.odp), and EPUB (.epub) containers.
 */
function sniffZipDocumentMime(bytes: Uint8Array): AttachmentMimeType | null {
	if (!isZipHeader(bytes)) return null;
	try {
		const names = new Set<string>();
		let mimetypeBytes: Uint8Array | null = null;
		for (const entry of zipEntries(bytes, 1_500)) {
			if (entry.symlink) continue;
			names.add(entry.name);
			if (entry.name === "mimetype" && entry.size <= 128) mimetypeBytes = entry.read(128);
		}
		if (mimetypeBytes) {
			const mt = Buffer.from(mimetypeBytes).toString("utf8").trim().toLowerCase();
			if (mt === "application/epub+zip" && names.has("META-INF/container.xml")) {
				return "application/epub+zip";
			}
			if (mt === "application/vnd.oasis.opendocument.text" && names.has("content.xml")) {
				return "application/vnd.oasis.opendocument.text";
			}
			if (mt === "application/vnd.oasis.opendocument.presentation" && names.has("content.xml")) {
				return "application/vnd.oasis.opendocument.presentation";
			}
		}
		if (names.has("[Content_Types].xml")) {
			if (names.has("word/document.xml")) {
				return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
			}
			if (names.has("ppt/presentation.xml")) {
				return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
			}
			if (names.has("xl/workbook.xml")) {
				return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
			}
		}
		if (names.has("META-INF/container.xml")) {
			return "application/epub+zip";
		}
	} catch {
		return null;
	}
	return null;
}

function isValidIpynbPayload(bytes: Uint8Array): boolean {
	if (!isValidUtf8TextPayload(bytes)) return false;
	try {
		const parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
		return Boolean(
			parsed &&
			typeof parsed === "object" &&
			!Array.isArray(parsed) &&
			Array.isArray((parsed as { cells?: unknown }).cells),
		);
	} catch {
		return false;
	}
}

export function detectAttachmentMimeType(
	bytes: Uint8Array,
	hints?: DetectAttachmentHints,
): AttachmentMimeType | null {
	if (bytes.byteLength === 0) return null;

	// 1. Strict binary magic bytes (images, PDF, Office/EPUB ZIP containers)
	const imageMime = detectSupportedImageMimeType(bytes);
	if (imageMime === "image/png" || imageMime === "image/jpeg" || imageMime === "image/webp" || imageMime === "image/gif") {
		return imageMime;
	}
	// Accept PDF magic header only at start (after optional UTF-8 BOM / ASCII whitespace),
	// rejecting HTML/script polyglot prefixes before %PDF-.
	const limit = Math.min(bytes.byteLength, 1024);
	let offset = 0;
	if (limit >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
		offset = 3;
	}
	while (offset < limit && (bytes[offset] === 0x20 || bytes[offset] === 0x09 || bytes[offset] === 0x0a || bytes[offset] === 0x0d)) {
		offset++;
	}
	if (limit - offset >= PDF_MAGIC.byteLength && Buffer.from(bytes.subarray(offset, offset + PDF_MAGIC.byteLength)).equals(PDF_MAGIC)) {
		return "application/pdf";
	}

	if (isZipHeader(bytes)) {
		return sniffZipDocumentMime(bytes);
	}

	// 2. Text / Code / HTML / Notebook formats require explicit filename or text/ipynb MIME hint
	// so magic-byte-only sniffing never misclassifies polyglots or unknown files.
	if (!hints?.filename && !hints?.declaredMimeType) {
		return null;
	}

	const byFilename = hints.filename ? attachmentMimeForFilename(hints.filename) : null;
	const byDeclared = hints.declaredMimeType ? normalizeAttachmentMimeType(hints.declaredMimeType) : null;

	// If the filename explicitly claims a binary format (image, pdf, or zip container) but magic bytes failed above, reject.
	if (byFilename && !isTextAttachmentMime(byFilename) && byFilename !== "application/x-ipynb+json") {
		return null;
	}

	const candidate = byFilename ?? (byDeclared && (isTextAttachmentMime(byDeclared) || byDeclared === "application/x-ipynb+json") ? byDeclared : null);
	if (!candidate) return null;

	if (candidate === "application/x-ipynb+json") {
		return isValidIpynbPayload(bytes) ? candidate : null;
	}
	if (isTextAttachmentMime(candidate)) {
		return isValidUtf8TextPayload(bytes) ? candidate : null;
	}
	return null;
}

function assertNotSymlinkOrEscaping(root: string, target: string, expectedType?: "dir" | "file"): void {
	const resolvedRoot = path.resolve(/* turbopackIgnore: true */ root);
	const resolvedTarget = path.resolve(/* turbopackIgnore: true */ target);
	const relative = path.relative(resolvedRoot, resolvedTarget);
	if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
		throw new Error("Attachment path escapes attachments root");
	}
	const stat = fs.lstatSync(resolvedTarget, { throwIfNoEntry: false });
	if (!stat) return;
	if (stat.isSymbolicLink()) {
		throw new Error("Attachment path cannot be a symbolic link");
	}
	if (expectedType === "dir" && !stat.isDirectory()) {
		throw new Error("Attachment path is not a directory");
	}
	if (expectedType === "file" && !stat.isFile()) {
		throw new Error("Attachment path is not a regular file");
	}
}

function attachmentsRoot(dataDir: string): string {
	return path.join(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ dataDir), "attachments");
}

function writeBinaryAtomicSync(file: string, bytes: Uint8Array, mode = 0o644): void {
	writeBytesAtomicSync(file, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { mode });
}

function toRef(meta: AttachmentMetaRecord): AttachmentRef {
	const kind = attachmentKindForMime(meta.mimeType);
	if (!kind) throw new Error(`Unsupported stored MIME type: ${meta.mimeType}`);
	return {
		id: meta.id,
		filename: meta.filename,
		mimeType: meta.mimeType,
		sizeBytes: meta.sizeBytes,
		kind,
		url: attachmentUrl(meta.id),
	};
}

function isCompatibleDeclaredMime(sniffed: AttachmentMimeType, declaredRaw: string): boolean {
	const base = declaredRaw.split(";")[0]?.trim().toLowerCase() ?? "";
	if (!base || base === "application/octet-stream") {
		// Browsers often send empty or application/octet-stream for text/code/office files.
		return isTextAttachmentMime(sniffed) || isDocumentAttachmentMime(sniffed);
	}
	const normalizedDeclared = normalizeAttachmentMimeType(base);
	if (normalizedDeclared === sniffed) return true;
	// Browsers frequently report text/plain (or text/*) for .md, .tex, .py, .ts, .ipynb, etc.
	if (isTextAttachmentMime(sniffed)) {
		if (base === "text/plain" || base.startsWith("text/")) return true;
		if (normalizedDeclared && isTextAttachmentMime(normalizedDeclared)) return true;
		return false;
	}
	if (sniffed === "application/x-ipynb+json") {
		return base === "application/json" || base === "text/plain" || base === "application/x-ipynb+json";
	}
	if (isZipContainerAttachmentMime(sniffed)) {
		return base === "application/zip" || base === "application/x-zip-compressed";
	}
	return false;
}

export function storeAttachment(input: StoreAttachmentInput): StoredAttachmentResult {
	const { bytes, filename, mimeType: declaredRaw, dataDir = PATHS.data, createdAt } = input;
	if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
		throw new AttachmentValidationError("Attachment is empty", 400);
	}
	const sniffed = detectAttachmentMimeType(bytes, {
		filename,
		declaredMimeType: declaredRaw,
	});
	if (!sniffed) {
		throw new AttachmentValidationError(
			"Unsupported or unrecognized attachment format. Supported formats: images (PNG, JPEG, WebP, GIF), PDF, text/Markdown/LaTeX/code, HTML, Jupyter notebooks (.ipynb), Office (.docx, .pptx, .xlsx, .odt, .odp), and EPUB.",
			415,
		);
	}
	if (declaredRaw !== undefined && declaredRaw.trim() !== "") {
		if (!isCompatibleDeclaredMime(sniffed, declaredRaw)) {
			throw new AttachmentValidationError(`Attachment bytes (${sniffed}) do not match declared MIME type (${declaredRaw})`, 415);
		}
	}
	const kind = attachmentKindForMime(sniffed)!;
	const maxBytes = attachmentMaxBytesForKind(kind);
	if (bytes.byteLength > maxBytes) {
		throw new AttachmentValidationError(`Attachment exceeds ${Math.round(maxBytes / (1024 * 1024))} MiB limit`, 413);
	}

	const id = createHash("sha256").update(bytes).digest("hex");
	const root = attachmentsRoot(dataDir);
	assertProfilePathWritable(root);
	fs.mkdirSync(root, { recursive: true });
	assertNotSymlinkOrEscaping(root, root, "dir");

	const shaDir = path.join(/* turbopackIgnore: true */ root, id);
	const metaPath = path.join(/* turbopackIgnore: true */ root, `${id}.meta.json`);
	assertNotSymlinkOrEscaping(root, shaDir, "dir");
	assertNotSymlinkOrEscaping(root, metaPath, "file");

	const existingMeta = readAttachmentMeta(id, dataDir);
	if (existingMeta) {
		const existingFilePath = path.join(/* turbopackIgnore: true */ shaDir, existingMeta.filename);
		assertNotSymlinkOrEscaping(shaDir, existingFilePath, "file");
		const fileStat = fs.lstatSync(existingFilePath, { throwIfNoEntry: false });
		if (
			existingMeta.mimeType === sniffed &&
			existingMeta.sizeBytes === bytes.byteLength &&
			fileStat?.isFile() &&
			!fileStat.isSymbolicLink() &&
			fileStat.size === bytes.byteLength
		) {
			const existingDigest = createHash("sha256").update(fs.readFileSync(existingFilePath)).digest("hex");
			if (existingDigest === id) {
				return {
					ref: toRef(existingMeta),
					meta: existingMeta,
					deduplicated: true,
					filePath: existingFilePath,
					metaPath,
				};
			}
		}
	}

	const sanitized = sanitizeAttachmentFilename(filename, sniffed);
	const filePath = path.join(/* turbopackIgnore: true */ shaDir, sanitized);
	fs.mkdirSync(shaDir, { recursive: true });
	assertNotSymlinkOrEscaping(root, shaDir, "dir");
	assertNotSymlinkOrEscaping(shaDir, filePath, "file");

	const timestamp = createdAt && !Number.isNaN(Date.parse(createdAt))
		? new Date(createdAt).toISOString()
		: new Date().toISOString();

	const meta: AttachmentMetaRecord = {
		id,
		filename: sanitized,
		mimeType: sniffed,
		sizeBytes: bytes.byteLength,
		createdAt: timestamp,
	};

	writeBinaryAtomicSync(filePath, bytes);
	try {
		writeFileAtomicSync(metaPath, `${JSON.stringify(meta, null, "\t")}\n`, { allowInPlaceFallback: true });
	} catch (error) {
		try { fs.unlinkSync(filePath); } catch { /* ignore */ }
		try { fs.rmdirSync(shaDir); } catch { /* ignore */ }
		throw error;
	}

	return {
		ref: toRef(meta),
		meta,
		deduplicated: false,
		filePath,
		metaPath,
	};
}

export function readAttachmentMeta(id: string, dataDir: string = PATHS.data): AttachmentMetaRecord | null {
	if (!isAttachmentSha256(id)) return null;
	const root = attachmentsRoot(dataDir);
	const metaPath = path.join(/* turbopackIgnore: true */ root, `${id}.meta.json`);
	try {
		assertNotSymlinkOrEscaping(root, root, "dir");
		assertNotSymlinkOrEscaping(root, metaPath, "file");
		const stat = fs.lstatSync(metaPath, { throwIfNoEntry: false });
		if (!stat || !stat.isFile() || stat.isSymbolicLink()) return null;
		const parsed = parseAttachmentMetaRecord(JSON.parse(fs.readFileSync(metaPath, "utf8")));
		if (parsed.id !== id) return null;
		return parsed;
	} catch {
		return null;
	}
}

export function resolveAttachmentFile(
	id: string,
	dataDir: string = PATHS.data,
): { meta: AttachmentMetaRecord; filePath: string } | null {
	const meta = readAttachmentMeta(id, dataDir);
	if (!meta) return null;
	const root = attachmentsRoot(dataDir);
	const shaDir = path.join(/* turbopackIgnore: true */ root, id);
	const filePath = path.join(/* turbopackIgnore: true */ shaDir, meta.filename);
	try {
		assertNotSymlinkOrEscaping(root, shaDir, "dir");
		assertNotSymlinkOrEscaping(shaDir, filePath, "file");
		const dirStat = fs.lstatSync(shaDir, { throwIfNoEntry: false });
		const fileStat = fs.lstatSync(filePath, { throwIfNoEntry: false });
		if (!dirStat || !dirStat.isDirectory() || dirStat.isSymbolicLink()) return null;
		if (!fileStat || !fileStat.isFile() || fileStat.isSymbolicLink()) return null;
		if (fileStat.size !== meta.sizeBytes) return null;
		return { meta, filePath };
	} catch {
		return null;
	}
}

export function readAttachmentBytes(
	id: string,
	dataDir: string = PATHS.data,
): { meta: AttachmentMetaRecord; bytes: Buffer } | null {
	const resolved = resolveAttachmentFile(id, dataDir);
	if (!resolved) return null;
	const bytes = fs.readFileSync(resolved.filePath);
	if (bytes.byteLength !== resolved.meta.sizeBytes) return null;
	return { meta: resolved.meta, bytes };
}

export function attachmentResponseHeaders(meta: AttachmentMetaRecord): Record<string, string> {
	const asciiFallback = meta.filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "attachment";
	const encoded = encodeURIComponent(meta.filename);
	const kind = attachmentKindForMime(meta.mimeType);
	// Never serve text/HTML/XML/code as active executable MIME; always serve as text/plain.
	// Binary Office/EPUB containers download as attachments rather than rendering inline.
	const safeContentType =
		kind === "text"
			? "text/plain; charset=utf-8"
			: meta.mimeType;
	const disposition = kind === "document" ? "attachment" : "inline";
	return {
		"Content-Type": safeContentType,
		"Content-Length": String(meta.sizeBytes),
		"Content-Disposition": `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`,
		"X-Content-Type-Options": "nosniff",
		"Content-Security-Policy": "default-src 'none'; sandbox",
		"Cache-Control": "private, no-store",
	};
}

export const ATTACHMENT_URL_RE = /\/api\/attachments\/([a-f0-9]{64})\b/g;

/**
 * Recursively collect all SHA-256 attachment IDs referenced anywhere in a JSON-compatible value:
 * - `/api/attachments/<sha256>` URLs inside any string (e.g. markdown links, text fields, serialized content)
 * - `{ id, url: "/api/attachments/<id>" }` attachment refs
 * - `attachmentId`, `attachmentIds`, and `sourceAttachmentIds` structured fields
 */
export function collectAttachmentIdsFromValue(
	value: unknown,
	out: Set<string>,
	visited: Set<unknown> = new Set(),
): void {
	if (value === null || value === undefined) return;
	if (typeof value === "string") {
		ATTACHMENT_URL_RE.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = ATTACHMENT_URL_RE.exec(value)) !== null) {
			const id = match[1];
			if (id && isAttachmentSha256(id)) out.add(id);
		}
		return;
	}
	if (typeof value !== "object") return;
	if (visited.has(value)) return;
	visited.add(value);
	if (Array.isArray(value)) {
		for (const item of value) collectAttachmentIdsFromValue(item, out, visited);
		return;
	}
	const rec = value as Record<string, unknown>;
	if (isAttachmentSha256(rec.id) && typeof rec.url === "string" && rec.url === `/api/attachments/${rec.id}`) {
		out.add(rec.id);
	}
	if (isAttachmentSha256(rec.attachmentId)) {
		out.add(rec.attachmentId);
	}
	if (Array.isArray(rec.attachmentIds)) {
		for (const item of rec.attachmentIds) {
			if (isAttachmentSha256(item)) out.add(item);
		}
	}
	if (Array.isArray(rec.sourceAttachmentIds)) {
		for (const item of rec.sourceAttachmentIds) {
			if (isAttachmentSha256(item)) out.add(item);
		}
	}
	for (const child of Object.values(rec)) {
		if (child !== null && child !== undefined) {
			collectAttachmentIdsFromValue(child, out, visited);
		}
	}
}
