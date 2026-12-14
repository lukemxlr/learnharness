/**
 * Detects superseded and near-duplicate course files from their names and
 * extracted text. Pure and browser-safe. It only MARKS documents (`obsolete`,
 * `nearDuplicate`): files are never removed, and the learner can override
 * the resulting worth.
 */

import { normalizeStudyText, type DocumentSummary, type ReadingKind } from "./study-planner.ts";

export type VersionInfo = {
	/** Folder + name with years, version numbers, copy suffixes and old/draft markers removed. */
	key: string;
	/** YYYYMMDD-ish ordering value from the newest year/date in the name (0 when none). */
	date: number;
	year?: number;
	version?: number;
	versionLabel?: string;
	/** "(1)", "copia", "copy of" … download or manual copies. */
	copy: boolean;
	/** Old/draft marker found in the name or folder ("old", "antiguo", "borrador", "draft" …). */
	marker?: string;
	/** "final", "definitivo", "nuevo", "updated" … */
	newer: boolean;
};

const OLD_MARKERS = ["old", "antiguo", "antigua", "antiguos", "antiguas", "viejo", "vieja", "obsoleto", "obsoleta", "borrador",
	"borradores", "draft", "drafts", "deprecated", "desactualizado", "outdated", "veraltet", "entwurf"];
const NEW_MARKERS = ["final", "definitivo", "definitiva", "nuevo", "nueva", "new", "updated", "actualizado", "actualizada", "latest", "neu"];
const OLD_RE = new RegExp(`\\b(${OLD_MARKERS.join("|")})\\b`);
// Past papers of different years are different papers, not versions: keep their years.
const keepsYears = (kind: ReadingKind) => kind === "exam" || kind === "solution";

export function versionInfo(path: string, kind: ReadingKind): VersionInfo {
	const parts = path.replace(/^library:\/\//, "").split("/");
	let base = parts.pop() ?? "";
	base = base.replace(/\.[A-Za-z0-9]{1,5}$/, "");
	let copy = false;
	const stripCopy = (re: RegExp) => { if (re.test(base)) { copy = true; base = base.replace(re, ""); } };
	stripCopy(/\s*\(\d{1,2}\)\s*$/);
	stripCopy(/[\s_-]+(?:-\s*)?(?:copia|copy|kopie)(?:[\s_-]*\(?\d{1,2}\)?)?\s*$/i);
	stripCopy(/^(?:copia de|copy of|kopie von)\s+/i);
	let name = normalizeStudyText(base);
	const folders = normalizeStudyText(parts.join(" "));
	const marker = name.match(OLD_RE)?.[1] ?? folders.match(OLD_RE)?.[1];
	// "Examen final" is the final exam, not the final version of a file.
	const newMarkers = keepsYears(kind) ? NEW_MARKERS.filter(m => m !== "final") : NEW_MARKERS;
	const newer = new RegExp(`\\b(${newMarkers.join("|")})\\b`).test(name);
	name = name.replace(new RegExp(`\\b(${OLD_MARKERS.join("|")}|${newMarkers.join("|")}|version anterior|previous version)\\b`, "g"), " ");
	let version: number | undefined;
	let versionLabel: string | undefined;
	name = name.replace(/\b(?:v|ver|version|rev|revision)\s?(\d{1,3})(?: (\d{1,2})\b)?/g, (all, major: string, minor?: string) => {
		const value = Number(major) + (minor ? Number(minor) / 100 : 0);
		if (version === undefined || value > version) { version = value; versionLabel = all.replace(/ /g, minor ? "." : ""); }
		return " ";
	});
	let date = 0;
	let year: number | undefined;
	const consider = (y: number, m = 0, d = 0) => {
		const value = y * 10000 + m * 100 + d;
		if (value > date) { date = value; year = y; }
	};
	const strip = !keepsYears(kind);
	// Full dates (2026 01 09), academic years (2019 20, 2019 2020) and plain years.
	name = name.replace(/\b((?:19|20)\d{2}) (\d{1,2}) (\d{1,2})\b/g, (all, y: string, m: string, d: string) => {
		consider(Number(y), Number(m), Number(d));
		return strip ? " " : all;
	});
	name = name.replace(/\b((?:19|20)\d{2})(?: ((?:19|20)?\d{2}))?\b/g, (all, y: string, next?: string) => {
		const first = Number(y);
		const second = next ? Number(next.length === 2 ? y.slice(0, 2) + next : next) : undefined;
		if (next && second !== first + 1) {
			consider(first);
			return strip ? " " + next : all;
		}
		consider(first);
		return strip ? " " : all;
	});
	const stem = name.replace(/\s+/g, " ").trim();
	const folderStem = folders.replace(OLD_RE, " ").replace(/\b(?:19|20)\d{2}(?: (?:19|20)?\d{2})?\b/g, " ").replace(/\s+/g, " ").trim();
	const ext = (path.match(/\.([A-Za-z0-9]{1,5})$/)?.[1] ?? "").toLowerCase();
	return { key: stem ? [kind, ext, folderStem, stem].join("|") : "", date, year, version, versionLabel, copy, marker, newer };
}

function compareVersions(a: VersionInfo, b: VersionInfo) {
	return (a.marker ? 0 : 1) - (b.marker ? 0 : 1) ||
		a.date - b.date ||
		(a.version ?? 0) - (b.version ?? 0) ||
		Number(a.newer) - Number(b.newer) ||
		(a.copy ? 0 : 1) - (b.copy ? 0 : 1);
}

function whyOlder(old: VersionInfo, current: VersionInfo) {
	if (old.marker && !current.marker) return `Marked "${old.marker}"`;
	if (old.date !== current.date && old.year && current.year && old.year !== current.year) return `Older year (${old.year} vs ${current.year})`;
	if (old.date !== current.date) return "Older date in the file name";
	if ((old.version ?? 0) !== (current.version ?? 0)) return `Older version (${old.versionLabel ?? "unnumbered"} vs ${current.versionLabel})`;
	if (current.newer && !old.newer) return "Superseded by the final version";
	return "Download copy";
}

/** Marks older versions within groups of files that share folder, kind, format and normalized name. */
export function markObsoleteVersions<T extends Pick<DocumentSummary, "path" | "kind" | "duplicate" | "obsolete">>(docs: T[]) {
	const groups = new Map<string, { doc: T; info: VersionInfo }[]>();
	for (const doc of docs) {
		if (doc.duplicate) continue;
		const info = versionInfo(doc.path, doc.kind);
		if (!info.key) {
			if (info.marker) doc.obsolete = { reason: `Marked "${info.marker}"` };
			continue;
		}
		groups.set(info.key, [...groups.get(info.key) ?? [], { doc, info }]);
	}
	for (const group of groups.values()) {
		if (group.length < 2) {
			const only = group[0]!;
			if (only.info.marker) only.doc.obsolete = { reason: `Marked "${only.info.marker}"` };
			continue;
		}
		group.sort((a, b) => compareVersions(b.info, a.info));
		const current = group[0]!;
		for (const entry of group.slice(1)) {
			// Two files with nothing to tell them apart are left alone: neither is known to be older.
			if (compareVersions(current.info, entry.info) === 0) continue;
			entry.doc.obsolete = { reason: whyOlder(entry.info, current.info), by: current.doc.path };
		}
		if (current.info.marker) current.doc.obsolete = { reason: `Marked "${current.info.marker}"` };
	}
	return docs;
}

type TextDoc = Pick<DocumentSummary, "path" | "duplicate" | "obsolete" | "nearDuplicate" | "duplicateOf"> & {
	pages: { text: string }[];
};

const MIN_TEXT = 200;
const MIN_PAGE = 80;

/**
 * Marks files whose extracted text is the same as another file's after normalization
 * (re-exports, re-scans with OCR, renamed copies) or whose substantial pages are all
 * contained in a larger file (a chapter extract of a full set of notes).
 */
export function markNearDuplicates<T extends TextDoc>(docs: T[]) {
	const candidates = docs.filter(d => !d.duplicate && d.pages.length);
	const norm = new Map<T, string[]>();
	for (const d of candidates) norm.set(d, d.pages.map(p => normalizeStudyText(p.text)));
	// Retain the current version when one of the copies is obsolete.
	const ordered = [...candidates].sort((a, b) => Number(!!a.obsolete) - Number(!!b.obsolete));
	const byText = new Map<string, T>();
	for (const d of ordered) {
		const text = norm.get(d)!.join(" ");
		if (text.length < MIN_TEXT) continue;
		const original = byText.get(text);
		if (original) {
			d.nearDuplicate = true;
			d.duplicateOf = original.path;
		} else byText.set(text, d);
	}
	const pageOwners = new Map<string, Set<T>>();
	for (const d of ordered) {
		if (d.nearDuplicate) continue;
		for (const page of norm.get(d)!) {
			if (page.length < MIN_PAGE) continue;
			pageOwners.set(page, (pageOwners.get(page) ?? new Set()).add(d));
		}
	}
	for (const d of ordered) {
		if (d.nearDuplicate) continue;
		const pages = [...new Set(norm.get(d)!.filter(p => p.length >= MIN_PAGE))];
		if (pages.length < 3) continue;
		const hits = new Map<T, number>();
		for (const page of pages) for (const other of pageOwners.get(page) ?? []) {
			if (other !== d) hits.set(other, (hits.get(other) ?? 0) + 1);
		}
		for (const [other, count] of hits) {
			const otherPages = new Set(norm.get(other)!.filter(p => p.length >= MIN_PAGE)).size;
			if (!other.nearDuplicate && count >= Math.ceil(pages.length * 0.9) && otherPages > pages.length) {
				d.nearDuplicate = true;
				d.duplicateOf = other.path;
				break;
			}
		}
	}
	return docs;
}
