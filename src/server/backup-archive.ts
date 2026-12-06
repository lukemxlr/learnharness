/**
 * POSIX ustar + PAX `.tar.gz` archiver/extractor.
 *
 * Works identically on Windows, Linux, and macOS, supports UTF-8 and long paths via PAX extended
 * headers, and enforces strict safety bounds on extraction (no symlinks,
 * no absolute paths, no `..` traversal, bounded entry count and byte size).
 */

import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { Gzip } from "fflate";
import { canonicalBundlePathKey, isValidBundleRelativePath } from "../core/contracts/migration.ts";

export interface TarEntry {
	path: string;
	bytes: Buffer;
	mtimeMs?: number;
}

export type TarWriteEntry =
	| TarEntry
	| {
			path: string;
			diskPath: string;
			size?: number;
			mtimeMs?: number;
			onDigested?: (sha256: string, sizeBytes: number) => void;
	  };

export interface UnpackTarOptions {
	maxEntries?: number;
	maxTotalBytes?: number;
	onBeforeExtract?: (summary: { totalBytes: number; entryCount: number }) => void;
}

const BLOCK_SIZE = 512;
const DEFAULT_MAX_ENTRIES = 20_000;
const DEFAULT_MAX_TOTAL_BYTES = 256 * 1024 * 1024; // 256 MiB uncompressed cap
const PRESERVED_FS_ERRNO_CODES = new Set([
	"ENOSPC",
	"EDQUOT",
	"EACCES",
	"EPERM",
	"EROFS",
	"EMFILE",
	"ENFILE",
	"EIO",
	"EISDIR",
	"ENOTDIR",
]);

/** Real filesystem failures must keep their errno instead of becoming archive-format errors. */
function hasPreservedFsErrno(err: unknown): boolean {
	const code = (err as NodeJS.ErrnoException | null)?.code;
	return typeof code === "string" && PRESERVED_FS_ERRNO_CODES.has(code);
}

function writeAllSync(fd: number, data: Buffer): void {
	let offset = 0;
	while (offset < data.length) {
		const written = fs.writeSync(fd, data, offset, data.length - offset);
		if (!written || written <= 0) {
			throw new Error("Short write while extracting backup archive.");
		}
		offset += written;
	}
}

function writeOctal(buf: Buffer, offset: number, length: number, value: number): void {
	const oct = Math.max(0, Math.floor(value)).toString(8);
	const padded = oct.padStart(length - 1, "0").slice(-(length - 1));
	buf.write(padded, offset, length - 1, "ascii");
	buf[offset + length - 1] = 0;
}

function parseOctal(buf: Buffer, offset: number, length: number): number {
	const raw = buf.subarray(offset, offset + length).toString("ascii").replace(/\0.*$/, "").trim();
	if (!raw) return 0;
	const parsed = Number.parseInt(raw, 8);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : Number.NaN;
}

function readCString(buf: Buffer, offset: number, length: number): string {
	const slice = buf.subarray(offset, offset + length);
	const nul = slice.indexOf(0);
	return (nul === -1 ? slice : slice.subarray(0, nul)).toString("utf8");
}

function buildHeaderBlock(name: string, size: number, mtimeSec: number, typeflag: string, prefix = ""): Buffer {
	const header = Buffer.alloc(BLOCK_SIZE, 0);
	header.write(name.slice(0, 100), 0, 100, "utf8");
	writeOctal(header, 100, 8, 0o644);
	writeOctal(header, 108, 8, 0);
	writeOctal(header, 116, 8, 0);
	writeOctal(header, 124, 12, size);
	writeOctal(header, 136, 12, mtimeSec);
	// Checksum placeholder: 8 ASCII spaces
	header.fill(0x20, 148, 156);
	header.write(typeflag, 156, 1, "ascii");
	header.write("ustar\0", 257, 6, "ascii");
	header.write("00", 263, 2, "ascii");
	if (prefix) {
		header.write(prefix.slice(0, 155), 345, 155, "utf8");
	}
	let checksum = 0;
	for (let i = 0; i < BLOCK_SIZE; i++) checksum += header[i]!;
	const chkStr = checksum.toString(8).padStart(6, "0");
	header.write(chkStr, 148, 6, "ascii");
	header[154] = 0;
	header[155] = 0x20;
	return header;
}

function encodePaxRecord(key: string, value: string): Buffer {
	const body = ` ${key}=${value}\n`;
	const bodyBytes = Buffer.byteLength(body, "utf8");
	let len = bodyBytes + 1;
	while (true) {
		const total = Buffer.byteLength(String(len), "ascii") + bodyBytes;
		if (total === len) break;
		len = total;
	}
	return Buffer.from(`${len}${body}`, "utf8");
}

function parsePaxRecords(data: Buffer): Record<string, string> {
	const result: Record<string, string> = {};
	const text = data.toString("utf8");
	let pos = 0;
	while (pos < text.length) {
		const space = text.indexOf(" ", pos);
		if (space === -1) break;
		const len = Number.parseInt(text.slice(pos, space), 10);
		if (!Number.isFinite(len) || len <= 0) break;
		// Length is in UTF-8 bytes; compute exact byte slice from original buffer.
		const byteOffset = Buffer.byteLength(text.slice(0, pos), "utf8");
		const recordText = data.subarray(byteOffset, byteOffset + len).toString("utf8");
		const eq = recordText.indexOf("=");
		const sp = recordText.indexOf(" ");
		if (sp !== -1 && eq > sp) {
			const k = recordText.slice(sp + 1, eq);
			const v = recordText.slice(eq + 1).replace(/\n$/, "");
			result[k] = v;
		}
		pos += recordText.length;
	}
	return result;
}

function isAsciiPrintable(str: string): boolean {
	for (let i = 0; i < str.length; i++) {
		const code = str.charCodeAt(i);
		if (code < 0x20 || code > 0x7e) return false;
	}
	return true;
}

function padToBlock(size: number): Buffer | null {
	const rem = size % BLOCK_SIZE;
	return rem === 0 ? null : Buffer.alloc(BLOCK_SIZE - rem, 0);
}

type TarPathConflict = "duplicate" | "file-dir" | null;

/**
 * Track case/Unicode-folded file paths and their implied ancestor directories so
 * Windows-style aliases and file-vs-directory prefix collisions are rejected on every platform.
 */
function trackTarPath(seenFiles: Set<string>, seenDirs: Map<string, string>, relPath: string): TarPathConflict {
	const key = canonicalBundlePathKey(relPath);
	if (seenFiles.has(key)) return "duplicate";
	if (seenDirs.has(key)) return "file-dir";
	const rawSegments = relPath.split("/");
	for (let i = 1; i < rawSegments.length; i++) {
		const exactDir = rawSegments.slice(0, i).join("/");
		const ancestor = canonicalBundlePathKey(exactDir);
		if (seenFiles.has(ancestor)) return "file-dir";
		const existingDir = seenDirs.get(ancestor);
		if (existingDir !== undefined && existingDir !== exactDir) return "duplicate";
		seenDirs.set(ancestor, exactDir);
	}
	seenFiles.add(key);
	return null;
}

function trackTarDirectoryEntry(seenFiles: Set<string>, seenDirs: Map<string, string>, combined: string): void {
	if (combined === "." || combined === "./") return;
	if (combined.startsWith("/")) {
		throw new Error(`Unsafe path in backup archive: ${combined}`);
	}
	const normalized = combined.replace(/^\.\//, "").replace(/\/+$/, "");
	if (normalized.length === 0 || !isValidBundleRelativePath(normalized)) {
		throw new Error(`Unsafe path in backup archive: ${combined}`);
	}
	const rawSegments = normalized.split("/");
	for (let i = 1; i <= rawSegments.length; i++) {
		const exactDir = rawSegments.slice(0, i).join("/");
		const dirKey = canonicalBundlePathKey(exactDir);
		if (seenFiles.has(dirKey)) {
			throw new Error(`Conflicting path in backup archive: ${normalized}`);
		}
		const existingDir = seenDirs.get(dirKey);
		if (existingDir !== undefined && existingDir !== exactDir) {
			throw new Error(`Duplicate path in backup archive: ${normalized}`);
		}
		seenDirs.set(dirKey, exactDir);
	}
}

function* tarChunks(entries: Iterable<TarWriteEntry>): Generator<Buffer> {
	const seen = new Set<string>();
	const seenDirs = new Map<string, string>();
	const readBuffer = Buffer.allocUnsafe(64 * 1024);

	for (const entry of entries) {
		const relPath = entry.path.replace(/\\/g, "/");
		if (!isValidBundleRelativePath(relPath)) {
			throw new Error(`Invalid archive entry path: ${entry.path}`);
		}
		const conflict = trackTarPath(seen, seenDirs, relPath);
		if (conflict === "duplicate") {
			throw new Error(`Duplicate archive entry path: ${relPath}`);
		}
		if (conflict === "file-dir") {
			throw new Error(`Conflicting archive entry path: ${relPath}`);
		}

		const needsPax = !isAsciiPrintable(relPath) || Buffer.byteLength(relPath, "utf8") > 100;
		const fallbackName = needsPax ? `entry_${seen.size}` : relPath;

		if ("diskPath" in entry) {
			const entryFd = fs.openSync(/* turbopackIgnore: true */ entry.diskPath, "r");
			try {
				const stat = fs.fstatSync(entryFd);
				if (!stat.isFile()) {
					throw new Error(`Archive entry source is not a regular file: ${relPath}`);
				}
				if (entry.size !== undefined && stat.size !== entry.size) {
					throw new Error(`Archive entry size changed before packing: ${relPath}`);
				}
				const mtimeSec = Math.floor((entry.mtimeMs ?? stat.mtimeMs) / 1000);
				if (needsPax) {
					const paxData = encodePaxRecord("path", relPath);
					yield buildHeaderBlock(`PaxHeader/${seen.size}`, paxData.length, mtimeSec, "x");
					yield paxData;
					const paxPad = padToBlock(paxData.length);
					if (paxPad) yield paxPad;
				}
				yield buildHeaderBlock(fallbackName, stat.size, mtimeSec, "0");
				const digest = entry.onDigested ? createHash("sha256") : null;
				let remaining = stat.size;
				while (remaining > 0) {
					const toRead = Math.min(readBuffer.length, remaining);
					const count = fs.readSync(entryFd, readBuffer, 0, toRead, null);
					if (!count) {
						throw new Error(`Archive entry truncated during packing: ${relPath}`);
					}
					digest?.update(readBuffer.subarray(0, count));
					yield readBuffer.subarray(0, count);
					remaining -= count;
				}
				if (fs.readSync(entryFd, readBuffer, 0, 1, null) > 0) {
					throw new Error(`Archive entry grew during packing: ${relPath}`);
				}
				entry.onDigested?.(digest!.digest("hex"), stat.size);
				const pad = padToBlock(stat.size);
				if (pad) yield pad;
			} finally {
				fs.closeSync(entryFd);
			}
			continue;
		}

		const bytes = Buffer.isBuffer(entry.bytes) ? entry.bytes : Buffer.from(entry.bytes);
		const mtimeSec = Math.floor((entry.mtimeMs ?? Date.now()) / 1000);

		if (needsPax) {
			const paxData = encodePaxRecord("path", relPath);
			yield buildHeaderBlock(`PaxHeader/${seen.size}`, paxData.length, mtimeSec, "x");
			yield paxData;
			const paxPad = padToBlock(paxData.length);
			if (paxPad) yield paxPad;
		}

		// Fallback ASCII-safe short name in ustar header (overridden by PAX when needed)
		yield buildHeaderBlock(fallbackName, bytes.length, mtimeSec, "0");
		yield bytes;
		const pad = padToBlock(bytes.length);
		if (pad) yield pad;
	}

	// Two 512-byte zero blocks terminate a tar archive.
	yield Buffer.alloc(BLOCK_SIZE * 2, 0);
}

export function packTarGz(entries: readonly TarEntry[]): Buffer {
	return zlib.gzipSync(Buffer.concat([...tarChunks(entries)]), { level: 6 });
}

/** Write a new temporary archive and verify its bytes on disk before publication. */
export function writeTarGzFile(file: string, entries: Iterable<TarWriteEntry>): number {
	const fd = fs.openSync(/* turbopackIgnore: true */ file, "wx+", 0o600);
	try {
		const written = createHash("sha256");
		const buffer = Buffer.alloc(64 * 1024);
		let size = 0;
		const gzip = new Gzip({ level: 6 }, (chunk) => {
			let offset = 0;
			while (offset < chunk.length) {
				const count = fs.writeSync(fd, chunk, offset, chunk.length - offset);
				if (!count) throw new Error("Could not write backup archive.");
				offset += count;
			}
			written.update(chunk);
			size += chunk.length;
		});
		for (const chunk of tarChunks(entries)) {
			for (let offset = 0; offset < chunk.length; offset += buffer.length) {
				gzip.push(chunk.subarray(offset, offset + buffer.length));
			}
		}
		gzip.push(Buffer.alloc(0), true);
		fs.fsyncSync(fd);

		const saved = createHash("sha256");
		for (let offset = 0; offset < size;) {
			const count = fs.readSync(fd, buffer, 0, buffer.length, offset);
			if (!count) throw new Error("Backup archive was truncated on disk.");
			saved.update(buffer.subarray(0, count));
			offset += count;
		}
		if (saved.digest("hex") !== written.digest("hex")) throw new Error("Backup archive verification failed.");
		return size;
	} finally {
		fs.closeSync(fd);
	}
}

export function unpackTarGz(gzBytes: Buffer, opts: UnpackTarOptions = {}): TarEntry[] {
	const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
	const maxTotalBytes = opts.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;

	let tarBuf: Buffer;
	try {
		tarBuf = zlib.gunzipSync(gzBytes, { maxOutputLength: maxTotalBytes + BLOCK_SIZE * (maxEntries * 5 + 2) });
	} catch (err) {
		throw new Error(`Invalid or oversized backup archive: ${err instanceof Error ? err.message : String(err)}`);
	}

	const entries: TarEntry[] = [];
	const seen = new Set<string>();
	const seenDirs = new Map<string, string>();
	let totalBytes = 0;
	let offset = 0;
	let nextPax: Record<string, string> | null = null;

	while (offset + BLOCK_SIZE <= tarBuf.length) {
		const header = tarBuf.subarray(offset, offset + BLOCK_SIZE);
		offset += BLOCK_SIZE;

		// End-of-archive zero block check
		let allZero = true;
		for (let i = 0; i < BLOCK_SIZE; i++) {
			if (header[i] !== 0) {
				allZero = false;
				break;
			}
		}
		if (allZero) break;

		const storedChecksum = parseOctal(header, 148, 8);
		let computed = 0;
		for (let i = 0; i < BLOCK_SIZE; i++) {
			computed += i >= 148 && i < 156 ? 0x20 : header[i]!;
		}
		if (!Number.isFinite(storedChecksum) || storedChecksum !== computed) {
			throw new Error("Corrupt backup archive header checksum.");
		}

		const size = parseOctal(header, 124, 12);
		if (!Number.isFinite(size) || size < 0 || offset + size > tarBuf.length) {
			throw new Error("Corrupt backup archive entry size.");
		}

		const mtimeSec = parseOctal(header, 136, 12);
		const typeflag = String.fromCharCode(header[156] || 0x30);
		const data = Buffer.from(tarBuf.subarray(offset, offset + size));
		offset += Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE;

		if (typeflag === "x") {
			nextPax = parsePaxRecords(data);
			continue;
		}
		if (typeflag === "g") {
			continue; // global PAX header
		}
		if (typeflag === "5") {
			const rawName = readCString(header, 0, 100);
			const rawPrefix = readCString(header, 345, 155);
			const combined = nextPax?.path ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
			nextPax = null;
			trackTarDirectoryEntry(seen, seenDirs, combined);
			continue; // directory entry
		}
		if (typeflag !== "0" && typeflag !== "\0") {
			throw new Error(`Unsupported tar entry type "${typeflag}" in backup archive (symlinks/special files are rejected).`);
		}

		const rawName = readCString(header, 0, 100);
		const rawPrefix = readCString(header, 345, 155);
		const combined = nextPax?.path ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
		nextPax = null;

		const normalized = combined.replace(/^\.\//, "");
		if (!isValidBundleRelativePath(normalized)) {
			throw new Error(`Unsafe path in backup archive: ${combined}`);
		}
		const conflict = trackTarPath(seen, seenDirs, normalized);
		if (conflict === "duplicate") {
			throw new Error(`Duplicate path in backup archive: ${normalized}`);
		}
		if (conflict === "file-dir") {
			throw new Error(`Conflicting path in backup archive: ${normalized}`);
		}

		totalBytes += data.length;
		if (entries.length + 1 > maxEntries) {
			throw new Error(`Backup archive exceeds maximum entry limit (${maxEntries}).`);
		}
		if (totalBytes > maxTotalBytes) {
			throw new Error(`Backup archive exceeds maximum uncompressed size (${Math.round(maxTotalBytes / (1024 * 1024))} MiB).`);
		}

		entries.push({
			path: normalized,
			bytes: data,
			mtimeMs: Number.isFinite(mtimeSec) && mtimeSec > 0 ? mtimeSec * 1000 : undefined,
		});
	}

	return entries;
}

export interface StagedTarEntryMeta {
	path: string;
	diskPath: string;
	size: number;
	sha256: string;
	mtimeMs?: number;
}

/**
 * Pre-pass over a `.tar.gz` that validates every entry path (aliases, reserved names,
 * case-folded duplicates, file/directory prefix collisions) before the extractor creates
 * any directory or opens any staging file. File bytes are skipped, never buffered.
 */
async function validateTarFilePaths(
	source: string | Buffer,
	maxEntries: number,
	maxTotalBytes: number,
): Promise<{ totalBytes: number; entryCount: number }> {
	const rawStream = typeof source === "string"
		? fs.createReadStream(/* turbopackIgnore: true */ source, { highWaterMark: 64 * 1024 })
		: Readable.from([source]);
	const gunzip = zlib.createGunzip({ chunkSize: 256 * 1024 });
	let rawStreamErr: unknown = null;
	rawStream.on("error", (err: Error) => {
		rawStreamErr = err;
		if (!gunzip.destroyed) gunzip.destroy(err);
	});
	rawStream.pipe(gunzip);

	const seen = new Set<string>();
	const seenDirs = new Map<string, string>();
	let totalBytes = 0;
	let entryCount = 0;
	let nextPax: Record<string, string> | null = null;
	let state: "header" | "skip" | "pax" = "header";
	let skipRemaining = 0;
	let paxChunks: Buffer[] = [];
	let paxRemaining = 0;
	let paxPad = 0;
	let pending = Buffer.alloc(0);

	try {
		for await (const rawChunk of gunzip) {
			const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
			let buf = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
			pending = Buffer.alloc(0);
			let pos = 0;

			while (pos < buf.length) {
				if (skipRemaining > 0) {
					const take = Math.min(skipRemaining, buf.length - pos);
					pos += take;
					skipRemaining -= take;
					if (skipRemaining === 0) state = "header";
					continue;
				}
				if (state === "pax") {
					const take = Math.min(paxRemaining, buf.length - pos);
					if (take > 0) {
						paxChunks.push(Buffer.from(buf.subarray(pos, pos + take)));
						pos += take;
						paxRemaining -= take;
					}
					if (paxRemaining === 0) {
						nextPax = parsePaxRecords(Buffer.concat(paxChunks));
						state = paxPad > 0 ? "skip" : "header";
						skipRemaining = paxPad;
					}
					continue;
				}
				if (buf.length - pos < BLOCK_SIZE) {
					pending = Buffer.from(buf.subarray(pos));
					pos = buf.length;
					break;
				}
				const header = buf.subarray(pos, pos + BLOCK_SIZE);
				pos += BLOCK_SIZE;

				let allZero = true;
				for (let i = 0; i < BLOCK_SIZE; i++) {
					if (header[i] !== 0) {
						allZero = false;
						break;
					}
				}
				if (allZero) return { totalBytes, entryCount };

				const storedChecksum = parseOctal(header, 148, 8);
				let computed = 0;
				for (let i = 0; i < BLOCK_SIZE; i++) {
					computed += i >= 148 && i < 156 ? 0x20 : header[i]!;
				}
				if (!Number.isFinite(storedChecksum) || storedChecksum !== computed) {
					throw new Error("Corrupt backup archive header checksum.");
				}
				const size = parseOctal(header, 124, 12);
				if (!Number.isFinite(size) || size < 0) {
					throw new Error("Corrupt backup archive entry size.");
				}
				const pad = (BLOCK_SIZE - (size % BLOCK_SIZE)) % BLOCK_SIZE;
				const typeflag = String.fromCharCode(header[156] || 0x30);

				if (typeflag === "x") {
					if (size > 64 * 1024) throw new Error("Oversized PAX header in backup archive.");
					paxChunks = [];
					paxRemaining = size;
					paxPad = pad;
					state = "pax";
					continue;
				}
				if (typeflag === "g") {
					skipRemaining = size + pad;
					state = skipRemaining > 0 ? "skip" : "header";
					continue;
				}
				if (typeflag === "5") {
					const rawName = readCString(header, 0, 100);
					const rawPrefix = readCString(header, 345, 155);
					const combined = nextPax?.path ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
					nextPax = null;
					trackTarDirectoryEntry(seen, seenDirs, combined);
					skipRemaining = size + pad;
					state = skipRemaining > 0 ? "skip" : "header";
					continue;
				}
				if (typeflag !== "0" && typeflag !== "\0") {
					throw new Error(`Unsupported tar entry type "${typeflag}" in backup archive (symlinks/special files are rejected).`);
				}

				const rawName = readCString(header, 0, 100);
				const rawPrefix = readCString(header, 345, 155);
				const combined = nextPax?.path ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
				nextPax = null;
				const normalized = combined.replace(/^\.\//, "");
				if (!isValidBundleRelativePath(normalized)) {
					throw new Error(`Unsafe path in backup archive: ${combined}`);
				}
				const conflict = trackTarPath(seen, seenDirs, normalized);
				if (conflict === "duplicate") {
					throw new Error(`Duplicate path in backup archive: ${normalized}`);
				}
				if (conflict === "file-dir") {
					throw new Error(`Conflicting path in backup archive: ${normalized}`);
				}

				totalBytes += size;
				entryCount++;
				if (entryCount > maxEntries) {
					throw new Error(`Backup archive exceeds maximum entry limit (${maxEntries}).`);
				}
				if (totalBytes > maxTotalBytes) {
					throw new Error(`Backup archive exceeds maximum uncompressed size (${Math.round(maxTotalBytes / (1024 * 1024))} MiB).`);
				}

				skipRemaining = size + pad;
				state = skipRemaining > 0 ? "skip" : "header";
			}
		}
		return { totalBytes, entryCount };
	} catch (err) {
		if (rawStreamErr !== null && err === rawStreamErr) {
			throw err;
		}
		if (hasPreservedFsErrno(err)) {
			throw err;
		}
		if (err instanceof Error && (err.message.includes("Corrupt") || err.message.includes("Unsafe") || err.message.includes("Duplicate") || err.message.includes("Conflicting") || err.message.includes("Unsupported") || err.message.includes("exceeds maximum") || err.message.includes("Oversized") || err.message.includes("Short write"))) {
			throw err;
		}
		throw new Error(`Invalid or oversized backup archive: ${err instanceof Error ? err.message : String(err)}`);
	} finally {
		rawStream.destroy();
		gunzip.destroy();
	}
}

/**
 * Stream-extract a `.tar.gz` archive (file path or Buffer) directly into `destDir`
 * with constant memory usage — never loads the full uncompressed archive into RAM.
 * Enforces identical checksum, path-traversal, symlink, duplicate, entry-count, and
 * uncompressed byte-size bounds as `unpackTarGz`.
 */
export async function extractTarGzToDir(
	source: string | Buffer,
	destDir: string,
	opts: UnpackTarOptions = {},
): Promise<StagedTarEntryMeta[]> {
	const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
	const maxTotalBytes = opts.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
	// Validate the whole archive before staging anything, so invalid paths can never leave partial files.
	const summary = await validateTarFilePaths(source, maxEntries, maxTotalBytes);
	opts.onBeforeExtract?.(summary);
	const rootDir = path.resolve(/* turbopackIgnore: true */ destDir);
	fs.mkdirSync(/* turbopackIgnore: true */ rootDir, { recursive: true });

	// Bound the amount gunzip can expand before the extractor consumes its output.
	const rawStream = typeof source === "string"
		? fs.createReadStream(/* turbopackIgnore: true */ source, { highWaterMark: 64 * 1024 })
		: Readable.from([source]);
	const gunzip = zlib.createGunzip({ chunkSize: 256 * 1024 });
	let rawStreamErr: unknown = null;
	rawStream.on("error", (err: Error) => {
		rawStreamErr = err;
		if (!gunzip.destroyed) {
			gunzip.destroy(err);
		}
	});
	rawStream.pipe(gunzip);

	const entries: StagedTarEntryMeta[] = [];
	const seen = new Set<string>();
	const seenDirs = new Map<string, string>();
	let totalBytes = 0;
	let nextPax: Record<string, string> | null = null;
	let done = false;

	// State machine over the uncompressed tar byte stream
	type State =
		| { kind: "header" }
		| { kind: "pax"; remaining: number; pad: number; chunks: Buffer[] }
		| { kind: "skip"; remaining: number }
		| {
				kind: "file";
				relPath: string;
				diskPath: string;
				size: number;
				remaining: number;
				pad: number;
				mtimeMs?: number;
				fd: number;
				hash: ReturnType<typeof createHash>;
		  };

	let state: State = { kind: "header" };
	let pending = Buffer.alloc(0);

	const closeCurrentFd = () => {
		if (state.kind === "file") {
			try { fs.closeSync(state.fd); } catch { /* ignore */ }
		}
	};

	try {
		for await (const rawChunk of gunzip) {
			if (done) break;
			const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
			let buf = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
			pending = Buffer.alloc(0);
			let pos = 0;

			while (pos < buf.length && !done) {
				if (state.kind === "header") {
					if (buf.length - pos < BLOCK_SIZE) {
						pending = Buffer.from(buf.subarray(pos));
						pos = buf.length;
						break;
					}
					const header = buf.subarray(pos, pos + BLOCK_SIZE);
					pos += BLOCK_SIZE;

					let allZero = true;
					for (let i = 0; i < BLOCK_SIZE; i++) {
						if (header[i] !== 0) {
							allZero = false;
							break;
						}
					}
					if (allZero) {
						done = true;
						break;
					}

					const storedChecksum = parseOctal(header, 148, 8);
					let computed = 0;
					for (let i = 0; i < BLOCK_SIZE; i++) {
						computed += i >= 148 && i < 156 ? 0x20 : header[i]!;
					}
					if (!Number.isFinite(storedChecksum) || storedChecksum !== computed) {
						throw new Error("Corrupt backup archive header checksum.");
					}

					const size = parseOctal(header, 124, 12);
					if (!Number.isFinite(size) || size < 0) {
						throw new Error("Corrupt backup archive entry size.");
					}
					const pad = (BLOCK_SIZE - (size % BLOCK_SIZE)) % BLOCK_SIZE;
					const mtimeSec = parseOctal(header, 136, 12);
					const typeflag = String.fromCharCode(header[156] || 0x30);

					if (typeflag === "x") {
						if (size > 64 * 1024) throw new Error("Oversized PAX header in backup archive.");
						state = { kind: "pax", remaining: size, pad, chunks: [] };
						continue;
					}
					if (typeflag === "g") {
						state = { kind: "skip", remaining: size + pad };
						continue;
					}
					if (typeflag === "5") {
						const rawName = readCString(header, 0, 100);
						const rawPrefix = readCString(header, 345, 155);
						const combined = nextPax?.path ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
						nextPax = null;
						trackTarDirectoryEntry(seen, seenDirs, combined);
						state = { kind: "skip", remaining: size + pad };
						continue;
					}
					if (typeflag !== "0" && typeflag !== "\0") {
						throw new Error(`Unsupported tar entry type "${typeflag}" in backup archive (symlinks/special files are rejected).`);
					}

					const rawName = readCString(header, 0, 100);
					const rawPrefix = readCString(header, 345, 155);
					const combined = nextPax?.path ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
					nextPax = null;

					const normalized = combined.replace(/^\.\//, "");
					if (!isValidBundleRelativePath(normalized)) {
						throw new Error(`Unsafe path in backup archive: ${combined}`);
					}
					const conflict = trackTarPath(seen, seenDirs, normalized);
					if (conflict === "duplicate") {
						throw new Error(`Duplicate path in backup archive: ${normalized}`);
					}
					if (conflict === "file-dir") {
						throw new Error(`Conflicting path in backup archive: ${normalized}`);
					}

					totalBytes += size;
					if (entries.length + 1 > maxEntries) {
						throw new Error(`Backup archive exceeds maximum entry limit (${maxEntries}).`);
					}
					if (totalBytes > maxTotalBytes) {
						throw new Error(`Backup archive exceeds maximum uncompressed size (${Math.round(maxTotalBytes / (1024 * 1024))} MiB).`);
					}

					const diskPath = path.resolve(/* turbopackIgnore: true */ rootDir, ...normalized.split("/"));
					if (!diskPath.startsWith(`${rootDir}${path.sep}`)) {
						throw new Error(`Unsafe path in backup archive: ${combined}`);
					}
					fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(diskPath), { recursive: true });
					let fd: number;
					try {
						fd = fs.openSync(/* turbopackIgnore: true */ diskPath, "wx");
					} catch (err) {
						if ((err as NodeJS.ErrnoException).code === "EEXIST") {
							throw new Error(`Conflicting path in backup archive: ${normalized}`);
						}
						throw err;
					}
					const mtimeMs = Number.isFinite(mtimeSec) && mtimeSec > 0 ? mtimeSec * 1000 : undefined;
					if (size === 0) {
						fs.closeSync(fd);
						entries.push({
							path: normalized,
							diskPath,
							size: 0,
							sha256: createHash("sha256").digest("hex"),
							mtimeMs,
						});
						state = pad > 0 ? { kind: "skip", remaining: pad } : { kind: "header" };
					} else {
						state = {
							kind: "file",
							relPath: normalized,
							diskPath,
							size,
							remaining: size,
							pad,
							mtimeMs,
							fd,
							hash: createHash("sha256"),
						};
					}
				} else if (state.kind === "pax") {
					const take = Math.min(state.remaining, buf.length - pos);
					if (take > 0) {
						state.chunks.push(Buffer.from(buf.subarray(pos, pos + take)));
						pos += take;
						state.remaining -= take;
					}
					if (state.remaining === 0) {
						nextPax = parsePaxRecords(Buffer.concat(state.chunks));
						state = state.pad > 0 ? { kind: "skip", remaining: state.pad } : { kind: "header" };
					}
				} else if (state.kind === "skip") {
					const take = Math.min(state.remaining, buf.length - pos);
					pos += take;
					state.remaining -= take;
					if (state.remaining === 0) state = { kind: "header" };
				} else if (state.kind === "file") {
					const take = Math.min(state.remaining, buf.length - pos);
					if (take > 0) {
						const slice = buf.subarray(pos, pos + take);
						writeAllSync(state.fd, slice);
						state.hash.update(slice);
						pos += take;
						state.remaining -= take;
					}
					if (state.remaining === 0) {
						const finished: Extract<State, { kind: "file" }> = state;
						fs.closeSync(finished.fd);
						entries.push({
							path: finished.relPath,
							diskPath: finished.diskPath,
							size: finished.size,
							sha256: finished.hash.digest("hex"),
							mtimeMs: finished.mtimeMs,
						});
						state = finished.pad > 0 ? { kind: "skip", remaining: finished.pad } : { kind: "header" };
					}
				}
			}
		}

		if (state.kind === "file" || state.kind === "pax") {
			throw new Error("Corrupt backup archive: unexpected end of stream.");
		}
		return entries;
	} catch (err) {
		if (rawStreamErr !== null && err === rawStreamErr) {
			throw err;
		}
		if (hasPreservedFsErrno(err)) {
			throw err;
		}
		if (err instanceof Error && (err.message.includes("Corrupt") || err.message.includes("Unsafe") || err.message.includes("Duplicate") || err.message.includes("Conflicting") || err.message.includes("Unsupported") || err.message.includes("exceeds maximum") || err.message.includes("Oversized") || err.message.includes("Short write"))) {
			throw err;
		}
		throw new Error(`Invalid or oversized backup archive: ${err instanceof Error ? err.message : String(err)}`);
	} finally {
		closeCurrentFd();
		rawStream.destroy();
		gunzip.destroy();
	}
}
