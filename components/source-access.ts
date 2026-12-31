import {
	isLibrarySourceAllowed,
	type SessionLibraryAccess,
	type SourceDocumentMeta,
	type SourceKind,
} from "@/src/core";

/** `null` means the refresh failed; callers must fail closed. */
export type RefreshedAccess = SessionLibraryAccess | null | undefined;

export type SourceFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface LibraryAccessRefreshRunner {
	refresh: () => Promise<RefreshedAccess>;
	cancel: () => void;
}

/**
 * Serializes session-access refreshes. Only the newest response may update
 * state; an older grant arriving late resolves null and is never applied.
 */
export function createLibraryAccessRefreshRunner(input: {
	chatId: string;
	onAccess: (access: SessionLibraryAccess | undefined) => void;
	fetchImpl?: SourceFetch;
}): LibraryAccessRefreshRunner {
	let sequence = 0;
	let controller: AbortController | null = null;
	return {
		async refresh() {
			const id = ++sequence;
			controller?.abort();
			const own = new AbortController();
			controller = own;
			try {
				const fetchImpl = input.fetchImpl ?? fetch;
				const response = await fetchImpl(`/api/chats/${encodeURIComponent(input.chatId)}`, {
					cache: "no-store",
					signal: own.signal,
				});
				if (!response.ok) throw new Error("Session access could not be refreshed.");
				const payload = await response.json() as { settings?: { libraryAccess?: SessionLibraryAccess } };
				if (id !== sequence) return null;
				const next = payload?.settings?.libraryAccess;
				input.onAccess(next);
				return next;
			} catch {
				if (id !== sequence) return null;
				input.onAccess(undefined);
				return null;
			}
		},
		cancel() {
			sequence++;
			controller?.abort();
			controller = null;
		},
	};
}

function isSourceDocumentMeta(value: unknown): value is SourceDocumentMeta {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const status = (value as { status?: unknown }).status;
	return status === "ok" || status === "missing" || status === "unreadable" || status === "unsupported";
}

export async function fetchFreshSourceMeta(
	kind: SourceKind,
	id: string,
	options: { fetchImpl?: SourceFetch; signal?: AbortSignal } = {},
): Promise<SourceDocumentMeta | null> {
	try {
		const query = new URLSearchParams({ kind, id, meta: "1" });
		const response = await (options.fetchImpl ?? fetch)(`/api/sources/document?${query.toString()}`, {
			cache: "no-store",
			signal: options.signal,
		});
		if (!response.ok) return null;
		const meta = await response.json() as unknown;
		return isSourceDocumentMeta(meta) ? meta : null;
	} catch {
		return null;
	}
}

export function isSourceTutorAccessAllowed(input: {
	sourceKind: SourceKind;
	sourceId: string;
	versionHash?: string;
	access: RefreshedAccess;
	meta: SourceDocumentMeta | null;
}): boolean {
	if (input.access === null) return false;
	if (!input.meta || input.meta.status !== "ok") return false;
	if (input.versionHash && input.meta.versionHash !== input.versionHash) return false;
	if (input.sourceKind === "attachment") return true;
	return isLibrarySourceAllowed(input.access, input.meta.libraryAncestorIds);
}

/** Fresh per-click check: current session approval + current document metadata. */
export async function authorizeFreshSourceTutorAccess(input: {
	sourceKind: SourceKind;
	sourceId: string;
	versionHash?: string;
	refreshAccess: () => Promise<RefreshedAccess>;
	fetchMeta?: () => Promise<SourceDocumentMeta | null>;
}): Promise<boolean> {
	const [access, meta] = await Promise.all([
		input.refreshAccess().catch(() => null),
		(input.fetchMeta ?? (() => fetchFreshSourceMeta(input.sourceKind, input.sourceId)))().catch(() => null),
	]);
	return isSourceTutorAccessAllowed({
		sourceKind: input.sourceKind,
		sourceId: input.sourceId,
		versionHash: input.versionHash,
		access,
		meta,
	});
}
