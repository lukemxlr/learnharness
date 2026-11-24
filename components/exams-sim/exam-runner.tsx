"use client";

/**
 * M5 Distraction-Free Practice Exam Runner (/exams/sim/[simId]).
 *
 * Features:
 * - AI Hints Locked mode (zero tutoring hints until submission)
 * - Optional toggleable timer + server autosave surviving page reload
 * - Free task navigation + Flag for review
 * - Markdown/LaTeX answer box + inline quick Sketchpad (Canvas → PNG upload) + image attach
 * - GoodNotes PDF Export & Re-upload Workflow tab
 * - Seamless transition to ExamResultsView after grading
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
	ArrowLeftIcon,
	ClockIcon,
	FileTextIcon,
	FlagIcon,
	ImagePlusIcon,
	LockIcon,
	PenToolIcon,
	SendIcon,
} from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { uploadAttachmentFile } from "@/components/attachment-staging";
import type { ExamTaskDraftAnswer, MockExamSimulation } from "@/src/core";
import { GoodNotesPanel } from "./goodnotes-panel";
import { ExamResultsView } from "./exam-results-view";
import { cn } from "@/lib/utils";

function formatClock(totalSeconds: number): string {
	const s = Math.max(0, Math.floor(totalSeconds));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const sec = s % 60;
	const pad = (n: number) => String(n).padStart(2, "0");
	return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

export function ExamRunner({ initialSimulation }: { initialSimulation: MockExamSimulation }) {
	const [sim, setSim] = useState<MockExamSimulation>(initialSimulation);
	const [mode, setMode] = useState<"digital" | "goodnotes">("digital");
	const [activeTaskIndex, setActiveTaskIndex] = useState(0);
	const [elapsedSeconds, setElapsedSeconds] = useState(initialSimulation.elapsedSeconds || 0);
	const [timerRunning, setTimerRunning] = useState(
		initialSimulation.status === "in_progress" && initialSimulation.durationMinutes !== null,
	);
	const [saveState, setSaveState] = useState<"saved" | "saving" | "unsaved">("saved");
	const [submitting, setSubmitting] = useState(false);
	const [confirmSubmit, setConfirmSubmit] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [sketchOpen, setSketchOpen] = useState(false);

	const fileInputRef = useRef<HTMLInputElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const drawingRef = useRef(false);
	const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const latestAnswersRef = useRef(sim.answers);
	latestAnswersRef.current = sim.answers;
	const latestElapsedRef = useRef(elapsedSeconds);
	latestElapsedRef.current = elapsedSeconds;

	const isGraded = sim.status === "graded" && Boolean(sim.grading);
	const activeTask = sim.tasks[activeTaskIndex] ?? sim.tasks[0];

	// Optional countdown / elapsed timer
	useEffect(() => {
		if (!timerRunning || isGraded) return;
		const id = setInterval(() => {
			setElapsedSeconds((prev) => prev + 1);
		}, 1000);
		return () => clearInterval(id);
	}, [timerRunning, isGraded]);

	const flushAutosave = useCallback(
		async (answersOverride?: Record<string, ExamTaskDraftAnswer>) => {
			if (sim.status === "submitted" || sim.status === "graded") return;
			setSaveState("saving");
			try {
				const res = await fetch(`/api/exams/simulations/${encodeURIComponent(sim.id)}/draft`, {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						answers: answersOverride ?? latestAnswersRef.current,
						elapsedSeconds: latestElapsedRef.current,
					}),
				});
				if (res.ok) setSaveState("saved");
			} catch {
				setSaveState("unsaved");
			}
		},
		[sim.id, sim.status],
	);

	const scheduleAutosave = useCallback(
		(nextAnswers: Record<string, ExamTaskDraftAnswer>) => {
			setSaveState("unsaved");
			if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
			autosaveTimerRef.current = setTimeout(() => {
				void flushAutosave(nextAnswers);
			}, 900);
		},
		[flushAutosave],
	);

	useEffect(() => {
		return () => {
			if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
		};
	}, []);

	function updateTaskAnswer(taskId: string, patch: Partial<ExamTaskDraftAnswer>) {
		const prev = sim.answers[taskId] ?? {
			taskId,
			text: "",
			attachmentIds: [],
			flagged: false,
			updatedAt: new Date().toISOString(),
		};
		const nextAnswers: Record<string, ExamTaskDraftAnswer> = {
			...sim.answers,
			[taskId]: { ...prev, ...patch, updatedAt: new Date().toISOString() },
		};
		setSim((cur) => ({ ...cur, answers: nextAnswers }));
		scheduleAutosave(nextAnswers);
	}

	async function attachFilesToTask(taskId: string, files: FileList | null) {
		if (!files || files.length === 0) return;
		setError(null);
		try {
			const ids: string[] = [];
			for (const f of Array.from(files)) {
				const uploaded = await uploadAttachmentFile(f);
				ids.push(uploaded.id);
			}
			const existing = sim.answers[taskId]?.attachmentIds ?? [];
			updateTaskAnswer(taskId, { attachmentIds: [...existing, ...ids] });
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not upload attachment.");
		} finally {
			if (fileInputRef.current) fileInputRef.current.value = "";
		}
	}

	// Quick HTML5 Canvas sketchpad handlers
	function clearCanvas() {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const ctx = canvas.getContext("2d");
		if (!ctx) return;
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
	}

	useEffect(() => {
		if (sketchOpen) clearCanvas();
	}, [sketchOpen]);

	function pointerPos(e: React.PointerEvent<HTMLCanvasElement>) {
		const rect = e.currentTarget.getBoundingClientRect();
		const scaleX = e.currentTarget.width / rect.width;
		const scaleY = e.currentTarget.height / rect.height;
		return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
	}

	async function saveSketchToTask() {
		if (!activeTask || !canvasRef.current) return;
		const blob = await new Promise<Blob | null>((resolve) => canvasRef.current?.toBlob(resolve, "image/png"));
		if (!blob) return;
		const file = new File([blob], `task-${activeTask.number}-sketch.png`, { type: "image/png" });
		const uploaded = await uploadAttachmentFile(file);
		const existing = sim.answers[activeTask.id]?.attachmentIds ?? [];
		updateTaskAnswer(activeTask.id, { attachmentIds: [...existing, uploaded.id] });
		setSketchOpen(false);
	}

	async function handleSubmitAndGrade() {
		setSubmitting(true);
		setError(null);
		setConfirmSubmit(false);
		try {
			await flushAutosave();
			const res = await fetch(`/api/exams/simulations/${encodeURIComponent(sim.id)}/submit`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({}),
			});
			const data = (await res.json().catch(() => ({}))) as { simulation?: MockExamSimulation; error?: string };
			if (!res.ok || !data.simulation) {
				setError(
					data.error ??
						"Could not grade this exam yet. Check that your Exam Grader model is configured in Settings.",
				);
				return;
			}
			setTimerRunning(false);
			setSim(data.simulation);
		} finally {
			setSubmitting(false);
		}
	}

	const remainingSeconds =
		sim.durationMinutes !== null ? Math.max(0, sim.durationMinutes * 60 - elapsedSeconds) : null;

	return (
		<div className="flex h-dvh flex-col bg-background text-foreground">
			<TopBar>
				<Link
					href={sim.goalId ? `/exams/${sim.goalId}` : "/exams"}
					aria-label="Back to Exams"
					className="flex size-10 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<ArrowLeftIcon className="size-4" />
				</Link>
				<h1 className="font-title text-2xl sm:text-3xl tracking-tight truncate">{sim.title}</h1>
				<div className="flex-1" aria-hidden="true" />
				{!isGraded && (
					<div className="flex items-center gap-2">
						<span
							data-testid="exam-hints-locked"
							className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground"
						>
							<LockIcon className="size-3 shrink-0" />
							<span>AI Hints Locked</span>
						</span>
						{remainingSeconds !== null && (
							<button
								type="button"
								onClick={() => setTimerRunning((v) => !v)}
								title={timerRunning ? "Pause timer" : "Resume timer"}
								className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 font-mono text-xs tabular-nums text-foreground"
							>
								<ClockIcon className="size-3.5 text-muted-foreground" />
								<span>{formatClock(remainingSeconds)}</span>
							</button>
						)}
						<span className="text-xs text-muted-foreground max-md:hidden">
							{saveState === "saving" ? "Saving…" : saveState === "unsaved" ? "Unsaved" : "Saved"}
						</span>
						<Button
							type="button"
							size="sm"
							disabled={submitting}
							onClick={() => setConfirmSubmit(true)}
							className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
						>
							<SendIcon className="size-3.5" />
							<span>{submitting ? "Grading…" : "Submit"}</span>
						</Button>
					</div>
				)}
			</TopBar>

			<main className="flex-1 overflow-y-auto px-6 py-6 max-sm:px-4">
				<div className="mx-auto max-w-5xl space-y-5">
					{error && (
						<p role="alert" className="rounded-lg border border-destructive/40 bg-card px-4 py-3 text-sm text-destructive">
							{error}
						</p>
					)}

					{confirmSubmit && !isGraded && (
						<div className="rounded-xl border border-border bg-card p-4 flex flex-wrap items-center justify-between gap-3">
							<div className="space-y-0.5">
								<p className="text-sm font-medium text-foreground">Submit Practice Exam for Grading?</p>
								<p className="text-xs text-muted-foreground">
									Your answers will be locked and evaluated step-by-step against the hidden grading rubric.
								</p>
							</div>
							<div className="flex items-center gap-2">
								<Button type="button" size="sm" onClick={() => void handleSubmitAndGrade()}>
									Yes, Submit &amp; Grade
								</Button>
								<Button type="button" size="sm" variant="outline" onClick={() => setConfirmSubmit(false)}>
									Keep Working
								</Button>
							</div>
						</div>
					)}

					{isGraded ? (
						<ExamResultsView simulation={sim} onUpdated={(next) => setSim(next)} />
					) : (
						<>
							{/* Mode Switcher: On-Screen vs GoodNotes PDF */}
							<div className="flex flex-wrap items-center justify-between gap-3">
								<div className="inline-flex rounded-lg border border-border bg-card p-0.5">
									<button
										type="button"
										onClick={() => setMode("digital")}
										className={cn(
											"min-h-10 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 rounded-md px-3 py-1 text-xs font-medium transition-colors",
											mode === "digital" ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
										)}
									>
										Solve on Screen
									</button>
									<button
										type="button"
										onClick={() => setMode("goodnotes")}
										className={cn(
											"min-h-10 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors",
											mode === "goodnotes" ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
										)}
									>
										<FileTextIcon className="size-3.5" />
										<span>GoodNotes PDF Workflow</span>
									</button>
								</div>

								{sim.permittedAids.length > 0 && (
									<p className="text-xs text-muted-foreground">
										Allowed aids: {sim.permittedAids.join(", ")}
									</p>
								)}
							</div>

							{mode === "goodnotes" ? (
								<GoodNotesPanel simulation={sim} onUpdated={(next) => setSim(next)} />
							) : (
								<div className="grid grid-cols-1 gap-5 lg:grid-cols-[15rem_1fr]">
									{/* Task Navigator */}
									<nav aria-label="Exam tasks" className="space-y-1.5">
										<p className="text-xs uppercase tracking-wider text-muted-foreground px-1">
											Tasks ({sim.tasks.length})
										</p>
										<div className="flex flex-row lg:flex-col gap-1.5 overflow-x-auto pb-1">
											{sim.tasks.map((task, idx) => {
												const ans = sim.answers[task.id];
												const hasWork =
													Boolean(ans?.text.trim()) || (ans?.attachmentIds.length ?? 0) > 0;
												const flagged = Boolean(ans?.flagged);
												return (
													<button
														key={task.id}
														type="button"
														onClick={() => setActiveTaskIndex(idx)}
														className={cn(
															"flex min-h-11 shrink-0 items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors",
															idx === activeTaskIndex
																? "border-foreground bg-accent text-foreground"
																: "border-border/70 bg-card text-muted-foreground hover:text-foreground",
														)}
													>
														<span className="truncate font-medium">
															{task.number}. {task.title}
														</span>
														<span className="flex items-center gap-1 shrink-0">
															{flagged && <FlagIcon className="size-3" style={{ color: "var(--lh-warning)" }} />}
															{hasWork && (
																<span
																	className="size-2 rounded-full"
																	style={{ backgroundColor: "var(--lh-success)" }}
																/>
															)}
														</span>
													</button>
												);
											})}
										</div>
									</nav>

									{/* Active Task Workspace */}
									{activeTask && (
										<section className="rounded-xl border border-border/70 bg-card p-5 space-y-4">
											<div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 pb-3">
												<div>
													<p className="text-xs text-muted-foreground">
														Task {activeTask.number} of {sim.tasks.length} · ~{activeTask.estimatedMinutes} min
													</p>
													<h2 className="text-lg font-medium text-foreground">{activeTask.title}</h2>
												</div>
												<div className="flex items-center gap-2">
													<span className="rounded-full border border-border px-2.5 py-0.5 text-xs font-medium">
														{activeTask.maxPoints} pts
													</span>
													<Button
														type="button"
														size="xs"
														variant="outline"
														onClick={() =>
															updateTaskAnswer(activeTask.id, {
																flagged: !sim.answers[activeTask.id]?.flagged,
															})
														}
														className="gap-1"
													>
														<FlagIcon className="size-3" />
														<span>{sim.answers[activeTask.id]?.flagged ? "Flagged" : "Flag"}</span>
													</Button>
												</div>
											</div>

											<div className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
												{activeTask.prompt}
											</div>

											<div className="space-y-2">
												<label className="block text-xs text-muted-foreground" htmlFor="exam-answer-textarea">
													Your Answer (Markdown &amp; LaTeX supported — autosaves automatically)
												</label>
												<textarea
													id="exam-answer-textarea"
													data-testid="exam-answer-textarea"
													rows={9}
													value={sim.answers[activeTask.id]?.text ?? ""}
													onChange={(e) => updateTaskAnswer(activeTask.id, { text: e.target.value })}
													placeholder="Write out your solution steps clearly…"
													className="w-full rounded-lg border border-border bg-background p-3 text-sm text-foreground font-prose"
												/>
											</div>

											<div className="flex flex-wrap items-center gap-2">
												<input
													ref={fileInputRef}
													type="file"
													multiple
													accept="image/*,.pdf"
													onChange={(e) => void attachFilesToTask(activeTask.id, e.target.files)}
													className="hidden"
												/>
												<Button
													type="button"
													size="xs"
													variant="outline"
													onClick={() => fileInputRef.current?.click()}
													className="gap-1.5"
												>
													<ImagePlusIcon className="size-3.5" />
													<span>Attach Photo / Scan</span>
												</Button>
												<Button
													type="button"
													size="xs"
													variant="outline"
													onClick={() => setSketchOpen((v) => !v)}
													className="gap-1.5"
												>
													<PenToolIcon className="size-3.5" />
													<span>{sketchOpen ? "Close Sketchpad" : "Quick Sketchpad"}</span>
												</Button>
												{(sim.answers[activeTask.id]?.attachmentIds.length ?? 0) > 0 && (
													<span className="text-xs text-muted-foreground">
														{sim.answers[activeTask.id]!.attachmentIds.length} attachment
														{sim.answers[activeTask.id]!.attachmentIds.length === 1 ? "" : "s"} attached
													</span>
												)}
											</div>

											{sketchOpen && (
												<div className="space-y-2 rounded-lg border border-border bg-background p-3">
													<p className="text-xs text-muted-foreground">
														Draw a diagram or formula below (works with Apple Pencil, touch, or mouse):
													</p>
													<canvas
														ref={canvasRef}
														width={720}
														height={300}
														onPointerDown={(e) => {
															drawingRef.current = true;
															const ctx = canvasRef.current?.getContext("2d");
															if (!ctx) return;
															const { x, y } = pointerPos(e);
															ctx.strokeStyle = "#111827";
															ctx.lineWidth = 2.5;
															ctx.lineCap = "round";
															ctx.beginPath();
															ctx.moveTo(x, y);
														}}
														onPointerMove={(e) => {
															if (!drawingRef.current) return;
															const ctx = canvasRef.current?.getContext("2d");
															if (!ctx) return;
															const { x, y } = pointerPos(e);
															ctx.lineTo(x, y);
															ctx.stroke();
														}}
														onPointerUp={() => {
															drawingRef.current = false;
														}}
														onPointerLeave={() => {
															drawingRef.current = false;
														}}
														className="w-full h-48 touch-none rounded border border-border bg-white cursor-crosshair"
													/>
													<div className="flex gap-2">
														<Button type="button" size="xs" onClick={() => void saveSketchToTask()}>
															Attach Sketch
														</Button>
														<Button type="button" size="xs" variant="outline" onClick={clearCanvas}>
															Clear
														</Button>
													</div>
												</div>
											)}

											<div className="flex items-center justify-between border-t border-border/60 pt-3">
												<Button
													type="button"
													size="sm"
													variant="outline"
													disabled={activeTaskIndex === 0}
													onClick={() => setActiveTaskIndex((i) => Math.max(0, i - 1))}
												>
													Previous Task
												</Button>
												{activeTaskIndex < sim.tasks.length - 1 ? (
													<Button
														type="button"
														size="sm"
														onClick={() => setActiveTaskIndex((i) => Math.min(sim.tasks.length - 1, i + 1))}
													>
														Next Task
													</Button>
												) : (
													<Button type="button" size="sm" onClick={() => setConfirmSubmit(true)}>
														Review &amp; Submit Exam
													</Button>
												)}
											</div>
										</section>
									)}
								</div>
							)}
						</>
					)}
				</div>
			</main>
		</div>
	);
}
