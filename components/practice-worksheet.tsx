"use client";

import { useEffect, useState } from "react";
import { CheckCircle2Icon, CircleDotIcon, LayersIcon, ListChecksIcon, PlusIcon, SendIcon, SparklesIcon } from "lucide-react";
import type { PracticeViewMode, WorksheetItem } from "@/src/core";
import { Button } from "@/components/ui/button";
import { HostDialog } from "./host-dialog";
import { cn } from "@/lib/utils";

export function worksheetSheetSelection(
	ids: readonly string[],
	describe: (ids: readonly string[]) => import("@/src/core").PluginSubmissionItem | undefined,
	includeStaged?: boolean,
	excludedSnapshots: readonly string[] = [],
) {
	const sheet = describe(ids);
	// The plugin API lists stale IDs explicitly. For a current snapshot, ask
	// about each ID separately so an unrelated file can never be opted out.
	const describedIds = sheet?.staleStagedAttachmentIds?.length
		? sheet.staleStagedAttachmentIds
		: sheet?.status === "Staged"
			? ids.filter(id => ids.length === 1 || describe([id])?.status === "Staged")
			: [];
	// A retry can reach the dock before the drawing plugin has restored its draft.
	const sheetIds = ids.filter(id => describedIds.includes(id) || excludedSnapshots.includes(id));
	const snapshot = sheetIds.at(-1);
	includeStaged ??= !snapshot || !excludedSnapshots.includes(snapshot);
	const sendIds = ids.filter(id => !sheetIds.includes(id) || (includeStaged && id === snapshot));
	return {
		hasSheet: !!sheet || !!snapshot,
		sheetIncluded: snapshot ? includeStaged : Boolean(sheet?.included),
		sheetStatus: snapshot ? `Included · ${sheet?.status ?? "Staged"}` : sheet?.status,
		sheetIds,
		sendIds,
		select: <T extends { id: string },>(files: readonly T[]) => files.filter(file => sendIds.includes(file.id)),
	};
}

export interface WorksheetDraftStatus {
	uploadIssue?: string;
	hasText: boolean;
	attachmentCount: number;
	hasSheet: boolean;
	sheetIncluded: boolean;
	sheetStatus?: string;
	textPreview: string;
}

export interface WorksheetBatchEntry {
	uploadIssue?: string;
	problemCallId: string;
	index: number;
	statement: string;
	textPreview: string;
	attachmentCount: number;
	hasSheet: boolean;
	sheetIncluded: boolean;
	sheetStatus?: string;
	checked: boolean;
}

function itemStatusBadge(item: WorksheetItem, draft?: WorksheetDraftStatus): { label: string; tone: string } {
	if (item.status === "concluded") {
		if (item.outcome === "solved" && !item.assisted) {
			return { label: "Solved", tone: "bg-success/15 text-success border-success/30" };
		}
		if (item.outcome === "solvedWithHints" || item.assisted) {
			return { label: "With help", tone: "bg-warning/15 text-warning border-warning/30" };
		}
		return { label: "Needs work", tone: "bg-error/15 text-error border-error/30" };
	}
	if (item.status === "parked") {
		return { label: "Parked", tone: "bg-muted text-muted-foreground border-border" };
	}
	if (item.status === "submitted") {
		return { label: "Submitted", tone: "bg-primary/15 text-primary border-primary/30" };
	}
	const hasDraft = Boolean(draft && (draft.hasText || draft.attachmentCount > 0 || draft.hasSheet));
	if (hasDraft) {
		return { label: "Draft", tone: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30" };
	}
	return { label: "Not started", tone: "bg-muted/60 text-muted-foreground border-border" };
}

export function PracticeViewToggle({
	viewMode,
	openCount,
	disabled = false,
	onChange,
}: {
	viewMode: PracticeViewMode;
	openCount: number;
	disabled?: boolean;
	onChange: (mode: PracticeViewMode) => void;
}) {
	return (
		<div
			role="group"
			aria-label="Practice view"
			data-testid="practice-view-toggle"
			className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5"
		>
			<button
				type="button"
				data-testid="practice-view-single"
				aria-pressed={viewMode === "single"}
				disabled={disabled}
				onClick={() => { if (viewMode !== "single") onChange("single"); }}
				className={cn(
					"inline-flex min-h-9 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors disabled:opacity-50",
					viewMode === "single"
						? "bg-background text-foreground shadow-xs"
						: "text-muted-foreground hover:text-foreground",
				)}
			>
				<CircleDotIcon className="size-3.5" aria-hidden />
				Single
			</button>
			<button
				type="button"
				data-testid="practice-view-worksheet"
				aria-pressed={viewMode === "worksheet"}
				disabled={disabled}
				onClick={() => { if (viewMode !== "worksheet") onChange("worksheet"); }}
				className={cn(
					"inline-flex min-h-9 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors disabled:opacity-50",
					viewMode === "worksheet"
						? "bg-background text-foreground shadow-xs"
						: "text-muted-foreground hover:text-foreground",
				)}
			>
				<ListChecksIcon className="size-3.5" aria-hidden />
				Worksheet{openCount > 1 ? ` (${openCount})` : ""}
			</button>
		</div>
	);
}

export function WorksheetTaskStrip({
	items,
	focusedId,
	draftStatuses,
	onSelect,
}: {
	items: readonly WorksheetItem[];
	focusedId?: string;
	draftStatuses: ReadonlyMap<string, WorksheetDraftStatus>;
	onSelect: (problemCallId: string) => void;
}) {
	if (items.length <= 1) return null;
	return (
		<nav
			aria-label="Worksheet problems"
			data-testid="worksheet-task-strip"
			className="flex flex-wrap items-center gap-1.5 border-b border-border/70 px-3 py-1.5"
		>
			{items.map((item) => {
				const draft = draftStatuses.get(item.problemCallId);
				const isOpen = item.status === "open" || item.status === "submitted";
				const isFocused = item.problemCallId === focusedId;
				const hasDraft = Boolean(draft && (draft.hasText || draft.attachmentCount > 0 || draft.hasSheet));
				return (
					<button
						key={item.problemCallId}
						type="button"
						data-testid={`worksheet-strip-item-${item.problemCallId}`}
						aria-current={isFocused ? "step" : undefined}
						disabled={!isOpen}
						onClick={() => { if (isOpen) onSelect(item.problemCallId); }}
						className={cn(
							"inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:cursor-default disabled:opacity-70",
							isFocused
								? "border-primary bg-primary text-primary-foreground"
								: item.status === "concluded"
									? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
									: hasDraft
										? "border-sky-500/40 bg-sky-500/10 text-sky-700 hover:bg-sky-500/20 dark:text-sky-300"
										: "border-border bg-background text-foreground hover:bg-accent",
						)}
					>
						<span>#{item.index}</span>
						{item.status === "concluded" && <CheckCircle2Icon className="size-3.5" aria-hidden />}
						{isOpen && hasDraft && !isFocused && <span className="size-1.5 rounded-full bg-current" aria-hidden />}
					</button>
				);
			})}
		</nav>
	);
}

export function PracticeWorksheetView({
	items,
	focusedId,
	draftStatuses,
	remainingSlots,
	busy,
	onSelectProblem,
	onOpenSingle,
	onPopulateRemaining,
	onOpenBatchSubmit,
	onResumeParked,
}: {
	items: readonly WorksheetItem[];
	focusedId?: string;
	draftStatuses: ReadonlyMap<string, WorksheetDraftStatus>;
	remainingSlots: number;
	busy: boolean;
	onSelectProblem: (problemCallId: string) => void;
	onOpenSingle: (problemCallId: string) => void;
	onPopulateRemaining: () => void;
	onOpenBatchSubmit: () => void;
	onResumeParked: (problemCallId: string) => void;
}) {
	const readyDraftCount = items.filter((item) => {
		if (item.status !== "open" && item.status !== "submitted") return false;
		if (item.pluginProblem) return false;
		const d = draftStatuses.get(item.problemCallId);
		return Boolean(d && (d.hasText || d.attachmentCount > 0 || (d.hasSheet && d.sheetIncluded)));
	}).length;

	return (
		<section
			aria-label="Practice worksheet"
			data-testid="practice-worksheet-view"
			className="mx-auto w-full max-w-[46rem] space-y-3 px-4 py-3"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex items-center gap-2">
					<LayersIcon className="size-4 text-muted-foreground" aria-hidden />
					<h2 className="font-title text-base font-medium">Worksheet</h2>
					<span className="text-xs text-muted-foreground">
						{items.filter(i => i.status === "concluded").length}/{items.length} done
					</span>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{remainingSlots > 0 && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							data-testid="worksheet-populate-btn"
							disabled={busy}
							onClick={onPopulateRemaining}
							className="min-h-11 gap-1.5"
						>
							<PlusIcon className="size-3.5" aria-hidden />
							Load remaining ({remainingSlots})
						</Button>
					)}
					<Button
						type="button"
						size="sm"
						data-testid="worksheet-batch-open-btn"
						disabled={busy || readyDraftCount === 0}
						onClick={onOpenBatchSubmit}
						className="min-h-11 gap-1.5"
					>
						<SendIcon className="size-3.5" aria-hidden />
						Submit batch ({readyDraftCount})
					</Button>
				</div>
			</div>

			{items.length === 0 ? (
				<div className="rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
					No worksheet problems loaded yet. Load problems to work through them in any order.
				</div>
			) : (
				<ul className="space-y-2">
					{items.map((item) => {
						const draft = draftStatuses.get(item.problemCallId);
						const badge = itemStatusBadge(item, draft);
						const isOpen = item.status === "open" || item.status === "submitted";
						const isFocused = item.problemCallId === focusedId;
						return (
							<li
								key={item.problemCallId}
								data-worksheet-status={item.status}
								className={cn(
									"rounded-xl border bg-card p-3 transition-colors",
									isFocused ? "border-primary ring-1 ring-primary/30" : "border-border",
								)}
							>
								<div className="flex flex-wrap items-start justify-between gap-2">
									<button
										type="button"
										data-testid={`worksheet-item-${item.problemCallId}`}
										disabled={!isOpen}
										onClick={() => { if (isOpen) onSelectProblem(item.problemCallId); }}
										className="min-h-11 min-w-0 flex-1 text-left focus-visible:outline-2 disabled:cursor-default"
									>
										<div className="flex flex-wrap items-center gap-1.5 text-xs">
											<span className="font-semibold text-foreground">Problem {item.index}</span>
											<span className={cn("inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium", badge.tone)}>
												{badge.label}
											</span>
											{item.difficulty && (
												<span className="text-muted-foreground">· {item.difficulty}</span>
											)}
											{item.format && (
												<span className="text-muted-foreground">· {item.format}</span>
											)}
											{item.adapted && (
												<span
													data-testid={`worksheet-adapted-${item.problemCallId}`}
													className="inline-flex items-center gap-0.5 rounded-md border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary"
												>
													<SparklesIcon className="size-3" aria-hidden />
													Adapted
												</span>
											)}
										</div>
										<p className="mt-1 line-clamp-2 text-sm text-foreground">{item.statement}</p>
										{isOpen && draft && (draft.hasText || draft.attachmentCount > 0 || draft.hasSheet) && (
											<p className="mt-1 text-xs text-muted-foreground">
												{[
													draft.hasText ? `Draft: "${draft.textPreview.slice(0, 60)}"` : null,
													draft.attachmentCount > 0 ? `${draft.attachmentCount} attachment${draft.attachmentCount === 1 ? "" : "s"}` : null,
													draft.hasSheet ? (draft.sheetIncluded ? "Drawing sheet included" : "Drawing sheet excluded") : null,
												].filter(Boolean).join(" · ")}
											</p>
										)}
										{item.status === "concluded" && item.verdict && (
											<p className="mt-1 text-xs text-muted-foreground">{item.verdict}</p>
										)}
									</button>

									<div className="flex shrink-0 items-center gap-1.5">
										{isOpen && (
											<Button
												type="button"
												variant={isFocused ? "secondary" : "outline"}
												size="sm"
												data-testid={`worksheet-open-single-${item.problemCallId}`}
												onClick={() => onOpenSingle(item.problemCallId)}
												className="min-h-11 text-xs"
											>
												{isFocused ? "Focus" : "Open"}
											</Button>
										)}
										{item.status === "parked" && (
											<Button
												type="button"
												variant="outline"
												size="sm"
												disabled={busy}
												onClick={() => onResumeParked(item.problemCallId)}
												className="min-h-11 text-xs"
											>
												Resume
											</Button>
										)}
									</div>
								</div>
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}

export function WorksheetBatchDialog({
	open,
	entries,
	busy,
	onClose,
	onToggleProblem,
	onToggleSheet,
	onConfirm,
}: {
	open: boolean;
	entries: readonly WorksheetBatchEntry[];
	busy: boolean;
	onClose: () => void;
	onToggleProblem: (problemCallId: string, checked: boolean) => void;
	onToggleSheet: (problemCallId: string, included: boolean) => void;
	onConfirm: (problemCallIds: string[]) => Promise<void>;
}) {
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!open) {
			setError(null);
			setSubmitting(false);
		}
	}, [open]);

	const selectedIds = entries
		.filter((entry) => entry.checked && (entry.textPreview.trim().length > 0 || entry.attachmentCount > 0 || (entry.hasSheet && entry.sheetIncluded)))
		.map((entry) => entry.problemCallId);

	const blocked = entries.some(entry => entry.checked && entry.uploadIssue);
	const handleConfirm = async () => {
		if (submitting || busy || blocked || selectedIds.length === 0) return;
		setSubmitting(true);
		setError(null);
		try {
			await onConfirm(selectedIds);
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not submit batch. Your drafts have been kept.");
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<HostDialog
			open={open}
			aria-label="Submit worksheet batch"
			onClose={() => {
				if (submitting) return;
				onClose();
				return "closed";
			}}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80 p-3" }}
			frame={<div data-testid="worksheet-batch-dialog" className="max-h-[90dvh] w-full max-w-lg space-y-4 overflow-auto rounded-2xl border bg-card p-5 text-card-foreground shadow-xl" />}
		>
			<div className="flex items-center justify-between gap-2">
				<h2 className="font-title text-lg font-medium">Review batch submission</h2>
				<button
					type="button"
					disabled={submitting}
					onClick={onClose}
					className="min-h-11 px-2 text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
				>
					Close
				</button>
			</div>

			{error && (
				<p role="alert" data-testid="worksheet-batch-error" className="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
					{error}
				</p>
			)}

			<p className="text-xs text-muted-foreground">
				Choose which drafted problems to submit now. Unchecked problems and excluded drawing sheets stay untouched in your worksheet.
			</p>

			<ul className="space-y-2">
				{entries.map((entry) => {
					const hasPayload = entry.textPreview.trim().length > 0 || entry.attachmentCount > 0 || (entry.hasSheet && entry.sheetIncluded);
					return (
						<li key={entry.problemCallId} className="rounded-xl border border-border bg-background/60 p-3 text-sm">
							<div className="flex items-start gap-2.5">
								<input
									type="checkbox"
									data-testid={`batch-check-${entry.problemCallId}`}
									aria-label={`Include Problem ${entry.index}`}
									checked={entry.checked}
									disabled={submitting || busy}
									onChange={(e) => onToggleProblem(entry.problemCallId, e.target.checked)}
									className="mt-1 size-4 shrink-0"
								/>
								<div className="min-w-0 flex-1 space-y-1">
									<div className="font-medium">Problem {entry.index}</div>
									<p className="line-clamp-2 text-xs text-muted-foreground">{entry.statement}</p>
									<div className="flex flex-wrap items-center gap-2 text-xs">
										{entry.textPreview.trim() && (
											<span className="truncate text-foreground">Text: &ldquo;{entry.textPreview.slice(0, 50)}&rdquo;</span>
										)}
										{entry.attachmentCount > 0 && (
											<span className="text-muted-foreground">
												{entry.attachmentCount} attachment{entry.attachmentCount === 1 ? "" : "s"}
											</span>
										)}
										{entry.hasSheet && (
											<button
												type="button"
												data-testid={`batch-sheet-toggle-${entry.problemCallId}`}
												disabled={submitting || busy}
												onClick={() => onToggleSheet(entry.problemCallId, !entry.sheetIncluded)}
												className={cn(
													"inline-flex min-h-8 items-center rounded-md border px-2 text-[11px] font-medium transition-colors",
													entry.sheetIncluded
														? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20"
														: "border-border bg-muted text-muted-foreground hover:text-foreground",
												)}
											>
												Sheet: {entry.sheetIncluded ? (entry.sheetStatus || "Included") : "Excluded"}
											</button>
										)}
									</div>
									{entry.uploadIssue && <p role="alert" className="text-xs text-destructive">{entry.uploadIssue}</p>}
									{entry.checked && !hasPayload && !entry.uploadIssue && (
										<p className="text-xs text-destructive">No text, attachment, or included sheet to send.</p>
									)}
								</div>
							</div>
						</li>
					);
				})}
			</ul>

			<div className="flex items-center justify-end gap-2 border-t border-border/60 pt-3">
				<Button type="button" variant="outline" className="min-h-11" disabled={submitting} onClick={onClose}>
					Cancel
				</Button>
				<Button
					type="button"
					data-testid="worksheet-batch-confirm-btn"
					className="min-h-11"
					disabled={submitting || busy || blocked || selectedIds.length === 0}
					onClick={() => void handleConfirm()}
				>
					{submitting ? "Submitting…" : `Submit ${selectedIds.length} ${selectedIds.length === 1 ? "problem" : "problems"}`}
				</Button>
			</div>
		</HostDialog>
	);
}
