"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeftIcon, CheckIcon, CopyIcon, FileTextIcon, Loader2Icon, MessageCircleQuestionIcon, XIcon } from "lucide-react";
import {
	evaluateSourceReference,
	isLibrarySourceAllowed,
	shortSourceName,
	sourceAvailabilityStatus,
	sourceExcerptPageLabel,
	sourceNoteKey,
	sourcePageLabel,
	sourceRoleLabel,
	type SessionLibraryAccess,
	type SourceDocumentSnapshot,
	type SourceDocumentUnavailable,
	type SourceExcerpt,
	type SourceKind,
} from "@/src/core";
import { cn } from "@/lib/utils";
import {
	copySourceText,
	sourcePageImageUrl,
	useFreshSourceAccess,
	useVisualSource,
	useSourceSnapshot,
	type AccessRefreshResult,
	type OpenSideQuestionArgs,
	type SourceActionSource,
} from "./source-references";

export interface DocumentReaderPanelProps {
	sourceKind: SourceKind;
	sourceId: string;
	excerpt?: SourceExcerpt | null;
	access?: SessionLibraryAccess | null;
	sessionContext?: boolean;
	statementMessageId?: string;
	hasReadExcerpt?: boolean;
	mode?: "session" | "library";
	sessionPanel?: ReactNode;
	onBackToStatement?: () => void;
	onAskTutor?: (prompt: string, source: SourceActionSource) => void | boolean | Promise<void | boolean>;
	onAskSideQuestion?: (args: OpenSideQuestionArgs) => boolean | Promise<boolean>;
	onClose?: () => void;
	onTitleChange?: (displayName: string) => void;
	refreshAccess?: () => Promise<AccessRefreshResult>;
}

function quoteLines(text: string): string {
	return text.split(/\r?\n/).map((line) => `> ${line.trim()}`).join("\n");
}

function HighlightedText({ text, start, end, markRef }: { text: string; start?: number; end?: number; markRef?: React.Ref<HTMLElement> }) {
	if (start === undefined || end === undefined || start < 0 || end <= start || end > text.length) return <>{text}</>;
	return (
		<>
			{text.slice(0, start)}
			<mark ref={markRef as React.Ref<HTMLElement>} data-testid="source-highlight" className="rounded-sm bg-primary/25 px-0.5 text-foreground">
				{text.slice(start, end)}
			</mark>
			{text.slice(end)}
		</>
	);
}

function statusTone(status: string): string {
	if (status === "unreadable") return "border-destructive/40 bg-destructive/10 text-destructive";
	if (status === "revoked" || status === "version_changed" || status === "ambiguous" || status === "not_found") return "border-[var(--lh-warning)]/40 bg-[var(--lh-warning)]/10 text-[var(--lh-warning)]";
	if (status === "ready" || status === "read") return "border-[var(--lh-success)]/40 bg-[var(--lh-success)]/10 text-[var(--lh-success)]";
	return "border-border/70 bg-muted/40 text-muted-foreground";
}

export function DocumentReaderPanel({
	sourceKind,
	sourceId,
	excerpt = null,
	access,
	sessionContext = false,
	statementMessageId,
	hasReadExcerpt = false,
	mode = "session",
	sessionPanel,
	onBackToStatement,
	onAskTutor,
	onAskSideQuestion,
	onClose,
	onTitleChange,
	refreshAccess,
}: DocumentReaderPanelProps) {
	const { loading, document, error: documentError } = useSourceSnapshot(sourceKind, sourceId);
	const accessState = useFreshSourceAccess(access, refreshAccess, `${sourceKind}:${sourceId}:${excerpt?.id ?? ""}`);
	const effectiveAccess = accessState.effectiveAccess;
	const unavailable: SourceDocumentUnavailable | null = document && document.status !== "ok"
		? document
		: (document === null && !loading) || documentError
			? { version: 1, status: "unreadable", sourceKind, sourceId, reason: "The document could not be loaded." }
			: null;
	const snapshot: SourceDocumentSnapshot | null = document && document.status === "ok" ? document : null;
	const result = useMemo(
		() => (excerpt ? evaluateSourceReference({
			excerpt,
			meta: document,
			snapshot,
			access: effectiveAccess,
			sessionContext,
		}) : null),
		[excerpt, document, snapshot, effectiveAccess, sessionContext],
	);
	const visual = useVisualSource(result);
	const resolution = visual.resolution;
	const readable = Boolean(snapshot);
	const allowed = !sessionContext || sourceKind === "attachment" || isLibrarySourceAllowed(effectiveAccess, snapshot?.libraryAncestorIds);
	const statusLoading = loading || accessState.loading || visual.pending;
	const availability = statusLoading
		? "loading"
		: excerpt
			? resolution?.status ?? "ready"
			: !readable
				? "unreadable"
				: !sessionContext
					? "local"
					: sourceAvailabilityStatus({ readable, allowed, hasReadExcerpt });
	const displayName = snapshot?.displayName ?? excerpt?.displayName ?? unavailable?.displayName ?? shortSourceName(sourceId);
	const name = snapshot?.name ?? shortSourceName(displayName);
	useEffect(() => {
		if (snapshot?.displayName) onTitleChange?.(snapshot.displayName);
	}, [snapshot?.displayName, onTitleChange]);
	const pageLabel = excerpt ? sourceExcerptPageLabel(excerpt) : null;
	const notice = !statusLoading
		? accessState.failed
			? "Tutor access could not be checked for this session. You can still read locally."
			: resolution && resolution.status !== "ready" ? resolution.message : null
		: null;
	const showDocument = readable && (!excerpt || resolution?.canReadLocally);
	const highlight = resolution?.match?.status === "exact" ? resolution.match : null;
	const canUseTutor = Boolean(onAskTutor || onAskSideQuestion) && !loading && !accessState.loading && !accessState.failed && readable
		&& (excerpt ? Boolean(resolution?.canUseTutor) : Boolean(allowed));

	const rootRef = useRef<HTMLDivElement>(null);
	const [note, setNote] = useState("");
	const [noteReady, setNoteReady] = useState(false);
	const noteKey = sourceNoteKey(sourceKind, sourceId);
	useEffect(() => {
		setNoteReady(false);
		try {
			setNote(window.localStorage.getItem(noteKey) ?? "");
		} catch {
			setNote("");
		}
		setNoteReady(true);
	}, [noteKey]);
	const saveNote = useCallback((next: string) => {
		setNote(next);
		try {
			if (next) window.localStorage.setItem(noteKey, next);
			else window.localStorage.removeItem(noteKey);
		} catch { /* local storage unavailable: keep the in-memory note */ }
	}, [noteKey]);

	const [copiedExcerpt, setCopiedExcerpt] = useState(false);
	const [selection, setSelection] = useState("");
	const [selectionFeedback, setSelectionFeedback] = useState("");
	const articleRef = useRef<HTMLDivElement>(null);
	const captureSelection = useCallback(() => {
		const selectionObject = typeof window !== "undefined" ? window.getSelection() : null;
		if (!selectionObject || selectionObject.isCollapsed || selectionObject.rangeCount === 0) {
			setSelection("");
			return;
		}
		const text = selectionObject.toString().trim();
		const article = articleRef.current;
		const anchorNode = selectionObject.anchorNode;
		const focusNode = selectionObject.focusNode;
		if (!text || !article || !anchorNode || !focusNode || !article.contains(anchorNode) || !article.contains(focusNode)) {
			setSelection("");
			return;
		}
		setSelection(text.slice(0, 4000));
		setSelectionFeedback("");
	}, []);

	useEffect(() => {
		setSelection("");
		setSelectionFeedback("");
		setActionPending(false);
	}, [sourceKind, sourceId, excerpt?.id]);

	useEffect(() => {
		if (!showDocument) return;
		const doc = articleRef.current?.ownerDocument;
		if (!doc || typeof doc.addEventListener !== "function") return;
		doc.addEventListener("selectionchange", captureSelection);
		return () => doc.removeEventListener("selectionchange", captureSelection);
	}, [showDocument, loading, captureSelection]);

	useEffect(() => {
		if (!showDocument || loading) return;
		const frame = requestAnimationFrame(() => {
			const root = rootRef.current;
			if (!root) return;
			const mark = root.querySelector<HTMLElement>('[data-testid="source-highlight"]');
			const page = highlight?.page ? root.querySelector<HTMLElement>(`[data-page="${highlight.page}"]`) : null;
			const target = mark ?? page;
			if (target && typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "center" });
		});
		return () => cancelAnimationFrame(frame);
	}, [showDocument, loading, highlight?.status === "exact" ? highlight.page : undefined, highlight?.status === "exact" ? highlight.start : undefined, highlight?.status === "exact" ? highlight.end : undefined, excerpt?.id, sourceId]);

	const copyExcerpt = async () => {
		if (!excerpt?.text) return;
		if (await copySourceText(excerpt.text)) {
			setCopiedExcerpt(true);
			window.setTimeout(() => setCopiedExcerpt(false), 1800);
		}
	};
	const addTextToNote = (text: string) => {
		const trimmed = text.trim();
		if (!trimmed) return;
		const quoted = quoteLines(trimmed);
		const next = note.trim() ? `${note.replace(/\s+$/, "")}\n\n${quoted}` : quoted;
		saveNote(next);
		setSelectionFeedback("Added to notes");
	};
	const copySelection = async () => {
		if (!selection) return;
		if (await copySourceText(selection)) setSelectionFeedback("Copied");
	};
	const [actionPending, setActionPending] = useState(false);
	const actionVersionHash = excerpt?.versionHash ?? snapshot?.versionHash;
	const actionSource: SourceActionSource = { sourceKind, sourceId, ...(actionVersionHash ? { versionHash: actionVersionHash } : {}) };
	const askTutorAboutSelection = async () => {
		if (!selection || !canUseTutor || !onAskTutor || actionPending) return;
		const label = `${shortSourceName(displayName)}${pageLabel ? ` (${pageLabel})` : ""}`;
		setActionPending(true);
		try {
			const accepted = await onAskTutor(`Explain this passage from ${label}:\n\n${quoteLines(selection)}`, actionSource);
			if (accepted === false) {
				setSelectionFeedback("Tutor access is not available for this source.");
				void accessState.recheck();
			} else {
				setSelectionFeedback("Added to your input");
			}
		} catch {
			setSelectionFeedback("Tutor access could not be checked.");
			void accessState.recheck();
		} finally {
			setActionPending(false);
		}
	};
	const askSideAboutSelection = async () => {
		if (!selection || !canUseTutor || !onAskSideQuestion || actionPending) return;
		setActionPending(true);
		try {
			const opened = await onAskSideQuestion({ text: selection, messageId: statementMessageId, ...actionSource });
			if (opened) setSelectionFeedback("Opened side question");
			else {
				setSelectionFeedback("Tutor access is not available for this source.");
				void accessState.recheck();
			}
		} catch {
			setSelectionFeedback("Tutor access could not be checked.");
			void accessState.recheck();
		} finally {
			setActionPending(false);
		}
	};

	const statusText = statusLoading
		? "Loading document…"
		: excerpt
			? (resolution?.status === "ready" ? "Source verified" : resolution?.status === "revoked" ? "Tutor access revoked" : resolution?.status === "version_changed" ? "Version changed" : resolution?.status === "unreadable" ? "Unreadable" : resolution?.status === "ambiguous" ? "Passage ambiguous" : "Passage not found")
			: availability === "read" ? "Read by the tutor" : availability === "unread" ? "Not yet read by the tutor" : availability === "revoked" ? "Tutor access revoked" : availability === "unreadable" ? "Unreadable" : "Local reading";

	return (
		<div ref={rootRef} data-testid="document-reader-panel" data-source-status={availability} data-reader-mode={mode} className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
			<div className="flex shrink-0 items-start justify-between gap-2 border-b px-3 py-2">
				<div className="min-w-0">
					<div className="flex items-center gap-1.5">
						<FileTextIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
						<span className="truncate text-sm font-medium" title={displayName}>{name}</span>
					</div>
					<div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
						<span>{sourceRoleLabel(sourceKind)}</span>
						{pageLabel ? <><span aria-hidden="true">·</span><span>{pageLabel}</span></> : excerpt ? <><span aria-hidden="true">·</span><span>No page number</span></> : null}
						<span
							data-testid="source-reader-status"
							data-source-status={availability}
							className={cn("rounded-full border px-2 py-0.5 font-medium", statusTone(availability))}
						>
							{statusText}
						</span>
					</div>
				</div>
				<div className="flex shrink-0 items-center gap-1">
					{onBackToStatement ? (
						<button
							type="button"
							data-testid="source-back-to-statement"
							onClick={onBackToStatement}
							className="inline-flex min-h-8 items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-accent"
						>
							<ArrowLeftIcon aria-hidden="true" className="size-3.5" />Back to statement
						</button>
					) : null}
					{onClose ? (
						<button type="button" aria-label="Close document reader" title="Close document reader" className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground" onClick={onClose}>
							<XIcon aria-hidden="true" className="size-4" />
						</button>
					) : null}
				</div>
			</div>

			{sessionPanel ? <div className="shrink-0 border-b bg-card/50 px-3 py-2">{sessionPanel}</div> : null}

			{excerpt ? (
				<div className="shrink-0 space-y-1.5 border-b px-3 py-2" data-testid="source-excerpt-card">
					<div className="flex items-center justify-between gap-2">
						<span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{pageLabel ?? "Read excerpt — no page number"}</span>
						{excerpt.text ? (
							<div className="flex items-center gap-1">
								<button
									type="button"
									data-testid="source-excerpt-to-notes"
									onClick={() => addTextToNote(excerpt.text)}
									className="inline-flex min-h-8 items-center rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
								>
									Add to notes
								</button>
								<button
									type="button"
									data-testid="source-copy-excerpt"
									onClick={() => void copyExcerpt()}
									className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
								>
									{copiedExcerpt ? <CheckIcon aria-hidden="true" className="size-3.5" /> : <CopyIcon aria-hidden="true" className="size-3.5" />}
									{copiedExcerpt ? "Copied" : "Copy excerpt"}
								</button>
							</div>
						) : null}
					</div>
					{excerpt.text ? (
						<blockquote className="max-h-32 overflow-auto whitespace-pre-wrap border-l-2 border-muted-foreground/30 pl-2 text-xs">{excerpt.text}</blockquote>
					) : (
						<p className="text-xs text-muted-foreground">Visual source ({pageLabel ?? "no page number"}).</p>
					)}
				</div>
			) : null}

			{notice ? (
				<p
					role="status"
					data-testid="source-reader-notice"
					data-source-status={resolution?.status}
					className={cn(
						"mx-3 mt-2 rounded-md border px-3 py-2 text-xs",
						resolution?.status === "unreadable" ? "border-destructive/40 bg-destructive/10 text-destructive"
							: resolution?.status === "revoked" ? "border-[var(--lh-warning)]/40 bg-[var(--lh-warning)]/10 text-[var(--lh-warning)]"
								: "border-border bg-muted/40 text-muted-foreground",
					)}
				>
					{notice}
				</p>
			) : null}

			{loading ? (
				<div role="status" className="flex flex-1 items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
					<Loader2Icon aria-hidden="true" className="size-4 animate-spin" />Loading document…
				</div>
			) : showDocument ? (
				<>
					{selection ? (
						<div
							role="toolbar"
							aria-label="Selection actions"
							data-testid="source-selection-actions"
							onMouseDown={(event) => event.preventDefault()}
							className="mx-3 mt-2 flex flex-wrap items-center gap-1 rounded-lg border bg-popover px-2 py-1.5 text-xs shadow-sm"
						>
							<button type="button" data-testid="source-selection-copy" onClick={() => void copySelection()} className="inline-flex min-h-8 items-center gap-1 rounded px-2 py-1 hover:bg-accent">
								<CopyIcon aria-hidden="true" className="size-3.5" />Copy
							</button>
							<button type="button" data-testid="source-selection-note" onClick={() => addTextToNote(selection)} className="inline-flex min-h-8 items-center rounded px-2 py-1 hover:bg-accent">
								Add to notes
							</button>
							{canUseTutor && onAskTutor ? (
								<button type="button" data-testid="source-selection-ask-tutor" disabled={actionPending} onClick={() => void askTutorAboutSelection()} className="inline-flex min-h-8 items-center rounded px-2 py-1 font-medium hover:bg-accent disabled:opacity-50">
									Ask tutor
								</button>
							) : null}
							{canUseTutor && onAskSideQuestion ? (
								<button type="button" data-testid="source-selection-side-question" disabled={actionPending} onClick={() => void askSideAboutSelection()} className="inline-flex min-h-8 items-center gap-1 rounded px-2 py-1 hover:bg-accent disabled:opacity-50">
									<MessageCircleQuestionIcon aria-hidden="true" className="size-3.5" />Side question
								</button>
							) : null}
							{selectionFeedback ? <span role="status" className="ml-auto text-[11px] text-muted-foreground">{selectionFeedback}</span> : null}
						</div>
					) : null}
					<div
						ref={articleRef}
						data-testid="source-document-body"
						onMouseUp={captureSelection}
						onTouchEnd={captureSelection}
						onKeyUp={captureSelection}
						className="min-h-0 flex-1 overflow-auto px-3 py-3 text-sm leading-relaxed"
					>
						{snapshot!.pages ? (
							snapshot!.visual && !snapshot!.pages.some((page) => page.text) && snapshot!.contentUrl ? (
								<div className="space-y-2">
									{/* eslint-disable-next-line @next/next/no-img-element */}
									<img key={snapshot!.versionHash} {...visual.handlers} data-testid="source-document-image" src={snapshot!.contentUrl} alt={name} className="max-h-[60vh] w-auto max-w-full rounded border object-contain" />
									{highlight?.visual ? (
										<p data-testid="source-highlight" data-visual="true" className="rounded border border-primary/40 bg-primary/10 px-2 py-1 text-xs">
											{sourcePageLabel(highlight.page) ?? "Visual source (no page number)"}
										</p>
									) : null}
								</div>
							) : (
								<div className="space-y-4">
									{snapshot!.pages.map((page) => {
										const isTarget = highlight?.page === page.page;
										const visualTarget = isTarget && highlight?.visual === true;
										const isVisualPage = snapshot!.mimeType === "application/pdf" && (page.visual === true || visual.page === page.page);
										return (
											<section key={page.page} data-testid="source-page" data-page={page.page} aria-label={`Page ${page.page}`} className="space-y-1">
												<div className="flex items-center justify-between gap-2 border-b pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
													<span>Page {page.page}</span>
													{page.classification && page.classification !== "text" ? <span>{page.classification.replaceAll("_", " ")}</span> : null}
												</div>
												{isVisualPage ? (
													<div
														data-testid="source-page-image"
														data-page={page.page}
														className={cn("relative overflow-hidden rounded border", visualTarget && "border-primary ring-2 ring-primary/40")}
													>
														{/* eslint-disable-next-line @next/next/no-img-element */}
														<img
															key={snapshot!.versionHash}
															{...(visual.page === page.page ? visual.handlers : {})}
															src={sourcePageImageUrl(sourceKind, sourceId, page.page, snapshot!.versionHash)}
															alt={`${name} — Page ${page.page}`}
															loading={visual.page === page.page ? "eager" : "lazy"}
															className="h-auto w-full object-contain"
														/>
													</div>
												) : null}
												{page.text ? (
													<div className="whitespace-pre-wrap [overflow-wrap:anywhere]">
														<HighlightedText
															text={page.text}
															start={isTarget && highlight?.status === "exact" && !highlight.visual ? highlight.start : undefined}
															end={isTarget && highlight?.status === "exact" && !highlight.visual ? highlight.end : undefined}
														/>
													</div>
												) : null}
												{visualTarget ? (
													<div data-testid="source-highlight" data-visual="true" data-page={page.page} className="rounded border border-primary/40 bg-primary/10 px-2 py-1 text-xs">
														Page {page.page} — highlighted visual source
													</div>
												) : !page.text && !isVisualPage ? (
													<p className="text-xs italic text-muted-foreground">{page.visual ? "No text layer on this page." : "This page is empty."}</p>
												) : null}
											</section>
										);
									})}
								</div>
							)
						) : (
							<div className="whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="source-document-text">
								<HighlightedText
									text={snapshot!.text || "This document is empty."}
									start={highlight?.status === "exact" && !highlight.visual ? highlight.start : undefined}
									end={highlight?.status === "exact" && !highlight.visual ? highlight.end : undefined}
								/>
							</div>
						)}
					</div>
				</>
			) : null}

			<section className="shrink-0 border-t px-3 py-2" aria-label="Your notes">
				<label className="block space-y-1 text-xs">
					<span className="flex items-center justify-between gap-2 font-medium">
						<span>Your notes</span>
						<span className="font-normal text-muted-foreground">Kept locally on this device{note ? " · saved" : ""}</span>
					</span>
					<textarea
						data-testid="source-notes"
						aria-label="Your notes"
						value={note}
						disabled={!noteReady}
						onChange={(event) => saveNote(event.target.value)}
						rows={3}
						placeholder="Private notes about this source — kept even if the file changes or access is revoked."
						className="block max-h-40 min-h-16 w-full resize-y rounded-md border bg-background px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
					/>
				</label>
			</section>
		</div>
	);
}
