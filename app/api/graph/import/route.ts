/**
 * POST /api/graph/import — the format-agnostic front door's transport
 * (vision §1, 2026-09-13): raw personal-notes files in, one extraction run
 * per file through the SAME pipeline the sessions use. Multipart form data
 * (field "files"); the pipeline mints a deterministic source id per file
 * path, persists the source record (the file's provenance + the run's usage),
 * and runs
 * extractor → auditor → merger over the raw text.
 *
 * Only filename extensions listed in lib/notes-import-limits.ts are taken.
 * Among those files, a PDF (spotted by its %PDF- header) is converted to
 * Markdown first. Other files are decoded as UTF-8 unless a zero byte in
 * their first 8 KiB causes refusal. This is a binary-file heuristic, not
 * complete text or encoding validation. These refusals, and PDFs with
 * nothing to extract, occur before any source record or model call.
 *
 * Small concurrency cap: the model calls are the slow part, and a burst of
 * 25 simultaneous runs would trip provider rate limits — a 3-wide worker
 * pool keeps the run registry (the dock's status chips) and the ledgers
 * healthy. The dock's chips + graph refetch track progress live through
 * /api/graph/status, as with session runs.
 */
import {
	convertPdf,
	detectAttachmentMimeType,
	expandLibraryRefsToMaterialSources,
	extractDocumentFromBytes,
	extraction,
	joinPages,
	NotesImportError,
	sourceDirectory,
} from "@/src/server";
import { IMPORT_EXTENSIONS, MAX_IMPORT_BODY_BYTES, MAX_IMPORT_BYTES, UNSUPPORTED_TYPE_MESSAGE, validNotesPath } from "@/lib/notes-import-limits.ts";
import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data.ts";
import {
	attachmentMimeForFilename,
	emit,
	isDocumentAttachmentMime,
	isValidLibraryEntryId,
	ModelsNotConfiguredError,
	parseLibraryRefArray,
	PROVIDER_KEY_MISSING_CODE,
	ProviderKeyMissingError,
	type EmissionStats,
	type LibraryRef,
} from "@/src/core";

export const dynamic = "force-dynamic";

interface ImportResult {
	requestIndex: number;
	outcome: "completed" | "failed" | "partial" | "aborted" | "busy";
	filePath: string;
	ok: boolean;
	stats?: EmissionStats;
	error?: string;
	/** The machine discriminator when ok:false is a config refusal — the
	 * BYOK models refusal (owner, 2026-09-22) or the provider-key refusal
	 * (2026-09-25); the client can open the setup/keys flow off it. */
	code?: "models_not_configured" | (typeof PROVIDER_KEY_MISSING_CODE);
	missing?: string[];
	/** The key-refusal specifics (provider_key_missing only). */
	provider?: string;
	slots?: string[];
	/** Shown beside a completed import (every PDF: scanner text may be wrong). */
	notice?: string;
}

const MAX_PDF_PAGES = 1000;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

type NotesFile = { kind: "notes"; text: string; notice?: string } | { kind: "refused"; error: string };

/** A PDF becomes page-marked Markdown; Office/EPUB/HTML/notebooks extract structured Markdown; other accepted files read as text. */
async function readNotesBytes(name: string, bytes: Uint8Array, declaredType?: string): Promise<NotesFile> {
	if (!IMPORT_EXTENSIONS.test(name)) return { kind: "refused", error: UNSUPPORTED_TYPE_MESSAGE };
	if (PDF_MAGIC.every((byte, i) => bytes[i] === byte)) {
		const pdf = await convertPdf(bytes, MAX_PDF_PAGES);
		switch (pdf.kind) {
			case "unreadable":
				return { kind: "refused", error: "Could not open this PDF." };
			case "too-long":
				return { kind: "refused", error: "Too long. Max 1,000 pages." };
			case "converted": {
				const text = joinPages(pdf.pages);
				if (!text) return { kind: "refused", error: "OCR not supported yet." };
				const skipped = pdf.pages.filter((page) => page.kind === "image-only").length;
				const omission = skipped > 0 ? ` Skipped ${skipped} image-only ${skipped === 1 ? "page" : "pages"}; OCR is not supported.` : "";
				return { kind: "notes", text, notice: `Scanned pages may have errors.${omission}` };
			}
		}
	}

	const expectedMime = attachmentMimeForFilename(name);
	if (expectedMime && (isDocumentAttachmentMime(expectedMime) || expectedMime === "text/html")) {
		const sniffed = detectAttachmentMimeType(bytes, { filename: name, declaredMimeType: declaredType });
		if (!sniffed) return { kind: "refused", error: "Could not recognize or validate this document format." };
		const extracted = await extractDocumentFromBytes(bytes, sniffed, name);
		if (!extracted.text.trim()) {
			return { kind: "refused", error: extracted.warnings[0] ?? "No extractable text was found in this document." };
		}
		const notice = extracted.warnings.length > 0 ? extracted.warnings.join(" ") : undefined;
		return { kind: "notes", text: extracted.text, ...(notice ? { notice } : {}) };
	}

	if (bytes.subarray(0, 8192).includes(0)) return { kind: "refused", error: "This file isn't plain text." };
	return { kind: "notes", text: new TextDecoder().decode(bytes) };
}

async function readNotesFile(file: File): Promise<NotesFile> {
	return readNotesBytes(file.name, new Uint8Array(await file.arrayBuffer()), file.type);
}

interface ImportQueueItem {
	requestIndex: number;
	filePath: string;
	read: () => Promise<NotesFile>;
}

export async function POST(request: Request) {
	const contentType = request.headers.get("content-type") ?? "";
	const queue: ImportQueueItem[] = [];

	if (contentType.includes("application/json")) {
		const body = (await request.json().catch(() => null)) as { libraryIds?: unknown; libraryRefs?: unknown } | null;
		const refs: LibraryRef[] = [
			...parseLibraryRefArray(body?.libraryRefs),
			...(Array.isArray(body?.libraryIds)
				? body.libraryIds
						.filter((id): id is string => isValidLibraryEntryId(id))
						.map((id): LibraryRef => ({ id, kind: id.startsWith("lib_d_") ? "folder" : "file" }))
				: []),
		];
		const uniqueRefs = parseLibraryRefArray(refs);
		if (uniqueRefs.length === 0) {
			return Response.json({ results: [], error: "No valid Study Library items selected." }, { status: 400 });
		}
		const sources = expandLibraryRefsToMaterialSources(uniqueRefs);
		if (sources.length === 0) {
			return Response.json({ results: [], error: "Selected Study Library folders contain no importable files." }, { status: 400 });
		}
		let totalBytes = 0;
		for (const [requestIndex, src] of sources.entries()) {
			const cleanPath = src.displayName.replace(/^library:\/\//, "");
			if (!src.readBytes) {
				queue.push({
					requestIndex,
					filePath: cleanPath,
					read: async () => ({ kind: "refused", error: src.unavailableReason ?? "Study Library item is unavailable." }),
				});
				continue;
			}
			let bytes: Uint8Array;
			try {
				bytes = src.readBytes();
			} catch (err) {
				const msg = err instanceof Error ? err.message : "Could not read Study Library file.";
				queue.push({ requestIndex, filePath: cleanPath, read: async () => ({ kind: "refused", error: msg }) });
				continue;
			}
			totalBytes += bytes.byteLength;
			if (totalBytes > MAX_IMPORT_BYTES) {
				return Response.json({ results: [], error: "Too big. Max 25 MB." }, { status: 413 });
			}
			const fileName = cleanPath.split("/").pop() ?? cleanPath;
			queue.push({
				requestIndex,
				filePath: cleanPath,
				read: () => readNotesBytes(fileName, bytes, src.mimeType),
			});
		}
	} else {
		let form: FormData;
		try {
			form = await readBoundedFormData(request, MAX_IMPORT_BODY_BYTES);
		} catch (err) {
			const oversized = err instanceof FormBodyLimitError;
			return Response.json({ results: [] as ImportResult[], error: oversized
				? "Import request is too large. Select fewer files."
				: "Could not read the upload. It may be incomplete; please select the files again." }, { status: oversized ? 413 : 400 });
		}
		const files = form.getAll("files").filter((f): f is File => f instanceof File);
		if (files.reduce((total, file) => total + file.size, 0) > MAX_IMPORT_BYTES) {
			return Response.json({ results: [] as ImportResult[], error: "Too big. Max 25 MB." }, { status: 413 });
		}
		if (files.length === 0) {
			return Response.json({ results: [] as ImportResult[], error: "no files" }, { status: 400 });
		}

		// PR198: folder-relative identity, matched to either browser filename form.
		// Validate every path before conversions, metadata writes, or model calls.
		const suppliedPaths = form.getAll("paths");
		if (suppliedPaths.length > 0 && (suppliedPaths.length !== files.length || suppliedPaths.some((p) => typeof p !== "string"))) {
			return Response.json({ results: [], error: "Invalid import paths" }, { status: 400 });
		}
		const paths = suppliedPaths.length > 0 ? suppliedPaths as string[] : files.map((f) => f.name);
		if (files.some((file, i) => !validNotesPath(paths[i]!, file.name))) {
			return Response.json({ results: [], error: "Import contains an unsafe or mismatched relative path" }, { status: 400 });
		}
		for (let requestIndex = 0; requestIndex < files.length; requestIndex++) {
			const file = files[requestIndex]!;
			queue.push({ requestIndex, filePath: paths[requestIndex]!, read: () => readNotesFile(file) });
		}
	}

	const results: ImportResult[] = [];
	const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
		for (;;) {
			const next = queue.shift();
			if (!next) return;
			const { requestIndex, filePath, read } = next;
			try {
				const notes = await read();
				if (notes.kind === "refused") {
					results.push({ filePath, requestIndex, outcome: "failed", ok: false, error: notes.error });
					continue;
				}
				const stats = await extraction.importNotes({ filePath, text: notes.text }, () => sourceDirectory.registerImport(filePath));
				results.push({ filePath, requestIndex, outcome: "completed", ok: true, stats, ...(notes.notice ? { notice: notes.notice } : {}) });
			} catch (err) {
				if (err instanceof ModelsNotConfiguredError) {
					results.push({ filePath, ok: false, requestIndex, outcome: "failed", error: err.envelope.error,
						code: "models_not_configured", missing: err.envelope.missing });
				} else if (err instanceof ProviderKeyMissingError) {
					results.push({ filePath, ok: false, requestIndex, outcome: "failed", error: err.envelope.error,
						code: PROVIDER_KEY_MISSING_CODE, provider: err.envelope.provider, slots: err.envelope.slots });
				} else {
					results.push({ filePath, requestIndex, ok: false,
						outcome: err instanceof NotesImportError ? err.outcome : "failed",
						...(err instanceof NotesImportError ? { stats: err.partialStats } : {}),
						error: err instanceof Error ? err.message : String(err) });
				}
			} finally { emit("sources-changed", {}); }
		}
	});
	await Promise.all(workers);
	return Response.json({ results });
}
