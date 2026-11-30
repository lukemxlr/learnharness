import { AsyncLocalStorage } from "node:async_hooks";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../../config.ts";

/** Learner-source policy seam, based on lickbot's #157. The server supplies
 * current preferences per operation; agents never import the settings store.
 * Mandatory sensitive/credential denials remain in fs-shared, independently
 * of this OPTIONAL boundary. Empty is closed only when restricted is true. */
export interface FileAccessPolicy {
	restricted: boolean;
	folders: readonly string[];
	error?: string;
}
export interface ResolvedFileAccessPolicy {
	restricted: boolean;
	folders: readonly string[];
	unavailable: readonly string[];
}

export interface SessionLibraryPolicy {
	/** Canonical root directory of LH_DATA_DIR/library/files. */
	libraryRoot: string;
	mode: "all" | "selected" | "off";
	/** Canonical paths inside libraryRoot permitted when mode === "selected" (or [libraryRoot] when "all"). */
	allowedPaths: readonly string[];
	acceptsPath?: (real: string) => boolean;
}

export type LibraryDocumentTextReader = (absPath: string) => Promise<{ text: string; header?: string } | null>;
export type LibraryAssetReader = (id: string, assetId: string) => Promise<{ data: string; mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif"; label: string }>;

interface SessionFileScope {
	hostPolicy?: () => FileAccessPolicy;
	library?: SessionLibraryPolicy;
	readAttachment?: (id: string) => Promise<string>;
}

const sessionScopeStorage = new AsyncLocalStorage<SessionFileScope>();

const OPEN_POLICY: FileAccessPolicy = { restricted: false, folders: [] };
let currentPolicy: () => FileAccessPolicy = () => OPEN_POLICY;
let libraryTextReader: LibraryDocumentTextReader | null = null;
let libraryAssetReader: LibraryAssetReader | null = null;

export function setFileAccessPolicy(provider: () => FileAccessPolicy): void { currentPolicy = provider; }

export function setLibraryDocumentTextReader(reader: LibraryDocumentTextReader | null): void {
	libraryTextReader = reader;
}

export function getLibraryDocumentTextReader(): LibraryDocumentTextReader | null {
	return libraryTextReader;
}

export function setLibraryAssetReader(reader: LibraryAssetReader): void {
	libraryAssetReader = reader;
}

export function getLibraryAssetReader(): LibraryAssetReader | null {
	return libraryAssetReader;
}

/**
 * Run an agent turn or background job inside a concurrency-safe per-session file/library policy scope.
 */
export function runWithSessionFilePolicy<T>(scope: SessionFileScope, fn: () => T): T {
	return sessionScopeStorage.run(scope, fn);
}

export function readSessionAttachment(id: string): Promise<string> {
	const reader = sessionScopeStorage.getStore()?.readAttachment;
	if (!reader) throw new Error("Chat attachments are unavailable outside their session.");
	return reader(id);
}

export function activeSessionLibraryPolicy(): SessionLibraryPolicy | null {
	return sessionScopeStorage.getStore()?.library ?? null;
}

export function fileAccessPolicy(): FileAccessPolicy {
	const scopedProvider = sessionScopeStorage.getStore()?.hostPolicy ?? currentPolicy;
	let policy: FileAccessPolicy;
	try { policy = scopedProvider(); }
	catch { throw new Error("File-access configuration error: preferences cannot be read. Repair File access in Settings → Agent → Tools."); }
	if (policy?.error) throw new Error(policy.error);
	if (!policy || typeof policy.restricted !== "boolean" || !Array.isArray(policy.folders) || policy.folders.some((folder) => typeof folder !== "string" || !path.isAbsolute(folder) || folder.includes("\0"))) {
		throw new Error("File-access configuration error: invalid policy. Repair File access in Settings → Agent → Tools.");
	}
	return policy;
}

/** Comparison only: preserve the accepted #421 Windows namespace/ADS
 * semantics. The returned spelling is never used for opening a file. */
export function comparisonPath(absolute: string): string {
	let normalized = path.resolve(absolute);
	if (process.platform === "win32") {
		if (normalized.startsWith("\\\\?\\UNC\\")) normalized = `\\\\${normalized.slice(8)}`;
		else if (normalized.startsWith("\\\\?\\")) normalized = normalized.slice(4);
		const base = path.basename(normalized);
		const stream = base.indexOf(":");
		if (stream !== -1) normalized = path.join(path.dirname(normalized), base.slice(0, stream));
	}
	return normalized;
}

/** Segment-aware containment; ignoreCase is ONLY for the existing home
 * denylist. Do not globally casefold configured allowed folders. */
export function isWithin(absolute: string, root: string, ignoreCase = false): boolean {
	let child = comparisonPath(absolute);
	let parent = comparisonPath(root);
	if (ignoreCase) { child = child.toLowerCase(); parent = parent.toLowerCase(); }
	const rel = path.relative(parent, child);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** The accepted strict canonical resolver, including missing descendants.
 * Loops/permissions must not turn a source into an unchecked lexical path. */
export function realSourcePath(absolute: string): string {
	try { return fs.realpathSync.native(/* turbopackIgnore: true */ absolute); }
	catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
		const parent = path.dirname(absolute);
		return parent === absolute ? absolute : path.join(/* turbopackIgnore: true */ realSourcePath(parent), path.basename(absolute));
	}
}

/** One snapshot per tool call, shared by every root in a multi-root search.
 * Unmounted/unreadable roots never become a default-home fallback. */
export function resolvePolicy(policy: FileAccessPolicy = fileAccessPolicy()): ResolvedFileAccessPolicy {
	if (policy.error) throw new Error(policy.error);
	if (!policy.restricted) return { restricted: false, folders: [], unavailable: [] };
	const folders: string[] = [];
	const unavailable: string[] = [];
	for (const folder of policy.folders) {
		try {
			const real = fs.realpathSync.native(/* turbopackIgnore: true */ folder);
			if (!fs.statSync(/* turbopackIgnore: true */ real).isDirectory()) throw new Error("not a directory");
			fs.accessSync(/* turbopackIgnore: true */ real, fs.constants.R_OK | fs.constants.X_OK);
			if (folders.some((root) => isWithin(real, root))) continue;
			for (let i = folders.length - 1; i >= 0; i--) if (isWithin(folders[i]!, real)) folders.splice(i, 1);
			folders.push(real);
		} catch { unavailable.push(`Unavailable allowed folder: ${folder}`); }
	}
	return { restricted: true, folders, unavailable };
}

/** Check if canonical path is explicitly permitted by the active session's Study Library policy. */
export function isAllowedLibraryPath(real: string, lib: SessionLibraryPolicy | null = activeSessionLibraryPolicy()): boolean {
	if (!lib || lib.mode === "off") return false;
	const realLibRoot = realSourcePath(lib.libraryRoot);
	if (!isWithin(real, realLibRoot)) return false;
	if (lib.acceptsPath && !lib.acceptsPath(real)) return false;
	if (lib.mode === "all") return true;
	return lib.allowedPaths.some((allowed) => isWithin(real, realSourcePath(allowed)));
}

/** Accept only canonical source locations contained by the snapshot (or permitted session Study Library scope).
 * Source symlinks resolve before containment; a link cannot escape the chosen roots.
 * fs-shared runs its mandatory named AND canonical denials before this gate. */
export function managedLibraryRoot(): string {
	const current = activeSessionLibraryPolicy();
	return current ? path.dirname(current.libraryRoot) : PATHS.library;
}

export function isManagedLibraryPath(absolute: string): boolean {
	const root = managedLibraryRoot();
	const dataDir = path.dirname(root);
	const firstSegment = path.relative(dataDir, absolute).split(path.sep)[0] ?? "";
	return isWithin(absolute, root) || /^\.library-(?:transfers$|stage-|previous-|restore\.json$)/i.test(firstSegment);
}

export function guardSourcePath(absolute: string, policy?: ResolvedFileAccessPolicy): string {
	const real = realSourcePath(absolute);
	const lib = activeSessionLibraryPolicy();
	if (lib && isWithin(real, realSourcePath(lib.libraryRoot))) {
		if (isWithin(absolute, lib.libraryRoot) && path.relative(absolute, real) !== "") {
			throw new Error("Access denied: symbolic links are unavailable in Study Library paths.");
		}
		if (isAllowedLibraryPath(real, lib)) return real;
		throw new Error(
			lib.mode === "off"
				? "Access denied: Study Library access is disabled for this session. Enable it from the Library button in the session top bar."
				: "Access denied: this Study Library file is not shared with the current session. Add it from the Library button in the session top bar.",
		);
	}
	const managedRoot = managedLibraryRoot();
	if (isManagedLibraryPath(absolute) || isManagedLibraryPath(real) || isWithin(real, realSourcePath(managedRoot))) {
		throw new Error("Access denied: use the Study Library paths shared with this session.");
	}
	policy ??= resolvePolicy();
	if (policy.restricted && !policy.folders.some((folder) => isWithin(real, folder))) {
		throw new Error(
			`Access denied: ${absolute} is outside the allowed folders, or no allowed folders are available. ` +
			"Use ls without a path to list allowed folders, or ask the learner to adjust File access in Settings → Agent → Tools.",
		);
	}
	return real;
}
