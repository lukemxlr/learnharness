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
	const [clarifyNote, setClarifyNote] = useState("");
	const [clarifyUpload, setClarifyUpload] = useState<{ id: string; name: string } | null>(null);
	const [uploadingClarifyPhoto, setUploadingClarifyPhoto] = useState(false);
	const clarifyFileRef = useRef<HTMLInputElement>(null);
	const [overrideTaskId, setOverrideTaskId] = useState<string | null>(null);
	const [overridePoints, setOverridePoints] = useState<string>("");
	const [overrideNote, setOverrideNote] = useState("");
	const [confirmCommitWithFlagged, setConfirmCommitWithFlagged] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const [banner, setBanner] = useState<string | null>(null);

	if (!grading) return null;

	const pct = Math.round(grading.provisionalRatio * 100);
	const committed = Boolean(grading.committedToMemoryAt);
	const isFullyVerified = committed && grading.needsReviewCount === 0;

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

	function getSubmittedWorkRef(taskId: string): { href: string; label: string } | null {
		const gn = simulation.goodNotesUpload;
		if (gn) {
			const page = gn.pages.find((p) => p.taskIds.includes(taskId));
			if (page) {
				return {
					href: `/api/attachments/${encodeURIComponent(gn.attachmentId)}#page=${page.page}`,
					label: `View submitted page (Page ${page.page})`,
				};
			}
			return {
				href: `/api/attachments/${encodeURIComponent(gn.attachmentId)}`,
				label: `View submitted PDF (${gn.filename})`,
			};
		}
		const attId = simulation.answers[taskId]?.attachmentIds?.[0];
		if (attId) {
			return {
				href: `/api/attachments/${encodeURIComponent(attId)}`,
				label: "View submitted photo",
			};
		}
		return null;
	}

	function jumpToTask(taskId: string) {
		requestAnimationFrame(() => {
			document.getElementById(`result-task-${taskId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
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

	async function handleClarifyPhotoPick(file: File | undefined) {
		if (!file) return;
		setUploadingClarifyPhoto(true);
		setBanner(null);
		try {
			const uploaded = await uploadAttachmentFile(file);
			setClarifyUpload({ id: uploaded.id, name: file.name });
		} catch (err) {
			setBanner(err instanceof Error ? err.message : "Could not upload photo.");
		} finally {
			setUploadingClarifyPhoto(false);
			if (clarifyFileRef.current) clarifyFileRef.current.value = "";
		}
	}

	async function submitClarify(taskId: string) {
		if (!clarifyNote.trim()) return;
		setBusy(`clarify:${taskId}`);
		setBanner(null);
		try {
			const res = await fetch(`/api/exams/simulations/${encodeURIComponent(simulation.id)}/submit`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "clarify",
					taskId,
					note: clarifyNote.trim(),
					...(clarifyUpload ? { attachmentId: clarifyUpload.id } : {}),
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { simulation?: MockExamSimulation; error?: string };
			if (!res.ok || !data.simulation) {
				setBanner(data.error ?? "Could not re-check this task.");
				return;
			}
			onUpdated(data.simulation);
			setClarifyTaskId(null);
			setClarifyNote("");
			setClarifyUpload(null);
			setBanner(
				committed
					? "Task re-checked and synced to your Learning Profile."
					: "Task re-checked based on your clarification.",
			);
		} finally {
			setBusy(null);
		}
	}

	async function submitOverride(taskId: string) {
		const pts = Number(overridePoints);
		if (!Number.isFinite(pts)) return;
		setBusy(`override:${taskId}`);
		setBanner(null);
		try {
			const res = await fetch(`/api/exams/simulations/${encodeURIComponent(simulation.id)}/submit`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "override",
					taskId,
					points: pts,
					note: overrideNote.trim(),
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { simulation?: MockExamSimulation; error?: string };
			if (!res.ok || !data.simulation) {
				setBanner(data.error ?? "Could not adjust score.");
				return;
			}
			onUpdated(data.simulation);
			setOverrideTaskId(null);
			setOverridePoints("");
			setOverrideNote("");
			setBanner(committed ? "Points updated and synced to your Learning Profile." : "Points updated.");
		} finally {
			setBusy(null);
		}
	}

	async function commitToMemory() {
		setBusy("commit");
		setBanner(null);
		try {
			const res = await fetch(`/api/exams/simulations/${encodeURIComponent(simulation.id)}/commit-memory`, {
				method: "POST",
			});
			const data = (await res.json().catch(() => ({}))) as { sim?: MockExamSimulation; error?: string };
			if (!res.ok || !data.sim) {
				setBanner(data.error ?? "Could not save results to Learning Profile.");
				return;
			}
			onUpdated(data.sim);
			setConfirmCommitWithFlagged(false);
			setBanner(
				(data.sim.grading?.needsReviewCount ?? 0) > 0
					? "Exam results saved to your Learning Profile. You can still clarify flagged tasks anytime."
					: "Verified exam results saved to your Learning Profile!",
			);
		} finally {
			setBusy(null);
		}
	}

	async function practiceMissedTopics() {
		setBusy("practice");
		setBanner(null);
		try {
			const firstWeak = missedTasks[0];
			if (simulation.goalId) {
				const res = await fetch(`/api/goals/${encodeURIComponent(simulation.goalId)}/sessions`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						...(firstWeak?.task.roadmapNodeId ? { nodeId: firstWeak.task.roadmapNodeId } : {}),
						mode: "practice",
					}),
				});
				const payload = (await res.json().catch(() => ({}))) as {
					chatId?: string;
					openingPrompt?: string;
					error?: string;
				};
				if (res.ok && payload.chatId) {
					const topicList = missedTasks.map((m) => `${m.task.title} (${m.pts}/${m.task.maxPoints} pts)`).join(", ");
					stashOpeningPrompt(
						payload.chatId,
						payload.openingPrompt ||
							`Help me practice the topics I lost points on in "${simulation.title}": ${topicList}. Give me focused problems one at a time.`,
					);
					router.push(`/chat/${payload.chatId}`);
					return;
				}
			}
			router.push(simulation.goalId ? `/exams/${simulation.goalId}` : "/memory");
		} finally {
			setBusy(null);
		}
	}

	return (
		<div className="flex min-h-0 flex-1 flex-col font-sans" data-testid="exam-results-view">
			<main className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
				<div className="mx-auto max-w-5xl space-y-5">
			{banner && (
				<div role="status" className="rounded-xl border border-border bg-card px-4 py-3 text-sm text-foreground">
					{banner}
				</div>
			)}

			{/* Hero Score Summary Card + Clickable Task Overview Jump Strip */}
			<section className="rounded-xl border border-border bg-card p-5 space-y-4">
				<div className="flex flex-wrap items-start justify-between gap-4">
					<div className="space-y-1">
						<div className="flex flex-wrap items-center gap-2">
							<p className="text-xs font-medium text-muted-foreground">
								{isFullyVerified
									? "Verified Exam Result"
									: committed
										? "Saved Exam Result"
										: "Provisional Exam Result"}
							</p>
							{committed && grading.needsReviewCount > 0 && (
								<span className="rounded-full border border-[#f59e0b]/45 bg-[#f59e0b]/12 px-2 py-0.5 text-[11px] font-medium text-[#f59e0b]">
									{grading.needsReviewCount} task{grading.needsReviewCount === 1 ? "" : "s"} still needs review
								</span>
							)}
						</div>
						<div
							aria-label={`Score: ${grading.totalAwardedPoints} out of ${grading.totalMaxPoints} points, ${pct} percent`}
							className="flex items-baseline gap-2.5"
						>
							<h2 className="font-mono text-3xl font-semibold tabular-nums text-foreground">
								{grading.totalAwardedPoints} / {grading.totalMaxPoints} pts
							</h2>
							<span className="font-mono text-lg text-muted-foreground">({pct}%)</span>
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

			{/* Actionable Flagged-Task Callout Right Below Overall Score (surfaces review priority BEFORE full-credit Task 1!) */}
			{firstFlagged && !committed && (
				<section
					data-testid="results-priority-check-callout"
					className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-4 py-3 text-xs"
				>
					<div className="min-w-0 flex-1 space-y-0.5">
						<p className="font-semibold text-foreground flex items-center gap-1.5">
							<AlertCircleIcon className="size-4 shrink-0 text-[#f59e0b]" />
							<span>
								Check Task {firstFlagged.task.number} first: {firstFlagged.task.title}
							</span>
						</p>
						<p className="text-foreground/85 leading-relaxed">
							{firstFlagged.result.uncertaintyReason ??
								"Part of your answer or scan was unclear — review and clarify before saving to your Learning Profile."}
						</p>
					</div>
					<Button
						type="button"
						size="xs"
						variant="outline"
						onClick={() => reviewFlaggedTask(firstFlagged.task.id)}
						className="min-h-10 lg:min-h-8 shrink-0 border-foreground/40 bg-background/80 text-foreground hover:bg-accent"
					>
						Jump to Task {firstFlagged.task.number} ↓
					</Button>
				</section>
			)}

			{/* Per-Task Breakdown (100% uniform disclosure placement & control across all tasks!) */}
			<div className="space-y-3.5">
				{taskSummaries.map(({ task, result, pts, isFullCredit }) => {
					const isClarifying = clarifyTaskId === task.id;
					const isOverriding = overrideTaskId === task.id;
					const workRef = getSubmittedWorkRef(task.id);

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
										<div className="flex items-center gap-2 text-xs text-muted-foreground">
											<span>Task {task.number}</span>
											{isFullCredit && (
												<span className="inline-flex items-center gap-1 rounded-full border border-[#22c55e]/35 bg-[#22c55e]/10 px-2 py-0.5 text-[11px] font-medium text-[#22c55e]">
													<CheckCircle2Icon className="size-3" />
													<span>Full credit</span>
												</span>
											)}
										</div>
										<h3 className="text-base font-semibold text-foreground">{task.title}</h3>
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
									{result.needsReview && (
										<div
											data-testid={`needs-review-${task.id}`}
											className="rounded-lg border border-[#f59e0b]/45 bg-[#f59e0b]/10 p-3.5 text-xs space-y-2"
										>
											<div className="flex flex-wrap items-center justify-between gap-2">
												<p className="font-semibold text-foreground flex items-center gap-1.5">
													<AlertCircleIcon className="size-4 text-[#f59e0b]" />
													<span>Please check this task</span>
												</p>
												{workRef && (
													<a
														href={workRef.href}
														target="_blank"
														rel="noopener noreferrer"
														className="inline-flex min-h-8 items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2.5 py-1 font-medium text-foreground hover:bg-accent"
													>
														<FileTextIcon className="size-3.5" />
														<span>{workRef.label}</span>
														<ExternalLinkIcon className="size-3" />
													</a>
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
												{workRef && !result.needsReview && (
													<a
														href={workRef.href}
														target="_blank"
														rel="noopener noreferrer"
														className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground"
													>
														<span>{workRef.label}</span>
														<ExternalLinkIcon className="size-3" />
													</a>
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
													setOverridePoints(String(pts));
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
												Clarify unclear handwriting, attach a clearer crop, or explain your alternative method:
											</p>
											<textarea
												id={`clarify-textarea-${task.id}`}
												rows={2}
												value={clarifyNote}
												onChange={(e) => setClarifyNote(e.target.value)}
												placeholder="e.g. Line 3 reads '-2x + 5', and I tested absolute convergence below..."
												className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
											/>
											<div className="flex flex-wrap items-center justify-between gap-2">
												<div className="flex flex-wrap items-center gap-2">
													<input
														ref={clarifyFileRef}
														type="file"
														accept="image/*,.pdf"
														onChange={(e) => void handleClarifyPhotoPick(e.target.files?.[0])}
														className="hidden"
													/>
													<button
														type="button"
														disabled={uploadingClarifyPhoto}
														onClick={() => clarifyFileRef.current?.click()}
														className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
													>
														<CameraIcon className="size-3.5" />
														<span>
															{uploadingClarifyPhoto ? "Uploading…" : "Attach clearer photo (optional)"}
														</span>
													</button>
													{clarifyUpload && (
														<span className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-xs text-foreground">
															<span className="max-w-36 truncate">{clarifyUpload.name}</span>
															<button
																type="button"
																aria-label="Remove attached photo"
																onClick={() => setClarifyUpload(null)}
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
														disabled={busy !== null || !clarifyNote.trim()}
														onClick={() => void submitClarify(task.id)}
														className="min-h-9 lg:min-h-8"
													>
														{busy === `clarify:${task.id}` ? "Re-checking…" : "Ask AI to Re-check"}
													</Button>
													<Button
														type="button"
														size="sm"
														variant="outline"
														onClick={() => {
															setClarifyTaskId(null);
															setClarifyUpload(null);
														}}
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
											<div className="flex flex-wrap items-center gap-2.5">
												<label className="flex items-center gap-2">
													<span className="font-medium text-foreground">Points (0–{task.maxPoints}):</span>
													<input
														type="number"
														step="0.5"
														min={0}
														max={task.maxPoints}
														value={overridePoints}
														onChange={(e) => setOverridePoints(e.target.value)}
														className="w-20 rounded-md border border-border bg-card px-2.5 py-1.5 font-mono text-xs text-foreground"
													/>
												</label>
												<input
													type="text"
													value={overrideNote}
													onChange={(e) => setOverrideNote(e.target.value)}
													placeholder="Short note (optional)…"
													className="flex-1 min-w-44 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs text-foreground"
												/>
											</div>
											<div className="flex gap-2">
												<Button
													type="button"
													size="sm"
													disabled={busy !== null}
													onClick={() => void submitOverride(task.id)}
													className="min-h-9 lg:min-h-8"
												>
													Save Points
												</Button>
												<Button
													type="button"
													size="sm"
													variant="outline"
													onClick={() => setOverrideTaskId(null)}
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
								{grading.needsReviewCount} task{grading.needsReviewCount === 1 ? "" : "s"} still{" "}
								{grading.needsReviewCount === 1 ? "has" : "have"} a grader question. Save provisional result anyway?
							</p>
							<div className="flex items-center gap-2">
								<Button
									type="button"
									size="xs"
									disabled={busy !== null}
									onClick={() => void commitToMemory()}
								>
									{busy === "commit" ? "Saving…" : "Yes, Save Anyway"}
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
								{committed
									? "Saved to your Learning Profile"
									: firstFlagged
										? `Check Task ${firstFlagged.task.number} before saving`
										: "Ready to update your Learning Profile?"}
							</h3>
							<p className="text-xs text-muted-foreground">
								{committed
									? `Recorded on ${formatShortDate(grading.committedToMemoryAt!)}. Your topic mastery and weak spots are up to date.`
									: firstFlagged
										? `Updates ${distinctTopicCount} topic${distinctTopicCount === 1 ? "" : "s"} in your Learning Profile (Task ${firstFlagged.task.number}'s score is still provisional — clarify or adjust first if needed).`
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
							{committed ? (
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
										<span className="max-sm:hidden">Save Provisional Results to Learning Profile</span>
										<span className="sm:hidden">Save Provisional Results</span>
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
