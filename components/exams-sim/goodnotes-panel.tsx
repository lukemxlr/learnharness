"use client";

/**
 * M5 GoodNotes PDF Workflow Panel:
 * 1. Export clean A4 exam paper PDF (Squared / Lined / Blank) — auto-collapses once solved PDF is uploaded
 *    so Step 2 & Page Review own the iPad Split View viewport.
 * 2. Large Drag & Drop + Tap upload zone for solved GoodNotes PDFs.
 * 3. Warm-amber warnings + clean per-page cards (summary view with on-demand "Change" task picker
 *    instead of a dense 4x4 button wall) + bottom primary Submit button.
 */

import { useEffect, useRef, useState } from "react";
import {
	AlertTriangleIcon,
	CheckCircle2Icon,
	ChevronDownIcon,
	ClockIcon,
	DownloadIcon,
	ExternalLinkIcon,
	FileUpIcon,
	SendIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { uploadAttachmentFile } from "@/components/attachment-staging";
import {
	isGoodNotesPageConfirmedBlankAll,
	isGoodNotesPageConfirmedBlankForTask,
	MAX_GOODNOTES_GRADING_PAGES,
	selectGoodNotesPagesForGrading,
	type ExamPaperGridStyle,
	type GoodNotesPageMapping,
	type MockExamSimulation,
	type PdfPageClassification,
} from "@/src/core";
import { cn } from "@/lib/utils";

const PAGE_CLASS_META: Record<
	PdfPageClassification,
	{ label: string; badgeClass: string; warning?: boolean }
> = {
	text: {
		label: "Typed text",
		badgeClass: "border-[#22c55e]/35 bg-[#22c55e]/10 text-[#22c55e]",
	},
	scanned_image: {
		label: "Scanned",
		badgeClass: "border-[#38bdf8]/35 bg-[#38bdf8]/10 text-[#38bdf8]",
	},
	annotated_handwriting: {
		label: "Handwritten",
		badgeClass: "border-[#22c55e]/35 bg-[#22c55e]/10 text-[#22c55e]",
	},
	empty: {
		label: "Appears blank",
		badgeClass: "border-[#f59e0b]/45 bg-[#f59e0b]/12 text-[#f59e0b]",
		warning: true,
	},
	unreadable: {
		label: "Hard to read",
		badgeClass: "border-[#f59e0b]/45 bg-[#f59e0b]/12 text-[#f59e0b]",
		warning: true,
	},
};

const GRID_LABELS: Record<ExamPaperGridStyle, string> = {
	squared: "Squared, 5mm",
	lined: "Lined",
	blank: "Blank",
};

export function GoodNotesPanel({
	simulation,
	onUpdated,
	onBusyChange,
	defaultPaperStyle = "squared",
	timerPausedForPrep = false,
	timerRunning = false,
	onStartTimer,
	onRequestSubmit,
	onSubmitDirect,
	unsavedSketchTasks,
	onOpenSketchTask,
	submitting = false,
}: {
	simulation: MockExamSimulation;
	onUpdated: (sim: MockExamSimulation) => void;
	onBusyChange?: (busy: boolean) => void;
	defaultPaperStyle?: ExamPaperGridStyle;
	timerPausedForPrep?: boolean;
	timerRunning?: boolean;
	onStartTimer?: () => void;
	onRequestSubmit?: () => void;
	onSubmitDirect?: () => void;
	unsavedSketchTasks?: ReadonlyArray<{ taskId: string; number: number; index: number }>;
	onOpenSketchTask?: (taskIndex: number) => void;
	submitting?: boolean;
}) {
	const fileRef = useRef<HTMLInputElement>(null);
	const userPickedGridRef = useRef(false);
	const latestPagesRef = useRef<GoodNotesPageMapping[]>(simulation.goodNotesUpload?.pages ?? []);
	const latestAttachmentIdRef = useRef<string | undefined>(simulation.goodNotesUpload?.attachmentId);
	latestAttachmentIdRef.current = simulation.goodNotesUpload?.attachmentId;
	const mappingQueueRef = useRef<Promise<void>>(Promise.resolve());
	const [pendingMappingCount, setPendingMappingCount] = useState(0);
	const [gridStyle, setGridStyle] = useState<ExamPaperGridStyle>(defaultPaperStyle);
	const [compact, setCompact] = useState(false);
	const [exportStepOpen, setExportStepOpen] = useState(!simulation.goodNotesUpload);
	const [editingPages, setEditingPages] = useState<Record<number, boolean>>({});
	const [previewPages, setPreviewPages] = useState<Record<number, boolean>>({});
	const [previewImgFailed, setPreviewImgFailed] = useState<Record<string, boolean>>({});
	const [previewRetrySeq, setPreviewRetrySeq] = useState<Record<string, number>>({});
	const [pageErrors, setPageErrors] = useState<Record<number, { message: string; retry: () => void }>>({});
	const [linkingMissingTaskId, setLinkingMissingTaskId] = useState<string | null>(null);
	const [confirmSubmitWithIssues, setConfirmSubmitWithIssues] = useState(false);
	const [dragActive, setDragActive] = useState(false);
	const [downloading, setDownloading] = useState(false);
	const [uploading, setUploading] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const [showFallbackLink, setShowFallbackLink] = useState(false);

	const savingMapping = pendingMappingCount > 0;
	const busyNow = uploading || savingMapping;
	useEffect(() => {
		onBusyChange?.(busyNow);
	}, [busyNow, onBusyChange]);
	useEffect(() => {
		return () => onBusyChange?.(false);
	}, [onBusyChange]);

	useEffect(() => {
		if (pendingMappingCount === 0 && simulation.goodNotesUpload?.pages) {
			latestPagesRef.current = simulation.goodNotesUpload.pages;
		}
	}, [simulation.goodNotesUpload?.pages, pendingMappingCount]);

	useEffect(() => {
		if (!userPickedGridRef.current) {
			setGridStyle(defaultPaperStyle);
		}
	}, [defaultPaperStyle]);

	// Reset all per-file UI state cleanly whenever a PDF is attached or replaced
	useEffect(() => {
		if (simulation.goodNotesUpload) {
			setExportStepOpen(false);
		}
		setEditingPages({});
		setPreviewPages({});
		setPreviewImgFailed({});
		setPreviewRetrySeq({});
		setPageErrors({});
		setLinkingMissingTaskId(null);
		setConfirmSubmitWithIssues(false);
	}, [simulation.goodNotesUpload?.attachmentId]);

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
				setNotice("Could not generate the PDF directly. Use the printable A4 view below to save as PDF.");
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
							"Opened the printable A4 view — choose Share or Print → Save as PDF to open in GoodNotes. Your exam timer stays unchanged until you start it.",
					);
				} else {
					setNotice(
						`${reason ? `${reason} ` : ""}Tap "Open Printable A4 View" below to export to GoodNotes.`,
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
			setNotice(
				timerRunning
					? "Exam paper re-exported (timer unchanged). Import into GoodNotes and upload your completed PDF below."
					: "Exam paper downloaded! Open it in GoodNotes, then tap 'Start Timed Exam' when you're ready to start the clock.",
			);
		} catch {
			setShowFallbackLink(true);
			setNotice("Network error generating the PDF directly. Use the printable A4 view below to save as PDF for GoodNotes.");
		} finally {
			setDownloading(false);
		}
	}

	async function handleGoodNotesUpload(file: File | undefined) {
		if (!file) return;
		if (file.type && file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
			setNotice("Please upload a PDF file exported from GoodNotes (or any PDF annotation app).");
			return;
		}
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
			setExportStepOpen(false);
			setNotice(
				`Uploaded "${file.name}" (${data.simulation.goodNotesUpload?.pageCount ?? 0} pages). Confirm page links below, then submit for grading.`,
			);
		} catch (err) {
			setNotice(err instanceof Error ? err.message : "Upload failed.");
		} finally {
			setUploading(false);
			if (fileRef.current) fileRef.current.value = "";
		}
	}

	async function enqueuePageUpdate(
		pageNo: number,
		transform: (pages: GoodNotesPageMapping[]) => GoodNotesPageMapping[],
		errorMessage: string,
		retryFn: () => void,
	) {
		const targetAttachmentId = simulation.goodNotesUpload?.attachmentId;
		if (!targetAttachmentId) return;
		setPendingMappingCount((c) => c + 1);
		setPageErrors((prev) => {
			const next = { ...prev };
			delete next[pageNo];
			return next;
		});
		const run = async () => {
			// Skip stale queued mapping saves if the student already replaced the PDF
			if (latestAttachmentIdRef.current !== targetAttachmentId) {
				setPendingMappingCount((c) => Math.max(0, c - 1));
				return;
			}
			const basePages = latestPagesRef.current.length > 0
				? latestPagesRef.current
				: (simulation.goodNotesUpload?.pages ?? []);
			const nextPages = transform(basePages);
			try {
				const res = await fetch(`/api/exams/simulations/${encodeURIComponent(simulation.id)}/draft`, {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						goodNotesAttachmentId: targetAttachmentId,
						goodNotesPages: nextPages,
					}),
				});
				const data = (await res.json().catch(() => ({}))) as { simulation?: MockExamSimulation; error?: string };
				if (latestAttachmentIdRef.current !== targetAttachmentId) return;
				if (!res.ok || !data.simulation) {
					setPageErrors((prev) => ({
						...prev,
						[pageNo]: {
							message: data.error ?? errorMessage,
							retry: retryFn,
						},
					}));
					return;
				}
				latestPagesRef.current = data.simulation.goodNotesUpload?.pages ?? nextPages;
				onUpdated(data.simulation);
			} catch {
				if (latestAttachmentIdRef.current !== targetAttachmentId) return;
				setPageErrors((prev) => ({
					...prev,
					[pageNo]: {
						message: `Network error — ${errorMessage}`,
						retry: retryFn,
					},
				}));
			} finally {
				setPendingMappingCount((c) => Math.max(0, c - 1));
			}
		};
		mappingQueueRef.current = mappingQueueRef.current.then(run, run);
		await mappingQueueRef.current;
	}

	async function togglePageTask(pageNo: number, taskId: string) {
		await enqueuePageUpdate(
			pageNo,
			(basePages) =>
				basePages.map((p) => {
					if (p.page !== pageNo) return p;
					const has = p.taskIds.includes(taskId);
					return {
						...p,
						taskIds: has ? p.taskIds.filter((id) => id !== taskId) : [...p.taskIds, taskId],
						matchSource: "manual",
					};
				}),
			`Could not save task link for Page ${pageNo}.`,
			() => void togglePageTask(pageNo, taskId),
		);
	}

	async function togglePageConfirmedContent(pageNo: number, confirmed: boolean) {
		await enqueuePageUpdate(
			pageNo,
			(basePages) =>
				basePages.map((p) =>
					p.page === pageNo
						? {
								...p,
								userConfirmedContent: confirmed,
								...(confirmed ? { userConfirmedBlank: false, userConfirmedBlankTaskIds: undefined } : {}),
							}
						: p,
				),
			`Could not update grading inclusion for Page ${pageNo}.`,
			() => void togglePageConfirmedContent(pageNo, confirmed),
		);
	}

	async function togglePageConfirmedBlank(pageNo: number, confirmedBlank: boolean) {
		await enqueuePageUpdate(
			pageNo,
			(basePages) =>
				basePages.map((p) =>
					p.page === pageNo
						? {
								...p,
								userConfirmedBlank: confirmedBlank,
								userConfirmedBlankTaskIds: undefined,
								...(confirmedBlank ? { userConfirmedContent: false } : {}),
							}
						: p,
				),
			`Could not mark Page ${pageNo} as intentionally blank.`,
			() => void togglePageConfirmedBlank(pageNo, confirmedBlank),
		);
	}

	const upload = simulation.goodNotesUpload;
	const taskNumberById = new Map(simulation.tasks.map((t) => [t.id, t.number]));
	const tasksWithAnswerEvidenceIds = new Set<string>();
	const warningPages: GoodNotesPageMapping[] = [];
	// Single canonical 24-page selection shared 1:1 with ExamRunner and server grader
	const selection = selectGoodNotesPagesForGrading(upload?.pages ?? []);
	const includedGradingPages = selection.includedPages;
	const excludedByLimitPages = selection.excludedByLimitPages;
	const eligiblePageCount = selection.eligiblePages.length;
	const exceedsPageLimit = excludedByLimitPages.length > 0;

	if (upload) {
		for (const p of upload.pages) {
			const confirmed = Boolean(p.userConfirmedContent);
			const confirmedBlank = isGoodNotesPageConfirmedBlankAll(p);
			if ((p.classification === "empty" || p.classification === "unreadable") && !confirmed && !confirmedBlank) {
				warningPages.push(p);
			}
		}
		for (const p of includedGradingPages) {
			for (const tid of p.taskIds) tasksWithAnswerEvidenceIds.add(tid);
		}
	}

	const digitalAnsweredTaskIds = new Set<string>(
		simulation.tasks
			.filter((t) => {
				const a = simulation.answers[t.id];
				return Boolean(a?.text.trim()) || (a?.attachmentIds.length ?? 0) > 0;
			})
			.map((t) => t.id),
	);
	const tasksWithAnyWorkIds = new Set<string>([...tasksWithAnswerEvidenceIds, ...digitalAnsweredTaskIds]);

	const coveredTaskNums = simulation.tasks
		.filter((t) => tasksWithAnswerEvidenceIds.has(t.id))
		.map((t) => t.number);
	const digitalOnlyTaskNums = simulation.tasks
		.filter((t) => !tasksWithAnswerEvidenceIds.has(t.id) && digitalAnsweredTaskIds.has(t.id))
		.map((t) => t.number);
	// Missing work excludes tasks that already have typed/uploaded on-screen answers
	const missingTasks = simulation.tasks.filter((t) => !tasksWithAnyWorkIds.has(t.id));
	// Track tasks explicitly confirmed as intentionally blank (so they never masquerade as "unlinked")
	const confirmedBlankTasks = missingTasks.filter((t) =>
		Boolean(upload?.pages.some((p) => p.taskIds.includes(t.id) && isGoodNotesPageConfirmedBlankForTask(p, t.id))),
	);
	const confirmedBlankTaskIds = new Set(confirmedBlankTasks.map((t) => t.id));
	// Track EVERY excluded page linked to ANY task (even if that task ALSO has another readable page!)
	const excludedPagesList: Array<{
		page: GoodNotesPageMapping;
		taskNums: number[];
		reason: "blank" | "unreadable" | "limit";
	}> = [];
	const seenExcludedPages = new Set<number>();
	for (const ep of excludedByLimitPages) {
		seenExcludedPages.add(ep.page);
		const nums = ep.taskIds
			.map((id) => taskNumberById.get(id))
			.filter((n): n is number => typeof n === "number")
			.sort((a, b) => a - b);
		excludedPagesList.push({ page: ep, taskNums: nums, reason: "limit" });
	}
	for (const wp of warningPages) {
		if (seenExcludedPages.has(wp.page)) continue;
		seenExcludedPages.add(wp.page);
		const nums = wp.taskIds
			.map((id) => taskNumberById.get(id))
			.filter((n): n is number => typeof n === "number")
			.sort((a, b) => a - b);
		excludedPagesList.push({
			page: wp,
			taskNums: nums,
			reason: wp.classification === "unreadable" ? "unreadable" : "blank",
		});
	}
	excludedPagesList.sort((a, b) => a.page.page - b.page.page);
	const trulyUnlinkedTasks = missingTasks.filter(
		(t) => !confirmedBlankTaskIds.has(t.id) && !excludedPagesList.some((ex) => ex.page.taskIds.includes(t.id)),
	);
	const hasUnsavedSketches = (unsavedSketchTasks?.length ?? 0) > 0;
	const hasSubmitIssues = excludedPagesList.length > 0 || trulyUnlinkedTasks.length > 0 || hasUnsavedSketches;

	function inspectPage(pageNo: number) {
		setPreviewPages((prev) => ({ ...prev, [pageNo]: true }));
		requestAnimationFrame(() => {
			const card = document.getElementById(`goodnotes-page-${pageNo}`);
			card?.scrollIntoView({ behavior: "smooth", block: "center" });
			const focusTarget = card?.querySelector<HTMLElement>("[data-page-heading]") ?? card;
			if (focusTarget) {
				if (!focusTarget.hasAttribute("tabindex")) focusTarget.setAttribute("tabindex", "-1");
				focusTarget.focus({ preventScroll: true });
			}
		});
	}

	function describePageLinks(page: GoodNotesPageMapping): string {
		if (page.taskIds.length === 0) {
			return page.classification === "empty"
				? "Not linked (blank page)"
				: "Not linked to a task yet";
		}
		const nums = page.taskIds
			.map((id) => taskNumberById.get(id))
			.filter((n): n is number => typeof n === "number")
			.sort((a, b) => a - b);
		if (nums.length === 0) return "Linked";
		if (nums.length === 1) return `Linked to Task ${nums[0]}`;
		return `Linked to Tasks ${nums.slice(0, -1).join(", ")} & ${nums[nums.length - 1]}`;
	}

	return (
		<div className="space-y-4 font-sans" data-testid="goodnotes-workflow-panel">
			{/* Calm Late-Timer-Start Banner when preparing GoodNotes sheet */}
			{timerPausedForPrep && !upload && (
				<div
					role="status"
					className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm"
				>
					<div className="flex items-center gap-2.5 text-muted-foreground">
						<ClockIcon className="size-4 shrink-0 text-foreground" />
						<span>Timer is paused while you prepare your GoodNotes sheet — start it whenever you are ready.</span>
					</div>
					{onStartTimer && (
						<Button type="button" size="sm" onClick={onStartTimer} className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11">
							Start Timed Exam
						</Button>
					)}
				</div>
			)}

			{notice && (
				<div
					role="status"
					className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm text-foreground"
				>
					<span>{notice}</span>
					{showFallbackLink && (
						<a
							href={htmlFallbackUrl}
							target="_blank"
							rel="noopener noreferrer"
							data-testid="goodnotes-open-printable-fallback"
							className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-foreground/40 bg-accent px-3 py-1.5 text-xs font-medium text-foreground"
						>
							<span>Open Printable A4 View</span>
							<ExternalLinkIcon className="size-3.5" />
						</a>
					)}
				</div>
			)}

			{/* Step 1: Export A4 Exam Paper (auto-collapses once solved PDF is uploaded) */}
			<section className="rounded-xl border border-border/70 bg-card overflow-hidden">
				{upload && !exportStepOpen ? (
					<div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
						<div className="flex items-center gap-2.5 text-sm">
							<CheckCircle2Icon className="size-4 shrink-0 text-[#22c55e]" />
							<span className="font-medium text-foreground">1. Exam PDF exported</span>
							<span className="text-xs text-muted-foreground">({GRID_LABELS[gridStyle]})</span>
						</div>
						<button
							type="button"
							onClick={() => setExportStepOpen(true)}
							className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
						>
							<span>Change paper / re-export</span>
							<ChevronDownIcon className="size-3.5" />
						</button>
					</div>
				) : (
					<div className="p-5 space-y-4">
						<div className="flex items-start justify-between gap-3">
							<div className="space-y-1">
								<h2 className="text-base font-semibold text-foreground">1. Export Exam Paper for GoodNotes</h2>
								<p className="text-sm text-muted-foreground leading-relaxed">
									Open in GoodNotes → Export your completed PDF → Upload here.{" "}
									{simulation.durationMinutes !== null && (
										<span className="font-medium text-foreground">
											({timerRunning ? "Exam timer running" : "Exporting does not start the timer"})
										</span>
									)}
								</p>
							</div>
							{upload && (
								<button
									type="button"
									onClick={() => setExportStepOpen(false)}
									className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center rounded-md px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
								>
									Collapse
								</button>
							)}
						</div>

						<div className="flex flex-wrap items-center gap-3">
							<div
								role="group"
								aria-label="Exam paper background style"
								className="inline-flex rounded-lg border border-border bg-background p-0.5"
							>
								{(["squared", "lined", "blank"] as const).map((styleId) => (
									<button
										key={styleId}
										type="button"
										aria-pressed={gridStyle === styleId}
										onClick={() => {
											userPickedGridRef.current = true;
											setGridStyle(styleId);
										}}
										className={cn(
											"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-md px-3 py-1 text-xs font-medium transition-colors",
											gridStyle === styleId
												? "bg-accent text-foreground"
												: "text-muted-foreground hover:text-foreground",
										)}
									>
										{GRID_LABELS[styleId]}
									</button>
								))}
							</div>

							<label className="flex min-h-10 items-center gap-2 text-xs text-muted-foreground cursor-pointer">
								<input
									type="checkbox"
									checked={compact}
									onChange={(e) => setCompact(e.target.checked)}
									className="size-4 accent-foreground"
								/>
								<span>Compact layout (fewer pages)</span>
							</label>
						</div>

						<div className="flex flex-wrap items-center gap-4">
							<Button
								type="button"
								size="sm"
								disabled={downloading}
								onClick={() => void downloadPdf()}
								className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-2 px-4"
							>
								<DownloadIcon className="size-4" />
								<span>{downloading ? "Preparing PDF…" : "Export Exam Paper for GoodNotes"}</span>
							</Button>
							<a
								href={htmlFallbackUrl}
								target="_blank"
								rel="noopener noreferrer"
								className="inline-flex min-h-10 items-center gap-1 text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
							>
								<span>Open printable A4 view</span>
								<ExternalLinkIcon className="size-3" />
							</a>
						</div>
					</div>
				)}
			</section>

			{/* Step 2: Upload Solved GoodNotes PDF + Clean Page Review */}
			<section className="rounded-xl border border-border/70 bg-card p-5 space-y-4">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="space-y-1">
						<h2 className="text-base font-semibold text-foreground">
							2. {upload ? "Review Your Uploaded GoodNotes PDF" : "Upload Your Solved GoodNotes PDF"}
						</h2>
						<p className="text-sm text-muted-foreground">
							{upload
								? "Check that each handwritten page is linked to the right task, then submit for AI grading."
								: "Drag your completed PDF straight from GoodNotes (Split View) or tap to choose it from Files."}
						</p>
					</div>

					<input
						ref={fileRef}
						type="file"
						accept="application/pdf,.pdf"
						onChange={(e) => void handleGoodNotesUpload(e.target.files?.[0])}
						className="hidden"
					/>

					{upload && (
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={uploading}
							onClick={() => fileRef.current?.click()}
							className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 gap-1.5"
						>
							<FileUpIcon className="size-3.5" />
							<span>{uploading ? "Inspecting…" : "Replace PDF"}</span>
						</Button>
					)}
				</div>

				{/* Inviting Drag & Drop / Tap Zone (full-size before upload; drop-enabled on wrapper when uploaded) */}
				{!upload ? (
					<div
						role="button"
						tabIndex={0}
						onClick={() => fileRef.current?.click()}
						onKeyDown={(e) => {
							if (e.key === "Enter" || e.key === " ") {
								e.preventDefault();
								fileRef.current?.click();
							}
						}}
						onDragOver={(e) => {
							e.preventDefault();
							setDragActive(true);
						}}
						onDragLeave={() => setDragActive(false)}
						onDrop={(e) => {
							e.preventDefault();
							setDragActive(false);
							void handleGoodNotesUpload(e.dataTransfer.files?.[0]);
						}}
						className={cn(
							"flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-8 text-center transition-colors cursor-pointer",
							dragActive
								? "border-foreground bg-accent/70"
								: "border-border hover:border-muted-foreground/70 bg-background/50",
						)}
					>
						<div className="flex size-11 items-center justify-center rounded-full border border-border bg-card">
							<FileUpIcon className="size-5 text-foreground" />
						</div>
						<p className="text-sm font-medium text-foreground">
							{uploading ? "Reading your PDF pages…" : "Drop your solved GoodNotes PDF here"}
						</p>
						<p className="text-xs text-muted-foreground">
							or tap anywhere here to pick a PDF from Files
						</p>
					</div>
				) : (
					<div
						onDragOver={(e) => {
							e.preventDefault();
							setDragActive(true);
						}}
						onDragLeave={() => setDragActive(false)}
						onDrop={(e) => {
							e.preventDefault();
							setDragActive(false);
							void handleGoodNotesUpload(e.dataTransfer.files?.[0]);
						}}
						className={cn(
							"space-y-3 rounded-xl border p-4 transition-colors",
							dragActive ? "border-foreground bg-accent/30" : "border-border/70 bg-background/50",
						)}
					>
						{/* File Header */}
						<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
							<span className="font-medium text-foreground truncate">{upload.filename}</span>
							<span className="font-mono text-muted-foreground tabular-nums">
								{upload.pageCount} page{upload.pageCount === 1 ? "" : "s"}
								{savingMapping ? " · Saving…" : ""}
							</span>
						</div>

						{/* Above-the-Fold Coverage Summary + Priority Action (review missing work first when issues exist!) */}
						<div className="rounded-lg border border-border/70 bg-card p-3.5 space-y-2.5">
							<div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
								<div className="min-w-0 flex-1 space-y-1 text-xs">
									<p className="font-semibold text-foreground">
										Tasks ready: {tasksWithAnyWorkIds.size} of {simulation.tasks.length}
										{coveredTaskNums.length > 0 ? ` (PDF: Tasks ${coveredTaskNums.join(", ")})` : ""}
										{digitalOnlyTaskNums.length > 0
											? ` · On screen: Task${digitalOnlyTaskNums.length === 1 ? "" : "s"} ${digitalOnlyTaskNums.join(", ")}`
											: ""}
										{confirmedBlankTasks.length > 0
											? ` · Left blank: Task${confirmedBlankTasks.length === 1 ? "" : "s"} ${confirmedBlankTasks.map((t) => t.number).join(", ")}`
											: ""}
									</p>
									{includedGradingPages.length > 0 && (
										<p className="text-[11px] text-muted-foreground">
											Included pages: Page{includedGradingPages.length === 1 ? "" : "s"}{" "}
											{includedGradingPages.map((p) => p.page).join(", ")}
											{exceedsPageLimit ? ` (${includedGradingPages.length}/${MAX_GOODNOTES_GRADING_PAGES} page cap)` : ""}
										</p>
									)}
									{trulyUnlinkedTasks.length > 0 || excludedPagesList.length > 0 ? (
										<div className="space-y-1.5 text-[#f59e0b] font-medium">
											{trulyUnlinkedTasks.length > 0 && (
												<p>
													{trulyUnlinkedTasks.map((t) => `Task ${t.number}`).join(", ")}{" "}
													{trulyUnlinkedTasks.length === 1 ? "has" : "have"} no linked answer page yet
													{excludedPagesList.length === 0 ? " — link a page below." : "."}
												</p>
											)}
											{excludedPagesList.length > 0 && (
												<div className="flex flex-wrap items-center gap-1.5">
													<span>
														Check PDF ({excludedPagesList.length} page{excludedPagesList.length === 1 ? "" : "s"}):
														{exceedsPageLimit ? ` over ${MAX_GOODNOTES_GRADING_PAGES}-page cap` : ""}
													</span>
													{excludedPagesList.map(({ page, taskNums, reason }, idx) => {
														const taskTag =
															taskNums.length > 0
																? `Task${taskNums.length === 1 ? "" : "s"} ${taskNums.join(", ")}`
																: "Unlinked";
														const reasonTag =
															reason === "limit"
																? `over ${MAX_GOODNOTES_GRADING_PAGES}-page cap`
																: reason === "unreadable"
																	? "hard to read"
																	: "appears blank";
														return (
															<button
																key={`excl-page-${page.page}`}
																type="button"
																onClick={() => inspectPage(page.page)}
																className={cn(
																	"inline-flex min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
																	idx === 0
																		? "border-foreground bg-foreground text-background hover:opacity-90"
																		: "border-[#f59e0b]/45 bg-background/80 text-foreground hover:bg-accent",
																)}
															>
																<span>
																	Page {page.page} ({taskTag} · {reasonTag}) ↓
																</span>
															</button>
														);
													})}
												</div>
											)}
										</div>
									) : (
										<p className="text-muted-foreground">
											{confirmedBlankTasks.length > 0
												? `All tasks accounted for (${tasksWithAnyWorkIds.size} with work, ${confirmedBlankTasks.length} intentionally left blank). Ready to submit whenever you are.`
												: digitalOnlyTaskNums.length > 0
													? `All exam tasks have work ready (PDF: Tasks ${coveredTaskNums.join(", ") || "none"} · On screen: Task${digitalOnlyTaskNums.length === 1 ? "" : "s"} ${digitalOnlyTaskNums.join(", ")}).`
													: "All exam tasks are linked to readable PDF pages within the grading limit."}
										</p>
									)}
								</div>
								<div className="flex flex-wrap items-center gap-2 shrink-0">
									{excludedPagesList.length === 0 && trulyUnlinkedTasks.length > 0 ? (
										<Button
											type="button"
											size="sm"
											onClick={() =>
												setLinkingMissingTaskId((cur) =>
													cur === trulyUnlinkedTasks[0]!.id ? null : trulyUnlinkedTasks[0]!.id,
												)
											}
											className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5 px-3.5"
										>
											<span>Link Task {trulyUnlinkedTasks[0]!.number} ↓</span>
										</Button>
									) : null}
									{onRequestSubmit && (
										<Button
											type="button"
											size="sm"
											variant={hasSubmitIssues ? "outline" : "default"}
											disabled={submitting || uploading || savingMapping}
											onClick={() => {
												if (hasSubmitIssues) {
													setConfirmSubmitWithIssues(true);
												} else {
													onRequestSubmit();
												}
											}}
											className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-2 px-4"
										>
											<SendIcon className="size-3.5" />
											<span>
												{submitting
													? "Grading PDF…"
													: uploading
														? "Uploading PDF…"
														: savingMapping
															? "Saving links…"
															: hasSubmitIssues
																? "Submit Anyway…"
																: "Submit GoodNotes PDF for Grading"}
											</span>
										</Button>
									)}
								</div>
							</div>

							{/* Direct Missing-Task Quick Linker (ONLY shown for truly unlinked tasks — excluded pages are resolved directly on their page card below!) */}
							{trulyUnlinkedTasks.length > 0 && (
								<div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2.5 text-xs">
									<span className="text-muted-foreground">Link unmapped tasks:</span>
									{trulyUnlinkedTasks.map((mt) => {
										const isOpen = linkingMissingTaskId === mt.id;
										return (
											<button
												key={mt.id}
												type="button"
												onClick={() => setLinkingMissingTaskId(isOpen ? null : mt.id)}
												className={cn(
													"inline-flex min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-lg border px-2.5 py-1 font-medium transition-colors",
													isOpen
														? "border-foreground bg-accent text-foreground"
														: "border-[#f59e0b]/45 bg-[#f59e0b]/10 text-foreground hover:bg-[#f59e0b]/20",
												)}
											>
												<span>
													Task {mt.number}: {mt.title}
												</span>
											</button>
										);
									})}
								</div>
							)}

							{linkingMissingTaskId && (
								<div className="rounded-lg border border-border/60 bg-background/70 p-3 text-xs space-y-2.5">
									<div className="flex flex-wrap items-center justify-between gap-2">
										<span className="font-medium text-foreground">
											Which PDF page has your work for Task {taskNumberById.get(linkingMissingTaskId)}?
										</span>
										<button
											type="button"
											onClick={() => setLinkingMissingTaskId(null)}
											className="inline-flex min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center rounded-lg border border-border bg-card px-3 py-1 font-medium text-foreground hover:bg-accent"
										>
											Done
										</button>
									</div>
									<div className="flex flex-wrap gap-2">
										{upload.pages.map((p) => {
											const active = p.taskIds.includes(linkingMissingTaskId);
											return (
												<button
													key={p.page}
													type="button"
													onClick={() => void togglePageTask(p.page, linkingMissingTaskId)}
													className={cn(
														"min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 rounded-lg border px-3 py-1.5 font-medium transition-colors",
														active
															? "border-foreground bg-accent text-foreground"
															: "border-border bg-card text-muted-foreground hover:text-foreground",
													)}
												>
													Page {p.page} ({PAGE_CLASS_META[p.classification].label})
												</button>
											);
										})}
									</div>
								</div>
							)}

							{/* Unified Single-Step Confirmation showing ALL active PDF issues + over-cap pages + unattached sketches */}
							{confirmSubmitWithIssues && hasSubmitIssues && (
								<div
									role="alert"
									className="space-y-2.5 rounded-lg border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-3.5 py-3 text-xs"
								>
									<div className="space-y-1 text-foreground">
										<p className="font-semibold">Review before submitting for grading:</p>
										<ul className="list-disc pl-4 space-y-0.5 text-foreground/90">
											{warningPages.length > 0 && (
												<li>
													Page{warningPages.length === 1 ? "" : "s"} {warningPages.map((p) => p.page).join(", ")} appear blank or hard to read.
												</li>
											)}
											{trulyUnlinkedTasks.length > 0 && (
												<li>
													{trulyUnlinkedTasks.map((t) => `Task ${t.number}`).join(", ")}{" "}
													{trulyUnlinkedTasks.length === 1 ? "has" : "have"} no linked page yet.
												</li>
											)}
											{exceedsPageLimit && (
												<li>
													{eligiblePageCount} eligible pages linked — only the first {MAX_GOODNOTES_GRADING_PAGES} are rendered visually. Excluded:{" "}
													{excludedPagesList
														.filter((ex) => ex.reason === "limit")
														.map((ex) =>
															ex.taskNums.length > 0
																? `Page ${ex.page.page} (Task${ex.taskNums.length === 1 ? "" : "s"} ${ex.taskNums.join(", ")})`
																: `Page ${ex.page.page}`,
														)
														.join(", ")}.
												</li>
											)}
											{hasUnsavedSketches && (
												<li>
													Unattached on-screen sketch draft on{" "}
													{unsavedSketchTasks!.map((s) => `Task ${s.number}`).join(", ")} — attach it in Draw if you want it graded too.
												</li>
											)}
										</ul>
									</div>
									<div className="flex flex-wrap items-center gap-2">
										{warningPages.map((wp) => (
											<Button
												key={`confirm-warn-${wp.page}`}
												type="button"
												size="sm"
												variant="outline"
												onClick={() => {
													setConfirmSubmitWithIssues(false);
													inspectPage(wp.page);
												}}
												className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
											>
												Check Page {wp.page}
											</Button>
										))}
										{excludedByLimitPages.map((ep) => (
											<Button
												key={`confirm-excl-${ep.page}`}
												type="button"
												size="sm"
												variant="outline"
												onClick={() => {
													setConfirmSubmitWithIssues(false);
													inspectPage(ep.page);
												}}
												className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
											>
												Jump to Excluded Page {ep.page}
											</Button>
										))}
										{hasUnsavedSketches &&
											onOpenSketchTask &&
											unsavedSketchTasks!.map((st) => (
												<Button
													key={st.taskId}
													type="button"
													size="sm"
													variant="outline"
													onClick={() => {
														setConfirmSubmitWithIssues(false);
														onOpenSketchTask(st.index);
													}}
													className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
												>
													Open Task {st.number} Sketch
												</Button>
											))}
										<Button
											type="button"
											size="sm"
											variant="outline"
											onClick={() => setConfirmSubmitWithIssues(false)}
											className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
										>
											Cancel
										</Button>
										<Button
											type="button"
											size="sm"
											disabled={submitting || uploading || savingMapping}
											onClick={() => {
												setConfirmSubmitWithIssues(false);
												if (onSubmitDirect) {
													onSubmitDirect();
												} else {
													onRequestSubmit?.();
												}
											}}
											className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
										>
											Yes, Submit &amp; Grade Now
										</Button>
									</div>
								</div>
							)}
						</div>

						{/* Compact Per-Page List (warning pages prioritized right under the summary so Split View surfaces decisions before healthy pages!) */}
						{(() => {
							const hasMixedWarningPages =
								warningPages.length > 0 && warningPages.length < upload.pages.length;
							const warningPageNums = new Set(warningPages.map((wp) => wp.page));
							const orderedPages = hasMixedWarningPages
								? [
										...upload.pages.filter((p) => warningPageNums.has(p.page)),
										...upload.pages.filter((p) => !warningPageNums.has(p.page)),
									]
								: upload.pages;
							const firstReadyPage = hasMixedWarningPages
								? orderedPages.find((p) => !warningPageNums.has(p.page))?.page
								: undefined;
							return (
						<div className="space-y-1.5">
							{hasMixedWarningPages && (
								<p className="pt-0.5 text-[11px] font-semibold uppercase tracking-wide text-[#f59e0b]">
									Needs attention ({warningPages.length})
								</p>
							)}
							{orderedPages.map((page) => {
								const meta = PAGE_CLASS_META[page.classification];
								const isConfirmedOverride = Boolean(page.userConfirmedContent);
								const isConfirmedBlank = isGoodNotesPageConfirmedBlankAll(page);
								const showWarning = Boolean(meta.warning && !isConfirmedOverride && !isConfirmedBlank);
								const isEditing = Boolean(editingPages[page.page]);
								const isPreviewing = Boolean(previewPages[page.page]);
								return (
									<div key={page.page} className="space-y-1.5">
										{firstReadyPage === page.page && (
											<p className="pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
												Ready pages ({upload.pages.length - warningPages.length})
											</p>
										)}
										<div
											id={`goodnotes-page-${page.page}`}
											className={cn(
												"rounded-lg border px-3 py-2 transition-colors",
												showWarning
													? "border-[#f59e0b]/50 bg-[#f59e0b]/10"
													: "border-border/60 bg-card/85",
											)}
										>
										<div className="flex flex-wrap items-center justify-between gap-2">
											<div className="flex flex-wrap items-center gap-2 min-w-0">
												<span
													data-page-heading
													tabIndex={-1}
													className="font-mono text-xs font-semibold text-foreground focus:outline-none"
												>
													Page {page.page}
												</span>
												{(() => {
													const isIncludedNow = selection.includedPageNumbers.has(page.page);
													const isOverCap = excludedByLimitPages.some((ep) => ep.page === page.page);
													return (
														<>
															<span
																className={cn(
																	"inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
																	isConfirmedOverride
																		? "border-[#22c55e]/35 bg-[#22c55e]/10 text-[#22c55e]"
																		: isConfirmedBlank
																			? "border-border bg-background/80 text-muted-foreground"
																			: meta.badgeClass,
																)}
															>
																{showWarning && <AlertTriangleIcon className="size-3" />}
																<span>
																	{isConfirmedOverride
																		? "Handwriting confirmed"
																		: isConfirmedBlank
																			? "Left blank"
																			: meta.label}
																</span>
															</span>
															{isOverCap ? (
																<span className="inline-flex items-center rounded-full border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-2 py-0.5 text-[10px] font-medium text-[#f59e0b]">
																	Over 24-page cap
																</span>
															) : isConfirmedOverride && !isIncludedNow ? (
																<span className="inline-flex items-center rounded-full border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-2 py-0.5 text-[10px] font-medium text-[#f59e0b]">
																	Link to task to grade
																</span>
															) : null}
														</>
													);
												})()}
												<span className="text-xs text-muted-foreground">
													· {describePageLinks(page)}
												</span>
												{page.matchSource === "auto_order" && page.taskIds.length > 0 && (
													<span className="inline-flex items-center rounded-full border border-border/70 bg-background/70 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
														Suggested match
													</span>
												)}
											</div>
											<div className="flex flex-wrap items-center gap-1.5">
												{showWarning && (
													<>
														<button
															type="button"
															disabled={savingMapping}
															onClick={() => void togglePageConfirmedContent(page.page, true)}
															className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-50"
														>
															Include writing
														</button>
														<button
															type="button"
															disabled={savingMapping}
															onClick={() => void togglePageConfirmedBlank(page.page, true)}
															className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 rounded-md border border-border/70 bg-background/80 px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
														>
															Leave blank
														</button>
													</>
												)}
												<button
													type="button"
													aria-label={isPreviewing ? `Hide preview for Page ${page.page}` : `Preview Page ${page.page}`}
													aria-expanded={isPreviewing}
													aria-controls={`goodnotes-page-preview-${page.page}`}
													onClick={() =>
														setPreviewPages((prev) => ({ ...prev, [page.page]: !prev[page.page] }))
													}
													className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 rounded-md border border-border/60 bg-background/70 px-3.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
												>
													{isPreviewing ? "Hide preview" : "Preview"}
												</button>
												<button
													type="button"
													aria-label={
														isEditing
															? `Done matching Page ${page.page} to tasks`
															: `Match Page ${page.page} to tasks`
													}
													aria-expanded={isEditing}
													aria-controls={`goodnotes-page-tasks-${page.page}`}
													onClick={() =>
														setEditingPages((prev) => ({ ...prev, [page.page]: !prev[page.page] }))
													}
													className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 rounded-md border border-border/70 bg-background px-3.5 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
												>
													{isEditing ? "Done" : "Match to task"}
												</button>
											</div>
										</div>

										{pageErrors[page.page] && (
											<div
												role="alert"
												className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#f43f5e]/45 bg-[#f43f5e]/10 px-3 py-2 text-xs text-foreground"
											>
												<span>{pageErrors[page.page]!.message}</span>
												<button
													type="button"
													disabled={savingMapping}
													onClick={pageErrors[page.page]!.retry}
													className="min-h-9 rounded-md border border-border bg-background px-2.5 py-1 font-medium hover:bg-accent"
												>
													Retry
												</button>
											</div>
										)}

										{isPreviewing && (() => {
											const previewKey = `${upload.attachmentId}:${page.page}`;
											const isIncludedNow = selection.includedPageNumbers.has(page.page);
											const isOverCap = excludedByLimitPages.some((ep) => ep.page === page.page);
											const retryTick = previewRetrySeq[previewKey] ?? 0;
											const pageStatusMessage = isConfirmedOverride
												? isIncludedNow
													? `Handwriting confirmed — included for AI grading (${describePageLinks(page)}).`
													: isOverCap
														? `Handwriting confirmed, but this page is beyond the ${MAX_GOODNOTES_GRADING_PAGES}-page visual grading cap — unlink an earlier page or review it after grading.`
														: "Handwriting confirmed — next step: tap Match to task to include this page in grading."
												: isConfirmedBlank
													? `Marked as intentionally blank (${describePageLinks(page)}) — excluded from grading without blocking submission.`
													: page.classification === "empty"
														? "No added handwriting was detected automatically (this can happen on lightly marked or flattened PDFs). Inspect the preview below, then choose Include writing or Leave blank."
														: page.classification === "unreadable"
															? "Low contrast or blurred scan detected on this page. Inspect the preview below, re-export at higher clarity, or choose Include writing / Leave blank."
															: isOverCap
																? `${meta.label} detected (${describePageLinks(page)}), but beyond the ${MAX_GOODNOTES_GRADING_PAGES}-page visual grading cap.`
																: `${meta.label} detected (${describePageLinks(page)}).`;
											return (
												<div
													id={`goodnotes-page-preview-${page.page}`}
													className="mt-2 space-y-2.5 rounded-lg border border-border/50 bg-background/70 p-3 text-xs text-muted-foreground"
												>
													<div className="flex flex-wrap items-center justify-between gap-2">
														<span>{pageStatusMessage}</span>
														<div className="flex flex-wrap items-center gap-2 shrink-0">
															{(page.classification === "empty" || page.classification === "unreadable") &&
																(isConfirmedOverride || isConfirmedBlank) && (
																	<Button
																		type="button"
																		size="sm"
																		variant="outline"
																		disabled={savingMapping}
																		onClick={() =>
																			isConfirmedOverride
																				? void togglePageConfirmedContent(page.page, false)
																				: void togglePageConfirmedBlank(page.page, false)
																		}
																		className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
																	>
																		{isConfirmedOverride ? "Clear writing confirmation" : "Undo leave blank"}
																	</Button>
																)}
															<a
																href={`/api/attachments/${encodeURIComponent(upload.attachmentId)}#page=${page.page}`}
																target="_blank"
																rel="noopener noreferrer"
																className="inline-flex min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 shrink-0 items-center gap-1 font-medium text-foreground underline underline-offset-2"
															>
																<span>Open Page {page.page} in new tab</span>
																<ExternalLinkIcon className="size-3" />
															</a>
														</div>
													</div>
													{!previewImgFailed[previewKey] ? (
														// eslint-disable-next-line @next/next/no-img-element
														<img
															alt={`GoodNotes PDF Page ${page.page} preview`}
															src={`/api/exams/simulations/${encodeURIComponent(simulation.id)}/goodnotes-page/${page.page}?att=${encodeURIComponent(upload.attachmentId)}&r=${retryTick}`}
															onError={() =>
																setPreviewImgFailed((prev) => ({ ...prev, [previewKey]: true }))
															}
															className="max-h-96 w-full rounded-md border border-border bg-white object-contain"
														/>
													) : (
														<div className="space-y-2">
															<div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
																<span>Showing fallback PDF viewer because the single-page image could not load.</span>
																<Button
																	type="button"
																	size="sm"
																	variant="outline"
																	onClick={() => {
																		setPreviewImgFailed((prev) => {
																			const next = { ...prev };
																			delete next[previewKey];
																			return next;
																		});
																		setPreviewRetrySeq((prev) => ({
																			...prev,
																			[previewKey]: (prev[previewKey] ?? 0) + 1,
																		}));
																	}}
																	className="min-h-11 lg:min-h-8 [@media(pointer:coarse)]:min-h-11"
																>
																	Reload preview
																</Button>
															</div>
															<iframe
																title={`GoodNotes PDF Page ${page.page} preview`}
																src={`/api/attachments/${encodeURIComponent(upload.attachmentId)}#page=${page.page}`}
																className="h-64 w-full rounded-md border border-border bg-white"
															/>
														</div>
													)}
												</div>
											);
										})()}

										{isEditing && (
											<div
												id={`goodnotes-page-tasks-${page.page}`}
												className="mt-2 space-y-2 border-t border-border/50 pt-2"
											>
												<p className="text-[11px] text-muted-foreground">
													Choose which exam task is solved on Page {page.page} so the grader reads the right work:
												</p>
												<div className="flex flex-wrap gap-1.5" role="group" aria-label={`Match Page ${page.page} to tasks`}>
													{simulation.tasks.map((task) => {
														const active = page.taskIds.includes(task.id);
														return (
															<button
																key={task.id}
																type="button"
																aria-pressed={active}
																onClick={() => void togglePageTask(page.page, task.id)}
																className={cn(
																	"min-h-9 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-lg border px-3 py-1 text-xs font-medium transition-colors",
																	active
																		? "border-foreground bg-accent text-foreground"
																		: "border-border bg-background text-muted-foreground hover:text-foreground",
																)}
															>
																Task {task.number}: {task.title.length > 26 ? `${task.title.slice(0, 26)}…` : task.title}
															</button>
														);
													})}
												</div>
											</div>
										)}
									</div>
									</div>
								);
							})}
						</div>
							);
						})()}
					</div>
				)}
			</section>
		</div>
	);
}
