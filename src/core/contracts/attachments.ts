/**
 * Shared attachment storage contracts — browser-safe pure types, validation,
 * and filename/URL helpers. Re-exported via `@/src/core`.
 */

export const ATTACHMENT_SHA256_RE = /^[a-f0-9]{64}$/;

export const ATTACHMENT_IMAGE_MIME_TYPES = [
	"image/png",
	"image/jpeg",
	"image/webp",
	"image/gif",
] as const;

export const ATTACHMENT_PDF_MIME_TYPE = "application/pdf" as const;

export const ATTACHMENT_TEXT_MIME_TYPES = [
	"text/plain",
	"text/markdown",
	"text/x-tex",
	"text/csv",
	"text/tab-separated-values",
	"text/html",
	"text/xml",
	"text/css",
	"text/javascript",
	"text/typescript",
	"text/x-python",
	"text/x-java-source",
	"text/x-c",
	"text/x-c++",
	"text/x-csharp",
	"text/x-go",
	"text/x-rust",
	"text/x-r",
	"text/x-matlab",
	"text/x-shellscript",
	"text/x-sql",
	"text/x-rst",
	"text/x-org",
	"text/asciidoc",
	"application/json",
	"application/yaml",
	"application/toml",
] as const;

export const ATTACHMENT_DOCUMENT_MIME_TYPES = [
	"application/x-ipynb+json",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	"application/vnd.openxmlformats-officedocument.presentationml.presentation",
	"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	"application/vnd.oasis.opendocument.text",
	"application/vnd.oasis.opendocument.presentation",
	"application/epub+zip",
] as const;

export const ATTACHMENT_MIME_TYPES = [
	...ATTACHMENT_IMAGE_MIME_TYPES,
	ATTACHMENT_PDF_MIME_TYPE,
	...ATTACHMENT_TEXT_MIME_TYPES,
	...ATTACHMENT_DOCUMENT_MIME_TYPES,
] as const;

export type AttachmentMimeType = (typeof ATTACHMENT_MIME_TYPES)[number];
export type AttachmentKind = "image" | "pdf" | "text" | "document";

export const ATTACHMENT_TEXT_EXTENSIONS = [
	"md", "markdown", "txt", "tex", "sty", "cls", "bib",
	"rst", "org", "adoc", "asciidoc",
	"csv", "tsv", "json", "yaml", "yml", "toml", "xml", "sql",
	"html", "htm", "css", "scss",
	"py", "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx",
	"java", "c", "h", "cpp", "cc", "cxx", "hpp", "hh",
	"cs", "go", "rs", "r", "m", "sh", "bash", "zsh",
] as const;

export const ATTACHMENT_DOCUMENT_EXTENSIONS = [
	"ipynb", "docx", "pptx", "xlsx", "odt", "odp", "epub",
] as const;

export const ATTACHMENT_INPUT_ACCEPT = [
	"image/*",
	"application/pdf",
	".pdf",
	...ATTACHMENT_TEXT_EXTENSIONS.map((ext) => `.${ext}`),
	...ATTACHMENT_DOCUMENT_EXTENSIONS.map((ext) => `.${ext}`),
].join(",");

/** Exam task answer uploads: photos/scans, PDFs, Jupyter notebooks, and text/code solutions. */
export const EXAM_ANSWER_INPUT_ACCEPT = [
	"image/*",
	"application/pdf",
	".pdf",
	".ipynb",
	...ATTACHMENT_TEXT_EXTENSIONS.map((ext) => `.${ext}`),
].join(",");

// Aligned with lib/notes-import-limits.ts (25 MiB max file, 26 MiB multipart ceiling).
export const MAX_ATTACHMENT_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENT_PDF_BYTES = 25 * 1024 * 1024;
export const MAX_ATTACHMENT_TEXT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENT_DOCUMENT_BYTES = 25 * 1024 * 1024;

export interface AttachmentRef {
	id: string;
	filename: string;
	mimeType: AttachmentMimeType;
	sizeBytes: number;
	kind: AttachmentKind;
	url: string;
}

export interface AttachmentMetaRecord {
	id: string;
	filename: string;
	mimeType: AttachmentMimeType;
	sizeBytes: number;
	createdAt: string;
}

const MIME_EXTENSIONS: Record<AttachmentMimeType, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
	"image/gif": "gif",
	"application/pdf": "pdf",
	"text/plain": "txt",
	"text/markdown": "md",
	"text/x-tex": "tex",
	"text/csv": "csv",
	"text/tab-separated-values": "tsv",
	"text/html": "html",
	"text/xml": "xml",
	"text/css": "css",
	"text/javascript": "js",
	"text/typescript": "ts",
	"text/x-python": "py",
	"text/x-java-source": "java",
	"text/x-c": "c",
	"text/x-c++": "cpp",
	"text/x-csharp": "cs",
	"text/x-go": "go",
	"text/x-rust": "rs",
	"text/x-r": "r",
	"text/x-matlab": "m",
	"text/x-shellscript": "sh",
	"text/x-sql": "sql",
	"text/x-rst": "rst",
	"text/x-org": "org",
	"text/asciidoc": "adoc",
	"application/json": "json",
	"application/yaml": "yaml",
	"application/toml": "toml",
	"application/x-ipynb+json": "ipynb",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
	"application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
	"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
	"application/vnd.oasis.opendocument.text": "odt",
	"application/vnd.oasis.opendocument.presentation": "odp",
	"application/epub+zip": "epub",
};

const EXT_TO_MIME: Record<string, AttachmentMimeType> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	webp: "image/webp",
	gif: "image/gif",
	pdf: "application/pdf",
	txt: "text/plain",
	md: "text/markdown",
	markdown: "text/markdown",
	tex: "text/x-tex",
	sty: "text/x-tex",
	cls: "text/x-tex",
	bib: "text/x-tex",
	csv: "text/csv",
	tsv: "text/tab-separated-values",
	html: "text/html",
	htm: "text/html",
	xml: "text/xml",
	css: "text/css",
	scss: "text/css",
	js: "text/javascript",
	mjs: "text/javascript",
	cjs: "text/javascript",
	jsx: "text/javascript",
	ts: "text/typescript",
	mts: "text/typescript",
	cts: "text/typescript",
	tsx: "text/typescript",
	py: "text/x-python",
	java: "text/x-java-source",
	c: "text/x-c",
	h: "text/x-c",
	cpp: "text/x-c++",
	cc: "text/x-c++",
	cxx: "text/x-c++",
	hpp: "text/x-c++",
	hh: "text/x-c++",
	cs: "text/x-csharp",
	go: "text/x-go",
	rs: "text/x-rust",
	r: "text/x-r",
	m: "text/x-matlab",
	sh: "text/x-shellscript",
	bash: "text/x-shellscript",
	zsh: "text/x-shellscript",
	sql: "text/x-sql",
	rst: "text/x-rst",
	org: "text/x-org",
	adoc: "text/asciidoc",
	asciidoc: "text/asciidoc",
	json: "application/json",
	yaml: "application/yaml",
	yml: "application/yaml",
	toml: "application/toml",
	ipynb: "application/x-ipynb+json",
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	odt: "application/vnd.oasis.opendocument.text",
	odp: "application/vnd.oasis.opendocument.presentation",
	epub: "application/epub+zip",
};

const MIME_ALIASES: Record<string, AttachmentMimeType> = {
	"image/jpg": "image/jpeg",
	"text/x-markdown": "text/markdown",
	"application/x-tex": "text/x-tex",
	"application/x-latex": "text/x-tex",
	"text/x-latex": "text/x-tex",
	"application/javascript": "text/javascript",
	"application/x-javascript": "text/javascript",
	"text/jsx": "text/javascript",
	"application/typescript": "text/typescript",
	"text/tsx": "text/typescript",
	"text/x-typescript": "text/typescript",
	"text/x-script.python": "text/x-python",
	"application/x-python-code": "text/x-python",
	"application/sql": "text/x-sql",
	"application/x-sh": "text/x-shellscript",
	"text/x-yaml": "application/yaml",
	"application/x-yaml": "application/yaml",
	"text/yaml": "application/yaml",
	"text/x-toml": "application/toml",
	"application/xml": "text/xml",
	"text/x-ipynb+json": "application/x-ipynb+json",
	"text/x-asciidoc": "text/asciidoc",
	"text/x-csrc": "text/x-c",
	"text/x-c++src": "text/x-c++",
	"text/x-java": "text/x-java-source",
	"application/csv": "text/csv",
};

const TEXT_MIME_SET = new Set<string>(ATTACHMENT_TEXT_MIME_TYPES);
const DOCUMENT_MIME_SET = new Set<string>(ATTACHMENT_DOCUMENT_MIME_TYPES);
const IMAGE_MIME_SET = new Set<string>(ATTACHMENT_IMAGE_MIME_TYPES);

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export function isAttachmentSha256(id: unknown): id is string {
	return typeof id === "string" && ATTACHMENT_SHA256_RE.test(id);
}

export function normalizeAttachmentMimeType(mimeType: string): AttachmentMimeType | null {
	const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
	if (!base) return null;
	if (MIME_ALIASES[base]) return MIME_ALIASES[base]!;
	if ((ATTACHMENT_MIME_TYPES as readonly string[]).includes(base)) {
		return base as AttachmentMimeType;
	}
	return null;
}

export function attachmentExtensionOf(filename: string): string {
	const base = (filename.split(/[\\/]/).pop() ?? "").trim();
	const dot = base.lastIndexOf(".");
	if (dot <= 0 || dot >= base.length - 1) return "";
	return base.slice(dot + 1).toLowerCase();
}

export function attachmentMimeForFilename(filename: string): AttachmentMimeType | null {
	const ext = attachmentExtensionOf(filename);
	return ext ? (EXT_TO_MIME[ext] ?? null) : null;
}

export function isTextAttachmentMime(mimeType: string): boolean {
	const norm = normalizeAttachmentMimeType(mimeType);
	return norm !== null && TEXT_MIME_SET.has(norm);
}

export function isDocumentAttachmentMime(mimeType: string): boolean {
	const norm = normalizeAttachmentMimeType(mimeType);
	return norm !== null && DOCUMENT_MIME_SET.has(norm);
}

export function isImageAttachmentMime(mimeType: string): boolean {
	const norm = normalizeAttachmentMimeType(mimeType);
	return norm !== null && IMAGE_MIME_SET.has(norm);
}

export function isZipContainerAttachmentMime(mimeType: string): boolean {
	const norm = normalizeAttachmentMimeType(mimeType);
	return (
		norm === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
		norm === "application/vnd.openxmlformats-officedocument.presentationml.presentation" ||
		norm === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
		norm === "application/vnd.oasis.opendocument.text" ||
		norm === "application/vnd.oasis.opendocument.presentation" ||
		norm === "application/epub+zip"
	);
}

export function attachmentKindForMime(mimeType: string): AttachmentKind | null {
	const normalized = normalizeAttachmentMimeType(mimeType);
	if (!normalized) return null;
	if (normalized === ATTACHMENT_PDF_MIME_TYPE) return "pdf";
	if (IMAGE_MIME_SET.has(normalized)) return "image";
	if (TEXT_MIME_SET.has(normalized)) return "text";
	if (DOCUMENT_MIME_SET.has(normalized)) return "document";
	return null;
}

export function attachmentKindForFile(file: { name?: string; type?: string }): AttachmentKind | null {
	if (file.name) {
		const byName = attachmentMimeForFilename(file.name);
		if (byName) return attachmentKindForMime(byName);
	}
	if (file.type) {
		const byType = attachmentKindForMime(file.type);
		if (byType) return byType;
	}
	return null;
}

export function isExamAnswerAttachmentMime(mimeType: string, filename?: string): boolean {
	const norm = normalizeAttachmentMimeType(mimeType) ?? (filename ? attachmentMimeForFilename(filename) : null);
	if (!norm) return false;
	const kind = attachmentKindForMime(norm);
	return kind === "image" || kind === "pdf" || kind === "text" || norm === "application/x-ipynb+json";
}

export function attachmentMaxBytesForKind(kind: AttachmentKind): number {
	switch (kind) {
		case "pdf":
			return MAX_ATTACHMENT_PDF_BYTES;
		case "image":
			return MAX_ATTACHMENT_IMAGE_BYTES;
		case "text":
			return MAX_ATTACHMENT_TEXT_BYTES;
		case "document":
			return MAX_ATTACHMENT_DOCUMENT_BYTES;
	}
}

export function attachmentUrl(id: string): string {
	if (!isAttachmentSha256(id)) {
		throw new Error(`Invalid attachment SHA-256 id: ${String(id)}`);
	}
	return `/api/attachments/${id}`;
}

const WIN32_RESERVED_STEM_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function sanitizeAttachmentFilename(raw: string, mimeType: AttachmentMimeType): string {
	const defaultExt = MIME_EXTENSIONS[mimeType];
	const rawBase = (raw.split(/[\\/]/).pop() ?? "")
		.replace(/[\x00-\x1f\x7f]/g, "")
		.replace(/[<>:"/\\|?*]/g, "_")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^[.\s]+|[.\s]+$/g, "");

	if (!rawBase || rawBase === "." || rawBase === "..") {
		return `attachment.${defaultExt}`;
	}

	const lastDot = rawBase.lastIndexOf(".");
	const hasExt = lastDot > 0 && lastDot < rawBase.length - 1;
	let stem = (hasExt ? rawBase.slice(0, lastDot) : rawBase)
		.trim()
		.replace(/^[.\s]+|[.\s]+$/g, "");
	let ext = hasExt
		? rawBase.slice(lastDot + 1).replace(/[^a-zA-Z0-9]/g, "").toLowerCase().slice(0, 12)
		: defaultExt;

	if (!stem || WIN32_RESERVED_STEM_RE.test(stem)) stem = "attachment";
	if (!ext) ext = defaultExt;
	if (stem.length > 120) stem = stem.slice(0, 120).replace(/[.\s]+$/g, "") || "attachment";
	return `${stem}.${ext}`;
}

function isSafeStoredFilename(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0 || value.length > 255) return false;
	if (value === "." || value === "..") return false;
	if (/[\\/\x00-\x1f\x7f]/.test(value)) return false;
	return true;
}

export function parseAttachmentRef(raw: unknown): AttachmentRef {
	if (!isPlainRecord(raw)) throw new Error("AttachmentRef must be an object");
	if (!isAttachmentSha256(raw.id)) throw new Error("AttachmentRef.id must be a 64-char lowercase hex SHA-256");
	if (!isSafeStoredFilename(raw.filename)) throw new Error("AttachmentRef.filename is invalid");
	if (typeof raw.mimeType !== "string") throw new Error("AttachmentRef.mimeType must be a string");
	const mimeType = normalizeAttachmentMimeType(raw.mimeType);
	if (!mimeType || mimeType !== raw.mimeType) throw new Error(`Unsupported AttachmentRef.mimeType: ${raw.mimeType}`);
	const kind = attachmentKindForMime(mimeType)!;
	if (raw.kind !== kind) throw new Error("AttachmentRef.kind does not match mimeType");
	if (typeof raw.sizeBytes !== "number" || !Number.isSafeInteger(raw.sizeBytes) || raw.sizeBytes <= 0 || raw.sizeBytes > attachmentMaxBytesForKind(kind)) {
		throw new Error("AttachmentRef.sizeBytes is out of range");
	}
	const expectedUrl = attachmentUrl(raw.id);
	if (raw.url !== expectedUrl) throw new Error("AttachmentRef.url does not match id");
	return {
		id: raw.id,
		filename: raw.filename,
		mimeType,
		sizeBytes: raw.sizeBytes,
		kind,
		url: expectedUrl,
	};
}

export function parseAttachmentRefArray(raw: unknown, allowedKinds?: readonly AttachmentKind[]): AttachmentRef[] {
	if (!Array.isArray(raw)) throw new Error("Attachments must be an array");
	return raw.map((item) => {
		const ref = parseAttachmentRef(item);
		if (allowedKinds && !allowedKinds.includes(ref.kind)) {
			throw new Error(`Attachment kind "${ref.kind}" is not allowed here`);
		}
		return ref;
	});
}

export function parseAttachmentMetaRecord(raw: unknown): AttachmentMetaRecord {
	if (!isPlainRecord(raw)) throw new Error("AttachmentMetaRecord must be an object");
	if (!isAttachmentSha256(raw.id)) throw new Error("AttachmentMetaRecord.id must be a 64-char lowercase hex SHA-256");
	if (!isSafeStoredFilename(raw.filename)) throw new Error("AttachmentMetaRecord.filename is invalid");
	if (typeof raw.mimeType !== "string") throw new Error("AttachmentMetaRecord.mimeType must be a string");
	const mimeType = normalizeAttachmentMimeType(raw.mimeType);
	if (!mimeType || mimeType !== raw.mimeType) throw new Error(`Unsupported AttachmentMetaRecord.mimeType: ${raw.mimeType}`);
	const kind = attachmentKindForMime(mimeType)!;
	if (typeof raw.sizeBytes !== "number" || !Number.isSafeInteger(raw.sizeBytes) || raw.sizeBytes <= 0 || raw.sizeBytes > attachmentMaxBytesForKind(kind)) {
		throw new Error("AttachmentMetaRecord.sizeBytes is out of range");
	}
	if (typeof raw.createdAt !== "string" || !raw.createdAt || Number.isNaN(Date.parse(raw.createdAt))) {
		throw new Error("AttachmentMetaRecord.createdAt must be a valid ISO timestamp");
	}
	return {
		id: raw.id,
		filename: raw.filename,
		mimeType,
		sizeBytes: raw.sizeBytes,
		createdAt: raw.createdAt,
	};
}
