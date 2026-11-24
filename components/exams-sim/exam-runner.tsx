"use client";

/**
 * M5 Distraction-Free Practice Exam Runner (/exams/sim/[simId]).
 *
 * Features:
 * - AI Hints Locked mode (zero tutoring hints until submission)
 * - Optional toggleable + hideable timer with calm time-up banner
 * - Race-free server autosave + pagehide/visibilitychange keepalive flush + timer persistence
 * - KaTeX + Markdown rendering for task prompts and live Write/Preview answer tabs
 * - Attached photo/scan thumbnail strip with remove button
 * - HiDPI Quick Sketchpad with Pen/Eraser, Undo stroke history, and Apple Pencil palm rejection
 * - GoodNotes PDF Export & Re-upload Workflow tab
 * - Seamless transition to ExamResultsView after grading
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
	ArrowLeftIcon,
	ClockIcon,
	EraserIcon,
	EyeIcon,
	EyeOffIcon,
	FileTextIcon,
	FlagIcon,
	ImagePlusIcon,
	LockIcon,
	PenToolIcon,
	SendIcon,
	Undo2Icon,
	XIcon,
} from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { uploadAttachmentFile } from "@/components/attachment-staging";
import type { ExamTaskDraftAnswer, MockExamSimulation } from "@/src/core";
import { GoodNotesPanel } from "./goodnotes-panel";
import { ExamResultsView } from "./exam-results-view";
import { MarkdownMathView } from "./markdown-math-view";
import { cn } from "@/lib/utils";

interface SketchStroke {
	tool: "pen" | "eraser";
	points: Array<{ x: number; y: number }>;
}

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
	const [answerTab, setAnswerTab] = useState<"write" | "preview">("write");
	const [elapsedSeconds, setElapsedSeconds] = useState(initialSimulation.elapsedSeconds || 0);
	const [timerHidden, setTimerHidden] = useState(false);
	const [timerRunning, setTimerRunning] = useState(
		initialSimulation.status === "in_progress" &&
			initialSimulation.durationMinutes !== null &&
			(initialSimulation.elapsedSeconds || 0) < initialSimulation.durationMinutes * 60,
	);
	const [saveState, setSaveState] = useState<"saved" | "saving" | "unsaved">("saved");
	const [submitting, setSubmitting] = useState(false);
	const [confirmSubmit, setConfirmSubmit] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [sketchOpen, setSketchOpen] = useState(false);
	const [sketchTool, setSketchTool] = useState<"pen" | "eraser">("pen");
	const [pencilOnly, setPencilOnly] = useState(false);
	const [strokeCount, setStrokeCount] = useState(0);
	const [savingSketch, setSavingSketch] = useState(false);

	const fileInputRef = useRef<HTMLInputElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const drawingRef = useRef(false);
	const strokesRef = useRef<SketchStroke[]>([]);
	const activeStrokeRef = useRef<SketchStroke | null>(null);
	const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const dirtyRef = useRef(false);
	const lastPersistedElapsedRef = useRef(initialSimulation.elapsedSeconds || 0);
	const latestAnswersRef = useRef(sim.answers);
	const latestElapsedRef = useRef(elapsedSeconds);
	latestElapsedRef.current = elapsedSeconds;
	const latestStatusRef = useRef(sim.status);
	latestStatusRef.current = sim.status;

	const isGraded = sim.status === "graded" && Boolean(sim.grading);
	const activeTask = sim.tasks[activeTaskIndex] ?? sim.tasks[0];
	const durationSeconds = sim.durationMinutes !== null ? sim.durationMinutes * 60 : null;
	const remainingSeconds = durationSeconds !== null ? Math.max(0, durationSeconds - elapsedSeconds) : null;
	const timeIsUp = !isGraded && durationSeconds !== null && remainingSeconds === 0;

	// Reset preview tab when switching tasks
	useEffect(() => {
		setAnswerTab("write");
	}, [activeTaskIndex]);

	// Optional countdown / elapsed timer — stops cleanly at 0 without discarding user work
	useEffect(() => {
		if (!timerRunning || isGraded) return;
		const id = setInterval(() => {
			setElapsedSeconds((prev) => {
				const next = prev + 1;
				if (durationSeconds !== null && next >= durationSeconds) {
					setTimerRunning(false);
					return durationSeconds;
				}
				return next;
			});
		}, 1000);
		return () => clearInterval(id);
	}, [timerRunning, isGraded, durationSeconds]);

	const flushAutosave = useCallback(
		async (answersOverride?: Record<string, ExamTaskDraftAnswer>, keepalive = false) => {
			if (latestStatusRef.current === "submitted" || latestStatusRef.current === "graded") return;
			const answersToSave = answersOverride ?? latestAnswersRef.current;
			const elapsedToSave = latestElapsedRef.current;
			if (!keepalive) setSaveState("saving");
			try {
				const res = await fetch(`/api/exams/simulations/${encodeURIComponent(sim.id)}/draft`, {
					method: "PUT",
					headers: { "content-type": "application/json" },
					keepalive,
					body: JSON.stringify({
						answers: answersToSave,
						elapsedSeconds: elapsedToSave,
					}),
				});
				if (res.ok) {
					dirtyRef.current = false;
					lastPersistedElapsedRef.current = elapsedToSave;
					if (!keepalive) setSaveState("saved");
				} else if (!keepalive) {
					setSaveState("unsaved");
				}
			} catch {
				if (!keepalive) setSaveState("unsaved");
			}
		},
		[sim.id],
	);

	const scheduleAutosave = useCallback(() => {
		dirtyRef.current = true;
		setSaveState("unsaved");
		if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
		autosaveTimerRef.current = setTimeout(() => {
			void flushAutosave();
		}, 700);
	}, [flushAutosave]);

	// Periodically persist elapsed timer progress (every 15s while running)
	useEffect(() => {
		if (isGraded || !timerRunning) return;
		if (elapsedSeconds - lastPersistedElapsedRef.current >= 15) {
			void flushAutosave();
		}
	}, [elapsedSeconds, isGraded, timerRunning, flushAutosave]);

	// Safari / iPadOS resilient autosave flush on pagehide & tab backgrounding
	useEffect(() => {
		const flushIfNeeded = () => {
			if (latestStatusRef.current === "submitted" || latestStatusRef.current === "graded") return;
			const elapsedDelta = Math.abs(latestElapsedRef.current - lastPersistedElapsedRef.current);
			if (!dirtyRef.current && elapsedDelta < 2) return;
			if (autosaveTimerRef.current) {
				clearTimeout(autosaveTimerRef.current);
				autosaveTimerRef.current = null;
			}
			void flushAutosave(latestAnswersRef.current, true);
		};
		const onVisibility = () => {
			if (document.visibilityState === "hidden") flushIfNeeded();
		};
		window.addEventListener("pagehide", flushIfNeeded);
		document.addEventListener("visibilitychange", onVisibility);
		return () => {
			window.removeEventListener("pagehide", flushIfNeeded);
			document.removeEventListener("visibilitychange", onVisibility);
			if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
		};
	}, [flushAutosave]);

	const mutateTaskAnswer = useCallback(
		(taskId: string, updater: (prev: ExamTaskDraftAnswer) => ExamTaskDraftAnswer) => {
			setSim((cur) => {
				const prev: ExamTaskDraftAnswer = cur.answers[taskId] ?? {
					taskId,
					text: "",
					attachmentIds: [],
					flagged: false,
					updatedAt: new Date().toISOString(),
				};
				const nextEntry: ExamTaskDraftAnswer = {
					...updater(prev),
					taskId,
					updatedAt: new Date().toISOString(),
				};
				const nextAnswers: Record<string, ExamTaskDraftAnswer> = {
					...cur.answers,
					[taskId]: nextEntry,
				};
				latestAnswersRef.current = nextAnswers;
				return { ...cur, answers: nextAnswers };
			});
			scheduleAutosave();
		},
		[scheduleAutosave],
	);

	function updateTaskAnswer(taskId: string, patch: Partial<ExamTaskDraftAnswer>) {
		mutateTaskAnswer(taskId, (prev) => ({ ...prev, ...patch }));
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
			// Functional updater merges against latest state so typing during upload is NEVER lost
			mutateTaskAnswer(taskId, (prev) => ({
				...prev,
				attachmentIds: [...prev.attachmentIds, ...ids],
			}));
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not upload attachment.");
		} finally {
			if (fileInputRef.current) fileInputRef.current.value = "";
		}
	}

	function removeAttachmentFromTask(taskId: string, attachmentId: string) {
		mutateTaskAnswer(taskId, (prev) => ({
			...prev,
			attachmentIds: prev.attachmentIds.filter((id) => id !== attachmentId),
		}));
	}

	// HiDPI Quick Sketchpad with stroke history, Pen/Eraser, Undo, and Apple Pencil palm rejection
	const redrawCanvas = useCallback(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const ctx = canvas.getContext("2d");
		if (!ctx) return;
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);

		for (const stroke of strokesRef.current) {
			if (stroke.points.length === 0) continue;
			ctx.strokeStyle = stroke.tool === "eraser" ? "#ffffff" : "#111827";
			ctx.lineWidth = stroke.tool === "eraser" ? 18 : 3;
			ctx.lineCap = "round";
			ctx.lineJoin = "round";
			ctx.beginPath();
			ctx.moveTo(stroke.points[0]!.x, stroke.points[0]!.y);
			if (stroke.points.length === 1) {
				ctx.lineTo(stroke.points[0]!.x + 0.1, stroke.points[0]!.y + 0.1);
			} else {
				for (let i = 1; i < stroke.points.length; i++) {
					ctx.lineTo(stroke.points[i]!.x, stroke.points[i]!.y);
				}
			}
			ctx.stroke();
		}
	}, []);

	function clearCanvas() {
		strokesRef.current = [];
		activeStrokeRef.current = null;
		setStrokeCount(0);
		redrawCanvas();
	}

	function undoStroke() {
		if (strokesRef.current.length === 0) return;
		strokesRef.current.pop();
		setStrokeCount(strokesRef.current.length);
		redrawCanvas();
	}

	useEffect(() => {
		if (!sketchOpen) return;
		const canvas = canvasRef.current;
		if (!canvas) return;
		const dpr = Math.min(2, window.devicePixelRatio || 1);
		const cssW = 720;
		const cssH = 300;
		canvas.width = Math.round(cssW * dpr);
		canvas.height = Math.round(cssH * dpr);
		strokesRef.current = [];
		setStrokeCount(0);
		redrawCanvas();
	}, [sketchOpen, redrawCanvas]);

	function pointerPos(e: React.PointerEvent<HTMLCanvasElement>) {
		const rect = e.currentTarget.getBoundingClientRect();
		const scaleX = e.currentTarget.width / rect.width;
		const scaleY = e.currentTarget.height / rect.height;
		return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
	}

	async function saveSketchToTask() {
		if (!activeTask || !canvasRef.current) return;
		setSavingSketch(true);
		setError(null);
		try {
			const blob = await new Promise<Blob | null>((resolve) => canvasRef.current?.toBlob(resolve, "image/png"));
			if (!blob) {
				setError("Could not capture sketch image.");
				return;
			}
			const file = new File([blob], `task-${activeTask.number}-sketch.png`, { type: "image/png" });
			const uploaded = await uploadAttachmentFile(file);
			mutateTaskAnswer(activeTask.id, (prev) => ({
				...prev,
				attachmentIds: [...prev.attachmentIds, uploaded.id],
			}));
			setSketchOpen(false);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not attach sketch.");
		} finally {
			setSavingSketch(false);
		}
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
						"Could not grade this exam yet. Your answers are still saved — check your Exam Grader model in Settings and try again.",
				);
				return;
			}
			setTimerRunning(false);
			setSim(data.simulation);
		} finally {
			setSubmitting(false);
		}
	}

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
							<span className="max-sm:hidden">AI Hints Locked</span>
						</span>
						{remainingSeconds !== null && (
							<div className="inline-flex items-center rounded-full border border-border bg-card overflow-hidden">
								{!timerHidden && (
									<button
										type="button"
										onClick={() => {
											if (remainingSeconds > 0) setTimerRunning((v) => !v);
										}}
										title={timerRunning ? "Pause timer" : "Resume timer"}
										className="inline-flex min-h-9 items-center gap-1.5 px-3 py-1 font-mono text-xs tabular-nums text-foreground hover:bg-accent/60"
									>
										<ClockIcon className="size-3.5 text-muted-foreground" />
										<span>{formatClock(remainingSeconds)}</span>
									</button>
								)}
								<button
									type="button"
									onClick={() => setTimerHidden((v) => !v)}
									aria-label={timerHidden ? "Show timer" : "Hide timer"}
									title={timerHidden ? "Show timer" : "Hide timer"}
									className="inline-flex min-h-9 items-center justify-center px-2 text-muted-foreground hover:bg-accent/60 hover:text-foreground"
								>
									{timerHidden ? <EyeIcon className="size-3.5" /> : <EyeOffIcon className="size-3.5" />}
								</button>
							</div>
						)}
						<span className="text-xs text-muted-foreground max-md:hidden" data-testid="exam-save-state">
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

					{timeIsUp && !confirmSubmit && (
						<div
							role="status"
							className="rounded-xl border border-border bg-card px-4 py-3 flex flex-wrap items-center justify-between gap-3"
						>
							<div className="space-y-0.5">
								<p className="text-sm font-medium text-foreground">Time is up</p>
								<p className="text-xs text-muted-foreground">
									Your answers are safely saved. Submit now for grading, or finish reviewing first.
								</p>
							</div>
							<Button type="button" size="sm" onClick={() => setConfirmSubmit(true)}>
								Review &amp; Submit
							</Button>
						</div>
					)}

					{confirmSubmit && !isGraded && (
						<div className="rounded-xl border border-border bg-card p-4 flex flex-wrap items-center justify-between gap-3">
							<div className="space-y-0.5">
								<p className="text-sm font-medium text-foreground">Submit Practice Exam for Grading?</p>
								<p className="text-xs text-muted-foreground">
									Your answers will be evaluated step-by-step against the hidden grading rubric.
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
															mutateTaskAnswer(activeTask.id, (prev) => ({
																...prev,
																flagged: !prev.flagged,
															}))
														}
														className="gap-1"
													>
														<FlagIcon className="size-3" />
														<span>{sim.answers[activeTask.id]?.flagged ? "Flagged" : "Flag"}</span>
													</Button>
												</div>
											</div>

											<div data-testid="exam-task-prompt">
												<MarkdownMathView content={activeTask.prompt} />
											</div>

											<div className="space-y-2">
												<div className="flex flex-wrap items-center justify-between gap-2">
													<label className="block text-xs text-muted-foreground" htmlFor="exam-answer-textarea">
														Your Answer (Markdown &amp; LaTeX supported — autosaves automatically)
													</label>
													<div className="inline-flex rounded-md border border-border bg-background p-0.5">
														<button
															type="button"
															onClick={() => setAnswerTab("write")}
															className={cn(
																"rounded px-2.5 py-0.5 text-xs font-medium transition-colors",
																answerTab === "write"
																	? "bg-accent text-foreground"
																	: "text-muted-foreground hover:text-foreground",
															)}
														>
															Write
														</button>
														<button
															type="button"
															data-testid="exam-answer-preview-tab"
															onClick={() => setAnswerTab("preview")}
															className={cn(
																"rounded px-2.5 py-0.5 text-xs font-medium transition-colors",
																answerTab === "preview"
																	? "bg-accent text-foreground"
																	: "text-muted-foreground hover:text-foreground",
															)}
														>
															Preview
														</button>
													</div>
												</div>

												{answerTab === "write" ? (
													<textarea
														id="exam-answer-textarea"
														data-testid="exam-answer-textarea"
														rows={9}
														value={sim.answers[activeTask.id]?.text ?? ""}
														onChange={(e) => updateTaskAnswer(activeTask.id, { text: e.target.value })}
														placeholder="Write out your solution steps clearly… (Use $...$ or $$...$$ for math)"
														className="w-full rounded-lg border border-border bg-background p-3 text-sm text-foreground font-prose"
													/>
												) : (
													<div
														data-testid="exam-answer-preview"
														className="min-h-[13.5rem] rounded-lg border border-border bg-background p-3.5"
													>
														{(sim.answers[activeTask.id]?.text ?? "").trim() ? (
															<MarkdownMathView content={sim.answers[activeTask.id]!.text} />
														) : (
															<p className="text-xs text-muted-foreground italic">
																Nothing written yet. Switch back to Write to enter your solution.
															</p>
														)}
													</div>
												)}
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
											</div>

											{(sim.answers[activeTask.id]?.attachmentIds.length ?? 0) > 0 && (
												<div className="flex flex-wrap gap-2 pt-1">
													{sim.answers[activeTask.id]!.attachmentIds.map((aid, idx) => (
														<div
															key={aid}
															className="relative flex items-center gap-2 rounded-lg border border-border bg-background p-1.5 pr-7"
														>
															{/* eslint-disable-next-line @next/next/no-img-element */}
															<img
																src={`/api/attachments/${encodeURIComponent(aid)}`}
																alt={`Attachment ${idx + 1}`}
																onError={(e) => {
																	e.currentTarget.style.display = "none";
																}}
																className="size-10 rounded object-cover border border-border/50 bg-card"
															/>
															<a
																href={`/api/attachments/${encodeURIComponent(aid)}`}
																target="_blank"
																rel="noopener noreferrer"
																className="text-xs text-foreground hover:underline"
															>
																Attachment {idx + 1}
															</a>
															<button
																type="button"
																aria-label={`Remove attachment ${idx + 1}`}
																onClick={() => removeAttachmentFromTask(activeTask.id, aid)}
																className="absolute right-1.5 top-1.5 flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
															>
																<XIcon className="size-3" />
															</button>
														</div>
													))}
												</div>
											)}

											{sketchOpen && (
												<div className="space-y-2.5 rounded-lg border border-border bg-background p-3">
													<div className="flex flex-wrap items-center justify-between gap-2">
														<p className="text-xs text-muted-foreground">
															Draw a diagram or formula below (Apple Pencil, touch, or mouse):
														</p>
														<div className="flex flex-wrap items-center gap-1.5">
															<button
																type="button"
																onClick={() => setSketchTool("pen")}
																className={cn(
																	"inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs",
																	sketchTool === "pen"
																		? "border-foreground bg-accent text-foreground"
																		: "border-border text-muted-foreground",
																)}
															>
																<PenToolIcon className="size-3" />
																<span>Pen</span>
															</button>
															<button
																type="button"
																onClick={() => setSketchTool("eraser")}
																className={cn(
																	"inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs",
																	sketchTool === "eraser"
																		? "border-foreground bg-accent text-foreground"
																		: "border-border text-muted-foreground",
																)}
															>
																<EraserIcon className="size-3" />
																<span>Eraser</span>
															</button>
															<label className="inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground cursor-pointer">
																<input
																	type="checkbox"
																	checked={pencilOnly}
																	onChange={(e) => setPencilOnly(e.target.checked)}
																	className="size-3.5 accent-foreground"
																/>
																<span>Pencil only</span>
															</label>
														</div>
													</div>
													<canvas
														ref={canvasRef}
														onPointerDown={(e) => {
															if (e.pointerType === "pen" && !pencilOnly) {
																// Automatically protect against resting palms once an Apple Pencil touches down
																setPencilOnly(true);
															}
															if (pencilOnly && e.pointerType === "touch") return;
															e.currentTarget.setPointerCapture(e.pointerId);
															drawingRef.current = true;
															const pt = pointerPos(e);
															const stroke: SketchStroke = { tool: sketchTool, points: [pt] };
															activeStrokeRef.current = stroke;
															strokesRef.current.push(stroke);
															setStrokeCount(strokesRef.current.length);
															redrawCanvas();
														}}
														onPointerMove={(e) => {
															if (!drawingRef.current || !activeStrokeRef.current) return;
															if (pencilOnly && e.pointerType === "touch") return;
															const pt = pointerPos(e);
															activeStrokeRef.current.points.push(pt);
															const ctx = canvasRef.current?.getContext("2d");
															if (!ctx) return;
															const pts = activeStrokeRef.current.points;
															const prev = pts[pts.length - 2] ?? pt;
															ctx.strokeStyle = activeStrokeRef.current.tool === "eraser" ? "#ffffff" : "#111827";
															ctx.lineWidth = activeStrokeRef.current.tool === "eraser" ? 18 : 3;
															ctx.lineCap = "round";
															ctx.lineJoin = "round";
															ctx.beginPath();
															ctx.moveTo(prev.x, prev.y);
															ctx.lineTo(pt.x, pt.y);
															ctx.stroke();
														}}
														onPointerUp={() => {
															drawingRef.current = false;
															activeStrokeRef.current = null;
														}}
														onPointerCancel={() => {
															drawingRef.current = false;
															activeStrokeRef.current = null;
														}}
														className="w-full h-48 touch-none rounded border border-border bg-white cursor-crosshair"
													/>
													<div className="flex flex-wrap gap-2">
														<Button
															type="button"
															size="xs"
															disabled={savingSketch || strokeCount === 0}
															onClick={() => void saveSketchToTask()}
														>
															{savingSketch ? "Attaching…" : "Attach Sketch"}
														</Button>
														<Button
															type="button"
															size="xs"
															variant="outline"
															disabled={strokeCount === 0}
															onClick={undoStroke}
															className="gap-1"
														>
															<Undo2Icon className="size-3" />
															<span>Undo</span>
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
