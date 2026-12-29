"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { PracticeDraftSlot } from "./composer-draft";
import type { ViewReaderRef } from "./session-view-readers";
import { ChevronRightIcon, ImagePlusIcon } from "lucide-react";
import { ATTACHMENT_INPUT_ACCEPT, type AttachmentRef, type InterimCheckIntent } from "@/src/core";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { joinDictation, useDictationTarget } from "@/components/dictation";
import { useEnterSubmits } from "@/components/enter-submits";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { PathInput } from "@/components/path-input";
import { extractPastedAttachmentFiles, StagedAttachments } from "@/components/attachment-staging";
import { InterimCheckDialog, PreviewTriggerButton, SubmissionPreviewDialog, SubmissionSheetBar, type SubmissionItemEntry } from "@/components/submission-preview";
import type { PrepareThinkingSubmission } from "./plugin-submission-adapters";
import { cn } from "@/lib/utils";

/**
 * The practice dock (practice sessions, owner design 2026-10-04): an
 * ACTIVE problem replaces the chat composer — the persistent bottom blob
 * morphs into the problem. The agent's statement above; the learner's
 * half below — "Your thinking", a labeled field with ONE Send button
 * (owner round 2, 2026-10-05): Enter sends, Shift+Enter makes a newline.
 * There are no lanes — whether a submission claims an answer is apparent
 * from the thinking itself; the agent reads it. One problem may carry
 * many submissions; each starts a turn.
 *
 * Collapse (scroll-up → slim bar) is owned by the DockOverlay; this
 * component is content only, and the expanded form stays MOUNTED while
 * collapsed (hidden) so a half-written trace survives scrolling.
 *
 * The commitment (modelSolution, decisionPoints, …) rides the tool call's
 * arguments and is NOT rendered here — only the statement is the
 * learner's. Esc dismisses the problem (the layered-Esc chain; the
 * confirm dialog then the silent route) — claimed by the page, not here.
 */

export interface PracticeDockProps {
	viewReader?: ViewReaderRef<string>;
	/** The active problem's tool-call id (submissions target it). */
	problemCallId: string;
	/** The pose's arguments — only the statement is the learner's (the
	 *  mode badge would edge toward announcing the target; dropped). */
	input: { statement: string; format?: string; choices?: string[]; difficulty?: string; modelSolution?: string };
	showSolution?: boolean;
	supportActive?: boolean;
	adjustment?: string;
	/** Collapse state, owned by the DockOverlay. */
	expanded: boolean;
	onExpand: () => void;
	/** text — POST {type:"thinking"} (one lane; the register is read from the text). */
	onSubmit: (text: string, accepted: () => void) => void;
	practiceDraft?: PracticeDraftSlot;
	onPrepareSubmission?: PrepareThinkingSubmission;
	/** Host-owned alternative editor. The native statement/thinking/controls stay shared. */
	customInput?: {
		editor: ReactNode;
		thinking: string;
		onThinkingChange(value: string): void;
		ready: boolean;
		prepare: PrepareThinkingSubmission;
	};
	hasPendingInput?: boolean;
	preparing?: boolean;
	/** Escape in the thinking field stops dictation (threaded from the page). */
	onEscape?: () => void;
	/** Compaction is running for this chat (owner round 14): the thinking
	 *  POST would block on the server's compaction gate — disable submit
	 *  and say so in the hint row. The server registry is the real gate;
	 *  this is the affordance. */
	compactionRunning?: boolean;
	attachments?: readonly AttachmentRef[];
	uploading?: boolean;
	uploadError?: string | null;
	onUploadFiles?: (files: File[]) => void;
	onRemoveAttachment?: (id: string, index: number) => void;
	onDismissUploadError?: () => void;
	submissionItems?: readonly SubmissionItemEntry[];
	onUseLatestSheet?: (staleAttachmentIds: readonly string[], include: (included: boolean) => void) => void;
	onRequestInterimCheck?: (intent: InterimCheckIntent, focusStep?: string) => Promise<void>;
}

export function PracticeDock({ showSolution, supportActive, adjustment, practiceDraft, viewReader, problemCallId, input, expanded, onExpand, onSubmit, onPrepareSubmission, customInput, hasPendingInput = false, preparing = false, onEscape, compactionRunning = false, attachments = [], uploading = false, uploadError = null, onUploadFiles, onRemoveAttachment, onDismissUploadError, submissionItems = [], onUseLatestSheet, onRequestInterimCheck }: PracticeDockProps) {
	const controller = useOptionalInteractionLayers();
	const rootRef = useRef<HTMLElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [previewOpen, setPreviewOpen] = useState(false);
	const [interimOpen, setInterimOpen] = useState(false);
	const [pendingPreviewSubmit, setPendingPreviewSubmit] = useState<string | null>(null);
	const hasAttachments = attachments.length > 0;
	const hasAttachmentsRef = useRef(hasAttachments);
	hasAttachmentsRef.current = hasAttachments;
	const [nativeThinking, setNativeThinking] = useState("");
	const custom = useRef(customInput); custom.current = customInput;
	const thinking = customInput ? customInput.thinking : nativeThinking;
	const setThinking = useCallback((value: string) => {
		if (custom.current) return custom.current.onThinkingChange(value);
		setNativeThinking(value);
		practiceDraft?.saveText(value);
	}, [practiceDraft]);
	// Ref MIRRORS the field ("nothing gets lost", the question-dock
	// discipline): a submit resuming after `await finishDictation()` reads
	// the tail, never a stale closure.
	const thinkingRef = useRef(thinking); thinkingRef.current = thinking;
	const editRevision = useRef(0);
	useLayoutEffect(() => {
		if (!practiceDraft || editRevision.current) return;
		thinkingRef.current = practiceDraft.read().text;
		setNativeThinking(thinkingRef.current);
		return practiceDraft.onAccepted(parts => {
			if (!parts.text) return;
			thinkingRef.current = "";
			setNativeThinking("");
		});
	}, [practiceDraft]);
	useLayoutEffect(() => {
		if (!viewReader) return;
		const read = () => thinkingRef.current;
		viewReader.current = read;
		return () => { if (viewReader.current === read) viewReader.current = null; };
	}, [viewReader]);

	useDictationTarget(
		useCallback(
			(t: string) => {
				const v = joinDictation(thinkingRef.current, t);
				thinkingRef.current = v; editRevision.current++;
				setThinking(v);
			},
			[setThinking],
		),
		true,
	);

	useLayoutEffect(() => { viewReader?.changed?.(); }, [viewReader, thinking]);
	const submit = () => {
		if (supportActive || compactionRunning || preparing || uploading) return;
		const prepare = customInput?.prepare ?? onPrepareSubmission;
		if (prepare) {
			if (customInput ? !customInput.ready : (!thinkingRef.current.trim() && !hasPendingInput && !hasAttachmentsRef.current)) return;
			let capturedRevision = editRevision.current;
			prepare(() => { capturedRevision = editRevision.current; return customInput ? thinkingRef.current : thinkingRef.current.trim(); }, captured => {
				if (editRevision.current === capturedRevision && (customInput ? thinkingRef.current : thinkingRef.current.trim()) === captured) { thinkingRef.current = ""; if (customInput) setThinking(""); else setNativeThinking(""); }
			});
			return;
		}
		const text = thinkingRef.current.trim();
		if (text.length === 0 && !hasAttachmentsRef.current) return;
		const revision = editRevision.current;
		onSubmit(text, () => {
			if (editRevision.current !== revision) return;
			thinkingRef.current = "";
			setNativeThinking("");
		});
	};
	const submitRef = useRef(submit);
	submitRef.current = submit;
	useEffect(() => {
		if (pendingPreviewSubmit !== problemCallId || previewOpen) return;
		setPendingPreviewSubmit(null);
		submitRef.current();
	}, [pendingPreviewSubmit, problemCallId, previewOpen]);

	/* ENTER SUBMITS FROM ANYWHERE (owner round 6, 2026-10-05): dictation
	 * means the field is often never focused — the window-level Enter
	 * (typing surfaces and buttons excluded) submits the trace. Mounted
	 * while the dock is — collapsed bar included (the trace survives). */
	useEnterSubmits(submit, rootRef);

	/* ── the collapsed bar ── */
	const bar = (
			<button
				type="button"
				data-testid="practice-dock-bar"
				onClick={onExpand}
				className="flex min-h-11 w-full cursor-pointer items-center gap-2 px-4 py-3 text-left text-sm text-muted-foreground transition-colors hover:text-foreground"
			>
				<ChevronRightIcon className="size-4 shrink-0 rotate-90" />
				<span className="font-medium">Problem</span>
				<span className="min-w-0 flex-1 truncate">{input.statement}</span>
			</button>
		);

	const handlePasteFiles = onUploadFiles ? (files: File[]) => { onUploadFiles(files); } : undefined;

	/* ── the expanded form (stays mounted while collapsed so nativeThinking survives!) ── */
	return (
		<div
			ref={element => { rootRef.current = element; }}
			data-testid="practice-dock"
			data-problem={problemCallId}
			onPaste={(e) => {
				if (!onUploadFiles || e.defaultPrevented) return;
				if (e.target instanceof Element && e.target.closest("[data-file-path-input]")) return;
				const files = extractPastedAttachmentFiles(e.clipboardData);
				if (files.length > 0) {
					e.preventDefault();
					onUploadFiles(files);
				}
			}}
		>
			{!expanded && bar}
			<div hidden={!expanded} className={expanded ? undefined : "invisible h-0 overflow-hidden"}>
			{/* The agent's half: the 'Problem' eyebrow (mirroring the quiz
			    cards' label row — owner round, 2026-10-05) + the statement,
			    markdown + LaTeX rendered, capped by the measured column
			    (--dock-max-h; the old fixed 40vh cut long problems short). */}
			<div data-dock-scroll-area="" className="max-h-[var(--dock-max-h,40vh)] overflow-y-auto px-4 pt-3 pb-2">
				<div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Problem{input.format && " · " + input.format}{input.difficulty && " · " + input.difficulty}</div>
				{adjustment && <p className="mb-1 text-xs text-muted-foreground">Adaptive · {adjustment}</p>}
				<div className="lh-prose text-[15px]">
					<ToolContentResponse>{input.statement}</ToolContentResponse>
					{showSolution && input.modelSolution && <section className="mt-3 border-t pt-2"><strong>Worked solution</strong>
						<ToolContentResponse>{input.modelSolution}</ToolContentResponse></section>}
				</div>
				{!customInput && input.format?.endsWith("choice") && Array.isArray(input.choices) && input.choices.map((choice, index) => {
					const label = (index + 1) + ". " + choice;
					const lines = thinking.split("\n").filter(Boolean);
					const single = input.format === "Single choice";
					return <label key={index} className="flex min-h-11 items-center gap-2 text-sm">
						<input type={single ? "radio" : "checkbox"} name={problemCallId} checked={lines.includes(label)}
							onChange={e => {
								const rest = lines.filter(line => single ? !input.choices?.some((v,i) => line === (i+1) + ". " + v) : line !== label);
								const value = (e.target.checked ? [...rest,label] : rest).join("\n");
								thinkingRef.current = value; editRevision.current++;
								setThinking(value);
							}} />{choice}</label>;
				})}
				{input.format && <p className="text-xs text-muted-foreground">{({
					"Fill gaps": "Number each gap and enter its answer below.", Matching: "Enter the pairs, e.g. 1–B, 2–A.",
					Ordering: "List the items in order, e.g. B → C → A.", Sketch: "Attach a sketch or use the drawing pad.",
					"Error analysis": "Identify the mistake and explain your correction.", Calculation: "Include your working and units.",
					"Material-based": "Refer to the relevant passage in your answer.", Transfer: "Explain how the idea applies here.",
				} as Record<string,string>)[input.format]}</p>}
			</div>

			{customInput?.editor}

			{/* The learner's half: Enter SENDS (owner round 2, 2026-10-05);
			    Shift+Enter makes a newline — less to decide about. */}
			<div
				data-testid="practice-thinking-field"
				className="m-1.5 rounded-[10px] border border-border/70 bg-background/60 transition-colors focus-within:border-primary/50"
			>
				<div className="px-2.5 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					YOUR THINKING
				</div>
				<PathInput
					value={thinking}
					onPasteFiles={handlePasteFiles}
					onValueChange={(value) => {
						thinkingRef.current = value; editRevision.current++;
						setThinking(value);
					}}
					onKeyDown={(e) => {
						if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
						// Esc ends dictation — stopPropagation claims it (the
						// keyboard machine) so the window chain doesn't also fire.
						if (e.key === "Escape" && onEscape) {
							controller?.claimEscape(e);
							e.preventDefault();
							e.stopPropagation();
							onEscape();
							return;
						}
						// Enter SENDS — the single lane (owner round 2, 2026-10-05);
						// Shift+Enter is the newline, ⌘/Ctrl+Enter the chord too.
						if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
							e.preventDefault();
							submit();
						}
					}}
					placeholder="Work here, think out loud."
					className={cn(
						"field-sizing-content lh-input max-h-64 min-h-16 w-full resize-none bg-transparent px-2.5 pb-2 outline-none placeholder:text-muted-foreground",
					)}
				/>
				<StagedAttachments
					attachments={attachments}
					uploadingCount={uploading ? 1 : 0}
					error={uploadError}
					onRemove={onRemoveAttachment}
					onDismissError={onDismissUploadError}
					className="px-2 pt-1 pb-1"
				/>
				<SubmissionSheetBar
					items={submissionItems}
					disabled={supportActive || compactionRunning || preparing || uploading}
					onUseLatest={onUseLatestSheet}
					onInterimCheck={!customInput && onRequestInterimCheck ? () => setInterimOpen(true) : undefined}
				/>
				{/* The submit row (owner round 4, 2026-10-05): IDENTICAL to the
				    question dock's — hint left, the SAME Button (h-9, px-3.5),
				    one p-1 row. Corner radii concentric: shell 16 − m-1.5 (6) =
				    field 10 − p-1 (4) = button 6. */}
				<div className="flex items-center justify-between gap-2 p-1">
					<input
						ref={fileInputRef}
						type="file"
						accept={ATTACHMENT_INPUT_ACCEPT}
						multiple
						hidden
						data-testid="practice-attach-input"
						onChange={(e) => {
							const files = Array.from(e.currentTarget.files ?? []);
							e.currentTarget.value = "";
							if (files.length > 0) onUploadFiles?.(files);
						}}
					/>
					<button
						type="button"
						aria-label="Attach files"
						data-testid="practice-attach-button"
						disabled={uploading || !onUploadFiles}
						onClick={() => fileInputRef.current?.click()}
						className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[6px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
					>
						<ImagePlusIcon className="size-4" />
					</button>
					<span aria-hidden className={cn("pl-1 text-xs text-muted-foreground", !compactionRunning && "hidden sm:inline")}>
						{supportActive ? "Return to the problem to submit" : compactionRunning ? "compacting session…" : "↵ submits · ⇧↵ newline"}
					</span>
					<div className="ml-auto flex items-center gap-1.5">
						{(submissionItems.length > 0 || hasAttachments) && (
							<PreviewTriggerButton
								disabled={supportActive || compactionRunning || preparing || uploading}
								onClick={() => setPreviewOpen(true)}
							/>
						)}
						<Button
							type="button"
							data-testid="practice-send"
							disabled={supportActive || (customInput ? !customInput.ready : (!thinking.trim() && !hasPendingInput && !hasAttachments)) || compactionRunning || preparing || uploading}
							onClick={() => submit()}
							className="min-h-11 h-11 rounded-[6px] px-3.5 text-sm font-medium"
						>
							{customInput ? "Submit" : "Submit thinking"}
						</Button>
					</div>
				</div>
				<SubmissionPreviewDialog
					open={previewOpen}
					onClose={() => setPreviewOpen(false)}
					onSubmit={() => {
						setPreviewOpen(false);
						setPendingPreviewSubmit(problemCallId);
					}}
					canSubmit={!supportActive && (customInput ? customInput.ready : (thinking.trim().length > 0 || hasPendingInput || hasAttachments))}
					submitLabel={customInput ? "Submit" : "Submit thinking"}
					busy={compactionRunning || preparing || uploading}
					content={{ text: thinking, textLabel: "Your thinking", attachments }}
					items={submissionItems}
				/>
				{!customInput && onRequestInterimCheck && (
					<InterimCheckDialog
						open={interimOpen}
						onClose={() => setInterimOpen(false)}
						onSubmit={onRequestInterimCheck}
						busy={supportActive || compactionRunning || preparing || uploading}
					/>
				)}
			</div>
			</div>
		</div>
	);
}
