import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import zlib from "node:zlib";
import { after, describe, it } from "node:test";
import {
	canonicalBundlePathKey,
	isValidBundleRelativePath,
	parseMigrationBundleManifest,
} from "../src/core/contracts/migration.ts";
import { extractTarGzToDir, packTarGz, unpackTarGz } from "../src/server/backup-archive.ts";

// Isolate LH_DATA_DIR BEFORE dynamic store imports so real profiles are never touched.
const BOOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-m0-audit-4-2-boot-"));
process.env.LH_DATA_DIR = BOOT_DATA_DIR;

const { closeAllAppDbs, closeAppDb } = await import("../src/store/sqlite/db.ts");
const { restoreFromArchiveSourceV2Async } = await import("../src/server/backups-v2.ts");

const createdDirs: string[] = [BOOT_DATA_DIR];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	createdDirs.push(dir);
	return dir;
}

function sha256Hex(bytes: Buffer | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

after(() => {
	closeAllAppDbs();
	for (const dir of createdDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

/** Minimal independent ustar writer so tests can craft archives the fixed packer would refuse. */
function rawTarHeader(name: string, size: number): Buffer {
	const header = Buffer.alloc(512, 0);
	header.write(name.slice(0, 100), 0, 100, "utf8");
	header.write("0000644\0", 100, 8, "ascii");
	header.write("0000000\0", 108, 8, "ascii");
	header.write("0000000\0", 116, 8, "ascii");
	header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
	header.write("00000000000\0", 136, 12, "ascii");
	header.fill(0x20, 148, 156);
	header.write("0", 156, 1, "ascii");
	header.write("ustar\0", 257, 6, "ascii");
	header.write("00", 263, 2, "ascii");
	let checksum = 0;
	for (const byte of header) checksum += byte;
	header.write(checksum.toString(8).padStart(6, "0"), 148, 6, "ascii");
	header[154] = 0;
	header[155] = 0x20;
	return header;
}

function buildRawTarGz(entries: ReadonlyArray<{ path: string; bytes: Buffer }>): Buffer {
	const parts: Buffer[] = [];
	for (const entry of entries) {
		parts.push(rawTarHeader(entry.path, entry.bytes.length));
		parts.push(entry.bytes);
		const remainder = entry.bytes.length % 512;
		if (remainder > 0) parts.push(Buffer.alloc(512 - remainder, 0));
	}
	parts.push(Buffer.alloc(1024, 0));
	return zlib.gzipSync(Buffer.concat(parts));
}

function manifestWithChecksums(fileChecksums: Record<string, string>): Record<string, unknown> {
	return {
		formatVersion: 1,
		exportedAt: new Date().toISOString(),
		sourceOs: "linux",
		counts: {
			chats: 0,
			attachments: 0,
			skippedOrphans: 0,
			graphNodes: 0,
			graphChains: 0,
			graphSessions: 0,
			graphCoverage: 0,
			graphSources: 0,
			jobs: 0,
			prompts: 0,
			themes: 0,
		},
		legacyLedgers: [],
		attachments: [],
		fileChecksums,
		diagnostics: [],
	};
}

function snapshotTree(dir: string): Map<string, string> {
	const out = new Map<string, string>();
	const walk = (absDir: string, relPrefix: string): void => {
		if (!fs.existsSync(absDir)) return;
		for (const dirent of fs.readdirSync(absDir, { withFileTypes: true })) {
			const rel = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
			const abs = path.join(absDir, dirent.name);
			if (dirent.isDirectory()) walk(abs, rel);
			else if (dirent.isFile()) out.set(rel, sha256Hex(fs.readFileSync(abs)));
		}
	};
	walk(dir, "");
	return out;
}

describe("M0 Audit 4.2: TAR path validation against Windows case-folding, aliases & reserved names", () => {
	it("rejects reserved console devices before TAR extraction creates files", async () => {
		for (const name of ["CONIN$", "conout$", "CONIN$.txt", "CONOUT$.json"]) {
			const rel = `prompts/${name}`;
			assert.equal(isValidBundleRelativePath(rel), false, rel);
			assert.throws(() => packTarGz([{ path: rel, bytes: Buffer.from("x") }]));
			const archive = buildRawTarGz([{ path: rel, bytes: Buffer.from("x") }]);
			assert.throws(() => unpackTarGz(archive));
			const stage = makeTempDir("lh-console-device-");
			await assert.rejects(() => extractTarGzToDir(archive, stage));
			assert.deepEqual(fs.readdirSync(stage), []);
		}
	});

	it("rejects Windows-reserved device names in any segment, exact and with extensions", () => {
		const reserved = [
			"CON",
			"con",
			"PRN",
			"AUX",
			"NUL",
			"nul",
			"COM1",
			"COM9",
			"LPT1",
			"LPT9",
			"CON.txt",
			"nul.json",
			"COM1.json",
			"AUX.tar.gz",
			"dir/AUX/file.txt",
			"prompts/LPT9.md",
		];
		for (const reservedPath of reserved) {
			assert.equal(isValidBundleRelativePath(reservedPath), false, `${reservedPath} must be rejected`);
		}
		const allowed = [
			"prompts/Note.md",
			"dir/console.md",
			"dir/com10.txt",
			"dir/auxiliary/file.md",
			"dir/nulify.md",
			"dir/lpt0.md",
		];
		for (const allowedPath of allowed) {
			assert.equal(isValidBundleRelativePath(allowedPath), true, `${allowedPath} must stay valid`);
		}
	});

	it("rejects segments with trailing dot/space and Windows alias characters", () => {
		const invalid = [
			"prompts/note.md.",
			"prompts/note.md ",
			"dir./file.md",
			"dir /file.md",
			"prompts/file:stream",
			"prompts/a<b",
			"prompts/a>b",
			'prompts/a"b',
			"prompts/a|b",
			"prompts/a?b",
			"prompts/a*b",
		];
		for (const candidate of invalid) {
			assert.equal(isValidBundleRelativePath(candidate), false, `${candidate} must be rejected`);
		}
	});

	it("canonicalBundlePathKey folds Unicode to NFC and lowercases for duplicates", () => {
		assert.equal(canonicalBundlePathKey("Prompts/Note.md"), canonicalBundlePathKey("prompts/note.md"));
		assert.equal(canonicalBundlePathKey("Cafe\u0301/X.md"), canonicalBundlePathKey("Caf\u00e9/x.md"));
	});

	it("parseMigrationBundleManifest rejects case-colliding fileChecksums keys", () => {
		const sha = sha256Hex(Buffer.from("prompt"));
		assert.throws(
			() =>
				parseMigrationBundleManifest(
					manifestWithChecksums({
						"prompts/Note.md": sha,
						"prompts/note.md": sha,
					}),
				),
			/duplicate|collision|case-folded/i,
		);
		assert.doesNotThrow(() =>
			parseMigrationBundleManifest(manifestWithChecksums({ "prompts/Note.md": sha, "prompts/Other.md": sha })),
		);
	});

	it("packTarGz rejects case-folded duplicates and file/directory prefix collisions", () => {
		assert.throws(
			() =>
				packTarGz([
					{ path: "prompts/Note.md", bytes: Buffer.from("a") },
					{ path: "prompts/note.md", bytes: Buffer.from("b") },
				]),
			/duplicate/i,
		);
		assert.throws(
			() =>
				packTarGz([
					{ path: "prompts/Note", bytes: Buffer.from("a") },
					{ path: "prompts/note/sub.md", bytes: Buffer.from("b") },
				]),
				/conflicting|duplicate/i,
		);
		assert.throws(
			() =>
				packTarGz([
					{ path: "prompts/note/sub.md", bytes: Buffer.from("b") },
					{ path: "prompts/Note", bytes: Buffer.from("a") },
				]),
			/conflicting|duplicate/i,
		);
		assert.throws(() => packTarGz([{ path: "prompts/CON.txt", bytes: Buffer.from("a") }]), /invalid archive entry path/i);
	});

	it("unpackTarGz rejects crafted archives with aliases, reserved names, trailing dot/space and conflicts", () => {
		const cases: Array<{ label: string; entries: Array<{ path: string; bytes: Buffer }>; pattern: RegExp }> = [
			{
				label: "case collision",
				entries: [
					{ path: "prompts/Note.md", bytes: Buffer.from("a") },
					{ path: "prompts/note.md", bytes: Buffer.from("b") },
				],
				pattern: /duplicate/i,
			},
			{
				label: "reserved CON.txt",
				entries: [{ path: "prompts/CON.txt", bytes: Buffer.from("a") }],
				pattern: /unsafe/i,
			},
			{
				label: "reserved nul",
				entries: [{ path: "prompts/nul", bytes: Buffer.from("a") }],
				pattern: /unsafe/i,
			},
			{
				label: "reserved COM1.json",
				entries: [{ path: "prompts/COM1.json", bytes: Buffer.from("a") }],
				pattern: /unsafe/i,
			},
			{
				label: "trailing dot",
				entries: [{ path: "prompts/note.md.", bytes: Buffer.from("a") }],
				pattern: /unsafe/i,
			},
			{
				label: "trailing space",
				entries: [{ path: "prompts/note.md ", bytes: Buffer.from("a") }],
				pattern: /unsafe/i,
			},
			{
				label: "ADS alias",
				entries: [{ path: "prompts/file:stream", bytes: Buffer.from("a") }],
				pattern: /unsafe/i,
			},
			{
				label: "file/dir case conflict",
				entries: [
					{ path: "prompts/Note", bytes: Buffer.from("a") },
					{ path: "prompts/note/sub.md", bytes: Buffer.from("b") },
				],
				pattern: /conflicting|duplicate/i,
			},
		];
		for (const testCase of cases) {
			assert.throws(
				() => unpackTarGz(buildRawTarGz(testCase.entries)),
				testCase.pattern,
				`unpackTarGz must reject ${testCase.label}`,
			);
		}
	});

	it("extractTarGzToDir rejects before creating staging files or directories", async () => {
		const cases: Array<{ label: string; entries: Array<{ path: string; bytes: Buffer }>; pattern: RegExp }> = [
			{
				label: "case collision",
				entries: [
					{ path: "prompts/Note.md", bytes: Buffer.from("a") },
					{ path: "prompts/note.md", bytes: Buffer.from("b") },
				],
				pattern: /duplicate/i,
			},
			{
				label: "file/dir case conflict",
				entries: [
					{ path: "prompts/Note", bytes: Buffer.from("a") },
					{ path: "prompts/note/sub.md", bytes: Buffer.from("b") },
				],
				pattern: /conflicting|duplicate/i,
			},
			{
				label: "reserved name",
				entries: [{ path: "prompts/COM1.json", bytes: Buffer.from("a") }],
				pattern: /unsafe/i,
			},
			{
				label: "trailing space",
				entries: [{ path: "prompts/note.md ", bytes: Buffer.from("a") }],
				pattern: /unsafe/i,
			},
			{
				label: "ADS alias",
				entries: [{ path: "prompts/file:stream", bytes: Buffer.from("a") }],
				pattern: /unsafe/i,
			},
		];
		for (const testCase of cases) {
			const destDir = makeTempDir(`lh-audit-4-2-extract-${testCase.label.replace(/\W+/g, "-")}-`);
			await assert.rejects(
				() => extractTarGzToDir(buildRawTarGz(testCase.entries), destDir),
				testCase.pattern,
				`extractTarGzToDir must reject ${testCase.label}`,
			);
			assert.deepEqual(
				fs.readdirSync(destDir),
				[],
				`${testCase.label}: staging must stay empty (no partial files/dirs)`,
			);
		}
	});

	it("Linux-export -> Windows-restore fixtures are rejected before activation with zero live mutation", async () => {
		const invalidPromptArchive = buildRawTarGz([
			{ path: "prompts/Note.md", bytes: Buffer.from("upper\n") },
			{ path: "prompts/note.md", bytes: Buffer.from("lower\n") },
		]);

		for (const mode of ["replace", "merge"] as const) {
			for (const dryRun of [true, false]) {
				const targetDir = makeTempDir(`lh-audit-4-2-restore-${mode}-${dryRun ? "dry" : "live"}-`);
				fs.mkdirSync(path.join(targetDir, "prompts"), { recursive: true });
				fs.writeFileSync(path.join(targetDir, "prompts", "keep.md"), "live-sentinel\n", "utf8");
				const before = snapshotTree(targetDir);

				await assert.rejects(
					() =>
						restoreFromArchiveSourceV2Async({
							source: invalidPromptArchive,
							targetDir,
							mode,
							dryRun,
							safetyReason: "pre-restore",
						}),
					/duplicate|conflicting|unsafe/i,
					`${mode} (dryRun=${dryRun}) must reject case-colliding Linux export`,
				);

				assert.deepEqual(snapshotTree(targetDir), before, `${mode} (dryRun=${dryRun}) must not mutate live files`);
				assert.equal(
					fs.readdirSync(targetDir).some((name) => name.startsWith(".restore-")),
					false,
					`${mode} (dryRun=${dryRun}) must not leave staging/rollback directories`,
				);
				closeAppDb(targetDir);
			}
		}
	});

	it("restore rejects case-colliding manifest.fileChecksums before activation", async () => {
		const safeBytes = Buffer.from("safe prompt\n");
		const archive = buildRawTarGz([
			{ path: "prompts/Safe.md", bytes: safeBytes },
			{
				path: "backup-manifest.json",
				bytes: Buffer.from(
					JSON.stringify(
						manifestWithChecksums({
							"prompts/Safe.md": sha256Hex(safeBytes),
							"prompts/safe.md": sha256Hex(safeBytes),
						}),
						null,
						"\t",
					),
					"utf8",
				),
			},
		]);

		const targetDir = makeTempDir("lh-audit-4-2-manifest-restore-");
		fs.mkdirSync(path.join(targetDir, "prompts"), { recursive: true });
		fs.writeFileSync(path.join(targetDir, "prompts", "keep.md"), "live-sentinel\n", "utf8");
		const before = snapshotTree(targetDir);

		await assert.rejects(
			() =>
				restoreFromArchiveSourceV2Async({
					source: archive,
					targetDir,
					mode: "replace",
					dryRun: false,
					safetyReason: "pre-restore",
				}),
			/duplicate|collision|case-folded/i,
		);

		assert.deepEqual(snapshotTree(targetDir), before, "rejected manifest must not mutate live files");
		assert.equal(fs.existsSync(path.join(targetDir, "prompts", "Safe.md")), false);
	});

	it("rejects superscript COM/LPT device names, uppercase-equivalent collisions, and unsafe explicit TAR directories", async () => {
		assert.equal(isValidBundleRelativePath("prompts/COM\u00b9.txt"), false);
		assert.equal(isValidBundleRelativePath("prompts/LPT\u00b2"), false);
		assert.equal(canonicalBundlePathKey("prompts/stra\u00dfe.md"), canonicalBundlePathKey("prompts/STRASSE.md"));

		// Explicit TAR directory entry (typeflag '5') colliding with a file
		const dirHeader = Buffer.alloc(512, 0);
		dirHeader.write("prompts/Note/", 0, 100, "utf8");
		dirHeader.write("0000755\0", 100, 8, "ascii");
		dirHeader.write("0000000\0", 108, 8, "ascii");
		dirHeader.write("0000000\0", 116, 8, "ascii");
		dirHeader.write("00000000000\0", 124, 12, "ascii");
		dirHeader.write("00000000000\0", 136, 12, "ascii");
		dirHeader.fill(0x20, 148, 156);
		dirHeader.write("5", 156, 1, "ascii");
		dirHeader.write("ustar\0", 257, 6, "ascii");
		dirHeader.write("00", 263, 2, "ascii");
		let chk = 0;
		for (let i = 0; i < 512; i++) chk += dirHeader[i]!;
		dirHeader.write(chk.toString(8).padStart(6, "0"), 148, 6, "ascii");
		dirHeader[154] = 0;
		dirHeader[155] = 0x20;

		const fileArchive = buildRawTarGz([{ path: "prompts/note", bytes: Buffer.from("x") }]);
		const rawTar = zlib.gunzipSync(fileArchive);
		const combinedGz = zlib.gzipSync(Buffer.concat([dirHeader, rawTar]));
		assert.throws(() => unpackTarGz(combinedGz), /Conflicting path/i);
		const stagingDir = makeTempDir("lh-audit-4-2-dir-conflict-");
		await assert.rejects(() => extractTarGzToDir(combinedGz, stagingDir), /Conflicting path/i);
		assert.deepEqual(fs.readdirSync(stagingDir), []);

		// Directory case-aliases across distinct filenames (prompts/Folder/a.md vs prompts/folder/b.md)
		assert.throws(
			() =>
				packTarGz([
					{ path: "prompts/Folder/a.md", bytes: Buffer.from("a") },
					{ path: "prompts/folder/b.md", bytes: Buffer.from("b") },
				]),
			/Duplicate archive entry path/i,
		);
		const dirAliasArchive = buildRawTarGz([
			{ path: "prompts/Folder/a.md", bytes: Buffer.from("a") },
			{ path: "prompts/folder/b.md", bytes: Buffer.from("b") },
		]);
		assert.throws(() => unpackTarGz(dirAliasArchive), /Duplicate path/i);
		const dirAliasStaging = makeTempDir("lh-audit-4-2-dir-alias-");
		await assert.rejects(() => extractTarGzToDir(dirAliasArchive, dirAliasStaging), /Duplicate path/i);
		assert.deepEqual(fs.readdirSync(dirAliasStaging), []);

		// Explicit root slash TAR directory entries ('/' and '///') must be rejected, while './' stays allowed
		const makeDirBlock = (name: string): Buffer => {
			const hdr = Buffer.alloc(512, 0);
			hdr.write(name, 0, 100, "utf8");
			hdr.write("0000755\0", 100, 8, "ascii");
			hdr.write("0000000\0", 108, 8, "ascii");
			hdr.write("0000000\0", 116, 8, "ascii");
			hdr.write("00000000000\0", 124, 12, "ascii");
			hdr.write("00000000000\0", 136, 12, "ascii");
			hdr.fill(0x20, 148, 156);
			hdr.write("5", 156, 1, "ascii");
			hdr.write("ustar\0", 257, 6, "ascii");
			hdr.write("00", 263, 2, "ascii");
			let c = 0;
			for (let i = 0; i < 512; i++) c += hdr[i]!;
			hdr.write(c.toString(8).padStart(6, "0"), 148, 6, "ascii");
			hdr[154] = 0;
			hdr[155] = 0x20;
			return hdr;
		};
		const okFileTar = zlib.gunzipSync(buildRawTarGz([{ path: "prompts/ok.md", bytes: Buffer.from("ok") }]));
		for (const badDir of ["/", "///"]) {
			const badGz = zlib.gzipSync(Buffer.concat([makeDirBlock(badDir), okFileTar]));
			assert.throws(() => unpackTarGz(badGz), /Unsafe path/i);
			const s = makeTempDir("lh-audit-4-2-slash-dir-");
			await assert.rejects(() => extractTarGzToDir(badGz, s), /Unsafe path/i);
			assert.deepEqual(fs.readdirSync(s), []);
		}
		const dotSlashGz = zlib.gzipSync(Buffer.concat([makeDirBlock("./"), okFileTar]));
		assert.equal(unpackTarGz(dotSlashGz).length, 1);
	});
});
