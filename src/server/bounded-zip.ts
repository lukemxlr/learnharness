import { crc32, inflateRawSync } from "node:zlib";

export interface ZipEntry {
	name: string;
	symlink: boolean;
	compressionSupported: boolean;
	size: number;
	compressedSize: number;
	read(maxBytes: number): Uint8Array;
}

export function* zipEntries(bytes: Uint8Array, maxEntries: number): Generator<ZipEntry> {
	const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const firstEndOffset = Math.max(0, source.length - 65_557);
	let end = source.length - 22;
	while (end >= firstEndOffset && (source.readUInt32LE(end) !== 0x06054b50 || end + 22 + source.readUInt16LE(end + 20) !== source.length)) end--;
	if (end < firstEndOffset || source.readUInt16LE(end + 4) || source.readUInt16LE(end + 6)) throw new Error("Invalid or multi-part ZIP archive.");
	const count = source.readUInt16LE(end + 10);
	const directorySize = source.readUInt32LE(end + 12);
	const directoryStart = source.readUInt32LE(end + 16);
	if (count > maxEntries) throw new Error(`ZIP archive exceeds the ${maxEntries}-entry safety limit.`);
	if (count !== source.readUInt16LE(end + 8) || directoryStart + directorySize !== end) throw new Error("Invalid ZIP directory.");
	let position = directoryStart;
	for (let index = 0; index < count; index++) {
		if (position + 46 > end || source.readUInt32LE(position) !== 0x02014b50) throw new Error("Invalid ZIP directory entry.");
		const flags = source.readUInt16LE(position + 8);
		const method = source.readUInt16LE(position + 10);
		const checksum = source.readUInt32LE(position + 16);
		const compressedSize = source.readUInt32LE(position + 20);
		const size = source.readUInt32LE(position + 24);
		const nameLength = source.readUInt16LE(position + 28);
		const entryEnd = position + 46 + nameLength + source.readUInt16LE(position + 30) + source.readUInt16LE(position + 32);
		if (entryEnd > end) throw new Error("Invalid ZIP directory length.");
		const name = source.toString("utf8", position + 46, position + 46 + nameLength);
		const mode = source.readUInt32LE(position + 38) >>> 16;
		const local = source.readUInt32LE(position + 42);
		position = entryEnd;
		const symlink = (mode & 0o170000) === 0o120000;
		const compressionSupported = !(flags & 1) && (method === 0 || method === 8);
		yield {
			name, size, compressedSize, symlink, compressionSupported,
			read(maxBytes) {
				if (symlink || !compressionSupported || size > maxBytes) throw new Error("ZIP file cannot be read within its extraction limit.");
				if (local + 30 > directoryStart || source.readUInt32LE(local) !== 0x04034b50 ||
					source.readUInt16LE(local + 8) !== method || (source.readUInt16LE(local + 6) & 1)) {
					throw new Error("Invalid ZIP file header.");
				}
				const contentStart = local + 30 + source.readUInt16LE(local + 26) + source.readUInt16LE(local + 28);
				if (contentStart + compressedSize > directoryStart || (method === 0 && compressedSize !== size)) throw new Error("Invalid ZIP file size.");
				const encoded = source.subarray(contentStart, contentStart + compressedSize);
				const decoded = method === 0 ? encoded : inflateRawSync(encoded, { maxOutputLength: Math.max(1, size) });
				if (decoded.length !== size || crc32(decoded) !== checksum) throw new Error("ZIP file size or checksum does not match.");
				return decoded;
			},
		};
	}
	if (position !== end) throw new Error("Invalid ZIP directory length.");
}
