"use client";

/**
 * M5 Practice Exam Results Review & Explicit Learner-Confirmed Commit to Learning Profile.
 *
 * Wave 1 Student-Friendly Overhaul:
 * - Deterministic UTC date formatting (zero hydration mismatches)
 * - Hero score summary with clickable Task Overview jump strip + interactive amber "Review Task N now" jump
 * - Smart collapse for full-credit tasks so mistakes & flagged tasks appear immediately above the fold
 * - Clean KaTeX rendering for bare TeX snippets in Recognized Work (`normalizeBareMathText`)
 * - Unified action copy ("Clarify & Ask AI to Re-check", "Adjust Points Manually")
 * - Sticky bottom Commit bar with exact Learning Profile impact + 1-click "Practice Missed Topics" CTA
 */

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	AlertCircleIcon,
	CameraIcon,
	CheckCircle2Icon,
	ChevronDownIcon,
	DumbbellIcon,
	ExternalLinkIcon,
	FileTextIcon,
	SparklesIcon,
	XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { uploadAttachmentFile } from "@/components/attachment-staging";
import { MaterialCoverageStrip, withRemovedLibraryMarking } from "@/components/material-coverage-strip";
import { useKnownLibraryIds } from "@/components/library/library-picker";
import { formatShortDate } from "@/components/ui/study-format";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import {
	EXAM_ANSWER_INPUT_ACCEPT,
	effectiveTaskPoints,
	isGoodNotesPageConfirmedBlankForTask,
	isGoodNotesPageUnresolvedExclusion,
	normalizeBareMathText,
	taskHasUnresolvedGoodNotesPages,
	type CriterionGradeResult,
	type ExamTask,
	type MockExamSimulation,
} from "@/src/core";
import { MarkdownMathView } from "./markdown-math-view";
import { cn } from "@/lib/utils";

const CRITERION_STATUS_LABELS: Record<CriterionGradeResult["status"], string> = {
	full: "Full credit",
	partial: "Partial credit",
	missing: "Not shown",
	alternative_accepted: "Alternative method accepted",
};

export function ExamResultsView({
	simulation,
	onUpdated,
	resumableTopicIds,
}: {
	simulation: MockExamSimulation;
	onUpdated: (sim: MockExamSimulation) => void;
	resumableTopicIds?: readonly string[];
}) {
	const router = useRouter();
	const grading = simulation.grading;
	const [clarifyTaskId, setClarifyTaskId] = useState<string | null>(null);
	const [clarifyDrafts, setClarifyDrafts] = useState<
		Record<string, { note: string; upload: { id: string; name: string } | null }>
	>({});
	const clarifyDraftsRef = useRef(clarifyDrafts);
	clarifyDraftsRef.current = clarifyDrafts;
	const [uploadingClarifyTaskId, setUploadingClarifyTaskId] = useState<string | null>(null);
	const clarifyFileRef = useRef<HTMLInputElement>(null);
	const [overrideTaskId, setOverrideTaskId] = useState<string | null>(null);
	const [overrideDrafts, setOverrideDrafts] = useState<
		Record<string, { points: string; note: string; error: string | null }>
	>({});
	const overrideDraftsRef = useRef(overrideDrafts);
	overrideDraftsRef.current = overrideDrafts;
	const [confirmCommitWithFlagged, setConfirmCommitWithFlagged] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const [banner, setBanner] = useState<string | null>(null);
	const [bannerRetry, setBannerRetry] = useState<(() => void) | null>(null);
	const [selectedReplacePageByTask, setSelectedReplacePageByTask] = useState<Record<string, number>>({});
	const [expandedSubmittedTasks, setExpandedSubmittedTasks] = useState<Record<string, boolean>>({});
	const [activePreviewByTask, setActivePreviewByTask] = useState<Record<string, string | null>>({});
	const [previewImgFailed, setPreviewImgFailed] = useState<Record<string, boolean>>({});
	const [previewRetrySeq, setPreviewRetrySeq] = useState<Record<string, number>>({});
	const previewTriggerByTaskRef = useRef<Record<string, HTMLElement | null>>({});
	const libraryKnownIds = useKnownLibraryIds(simulation.sourceLibraryRefs);

	if (!grading) return null;

	const pct = Math.round(grading.provisionalRatio * 100);
	const committed = Boolean(grading.committedToMemoryAt);
	const unrecoverableSyncErrors = grading.unrecoverableMemorySyncErrors ?? [];
	const pendingSyncCount =
		(grading.pendingMemorySyncs?.length ?? 0) + unrecoverableSyncErrors.length ||
		(grading.memorySyncPending ? 1 : 0);
	const hasPendingMemorySync = Boolean(grading.memorySyncPending || pendingSyncCount > 0);
	const hasRetryablePendingSync = Boolean(
		(grading.pendingMemorySyncs?.length ?? 0) > 0 ||
			(grading.memorySyncPending && unrecoverableSyncErrors.length === 0),
	);
	const gradedPageStates = grading.gradedPageStates;
	const gradedTaskPageStates = grading.gradedTaskPageStates;

	const taskSummaries = simulation.tasks
		.map((task) => {
			const result = grading.taskResults.find((r) => r.taskId === task.id);
			if (!result) return null;
			const pts = effectiveTaskPoints(result);
			// Mirror server commit eligibility 1:1 (including legacy results with unresolved GoodNotes pages)
			const hasUnresolvedPdf =
				typeof result.overridePoints !== "number" && taskHasUnresolvedGoodNotesPages(simulation, task.id);
			const needsReviewEffective = result.needsReview || hasUnresolvedPdf;
			const isFullCredit = pts >= task.maxPoints && !needsReviewEffective;
			return { task, result, pts, isFullCredit, needsReviewEffective };
		})
		.filter((x): x is NonNullable<typeof x> => x !== null);

	const flaggedTasks = taskSummaries.filter((x) => x.needsReviewEffective);
	const flaggedTasksCount = flaggedTasks.length;
	const flaggedTasksLabel =
		flaggedTasks.length === 1
			? `Task ${flaggedTasks[0]!.task.number}`
			: `Tasks ${flaggedTasks.map((x) => x.task.number).join(", ")}`;
	const hasPendingFlagged = flaggedTasksCount > 0;
	const isPartialCommit = committed && hasPendingFlagged;

	// Distinct topic count actually affected when saving to Learning Profile (never double-count tasks on the same topic!)
	const distinctTopicKeys = new Set<string>();
	for (const { task } of taskSummaries) {
		if (task.competencyIds.length > 0) {
			for (const cid of task.competencyIds) distinctTopicKeys.add(cid);
		} else {
			distinctTopicKeys.add(task.title.trim().toLowerCase());
		}
	}
	const distinctTopicCount = Math.max(1, distinctTopicKeys.size);

	const firstFlagged = taskSummaries.find((x) => x.needsReviewEffective);
	// Only recommend verified tasks scoring below the 85% solved threshold — never include "Almost perfect" (e.g. 9/10)
	// or still-flagged tasks whose scan/score has not yet been confirmed!
	const missedTasks = taskSummaries.filter(
		(x) => !x.needsReviewEffective && x.task.maxPoints > 0 && x.pts / x.task.maxPoints < 0.85,
	);

	type SubmittedWorkRef = {
		key: string;
		kind: "goodnotes_page" | "goodnotes_pdf" | "attachment_image" | "attachment_pdf" | "attachment_file";
		href: string;
		label: string;
		page?: number;
		previewSrc?: string;
		statusTone?: "included" | "warning" | "neutral";
		statusNote?: string;
	};

	function getSubmittedWorkRefs(taskId: string): SubmittedWorkRef[] {
		const refs: SubmittedWorkRef[] = [];
		const gn = simulation.goodNotesUpload;
		if (gn) {
			const pages = gn.pages.filter((p) => p.taskIds.includes(taskId));
			if (pages.length > 0) {
				for (const page of pages) {
					// Derive grading inclusion strictly from per-task-and-page server grading truth (`gradedTaskPageStates`),
					// falling back to whole-page `gradedPageStates` only if task-level map is absent on older records.
					const recorded = gradedTaskPageStates?.[taskId]?.[page.page] ?? gradedPageStates?.[page.page];
					let statusTone: SubmittedWorkRef["statusTone"] = "neutral";
					let statusNote = "Grading status unconfirmed (older result)";
					if (recorded === "included") {
						statusTone = "included";
						statusNote = "Included in grading";
					} else if (recorded === "replaced") {
						statusTone = "included";
						statusNote = "Replaced by clearer upload";
					} else if (recorded === "confirmed_blank") {
						statusTone = "neutral";
						statusNote = "Confirmed intentionally blank";
					} else if (recorded === "raster_failed") {
						statusTone = "warning";
						statusNote = "Not read by grader (render failed)";
					} else if (recorded === "missing_file") {
						statusTone = "warning";
						statusNote = "Not read by grader (file missing)";
					} else if (recorded === "excluded_limit") {
						statusTone = "warning";
						statusNote = "Not included (over 24-page limit)";
					} else if (recorded === "excluded_blank") {
						statusTone = "warning";
						statusNote = "Not included (blank or hard to read)";
					}
					refs.push({
						key: `gn:${gn.attachmentId}:p${page.page}`,
						kind: "goodnotes_page",
						page: page.page,
						href: `/api/attachments/${encodeURIComponent(gn.attachmentId)}#page=${page.page}`,
						previewSrc: `/api/exams/simulations/${encodeURIComponent(simulation.id)}/goodnotes-page/${page.page}?att=${encodeURIComponent(gn.attachmentId)}`,
						label: `Page ${page.page}`,
						statusTone,
						statusNote,
					});
				}
			} else {
				refs.push({
					key: `gn:${gn.attachmentId}:full`,
					kind: "goodnotes_pdf",
					href: `/api/attachments/${encodeURIComponent(gn.attachmentId)}`,
					label: `Full PDF (${gn.filename})`,
				});
			}
		}
		const attIds = simulation.answers[taskId]?.attachmentIds ?? [];
		attIds.forEach((attId, idx) => {
			const meta = simulation.attachmentMeta?.[attId];
			const filename = meta?.filename;
			const mimeType = meta?.mimeType ?? "";
			const isPdf = mimeType === "application/pdf" || Boolean(filename?.toLowerCase().endsWith(".pdf"));
			const isImage =
				mimeType.startsWith("image/") || Boolean(filename && /\.(png|jpe?g|webp|gif|heic)$/i.test(filename));
			const kind: SubmittedWorkRef["kind"] = isPdf
				? "attachment_pdf"
				: isImage || !meta
					? "attachment_image"
					: "attachment_file";
			const label = filename
				? isPdf
					? `${filename} (PDF)`
					: filename
				: attIds.length === 1
					? "Submitted attachment"
					: `Submitted attachment ${idx + 1}`;
			refs.push({
				key: `att:${attId}`,
				kind,
				href: `/api/attachments/${encodeURIComponent(attId)}`,
				...(kind === "attachment_image" ? { previewSrc: `/api/attachments/${encodeURIComponent(attId)}` } : {}),
				label,
				statusTone: "included",
				statusNote: isPdf ? "PDF attached" : "Attached for grading",
			});
		});
		return refs;
	}

	function openSubmittedPreview(
		taskId: string,
		refKey: string,
		opts?: { forceOpen?: boolean; triggerEl?: HTMLElement | null },
	) {
		if (opts?.triggerEl) {
			previewTriggerByTaskRef.current[taskId] = opts.triggerEl;
		}
		const willOpen = opts?.forceOpen ? true : activePreviewByTask[taskId] !== refKey;
		setExpandedSubmittedTasks((prev) => ({ ...prev, [taskId]: true }));
		setActivePreviewByTask((prev) => ({
			...prev,
			[taskId]: willOpen ? refKey : null,
		}));
		if (willOpen) {
			requestAnimationFrame(() => {
				const heading = document.getElementById(`submitted-preview-heading-${taskId}`);
				heading?.scrollIntoView({ behavior: "smooth", block: "nearest" });
				heading?.focus({ preventScroll: true });
			});
		}
	}

	function closeSubmittedPreview(taskId: string) {
		setActivePreviewByTask((prev) => ({ ...prev, [taskId]: null }));
		const trigger = previewTriggerByTaskRef.current[taskId];
		if (trigger && trigger.isConnected) {
			requestAnimationFrame(() => {
				trigger.scrollIntoView({ behavior: "smooth", block: "nearest" });
				trigger.focus({ preventScroll: false });
			});
		}
	}

	function jumpToTask(taskId: string) {
		requestAnimationFrame(() => {
			document.getElementById(`result-task-${taskId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
			const heading = document.getElementById(`result-task-heading-${taskId}`);
			if (heading) heading.focus({ preventScroll: true });
		});
	}

	function reviewFlaggedTask(taskId: string) {
		setClarifyTaskId(taskId);
		setOverrideTaskId(null);
		requestAnimationFrame(() => {
			document.getElementById(`result-task-${taskId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
			setTimeout(() => {
				document.getElementById(`clarify-textarea-${taskId}`)?.focus();
			}, 120);
		});
	}

	function updateClarifyDraft(
		taskId: string,
		patch: Partial<{ note: string; upload: { id: string; name: string } | null }>,
	) {
		setClarifyDrafts((prev) => {
			const cur = prev[taskId] ?? { note: "", upload: null };
			return { ...prev, [taskId]: { ...cur, ...patch } };
		});
	}

	function updateOverrideDraft(
		taskId: string,
		patch: Partial<{ points: string; note: string; error: string | null }>,
		defaultPoints = "",
	) {
		setOverrideDrafts((prev) => {
			const cur = prev[taskId] ?? { points: defaultPoints, note: "", error: null };
			return { ...prev, [taskId]: { ...cur, ...patch } };
		});
	}

	async function handleClarifyPhotoPick(targetTaskId: string, file: File | undefined) {
		if (!file) return;
		setUploadingClarifyTaskId(targetTaskId);
		setBanner(null);
		setBannerRetry(null);
		try {
			const uploaded = await uploadAttachmentFile(file);
			updateClarifyDraft(targetTaskId, { upload: { id: uploaded.id, name: file.name } });
		} catch (err) {
			setBanner(err instanceof Error ? err.message : "Could not upload photo.");
		} finally {
			setUploadingClarifyTaskId((cur) => (cur === targetTaskId ? null : cur));
			if (clarifyFileRef.current) clarifyFileRef.current.value = "";
		}
	}

	function findBrokenGoodNotesPages(taskId: string): number[] {
		const gn = simulation.goodNotesUpload;
		if (!gn) return [];
		const broken: number[] = [];
		for (const page of gn.pages) {
			if (!page.taskIds.includes(taskId)) continue;
			if (isGoodNotesPageConfirmedBlankForTask(page, taskId)) continue;
			const st = gradedTaskPageStates?.[taskId]?.[page.page] ?? gradedPageStates?.[page.page];
			if (st === "replaced" || st === "confirmed_blank" || st === "included") continue;
			if (
				st === "missing_file" ||
				st === "raster_failed" ||
				st === "excluded_limit" ||
				st === "excluded_blank" ||
				isGoodNotesPageUnresolvedExclusion(page, taskId)
			) {
				broken.push(page.page);
			}
		}
		return broken;
	}

	function brokenPageStatus(taskId: string, pageNo: number): string {
		const st = gradedTaskPageStates?.[taskId]?.[pageNo] ?? gradedPageStates?.[pageNo];
		if (st === "missing_file") return "file missing";
		if (st === "raster_failed") return "render failed";
		if (st === "excluded_limit") return "over 24-page cap";
		if (st === "excluded_blank") return "excluded as blank / unreadable";
		const pg = simulation.goodNotesUpload?.pages.find((p) => p.page === pageNo);
		if (pg && isGoodNotesPageUnresolvedExclusion(pg, taskId)) return "excluded as blank / unreadable";
		return "needs check";
	}

	function isPageConfirmableBlank(taskId: string, pageNo: number): boolean {
		const st = gradedTaskPageStates?.[taskId]?.[pageNo] ?? gradedPageStates?.[pageNo];
		if (st === "excluded_blank") return true;
		const pg = simulation.goodNotesUpload?.pages.find((p) => p.page === pageNo);
		return Boolean(pg && isGoodNotesPageUnresolvedExclusion(pg, taskId));
	}

	function renderUnresolvedPagesActions(taskId: string) {
		const remainingBroken = findBrokenGoodNotesPages(taskId);
		if (remainingBroken.length === 0) return null;
		return (
			<div className="flex flex-wrap items-center gap-1.5 pt-1">
				<span className="text-muted-foreground">
					Remaining page{remainingBroken.length === 1 ? "" : "s"} to resolve:
				</span>
				{remainingBroken.map((pg) => (
					<span key={`unresolved-pg-${taskId}-${pg}`} className="inline-flex flex-wrap items-center gap-1.5">
						<button
							type="button"
							onClick={() => {
								setSelectedReplacePageByTask((prev) => ({ ...prev, [taskId]: pg }));
								jumpToTask(taskId);
								setClarifyTaskId(taskId);
								setOverrideTaskId(null);
							}}
							className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center rounded-md border border-[#f59e0b]/50 bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
						>
							Fix Page {pg} ({brokenPageStatus(taskId, pg)})
						</button>
						{isPageConfirmableBlank(taskId, pg) && (
							<button
								type="button"
								disabled={busy !== null}
								onClick={() => void confirmBlankGoodNotesPage(taskId, pg)}
								className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
							>
								Confirm Page {pg} is blank
							</button>
						)}
					</span>
				))}
			</div>
		);
	}

	function getSelectedReplacePage(taskId: string): number | undefined {
		const broken = findBrokenGoodNotesPages(taskId);
		if (broken.length === 0) return undefined;
		const chosen = selectedReplacePageByTask[taskId];
		return chosen !== undefined && broken.includes(chosen) ? chosen : broken[0];
	}

	async function confirmBlankGoodNotesPage(taskId: string, pageNo: number) {
		setBusy(`clarify:${taskId}`);
		setBanner(null);
		setBannerRetry(null);
		try {
			const res = await fetch(`/api/exams/simulations/${encodeURIComponent(simulation.id)}/submit`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "clarify",
					taskId,
					confirmBlankGoodNotesPage: pageNo,
					note: `Confirmed GoodNotes Page ${pageNo} was intentionally left blank.`,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { simulation?: MockExamSimulation; error?: string };
			if (!res.ok || !data.simulation) {
				setBanner(data.error ?? `Could not confirm Page ${pageNo} as blank. Please try again.`);
				setBannerRetry(() => () => void confirmBlankGoodNotesPage(taskId, pageNo));
				return;
			}
			onUpdated(data.simulation);
			const nextRes = data.simulation.grading?.taskResults.find((r) => r.taskId === taskId);
			const nextStillFlagged = Boolean(
				nextRes?.needsReview ||
					(typeof nextRes?.overridePoints !== "number" &&
						taskHasUnresolvedGoodNotesPages(data.simulation, taskId)),
			);
			const stillPendingSync = Boolean(
				data.simulation.grading?.memorySyncPending || data.simulation.grading?.pendingMemorySyncs?.length,
			);
			setBanner(
				nextStillFlagged
					? `Page ${pageNo} marked intentionally blank — another page on this task still needs review.`
					: stillPendingSync
						? `Page ${pageNo} marked intentionally blank on this exam — tap Sync to Learning Profile below to finish updating your profile.`
						: committed
							? `Page ${pageNo} marked intentionally blank and synced to your Learning Profile.`
							: `Page ${pageNo} marked intentionally blank and task re-checked.`,
			);
		} catch {
			setBanner(`Network error confirming Page ${pageNo} as blank. Please try again.`);
			setBannerRetry(() => () => void confirmBlankGoodNotesPage(taskId, pageNo));
		} finally {
			setBusy(null);
		}
	}

	async function submitClarify(taskId: string) {
		const draft = clarifyDraftsRef.current[taskId] ?? { note: "", upload: null };
		const note = draft.note.trim();
		if (!note && !draft.upload) return;
		const replacePage = draft.upload ? getSelectedReplacePage(taskId) : undefined;
		setBusy(`clarify:${taskId}`);
		setBanner(null);
		setBannerRetry(null);
		try {
			const res = await fetch(`/api/exams/simulations/${encodeURIComponent(simulation.id)}/submit`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "clarify",
					taskId,
					note,
					...(draft.upload ? { attachmentId: draft.upload.id } : {}),
					...(replacePage !== undefined ? { replaceGoodNotesPage: replacePage } : {}),
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { simulation?: MockExamSimulation; error?: string };
			if (!res.ok || !data.simulation) {
				setBanner(data.error ?? "Could not re-check this task. Your note and photo are still here.");
				setBannerRetry(() => () => void submitClarify(taskId));
				return;
			}
			onUpdated(data.simulation);
			setClarifyTaskId((cur) => (cur === taskId ? null : cur));
			setClarifyDrafts((prev) => {
				const next = { ...prev };
				delete next[taskId];
				return next;
			});
			const stillPendingSync = Boolean(
				data.simulation.grading?.memorySyncPending || data.simulation.grading?.pendingMemorySyncs?.length,
			);
			setBanner(
				stillPendingSync
					? "Task re-checked on this exam — tap Sync to Learning Profile below to finish updating your profile."
					: committed
						? "Task re-checked and synced to your Learning Profile."
						: "Task re-checked based on your clarification.",
			);
		} catch {
			setBanner("Network error while re-checking this task. Your note and photo are still here.");
			setBannerRetry(() => () => void submitClarify(taskId));
		} finally {
			setBusy(null);
		}
	}

	async function submitOverride(taskId: string, maxPoints: number) {
		const draft = overrideDraftsRef.current[taskId] ?? { points: "", note: "", error: null };
		updateOverrideDraft(taskId, { error: null });
		const trimmed = draft.points.trim();
		if (trimmed === "") {
			updateOverrideDraft(taskId, { error: `Enter a score between 0 and ${maxPoints} (in 0.5-point steps).` });
			return;
		}
		const pts = Number(trimmed);
		if (!Number.isFinite(pts) || pts < 0 || pts > maxPoints || Math.abs(pts * 2 - Math.round(pts * 2)) > 1e-6) {
			updateOverrideDraft(taskId, {
				error: `Enter a valid score between 0 and ${maxPoints} in 0.5-point increments (e.g., 4 or 4.5).`,
			});
			return;
		}
		setBusy(`override:${taskId}`);
		setBanner(null);
		setBannerRetry(null);
		try {
			const res = await fetch(`/api/exams/simulations/${encodeURIComponent(simulation.id)}/submit`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "override",
					taskId,
					points: Math.round(pts * 2) / 2,
					note: draft.note.trim(),
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { simulation?: MockExamSimulation; error?: string };
			if (!res.ok || !data.simulation) {
				setBanner(data.error ?? "Could not adjust score. Your entry is still here.");
				setBannerRetry(() => () => void submitOverride(taskId, maxPoints));
				return;
			}
			onUpdated(data.simulation);
			setOverrideTaskId((cur) => (cur === taskId ? null : cur));
			setOverrideDrafts((prev) => {
				const next = { ...prev };
				delete next[taskId];
				return next;
			});
			const stillPendingSync = Boolean(
				data.simulation.grading?.memorySyncPending || data.simulation.grading?.pendingMemorySyncs?.length,
			);
			setBanner(
				stillPendingSync
					? "Points updated on this exam — tap Sync to Learning Profile below to finish updating your profile."
					: committed
						? "Points updated and synced to your Learning Profile."
						: "Points updated.",
			);
		} catch {
			setBanner("Network error while updating points. Your entry is still here.");
			setBannerRetry(() => () => void submitOverride(taskId, maxPoints));
		} finally {
			setBusy(null);
		}
	}

	async function commitToMemory() {
		setBusy("commit");
		setBanner(null);
		setBannerRetry(null);
		try {
			const res = await fetch(`/api/exams/simulations/${encodeURIComponent(simulation.id)}/commit-memory`, {
				method: "POST",
			});
			const data = (await res.json().catch(() => ({}))) as { sim?: MockExamSimulation; error?: string };
			if (!res.ok || !data.sim) {
				setBanner(data.error ?? "Could not save results to Learning Profile. Please try again.");
				setBannerRetry(() => () => void commitToMemory());
				return;
			}
			onUpdated(data.sim);
			setConfirmCommitWithFlagged(false);
			const remainingRetryable =
				(data.sim.grading?.pendingMemorySyncs?.length ?? 0) ||
				(data.sim.grading?.memorySyncPending && (data.sim.grading?.unrecoverableMemorySyncErrors?.length ?? 0) === 0
					? 1
					: 0);
			const remainingUnrec = data.sim.grading?.unrecoverableMemorySyncErrors?.length ?? 0;
			if (remainingRetryable > 0) {
				setBanner("Some score adjustments could not sync to your Learning Profile yet — please retry.");
				setBannerRetry(() => () => void commitToMemory());
			} else if (remainingUnrec > 0) {
				setBanner(
					`${remainingUnrec} earlier score adjustment${remainingUnrec === 1 ? "" : "s"} could not be verified automatically — please re-check or re-save the highlighted task${remainingUnrec === 1 ? "" : "s"} below.`,
				);
				setBannerRetry(null);
			} else {
				const savedSim = data.sim;
				const remainingFlaggedAfterCommit = savedSim.tasks.filter((task) => {
					const r = savedSim.grading?.taskResults.find((tr) => tr.taskId === task.id);
					if (!r) return false;
					return r.needsReview || (typeof r.overridePoints !== "number" && taskHasUnresolvedGoodNotesPages(savedSim, task.id));
				}).length;
				const savedNow = savedSim.tasks.length - remainingFlaggedAfterCommit;
				setBanner(
					remainingFlaggedAfterCommit > 0
						? `${savedNow} ready task${savedNow === 1 ? "" : "s"} saved to your Learning Profile. ${remainingFlaggedAfterCommit} flagged task${remainingFlaggedAfterCommit === 1 ? "" : "s"} stay${remainingFlaggedAfterCommit === 1 ? "s" : ""} pending until clarified or adjusted.`
						: "Exam results saved to your Learning Profile!",
				);
			}
		} catch {
			setBanner("Network error while saving to Learning Profile. Please try again.");
			setBannerRetry(() => () => void commitToMemory());
		} finally {
			setBusy(null);
		}
	}

	async function launchTopicLesson(task: ExamTask, opts?: { fresh?: boolean }) {
		if (!simulation.goalId || !task.roadmapNodeId) return;
		setBusy(`lesson:${task.id}`);
		setBanner(null);
		setBannerRetry(null);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(simulation.goalId)}/sessions`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					nodeId: task.roadmapNodeId,
					mode: "teach",
					...(opts?.fresh ? { fresh: true } : {}),
					competencyIds: task.competencyIds,
				}),
			});
			const launched = (await res.json().catch(() => ({}))) as { chatId?: string; openingPrompt?: string; resumed?: boolean; error?: string };
			if (!res.ok || !launched.chatId) {
				setBanner(launched.error ?? "Could not start a lesson for this topic. Check your AI provider in Settings or retry.");
				setBannerRetry(() => () => void launchTopicLesson(task, opts));
				return;
			}
			if (launched.openingPrompt) stashOpeningPrompt(launched.chatId, launched.openingPrompt, launched.resumed);
			router.push(`/chat/${launched.chatId}`);
		} catch {
			setBanner("Network error while starting a lesson for this topic. Please try again.");
			setBannerRetry(() => () => void launchTopicLesson(task, opts));
		} finally {
			setBusy(null);
		}
	}

	async function practiceMissedTopics() {
		if (missedTasks.length === 0) return;
		setBusy("practice");
		setBanner(null);
		setBannerRetry(null);
		try {
			const topicList = missedTasks.map((m) => `${m.task.title} (${m.pts}/${m.task.maxPoints} pts)`).join(", ");
			const missedCompIds = [...new Set(missedTasks.flatMap((m) => m.task.competencyIds))];
			const primaryTopic =
				missedTasks.length === 1 ? missedTasks[0]!.task.title : `${missedTasks.length} Missed Topics`;
			const openingPrompt = `Help me practice the topics I lost points on in "${simulation.title}" (${simulation.subject}): ${topicList}. Walk through them one focused problem at a time without giving away the method first.`;
			if (simulation.goalId) {
				const goalRes = await fetch(`/api/goals/${encodeURIComponent(simulation.goalId)}/sessions`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						...(missedTasks[0]?.task.roadmapNodeId ? { nodeId: missedTasks[0]!.task.roadmapNodeId } : {}),
						mode: "practice",
						title: `Practice: ${primaryTopic}`,
						openingPrompt,
						competencyIds: missedCompIds,
					}),
				});
				if (goalRes.ok) {
					const launched = (await goalRes.json()) as { chatId?: string; openingPrompt?: string };
					if (launched.chatId) {
						if (launched.openingPrompt) stashOpeningPrompt(launched.chatId, launched.openingPrompt);
						router.push(`/chat/${launched.chatId}`);
						return;
					}
				}
			}
			const res = await fetch("/api/chats", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					title: `Practice: ${primaryTopic}`,
					kind: "practice",
					learningContext: {
						...(simulation.goalId ? { goalId: simulation.goalId } : {}),
						...(missedTasks[0]?.task.roadmapNodeId ? { roadmapNodeId: missedTasks[0]!.task.roadmapNodeId } : {}),
						subject: simulation.subject,
						topic: primaryTopic,
						competencyIds: missedCompIds,
						sessionIntent: "practice",
					},
				}),
			});
			const created = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
			if (!res.ok || !created.id) {
				setBanner(
					created.error ?? "Could not start a practice session for these topics. Check your AI provider in Settings or retry.",
				);
				setBannerRetry(() => () => void practiceMissedTopics());
				return;
			}
			stashOpeningPrompt(created.id, openingPrompt);
			router.push(`/chat/${created.id}`);
		} catch {
			setBanner("Network error while starting a practice session. Please try again.");
			setBannerRetry(() => () => void practiceMissedTopics());
		} finally {
			setBusy(null);
		}
	}

	const resolvedTasksCount = taskSummaries.filter((t) => !t.needsReviewEffective).length;

	return (
		<div className="flex min-h-0 flex-1 flex-col font-sans" data-testid="exam-results-view">
			<main className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
				<div className="mx-auto max-w-5xl space-y-5">
			<MaterialCoverageStrip
				coverage={withRemovedLibraryMarking(simulation.sourceCoverage, libraryKnownIds)}
				title="Exam source materials"
			/>
			{banner && (
				<div
					role={bannerRetry ? "alert" : "status"}
					className={cn(
						"flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-sm",
						bannerRetry ? "border-destructive/40 text-destructive" : "border-border text-foreground",
					)}
				>
					<span>{banner}</span>
					<div className="flex items-center gap-2">
						{bannerRetry && (
							<Button type="button" size="xs" variant="outline" onClick={bannerRetry}>
								Retry
							</Button>
						)}
						<button
							type="button"
							onClick={() => {
								setBanner(null);
								setBannerRetry(null);
							}}
							className="text-xs text-muted-foreground hover:text-foreground"
						>
							Dismiss
						</button>
					</div>
				</div>
			)}

			{/* Hero Score Summary Card + Clickable Task Overview Jump Strip */}
			<section className="rounded-xl border border-border bg-card p-5 space-y-4">
				<div className="flex flex-wrap items-start justify-between gap-4">
					<div className="space-y-1">
						<div className="flex flex-wrap items-center gap-2">
							<p className="text-xs font-medium text-muted-foreground">
								{hasPendingFlagged
									? `Provisional score · ${resolvedTasksCount} of ${taskSummaries.length} tasks ready to save`
									: "Graded Exam Result"}
							</p>
							{hasPendingMemorySync ? (
								<span
									role="status"
									data-testid="results-memory-sync-pending"
									className="rounded-full border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-2.5 py-0.5 text-[11px] font-medium text-foreground"
								>
									{unrecoverableSyncErrors.length > 0
										? `Profile sync needs attention (${unrecoverableSyncErrors.length})`
										: `Profile sync pending (${pendingSyncCount})`}
								</span>
							) : isPartialCommit ? (
								<span className="rounded-full border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-2 py-0.5 text-[11px] font-medium text-foreground">
									{resolvedTasksCount} saved · {flaggedTasksCount} pending
								</span>
							) : committed ? (
								<span className="rounded-full border border-[#22c55e]/35 bg-[#22c55e]/10 px-2 py-0.5 text-[11px] font-medium text-[#22c55e]">
									Saved to Learning Profile
								</span>
							) : !hasPendingFlagged ? (
								<span className="rounded-full border border-border/70 bg-background px-2 py-0.5 text-[11px] text-muted-foreground">
									Not yet saved to Learning Profile
								</span>
							) : null}
						</div>
						<div
							aria-label={`${hasPendingFlagged ? "Provisional score" : "Score"}: ${grading.totalAwardedPoints} out of ${grading.totalMaxPoints} points, ${pct} percent`}
							className="flex flex-wrap items-baseline gap-2.5"
						>
							<h2 className="font-mono text-3xl font-semibold tabular-nums text-foreground">
								{grading.totalAwardedPoints} / {grading.totalMaxPoints} pts
							</h2>
							<span className="font-mono text-lg text-muted-foreground">({pct}%)</span>
						</div>
					</div>
				</div>

				{/* Progress Bar */}
				<div className="h-2 w-full overflow-hidden rounded-full bg-background">
					<div
						className="h-full rounded-full transition-all"
						style={{
							width: `${Math.min(100, Math.max(0, pct))}%`,
							backgroundColor: pct >= 80 ? "#22c55e" : pct >= 55 ? "#38bdf8" : "#f59e0b",
						}}
					/>
				</div>

				<MarkdownMathView content={grading.overallFeedback} className="text-sm leading-relaxed text-muted-foreground" />

				{/* Clickable Task Overview Jump Strip */}
				<div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
					<span className="text-xs text-muted-foreground">Jump to task:</span>
					{taskSummaries.map(({ task, pts, isFullCredit, needsReviewEffective }) => (
						<button
							key={task.id}
							type="button"
							onClick={() => jumpToTask(task.id)}
							className={cn(
								"inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-accent",
								needsReviewEffective
									? "border-[#f59e0b]/50 bg-[#f59e0b]/10 text-foreground"
									: isFullCredit
										? "border-[#22c55e]/35 bg-[#22c55e]/8 text-foreground"
										: "border-border bg-background text-foreground",
							)}
						>
							{needsReviewEffective ? (
								<AlertCircleIcon className="size-3.5 text-[#f59e0b]" />
							) : isFullCredit ? (
								<CheckCircle2Icon className="size-3.5 text-[#22c55e]" />
							) : null}
							<span>Task {task.number}</span>
							<span className="font-mono text-[11px] text-muted-foreground">
								{pts}/{task.maxPoints}
							</span>
						</button>
					))}
				</div>
			</section>

			{/* Single Prominent Explanation for the First Flagged Task (not repeated inside Task card!) */}
			{firstFlagged && (() => {
				const flaggedWorkRefs = getSubmittedWorkRefs(firstFlagged.task.id);
				return (
					<section
						data-testid="results-priority-check-callout"
						className="rounded-xl border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-4 py-3 text-xs space-y-2"
					>
						<div className="flex flex-wrap items-center justify-between gap-2">
							<p className="font-semibold text-foreground flex items-center gap-1.5">
								<AlertCircleIcon className="size-4 shrink-0 text-[#f59e0b]" />
								<span>
									Check Task {firstFlagged.task.number} first: {firstFlagged.task.title}
								</span>
							</p>
							{flaggedWorkRefs.length > 0 && (
								<div className="flex flex-wrap items-center gap-1.5">
									{flaggedWorkRefs.map((refItem) =>
										refItem.previewSrc ? (
											<button
												key={refItem.key}
												type="button"
												onClick={(e) => {
													openSubmittedPreview(firstFlagged.task.id, refItem.key, {
														forceOpen: true,
														triggerEl: e.currentTarget,
													});
												}}
												className="inline-flex min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-md border border-border/70 bg-background/80 px-3 py-1 text-xs font-medium text-foreground hover:bg-accent"
											>
												<FileTextIcon className="size-3.5" />
												<span>Preview {refItem.label}</span>
											</button>
										) : (
											<a
												key={refItem.key}
												href={refItem.href}
												target="_blank"
												rel="noopener noreferrer"
												className="inline-flex min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-md border border-border/70 bg-background/80 px-3 py-1 text-xs font-medium text-foreground hover:bg-accent"
											>
												<FileTextIcon className="size-3.5" />
												<span>Open {refItem.label}</span>
												<ExternalLinkIcon className="size-3" />
											</a>
										),
									)}
								</div>
							)}
						</div>
						<p className="text-foreground/85 leading-relaxed">
							{firstFlagged.result.uncertaintyReason ??
								"Part of your answer or scan was unclear or excluded — review and clarify below so your final score and Learning Profile stay accurate."}
						</p>
						{renderUnresolvedPagesActions(firstFlagged.task.id)}
					</section>
				);
			})()}

			{/* Per-Task Breakdown (100% uniform disclosure placement & control across all tasks!) */}
			<div className="space-y-3.5">
				{taskSummaries.map(({ task, result, pts, isFullCredit, needsReviewEffective }) => {
					const isClarifying = clarifyTaskId === task.id;
					const isOverriding = overrideTaskId === task.id;
					const workRefs = getSubmittedWorkRefs(task.id);
					const taskClarifyDraft = clarifyDrafts[task.id] ?? { note: "", upload: null };
					const taskOverrideDraft = overrideDrafts[task.id] ?? { points: String(pts), note: "", error: null };
					const isUploadingThisTask = uploadingClarifyTaskId === task.id;
					const isFirstFlaggedTask = firstFlagged?.task.id === task.id;
					const isMissedTask = missedTasks.some((m) => m.task.id === task.id);
					const canResumeTask = task.roadmapNodeId ? Boolean(resumableTopicIds?.includes(task.roadmapNodeId)) : false;

					return (
						<section
							id={`result-task-${task.id}`}
							key={task.id}
							className={cn(
								"rounded-xl border bg-card transition-colors",
								needsReviewEffective
									? "border-[#f59e0b]/50"
									: isFullCredit
										? "border-[#22c55e]/30"
										: "border-border/70",
							)}
						>
							<div className="p-5 max-sm:p-4 space-y-3">
								<div className="flex flex-wrap items-start justify-between gap-3">
									<div className="min-w-0 flex-1 space-y-0.5">
										<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
											<span>Task {task.number}</span>
											{isFullCredit && (
												<span className="inline-flex items-center gap-1 rounded-full border border-[#22c55e]/35 bg-[#22c55e]/10 px-2 py-0.5 text-[11px] font-medium text-[#22c55e]">
													<CheckCircle2Icon className="size-3" />
													<span>Full credit</span>
												</span>
											)}
											{needsReviewEffective && (
												<span
													data-testid={`needs-review-${task.id}`}
													className="inline-flex items-center gap-1 rounded-full border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-2 py-0.5 text-[11px] font-medium text-foreground"
												>
													<AlertCircleIcon className="size-3 text-[#f59e0b]" />
													<span>Needs review</span>
												</span>
											)}
										</div>
										<h3
											id={`result-task-heading-${task.id}`}
											tabIndex={-1}
											className="text-base font-semibold text-foreground focus:outline-none"
										>
											{task.title}
										</h3>
									</div>
									<div className="flex items-center gap-2 shrink-0">
										<span className="rounded-full border border-border bg-background px-3 py-0.5 font-mono text-sm font-semibold tabular-nums">
											{pts} / {task.maxPoints} pts
										</span>
										{typeof result.overridePoints === "number" && (
											<span className="text-xs text-muted-foreground">(adjusted)</span>
										)}
									</div>
								</div>

								<MarkdownMathView content={result.summaryFeedback} className="text-sm text-muted-foreground" />

								{isMissedTask && simulation.goalId && task.roadmapNodeId && (
									<div className="flex flex-wrap items-center gap-2">
										<Button
											type="button"
											size="sm"
											variant="outline"
											disabled={busy !== null}
											onClick={() => void launchTopicLesson(task)}
											className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 gap-1.5 text-xs"
										>
											{busy === `lesson:${task.id}` ? "Starting…" : canResumeTask ? "Continue Learning" : "Learn Topic"}
										</Button>
										{canResumeTask && (
											<Button
												type="button"
												size="sm"
												variant="ghost"
												disabled={busy !== null}
												onClick={() => void launchTopicLesson(task, { fresh: true })}
												className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 text-xs"
											>
												Start fresh
											</Button>
										)}
									</div>
								)}

								<div className="space-y-3.5 pt-1">
									{needsReviewEffective && !isFirstFlaggedTask && (
										<div className="rounded-lg border border-[#f59e0b]/45 bg-[#f59e0b]/10 p-3.5 text-xs space-y-2">
											<div className="flex flex-wrap items-center justify-between gap-2">
												<p className="font-semibold text-foreground flex items-center gap-1.5">
													<AlertCircleIcon className="size-4 text-[#f59e0b]" />
													<span>Please check this task</span>
												</p>
												{workRefs.length > 0 && (
													<div className="flex flex-wrap items-center gap-1.5">
														{workRefs.map((refItem) =>
															refItem.previewSrc ? (
																<button
																	key={refItem.key}
																	type="button"
																	onClick={(e) =>
																		openSubmittedPreview(task.id, refItem.key, {
																			forceOpen: true,
																			triggerEl: e.currentTarget,
																		})
																	}
																	className="inline-flex min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-md border border-border/70 bg-background/80 px-3 py-1 text-xs font-medium text-foreground hover:bg-accent"
																>
																	<FileTextIcon className="size-3.5" />
																	<span>Preview {refItem.label}</span>
																</button>
															) : (
																<a
																	key={refItem.key}
																	href={refItem.href}
																	target="_blank"
																	rel="noopener noreferrer"
																	className="inline-flex min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-md border border-border/70 bg-background/80 px-3 py-1 text-xs font-medium text-foreground hover:bg-accent"
																>
																	<FileTextIcon className="size-3.5" />
																	<span>Open {refItem.label}</span>
																	<ExternalLinkIcon className="size-3" />
																</a>
															),
														)}
													</div>
												)}
											</div>
											<p className="text-foreground/85 leading-relaxed">
												{result.uncertaintyReason ??
													"Part of your answer or handwriting was unclear or excluded — clarify below so the AI can re-check it."}
											</p>
											{renderUnresolvedPagesActions(task.id)}
										</div>
									)}

									{!isFullCredit && result.recognizedWork && (
										<div
											data-testid={`recognized-work-${task.id}`}
											className="rounded-lg border border-border/60 bg-background/60 p-3.5 text-xs space-y-2"
										>
											<div className="flex flex-wrap items-center justify-between gap-2">
												<p className="font-medium text-foreground">What the grader read from your work</p>
												{workRefs.length > 0 && (
													<div className="flex flex-wrap items-center gap-1.5">
														{workRefs.map((refItem) =>
															refItem.previewSrc ? (
																<button
																	key={refItem.key}
																	type="button"
																	onClick={(e) =>
																		openSubmittedPreview(task.id, refItem.key, {
																			forceOpen: true,
																			triggerEl: e.currentTarget,
																		})
																	}
																	className="inline-flex min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-md border border-border/70 bg-card px-3 py-1 text-xs font-medium text-foreground hover:bg-accent"
																>
																	<FileTextIcon className="size-3.5" />
																	<span>Preview {refItem.label}</span>
																</button>
															) : (
																<a
																	key={refItem.key}
																	href={refItem.href}
																	target="_blank"
																	rel="noopener noreferrer"
																	className="inline-flex min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-md border border-border/70 bg-card px-3 py-1 text-xs font-medium text-foreground hover:bg-accent"
																>
																	<FileTextIcon className="size-3.5" />
																	<span>Open {refItem.label}</span>
																	<ExternalLinkIcon className="size-3" />
																</a>
															),
														)}
													</div>
												)}
											</div>
											<MarkdownMathView
												content={normalizeBareMathText(result.recognizedWork)}
												className="text-sm text-foreground/85 leading-relaxed"
											/>
										</div>
									)}

									{unrecoverableSyncErrors.some((e) => e.taskId === task.id) && (
										<div
											role="alert"
											className="rounded-lg border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-3 py-2 text-xs text-foreground"
										>
											<p className="font-medium">
												{unrecoverableSyncErrors.find((e) => e.taskId === task.id)?.reason}
											</p>
										</div>
									)}

									{(!isFullCredit || unrecoverableSyncErrors.some((e) => e.taskId === task.id)) && (
										<div className="flex flex-wrap items-center gap-2">
											<Button
												type="button"
												size="sm"
												variant="outline"
												onClick={() => {
													setClarifyTaskId(isClarifying ? null : task.id);
													setOverrideTaskId(null);
												}}
												className={cn(
													"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 gap-1.5 text-xs",
													needsReviewEffective && "border-foreground/50 bg-accent/60 text-foreground",
												)}
											>
												<SparklesIcon className="size-3.5" />
												<span>
													{needsReviewEffective
														? "Replace unreadable work / Clarify & Re-check"
														: "Clarify & Ask AI to Re-check"}
												</span>
											</Button>
											<Button
												type="button"
												size="sm"
												variant="outline"
												onClick={() => {
													setOverrideTaskId(isOverriding ? null : task.id);
													if (!overrideDrafts[task.id]) {
														updateOverrideDraft(task.id, { points: String(pts), error: null }, String(pts));
													}
													setClarifyTaskId(null);
												}}
												className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 text-xs"
											>
												Adjust Points Manually
											</Button>
										</div>
									)}

									{isClarifying && (() => {
										const brokenPages = findBrokenGoodNotesPages(task.id);
										const brokenPage = getSelectedReplacePage(task.id);
										const brokenPageRef =
											brokenPage !== undefined
												? workRefs.find((r) => r.kind === "goodnotes_page" && r.page === brokenPage)
												: undefined;
										return (
										<div className="space-y-2.5 rounded-lg border border-border bg-background p-3.5 text-xs">
											<div className="flex flex-wrap items-center justify-between gap-2">
												<p className="font-medium text-foreground">
													{brokenPage !== undefined
														? `Attach a clearer photo or PDF to replace Page ${brokenPage}, or clarify your steps for Task ${task.number}:`
														: `Clarify unclear handwriting, attach a clearer photo or PDF, or explain your alternative method for Task ${task.number}:`}
												</p>
												{brokenPage !== undefined && brokenPageRef && (
													brokenPageRef.previewSrc ? (
														<button
															type="button"
															onClick={(e) =>
																openSubmittedPreview(task.id, brokenPageRef.key, {
																	forceOpen: true,
																	triggerEl: e.currentTarget,
																})
															}
															className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-md border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
														>
															<FileTextIcon className="size-3.5" />
															<span>Preview Page {brokenPage}</span>
														</button>
													) : (
														<a
															href={brokenPageRef.href}
															target="_blank"
															rel="noopener noreferrer"
															className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-md border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
														>
															<FileTextIcon className="size-3.5" />
															<span>Open Page {brokenPage}</span>
															<ExternalLinkIcon className="size-3" />
														</a>
													)
												)}
											</div>
											{brokenPages.length > 1 && (
												<div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`Choose page to replace for Task ${task.number}`}>
													<span className="text-muted-foreground">Page to replace:</span>
													{brokenPages.map((pg) => {
														const selected = pg === brokenPage;
														return (
															<button
																key={`replace-pg-${pg}`}
																type="button"
																aria-pressed={selected}
																onClick={() =>
																	setSelectedReplacePageByTask((prev) => ({ ...prev, [task.id]: pg }))
																}
																className={cn(
																	"inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
																	selected
																		? "border-foreground bg-accent text-foreground"
																		: "border-border/70 bg-card text-muted-foreground hover:text-foreground",
																)}
															>
																Page {pg}
															</button>
														);
													})}
												</div>
											)}
											<textarea
												id={`clarify-textarea-${task.id}`}
												rows={2}
												value={taskClarifyDraft.note}
												onChange={(e) => updateClarifyDraft(task.id, { note: e.target.value })}
												placeholder="e.g. Line 3 reads '-2x + 5', and I tested absolute convergence below..."
												className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
											/>
											<div className="flex flex-wrap items-center justify-between gap-2">
												<div className="flex flex-wrap items-center gap-2">
													<input
														ref={clarifyFileRef}
														type="file"
														accept={EXAM_ANSWER_INPUT_ACCEPT}
														onChange={(e) => void handleClarifyPhotoPick(task.id, e.target.files?.[0])}
														className="hidden"
													/>
													<button
														type="button"
														disabled={isUploadingThisTask}
														onClick={() => clarifyFileRef.current?.click()}
														className="inline-flex min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
													>
														<CameraIcon className="size-3.5" />
														<span>
															{isUploadingThisTask
																? "Uploading…"
																: brokenPage !== undefined
																	? `Replace Page ${brokenPage} with photo, PDF, or file`
																	: "Attach photo, PDF, or file"}
														</span>
													</button>
														{brokenPage !== undefined &&
															(gradedTaskPageStates?.[task.id]?.[brokenPage] ?? gradedPageStates?.[brokenPage]) ===
																"excluded_blank" && (
																<button
																	type="button"
																	disabled={busy !== null}
																	onClick={() => void confirmBlankGoodNotesPage(task.id, brokenPage)}
																	className="inline-flex min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 items-center rounded-lg border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
																>
																	Confirm Page {brokenPage} is blank
																</button>
															)}
														{taskClarifyDraft.upload && (
															<span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-xs text-foreground">
																<span className="max-w-44 truncate">{taskClarifyDraft.upload.name}</span>
																<button
																	type="button"
																	aria-label={`Remove ${taskClarifyDraft.upload.name}`}
																	onClick={() => updateClarifyDraft(task.id, { upload: null })}
																	className="inline-flex size-6 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
																>
																	<XIcon className="size-3" />
																</button>
															</span>
														)}
												</div>
												<div className="flex gap-2">
													<Button
														type="button"
														size="sm"
														disabled={
															busy !== null ||
															isUploadingThisTask ||
															(!taskClarifyDraft.note.trim() && !taskClarifyDraft.upload)
														}
														onClick={() => void submitClarify(task.id)}
														className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11"
													>
														{busy === `clarify:${task.id}` ? "Re-checking…" : "Ask AI to Re-check"}
													</Button>
													<Button
														type="button"
														size="sm"
														variant="outline"
														onClick={() => setClarifyTaskId(null)}
														className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11"
													>
														Cancel
													</Button>
												</div>
											</div>
										</div>
										);
									})()}

									{isOverriding && (
										<div className="space-y-3 rounded-lg border border-border bg-background p-3.5 text-xs">
											{taskOverrideDraft.error && (
												<p role="alert" className="text-xs font-medium text-destructive">
													{taskOverrideDraft.error}
												</p>
											)}
											<div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[auto_1fr] sm:items-end">
												<div className="space-y-1">
													<label
														htmlFor={`override-points-${task.id}`}
														className="block font-medium text-foreground"
													>
														Points (0–{task.maxPoints})
													</label>
													<input
														id={`override-points-${task.id}`}
														type="number"
														step="0.5"
														min={0}
														max={task.maxPoints}
														value={taskOverrideDraft.points}
														onChange={(e) =>
															updateOverrideDraft(task.id, { points: e.target.value, error: null }, String(pts))
														}
														className="min-h-10 [@media(pointer:coarse)]:min-h-11 w-24 rounded-md border border-border bg-card px-2.5 py-1.5 font-mono text-xs text-foreground"
													/>
												</div>
												<div className="space-y-1">
													<label
														htmlFor={`override-note-${task.id}`}
														className="block font-medium text-foreground"
													>
														Reason / note (optional)
													</label>
													<input
														id={`override-note-${task.id}`}
														type="text"
														value={taskOverrideDraft.note}
														onChange={(e) => updateOverrideDraft(task.id, { note: e.target.value }, String(pts))}
														placeholder="e.g. Alternative derivation matches rubric"
														className="min-h-10 [@media(pointer:coarse)]:min-h-11 w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-xs text-foreground"
													/>
												</div>
											</div>
											<div className="flex gap-2">
												<Button
													type="button"
													size="sm"
													disabled={busy !== null}
													onClick={() => void submitOverride(task.id, task.maxPoints)}
													className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11"
												>
													{busy === `override:${task.id}` ? "Saving…" : "Save Points"}
												</Button>
												<Button
													type="button"
													size="sm"
													variant="outline"
													onClick={() => {
														setOverrideTaskId(null);
														updateOverrideDraft(task.id, { error: null }, String(pts));
													}}
													className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11"
												>
													Cancel
												</Button>
											</div>
										</div>
									)}

									{/* Always-available Submitted Work disclosure (covers full-credit & partial tasks alike, with in-page PNG preview!) */}
									{(() => {
										const typedAnswer = simulation.answers[task.id]?.text?.trim() ?? "";
										if (workRefs.length === 0 && !typedAnswer) return null;
										const isOpen = Boolean(expandedSubmittedTasks[task.id]);
										const activeKey = activePreviewByTask[task.id] ?? null;
										const activeRef = workRefs.find((r) => r.key === activeKey) ?? null;
										const totalItems = workRefs.length + (typedAnswer ? 1 : 0);
										return (
											<div className="rounded-lg border border-border/50 bg-background/40 text-xs">
												<button
													type="button"
													aria-expanded={isOpen}
													aria-controls={`submitted-work-${task.id}`}
													onClick={() =>
														setExpandedSubmittedTasks((prev) => ({
															...prev,
															[task.id]: !prev[task.id],
														}))
													}
													className="flex min-h-11 lg:min-h-9 w-full items-center justify-between gap-2 px-3 py-2 text-left font-medium text-foreground hover:bg-accent/40 rounded-lg"
												>
													<span className="inline-flex items-center gap-1.5">
														<FileTextIcon className="size-3.5 text-muted-foreground" />
														<span>
															Submitted work ({totalItems} {totalItems === 1 ? "item" : "items"})
														</span>
													</span>
													<ChevronDownIcon
														className={cn(
															"size-3.5 shrink-0 text-muted-foreground transition-transform",
															isOpen && "rotate-180",
														)}
													/>
												</button>
												{isOpen && (
													<div
														id={`submitted-work-${task.id}`}
														className="border-t border-border/50 px-3 py-3 space-y-2.5"
													>
														{typedAnswer && (
															<div className="rounded-lg border border-border/60 bg-card/70 p-3 space-y-1">
																<p className="font-medium text-foreground">Typed answer (Included in grading)</p>
																<MarkdownMathView
																	content={typedAnswer}
																	className="text-sm text-foreground/85 leading-relaxed"
																/>
															</div>
														)}
														{workRefs.length > 0 && (
															<div className="space-y-1.5">
																{workRefs.map((refItem) => {
																	const previewOpen = activeKey === refItem.key;
																	return (
																		<div
																			key={refItem.key}
																			className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/80 px-3 py-2"
																		>
																			<div className="flex flex-wrap items-center gap-2 min-w-0">
																				<span className="font-medium text-foreground">{refItem.label}</span>
																				{refItem.statusNote && (
																					<span
																						className={cn(
																							"rounded-full border px-2 py-0.5 text-[11px] font-medium",
																							refItem.statusTone === "included"
																								? "border-[#22c55e]/35 bg-[#22c55e]/10 text-[#22c55e]"
																								: refItem.statusTone === "warning"
																									? "border-[#f59e0b]/45 bg-[#f59e0b]/10 text-[#f59e0b]"
																									: "border-border/70 bg-background text-muted-foreground",
																						)}
																					>
																						{refItem.statusNote}
																					</span>
																				)}
																			</div>
																			<div className="flex flex-wrap items-center gap-2">
																				{refItem.previewSrc && (
																					<button
																						type="button"
																						aria-expanded={previewOpen}
																						onClick={(e) =>
																							openSubmittedPreview(task.id, refItem.key, {
																								triggerEl: e.currentTarget,
																							})
																						}
																						className="inline-flex min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1 text-xs font-medium text-foreground hover:bg-accent"
																					>
																						<span>{previewOpen ? "Hide preview" : `Preview ${refItem.label}`}</span>
																					</button>
																				)}
																				<a
																					href={refItem.href}
																					target="_blank"
																					rel="noopener noreferrer"
																					className="inline-flex min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground"
																				>
																					<span>
																						{refItem.kind === "goodnotes_page" || refItem.kind === "goodnotes_pdf"
																							? "Open full PDF"
																							: refItem.kind === "attachment_pdf"
																								? "Open PDF"
																								: "Open in new tab"}
																					</span>
																					<ExternalLinkIcon className="size-3" />
																				</a>
																			</div>
																		</div>
																	);
																})}
															</div>
														)}
														{activeRef && activeRef.previewSrc && (() => {
															const retryTick = previewRetrySeq[activeRef.key] ?? 0;
															const imgSrc =
																retryTick > 0
																	? `${activeRef.previewSrc}${activeRef.previewSrc.includes("?") ? "&" : "?"}r=${retryTick}`
																	: activeRef.previewSrc;
															return (
																<div className="space-y-2 rounded-lg border border-border/60 bg-card p-3">
																	<div className="flex flex-wrap items-center justify-between gap-2">
																		<span
																			id={`submitted-preview-heading-${task.id}`}
																			tabIndex={-1}
																			className="font-medium text-foreground focus:outline-none"
																		>
																			Preview: {activeRef.label}
																		</span>
																		<div className="flex flex-wrap items-center gap-2">
																			<a
																				href={activeRef.href}
																				target="_blank"
																				rel="noopener noreferrer"
																				className="inline-flex min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1 px-2 text-xs font-medium text-foreground underline underline-offset-2"
																			>
																				<span>
																					{activeRef.kind === "goodnotes_page" ? "Open full PDF" : "Open original"}
																				</span>
																				<ExternalLinkIcon className="size-3" />
																			</a>
																			<Button
																				type="button"
																				size="sm"
																				variant="outline"
																				onClick={() => closeSubmittedPreview(task.id)}
																				className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11"
																			>
																				Close
																			</Button>
																		</div>
																	</div>
																	{!previewImgFailed[activeRef.key] ? (
																		// eslint-disable-next-line @next/next/no-img-element
																		<img
																			alt={`Submitted work ${activeRef.label}`}
																			src={imgSrc}
																			onError={() =>
																				setPreviewImgFailed((prev) => ({ ...prev, [activeRef.key]: true }))
																			}
																			className="max-h-96 w-full rounded-md border border-border bg-white object-contain"
																		/>
																	) : (
																		<div className="space-y-2">
																			<div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
																				<span>Could not load inline image preview.</span>
																				<Button
																					type="button"
																					size="sm"
																					variant="outline"
																					onClick={() => {
																						setPreviewImgFailed((prev) => {
																							const next = { ...prev };
																							delete next[activeRef.key];
																							return next;
																						});
																						setPreviewRetrySeq((prev) => ({
																							...prev,
																							[activeRef.key]: (prev[activeRef.key] ?? 0) + 1,
																						}));
																					}}
																					className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11"
																				>
																					Reload preview
																				</Button>
																			</div>
																			{activeRef.kind === "goodnotes_page" && (
																				<iframe
																					title={`Submitted PDF ${activeRef.label}`}
																					src={activeRef.href}
																					className="h-64 w-full rounded-md border border-border bg-white"
																				/>
																			)}
																		</div>
																	)}
																</div>
															);
														})()}
													</div>
												)}
											</div>
										);
									})()}

									{/* Unified Bottom Disclosure in the EXACT SAME Position on EVERY Task (Full-Credit & Partial alike!) */}
									<details className="group rounded-lg border border-border/50 bg-background/40 text-xs text-muted-foreground">
										<summary className="flex min-h-11 lg:min-h-9 cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 font-medium text-foreground hover:bg-accent/40 rounded-lg [&::-webkit-details-marker]:hidden">
											<span>Show rubric &amp; model solution</span>
											<ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
										</summary>
										<div className="border-t border-border/50 px-3 py-3 space-y-3">
											<div className="space-y-2">
												{result.criteria.map((c) => (
													<div
														key={c.criterionId}
														className="rounded-lg border border-border/50 bg-card px-3 py-2.5 space-y-1"
													>
														<div className="flex items-start justify-between gap-2">
															<MarkdownMathView content={c.description} className="font-medium text-foreground" />
															<span className="shrink-0 font-mono tabular-nums text-[11px]">
																{c.awardedPoints}/{c.maxPoints} · {CRITERION_STATUS_LABELS[c.status]}
															</span>
														</div>
														<MarkdownMathView content={c.feedback} />
													</div>
												))}
											</div>

											{(() => {
												const nonZeroErrors = (
													[
														["Conceptual", result.errorSplit.conceptual],
														["Execution", result.errorSplit.execution],
														["Careless", result.errorSplit.careless],
														["Omitted", result.errorSplit.omitted],
													] as const
												).filter(([, v]) => v > 0);
												if (nonZeroErrors.length === 0) return null;
												return (
													<div className="flex flex-wrap gap-3 text-[11px] font-mono">
														{nonZeroErrors.map(([label, val]) => (
															<span key={label}>
																{label}: -{val}
															</span>
														))}
													</div>
												);
											})()}

											{task.modelSolution && (
												<div className="space-y-1 border-t border-border/50 pt-2.5">
													<p className="font-medium text-foreground">Model Solution</p>
													<MarkdownMathView content={task.modelSolution} className="text-foreground/90" />
												</div>
											)}
										</div>
									</details>
								</div>
							</div>
						</section>
					);
				})}
			</div>
				</div>
			</main>

			{/* Non-Overlapping Docked Footer: Review Flagged Task first, then Save to Learning Profile */}
			<footer className="shrink-0 border-t border-border bg-card px-5 py-3.5 sm:px-6">
				<div className="mx-auto max-w-5xl space-y-2.5">
					{confirmCommitWithFlagged && !committed && flaggedTasksCount > 0 && resolvedTasksCount > 0 && (
						<div
							role="alert"
							className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-3.5 py-2.5 text-xs"
						>
							<p className="text-foreground">
								Saves your {resolvedTasksCount} ready task{resolvedTasksCount === 1 ? "" : "s"} to Learning Profile now.{" "}
								{flaggedTasksLabel} will stay pending until you clarify or adjust{" "}
								{flaggedTasksCount === 1 ? "it" : "them"}.
							</p>
							<div className="flex items-center gap-2">
								<Button
									type="button"
									size="sm"
									disabled={busy !== null}
									onClick={() => void commitToMemory()}
									className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11"
								>
									{busy === "commit"
										? "Saving…"
										: `Confirm & Save ${resolvedTasksCount} Ready Task${resolvedTasksCount === 1 ? "" : "s"}`}
								</Button>
								<Button
									type="button"
									size="sm"
									variant="outline"
									onClick={() => setConfirmCommitWithFlagged(false)}
									className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11"
								>
									Cancel
								</Button>
							</div>
						</div>
					)}

					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="space-y-0.5 min-w-0">
							<h3 className="text-sm font-semibold text-foreground">
								{unrecoverableSyncErrors.length > 0 && !hasRetryablePendingSync
									? "Score adjustment needs confirmation"
									: hasPendingMemorySync
										? "Learning Profile sync pending"
										: isPartialCommit
											? `${resolvedTasksCount} ready task${resolvedTasksCount === 1 ? "" : "s"} saved · ${flaggedTasksCount} pending`
											: committed
												? "Saved to your Learning Profile"
												: firstFlagged
													? `Check ${flaggedTasksLabel} before saving`
													: "Ready to update your Learning Profile?"}
							</h3>
							<p className="text-xs text-muted-foreground">
								{unrecoverableSyncErrors.length > 0 && !hasRetryablePendingSync
									? "An earlier score adjustment could not be verified automatically — jump to the highlighted task above to re-check or re-save its score."
									: hasPendingMemorySync
										? `${pendingSyncCount} score adjustment${pendingSyncCount === 1 ? "" : "s"} saved on this exam — tap Sync to Learning Profile to finish updating your profile.`
										: isPartialCommit && firstFlagged
											? `Saved on ${formatShortDate(grading.committedToMemoryAt!)}. Clarify or adjust ${flaggedTasksLabel} above to sync ${flaggedTasksCount === 1 ? "it" : "them"} to your Learning Profile.`
											: committed
												? `Recorded on ${formatShortDate(grading.committedToMemoryAt!)}. Your topic mastery and weak spots are up to date.`
												: firstFlagged
													? resolvedTasksCount > 0
														? `Saves ${resolvedTasksCount} ready task${resolvedTasksCount === 1 ? "" : "s"} now (${flaggedTasksLabel} ${flaggedTasksCount === 1 ? "stays" : "stay"} out of mastery until clarified or adjusted).`
														: "Clarify or adjust at least one flagged task above before saving to your Learning Profile."
													: `Updates ${distinctTopicCount} topic${distinctTopicCount === 1 ? "" : "s"} in your Learning Profile once you confirm.`}
							</p>
						</div>
						<div className="flex flex-wrap items-center gap-2">
							{missedTasks.length > 0 && (
								<Button
									type="button"
									size="sm"
									variant="outline"
									disabled={busy !== null}
									onClick={() => void practiceMissedTopics()}
									className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5"
								>
									<DumbbellIcon className="size-3.5" />
									<span>{busy === "practice" ? "Starting…" : "Practice Missed Topics"}</span>
								</Button>
							)}
							{unrecoverableSyncErrors.length > 0 && !hasRetryablePendingSync ? (
								<Button
									type="button"
									size="sm"
									onClick={() => {
										const firstErr = unrecoverableSyncErrors[0]!;
										jumpToTask(firstErr.taskId);
										setOverrideTaskId(firstErr.taskId);
									}}
									className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
								>
									Review Affected Task
								</Button>
							) : hasPendingMemorySync ? (
								<Button
									type="button"
									size="sm"
									disabled={busy !== null}
									onClick={() => void commitToMemory()}
									className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
								>
									{busy === "commit" ? "Syncing…" : "Sync to Learning Profile"}
								</Button>
							) : isPartialCommit && firstFlagged ? (
								<>
									<Button asChild size="sm" variant="outline" className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5">
										<Link href="/memory">
											<CheckCircle2Icon className="size-4 text-[#22c55e]" />
											<span>View Learning Profile</span>
										</Link>
									</Button>
									<Button
										type="button"
										size="sm"
										disabled={busy !== null}
										onClick={() => reviewFlaggedTask(firstFlagged.task.id)}
										className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5"
									>
										<SparklesIcon className="size-3.5" />
										<span>Review Task {firstFlagged.task.number}</span>
									</Button>
								</>
							) : committed ? (
								<Button asChild size="sm" variant="outline" className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5">
									<Link href="/memory">
										<CheckCircle2Icon className="size-4 text-[#22c55e]" />
										<span>View Learning Profile</span>
									</Link>
								</Button>
							) : firstFlagged ? (
								<>
									{resolvedTasksCount > 0 && !confirmCommitWithFlagged && (
										<Button
											type="button"
											size="sm"
											variant="outline"
											disabled={busy !== null}
											onClick={() => setConfirmCommitWithFlagged(true)}
											className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
										>
											<span>Save {resolvedTasksCount} Ready Task{resolvedTasksCount === 1 ? "" : "s"}</span>
										</Button>
									)}
									<Button
										type="button"
										size="sm"
										disabled={busy !== null}
										onClick={() => reviewFlaggedTask(firstFlagged.task.id)}
										className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5"
									>
										<SparklesIcon className="size-3.5" />
										<span>Review Task {firstFlagged.task.number}</span>
									</Button>
								</>
							) : (
								<Button
									type="button"
									size="sm"
									disabled={busy !== null}
									onClick={() => void commitToMemory()}
									className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
								>
									{busy === "commit" ? "Saving…" : "Save to Learning Profile"}
								</Button>
							)}
						</div>
					</div>
				</div>
			</footer>
		</div>
	);
}
