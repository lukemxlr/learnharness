"use client";

import { useState } from "react";
import type { ImageContent } from "@earendil-works/pi-ai";
import { FileCode2Icon, FileSpreadsheetIcon, FileTextIcon } from "lucide-react";
import type { AttachmentRef } from "@/src/core";
import { useSessionMermaid } from "./session-overlay";

// Use session prose metrics, not the compact labels surrounding thinking/images.
const previewSize = "calc(var(--lh-prose-size) * var(--lh-prose-leading) * 5)";

function SaveToLibraryButton({ chatId, attachmentId }: { chatId: string; attachmentId: string }) {
	const [state, setState] = useState<"idle" | "saving" | "saved" | "inLibrary">("idle");
	const [error, setError] = useState<string | null>(null);

	async function save() {
		if (state === "saving" || state === "saved" || state === "inLibrary") return;
		setState("saving");
		setError(null);
		try {
			const res = await fetch(
				`/api/chats/${encodeURIComponent(chatId)}/attachments/${encodeURIComponent(attachmentId)}/save-to-library`,
				{ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) },
			);
			const data = (await res.json().catch(() => ({}))) as { reused?: boolean; error?: string };
			if (!res.ok) throw new Error(data.error ?? "Could not save to Study Library.");
			setState(data.reused ? "inLibrary" : "saved");
		} catch (err) {
			setState("idle");
			setError(err instanceof Error ? err.message : "Could not save to Study Library.");
		}
	}

	const label = state === "saving" ? "Saving…" : state === "saved" ? "Saved" : state === "inLibrary" ? "In Library" : "Save to Library";
	return (
		<span className="inline-flex flex-wrap items-center gap-1.5">
			<button
				type="button"
				disabled={state === "saving" || state === "saved" || state === "inLibrary"}
				onClick={() => void save()}
				className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center rounded-md border border-border/70 bg-background/70 px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-60"
			>
				{label}
			</button>
			{error && (
				<span role="alert" className="text-xs text-destructive">
					{error}
				</span>
			)}
		</span>
	);
}

/** Explicit native image data and persisted attachment references. */
export function SubmittedImages({
	chatId,
	images,
	labels,
	attachments,
}: {
	chatId?: string;
	images?: readonly Readonly<ImageContent>[];
	labels?: readonly string[];
	attachments?: readonly AttachmentRef[];
}) {
	const viewer = useSessionMermaid();
	if (!images?.length && !attachments?.length) return null;
	const imageAttachments = attachments?.filter((att) => att.kind === "image") ?? [];
	const fileAttachments = attachments?.filter((att) => att.kind !== "image") ?? [];
	return <div className="w-full space-y-3" data-testid="submitted-images">
		{fileAttachments.length > 0 && (
			<div className="mt-2 flex flex-wrap gap-2">
				{fileAttachments.map((att, index) => (
					<span key={`${att.id}-${index}`} className="inline-flex flex-wrap items-center gap-1.5">
					<a
						href={att.url}
						target="_blank"
						rel="noopener noreferrer"
						data-testid={att.kind === "pdf" ? "submitted-pdf-attachment" : "submitted-file-attachment"}
						className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background/70 px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
					>
						{att.kind === "text" ? (
							<FileCode2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
						) : att.kind === "document" ? (
							<FileSpreadsheetIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
						) : (
							<FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
						)}
						<span>{att.filename}</span>
					</a>
					{chatId && <SaveToLibraryButton chatId={chatId} attachmentId={att.id} />}
					</span>
				))}
			</div>
		)}
		{images?.map((image, index) => <ImagePreview key={`inline-${index}`} image={image} label={labels?.[index]} />)}
		{imageAttachments.map((att, index) => {
			const src = att.url;
			const preview = (
				// eslint-disable-next-line @next/next/no-img-element
				<img src={src} alt={att.filename} draggable={false} className="block h-auto max-w-full opacity-100"
					style={{ maxHeight: previewSize, maxWidth: `min(100%, ${previewSize})` }} />
			);
			return <figure key={`att-${att.id}-${index}`} className="mx-auto my-3 w-fit max-w-full">
				{viewer?.openImage ? <button type="button" className="block max-w-full cursor-zoom-in" aria-label={`Open ${att.filename} fullscreen`}
					onClick={event => {
						const element = event.currentTarget.querySelector("img");
						if (element?.naturalWidth && element.naturalHeight) viewer.openImage?.({
							src, width: element.naturalWidth, height: element.naturalHeight, label: att.filename, opener: event.currentTarget,
						});
					}}>{preview}</button> : preview}
				{chatId && (
					<div className="mt-2 flex justify-center">
						<SaveToLibraryButton chatId={chatId} attachmentId={att.id} />
					</div>
				)}
			</figure>;
		})}
	</div>;
}

function ImagePreview({ image, label }: { image: Readonly<ImageContent>; label?: string }) {
	const viewer = useSessionMermaid();
	const [failedSource, setFailedSource] = useState<string>();
	const src = `data:${image.mimeType};base64,${image.data}`;
	// Shape checks cannot guarantee the browser can decode a saved raster.
	if (failedSource === src) return null;
	const preview = (
		// Native accepted bytes have no remote optimization or re-encoding.
		// eslint-disable-next-line @next/next/no-img-element
		<img src={src} alt={label ?? "Submitted image"} draggable={false} onError={() => setFailedSource(src)}
			className="block h-auto max-w-full opacity-100" style={{ maxHeight: previewSize, maxWidth: `min(100%, ${previewSize})` }} />
	);
	return <figure className="mx-auto my-3 w-fit max-w-full">
		{viewer?.openImage ? <button type="button" className="block max-w-full cursor-zoom-in" aria-label={label ? `Open ${label} fullscreen` : "Open submitted image fullscreen"}
			onClick={event => {
				const element = event.currentTarget.querySelector("img");
				if (element?.naturalWidth && element.naturalHeight) viewer.openImage?.({
					src, width: element.naturalWidth, height: element.naturalHeight, label, opener: event.currentTarget,
				});
			}}>{preview}</button> : preview}
		{label && <figcaption className="mt-1 break-all text-center text-xs text-muted-foreground">{label}</figcaption>}
	</figure>;
}
