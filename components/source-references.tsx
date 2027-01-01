"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Element, ElementContent, Root as HastRoot } from "hast";
import { ArrowUpRight, CheckIcon, CopyIcon, FileTextIcon, MessageCircleQuestionIcon } from "lucide-react";
import {
	evaluateSourceReference,
	parseSourceReferenceHref,
	shortSourceName,
	sourceExcerptPageLabel,
	sourceRoleLabel,
	type SessionLibraryAccess,
	type SourceDocumentMeta,
	type SourceDocumentSnapshot,
	type SourceDocumentUnavailable,
	type SourceExcerpt,
	type SourceKind,
	type SourceResolution,
} from "@/src/core";
import { MenuShell } from "./menu-shell";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { cn } from "@/lib/utils";

export interface SourceReaderRequest {
	sourceKind: SourceKind;
	sourceId: string;
	displayName?: string;
	excerptId?: string;
	messageId?: string;
	opener?: HTMLElement | null;
	/** Monotonic opener token so reopening a source re-reads its current file version. */
	requestId?: number;
}

export interface SourceActionSource {
	sourceKind: SourceKind;
	sourceId: string;
	versionHash?: string;
}

export interface OpenSideQuestionArgs extends SourceActionSource {
	text: string;
	messageId?: string;
	anchor?: HTMLElement | null;
}

/** `null` means the access refresh failed; callers fail closed. */
export type AccessRefreshResult = SessionLibraryAccess | null | undefined;

export interface SourceReferencesContextValue {
	chatId?: string;
	excerpts: ReadonlyMap<string, SourceExcerpt>;
	access?: SessionLibraryAccess | null;
	sessionContext?: boolean;
	openReader: (request: SourceReaderRequest) => void;
	openSideQuestion?: (args: OpenSideQuestionArgs) => boolean | Promise<boolean>;
	askTutor?: (prompt: string, source: SourceActionSource) => void | boolean | Promise<void | boolean>;
	currentSegmentId?: string | null;
	/** Re-read the session's current Library permission before offering tutor actions. */
	refreshAccess?: () => Promise<AccessRefreshResult>;
}

export const SourceReferencesContext = createContext<SourceReferencesContextValue | null>(null);

export async function copySourceText(text: string): Promise<boolean> {
	if (!text) return false;
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		try {
			const area = document.createElement("textarea");
			area.value = text;
			area.setAttribute("readonly", "");
			area.style.position = "fixed";
			area.style.opacity = "0";
			document.body.appendChild(area);
			area.select();
			const ok = document.execCommand("copy");
			area.remove();
			return ok;
		} catch {
			return false;
		}
	}
}

async function fetchSourceDocument<T>(kind: SourceKind, id: string, metaOnly: boolean, signal?: AbortSignal): Promise<T | null> {
	const query = new URLSearchParams({ kind, id, ...(metaOnly ? { meta: "1" } : {}) });
	const response = await fetch(`/api/sources/document?${query.toString()}`, { cache: "no-store", signal });
	if (!response.ok) return null;
	return await response.json() as T;
}

export function useSourceMeta(kind: SourceKind, id: string, enabled = true) {
	const [state, setState] = useState<{ loading: boolean; meta: SourceDocumentMeta | null; error: boolean }>({ loading: enabled, meta: null, error: false });
	useEffect(() => {
		if (!enabled) {
			setState({ loading: false, meta: null, error: false });
			return;
		}
		const controller = new AbortController();
		setState({ loading: true, meta: null, error: false });
		void fetchSourceDocument<SourceDocumentMeta>(kind, id, true, controller.signal)
			.then((meta) => {
				if (controller.signal.aborted) return;
				setState({ loading: false, meta, error: meta === null });
			})
			.catch(() => {
				if (!controller.signal.aborted) setState({ loading: false, meta: null, error: true });
			});
		return () => controller.abort();
	}, [kind, id, enabled]);
	return state;
}

export function useSourceSnapshot(kind: SourceKind, id: string, enabled = true) {
	const [state, setState] = useState<{
		loading: boolean;
		document: SourceDocumentSnapshot | SourceDocumentUnavailable | null;
		error: boolean;
	}>({ loading: enabled, document: null, error: false });
	useEffect(() => {
		if (!enabled) {
			setState({ loading: false, document: null, error: false });
			return;
		}
		const controller = new AbortController();
		setState({ loading: true, document: null, error: false });
		void fetchSourceDocument<SourceDocumentSnapshot | SourceDocumentUnavailable>(kind, id, false, controller.signal)
			.then((document) => {
				if (controller.signal.aborted) return;
				setState({ loading: false, document, error: document === null });
			})
			.catch(() => {
				if (!controller.signal.aborted) setState({ loading: false, document: null, error: true });
			});
		return () => controller.abort();
	}, [kind, id, enabled]);
	return state;
}

/** Fresh per-source access state with latest-request-wins semantics. */
export function useFreshSourceAccess(
	baseAccess: SessionLibraryAccess | null | undefined,
	refreshAccess: (() => Promise<AccessRefreshResult>) | undefined,
	resetKey: string,
) {
	// Each session update supersedes earlier refreshes, even if access returns to the same value.
	const key = JSON.stringify(baseAccess);
	const revisionRef = useRef({ key, access: baseAccess });
	if (revisionRef.current.key !== key) revisionRef.current = { key, access: baseAccess };
	const revision = revisionRef.current;
	const [state, setState] = useState<{ status: "checking" | "ready" | "failed"; access?: SessionLibraryAccess; revision?: typeof revision }>(() => (
		refreshAccess ? { status: "checking" } : { status: "ready", access: baseAccess ?? undefined }
	));
	const sequence = useRef(0);
	const run = useCallback(async (): Promise<AccessRefreshResult> => {
		const id = ++sequence.current;
		if (!refreshAccess) {
			if (id === sequence.current) setState({ status: "ready", access: revisionRef.current.access ?? undefined });
			return revisionRef.current.access;
		}
		setState((previous) => ({ status: "checking", ...(previous.access ? { access: previous.access } : {}) }));
		try {
			const started = revisionRef.current;
			const result = await refreshAccess();
			if (id !== sequence.current) return null;
			if (result === null) {
				setState({ status: "failed", access: undefined });
				return null;
			}
			setState({ status: "ready", access: result ?? undefined, revision: started });
			return result;
		} catch {
			if (id !== sequence.current) return null;
			setState({ status: "failed", access: undefined });
			return null;
		}
	}, [refreshAccess]);
	useEffect(() => {
		if (!refreshAccess) return;
		void run();
		return () => { sequence.current++; };
	}, [run, refreshAccess, resetKey]);
	const currentAccess = state.revision === revision ? state.access : baseAccess ?? undefined;
	const hasRefresh = Boolean(refreshAccess);
	const status = hasRefresh ? state.status : "ready";
	return {
		loading: status === "checking",
		failed: status === "failed",
		effectiveAccess: hasRefresh
			? (status === "ready" ? currentAccess : undefined)
			: (baseAccess ?? undefined),
		recheck: run,
	};
}

export function sourcePageImageUrl(kind: SourceKind, id: string, page: number, version: string): string {
	const query = new URLSearchParams({ kind, id, page: String(page), version });
	return `/api/sources/page?${query.toString()}`;
}

export function sourcePreviewStatusDetail(status: string, loading: boolean): string {
	if (loading) return "Checking the current file…";
	switch (status) {
		case "ready": return "Ready to open in the reading panel.";
		case "revoked": return "Tutor access revoked for this session. Local reading still works.";
		case "version_changed": return "The file changed since this passage was read. The current version opens without a highlight.";
		case "unreadable": return "Unreadable — the file is missing or cannot be opened.";
		case "ambiguous": return "This passage appears more than once, so no highlight is chosen.";
		case "not_found": return "This passage was not found in the current version.";
		default: return "";
	}
}

/** A matching receipt alone cannot confirm that a visual passage was displayed. */
export function useVisualSource(result: SourceResolution | null) {
	const [render, setRender] = useState<{ snapshot: SourceDocumentSnapshot; page?: number; ok: boolean }>();
	const snapshot = result?.snapshot;
	const match = result?.match;
	if (!result || !snapshot || match?.status !== "exact" || !match.visual) return { resolution: result, pending: false };
	const page = match.page;
	const ok = render?.snapshot === snapshot && render.page === page ? render.ok : undefined;
	const handlers = {
		onLoad: () => setRender({ snapshot, page, ok: true }),
		onError: () => setRender({ snapshot, page, ok: false }),
	};
	const failed = ok === false || (!page && !snapshot.contentUrl);
	const resolution: SourceResolution = failed
		? { ...result, status: "unreadable", readability: "unreadable", canUseTutor: false, match: null, message: "The image or page could not be displayed." }
		: ok ? result : { ...result, match: null, canUseTutor: false };
	return { resolution, pending: !failed && ok === undefined, handlers, page };
}

export function SourcePreviewCard({ excerpt, anchor, messageId, onClose }: {
	excerpt: SourceExcerpt;
	anchor: HTMLElement | null;
	messageId?: string;
	onClose: () => void;
}) {
	const context = useContext(SourceReferencesContext);
	const { loading: metaLoading, meta } = useSourceMeta(excerpt.sourceKind, excerpt.sourceId, true);
	const accessState = useFreshSourceAccess(
		context?.access,
		context?.refreshAccess,
		`${excerpt.sourceKind}:${excerpt.sourceId}:${excerpt.id}`,
	);
	const effectiveAccess = accessState.effectiveAccess;
	const sessionContext = context?.sessionContext !== false;
	const needSnapshot = !metaLoading && meta?.status === "ok";
	const { loading: snapshotLoading, document: snapshotDocument, error: snapshotError } = useSourceSnapshot(
		excerpt.sourceKind,
		excerpt.sourceId,
		needSnapshot,
	);
	const snapshot = snapshotDocument && snapshotDocument.status === "ok" ? snapshotDocument : null;
	const resolutionMeta = useMemo<SourceDocumentMeta | null>(() => (
		snapshotDocument
			? snapshotDocument
			: snapshotError
				? { version: 1, status: "unreadable", sourceKind: excerpt.sourceKind, sourceId: excerpt.sourceId, reason: "The document could not be loaded." }
				: meta
	), [snapshotDocument, snapshotError, meta, excerpt.sourceKind, excerpt.sourceId]);
	const result = useMemo(
		() => evaluateSourceReference({ excerpt, meta: resolutionMeta, snapshot, access: effectiveAccess, sessionContext }),
		[excerpt, resolutionMeta, snapshot, effectiveAccess, sessionContext],
	);
	const visual = useVisualSource(result);
	const resolution = visual.resolution!;
	const snapshotUnavailable = Boolean(snapshotDocument && snapshotDocument.status !== "ok") || snapshotError;
	const fullLoading = metaLoading || accessState.loading || (needSnapshot && !snapshotDocument && !snapshotError) || snapshotLoading || visual.pending;
	const loading = fullLoading;
	const canOpen = !metaLoading && !snapshotUnavailable && resolution.canReadLocally;
	const canAsk = !fullLoading && !accessState.failed && resolution.canUseTutor && Boolean(context?.openSideQuestion) && Boolean(messageId ?? context?.currentSegmentId);
	const status = loading ? "loading" : resolution.status;
	const [copied, setCopied] = useState(false);
	const [askPending, setAskPending] = useState(false);
	const pageLabel = sourceExcerptPageLabel(excerpt);
	const visualImageUrl = (() => {
		if (!snapshot) return null;
		if (!excerpt.visual && excerpt.unit !== "image") return null;
		if (excerpt.unit === "image") return snapshot.contentUrl ?? null;
		return excerpt.page !== undefined ? sourcePageImageUrl(excerpt.sourceKind, excerpt.sourceId, excerpt.page, snapshot.versionHash) : null;
	})();
	const handleOpen = () => {
		if (!canOpen || !context) return;
		context.openReader({
			sourceKind: excerpt.sourceKind,
			sourceId: excerpt.sourceId,
			displayName: resolutionMeta?.status === "ok" ? resolutionMeta.displayName : excerpt.displayName,
			excerptId: excerpt.id,
			messageId,
			opener: anchor,
		});
		onClose();
	};
	const handleAsk = async () => {
		if (!canAsk || askPending || !context?.openSideQuestion) return;
		const text = excerpt.text || (pageLabel ? `${pageLabel} from ${excerpt.displayName}` : `Visual excerpt from ${excerpt.displayName}`);
		setAskPending(true);
		try {
			const opened = await context.openSideQuestion({
				text,
				messageId,
				anchor,
				sourceKind: excerpt.sourceKind,
				sourceId: excerpt.sourceId,
				versionHash: excerpt.versionHash,
			});
			if (opened) onClose();
			else void accessState.recheck();
		} catch {
			void accessState.recheck();
		} finally {
			setAskPending(false);
		}
	};
	const handleCopy = async () => {
		if (!excerpt.text) return;
		if (await copySourceText(excerpt.text)) setCopied(true);
	};
	const message = loading
		? "Checking the current file and passage…"
		: accessState.failed && resolution.status === "revoked"
			? "Tutor access could not be checked for this session. You can still read locally."
			: resolution.message || sourcePreviewStatusDetail(status, false);
	return (
		<div data-testid="source-preview" data-source-status={status} className="flex flex-col gap-2">
			<div className="flex items-start justify-between gap-2">
				<div className="min-w-0">
					<div className="truncate font-medium">{shortSourceName(excerpt.displayName)}</div>
					<div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
						<span>{sourceRoleLabel(excerpt.sourceKind)}</span>
						<span aria-hidden="true">·</span>
						<span>{pageLabel ?? "No page number"}</span>
						<span aria-hidden="true">·</span>
						<span className="truncate" title={excerpt.displayName}>{excerpt.displayName}</span>
					</div>
				</div>
				<button type="button" aria-label="Close source preview" className="rounded p-1 text-muted-foreground hover:text-foreground" onClick={onClose}>
					<span aria-hidden="true">×</span>
				</button>
			</div>
			{visualImageUrl ? (
				// eslint-disable-next-line @next/next/no-img-element
				<img
					key={snapshot?.versionHash}
					{...visual.handlers}
					data-testid="source-preview-image"
					src={visualImageUrl}
					alt={`${shortSourceName(excerpt.displayName)}${pageLabel ? ` — ${pageLabel}` : ""}`}
					className="max-h-48 w-auto max-w-full rounded border object-contain"
				/>
			) : null}
			{excerpt.text ? (
				<blockquote data-testid="source-preview-excerpt" className="max-h-40 overflow-auto whitespace-pre-wrap border-l-2 border-muted-foreground/30 pl-2 text-sm">{excerpt.text}</blockquote>
			) : (
				<p className="text-xs text-muted-foreground">{pageLabel ? `Visual source (${pageLabel}).` : "Visual source (no page number)."}</p>
			)}
			<p
				data-testid="source-preview-status"
				data-source-status={status}
				role="status"
				className={cn(
					"text-xs",
					status === "ready" && "text-muted-foreground",
					(status === "revoked" || status === "version_changed" || status === "ambiguous" || status === "not_found") && "text-[var(--lh-warning)]",
					status === "unreadable" && "text-destructive",
				)}
			>
				{message}
			</p>
			<div className="flex flex-wrap items-center gap-1.5">
				<button
					type="button"
					data-testid="source-preview-open"
					disabled={!canOpen}
					onClick={handleOpen}
					className="inline-flex min-h-8 items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
				>
					<ArrowUpRight aria-hidden="true" className="size-3.5" />Open in reading panel
				</button>
				{canAsk ? (
					<button
						type="button"
						data-testid="source-preview-side-question"
						disabled={askPending}
						onClick={() => void handleAsk()}
						className="inline-flex min-h-8 items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-accent"
					>
						<MessageCircleQuestionIcon aria-hidden="true" className="size-3.5" />Ask side question
					</button>
				) : null}
				{excerpt.text ? (
					<button
						type="button"
						data-testid="source-preview-copy"
						onClick={() => void handleCopy()}
						className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
					>
						{copied ? <CheckIcon aria-hidden="true" className="size-3.5" /> : <CopyIcon aria-hidden="true" className="size-3.5" />}
						{copied ? "Copied" : "Copy excerpt"}
					</button>
				) : null}
			</div>
		</div>
	);
}

/** Subtle inline source reference in rendered tutor prose. Only receipts from
 *  actual read_material_pages results resolve; unknown links stay plain text. */
export function SourceReferenceLink({ href, children, className }: { href: string; children?: ReactNode; className?: string }) {
	const context = useContext(SourceReferencesContext);
	const controller = useOptionalInteractionLayers();
	const reference = parseSourceReferenceHref(href);
	const excerpt = reference && context ? context.excerpts.get(reference.excerptId) : undefined;
	const [open, setOpen] = useState(false);
	const labelRef = useRef<HTMLButtonElement>(null);
	const cardRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!open) return;
		const inside = (node: EventTarget | null) => node instanceof Node && (!!labelRef.current?.contains(node) || !!cardRef.current?.contains(node));
		const onPointerDown = (event: PointerEvent) => {
			if (isInteractionScopeEligible(cardRef.current, controller) && !inside(event.target)) setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open, controller]);
	if (!reference || !excerpt || !context) {
		return <span className={className}>{children}</span>;
	}
	const pageLabel = sourceExcerptPageLabel(excerpt);
	const name = shortSourceName(excerpt.displayName);
	const aria = `Open source preview: ${name}${pageLabel ? `, ${pageLabel.toLowerCase()}` : ""}`;
	return (
		<span className="inline-flex align-baseline" data-source-reference={excerpt.id}>
			<button
				ref={labelRef}
				type="button"
				aria-label={aria}
				aria-expanded={open}
				title={`${excerpt.displayName}${pageLabel ? ` · ${pageLabel}` : ""}`}
				className="mx-0.5 inline-flex items-center gap-0.5 rounded-sm px-0.5 align-super text-[11px] font-medium leading-none text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-2"
				onPointerDown={(event) => event.preventDefault()}
				onClick={(event) => { event.preventDefault(); setOpen((current) => !current); }}
			>
				<FileTextIcon aria-hidden="true" className="size-3" />
				<span>{pageLabel ? `Source p. ${excerpt.page}` : "Source"}</span>
			</button>
			{open ? (
				<MenuShell
					anchorRef={labelRef}
					onClose={() => { setOpen(false); return "closed"; }}
					testid="source-preview-popover"
					preferredSide="up"
					align="left"
					menuClass="w-[min(26rem,calc(100vw-1rem))] rounded-xl border bg-popover p-3 text-sm shadow-xl"
				>
					<div ref={cardRef}>
						<SourcePreviewCard
							excerpt={excerpt}
							anchor={labelRef.current}
							messageId={labelRef.current?.closest<HTMLElement>("[data-source-message-id]")?.dataset.sourceMessageId}
							onClose={() => setOpen(false)}
						/>
					</div>
				</MenuShell>
			) : null}
		</span>
	);
}

/** Rehype bridge: only canonical source links become a dedicated element;
 *  ordinary anchors stay Streamdown's default (link safety + incomplete links). */
export function rehypeSourceReferences() {
	return (tree: HastRoot) => {
		const visit = (node: HastRoot | Element) => {
			const next: ElementContent[] = [];
			for (const child of node.children as ElementContent[]) {
				if (child.type === "element" && child.tagName === "a") {
					const href = typeof child.properties?.href === "string" ? child.properties.href : "";
					if (href.startsWith("lh-source:")) {
						next.push({
							type: "element",
							tagName: "lh-source-ref",
							properties: { href },
							children: child.children,
						} as Element);
						continue;
					}
				}
				if (child.type === "element") visit(child);
				next.push(child);
			}
			node.children = next;
		};
		visit(tree);
	};
}

export function SourceReferenceNode({ children, className, node }: {
	children?: ReactNode;
	className?: string;
	node?: { properties?: Record<string, unknown> };
}) {
	const href = typeof node?.properties?.href === "string" ? node.properties.href : "";
	return <SourceReferenceLink href={href} className={className}>{children}</SourceReferenceLink>;
}
