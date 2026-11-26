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
import { formatShortDate } from "@/components/ui/study-format";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import {
	effectiveTaskPoints,
	normalizeBareMathText,
	type CriterionGradeResult,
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
}: {
	simulation: MockExamSimulation;
	onUpdated: (sim: MockExamSimulation) => void;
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

	if (!grading) return null;

	const pct = Math.round(grading.provisionalRatio * 100);
	const committed = Boolean(grading.committedToMemoryAt);
	const hasPendingFlagged = grading.needsReviewCount > 0;
	const isPartialCommit = committed && hasPendingFlagged;

	const taskSummaries = simulation.tasks
		.map((task) => {
			const result = grading.taskResults.find((r) => r.taskId === task.id);
			if (!result) return null;
			const pts = effectiveTaskPoints(result);
			const isFullCredit = pts >= task.maxPoints && !result.needsReview;
			return { task, result, pts, isFullCredit };
		})
		.filter((x): x is NonNullable<typeof x> => x !== null);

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

	const firstFlagged = taskSummaries.find((x) => x.result.needsReview);
	const missedTasks = taskSummaries.filter((x) => x.pts < x.task.maxPoints);

	function getSubmittedWorkRefs(taskId: string): Array<{ href: string; label: string }> {
		const refs: Array<{ href: string; label: string }> = [];
		const gn = simulation.goodNotesUpload;
		if (gn) {
			const pages = gn.pages.filter((p) => p.taskIds.includes(taskId));
			if (pages.length > 0) {
				for (const page of pages) {
					refs.push({
						href: `/api/attachments/${encodeURIComponent(gn.attachmentId)}#page=${page.page}`,
						label: `View submitted page (Page ${page.page})`,
					});
				}
			} else {
				refs.push({
					href: `/api/attachments/${encodeURIComponent(gn.attachmentId)}`,
					label: `View submitted PDF (${gn.filename})`,
				});
			}
		}
		const attIds = simulation.answers[taskId]?.attachmentIds ?? [];
		attIds.forEach((attId, idx) => {
			refs.push({
				href: `/api/attachments/${encodeURIComponent(attId)}`,
				label: attIds.length === 1 ? "View submitted photo" : `View photo ${idx + 1}`,
			});
		});
		return refs;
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

	async function submitClarify(taskId: string) {
		const draft = clarifyDraftsRef.current[taskId] ?? { note: "", upload: null };
		const note = draft.note.trim();
		if (!note) return;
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
			setBanner(
				committed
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
			setBanner(committed ? "Points updated and synced to your Learning Profile." : "Points updated.");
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
			setBanner(
				(data.sim.grading?.needsReviewCount ?? 0) > 0
					? "Resolved tasks saved to your Learning Profile. Flagged tasks remain pending until you clarify or adjust them."
					: "Exam results saved to your Learning Profile!",
			);
		} catch {
			setBanner("Network error while saving to Learning Profile. Please try again.");
			setBannerRetry(() => () => void commitToMemory());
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

	const resolvedTasksCount = taskSummaries.filter((t) => !t.result.needsReview).length;

	return (
		<div className="flex min-h-0 flex-1 flex-col font-sans" data-testid="exam-results-view">
			<main className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
				<div className="mx-auto max-w-5xl space-y-5">
			{grading.memorySyncPending && (
				<div
					role="alert"
					data-testid="results-memory-sync-pending"
					className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-4 py-3 text-sm text-foreground"
				>
					<span>
						Your score adjustment was saved on this exam, but syncing it to your Learning Profile is still pending.
					</span>
					<Button
						type="button"
						size="xs"
						variant="outline"
						disabled={busy !== null}
						onClick={() => void commitToMemory()}
					>
						{busy === "commit" ? "Syncing…" : "Sync to Learning Profile"}
					</Button>
				</div>
			)}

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
								{hasPendingFlagged ? "Needs Review" : "Graded Exam Result"}
							</p>
							{isPartialCommit ? (
								<span className="rounded-full border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-2 py-0.5 text-[11px] font-medium text-foreground">
									Resolved tasks saved · {grading.needsReviewCount} pending
								</span>
							) : committed ? (
								<span className="rounded-full border border-[#22c55e]/35 bg-[#22c55e]/10 px-2 py-0.5 text-[11px] font-medium text-[#22c55e]">
									Saved to Learning Profile
								</span>
							) : (
								<span className="rounded-full border border-border/70 bg-background px-2 py-0.5 text-[11px] text-muted-foreground">
									Not yet saved to Learning Profile
								</span>
							)}
						</div>
						<div
							aria-label={`${hasPendingFlagged ? "Provisional score" : "Score"}: ${grading.totalAwardedPoints} out of ${grading.totalMaxPoints} points, ${pct} percent`}
							className="flex flex-wrap items-baseline gap-2.5"
						>
							<h2 className="font-mono text-3xl font-semibold tabular-nums text-foreground">
								{grading.totalAwardedPoints} / {grading.totalMaxPoints} pts
							</h2>
							<span className="font-mono text-lg text-muted-foreground">({pct}%)</span>
							{hasPendingFlagged && (
								<span className="rounded-full border border-[#f59e0b]/40 bg-[#f59e0b]/10 px-2.5 py-0.5 text-xs font-medium text-foreground">
									Provisional score
								</span>
							)}
						</div>
					</div>

					{firstFlagged && (
						<span className="inline-flex items-center gap-1.5 rounded-full border border-[#f59e0b]/40 bg-[#f59e0b]/10 px-3 py-1 text-xs font-medium text-foreground">
							<AlertCircleIcon className="size-3.5 shrink-0 text-[#f59e0b]" />
							<span>
								{grading.needsReviewCount} task{grading.needsReviewCount === 1 ? "" : "s"} to check (Task{" "}
								{firstFlagged.task.number})
							</span>
						</span>
					)}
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
					{taskSummaries.map(({ task, result, pts, isFullCredit }) => (
						<button
							key={task.id}
							type="button"
							onClick={() => jumpToTask(task.id)}
							className={cn(
								"inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-accent",
								result.needsReview
									? "border-[#f59e0b]/50 bg-[#f59e0b]/10 text-foreground"
									: isFullCredit
										? "border-[#22c55e]/35 bg-[#22c55e]/8 text-foreground"
										: "border-border bg-background text-foreground",
							)}
						>
							{result.needsReview ? (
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
						className="rounded-xl border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-4 py-3 text-xs space-y-1.5"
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
									{flaggedWorkRefs.map((refItem) => (
										<a
											key={refItem.href}
											href={refItem.href}
											target="_blank"
											rel="noopener noreferrer"
											className="inline-flex min-h-8 items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2.5 py-1 font-medium text-foreground hover:bg-accent"
										>
											<FileTextIcon className="size-3.5" />
											<span>{refItem.label}</span>
											<ExternalLinkIcon className="size-3" />
										</a>
									))}
								</div>
							)}
						</div>
						<p className="text-foreground/85 leading-relaxed">
							{firstFlagged.result.uncertaintyReason ??
								"Part of your answer or scan was unclear — review and clarify below so your final score and Learning Profile stay accurate."}
						</p>
					</section>
				);
			})()}

			{/* Per-Task Breakdown (100% uniform disclosure placement & control across all tasks!) */}
			<div className="space-y-3.5">
				{taskSummaries.map(({ task, result, pts, isFullCredit }) => {
					const isClarifying = clarifyTaskId === task.id;
					const isOverriding = overrideTaskId === task.id;
					const workRefs = getSubmittedWorkRefs(task.id);
					const taskClarifyDraft = clarifyDrafts[task.id] ?? { note: "", upload: null };
					const taskOverrideDraft = overrideDrafts[task.id] ?? { points: String(pts), note: "", error: null };
					const isUploadingThisTask = uploadingClarifyTaskId === task.id;
					const isFirstFlaggedTask = firstFlagged?.task.id === task.id;

					return (
						<section
							id={`result-task-${task.id}`}
							key={task.id}
							className={cn(
								"rounded-xl border bg-card transition-colors",
								result.needsReview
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
											{result.needsReview && (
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

								<div className="space-y-3.5 pt-1">
									{result.needsReview && !isFirstFlaggedTask && (
										<div className="rounded-lg border border-[#f59e0b]/45 bg-[#f59e0b]/10 p-3.5 text-xs space-y-2">
											<div className="flex flex-wrap items-center justify-between gap-2">
												<p className="font-semibold text-foreground flex items-center gap-1.5">
													<AlertCircleIcon className="size-4 text-[#f59e0b]" />
													<span>Please check this task</span>
												</p>
												{workRefs.length > 0 && (
													<div className="flex flex-wrap items-center gap-1.5">
														{workRefs.map((refItem) => (
															<a
																key={refItem.href}
																href={refItem.href}
																target="_blank"
																rel="noopener noreferrer"
																className="inline-flex min-h-8 items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2.5 py-1 font-medium text-foreground hover:bg-accent"
															>
																<FileTextIcon className="size-3.5" />
																<span>{refItem.label}</span>
																<ExternalLinkIcon className="size-3" />
															</a>
														))}
													</div>
												)}
											</div>
											<p className="text-foreground/85 leading-relaxed">
												{result.uncertaintyReason ??
													"Part of your answer or handwriting was unclear — clarify below so the AI can re-check it."}
											</p>
										</div>
									)}

									{!isFullCredit && result.recognizedWork && (
										<div
											data-testid={`recognized-work-${task.id}`}
											className="rounded-lg border border-border/60 bg-background/60 p-3.5 text-xs space-y-1.5"
										>
											<div className="flex flex-wrap items-center justify-between gap-2">
												<p className="font-medium text-foreground">What the grader read from your work</p>
												{workRefs.length > 0 && (
													<div className="flex flex-wrap items-center gap-2">
														{workRefs.map((refItem) => (
															<a
																key={refItem.href}
																href={refItem.href}
																target="_blank"
																rel="noopener noreferrer"
																className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground"
															>
																<span>{refItem.label}</span>
																<ExternalLinkIcon className="size-3" />
															</a>
														))}
													</div>
												)}
											</div>
											<MarkdownMathView
												content={normalizeBareMathText(result.recognizedWork)}
												className="text-sm text-foreground/85 leading-relaxed"
											/>
										</div>
									)}

									{!isFullCredit && (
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
													"min-h-10 lg:min-h-8 gap-1.5 text-xs",
													result.needsReview && "border-foreground/50 bg-accent/60 text-foreground",
												)}
											>
												<SparklesIcon className="size-3.5" />
												<span>Clarify &amp; Ask AI to Re-check</span>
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
												className="min-h-10 lg:min-h-8 text-xs"
											>
												Adjust Points Manually
											</Button>
										</div>
									)}

									{isClarifying && (
										<div className="space-y-2.5 rounded-lg border border-border bg-background p-3.5 text-xs">
											<p className="font-medium text-foreground">
												Clarify unclear handwriting, attach a clearer crop, or explain your alternative method for Task {task.number}:
											</p>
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
														accept="image/*,.pdf"
														onChange={(e) => void handleClarifyPhotoPick(task.id, e.target.files?.[0])}
														className="hidden"
													/>
													<button
														type="button"
														disabled={isUploadingThisTask}
														onClick={() => clarifyFileRef.current?.click()}
														className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
													>
														<CameraIcon className="size-3.5" />
														<span>
															{isUploadingThisTask ? "Uploading…" : "Attach clearer photo (optional)"}
														</span>
													</button>
													{taskClarifyDraft.upload && (
														<span className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-xs text-foreground">
															<span className="max-w-36 truncate">{taskClarifyDraft.upload.name}</span>
															<button
																type="button"
																aria-label="Remove attached photo"
																onClick={() => updateClarifyDraft(task.id, { upload: null })}
																className="text-muted-foreground hover:text-foreground"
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
														disabled={busy !== null || isUploadingThisTask || !taskClarifyDraft.note.trim()}
														onClick={() => void submitClarify(task.id)}
														className="min-h-9 lg:min-h-8"
													>
														{busy === `clarify:${task.id}` ? "Re-checking…" : "Ask AI to Re-check"}
													</Button>
													<Button
														type="button"
														size="sm"
														variant="outline"
														onClick={() => setClarifyTaskId(null)}
														className="min-h-9 lg:min-h-8"
													>
														Cancel
													</Button>
												</div>
											</div>
										</div>
									)}

									{isOverriding && (
										<div className="space-y-2.5 rounded-lg border border-border bg-background p-3.5 text-xs">
											{taskOverrideDraft.error && (
												<p role="alert" className="text-xs font-medium text-destructive">
													{taskOverrideDraft.error}
												</p>
											)}
											<div className="flex flex-wrap items-center gap-2.5">
												<label className="flex items-center gap-2">
													<span className="font-medium text-foreground">Points (0–{task.maxPoints}):</span>
													<input
														type="number"
														step="0.5"
														min={0}
														max={task.maxPoints}
														value={taskOverrideDraft.points}
														onChange={(e) =>
															updateOverrideDraft(task.id, { points: e.target.value, error: null }, String(pts))
														}
														className="w-20 rounded-md border border-border bg-card px-2.5 py-1.5 font-mono text-xs text-foreground"
													/>
												</label>
												<input
													type="text"
													value={taskOverrideDraft.note}
													onChange={(e) => updateOverrideDraft(task.id, { note: e.target.value }, String(pts))}
													placeholder="Short note (optional)…"
													className="flex-1 min-w-44 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs text-foreground"
												/>
											</div>
											<div className="flex gap-2">
												<Button
													type="button"
													size="sm"
													disabled={busy !== null}
													onClick={() => void submitOverride(task.id, task.maxPoints)}
													className="min-h-9 lg:min-h-8"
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
													className="min-h-9 lg:min-h-8"
												>
													Cancel
												</Button>
											</div>
										</div>
									)}

									{/* Unified Bottom Disclosure in the EXACT SAME Position on EVERY Task (Full-Credit & Partial alike!) */}
									<details className="group rounded-lg border border-border/50 bg-background/40 p-3 text-xs text-muted-foreground">
										<summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium text-foreground [&::-webkit-details-marker]:hidden">
											<span>Show rubric &amp; model solution</span>
											<ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
										</summary>
										<div className="mt-3 space-y-3">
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
					{confirmCommitWithFlagged && !committed && grading.needsReviewCount > 0 && (
						<div
							role="alert"
							className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-3.5 py-2.5 text-xs"
						>
							<p className="text-foreground">
								Saves your {resolvedTasksCount} resolved task{resolvedTasksCount === 1 ? "" : "s"} to Learning Profile now.{" "}
								{grading.needsReviewCount} flagged task{grading.needsReviewCount === 1 ? "" : "s"} will stay pending until you clarify or adjust{" "}
								{grading.needsReviewCount === 1 ? "it" : "them"}.
							</p>
							<div className="flex items-center gap-2">
								<Button
									type="button"
									size="xs"
									disabled={busy !== null}
									onClick={() => void commitToMemory()}
								>
									{busy === "commit" ? "Saving…" : "Save Resolved Tasks"}
								</Button>
								<Button
									type="button"
									size="xs"
									variant="outline"
									onClick={() => setConfirmCommitWithFlagged(false)}
								>
									Cancel
								</Button>
							</div>
						</div>
					)}

					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="space-y-0.5 min-w-0">
							<h3 className="text-sm font-semibold text-foreground">
								{isPartialCommit
									? `Resolved tasks saved · ${grading.needsReviewCount} pending`
									: committed
										? "Saved to your Learning Profile"
										: firstFlagged
											? `Check Task ${firstFlagged.task.number} before saving`
											: "Ready to update your Learning Profile?"}
							</h3>
							<p className="text-xs text-muted-foreground">
								{isPartialCommit && firstFlagged
									? `Saved on ${formatShortDate(grading.committedToMemoryAt!)}. Clarify or adjust Task ${firstFlagged.task.number} above to sync it to your Learning Profile.`
									: committed
										? `Recorded on ${formatShortDate(grading.committedToMemoryAt!)}. Your topic mastery and weak spots are up to date.`
										: firstFlagged
											? `Saves ${resolvedTasksCount} resolved task${resolvedTasksCount === 1 ? "" : "s"} now (Task ${firstFlagged.task.number} stays out of mastery until clarified or adjusted).`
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
							{isPartialCommit && firstFlagged ? (
								<>
									<Button asChild size="sm" variant="outline" className="min-h-10 lg:min-h-9 gap-1.5">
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
								<Button asChild size="sm" variant="outline" className="min-h-10 lg:min-h-9 gap-1.5">
									<Link href="/memory">
										<CheckCircle2Icon className="size-4 text-[#22c55e]" />
										<span>View Learning Profile</span>
									</Link>
								</Button>
							) : firstFlagged ? (
								<>
									<Button
										type="button"
										size="sm"
										variant="outline"
										disabled={busy !== null}
										onClick={() => setConfirmCommitWithFlagged(true)}
										className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
									>
										<span className="max-sm:hidden">Save Resolved Tasks to Profile</span>
										<span className="sm:hidden">Save Resolved Tasks</span>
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
