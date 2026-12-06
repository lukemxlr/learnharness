import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { strToU8, zipSync } from "fflate";
import { unpackTarGz, writeTarGzFile, extractTarGzToDir, type TarWriteEntry } from "../src/server/backup-archive.ts";
import type { LibraryArchiveDiskEntry } from "../src/server/library.ts";
import type { LibraryEntry } from "../src/core/contracts/library.ts";

// Isolate LH_DATA_DIR BEFORE dynamic store imports so real profiles are never touched.
const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-t12-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;

const {
	LIBRARY_ARCHIVE_CATALOG,
	iterateLibraryArchiveDiskEntries,
	libraryFilesDir,
	planLibraryRestore,
	reconcileLibraryCatalog,
	uploadToLibrary,
} = await import("../src/server/library.ts");

const createdDirs: string[] = [BOOT_DATA_DIR];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	createdDirs.push(dir);
	return dir;
}

function sha256Hex(bytes: Buffer | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function fsError(code: string, message: string): NodeJS.ErrnoException {
	return Object.assign(new Error(message), { code });
}

const PNG_1X1 = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
	"base64",
);

function buildDocx(): Buffer {
	return Buffer.from(zipSync({
		"[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
		"word/document.xml": strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>'),
	}));
}

after(() => {
	for (const dir of createdDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("T12 / 4.3: writeTarGzFile diskPath onDigested", () => {
	it("reports the exact SHA-256 and size after EOF, before the next entry is built", () => {
		const dir = makeTempDir("lh-t12-digest-");
		const source = path.join(dir, "source.bin");
		const bytes = Buffer.allocUnsafe(200_000);
		for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 0xff;
		fs.writeFileSync(source, bytes);
		const archive = path.join(dir, "archive.tar.gz");
		const events: string[] = [];

		function* entries(): Generator<TarWriteEntry> {
			yield {
				path: "files/source.bin",
				diskPath: source,
				size: bytes.length,
				onDigested: (sha256, sizeBytes) => {
					events.push(`digest:${sha256}:${sizeBytes}`);
				},
			};
			events.push("manifest");
			yield { path: "backup-manifest.json", bytes: Buffer.from('{"ok":true}') };
		}

		writeTarGzFile(archive, entries());

		assert.deepEqual(events, [`digest:${sha256Hex(bytes)}:${bytes.length}`, "manifest"]);
		const unpacked = unpackTarGz(fs.readFileSync(archive));
		assert.equal(unpacked.find((entry) => entry.path === "files/source.bin")?.bytes.equals(bytes), true);
		assert.equal(unpacked.find((entry) => entry.path === "backup-manifest.json")?.bytes.toString("utf8"), '{"ok":true}');
	});

	it("does not report a digest when the source size changed before packing", () => {
		const dir = makeTempDir("lh-t12-digest-size-");
		const source = path.join(dir, "source.bin");
		const bytes = Buffer.alloc(4096, 0x41);
		fs.writeFileSync(source, bytes);
		const archive = path.join(dir, "archive.tar.gz");
		const events: string[] = [];

		assert.throws(
			() => writeTarGzFile(archive, [{
				path: "files/source.bin",
				diskPath: source,
				size: bytes.length + 1,
				onDigested: (sha256, sizeBytes) => events.push(`${sha256}:${sizeBytes}`),
			}]),
			/size changed before packing/,
		);
		assert.deepEqual(events, []);
	});

	it("rejects a source truncated during packing without reporting a digest", () => {
		const dir = makeTempDir("lh-t12-digest-truncated-");
		const source = path.join(dir, "source.bin");
		fs.writeFileSync(source, Buffer.alloc(4096, 0x41));
		const archive = path.join(dir, "archive.tar.gz");
		const events: string[] = [];

		const entry: TarWriteEntry = {
			path: "files/truncated.bin",
			diskPath: source,
			get mtimeMs() {
				fs.truncateSync(source, 9);
				return undefined;
			},
			onDigested: (sha256, sizeBytes) => events.push(`${sha256}:${sizeBytes}`),
		};

		assert.throws(() => writeTarGzFile(archive, [entry]), /truncated during packing/);
		assert.deepEqual(events, []);
	});

	it("rejects a source grown during packing without reporting a digest", () => {
		const dir = makeTempDir("lh-t12-digest-grown-");
		const source = path.join(dir, "source.bin");
		fs.writeFileSync(source, Buffer.alloc(4096, 0x41));
		const archive = path.join(dir, "archive.tar.gz");
		const events: string[] = [];

		const entry: TarWriteEntry = {
			path: "files/grown.bin",
			diskPath: source,
			get mtimeMs() {
				fs.appendFileSync(source, Buffer.from("grew"));
				return undefined;
			},
			onDigested: (sha256, sizeBytes) => events.push(`${sha256}:${sizeBytes}`),
		};

		assert.throws(() => writeTarGzFile(archive, [entry]), /grew during packing/);
		assert.deepEqual(events, []);
	});
});

describe("T12 / 4.3: extractTarGzToDir onBeforeExtract and ENOSPC", () => {
	function buildArchive(dir: string): string {
		const archive = path.join(dir, "archive.tar.gz");
		writeTarGzFile(archive, [
			{ path: "a/one.txt", bytes: Buffer.from("abc") },
			{ path: "a/two.bin", bytes: Buffer.alloc(1024, 7) },
		]);
		return archive;
	}

	it("reports exact totals before the destination directory is created", async () => {
		const dir = makeTempDir("lh-t12-extract-summary-");
		const archive = buildArchive(dir);
		const dest = path.join(dir, "dest");
		const summaries: Array<{ totalBytes: number; entryCount: number }> = [];
		let destExistedInCallback: boolean | undefined;

		await extractTarGzToDir(archive, dest, {
			onBeforeExtract: (summary) => {
				summaries.push(summary);
				destExistedInCallback = fs.existsSync(dest);
			},
		});

		assert.deepEqual(summaries, [{ totalBytes: 3 + 1024, entryCount: 2 }]);
		assert.equal(destExistedInCallback, false);
		assert.equal(fs.readFileSync(path.join(dest, "a", "one.txt"), "utf8"), "abc");
		assert.equal(fs.readFileSync(path.join(dest, "a", "two.bin")).length, 1024);
	});

	it("keeps an ENOSPC error from onBeforeExtract and leaves the destination untouched", async () => {
		const dir = makeTempDir("lh-t12-extract-preflight-enospc-");
		const archive = buildArchive(dir);
		const dest = path.join(dir, "dest");

		await assert.rejects(
			extractTarGzToDir(archive, dest, {
				onBeforeExtract: () => {
					throw fsError("ENOSPC", "injected before extract");
				},
			}),
			(err: NodeJS.ErrnoException) => err.code === "ENOSPC" && err.message === "injected before extract",
		);
		assert.equal(fs.existsSync(dest), false);
	});

	it("keeps an ENOSPC error from fs.writeSync and closes staged descriptors", async (t) => {
		const dir = makeTempDir("lh-t12-extract-write-enospc-");
		const archive = buildArchive(dir);
		const dest = path.join(dir, "dest");
		const opened = new Set<number>();
		const closed = new Set<number>();
		const realOpenSync = fs.openSync;
		const realCloseSync = fs.closeSync;

		const openMock = t.mock.method(fs, "openSync", ((...args: any[]) => {
			const fd = (realOpenSync as (...a: any[]) => number)(...args);
			opened.add(fd);
			return fd;
		}) as unknown as typeof fs.openSync);
		const writeMock = t.mock.method(fs, "writeSync", (() => {
			throw fsError("ENOSPC", "injected during extraction");
		}) as unknown as typeof fs.writeSync);
		const closeMock = t.mock.method(fs, "closeSync", ((fd: number) => {
			closed.add(fd);
			return (realCloseSync as (fd: number) => void)(fd);
		}) as unknown as typeof fs.closeSync);

		try {
			await assert.rejects(
				extractTarGzToDir(archive, dest),
				(err: NodeJS.ErrnoException) =>
					err.code === "ENOSPC" &&
					err.message === "injected during extraction" &&
					!err.message.includes("Invalid or oversized backup archive"),
			);
		} finally {
			openMock.mock.restore();
			writeMock.mock.restore();
			closeMock.mock.restore();
		}

		assert.ok(opened.size > 0);
		for (const fd of opened) assert.ok(closed.has(fd), `staged fd ${fd} was not closed`);
	});
});

describe("T12 / 4.3: iterateLibraryArchiveDiskEntries", () => {
	it("yields the catalog plus diskPath entries without file buffers and applies filters/checkSize", async () => {
		const dataDir = makeTempDir("lh-t12-library-export-");
		const { added, skipped } = await uploadToLibrary({
			dataDir,
			files: [
				{ relativePath: "notes.md", bytes: Buffer.from("hello library") },
				{ relativePath: "archive/search-index.json", bytes: Buffer.from('{"index":true}') },
			],
		});
		assert.equal(skipped.length, 0);
		assert.equal(added.length, 2);
		const notes = added.find((entry) => entry.relPath === "notes.md");
		assert.ok(notes);

		const sizes: number[] = [];
		const iterator = iterateLibraryArchiveDiskEntries(dataDir, false, true, (size) => sizes.push(size));
		const first = iterator.next();
		assert.equal(first.done, false);
		const catalogEntry = first.value as Extract<LibraryArchiveDiskEntry, { bytes: Buffer }>;
		assert.ok("bytes" in catalogEntry);
		assert.equal(catalogEntry.path, LIBRARY_ARCHIVE_CATALOG);
		const catalog = JSON.parse(catalogEntry.bytes.toString("utf8")) as { entries: LibraryEntry[] };
		assert.deepEqual(
			catalog.entries.filter((entry) => entry.kind === "file").map((entry) => entry.relPath),
			["notes.md"],
		);
		assert.equal(sizes.length, 1);
		assert.equal(sizes[0], Buffer.byteLength("hello library"));

		const second = iterator.next();
		assert.equal(second.done, false);
		const diskEntry = second.value as Extract<LibraryArchiveDiskEntry, { diskPath: string }>;
		assert.ok("diskPath" in diskEntry);
		assert.equal("bytes" in diskEntry, false);
		assert.equal(diskEntry.path, `library/files/${notes.id}`);
		assert.equal(diskEntry.relPath, "notes.md");
		assert.equal(diskEntry.size, Buffer.byteLength("hello library"));
		assert.equal(diskEntry.expectedSha256, sha256Hex("hello library"));
		assert.equal(fs.readFileSync(diskEntry.diskPath, "utf8"), "hello library");
		assert.equal(iterator.next().done, true);
	});

	it("rejects a file that disappeared or changed size mid-iteration", async () => {
		const dataDir = makeTempDir("lh-t12-library-changed-");
		await uploadToLibrary({ dataDir, files: [{ relativePath: "notes.md", bytes: Buffer.from("content") }] });
		const notesPath = path.join(libraryFilesDir(dataDir), "notes.md");

		const missing = iterateLibraryArchiveDiskEntries(dataDir);
		assert.equal(missing.next().done, false);
		fs.rmSync(notesPath);
		assert.throws(() => missing.next(), /Study Library file changed during backup/);

		await uploadToLibrary({ dataDir, files: [{ relativePath: "notes.md", bytes: Buffer.from("content") }] });
		const grown = iterateLibraryArchiveDiskEntries(dataDir);
		assert.equal(grown.next().done, false);
		fs.appendFileSync(notesPath, "more");
		assert.throws(() => grown.next(), /Study Library file changed during backup/);
	});
});

describe("T12 / 4.3: inspectLibraryFileSync via reconcile and planLibraryRestore", () => {
	function createLibraryFixture(): { dataDir: string; pdf: Buffer; png: Buffer; text: Buffer; docx: Buffer } {
		const dataDir = makeTempDir("lh-t12-inspect-");
		const filesRoot = libraryFilesDir(dataDir);
		fs.mkdirSync(filesRoot, { recursive: true });
		const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(150_000, 0x41)]);
		const png = Buffer.concat([PNG_1X1, Buffer.alloc(120_000, 0x42)]);
		const text = Buffer.from("# Notes\nSome study text.\n");
		const docx = buildDocx();
		fs.writeFileSync(path.join(filesRoot, "book.pdf"), pdf);
		fs.writeFileSync(path.join(filesRoot, "image.png"), png);
		fs.writeFileSync(path.join(filesRoot, "notes.md"), text);
		fs.writeFileSync(path.join(filesRoot, "outline.docx"), docx);
		return { dataDir, pdf, png, text, docx };
	}

	function assertInspected(catalog: ReturnType<typeof reconcileLibraryCatalog>, relPath: string, mimeType: string, bytes: Buffer): void {
		const entry = catalog.entries.find((item) => item.relPath === relPath);
		assert.ok(entry, `${relPath} missing from catalog`);
		assert.equal(entry.mimeType, mimeType, relPath);
		assert.equal(entry.sizeBytes, bytes.length, relPath);
		assert.equal(entry.sha256, sha256Hex(bytes), relPath);
	}

	it("reconciles PDF, PNG, text and ZIP documents without full-file readFileSync", (t) => {
		const { dataDir, pdf, png, text, docx } = createLibraryFixture();
		const filesRoot = libraryFilesDir(dataDir);
		const realReadFileSync = fs.readFileSync;
		const readMock = t.mock.method(fs, "readFileSync", ((file: any, ...args: any[]) => {
			if (String(file).startsWith(filesRoot)) throw new Error(`unexpected full-file read: ${String(file)}`);
			return (realReadFileSync as (...a: any[]) => unknown)(file, ...args);
		}) as unknown as typeof fs.readFileSync);

		let catalog: ReturnType<typeof reconcileLibraryCatalog>;
		try {
			catalog = reconcileLibraryCatalog(dataDir, true);
		} finally {
			readMock.mock.restore();
		}

		assertInspected(catalog, "book.pdf", "application/pdf", pdf);
		assertInspected(catalog, "image.png", "image/png", png);
		assertInspected(catalog, "notes.md", "text/markdown", text);
		assertInspected(catalog, "outline.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", docx);
	});

	it("validates streamed restore sources and rejects manipulated hash, size and MIME metadata", () => {
		const { dataDir } = createLibraryFixture();
		const catalog = reconcileLibraryCatalog(dataDir, true);
		const filesRoot = libraryFilesDir(dataDir);
		const baseArchive = new Map<string, Buffer | string>();
		baseArchive.set(LIBRARY_ARCHIVE_CATALOG, Buffer.from(JSON.stringify(catalog)));
		for (const entry of catalog.entries) {
			if (entry.kind !== "file") continue;
			baseArchive.set(`library/files/${entry.id}`, path.join(filesRoot, entry.relPath));
		}

		const plan = planLibraryRestore(baseArchive, dataDir, "replace");
		assert.ok(plan);
		assert.equal(plan!.catalog.entries.filter((entry) => entry.kind === "file").length, 4);
		for (const entry of plan!.catalog.entries) {
			if (entry.kind === "file") assert.equal(typeof plan!.files.get(entry.id), "string");
		}

		const mutate = (relPath: string, patch: (entry: LibraryEntry) => void): Map<string, Buffer | string> => {
			const cloned = JSON.parse(JSON.stringify(catalog)) as typeof catalog;
			const target = cloned.entries.find((entry) => entry.relPath === relPath);
			assert.ok(target);
			patch(target);
			const archive = new Map(baseArchive);
			archive.set(LIBRARY_ARCHIVE_CATALOG, Buffer.from(JSON.stringify(cloned)));
			return archive;
		};

		assert.throws(
			() => planLibraryRestore(mutate("book.pdf", (entry) => { entry.sha256 = "0".repeat(64); }), dataDir, "replace"),
			/Invalid Study Library file in archive/,
		);
		assert.throws(
			() => planLibraryRestore(mutate("image.png", (entry) => { entry.sizeBytes = 1; }), dataDir, "replace"),
			/Invalid Study Library file in archive/,
		);
		assert.throws(
			() => planLibraryRestore(mutate("outline.docx", (entry) => {
				entry.mimeType = "image/png";
				entry.attachmentKind = "image";
			}), dataDir, "replace"),
			/Invalid Study Library file in archive/,
		);
	});
});
