/**
 * Disk persistence for the per-page study index, so a restart does not
 * re-convert every course PDF. Entries hold ONLY extracted page text and two
 * flags, keyed by the file's content sha256 and the converter version: never
 * file names, grants or the mapping to a goal. They live under
 * `<data dir>/library/cache/study-index/`, a derived path that backups skip.
 *
 * Reads validate everything and ignore stale, foreign or corrupt files.
 * Writes are atomic and best-effort: a failure leaves the in-memory result.
 */

import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { assertProfilePathWritable } from "../store/sqlite/profile-lock.ts";

/** Bump whenever extraction output changes (page Markdown converter, page caps, flags). */
export const STUDY_INDEX_CONVERTER_VERSION = 2;
/** A single entry larger than this is not persisted (it still serves from memory). */
export const STUDY_INDEX_MAX_ENTRY_BYTES = 4 * 1024 * 1024;
/** Total bounds for the directory; the least recently used entries are pruned beyond them. */
export const STUDY_INDEX_MAX_TOTAL_BYTES = 256 * 1024 * 1024;
export const STUDY_INDEX_MAX_ENTRIES = 4000;

/**
 * One indexed unit: a PDF page, or a section of a Markdown/text document (numbered like pages, with its
 * heading path and anchor so plans and tools can name it).
 */
export type StudyIndexPage = { number?: number; text: string; heading?: string; anchor?: string };
export type StudyIndexExtraction = { pages: StudyIndexPage[]; visual: boolean; limited: boolean };

type Entry = StudyIndexExtraction & { version: number; hash: string };

const HASH_RE = /^[a-f0-9]{64}$/;
let writes = 0;

export function studyIndexCacheDir(dataDir: string) {
	return path.join(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ dataDir), "library", "cache", "study-index");
}

function entryPath(dataDir: string, hash: string) {
	return path.join(/* turbopackIgnore: true */ studyIndexCacheDir(dataDir), `${hash}.json`);
}

function validPage(page: unknown): page is StudyIndexPage {
	if (!page || typeof page !== "object") return false;
	const p = page as Record<string, unknown>;
	return typeof p.text === "string" && (p.number === undefined || (Number.isInteger(p.number) && (p.number as number) > 0)) &&
		(p.heading === undefined || typeof p.heading === "string") && (p.anchor === undefined || typeof p.anchor === "string");
}

export function readPersistedExtraction(dataDir: string, hash: string): StudyIndexExtraction | null {
	if (!HASH_RE.test(hash)) return null;
	try {
		const file = entryPath(dataDir, hash);
		const stat = fs.statSync(file);
		if (!stat.isFile() || stat.size > STUDY_INDEX_MAX_ENTRY_BYTES) return null;
		const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Entry> | null;
		if (!parsed || parsed.version !== STUDY_INDEX_CONVERTER_VERSION || parsed.hash !== hash) return null;
		if (typeof parsed.visual !== "boolean" || typeof parsed.limited !== "boolean") return null;
		if (!Array.isArray(parsed.pages) || !parsed.pages.every(validPage)) return null;
		return {
			pages: parsed.pages.map(p => ({ ...(p.number === undefined ? {} : { number: p.number }), text: p.text,
				...(p.heading === undefined ? {} : { heading: p.heading }), ...(p.anchor === undefined ? {} : { anchor: p.anchor }) })),
			visual: parsed.visual,
			limited: parsed.limited,
		};
	} catch {
		return null;
	}
}

export function persistExtraction(dataDir: string, hash: string, data: StudyIndexExtraction): boolean {
	if (!HASH_RE.test(hash)) return false;
	try {
		const entry: Entry = { version: STUDY_INDEX_CONVERTER_VERSION, hash, ...data };
		const text = JSON.stringify(entry);
		if (Buffer.byteLength(text) > STUDY_INDEX_MAX_ENTRY_BYTES) return false;
		const dir = studyIndexCacheDir(dataDir);
		fs.mkdirSync(dir, { recursive: true });
		writeFileAtomicSync(entryPath(dataDir, hash), text, { allowInPlaceFallback: true });
		// Listing the directory is not free: check the bounds on the first write and then periodically.
		if (writes++ % 32 === 0) pruneStudyIndexCache(dataDir);
		return true;
	} catch {
		return false; // Best effort: the profile may be read-only, draining or full.
	}
}

/** Keep the directory within its bounds, dropping the oldest written entries and stray temp files. */
export function pruneStudyIndexCache(dataDir: string, limits = { bytes: STUDY_INDEX_MAX_TOTAL_BYTES, entries: STUDY_INDEX_MAX_ENTRIES }) {
	const dir = studyIndexCacheDir(dataDir);
	let names: string[];
	try {
		assertProfilePathWritable(dir);
		names = fs.readdirSync(dir);
	} catch { return; }
	const entries: { file: string; size: number; at: number }[] = [];
	for (const name of names) {
		const file = path.join(/* turbopackIgnore: true */ dir, name);
		try {
			const stat = fs.statSync(file);
			if (!stat.isFile()) continue;
			if (!/^[a-f0-9]{64}\.json$/.test(name)) {
				// Leftover temp files from a crash older than a minute.
				if (Date.now() - stat.mtimeMs > 60_000) fs.rmSync(file, { force: true });
				continue;
			}
			entries.push({ file, size: stat.size, at: stat.mtimeMs });
		} catch { /* raced with another prune */ }
	}
	let total = entries.reduce((n, e) => n + e.size, 0);
	if (total <= limits.bytes && entries.length <= limits.entries) return;
	entries.sort((a, b) => a.at - b.at);
	let count = entries.length;
	for (const e of entries) {
		if (total <= limits.bytes && count <= limits.entries) break;
		try { fs.rmSync(e.file, { force: true }); } catch { continue; }
		total -= e.size;
		count--;
	}
}
