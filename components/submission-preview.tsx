"use client";

import { useEffect, useRef, useState } from "react";
import type { ImageContent } from "@earendil-works/pi-ai";
import { EyeIcon, FileCode2Icon, FileSpreadsheetIcon, FileTextIcon, Loader2Icon, PenLineIcon } from "lucide-react";
import { INTERIM_CHECK_LABELS, type AttachmentRef, type InterimCheckIntent, type PluginSubmissionItem } from "@/src/core";
import { HostDialog } from "./host-dialog";
import { Button } from "./ui/button";

export interface SubmissionItemEntry {
	readonly pluginId: string;
	readonly interceptorId: string;
	readonly item: PluginSubmissionItem;
}

export function SubmissionSheetBar({
	items,
	disabled = false,
	onUseLatest,
	onInterimCheck,
}: {
	items: readonly SubmissionItemEntry[];
	disabled?: boolean;
	onUseLatest?: (staleAttachmentIds: readonly string[], include: (included: boolean) => void) => void;
	onInterimCheck?: () => void;
}) {
	if (items.length === 0) return null;
	return (
		<div
			data-testid="submission-sheet-bar"
			className="flex flex-col gap-1 border-t border-border/60 px-2 py-1 text-xs"
		>
			{items.map(({ pluginId, interceptorId, item }) => {
				const key = `${pluginId}:${interceptorId}`;
				const statusText = item.included
					? `Included${item.status ? ` · ${item.status}` : ""}`
					: item.status ?? "Excluded";
				const hasStale = !!item.staleStagedAttachmentIds?.length && !!onUseLatest && !!item.setIncluded;
				const canCheck = !!onInterimCheck && typeof item.captureFullSheet === "function";
				return (
					<div key={key} className="flex flex-wrap items-center justify-between gap-2">
						<span
							data-testid="submission-sheet-status"
							className="inline-flex min-w-0 items-center gap-1.5 text-foreground/90"
						>
							<PenLineIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
							<span className="font-medium">{item.label}</span>
							<span className="text-muted-foreground">· {statusText}</span>
						</span>
						<div className="flex flex-wrap items-center gap-1">
							{canCheck && (
								<button
									type="button"
									disabled={disabled}
									data-testid="submission-interim-check"
									onClick={() => onInterimCheck!()}
									className="min-h-11 rounded-md border border-border px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
								>
									Check sheet
								</button>
							)}
							{hasStale ? (
								<button
									type="button"
									disabled={disabled}
									data-testid="submission-use-latest"
									onClick={() => onUseLatest!(item.staleStagedAttachmentIds!, item.setIncluded!)}
									className="min-h-11 rounded-md border border-border px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
								>
									Use latest sheet
								</button>
							) : item.setIncluded && item.status !== "Staged" ? (
								<button
									type="button"
									disabled={disabled}
									data-testid="submission-sheet-toggle"
									aria-pressed={item.included}
									aria-label={item.included ? `Exclude ${item.label}` : `Include ${item.label}`}
									onClick={() => item.setIncluded!(!item.included)}
									className="min-h-11 rounded-md border border-border px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
								>
									{item.included ? "Exclude" : item.status === "Already sent" ? "Include again" : "Include"}
								</button>
							) : null}
						</div>
					</div>
				);
			})}
		</div>
	);
}

export interface SubmissionPreviewContent {
	readonly selections?: readonly string[];
	readonly text?: string;
	readonly textLabel?: string;
	readonly confidence?: number;
	readonly attachments: readonly AttachmentRef[];
}

export function SubmissionPreviewDialog({
	open,
	onClose,
	onSubmit,
	canSubmit,
	submitLabel,
	busy = false,
	content,
	items,
}: {
	open: boolean;
	onClose: () => void;
	onSubmit: () => void;
	canSubmit: boolean;
	submitLabel: string;
	busy?: boolean;
	content: SubmissionPreviewContent;
	items: readonly SubmissionItemEntry[];
}) {
	const [loading, setLoading] = useState(false);
	const [images, setImages] = useState<ReadonlyMap<string, Readonly<ImageContent> | null>>(() => new Map());
	const [error, setError] = useState<string | null>(null);
	const itemsRef = useRef(items);
	itemsRef.current = items;
	const previewKey = items
		.filter(entry => entry.item.included && typeof entry.item.previewImage === "function")
		.map(entry => `${entry.pluginId}\0${entry.interceptorId}\0${entry.item.status ?? ""}`)
		.join("\n");

	useEffect(() => {
		if (!open) {
			setImages(prev => prev.size ? new Map() : prev);
			setError(null);
			setLoading(false);
			return;
		}
		const controller = new AbortController();
		const included = itemsRef.current.filter(entry => entry.item.included && typeof entry.item.previewImage === "function");
		if (included.length === 0) {
			setImages(new Map());
			setError(null);
			setLoading(false);
			return;
		}
		setLoading(true);
		setError(null);
		void (async () => {
			const next = new Map<string, Readonly<ImageContent> | null>();
			try {
				for (const entry of included) {
					const key = `${entry.pluginId}:${entry.interceptorId}`;
					const img = await entry.item.previewImage!(controller.signal);
					if (controller.signal.aborted) return;
					next.set(key, img);
				}
				if (!controller.signal.aborted) {
					setImages(next);
					setLoading(false);
				}
			} catch (err) {
				if (controller.signal.aborted) return;
				setError(err instanceof Error ? err.message : "Could not render sheet preview.");
				setLoading(false);
			}
		})();
		return () => controller.abort();
	}, [open, previewKey]);

	return (
		<HostDialog
			open={open}
			aria-label="Submission preview"
			onClose={() => {
				onClose();
				return "closed";
			}}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80 p-3" }}
			frame={<div data-testid="submission-preview-dialog" className="max-h-[90dvh] w-full max-w-xl space-y-4 overflow-auto rounded-2xl border bg-card p-5 text-card-foreground shadow-xl" />}
		>
			<div className="flex items-center justify-between gap-2">
				<h2 className="font-title text-lg font-medium">Review before submitting</h2>
				<button type="button" className="min-h-11 px-2 text-sm text-muted-foreground hover:text-foreground" onClick={onClose}>
					Close
				</button>
			</div>

			{error && (
				<p role="alert" className="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
					{error}
				</p>
			)}

			<div className="space-y-3 text-sm">
				{content.selections && content.selections.length > 0 && (
					<div>
						<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Selected answer</div>
						<ul className="mt-1 list-disc pl-5">
							{content.selections.map((sel, i) => <li key={i}>{sel}</li>)}
						</ul>
					</div>
				)}

				{content.confidence !== undefined && (
					<div className="text-xs text-muted-foreground">
						Confidence: <span className="font-medium text-foreground">{content.confidence}%</span>
					</div>
				)}

				{content.text && content.text.trim().length > 0 && (
					<div>
						<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
							{content.textLabel ?? "Your thinking"}
						</div>
						<p className="mt-1 whitespace-pre-wrap rounded-lg border border-border/70 bg-background/60 p-2.5 text-sm">
							{content.text}
						</p>
					</div>
				)}

				{items.length > 0 && (
					<div className="space-y-2">
						<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Writing sheet</div>
						{items.map(entry => {
							const key = `${entry.pluginId}:${entry.interceptorId}`;
							const img = images.get(key);
							return (
								<div key={key} className="rounded-lg border border-border/70 bg-background/60 p-2.5">
									<div className="flex items-center justify-between gap-2 text-xs">
										<span className="font-medium text-foreground">{entry.item.label}</span>
										<span className="text-muted-foreground">
											{entry.item.included ? (entry.item.status ?? "Included") : (entry.item.status ?? "Excluded")}
										</span>
									</div>
									{entry.item.included ? (
										loading ? (
											<div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
												<Loader2Icon className="size-3.5 animate-spin" aria-hidden />
												<span>Rendering sheet…</span>
											</div>
										) : img ? (
											// eslint-disable-next-line @next/next/no-img-element
											<img
												data-testid="preview-sheet-image"
												src={`data:${img.mimeType};base64,${img.data}`}
												alt={entry.item.label}
												className="mt-2 max-h-64 w-full rounded border border-border/60 object-contain"
											/>
										) : null
									) : (
										<p className="mt-1 text-xs text-muted-foreground">
											{entry.item.status?.startsWith("Staged")
												? "The staged attachment below will be sent instead of the live sheet."
												: "Not sent with this submission."}
										</p>
									)}
								</div>
							);
						})}
					</div>
				)}

				{content.attachments.length > 0 && (
					<div className="space-y-1.5">
						<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Attachments</div>
						<div className="flex flex-wrap gap-2">
							{content.attachments.map((att, idx) => (
								<div key={`${att.id}-${idx}`} data-testid="preview-attachment-item" className="flex items-center gap-2 rounded-lg border border-border/70 bg-background/60 p-2 text-xs">
									{att.kind === "image" ? (
										// eslint-disable-next-line @next/next/no-img-element
										<img src={att.url} alt={att.filename} className="size-14 rounded object-cover" />
									) : att.kind === "text" ? (
										<FileCode2Icon className="size-4 text-muted-foreground" aria-hidden />
									) : att.kind === "document" ? (
										<FileSpreadsheetIcon className="size-4 text-muted-foreground" aria-hidden />
									) : (
										<FileTextIcon className="size-4 text-muted-foreground" aria-hidden />
									)}
									<span className="max-w-[14rem] truncate font-medium">{att.filename}</span>
								</div>
							))}
						</div>
					</div>
				)}

				{!content.selections?.length && !content.text?.trim() && !content.attachments.length && !items.some(e => e.item.included) && (
					<p className="text-xs text-muted-foreground">Nothing is selected to submit yet.</p>
				)}
			</div>

			<div className="flex items-center justify-end gap-2 border-t border-border/60 pt-3">
				<Button type="button" variant="outline" className="min-h-11" onClick={onClose}>
					Back
				</Button>
				<Button
					type="button"
					data-testid="preview-submit"
					disabled={loading || busy || !canSubmit || !!error}
					className="min-h-11"
					onClick={() => {
						onClose();
						onSubmit();
					}}
				>
					{submitLabel}
				</Button>
			</div>
		</HostDialog>
	);
}

export function PreviewTriggerButton({
	disabled,
	onClick,
}: {
	disabled?: boolean;
	onClick: () => void;
}) {
	return (
		<Button
			type="button"
			variant="outline"
			data-testid="submission-preview-button"
			disabled={disabled}
			onClick={onClick}
			className="min-h-11 h-11 rounded-[6px] px-3 text-xs font-medium"
		>
			<EyeIcon className="mr-1.5 size-3.5" aria-hidden />
			Preview
		</Button>
	);
}

const INTERIM_INTENTS: readonly InterimCheckIntent[] = ["check-work", "direction", "hint", "explain-step"];

export function InterimCheckDialog({
	open,
	onClose,
	onSubmit,
	busy = false,
}: {
	open: boolean;
	onClose: () => void;
	onSubmit: (intent: InterimCheckIntent, focusStep?: string) => Promise<void>;
	busy?: boolean;
}) {
	const [intent, setIntent] = useState<InterimCheckIntent>("check-work");
	const [focusStep, setFocusStep] = useState("");
	const focusInputRef = useRef<HTMLInputElement>(null);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!open) {
			setError(null);
			setSubmitting(false);
		}
	}, [open]);

	const handleSend = async () => {
		if (submitting || busy) return;
		setSubmitting(true);
		setError(null);
		try {
			const trimmed = (focusInputRef.current?.value ?? focusStep).trim();
			await onSubmit(intent, trimmed || undefined);
			setFocusStep("");
			if (focusInputRef.current) focusInputRef.current.value = "";
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not request interim check. Your draft has been kept.");
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<HostDialog
			open={open}
			aria-label="Interim sheet check"
			onClose={() => {
				if (submitting) return;
				onClose();
				return "closed";
			}}
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80 p-3" }}
			frame={<div data-testid="interim-check-dialog" className="max-h-[90dvh] w-full max-w-lg space-y-4 overflow-auto rounded-2xl border bg-card p-5 text-card-foreground shadow-xl" />}
		>
			<div className="flex items-center justify-between gap-2">
				<h2 className="font-title text-lg font-medium">Check your current sheet</h2>
				<button
					type="button"
					disabled={submitting}
					className="min-h-11 px-2 text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
					onClick={onClose}
				>
					Close
				</button>
			</div>

			{error && (
				<p role="alert" data-testid="interim-check-error" className="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
					{error}
				</p>
			)}

			<div className="space-y-3 text-sm">
				<div role="group" aria-label="Check type" className="flex flex-wrap gap-2">
					{INTERIM_INTENTS.map(id => (
						<button
							key={id}
							type="button"
							data-interim-intent={id}
							aria-pressed={intent === id}
							disabled={submitting || busy}
							onClick={() => setIntent(id)}
							className="min-h-11 rounded-lg border px-3 text-xs font-medium transition-colors hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground disabled:opacity-50"
						>
							{INTERIM_CHECK_LABELS[id]}
						</button>
					))}
				</div>

				<label className="block space-y-1">
					<span className="text-xs font-medium text-muted-foreground">Which step or focus? (optional)</span>
					<input
						ref={focusInputRef}
						type="text"
						maxLength={300}
						data-testid="interim-check-focus"
						disabled={submitting || busy}
						value={focusStep}
						onChange={e => setFocusStep(e.target.value)}
						placeholder="e.g. Step 2: factoring the denominator"
						className="min-h-11 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none focus:border-primary/60 disabled:opacity-50"
					/>
				</label>

				<p className="text-xs text-muted-foreground">
					Sends your full current sheet. Recorded as help. Your problem and draft stay open.
				</p>
			</div>

			<div className="flex items-center justify-end gap-2 border-t border-border/60 pt-3">
				<Button type="button" variant="outline" className="min-h-11" disabled={submitting} onClick={onClose}>
					Cancel
				</Button>
				<Button
					type="button"
					data-testid="interim-check-send"
					className="min-h-11"
					disabled={submitting || busy}
					onClick={() => { void handleSend(); }}
				>
					{submitting ? "Checking…" : "Send for check"}
				</Button>
			</div>
		</HostDialog>
	);
}
