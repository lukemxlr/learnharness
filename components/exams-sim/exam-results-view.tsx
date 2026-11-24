"use client";

/**
 * M5 Practice Exam Results Review & Explicit Learner-Confirmed Commit to Learning Profile.
 *
 * Shows provisional score, error split, per-task Recognized Work snippet for handwritten PDFs,
 * Needs Review callouts with Clarify & Re-grade / Adjust Score, collapsible rubric & model solution,
 * and an explicit button to save verified results to the Learning Profile.
 */

import { useState } from "react";
import Link from "next/link";
import { AlertCircleIcon, CheckCircle2Icon, SparklesIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { effectiveTaskPoints, type CriterionGradeResult, type MockExamSimulation } from "@/src/core";
import { MarkdownMathView } from "./markdown-math-view";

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
	const grading = simulation.grading;
	const [clarifyTaskId, setClarifyTaskId] = useState<string | null>(null);
	const [clarifyNote, setClarifyNote] = useState("");
	const [overrideTaskId, setOverrideTaskId] = useState<string | null>(null);
	const [overridePoints, setOverridePoints] = useState<string>("");
	const [overrideNote, setOverrideNote] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const [banner, setBanner] = useState<string | null>(null);

	if (!grading) return null;

	const pct = Math.round(grading.provisionalRatio * 100);
	const committed = Boolean(grading.committedToMemoryAt);

	async function submitClarify(taskId: string) {
		if (!clarifyNote.trim()) return;
		setBusy(`clarify:${taskId}`);
		setBanner(null);
		try {
			const res = await fetch(`/api/exams/simulations/${encodeURIComponent(simulation.id)}/submit`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ action: "clarify", taskId, note: clarifyNote.trim() }),
			});
			const data = (await res.json().catch(() => ({}))) as { simulation?: MockExamSimulation; error?: string };
			if (!res.ok || !data.simulation) {
				setBanner(data.error ?? "Could not re-check this task.");
				return;
			}
			onUpdated(data.simulation);
			setClarifyTaskId(null);
			setClarifyNote("");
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
			setBanner(committed ? "Score updated and synced to your Learning Profile." : "Score updated.");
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
			setBanner("Verified exam results saved to your Learning Profile!");
		} finally {
			setBusy(null);
		}
	}

	return (
		<div className="space-y-6" data-testid="exam-results-view">
			{banner && (
				<div role="status" className="rounded-lg border border-border bg-card px-4 py-2.5 text-sm text-foreground">
					{banner}
				</div>
			)}

			{/* Provisional Summary Card */}
			<section className="rounded-xl border border-border bg-card p-5 space-y-3">
				<div className="flex flex-wrap items-center justify-between gap-4">
					<div>
						<p className="text-xs uppercase tracking-wider text-muted-foreground">Provisional Exam Result</p>
						<h2 className="mt-1 text-3xl font-semibold tabular-nums">
							{grading.totalAwardedPoints} / {grading.totalMaxPoints} pts
							<span className="ml-2 text-lg font-normal text-muted-foreground">({pct}%)</span>
						</h2>
					</div>
					{grading.needsReviewCount > 0 && (
						<div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground">
							<AlertCircleIcon className="size-4 shrink-0" style={{ color: "var(--lh-warning)" }} />
							<span>
								{grading.needsReviewCount} task{grading.needsReviewCount === 1 ? "" : "s"} flagged for your review
							</span>
						</div>
					)}
				</div>
				<MarkdownMathView content={grading.overallFeedback} className="text-sm text-muted-foreground" />
			</section>

			{/* Per-Task Rubric Breakdown */}
			<div className="space-y-4">
				{simulation.tasks.map((task) => {
					const result = grading.taskResults.find((r) => r.taskId === task.id);
					if (!result) return null;
					const pts = effectiveTaskPoints(result);
					const isClarifying = clarifyTaskId === task.id;
					const isOverriding = overrideTaskId === task.id;

					return (
						<section key={task.id} className="rounded-xl border border-border/70 bg-card p-5 space-y-3">
							<div className="flex flex-wrap items-start justify-between gap-3">
								<div className="min-w-0 flex-1">
									<p className="text-xs text-muted-foreground">Task {task.number}</p>
									<h3 className="text-base font-medium text-foreground">{task.title}</h3>
								</div>
								<div className="flex items-center gap-2">
									<span className="rounded-full border border-border bg-background px-3 py-0.5 text-sm font-semibold tabular-nums">
										{pts} / {task.maxPoints} pts
									</span>
									{typeof result.overridePoints === "number" && (
										<span className="text-xs text-muted-foreground">(adjusted)</span>
									)}
								</div>
							</div>

							{result.needsReview && (
								<div
									data-testid={`needs-review-${task.id}`}
									className="rounded-lg border border-border bg-background/80 p-3 text-xs space-y-1"
								>
									<p className="font-medium text-foreground flex items-center gap-1.5">
										<AlertCircleIcon className="size-3.5" style={{ color: "var(--lh-warning)" }} />
										Please check this task
									</p>
									<p className="text-muted-foreground">
										{result.uncertaintyReason ?? "Part of your answer or handwriting was unclear — clarify below to re-check."}
									</p>
								</div>
							)}

							<MarkdownMathView content={result.summaryFeedback} className="text-sm text-muted-foreground" />

							{/* Handwritten Recognized Work Snippet */}
							{result.recognizedWork && (
								<div
									data-testid={`recognized-work-${task.id}`}
									className="rounded-lg border border-border/60 bg-background/60 p-3 text-xs space-y-1"
								>
									<p className="font-medium text-foreground">Recognized Work (from your handwriting / upload)</p>
									<MarkdownMathView content={result.recognizedWork} className="text-muted-foreground" />
								</div>
							)}

							{/* Action Buttons for Clarify & Override */}
							<div className="flex flex-wrap items-center gap-2 pt-1">
								<Button
									type="button"
									size="xs"
									variant="outline"
									onClick={() => {
										setClarifyTaskId(isClarifying ? null : task.id);
										setOverrideTaskId(null);
									}}
									className="gap-1"
								>
									<SparklesIcon className="size-3" />
									<span>Clarify &amp; Re-grade</span>
								</Button>
								<Button
									type="button"
									size="xs"
									variant="outline"
									onClick={() => {
										setOverrideTaskId(isOverriding ? null : task.id);
										setOverridePoints(String(pts));
										setClarifyTaskId(null);
									}}
								>
									Adjust Score
								</Button>
							</div>

							{isClarifying && (
								<div className="space-y-2 rounded-lg border border-border bg-background p-3 text-xs">
									<p className="font-medium text-foreground">
										Clarify illegible handwriting or explain your alternative method:
									</p>
									<textarea
										rows={2}
										value={clarifyNote}
										onChange={(e) => setClarifyNote(e.target.value)}
										placeholder="e.g. Line 3 reads '-2x + 5', and I used integration by substitution..."
										className="w-full rounded border border-border bg-card px-2.5 py-1.5 text-xs text-foreground"
									/>
									<div className="flex gap-2">
										<Button
											type="button"
											size="xs"
											disabled={busy !== null || !clarifyNote.trim()}
											onClick={() => void submitClarify(task.id)}
										>
											{busy === `clarify:${task.id}` ? "Re-checking…" : "Re-check Task"}
										</Button>
										<Button type="button" size="xs" variant="outline" onClick={() => setClarifyTaskId(null)}>
											Cancel
										</Button>
									</div>
								</div>
							)}

							{isOverriding && (
								<div className="space-y-2 rounded-lg border border-border bg-background p-3 text-xs">
									<div className="flex flex-wrap items-center gap-2">
										<label className="flex items-center gap-2">
											<span>Points (0–{task.maxPoints}):</span>
											<input
												type="number"
												step="0.5"
												min={0}
												max={task.maxPoints}
												value={overridePoints}
												onChange={(e) => setOverridePoints(e.target.value)}
												className="w-20 rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
											/>
										</label>
										<input
											type="text"
											value={overrideNote}
											onChange={(e) => setOverrideNote(e.target.value)}
											placeholder="Short reason (optional)…"
											className="flex-1 min-w-40 rounded border border-border bg-card px-2 py-1 text-xs text-foreground"
										/>
									</div>
									<div className="flex gap-2">
										<Button
											type="button"
											size="xs"
											disabled={busy !== null}
											onClick={() => void submitOverride(task.id)}
										>
											Save Score
										</Button>
										<Button type="button" size="xs" variant="outline" onClick={() => setOverrideTaskId(null)}>
											Cancel
										</Button>
									</div>
								</div>
							)}

							{/* Collapsible Rubric Criteria & Model Solution */}
							<details className="rounded-lg border border-border/50 bg-background/40 p-3 text-xs text-muted-foreground">
								<summary className="cursor-pointer font-medium text-foreground">
									Show rubric breakdown &amp; model solution
								</summary>
								<div className="mt-3 space-y-3">
									<div className="space-y-2">
										{result.criteria.map((c) => (
											<div key={c.criterionId} className="rounded border border-border/50 bg-card px-3 py-2 space-y-1">
												<div className="flex items-start justify-between gap-2">
													<MarkdownMathView content={c.description} className="font-medium text-foreground" />
													<span className="shrink-0 tabular-nums">
														{c.awardedPoints}/{c.maxPoints} · {CRITERION_STATUS_LABELS[c.status]}
													</span>
												</div>
												<MarkdownMathView content={c.feedback} />
											</div>
										))}
									</div>

									<div className="flex flex-wrap gap-3 text-[11px]">
										<span>Conceptual: -{result.errorSplit.conceptual}</span>
										<span>Execution: -{result.errorSplit.execution}</span>
										<span>Careless: -{result.errorSplit.careless}</span>
										<span>Omitted: -{result.errorSplit.omitted}</span>
									</div>

									{task.modelSolution && (
										<div className="space-y-1 border-t border-border/50 pt-2">
											<p className="font-medium text-foreground">Model Solution</p>
											<MarkdownMathView content={task.modelSolution} className="text-foreground/90" />
										</div>
									)}
								</div>
							</details>
						</section>
					);
				})}
			</div>

			{/* Explicit Learner-Confirmed Commit to Learning Profile */}
			<section className="rounded-xl border border-border bg-card p-5 flex flex-wrap items-center justify-between gap-4">
				<div className="space-y-1">
					<h3 className="text-base font-medium">
						{committed ? "Saved to Learning Profile" : "Save Verified Results to Learning Profile"}
					</h3>
					<p className="text-xs text-muted-foreground">
						{committed
							? `Recorded on ${new Date(grading.committedToMemoryAt!).toLocaleDateString()}. Your topic progress and weak spots have been updated.`
							: "Review any flagged tasks above first. Nothing is written to your Learning Profile until you confirm here."}
					</p>
				</div>
				<div className="flex items-center gap-2">
					{committed ? (
						<Button asChild size="sm" variant="outline" className="gap-1.5">
							<Link href="/memory">
								<CheckCircle2Icon className="size-4" style={{ color: "var(--lh-success)" }} />
								<span>View Learning Profile</span>
							</Link>
						</Button>
					) : (
						<Button
							type="button"
							size="sm"
							disabled={busy !== null}
							onClick={() => void commitToMemory()}
							className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11"
						>
							{busy === "commit" ? "Saving…" : "Confirm & Save to Learning Profile"}
						</Button>
					)}
				</div>
			</section>
		</div>
	);
}
