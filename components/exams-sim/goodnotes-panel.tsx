"use client";

/**
 * M5 GoodNotes PDF Workflow Panel:
 * 1. Export clean A4 exam paper PDF (Squared / Lined / Blank) with automatic Printable HTML fallback.
 * 2. Re-upload annotated GoodNotes PDF, inspect every page individually, and confirm page-to-task mapping.
 */

import { useRef, useState } from "react";
import { DownloadIcon, ExternalLinkIcon, FileUpIcon, PrinterIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { uploadAttachmentFile } from "@/components/attachment-staging";
import type {
	ExamPaperGridStyle,
	GoodNotesPageMapping,
	MockExamSimulation,
	PdfPageClassification,
} from "@/src/core";
import { cn } from "@/lib/utils";

const PAGE_CLASS_LABELS: Record<PdfPageClassification, string> = {
	text: "Text",
	scanned_image: "Scanned",
	annotated_handwriting: "Handwritten",
	empty: "Blank",
	unreadable: "Unclear",
};

export function GoodNotesPanel({
	simulation,
	onUpdated,
}: {
	simulation: MockExamSimulation;
	onUpdated: (sim: MockExamSimulation) => void;
}) {
	const fileRef = useRef<HTMLInputElement>(null);
	const [gridStyle, setGridStyle] = useState<ExamPaperGridStyle>("squared");
	const [compact, setCompact] = useState(false);
	const [downloading, setDownloading] = useState(false);
	const [uploading, setUploading] = useState(false);
	const [savingMapping, setSavingMapping] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const [showFallbackLink, setShowFallbackLink] = useState(false);

	const pdfBaseUrl = `/api/exams/simulations/${encodeURIComponent(simulation.id)}/paper.pdf?grid=${gridStyle}${compact ? "&compact=1" : ""}`;
	const htmlFallbackUrl = `${pdfBaseUrl}&format=html`;

	async function downloadPdf() {
		setDownloading(true);
		setNotice(null);
		setShowFallbackLink(false);
		try {
			const res = await fetch(pdfBaseUrl);
			if (!res.ok) {
				setShowFallbackLink(true);
				setNotice("Could not generate exam paper. Open the printable A4 sheet below instead.");
				return;
			}
			const fallback = res.headers.get("X-LH-PDF-Fallback");
			if (fallback === "html" || res.headers.get("Content-Type")?.includes("text/html")) {
				setShowFallbackLink(true);
				const win = window.open(htmlFallbackUrl, "_blank", "noopener,noreferrer");
				const reason = res.headers.get("X-LH-PDF-Fallback-Reason");
				if (win) {
					setNotice(
						reason ??
							"Opened the printable A4 sheet — use Print → Save as PDF to import into GoodNotes.",
					);
				} else {
					setNotice(
						`${reason ? `${reason} ` : ""}Your browser blocked the automatic tab — tap "Open Printable A4 Sheet" below.`,
					);
				}
				return;
			}
			const blob = await res.blob();
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = `${simulation.title.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 50) || "practice-exam"}.pdf`;
			document.body.appendChild(a);
			a.click();
			a.remove();
			// WebKit / iPadOS Safari requires deferring revokeObjectURL so the download stream is not aborted.
			setTimeout(() => URL.revokeObjectURL(url), 10_000);
			setNotice("Exam PDF downloaded. Import it into GoodNotes, solve it, and re-upload your annotated PDF below.");
		} finally {
			setDownloading(false);
		}
	}

	async function handleGoodNotesUpload(file: File | undefined) {
		if (!file) return;
		setUploading(true);
		setNotice(null);
		try {
			const uploaded = await uploadAttachmentFile(file);
			const res = await fetch(`/api/exams/simulations/${encodeURIComponent(simulation.id)}/draft`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ action: "attach_goodnotes_pdf", attachmentId: uploaded.id }),
			});
			const data = (await res.json().catch(() => ({}))) as { simulation?: MockExamSimulation; error?: string };
			if (!res.ok || !data.simulation) {
				setNotice(data.error ?? "Could not inspect the uploaded PDF.");
				return;
			}
			onUpdated(data.simulation);
			setNotice(`Uploaded "${file.name}" (${data.simulation.goodNotesUpload?.pageCount ?? 0} pages). Review the page-to-task links below before submitting.`);
		} catch (err) {
			setNotice(err instanceof Error ? err.message : "Upload failed.");
		} finally {
			setUploading(false);
			if (fileRef.current) fileRef.current.value = "";
		}
	}

	async function togglePageTask(pageNo: number, taskId: string) {
		if (!simulation.goodNotesUpload) return;
		const nextPages: GoodNotesPageMapping[] = simulation.goodNotesUpload.pages.map((p) => {
			if (p.page !== pageNo) return p;
			const has = p.taskIds.includes(taskId);
			return {
				...p,
				taskIds: has ? p.taskIds.filter((id) => id !== taskId) : [...p.taskIds, taskId],
			};
		});
		setSavingMapping(true);
		try {
			const res = await fetch(`/api/exams/simulations/${encodeURIComponent(simulation.id)}/draft`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ goodNotesPages: nextPages }),
			});
			if (res.ok) {
				const data = (await res.json()) as { simulation: MockExamSimulation };
				onUpdated(data.simulation);
			}
		} finally {
			setSavingMapping(false);
		}
	}

	return (
		<div className="space-y-5" data-testid="goodnotes-workflow-panel">
			{notice && (
				<div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-4 py-2.5 text-xs text-foreground">
					<span>{notice}</span>
					{showFallbackLink && (
						<a
							href={htmlFallbackUrl}
							target="_blank"
							rel="noopener noreferrer"
							data-testid="goodnotes-open-printable-fallback"
							className="inline-flex min-h-9 items-center gap-1 rounded-md border border-foreground/40 bg-accent px-2.5 py-1 font-medium text-foreground"
						>
							<span>Open Printable A4 Sheet</span>
							<ExternalLinkIcon className="size-3" />
						</a>
					)}
				</div>
			)}

			{/* Step 1: Export A4 Exam Paper */}
			<section className="rounded-xl border border-border/70 bg-card p-5 space-y-4">
				<div>
					<h2 className="text-base font-medium">1. Export Clean A4 Exam Paper</h2>
					<p className="text-xs text-muted-foreground">
						Choose your preferred answer paper style for Apple Pencil / GoodNotes (no rubrics or answers included).
					</p>
				</div>

				<div className="flex flex-wrap items-center gap-3">
					<div className="inline-flex rounded-lg border border-border bg-background p-0.5">
						{(
							[
								{ id: "squared", label: "Squared (5mm)" },
								{ id: "lined", label: "Lined" },
								{ id: "blank", label: "Blank" },
							] as const
						).map((opt) => (
							<button
								key={opt.id}
								type="button"
								onClick={() => setGridStyle(opt.id)}
								className={cn(
									"min-h-10 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 rounded-md px-3 py-1 text-xs font-medium transition-colors",
									gridStyle === opt.id ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
								)}
							>
								{opt.label}
							</button>
						))}
					</div>

					<label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
						<input
							type="checkbox"
							checked={compact}
							onChange={(e) => setCompact(e.target.checked)}
							className="size-4 accent-foreground"
						/>
						<span>Compact layout (fewer pages)</span>
					</label>
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<Button
						type="button"
						size="sm"
						disabled={downloading}
						onClick={() => void downloadPdf()}
						className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
					>
						<DownloadIcon className="size-4" />
						<span>{downloading ? "Preparing PDF…" : "Download A4 Exam PDF"}</span>
					</Button>
					<Button
						asChild
						size="sm"
						variant="outline"
						className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
					>
						<a href={htmlFallbackUrl} target="_blank" rel="noopener noreferrer">
							<PrinterIcon className="size-4" />
							<span>Open Printable Sheet</span>
							<ExternalLinkIcon className="size-3" />
						</a>
					</Button>
				</div>
			</section>

			{/* Step 2: Upload Solved GoodNotes PDF */}
			<section className="rounded-xl border border-border/70 bg-card p-5 space-y-4">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div>
						<h2 className="text-base font-medium">2. Re-upload Your Solved GoodNotes PDF</h2>
						<p className="text-xs text-muted-foreground">
							Export your completed PDF from GoodNotes and upload it here. Each page is rendered for handwriting review.
						</p>
					</div>
					<div>
						<input
							ref={fileRef}
							type="file"
							accept="application/pdf,.pdf"
							onChange={(e) => void handleGoodNotesUpload(e.target.files?.[0])}
							className="hidden"
						/>
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={uploading}
							onClick={() => fileRef.current?.click()}
							className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
						>
							<FileUpIcon className="size-4" />
							<span>{uploading ? "Inspecting PDF…" : simulation.goodNotesUpload ? "Replace Solved PDF" : "Upload Solved PDF"}</span>
						</Button>
					</div>
				</div>

				{simulation.goodNotesUpload && (
					<div className="space-y-3 rounded-lg border border-border/70 bg-background/60 p-4">
						<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
							<span className="font-medium text-foreground">{simulation.goodNotesUpload.filename}</span>
							<span className="text-muted-foreground">
								{simulation.goodNotesUpload.pageCount} page{simulation.goodNotesUpload.pageCount === 1 ? "" : "s"}
								{savingMapping ? " · Saving mapping…" : ""}
							</span>
						</div>

						{simulation.goodNotesUpload.warnings.length > 0 && (
							<div className="rounded-md border border-border bg-card p-2.5 text-xs text-muted-foreground space-y-0.5">
								{simulation.goodNotesUpload.warnings.map((w, i) => (
									<p key={i}>• {w}</p>
								))}
							</div>
						)}

						<div className="space-y-2">
							<p className="text-xs font-medium text-foreground">Confirm which task(s) appear on each page:</p>
							<div className="space-y-2">
								{simulation.goodNotesUpload.pages.map((page) => (
									<div
										key={page.page}
										className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-card px-3 py-2 text-xs"
									>
										<div className="flex items-center gap-2">
											<span className="font-medium text-foreground">Page {page.page}</span>
											<span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
												{PAGE_CLASS_LABELS[page.classification]}
											</span>
										</div>
										<div className="flex flex-wrap gap-1.5">
											{simulation.tasks.map((task) => {
												const active = page.taskIds.includes(task.id);
												return (
													<button
														key={task.id}
														type="button"
														onClick={() => void togglePageTask(page.page, task.id)}
														className={cn(
															"min-h-9 lg:min-h-0 [@media(pointer:coarse)]:min-h-10 rounded-md border px-2 py-0.5 text-xs transition-colors",
															active
																? "border-foreground bg-accent text-foreground"
																: "border-border text-muted-foreground hover:text-foreground",
														)}
													>
														Task {task.number}
													</button>
												);
											})}
										</div>
									</div>
								))}
							</div>
						</div>
					</div>
				)}
			</section>
		</div>
	);
}
