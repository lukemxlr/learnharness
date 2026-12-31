"use client";

import React, { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, CheckIcon, CopyIcon, FileTextIcon, MessageCircleQuestionIcon } from "lucide-react";
import {
	evaluateSourceMeta,
	parseSourceReferenceHref,
	shortSourceName,
	sourcePageLabel,
	sourceRoleLabel,
	type SessionLibraryAccess,
	type SourceDocumentMeta,
	type SourceDocumentSnapshot,
	type SourceDocumentUnavailable,
	type SourceExcerpt,
	type SourceKind,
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

export interface OpenSideQuestionArgs {
	text: string;
	messageId?: string;
	anchor?: HTMLElement | null;
}

export interface SourceReferencesContextValue {
	chatId?: string;
	excerpts: ReadonlyMap<string, SourceExcerpt>;
	access?: SessionLibraryAccess | null;
	sessionContext?: boolean;
	openReader: (request: SourceReaderRequest) => void;
	openSideQuestion?: (args: OpenSideQuestionArgs) => boolean;
	askTutor?: (prompt: string) => void;
	currentSegmentId?: string | null;
	/** Re-read the session's current Library permission before offering tutor actions. */
	refreshAccess?: () => Promise<SessionLibraryAccess | undefined>;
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
	const [state, setState] = useState<{ loading: boolean; meta: SourceDocumentMeta | null }>({ loading: enabled, meta: null });
	useEffect(() => {
		if (!enabled) {
			setState({ loading: false, meta: null });
			return;
		}
		const controller = new AbortController();
		setState({ loading: true, meta: null });
		void fetchSourceDocument<SourceDocumentMeta>(kind, id, true, controller.signal)
			.then((meta) => { if (!controller.signal.aborted) setState({ loading: false, meta }); })
			.catch(() => { if (!controller.signal.aborted) setState({ loading: false, meta: null }); });
		return () => controller.abort();
	}, [kind, id, enabled]);
	return state;
}

export function useSourceSnapshot(kind: SourceKind, id: string, enabled = true) {
	const [state, setState] = useState<{
		loading: boolean;
		document: SourceDocumentSnapshot | SourceDocumentUnavailable | null;
	}>({ loading: enabled, document: null });
	useEffect(() => {
		if (!enabled) {
			setState({ loading: false, document: null });
			return;
		}
		const controller = new AbortController();
		setState({ loading: true, document: null });
		void fetchSourceDocument<SourceDocumentSnapshot | SourceDocumentUnavailable>(kind, id, false, controller.signal)
			.then((document) => { if (!controller.signal.aborted) setState({ loading: false, document }); })
			.catch(() => { if (!controller.signal.aborted) setState({ loading: false, document: null }); });
		return () => controller.abort();
	}, [kind, id, enabled]);
	return state;
}

export function sourcePreviewStatusDetail(status: string, loading: boolean): string {
	if (loading) return "Checking the current file…";
	switch (status) {
		case "ready": return "Ready to open in the reading panel.";
		case "revoked": return "Tutor access revoked for this session. Local reading still works.";
		case "version_changed": return "The file changed since this passage was read. No highlight will be guessed.";
		case "unreadable": return "Unreadable — the file is missing or cannot be opened.";
		case "ambiguous": return "This passage appears more than once, so no highlight is chosen.";
		case "not_found": return "This passage was not found in the current version.";
		default: return "";
	}
}

export function SourcePreviewCard({ excerpt, anchor, messageId, onClose }: {
	excerpt: SourceExcerpt;
	anchor: HTMLElement | null;
	messageId?: string;
	onClose: () => void;
}) {
	const context = useContext(SourceReferencesContext);
	const { loading: metaLoading, meta } = useSourceMeta(excerpt.sourceKind, excerpt.sourceId, true);
	const [accessChecked, setAccessChecked] = useState(!context?.refreshAccess);
	const refreshAccess = context?.refreshAccess;
	useEffect(() => {
		let live = true;
		setAccessChecked(!refreshAccess);
		if (!refreshAccess) return;
		void refreshAccess().catch(() => undefined).finally(() => { if (live) setAccessChecked(true); });
		return () => { live = false; };
	}, [refreshAccess]);
	const loading = metaLoading || !accessChecked;
	const resolution = useMemo(
		() => evaluateSourceMeta({ excerpt, meta, access: context?.access, sessionContext: context?.sessionContext !== false }),
		[excerpt, meta, context?.access, context?.sessionContext],
	);
	const [copied, setCopied] = useState(false);
	const pageLabel = sourcePageLabel(excerpt.page);
	const canOpen = !loading && resolution.canReadLocally;
	const canAsk = !loading && resolution.canUseTutor && Boolean(context?.openSideQuestion) && Boolean(messageId ?? context?.currentSegmentId);
	const status = loading ? "loading" : resolution.status;
	const handleOpen = () => {
		if (!canOpen || !context) return;
		context.openReader({
			sourceKind: excerpt.sourceKind,
			sourceId: excerpt.sourceId,
			displayName: meta?.status === "ok" ? meta.displayName : excerpt.displayName,
			excerptId: excerpt.id,
			messageId,
			opener: anchor,
		});
		onClose();
	};
	const handleAsk = () => {
		if (!canAsk || !context?.openSideQuestion) return;
		const text = excerpt.text || `${pageLabel ?? "Passage"} from ${excerpt.displayName}`;
		const opened = context.openSideQuestion({ text, messageId, anchor });
		if (opened) onClose();
	};
	const handleCopy = async () => {
		if (!excerpt.text) return;
		if (await copySourceText(excerpt.text)) setCopied(true);
	};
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
			{excerpt.text ? (
				<blockquote data-testid="source-preview-excerpt" className="max-h-40 overflow-auto whitespace-pre-wrap border-l-2 border-muted-foreground/30 pl-2 text-sm">{excerpt.text}</blockquote>
			) : (
				<p className="text-xs text-muted-foreground">{pageLabel ? `Visual source (${pageLabel}).` : "Visual source (no text excerpt)."}</p>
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
				{loading ? sourcePreviewStatusDetail(status, true) : (resolution.message || sourcePreviewStatusDetail(status, false))}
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
						onClick={handleAsk}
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
	const pageLabel = sourcePageLabel(excerpt.page);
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

/** Markdown anchor override: source links become subtle chips; ordinary links
 *  keep normal anchor semantics. */
export function MarkdownLink({ href, children, className, node: _node, ...rest }: React.ComponentProps<"a"> & { node?: unknown }) {
	if (href && href.startsWith("lh-source:")) {
		return <SourceReferenceLink href={href} className={className}>{children}</SourceReferenceLink>;
	}
	const classes = cn("wrap-anywhere font-medium text-primary underline", className);
	if (!href) return <span className={classes}>{children}</span>;
	return (
		<a
			className={classes}
			data-streamdown="link"
			href={href}
			rel="noreferrer"
			target="_blank"
			{...rest}
		>
			{children}
		</a>
	);
}
