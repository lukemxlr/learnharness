/**
 * Profile Backup, Automated Safety Snapshots, Restore, and In-App Migration.
 *
 * Manages verified `.tar.gz` backups under `<LH_DATA_DIR>/.backups/` (never
 * containing secrets like `auth.json`, `user-auth.json*`, `*-credentials.json*`,
 * or `.env*`). Every restore or migration automatically creates a verified
 * pre-operation safety snapshot first so any unexpected failure can be rolled
 * back with a single click from Settings → General.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PATHS } from "../../config.ts";
import {
	BACKUP_ARCHIVE_FORMAT_VERSION,
	isValidBackupId,
	type BackupCounts,
	type BackupImportPreview,
	type BackupReason,
	type BackupRestoreMode,
	type BackupSnapshotMeta,
} from "../core/contracts/backups.ts";
import {
	MIGRATION_BUNDLE_FORMAT_VERSION,
	isValidBundleRelativePath,
	sanitizeFileAccessSettingsForPlatform,
	type MigrationBundleAttachmentEntry,
	type MigrationBundleManifest,
} from "../core/contracts/migration.ts";
import { isAttachmentSha256, parseAttachmentMetaRecord } from "../core/contracts/attachments.ts";
import { sanitizeUserSettings } from "../core/settings.ts";
import { renameRetryingSync, writeBytesAtomicSync, writeFileAtomicSync } from "../store/atomic-write.ts";
import { extractTarGzToDir, unpackTarGz, writeTarGzFile, type StagedTarEntryMeta, type TarEntry } from "./backup-archive.ts";
import { MANAGED_TOP_DIRS, MANAGED_TOP_FILES, RESTORE_TARGETS, recoverInterruptedBackupRestore, rollBackReplace } from "./backup-recovery.ts";
import { importProfile } from "./migration.ts";
import { applyLibraryRestore, enqueueLibraryWork, iterateLibraryArchive, inspectLibraryStorageStats, isLibraryArchivePath, LIBRARY_ARCHIVE_CATALOG, planLibraryRestore, resolveLibraryQuotaBytes } from "./library.ts";
import { hasAnyRunningTurn } from "./turn-liveness.ts";
import { hasAnyLiveJob } from "../agent/subagents/aborts.ts";
import { extractionStatuses } from "../agent/subagents/extraction.ts";
import { isMemoryCuratorRunning } from "./learner-memory.ts";
import { enqueueLearnerWork } from "../store/learner.ts";
import { enqueueGoalWork } from "../store/goals.ts";
import { enqueueExamSimWork } from "../store/exam-sim.ts";

export class BackupConflictError extends Error {
	readonly status = 409;
	constructor(message: string) {
		super(message);
		this.name = "BackupConflictError";
	}
}

let restoreInFlight = false;

/** Refuse destructive restore/import while turns, jobs, extractions, curator, or another restore are active. */
export function assertNoActiveWorkForRestore(): void {
	if (restoreInFlight) {
		throw new BackupConflictError("Another backup restore or import is already in progress.");
	}
	assertNoActiveLearningWork();
}

function assertNoActiveLearningWork(): void {
	if (hasAnyRunningTurn()) {
		throw new BackupConflictError("Cannot restore a backup while a study session is actively generating a reply. Wait for it to finish or stop it first.");
	}
	if (hasAnyLiveJob()) {
		throw new BackupConflictError("Cannot restore a backup while a background assistant job is running. Wait for it to finish or cancel it first.");
	}
	if (extractionStatuses().length > 0) {
		throw new BackupConflictError("Cannot restore a backup while knowledge graph extraction is running. Try again in a moment.");
	}
	if (isMemoryCuratorRunning()) {
		throw new BackupConflictError("Cannot restore a backup while the Learning Profile update is running. Try again in a moment.");
	}
}

function resolveDataDir(): string {
	return PATHS.data;
}

const BACKUPS_SUBDIR = ".backups";
const MAX_STORED_BACKUPS = 12;
const MAX_CORE_SNAPSHOT_BYTES = 256 * 1024 * 1024;
const MAX_SNAPSHOT_ENTRIES = 100_000 - 1; // one entry is reserved for the manifest
const MANIFEST_FILENAME = "backup-manifest.json";

interface BackupArchiveManifest {
	formatVersion: typeof BACKUP_ARCHIVE_FORMAT_VERSION;
	createdAt: string;
	sourceOs: string;
	reason: BackupReason;
	label?: string;
	counts: BackupCounts;
	fileChecksums: Record<string, string>;
	includesLibrary?: boolean;
}

function sha256Hex(bytes: Buffer | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function isSecretName(name: string): boolean {
	const lower = name.toLowerCase();
	if (lower.startsWith("auth.json")) return true;
	if (lower.startsWith("user-auth.json")) return true;
	if (lower.includes("-credentials.json")) return true;
	if (lower.startsWith(".env")) return true;
	return false;
}

function isAllowedDataRelativePath(relPath: string, canonicalExtractedAttachment = false): boolean {
	if (!isValidBundleRelativePath(relPath)) return false;
	const parts = relPath.split("/");
	if (parts.some((p) => isSecretName(p))) return false;
	if (parts.some((p) => {
		const lower = p.toLowerCase();
		return lower.startsWith("search.db") || lower.startsWith("library-search.db") ||
			lower === "fts.db" || lower.endsWith("-search.db") || lower.endsWith(".fts.db") ||
			lower.startsWith("search-index.");
	})) return false;
	if (relPath.toLowerCase().endsWith(".extracted.json") && !canonicalExtractedAttachment) return false;
	const top = parts[0]!;
	if (top === "library") return isLibraryArchivePath(relPath);
	if (top === BACKUPS_SUBDIR || top === "debug") return false;
	if (parts.length === 1) return MANAGED_TOP_FILES.has(top);
	return MANAGED_TOP_DIRS.has(top);
}

function isCanonicalExtractedAttachment(
	relPath: string,
	contentHash: () => string,
	readEntry: (relPath: string) => Buffer | undefined,
): boolean {
	if (!relPath.startsWith("attachments/") || !relPath.toLowerCase().endsWith(".extracted.json")) return false;
	const parts = relPath.split("/");
	if (parts.length !== 3 || !isAttachmentSha256(parts[1] ?? "")) return false;
	try {
		const bytes = readEntry(`attachments/${parts[1]}.meta.json`);
		if (!bytes) return false;
		const meta = parseAttachmentMetaRecord(JSON.parse(bytes.toString("utf8")));
		if (meta.id !== parts[1] || meta.filename !== parts[2]) return false;
	} catch {
		return false;
	}
	// Exclude derived caches before reading their bytes; original read failures must still propagate.
	return contentHash() === parts[1];
}

function emptyCounts(): BackupCounts {
	return {
		chats: 0,
		attachments: 0,
		graphNodes: 0,
		graphChains: 0,
		jobs: 0,
		prompts: 0,
		themes: 0,
		flashcards: 0,
		competencies: 0,
		evidenceEntries: 0,
		goals: 0,
		examSims: 0,
	};
}

function countJsonlLines(bytes: Buffer | undefined): number {
	if (!bytes) return 0;
	let count = 0;
	for (const line of bytes.toString("utf8").split(/\r?\n/)) {
		if (line.trim().length > 0) count++;
	}
	return count;
}

function parseUpdatedAtMs(value: unknown): number {
	if (typeof value !== "string" || !value) return -Infinity;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : -Infinity;
}

function mergeJsonArrayById(
	existingBytes: Buffer | null,
	incomingBytes: Buffer,
	unionArrayFields: readonly string[] = [],
): string | null {
	try {
		const existingRaw = existingBytes ? (JSON.parse(existingBytes.toString("utf8")) as unknown) : [];
		const incomingRaw = JSON.parse(incomingBytes.toString("utf8")) as unknown;
		if (!Array.isArray(incomingRaw)) return null;
		const byId = new Map<string, Record<string, unknown>>();
		for (const item of Array.isArray(existingRaw) ? existingRaw : []) {
			if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string") {
				byId.set((item as { id: string }).id, item as Record<string, unknown>);
			}
		}
		for (const item of incomingRaw) {
			if (!item || typeof item !== "object" || typeof (item as { id?: unknown }).id !== "string") continue;
			const rec = item as Record<string, unknown>;
			const id = rec.id as string;
			const prev = byId.get(id);
			if (!prev) {
				byId.set(id, rec);
				continue;
			}
			const incomingNewer = parseUpdatedAtMs(rec.updatedAt) > parseUpdatedAtMs(prev.updatedAt);
			const base: Record<string, unknown> = incomingNewer ? { ...prev, ...rec } : { ...rec, ...prev };
			for (const field of unionArrayFields) {
				const a = Array.isArray(prev[field]) ? (prev[field] as unknown[]) : [];
				const b = Array.isArray(rec[field]) ? (rec[field] as unknown[]) : [];
				const merged: unknown[] = [];
				const seen = new Set<string>();
				for (const v of [...a, ...b]) {
					const k = typeof v === "string" ? v : JSON.stringify(v);
					if (!seen.has(k)) {
						seen.add(k);
						merged.push(v);
					}
				}
				base[field] = merged;
			}
			byId.set(id, base);
		}
		return `${JSON.stringify([...byId.values()], null, "\t")}\n`;
	} catch {
		return null;
	}
}

const EXAM_STATUS_RANK: Record<string, number> = {
	draft: 0,
	in_progress: 1,
	submitted: 2,
	graded: 3,
};

function shouldIncomingRecordReplace(
	existingBytes: Buffer,
	incomingBytes: Buffer,
	preferHigherExamStatus = false,
): boolean {
	try {
		const existing = JSON.parse(existingBytes.toString("utf8")) as Record<string, unknown>;
		const incoming = JSON.parse(incomingBytes.toString("utf8")) as Record<string, unknown>;
		if (preferHigherExamStatus) {
			const exRank = EXAM_STATUS_RANK[String(existing.status ?? "")] ?? -1;
			const inRank = EXAM_STATUS_RANK[String(incoming.status ?? "")] ?? -1;
			if (inRank !== exRank) return inRank > exRank;
		}
		return parseUpdatedAtMs(incoming.updatedAt) > parseUpdatedAtMs(existing.updatedAt);
	} catch {
		return false;
	}
}

function invalidateActivityIndexFile(targetDir: string): void {
	try {
		fs.rmSync(/* turbopackIgnore: true */ path.join(targetDir, "activity-index.json"), { force: true });
	} catch {
		/* ignore */
	}
}

function countFlashcardsJson(bytes: Buffer | undefined): number {
	if (!bytes) return 0;
	try {
		const parsed = JSON.parse(bytes.toString("utf8")) as unknown;
		if (Array.isArray(parsed)) return parsed.length;
		if (parsed && typeof parsed === "object") {
			const rec = parsed as Record<string, unknown>;
			// Official Flashcards core-plugin v1 store: { version: 1, decks: [...], propositions: { [id]: { cues: [...] } } }
			if (rec.propositions && typeof rec.propositions === "object" && !Array.isArray(rec.propositions)) {
				let totalCues = 0;
				const props = Object.values(rec.propositions as Record<string, unknown>);
				for (const p of props) {
					if (p && typeof p === "object" && Array.isArray((p as Record<string, unknown>).cues)) {
						const cues = (p as { cues: Array<{ deleted?: boolean }> }).cues;
						totalCues += cues.filter((c) => c && !c.deleted).length;
					}
				}
				return totalCues > 0 ? totalCues : props.length;
			}
			if (Array.isArray(rec.cards)) return rec.cards.length;
			if (rec.cards && typeof rec.cards === "object") return Object.keys(rec.cards).length;
		}
	} catch {
		/* ignore malformed flashcards file */
	}
	return 0;
}

function backupCounter() {
	const counts = emptyCounts();
	counts.coreBytes = 0;
	const seenAttachmentIds = new Set<string>();
	function add(entry: TarEntry) {
		const p = entry.path;
		if (p === LIBRARY_ARCHIVE_CATALOG) {
			const catalog = JSON.parse(entry.bytes.toString("utf8"));
			if (!Array.isArray(catalog?.entries)) throw new Error("Invalid Study Library archive catalog.");
			counts.libraryFolders = catalog.entries.filter((item: { kind?: string } | null) => item?.kind === "folder").length;
			counts.libraryFiles ??= 0;
			counts.libraryBytes ??= 0;
			return;
		}
		if (p.startsWith("library/files/")) {
			counts.libraryFiles = (counts.libraryFiles ?? 0) + 1;
			counts.libraryBytes = (counts.libraryBytes ?? 0) + entry.bytes.length;
			return;
		}
		counts.coreBytes = (counts.coreBytes ?? 0) + entry.bytes.length;
		if (p.startsWith("chats/") && p.endsWith(".json")) counts.chats++;
		else if (p.startsWith("jobs/") && p.endsWith(".json")) counts.jobs++;
		else if (p.startsWith("prompts/") && p.endsWith(".md")) counts.prompts++;
		else if (p.startsWith("themes/") && p.endsWith(".json")) counts.themes++;
		else if (p === "graph/nodes.jsonl") counts.graphNodes = countJsonlLines(entry.bytes);
		else if (p === "graph/chains.jsonl") counts.graphChains = countJsonlLines(entry.bytes);
		else if (p === "core-plugin-data/flashcards/flashcards.json") counts.flashcards = countFlashcardsJson(entry.bytes);
		else if (p === "learner/evidence.jsonl") counts.evidenceEntries = countJsonlLines(entry.bytes);
		else if (p === "learner/competencies.json") {
			try {
				const parsed = JSON.parse(entry.bytes.toString("utf8")) as unknown;
				counts.competencies = Array.isArray(parsed) ? parsed.length : 0;
			} catch { /* ignore */ }
		}
		else if (p.startsWith("goals/") && p.endsWith(".json")) counts.goals = (counts.goals ?? 0) + 1;
		else if (p.startsWith("exams-sim/") && p.endsWith(".json")) counts.examSims = (counts.examSims ?? 0) + 1;
		else if (p.startsWith("attachments/")) {
			const parts = p.split("/");
			if (parts.length === 3 && isAttachmentSha256(parts[1]!)) {
				seenAttachmentIds.add(parts[1]!);
				counts.attachments = seenAttachmentIds.size;
			}
		}
	}
	return { counts, add };
}

function computeCountsFromEntries(entries: Iterable<TarEntry>): BackupCounts {
	const { counts, add } = backupCounter();
	for (const entry of entries) add(entry);
	return counts;
}

/** Collect all allowed managed files under `dataDir` strictly read-only, skipping symlinks & secrets. */
function* iterateManagedDataEntries(dataDir: string, forBackup = false): Generator<TarEntry> {
	const resolved = path.resolve(/* turbopackIgnore: true */ dataDir);
	if (!fs.existsSync(/* turbopackIgnore: true */ resolved)) return;
	const files: Array<{ path: string; absolutePath: string; size: number; mtimeMs: number }> = [];

	const walk = (absDir: string, relPrefix: string): void => {
		let dirents: fs.Dirent[];
		try {
			dirents = fs.readdirSync(/* turbopackIgnore: true */ absDir, { withFileTypes: true });
		} catch (error) {
			if (forBackup) throw error;
			return;
		}
		dirents.sort((a, b) => a.name.localeCompare(b.name));
		for (const d of dirents) {
			if (d.isSymbolicLink()) continue;
			if (isSecretName(d.name)) continue;
			const rel = relPrefix ? `${relPrefix}/${d.name}` : d.name;
			const abs = path.join(/* turbopackIgnore: true */ absDir, d.name);
			if (d.isDirectory()) {
				if (!relPrefix && !MANAGED_TOP_DIRS.has(d.name)) continue;
				walk(abs, rel);
			} else if (d.isFile()) {
				try {
					const stat = fs.lstatSync(/* turbopackIgnore: true */ abs);
					if (stat.isSymbolicLink() || !stat.isFile()) continue;
					if (!isAllowedDataRelativePath(rel)) {
						if (!isAllowedDataRelativePath(rel, true)) continue;
						const canonical = isCanonicalExtractedAttachment(rel, () => sha256Hex(fs.readFileSync(/* turbopackIgnore: true */ abs)), (metaRel) => {
							const metaPath = path.join(/* turbopackIgnore: true */ resolved, metaRel);
							if (!fs.lstatSync(/* turbopackIgnore: true */ metaPath).isFile()) return undefined;
							return fs.readFileSync(/* turbopackIgnore: true */ metaPath);
						});
						if (!canonical) continue;
					}
					files.push({ path: rel, absolutePath: abs, size: stat.size, mtimeMs: stat.mtimeMs });
				} catch (error) {
					if (forBackup) throw error;
					/* skip unreadable file */
				}
			}
		}
	};

	walk(resolved, "");
	if (forBackup && files.reduce((sum, file) => sum + file.size, 0) > MAX_CORE_SNAPSHOT_BYTES) {
		throw new Error("Backup exceeds the 256 MiB limit for profile data outside Study Library.");
	}
	for (const file of files) {
		try {
			const bytes = fs.readFileSync(/* turbopackIgnore: true */ file.absolutePath);
			if (forBackup && bytes.length !== file.size) throw new Error(`Profile file changed during backup: ${file.path}`);
			yield { path: file.path, bytes, mtimeMs: file.mtimeMs };
		} catch (error) {
			if (forBackup) throw error;
			/* skip unreadable file */
		}
	}
}

/** Fast read-only summary counts of a LearnHarness data directory. */
export function inspectDataDirCounts(dataDir: string = resolveDataDir()): BackupCounts {
	const entries = iterateManagedDataEntries(dataDir);
	return { ...computeCountsFromEntries(entries), ...inspectLibraryStorageStats(dataDir) };
}

function backupsDirFor(dataDir: string): string {
	return path.join(/* turbopackIgnore: true */ path.resolve(dataDir), BACKUPS_SUBDIR);
}

function makeBackupId(reason: BackupReason, now: Date): string {
	const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
	const suffix = randomBytes(3).toString("hex");
	return `${reason}_${stamp}_${suffix}`;
}

function pruneOldBackups(dir: string, keepId: string): void {
	const metas = listBackupSnapshotsInDir(dir);
	if (metas.length <= MAX_STORED_BACKUPS) return;
	// Prefer pruning oldest auto snapshots first, then oldest manual snapshots
	const sortedOldest = [...metas].reverse();
	const autoFirst = [
		...sortedOldest.filter((m) => m.reason !== "manual"),
		...sortedOldest.filter((m) => m.reason === "manual"),
	];
	let excess = metas.length - MAX_STORED_BACKUPS;
	for (const item of autoFirst) {
		if (excess <= 0) break;
		if (item.id === keepId) continue;
		try {
			fs.rmSync(/* turbopackIgnore: true */ path.join(dir, `${item.id}.tar.gz`), { force: true });
			fs.rmSync(/* turbopackIgnore: true */ path.join(dir, `${item.id}.meta.json`), { force: true });
			excess--;
		} catch {
			/* best-effort prune */
		}
	}
}

function listBackupSnapshotsInDir(dir: string): BackupSnapshotMeta[] {
	if (!fs.existsSync(/* turbopackIgnore: true */ dir)) return [];
	const items: BackupSnapshotMeta[] = [];
	let files: fs.Dirent[];
	try {
		files = fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true });
	} catch {
		return [];
	}
	for (const d of files) {
		if (!d.isFile() || !d.name.endsWith(".meta.json")) continue;
		const id = d.name.slice(0, -".meta.json".length);
		if (!isValidBackupId(id)) continue;
		const archivePath = path.join(/* turbopackIgnore: true */ dir, `${id}.tar.gz`);
		if (!fs.existsSync(/* turbopackIgnore: true */ archivePath)) continue;
		try {
			const parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ path.join(dir, d.name), "utf8")) as BackupSnapshotMeta;
			if (parsed && parsed.id === id && typeof parsed.createdAt === "string") {
				items.push(parsed);
			}
		} catch {
			/* ignore corrupt metadata */
		}
	}
	items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
	return items;
}

export function listBackupSnapshots(dataDir: string = resolveDataDir()): BackupSnapshotMeta[] {
	return listBackupSnapshotsInDir(backupsDirFor(dataDir));
}

export function createBackupSnapshot(options: {
	dataDir?: string;
	reason: BackupReason;
	label?: string;
	now?: Date;
	includeLibrary?: boolean;
}): BackupSnapshotMeta {
	const dataDir = options.dataDir ?? resolveDataDir();
	const now = options.now ?? new Date();
	const id = makeBackupId(options.reason, now);
	const includesLibrary = options.includeLibrary !== false;
	const { counts, add } = backupCounter();
	const fileChecksums: Record<string, string> = {};
	let fileCount = 0;
	const manifest: BackupArchiveManifest = {
		formatVersion: BACKUP_ARCHIVE_FORMAT_VERSION,
		createdAt: now.toISOString(),
		sourceOs: process.platform,
		reason: options.reason,
		...(options.label ? { label: options.label } : {}),
		counts,
		fileChecksums,
		includesLibrary,
	};
	function* profileEntries(): Generator<TarEntry> {
		yield* iterateManagedDataEntries(dataDir, true);
		if (includesLibrary) {
			for (const [file, bytes] of iterateLibraryArchive(dataDir, true, true, (size) => {
				if (size > resolveLibraryQuotaBytes()) throw new Error("Study Library exceeds its storage quota.");
			})) yield { path: file, bytes };
		}
	}
	function* archiveEntries(): Generator<TarEntry> {
		for (const entry of profileEntries()) {
			if (++fileCount > MAX_SNAPSHOT_ENTRIES) throw new Error("Backup exceeds the supported archive entry limit.");
			add(entry);
			fileChecksums[entry.path] = sha256Hex(entry.bytes);
			yield entry;
		}
		// Readers locate the manifest by name. Write it after computing the file checksums.
		yield {
			path: MANIFEST_FILENAME,
			bytes: Buffer.from(`${JSON.stringify(manifest, null, "\t")}\n`, "utf8"),
			mtimeMs: now.getTime(),
		};
	}
	const dir = backupsDirFor(dataDir);
	fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true, mode: 0o700 });

	const archivePath = path.join(/* turbopackIgnore: true */ dir, `${id}.tar.gz`);
	const metaPath = path.join(/* turbopackIgnore: true */ dir, `${id}.meta.json`);
	const tempPath = `${archivePath}.tmp-${randomUUID()}`;
	try {
		const sizeBytes = writeTarGzFile(tempPath, archiveEntries());
		const meta: BackupSnapshotMeta = {
			id, createdAt: manifest.createdAt, reason: options.reason,
			...(options.label ? { label: options.label } : {}),
			sizeBytes, counts, fileCount, includesLibrary,
		};
		renameRetryingSync(/* turbopackIgnore: true */ tempPath, /* turbopackIgnore: true */ archivePath, false);
		try {
			writeFileAtomicSync(metaPath, `${JSON.stringify(meta, null, "\t")}\n`, { mode: 0o600 });
		} catch (error) {
			fs.rmSync(/* turbopackIgnore: true */ archivePath, { force: true });
			throw error;
		}
		pruneOldBackups(dir, id);
		return meta;
	} finally {
		fs.rmSync(/* turbopackIgnore: true */ tempPath, { force: true });
	}
}

export function readBackupArchive(id: string, dataDir: string = resolveDataDir()): { meta: BackupSnapshotMeta; bytes: Buffer } | null {
	if (!isValidBackupId(id)) return null;
	const dir = backupsDirFor(dataDir);
	const archivePath = path.join(/* turbopackIgnore: true */ dir, `${id}.tar.gz`);
	const metaPath = path.join(/* turbopackIgnore: true */ dir, `${id}.meta.json`);
	if (!fs.existsSync(/* turbopackIgnore: true */ archivePath) || !fs.existsSync(/* turbopackIgnore: true */ metaPath)) {
		return null;
	}
	try {
		const meta = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ metaPath, "utf8")) as BackupSnapshotMeta;
		const bytes = fs.readFileSync(/* turbopackIgnore: true */ archivePath);
		return { meta, bytes };
	} catch {
		return null;
	}
}

export function deleteBackupSnapshot(id: string, dataDir: string = resolveDataDir()): boolean {
	if (!isValidBackupId(id)) return false;
	const dir = backupsDirFor(dataDir);
	const archivePath = path.join(/* turbopackIgnore: true */ dir, `${id}.tar.gz`);
	const metaPath = path.join(/* turbopackIgnore: true */ dir, `${id}.meta.json`);
	if (!fs.existsSync(/* turbopackIgnore: true */ archivePath) && !fs.existsSync(/* turbopackIgnore: true */ metaPath)) {
		return false;
	}
	fs.rmSync(/* turbopackIgnore: true */ archivePath, { force: true });
	fs.rmSync(/* turbopackIgnore: true */ metaPath, { force: true });
	return true;
}

function validateAndSplitArchiveEntries(rawEntries: readonly TarEntry[]): {
	dataEntries: TarEntry[];
	warnings: string[];
} {
	const warnings: string[] = [];
	let manifest: BackupArchiveManifest | null = null;
	const dataEntries: TarEntry[] = [];
	const byPath = new Map<string, TarEntry>();
	const rawByPath = new Map<string, TarEntry>();
	const allEntriesByPath = new Map(rawEntries.map((entry) => [entry.path, entry]));

	for (const entry of rawEntries) {
		if (entry.path === MANIFEST_FILENAME) {
			try {
				manifest = JSON.parse(entry.bytes.toString("utf8")) as BackupArchiveManifest;
			} catch {
				throw new Error("Backup archive has an unreadable backup-manifest.json.");
			}
			continue;
		}
		if (rawByPath.has(entry.path)) throw new Error(`Duplicate backup entry: ${entry.path}`);
		rawByPath.set(entry.path, entry);
		const canonical = !isAllowedDataRelativePath(entry.path) && isCanonicalExtractedAttachment(
			entry.path, () => sha256Hex(entry.bytes), (rel) => allEntriesByPath.get(rel)?.bytes,
		);
		if (!isAllowedDataRelativePath(entry.path, canonical)) {
			warnings.push(`Skipped disallowed entry: ${entry.path}`);
			continue;
		}
		dataEntries.push(entry);
		byPath.set(entry.path, entry);
	}

	if (manifest) {
		if (manifest.formatVersion !== BACKUP_ARCHIVE_FORMAT_VERSION) {
			throw new Error(`Unsupported backup archive format version: ${String(manifest.formatVersion)}`);
		}
		if (typeof manifest.includesLibrary === "boolean" && manifest.includesLibrary !== byPath.has(LIBRARY_ARCHIVE_CATALOG)) {
			throw new Error("Backup manifest and Study Library contents do not match.");
		}
		if (manifest.fileChecksums && typeof manifest.fileChecksums === "object") {
			for (const [relPath, expectedHash] of Object.entries(manifest.fileChecksums)) {
				// Verify historical excluded entries too, without restoring them.
				const found = rawByPath.get(relPath);
				if (!found) {
					throw new Error(`Backup archive integrity error: missing file ${relPath}`);
				}
				const actual = sha256Hex(found.bytes);
				if (actual !== expectedHash) {
					throw new Error(`Backup archive integrity error: checksum mismatch for ${relPath}`);
				}
			}
		}
	}

	return { dataEntries, warnings };
}

function mergeFlashcardsJson(existingBytes: Buffer | null, incomingBytes: Buffer): { mergedText: string; addedOrUpdated: number } {
	if (!existingBytes) {
		return {
			mergedText: incomingBytes.toString("utf8"),
			addedOrUpdated: countFlashcardsJson(incomingBytes),
		};
	}
	try {
		const existing = JSON.parse(existingBytes.toString("utf8")) as Record<string, unknown>;
		const incoming = JSON.parse(incomingBytes.toString("utf8")) as Record<string, unknown>;

		// Official Flashcards core-plugin v1 store: { version: 1, revision, settings, decks, propositions, reviews, batches, fileSources, creationReceipts }
		if (
			existing.version === 1 &&
			incoming.version === 1 &&
			existing.propositions &&
			typeof existing.propositions === "object" &&
			incoming.propositions &&
			typeof incoming.propositions === "object" &&
			Array.isArray(existing.decks) &&
			Array.isArray(incoming.decks)
		) {
			const mergedProps: Record<string, Record<string, unknown>> = {
				...(existing.propositions as Record<string, Record<string, unknown>>),
			};
			let addedOrUpdated = 0;
			const activeCueCount = (p: Record<string, unknown>): number =>
				Array.isArray(p.cues)
					? Math.max(1, (p.cues as Array<{ deleted?: boolean }>).filter((c) => c && !c.deleted).length)
					: 1;

			for (const [id, rawInc] of Object.entries(incoming.propositions as Record<string, Record<string, unknown>>)) {
				if (!rawInc || typeof rawInc !== "object") continue;
				const prev = mergedProps[id];
				if (!prev) {
					mergedProps[id] = rawInc;
					addedOrUpdated += activeCueCount(rawInc);
				} else {
					const prevVer = typeof prev.version === "number" ? prev.version : 0;
					const incVer = typeof rawInc.version === "number" ? rawInc.version : 0;
					const prevCues = Array.isArray(prev.cues) ? (prev.cues as Array<Record<string, unknown>>) : [];
					const incCues = Array.isArray(rawInc.cues) ? (rawInc.cues as Array<Record<string, unknown>>) : [];
					if (incVer > prevVer) {
						mergedProps[id] = rawInc;
						addedOrUpdated += activeCueCount(rawInc);
					} else {
						const prevCueIds = new Set(prevCues.map((c) => String(c.id ?? "")));
						const extraCues = incCues.filter((c) => !c.deleted && typeof c.id === "string" && !prevCueIds.has(c.id));
						if (extraCues.length > 0) {
							mergedProps[id] = {
								...prev,
								version: Math.max(prevVer, incVer) + 1,
								cues: [...prevCues, ...extraCues],
							};
							addedOrUpdated += extraCues.length;
						}
					}
				}
			}

			// Merge decks by id, unioning propositionIds
			const mergedDecks: Array<Record<string, unknown> & { propositionIds: string[] }> = (
				existing.decks as Array<Record<string, unknown>>
			).map((d) => ({
				...d,
				propositionIds: Array.isArray(d.propositionIds) ? [...(d.propositionIds as string[])] : [],
			}));
			const deckById = new Map<string, Record<string, unknown> & { propositionIds: string[] }>(
				mergedDecks.map((d) => [String(d.id ?? ""), d]),
			);
			for (const rawDeck of incoming.decks as Array<Record<string, unknown>>) {
				if (!rawDeck || typeof rawDeck !== "object" || typeof rawDeck.id !== "string") continue;
				const existingDeck = deckById.get(rawDeck.id);
				const incPropIds = Array.isArray(rawDeck.propositionIds) ? (rawDeck.propositionIds as string[]) : [];
				if (!existingDeck) {
					const copy = { ...rawDeck, propositionIds: [...incPropIds] };
					mergedDecks.push(copy);
					deckById.set(rawDeck.id, copy);
				} else {
					const seen = new Set(existingDeck.propositionIds);
					for (const pid of incPropIds) {
						if (!seen.has(pid)) {
							existingDeck.propositionIds.push(pid);
							seen.add(pid);
						}
					}
				}
			}

			// Merge reviews & batches deduplicating by id/timestamp key
			const reviewKey = (r: Record<string, unknown>) =>
				typeof r.id === "string" ? r.id : `${String(r.at ?? "")}:${String(r.propositionId ?? "")}:${String(r.cueId ?? "")}`;
			const existingReviews = Array.isArray(existing.reviews) ? (existing.reviews as Array<Record<string, unknown>>) : [];
			const incomingReviews = Array.isArray(incoming.reviews) ? (incoming.reviews as Array<Record<string, unknown>>) : [];
			const seenReviews = new Set(existingReviews.map(reviewKey));
			const mergedReviews = [...existingReviews];
			for (const r of incomingReviews) {
				if (!r || typeof r !== "object") continue;
				const key = reviewKey(r);
				if (!seenReviews.has(key)) {
					seenReviews.add(key);
					mergedReviews.push(r);
				}
			}

			const existingBatches = Array.isArray(existing.batches) ? (existing.batches as Array<Record<string, unknown>>) : [];
			const incomingBatches = Array.isArray(incoming.batches) ? (incoming.batches as Array<Record<string, unknown>>) : [];
			const seenBatches = new Set(existingBatches.map((b) => String(b.id ?? "")));
			const mergedBatches = [...existingBatches];
			for (const b of incomingBatches) {
				if (!b || typeof b !== "object" || typeof b.id !== "string") continue;
				if (!seenBatches.has(b.id)) {
					seenBatches.add(b.id);
					mergedBatches.push(b);
				}
			}

			const mergedFileSources = {
				...((incoming.fileSources && typeof incoming.fileSources === "object") ? (incoming.fileSources as Record<string, unknown>) : {}),
				...((existing.fileSources && typeof existing.fileSources === "object") ? (existing.fileSources as Record<string, unknown>) : {}),
			};
			const existingRev = typeof existing.revision === "number" ? existing.revision : 0;
			const incomingRev = typeof incoming.revision === "number" ? incoming.revision : 0;
			const merged = {
				...existing,
				revision: Math.max(existingRev, incomingRev) + (addedOrUpdated > 0 ? 1 : 0),
				decks: mergedDecks,
				propositions: mergedProps,
				reviews: mergedReviews,
				batches: mergedBatches,
				...(Object.keys(mergedFileSources).length > 0 ? { fileSources: mergedFileSources } : {}),
			};
			return { mergedText: JSON.stringify(merged), addedOrUpdated };
		}

		// Legacy / simple { cards: [...] } shape fallback
		if (Array.isArray(existing.cards) && Array.isArray(incoming.cards)) {
			const byId = new Map<string, Record<string, unknown>>();
			const order: string[] = [];
			for (const c of existing.cards) {
				if (c && typeof c === "object" && typeof (c as Record<string, unknown>).id === "string") {
					const id = (c as Record<string, unknown>).id as string;
					byId.set(id, c as Record<string, unknown>);
					order.push(id);
				}
			}
			let addedOrUpdated = 0;
			for (const c of incoming.cards) {
				if (!c || typeof c !== "object" || typeof (c as Record<string, unknown>).id !== "string") continue;
				const card = c as Record<string, unknown>;
				const id = card.id as string;
				const prev = byId.get(id);
				if (!prev) {
					byId.set(id, card);
					order.push(id);
					addedOrUpdated++;
				} else {
					const prevAt = Date.parse(String(prev.updatedAt ?? prev.lastReviewedAt ?? prev.createdAt ?? ""));
					const nextAt = Date.parse(String(card.updatedAt ?? card.lastReviewedAt ?? card.createdAt ?? ""));
					if (Number.isFinite(nextAt) && (!Number.isFinite(prevAt) || nextAt > prevAt)) {
						byId.set(id, card);
						addedOrUpdated++;
					}
				}
			}
			const merged = { ...existing, cards: order.map((id) => byId.get(id)!) };
			return { mergedText: `${JSON.stringify(merged, null, "\t")}\n`, addedOrUpdated };
		}
	} catch {
		/* fall through */
	}
	return { mergedText: existingBytes.toString("utf8"), addedOrUpdated: 0 };
}

function writeTempMigrationBundle(dataEntries: readonly TarEntry[], nowIso: string): string {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-backup-merge-"));
	const fileChecksums: Record<string, string> = {};
	const attachments: MigrationBundleAttachmentEntry[] = [];
	const byPath = new Map<string, TarEntry>();
	for (const entry of dataEntries) byPath.set(entry.path, entry);

	for (const entry of dataEntries) {
		// core-plugin-data, plugins-state, and M1–M5 dirs are merged separately alongside importProfile
		if (
			entry.path.startsWith("core-plugin-data/") ||
			entry.path === "plugins-state.json" ||
			entry.path.startsWith("learner/") ||
			entry.path.startsWith("goals/") ||
			entry.path.startsWith("exams-sim/")
		) continue;
		const dest = path.join(/* turbopackIgnore: true */ tmpDir, ...entry.path.split("/"));
		fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dest), { recursive: true });
		fs.writeFileSync(/* turbopackIgnore: true */ dest, entry.bytes);
		fileChecksums[entry.path] = sha256Hex(entry.bytes);

		if (entry.path.startsWith("attachments/") && entry.path.endsWith(".meta.json")) {
			const id = entry.path.slice("attachments/".length, -".meta.json".length);
			if (!isAttachmentSha256(id)) continue;
			try {
				const meta = parseAttachmentMetaRecord(JSON.parse(entry.bytes.toString("utf8")));
				const binRel = `attachments/${id}/${meta.filename}`;
				if (byPath.has(binRel)) {
					attachments.push({
						id: meta.id,
						filename: meta.filename,
						mimeType: meta.mimeType,
						sizeBytes: meta.sizeBytes,
						createdAt: meta.createdAt,
						bundlePath: binRel,
						metaBundlePath: entry.path,
						origins: [],
					});
				}
			} catch {
				/* ignore malformed attachment meta */
			}
		}
	}

	const counts = computeCountsFromEntries(dataEntries);
	const manifest: MigrationBundleManifest = {
		formatVersion: MIGRATION_BUNDLE_FORMAT_VERSION,
		exportedAt: nowIso,
		sourceOs: process.platform,
		counts: {
			chats: counts.chats,
			attachments: attachments.length,
			skippedOrphans: 0,
			graphNodes: counts.graphNodes,
			graphChains: counts.graphChains,
			graphSessions: 0,
			graphCoverage: 0,
			graphSources: 0,
			jobs: counts.jobs,
			prompts: counts.prompts,
			themes: counts.themes,
		},
		legacyLedgers: [],
		attachments,
		fileChecksums,
		diagnostics: [],
	};
	fs.writeFileSync(
		path.join(/* turbopackIgnore: true */ tmpDir, "manifest.json"),
		`${JSON.stringify(manifest, null, "\t")}\n`,
		"utf8",
	);
	return tmpDir;
}

export function restoreFromEntries(options: {
	entries: readonly TarEntry[];
	stagedLibrary?: ReadonlyMap<string, Buffer | string>;
	stagedLibraryCounts?: Pick<BackupCounts, "libraryFiles" | "libraryBytes">;
	libraryOrder?: "before-core" | "after-core";
	targetDir?: string;
	mode: BackupRestoreMode;
	dryRun: boolean;
	safetyReason: BackupReason;
	safetyLabel?: string;
}): BackupImportPreview {
	const targetDir = path.resolve(/* turbopackIgnore: true */ options.targetDir ?? resolveDataDir());
	if (options.mode === "replace" && !options.dryRun) recoverInterruptedBackupRestore(targetDir);
	const { dataEntries, warnings } = validateAndSplitArchiveEntries(options.entries);
	const counts = { ...computeCountsFromEntries(dataEntries), ...options.stagedLibraryCounts };
	const nowIso = new Date().toISOString();
	const library = options.stagedLibrary ?? new Map(dataEntries.filter((entry) => entry.path.startsWith("library/")).map((entry) => [entry.path, entry.bytes]));
	const replacement = options.mode === "replace" ? planLibraryRestore(library, targetDir, "replace", !options.dryRun, { skipExcludedEntries: true }) : null;
	if (!library.has(LIBRARY_ARCHIVE_CATALOG)) warnings.push("This backup excludes Study Library. The current Library will be kept.");

	if (options.mode === "merge") {
		const stagedMerge = planLibraryRestore(library, targetDir, "merge", !options.dryRun, { skipExcludedEntries: true });
		// Apply Library through the filtered plan for every transport, outside the strict migration importer.
		const tmpBundle = writeTempMigrationBundle(dataEntries.filter((entry) => !entry.path.startsWith("library/")), nowIso);
		try {
			const planReport = importProfile({
				bundleDir: tmpBundle,
				targetDir,
				dryRun: true,
			});
			if (!planReport.integrity.valid) {
				throw new Error(`Backup verification failed: ${planReport.integrity.errors.join("; ")}`);
			}

			// Preview flashcards / core-plugin-data merges
			let flashcardsRestored = 0;
			const pluginEntries = dataEntries.filter((e) => e.path.startsWith("core-plugin-data/"));
			const fcEntry = pluginEntries.find((e) => e.path === "core-plugin-data/flashcards/flashcards.json");
			if (fcEntry) {
				const existingFcPath = path.join(/* turbopackIgnore: true */ targetDir, "core-plugin-data", "flashcards", "flashcards.json");
				const existingBytes = fs.existsSync(/* turbopackIgnore: true */ existingFcPath)
					? fs.readFileSync(/* turbopackIgnore: true */ existingFcPath)
					: null;
				flashcardsRestored = mergeFlashcardsJson(existingBytes, fcEntry.bytes).addedOrUpdated;
			}

			if (options.dryRun) {
				return {
					dryRun: true,
					mode: "merge",
					counts,
					chatsCreated: planReport.chats.create.length,
					chatsUpdated: planReport.chats.update.length,
					chatsSkipped:
						planReport.chats.skipServerNewer.length +
						planReport.chats.skipUnchanged.length +
						planReport.chats.skipNewerSchema.length,
					attachmentsIngested: planReport.attachments.ingest.length,
					graphNodesAdded: planReport.graph.nodesAdded,
					graphChainsAdded: planReport.graph.chainsAdded,
					flashcardsRestored,
					bytesWritten: 0,
					warnings,
				};
			}

			// Always capture a verified safety snapshot BEFORE writing anything
			const safetyBackup = createBackupSnapshot({
				dataDir: targetDir,
				reason: options.safetyReason,
				label: options.safetyLabel ?? `Before merge (${nowIso})`,
			});

			// Preserve each legacy transport order: JSON/inline Library first, multipart staged Library after core.
			const applyLibraryAfterCore = options.libraryOrder
				? options.libraryOrder === "after-core"
				: Boolean(options.stagedLibrary);
			let extraBytes = applyLibraryAfterCore ? 0 : applyLibraryRestore(stagedMerge, targetDir);
			const applied = importProfile({
				bundleDir: tmpBundle,
				targetDir,
				dryRun: false,
			});
			if (!applied.integrity.valid) throw new Error(`Backup verification failed: ${applied.integrity.errors.join("; ")}`);
			if (applyLibraryAfterCore) extraBytes += applyLibraryRestore(stagedMerge, targetDir);

			// Merge core-plugin-data (including Flashcards)
			for (const entry of pluginEntries) {
				const dest = path.join(/* turbopackIgnore: true */ targetDir, ...entry.path.split("/"));
				fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dest), { recursive: true });
				if (entry.path === "core-plugin-data/flashcards/flashcards.json") {
					const existingBytes = fs.existsSync(/* turbopackIgnore: true */ dest)
						? fs.readFileSync(/* turbopackIgnore: true */ dest)
						: null;
					const { mergedText, addedOrUpdated } = mergeFlashcardsJson(existingBytes, entry.bytes);
					flashcardsRestored = addedOrUpdated;
					if (addedOrUpdated > 0 || !existingBytes) {
						writeFileAtomicSync(dest, mergedText, { allowInPlaceFallback: true });
						extraBytes += Buffer.byteLength(mergedText, "utf8");
					}
				} else if (!fs.existsSync(/* turbopackIgnore: true */ dest)) {
					writeBytesAtomicSync(dest, entry.bytes);
					extraBytes += entry.bytes.byteLength;
				}
			}

			// Merge M1–M5 directories (learner/, goals/, exams-sim/) preserving existing entries and unioning all stores cleanly
			const platformEntries = dataEntries.filter(
				(e) => e.path.startsWith("learner/") || e.path.startsWith("goals/") || e.path.startsWith("exams-sim/"),
			);
			for (const entry of platformEntries) {
				const dest = path.join(/* turbopackIgnore: true */ targetDir, ...entry.path.split("/"));
				fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dest), { recursive: true });
				const exists = fs.existsSync(/* turbopackIgnore: true */ dest);
				if (entry.path === "learner/evidence.jsonl" && exists) {
					try {
						const parseLines = (raw: string) =>
							raw.split(/\r?\n/).filter((l) => l.trim().length > 0).map((l) => JSON.parse(l) as { id?: string; dedupeKey?: string; adjustments?: unknown[] });
						const existing = parseLines(fs.readFileSync(/* turbopackIgnore: true */ dest, "utf8"));
						const incoming = parseLines(entry.bytes.toString("utf8"));
						const byKey = new Map<string, { id?: string; dedupeKey?: string; adjustments?: unknown[] }>();
						for (const item of existing) byKey.set(item.dedupeKey ?? item.id ?? JSON.stringify(item), item);
						for (const item of incoming) {
							const k = item.dedupeKey ?? item.id ?? JSON.stringify(item);
							const prev = byKey.get(k);
							if (!prev || ((item.adjustments?.length ?? 0) > (prev.adjustments?.length ?? 0))) {
								byKey.set(k, item);
							}
						}
						const mergedText = [...byKey.values()].map((item) => JSON.stringify(item)).join("\n") + "\n";
						writeFileAtomicSync(dest, mergedText, { allowInPlaceFallback: true });
						extraBytes += Buffer.byteLength(mergedText, "utf8");
					} catch {
						/* ignore malformed evidence merge */
					}
				} else if (entry.path === "learner/competencies.json" && exists) {
					const mergedText = mergeJsonArrayById(fs.readFileSync(/* turbopackIgnore: true */ dest), entry.bytes, [
						"aliases",
						"goalIds",
						"roadmapNodeIds",
					]);
					if (mergedText) {
						writeFileAtomicSync(dest, mergedText, { allowInPlaceFallback: true });
						extraBytes += Buffer.byteLength(mergedText, "utf8");
					}
				} else if (entry.path === "learner/watchpoints.json" && exists) {
					const mergedText = mergeJsonArrayById(fs.readFileSync(/* turbopackIgnore: true */ dest), entry.bytes, [
						"competencyIds",
						"evidenceIds",
					]);
					if (mergedText) {
						writeFileAtomicSync(dest, mergedText, { allowInPlaceFallback: true });
						extraBytes += Buffer.byteLength(mergedText, "utf8");
					}
				} else if (entry.path === "learner/observations.json" && exists) {
					const mergedText = mergeJsonArrayById(fs.readFileSync(/* turbopackIgnore: true */ dest), entry.bytes, [
						"competencyIds",
						"evidenceIds",
					]);
					if (mergedText) {
						writeFileAtomicSync(dest, mergedText, { allowInPlaceFallback: true });
						extraBytes += Buffer.byteLength(mergedText, "utf8");
					}
				} else if (entry.path === "learner/curator-state.json" && exists) {
					try {
						const cur = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ dest, "utf8")) as { lastRunAt?: string };
						const inc = JSON.parse(entry.bytes.toString("utf8")) as { lastRunAt?: string };
						if (parseUpdatedAtMs(inc.lastRunAt) > parseUpdatedAtMs(cur.lastRunAt)) {
							writeBytesAtomicSync(dest, entry.bytes);
							extraBytes += entry.bytes.byteLength;
						}
					} catch {
						/* ignore malformed curator state */
					}
				} else if (entry.path.startsWith("goals/") && entry.path.endsWith(".json") && exists) {
					if (shouldIncomingRecordReplace(fs.readFileSync(/* turbopackIgnore: true */ dest), entry.bytes, false)) {
						writeBytesAtomicSync(dest, entry.bytes);
						extraBytes += entry.bytes.byteLength;
					}
				} else if (entry.path.startsWith("exams-sim/") && entry.path.endsWith(".json") && exists) {
					if (shouldIncomingRecordReplace(fs.readFileSync(/* turbopackIgnore: true */ dest), entry.bytes, true)) {
						writeBytesAtomicSync(dest, entry.bytes);
						extraBytes += entry.bytes.byteLength;
					}
				} else if (!exists) {
					writeBytesAtomicSync(dest, entry.bytes);
					extraBytes += entry.bytes.byteLength;
				}
			}
			invalidateActivityIndexFile(targetDir);

			// Merge plugins-state.json (preserve server-enabled plugins, enable incoming enabled plugins)
			const pluginStateEntry = dataEntries.find((e) => e.path === "plugins-state.json");
			if (pluginStateEntry) {
				const dest = path.join(/* turbopackIgnore: true */ targetDir, "plugins-state.json");
				try {
					const incomingState = JSON.parse(pluginStateEntry.bytes.toString("utf8")) as Record<string, unknown>;
					const existingState = fs.existsSync(/* turbopackIgnore: true */ dest)
						? (JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ dest, "utf8")) as Record<string, unknown>)
						: {};
					const mergedState: Record<string, unknown> = { ...incomingState, ...existingState };
					const text = `${JSON.stringify(mergedState, null, "\t")}\n`;
					writeFileAtomicSync(dest, text, { allowInPlaceFallback: true });
					extraBytes += Buffer.byteLength(text, "utf8");
				} catch {
					/* ignore malformed plugins-state.json */
				}
			}

			return {
				dryRun: false,
				mode: "merge",
				safetyBackup,
				counts,
				chatsCreated: applied.chats.create.length,
				chatsUpdated: applied.chats.update.length,
				chatsSkipped:
					applied.chats.skipServerNewer.length +
					applied.chats.skipUnchanged.length +
					applied.chats.skipNewerSchema.length,
				attachmentsIngested: applied.attachments.ingest.length,
				graphNodesAdded: applied.graph.nodesAdded,
				graphChainsAdded: applied.graph.chainsAdded,
				flashcardsRestored,
				bytesWritten: applied.bytesWrittenToTarget + extraBytes,
				warnings,
			};
		} finally {
			fs.rmSync(/* turbopackIgnore: true */ tmpBundle, { recursive: true, force: true });
		}
	}

	// mode === "replace" (full rollback / exact restore of a backup snapshot)
	if (options.dryRun) {
		return {
			dryRun: true,
			mode: "replace",
			counts,
			chatsCreated: counts.chats,
			chatsUpdated: 0,
			chatsSkipped: 0,
			attachmentsIngested: counts.attachments,
			graphNodesAdded: counts.graphNodes,
			graphChainsAdded: counts.graphChains,
			flashcardsRestored: counts.flashcards,
			bytesWritten: 0,
			warnings,
		};
	}

	const safetyBackup = createBackupSnapshot({
		dataDir: targetDir,
		reason: options.safetyReason,
		label: options.safetyLabel ?? `Before replace restore (${nowIso})`,
	});

	const rollbackDir = path.join(/* turbopackIgnore: true */ targetDir, `.restore-rollback-${randomUUID()}`);
	const journalPath = path.join(/* turbopackIgnore: true */ rollbackDir, ".replace-journal.json");
	fs.mkdirSync(/* turbopackIgnore: true */ rollbackDir, { recursive: true });
	const targets = RESTORE_TARGETS.filter((item) => item !== "library" || replacement !== null);
	const originals = targets.filter((item) => fs.lstatSync(
		/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ targetDir, item),
		{ throwIfNoEntry: false },
	));
	writeFileAtomicSync(journalPath, JSON.stringify({ targets, originals }));
	try {
		// Keep Library recovery private to staging; it must never replay a failed profile replace.
		const preparedDir = path.join(/* turbopackIgnore: true */ rollbackDir, ".library-prepared");
		let bytesWritten = applyLibraryRestore(replacement, preparedDir);
		// Preserve every original until replacement succeeds, including excluded caches.
		for (const item of originals) {
			renameRetryingSync(
				/* turbopackIgnore: true */ path.join(targetDir, item),
				/* turbopackIgnore: true */ path.join(rollbackDir, item), false,
			);
		}

		for (const entry of dataEntries) {
			if (entry.path.startsWith("library/")) continue;
			const dest = path.join(/* turbopackIgnore: true */ targetDir, ...entry.path.split("/"));
			fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dest), { recursive: true });
			if (entry.path === "settings.json") {
				try {
					const parsed = sanitizeUserSettings(JSON.parse(entry.bytes.toString("utf8")));
					if (parsed) {
						if (parsed.agent?.fileAccess) {
							const { settings: sanitizedAccess } = sanitizeFileAccessSettingsForPlatform(parsed.agent.fileAccess, process.platform);
							parsed.agent = { ...parsed.agent, fileAccess: sanitizedAccess };
						}
						const text = `${JSON.stringify(parsed, null, "\t")}\n`;
						writeFileAtomicSync(dest, text, { allowInPlaceFallback: true });
						bytesWritten += Buffer.byteLength(text, "utf8");
						continue;
					}
				} catch {
					/* fall through to raw write */
				}
			}
			writeBytesAtomicSync(dest, entry.bytes);
			bytesWritten += entry.bytes.byteLength;
		}
		if (replacement) {
			renameRetryingSync(
				/* turbopackIgnore: true */ path.join(preparedDir, "library"),
				/* turbopackIgnore: true */ path.join(targetDir, "library"), false,
			);
		}
		fs.unlinkSync(/* turbopackIgnore: true */ journalPath);

		return {
			dryRun: false,
			mode: "replace",
			safetyBackup,
			counts,
			chatsCreated: counts.chats,
			chatsUpdated: 0,
			chatsSkipped: 0,
			attachmentsIngested: counts.attachments,
			graphNodesAdded: counts.graphNodes,
			graphChainsAdded: counts.graphChains,
			flashcardsRestored: counts.flashcards,
			bytesWritten,
			warnings,
		};
	} catch (swapErr) {
		rollBackReplace(targetDir, rollbackDir, journalPath);
		throw swapErr;
	} finally {
		if (!fs.existsSync(/* turbopackIgnore: true */ journalPath)) {
			try { fs.rmSync(/* turbopackIgnore: true */ rollbackDir, { recursive: true, force: true }); } catch { /* ignore */ }
		}
	}
}

function validateStagedArchiveEntries(staged: readonly StagedTarEntryMeta[]): {
	dataEntries: StagedTarEntryMeta[];
	warnings: string[];
	manifest: BackupArchiveManifest | null;
} {
	const warnings: string[] = [];
	const manifestMeta = staged.find((e) => e.path === MANIFEST_FILENAME);
	let manifest: BackupArchiveManifest | null = null;
	if (manifestMeta) {
		try {
			const parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ manifestMeta.diskPath, "utf8")) as BackupArchiveManifest;
			if (!parsed || typeof parsed !== "object" || parsed.formatVersion !== BACKUP_ARCHIVE_FORMAT_VERSION) {
				throw new Error("Unsupported backup manifest formatVersion.");
			}
			manifest = parsed;
		} catch (err) {
			throw new Error(`Invalid backup manifest: ${err instanceof Error ? err.message : String(err)}`);
		}
	} else {
		warnings.push("Backup archive did not include a manifest checksum file; importing entries directly.");
	}

	const dataEntries: StagedTarEntryMeta[] = [];
	const stagedByPath = new Map(staged.map((entry) => [entry.path, entry]));
	const seenPaths = new Set<string>();
	for (const entry of staged) {
		if (entry.path === MANIFEST_FILENAME) continue;
		if (seenPaths.has(entry.path)) throw new Error(`Duplicate backup entry: ${entry.path}`);
		seenPaths.add(entry.path);
		if (!isAllowedDataRelativePath(entry.path, isCanonicalExtractedAttachment(entry.path, () => entry.sha256, (rel) => {
			const meta = stagedByPath.get(rel);
			return meta ? fs.readFileSync(/* turbopackIgnore: true */ meta.diskPath) : undefined;
		}))) {
			warnings.push(`Skipped disallowed entry: ${entry.path}`);
			continue;
		}
		if (entry.path.startsWith("attachments/")) {
			const parts = entry.path.split("/");
			const rootMetaId = parts.length === 2 && parts[1]!.endsWith(".meta.json") ? parts[1]!.slice(0, -".meta.json".length) : null;
			if (!(rootMetaId && isAttachmentSha256(rootMetaId)) && (parts.length !== 3 || !isAttachmentSha256(parts[1] ?? ""))) {
				throw new Error(`Invalid attachment path in backup: ${entry.path}`);
			}
			if (rootMetaId || (parts[2] === "meta.json" && entry.sha256 !== parts[1])) {
				try {
					const meta = parseAttachmentMetaRecord(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ entry.diskPath, "utf8")));
					if (meta.id !== (rootMetaId ?? parts[1])) {
						throw new Error("invalid metadata");
					}
				} catch {
					throw new Error(`Invalid attachment metadata in backup: ${entry.path}`);
				}
			}
		}
		dataEntries.push(entry);
	}

	if (manifest?.fileChecksums) {
		for (const [relPath, expectedHash] of Object.entries(manifest.fileChecksums)) {
			// Verify historical excluded entries too, without restoring them.
			const entry = stagedByPath.get(relPath);
			if (!entry) throw new Error(`Backup integrity check failed: missing file ${relPath}`);
			if (entry.sha256 !== expectedHash) {
				throw new Error(`Backup integrity check failed: checksum mismatch for ${relPath}`);
			}
		}
	}
	return { dataEntries, warnings, manifest };
}

function computeCountsFromStaged(dataEntries: readonly StagedTarEntryMeta[], manifest: BackupArchiveManifest | null): BackupCounts {
	if (manifest?.counts) return manifest.counts;
	let chats = 0;
	let jobs = 0;
	let attachments = 0;
	let libraryFiles = 0;
	let libraryBytes = 0;
	let coreBytes = 0;
	for (const entry of dataEntries) {
		if (entry.path.startsWith("library/")) {
			libraryBytes += entry.size;
			if (entry.path.startsWith("library/files/")) libraryFiles++;
			continue;
		}
		coreBytes += entry.size;
		if (entry.path.startsWith("chats/") && entry.path.endsWith(".json")) chats++;
		else if (entry.path.startsWith("jobs/") && entry.path.endsWith(".json")) jobs++;
		else if (entry.path.startsWith("attachments/") && entry.path.endsWith("/meta.json")) attachments++;
	}
	return {
		chats,
		jobs,
		graphNodes: 0,
		graphChains: 0,
		attachments,
		flashcards: 0,
		prompts: 0,
		themes: 0,
		libraryFiles,
		libraryBytes,
		coreBytes,
	};
}

/**
 * Streaming, crash-safe backup restore/import from an archive file path or Buffer.
 * - Rejects with `BackupConflictError` (HTTP 409) when turns/jobs/extractions/curator/restore are active.
 * - Serializes against store work queues (`enqueueLearnerWork`, `enqueueGoalWork`, `enqueueLibraryWork`).
 * - Extracts `.tar.gz` via constant-memory streaming directly into a sibling staging dir.
 * - On `replace`, moves live directories to `.restore-rollback-<uuid>` first and automatically rolls back
 *   if any error or process exit occurs mid-swap.
 */
export async function restoreFromArchiveSourceAsync(options: {
	source: string | Buffer;
	targetDir?: string;
	mode: BackupRestoreMode;
	dryRun: boolean;
	safetyReason: BackupReason;
	safetyLabel?: string;
	maxTotalBytes?: number;
	maxEntries?: number;
	/** Test-only fault-injection hook invoked after live files are moved to rollback dir, before commit completes. */
	onBeforeCommitForTest?: () => void;
}): Promise<BackupImportPreview> {
	if (!options.dryRun) {
		assertNoActiveWorkForRestore();
	}
	const targetDir = path.resolve(/* turbopackIgnore: true */ options.targetDir ?? resolveDataDir());
	const runGuarded = async (): Promise<BackupImportPreview> => {
		if (!options.dryRun) recoverInterruptedBackupRestore(targetDir);
		const restoreId = randomUUID();
		const stageDir = path.join(/* turbopackIgnore: true */ targetDir, `.restore-stage-${restoreId}`);
		const rollbackDir = path.join(/* turbopackIgnore: true */ targetDir, `.restore-rollback-${restoreId}`);
		const journalPath = path.join(/* turbopackIgnore: true */ rollbackDir, ".replace-journal.json");
		fs.mkdirSync(/* turbopackIgnore: true */ targetDir, { recursive: true });
		try {
			const maxTotalBytes = options.maxTotalBytes ?? (resolveLibraryQuotaBytes() + MAX_CORE_SNAPSHOT_BYTES);
			const staged = await extractTarGzToDir(options.source, stageDir, {
				maxTotalBytes,
				maxEntries: options.maxEntries ?? 100_000,
			});
			if (!options.dryRun) assertNoActiveLearningWork();
			const { dataEntries, warnings, manifest } = validateStagedArchiveEntries(staged);
			// Replace moves whole staged directories, so prune only after all checksums pass.
			const allowedPaths = new Set(dataEntries.map((entry) => entry.path));
			for (const entry of staged) {
				if (!allowedPaths.has(entry.path)) fs.unlinkSync(/* turbopackIgnore: true */ entry.diskPath);
			}
			const counts = computeCountsFromStaged(dataEntries, manifest);
			const nowIso = new Date().toISOString();
			const libraryEntries = new Map(
				dataEntries.filter((entry) => entry.path.startsWith("library/")).map((entry) => [entry.path, entry.diskPath]),
			);
			const hasLibrary = libraryEntries.has(LIBRARY_ARCHIVE_CATALOG);
			if (!hasLibrary) {
				warnings.push("This backup excludes Study Library. The current Library will be kept.");
			}

			if (options.mode === "merge") {
				const coreEntries = dataEntries.filter((entry) => !entry.path.startsWith("library/"));
				if (coreEntries.reduce((bytes, entry) => bytes + entry.size, 0) > MAX_CORE_SNAPSHOT_BYTES) {
					throw new Error("Backup core data exceeds the supported size.");
				}
				const memEntries: TarEntry[] = coreEntries.map((e) => ({
					path: e.path,
					bytes: fs.readFileSync(/* turbopackIgnore: true */ e.diskPath),
					mtimeMs: e.mtimeMs,
				}));
				return restoreFromEntries({
					entries: memEntries,
					stagedLibrary: libraryEntries,
					stagedLibraryCounts: { libraryFiles: counts.libraryFiles, libraryBytes: counts.libraryBytes },
					targetDir,
					mode: "merge",
					dryRun: options.dryRun,
					safetyReason: options.safetyReason,
					safetyLabel: options.safetyLabel,
				});
			}

			const library = planLibraryRestore(libraryEntries, targetDir, "replace", !options.dryRun, { skipExcludedEntries: true });

			if (options.dryRun) {
				return {
					dryRun: true,
					mode: "replace",
					counts,
					chatsCreated: counts.chats,
					chatsUpdated: 0,
					chatsSkipped: 0,
					attachmentsIngested: counts.attachments,
					graphNodesAdded: counts.graphNodes,
					graphChainsAdded: counts.graphChains,
					flashcardsRestored: counts.flashcards,
					bytesWritten: 0,
					warnings,
				};
			}

			const safetyBackup = createBackupSnapshot({
				dataDir: targetDir,
				reason: options.safetyReason,
				label: options.safetyLabel ?? `Before replace restore (${nowIso})`,
			});

			// Phase 1: Move existing managed dirs/files into sibling rollback dir (never rmSync before swap!)
			fs.mkdirSync(/* turbopackIgnore: true */ rollbackDir, { recursive: true });
			const targets = RESTORE_TARGETS.filter((item) => item !== "library" || hasLibrary);
			const originals = targets.filter((item) => fs.lstatSync(
				/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ targetDir, item),
				{ throwIfNoEntry: false },
			));
			writeFileAtomicSync(journalPath, JSON.stringify({ targets, originals }));

			try {
				for (const item of originals) {
					const live = path.join(/* turbopackIgnore: true */ targetDir, item);
					const saved = path.join(/* turbopackIgnore: true */ rollbackDir, item);
					renameRetryingSync(/* turbopackIgnore: true */ live, /* turbopackIgnore: true */ saved, false);
				}

				// Sanitize settings.json in staging on ALL platforms (including Windows)
				const stagedSettings = dataEntries.find((e) => e.path === "settings.json");
				if (stagedSettings) {
					try {
						const parsed = sanitizeUserSettings(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ stagedSettings.diskPath, "utf8")));
						if (parsed) {
							if (parsed.agent?.fileAccess) {
								const { settings: sanitizedAccess } = sanitizeFileAccessSettingsForPlatform(parsed.agent.fileAccess, process.platform);
								parsed.agent = { ...parsed.agent, fileAccess: sanitizedAccess };
							}
							writeFileAtomicSync(stagedSettings.diskPath, `${JSON.stringify(parsed, null, "\t")}\n`, { allowInPlaceFallback: true });
						}
					} catch { /* fall through to staged bytes */ }
				}

				// Phase 2: Move staged non-library top-level items directly into live targetDir (zero extra RAM copy!)
				let bytesWritten = 0;
				for (const topDir of MANAGED_TOP_DIRS) {
					const src = path.join(/* turbopackIgnore: true */ stageDir, topDir);
					if (fs.existsSync(/* turbopackIgnore: true */ src)) {
						renameRetryingSync(/* turbopackIgnore: true */ src, path.join(/* turbopackIgnore: true */ targetDir, topDir), false);
					}
				}
				for (const topFile of MANAGED_TOP_FILES) {
					const src = path.join(/* turbopackIgnore: true */ stageDir, topFile);
					if (fs.existsSync(/* turbopackIgnore: true */ src)) {
						renameRetryingSync(/* turbopackIgnore: true */ src, path.join(/* turbopackIgnore: true */ targetDir, topFile), false);
					}
				}

				// Phase 3: Reconstruct Study Library directly from staged files on disk (constant RAM!)
				if (library) {
					const libRoot = path.join(/* turbopackIgnore: true */ targetDir, "library");
					const libFilesRoot = path.join(/* turbopackIgnore: true */ libRoot, "files");
					fs.mkdirSync(/* turbopackIgnore: true */ libFilesRoot, { recursive: true });
					for (const item of library.catalog.entries) {
						const dest = path.resolve(/* turbopackIgnore: true */ libFilesRoot, ...item.relPath.split("/"));
						if (!dest.startsWith(`${libFilesRoot}${path.sep}`)) {
							throw new Error(`Unsafe library path in backup: ${item.relPath}`);
						}
						if (item.kind === "folder") {
							fs.mkdirSync(/* turbopackIgnore: true */ dest, { recursive: true });
						} else {
							const stagedFile = path.join(/* turbopackIgnore: true */ stageDir, "library", "files", item.id);
							if (!fs.existsSync(/* turbopackIgnore: true */ stagedFile)) {
								throw new Error(`Missing Study Library file in backup: ${item.id}`);
							}
							fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(dest), { recursive: true });
							renameRetryingSync(/* turbopackIgnore: true */ stagedFile, /* turbopackIgnore: true */ dest, false);
						}
					}
					fs.writeFileSync(
						/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ libRoot, "catalog.json"),
						`${JSON.stringify(library.catalog, null, "\t")}\n`,
						"utf8",
					);
				}

				for (const e of dataEntries) bytesWritten += e.size;
				options.onBeforeCommitForTest?.();
				fs.unlinkSync(/* turbopackIgnore: true */ journalPath);
				return {
					dryRun: false,
					mode: "replace",
					safetyBackup,
					counts,
					chatsCreated: counts.chats,
					chatsUpdated: 0,
					chatsSkipped: 0,
					attachmentsIngested: counts.attachments,
					graphNodesAdded: counts.graphNodes,
					graphChainsAdded: counts.graphChains,
					flashcardsRestored: counts.flashcards,
					bytesWritten,
					warnings,
				};
			} catch (swapErr) {
				rollBackReplace(targetDir, rollbackDir, journalPath);
				throw swapErr;
			}
		} finally {
			if (!fs.existsSync(/* turbopackIgnore: true */ journalPath)) {
				try { fs.rmSync(/* turbopackIgnore: true */ stageDir, { recursive: true, force: true }); } catch { /* ignore */ }
				try { fs.rmSync(/* turbopackIgnore: true */ rollbackDir, { recursive: true, force: true }); } catch { /* ignore */ }
			}
		}
	};

	if (options.dryRun) {
		return runGuarded();
	}

	restoreInFlight = true;
	try {
		return await enqueueLibraryWork(() =>
			enqueueGoalWork(() =>
				enqueueLearnerWork(() => enqueueExamSimWork(runGuarded)),
			),
		);
	} finally {
		restoreInFlight = false;
	}
}

export async function restoreBackupSnapshotAsync(options: {
	id: string;
	mode?: BackupRestoreMode;
	dryRun?: boolean;
	dataDir?: string;
	onBeforeCommitForTest?: () => void;
}): Promise<BackupImportPreview> {
	const dataDir = options.dataDir ?? resolveDataDir();
	if (!isValidBackupId(options.id)) throw new Error(`Backup snapshot "${options.id}" was not found.`);
	const dir = backupsDirFor(dataDir);
	const archivePath = path.join(/* turbopackIgnore: true */ dir, `${options.id}.tar.gz`);
	const metaPath = path.join(/* turbopackIgnore: true */ dir, `${options.id}.meta.json`);
	if (!fs.existsSync(/* turbopackIgnore: true */ archivePath) || !fs.existsSync(/* turbopackIgnore: true */ metaPath)) {
		throw new Error(`Backup snapshot "${options.id}" was not found.`);
	}
	const meta = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ metaPath, "utf8")) as BackupSnapshotMeta;
	const legacyLimit = 256 * 1024 * 1024;
	const totalBytes = (meta.counts.libraryBytes ?? 0) + (meta.counts.coreBytes ?? 0);
	return restoreFromArchiveSourceAsync({
		source: archivePath,
		targetDir: dataDir,
		mode: options.mode ?? "replace",
		dryRun: options.dryRun ?? false,
		safetyReason: "pre-restore",
		safetyLabel: `Auto safety backup before restoring ${options.id}`,
		maxTotalBytes: Math.max(legacyLimit, Math.min(totalBytes + 16 * 1024 * 1024, resolveLibraryQuotaBytes() + legacyLimit)),
		maxEntries: Math.max(20_000, meta.fileCount + 1),
		onBeforeCommitForTest: options.onBeforeCommitForTest,
	});
}

export async function importBackupArchiveAsync(options: {
	source: string | Buffer;
	mode?: BackupRestoreMode;
	dryRun?: boolean;
	dataDir?: string;
	reason?: BackupReason;
	onBeforeCommitForTest?: () => void;
}): Promise<BackupImportPreview> {
	const maxTotalBytes = resolveLibraryQuotaBytes() + MAX_CORE_SNAPSHOT_BYTES;
	if (Buffer.isBuffer(options.source) && options.source.length > maxTotalBytes) {
		throw new Error("Backup archive exceeds the maximum profile size.");
	}
	return restoreFromArchiveSourceAsync({
		source: options.source,
		targetDir: options.dataDir ?? resolveDataDir(),
		mode: options.mode ?? "merge",
		dryRun: options.dryRun ?? false,
		safetyReason: options.reason ?? "pre-restore",
		safetyLabel: "Auto safety backup before archive import",
		maxTotalBytes,
		maxEntries: 100_000,
		onBeforeCommitForTest: options.onBeforeCommitForTest,
	});
}

export function restoreBackupSnapshot(options: {
	id: string;
	mode?: BackupRestoreMode;
	dryRun?: boolean;
	dataDir?: string;
}): BackupImportPreview {
	const dataDir = options.dataDir ?? resolveDataDir();
	const loaded = readBackupArchive(options.id, dataDir);
	if (!loaded) {
		throw new Error(`Backup snapshot "${options.id}" was not found.`);
	}
	const legacyLimit = 256 * 1024 * 1024;
	const totalBytes = (loaded.meta.counts.libraryBytes ?? 0) + (loaded.meta.counts.coreBytes ?? 0);
	const entries = unpackTarGz(loaded.bytes, {
		maxTotalBytes: Math.max(legacyLimit, Math.min(totalBytes + 16 * 1024 * 1024, resolveLibraryQuotaBytes() + legacyLimit)),
		maxEntries: Math.max(20_000, loaded.meta.fileCount + 1),
	});
	return restoreFromEntries({
		entries,
		targetDir: dataDir,
		mode: options.mode ?? "replace",
		dryRun: options.dryRun ?? false,
		safetyReason: "pre-restore",
		safetyLabel: `Auto safety backup before restoring ${options.id}`,
	});
}

export function importBackupArchive(options: {
	archiveBytes: Buffer;
	mode?: BackupRestoreMode;
	dryRun?: boolean;
	dataDir?: string;
	reason?: BackupReason;
}): BackupImportPreview {
	const maxTotalBytes = resolveLibraryQuotaBytes() + 256 * 1024 * 1024;
	if (options.archiveBytes.length > maxTotalBytes) throw new Error("Backup archive exceeds the maximum profile size.");
	const entries = unpackTarGz(options.archiveBytes, { maxTotalBytes, maxEntries: 100_000 });
	return restoreFromEntries({
		entries,
		targetDir: options.dataDir ?? resolveDataDir(),
		mode: options.mode ?? "merge",
		dryRun: options.dryRun ?? false,
		safetyReason: options.reason ?? "pre-restore",
		safetyLabel: "Auto safety backup before archive import",
	});
}

export function importChunkedProfile(options: {
	files: ReadonlyArray<{ path: string; contentBase64: string }>;
	mode?: BackupRestoreMode;
	dryRun?: boolean;
	dataDir?: string;
	libraryFiles?: ReadonlyMap<string, Buffer | string>;
}): BackupImportPreview {
	const entries: TarEntry[] = [];
	for (const file of options.files) {
		if (!file || typeof file.path !== "string" || typeof file.contentBase64 !== "string") {
			throw new Error("Invalid file entry in migration payload.");
		}
		entries.push({
			path: file.path,
			bytes: Buffer.from(file.contentBase64, "base64"),
		});
	}
	let stagedLibrary: Map<string, Buffer | string> | undefined;
	let stagedLibraryCounts: Pick<BackupCounts, "libraryFiles" | "libraryBytes"> | undefined;
	if (options.libraryFiles && options.libraryFiles.size > 0) {
		stagedLibrary = new Map<string, Buffer | string>();
		let libraryFilesCount = 0;
		let libraryBytes = 0;
		for (const entry of entries) {
			if (isLibraryArchivePath(entry.path)) {
				stagedLibrary.set(entry.path, entry.bytes);
				libraryBytes += entry.bytes.length;
				if (entry.path.startsWith("library/files/")) libraryFilesCount++;
			}
		}
		for (const [file, source] of options.libraryFiles) {
			if (stagedLibrary.has(file)) {
				throw new Error(`Duplicate archive entry path: ${file}`);
			}
			stagedLibrary.set(file, source);
			const size = typeof source === "string" ? fs.statSync(/* turbopackIgnore: true */ source).size : source.length;
			libraryBytes += size;
			if (file.startsWith("library/files/")) libraryFilesCount++;
		}
		stagedLibraryCounts = { libraryFiles: libraryFilesCount, libraryBytes };
	}
	return restoreFromEntries({
		entries,
		stagedLibrary,
		stagedLibraryCounts,
		libraryOrder: "before-core",
		targetDir: options.dataDir ?? resolveDataDir(),
		mode: options.mode ?? "merge",
		dryRun: options.dryRun ?? false,
		safetyReason: "pre-migration",
		safetyLabel: "Auto safety backup before local-to-server migration",
	});
}
