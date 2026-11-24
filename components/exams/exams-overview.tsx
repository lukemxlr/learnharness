"use client";

/**
 * M3 Exams & Learning Goals Overview (/exams).
 * Calm student-friendly entry point supporting both dated Exams and self-paced Learning Goals,
 * honest 5-segment progress bars, archive/delete management, and quick standalone Practice Exams.
 */

import { useCallback, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	ArchiveIcon,
	ArrowRightIcon,
	CalendarIcon,
	FileTextIcon,
	GraduationCapIcon,
	PlusIcon,
	SparklesIcon,
	TargetIcon,
	Trash2Icon,
} from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { useServerEvent, useServerResync } from "@/components/server-events";
import type { GoalKind, GoalWithReadiness, MockExamSimulationSummary } from "@/src/core";
import { StatusSegmentBar } from "./status-segment-bar";
import { cn } from "@/lib/utils";

function formatDaysLeft(days: number | null): string {
	if (days === null) return "Self-paced";
	if (days < 0) return `${Math.abs(days)}d ago`;
	if (days === 0) return "Exam today";
	if (days === 1) return "1 day left";
	return `${days} days left`;
}

export function ExamsOverview({
	initialGoals,
	initialSimulations,
}: {
	initialGoals: GoalWithReadiness[];
	initialSimulations: MockExamSimulationSummary[];
}) {
	const router = useRouter();
	const [goals, setGoals] = useState<GoalWithReadiness[]>(initialGoals);
	const [simulations, setSimulations] = useState<MockExamSimulationSummary[]>(initialSimulations);
	const [createOpen, setCreateOpen] = useState(false);
	const [quickExamOpen, setQuickExamOpen] = useState(false);
	const [kind, setKind] = useState<GoalKind>("exam");
	const [title, setTitle] = useState("");
	const [subject, setSubject] = useState("");
	const [examDate, setExamDate] = useState("");
	const [topicsText, setTopicsText] = useState("");
	const [creating, setCreating] = useState(false);
	const [quickExamTitle, setQuickExamTitle] = useState("");
	const [quickExamSubject, setQuickExamSubject] = useState("");
	const [quickExamTopics, setQuickExamTopics] = useState("");
	const [quickExamDuration, setQuickExamDuration] = useState<number | null>(45);
	const [quickExamTaskCount, setQuickExamTaskCount] = useState(4);
	const [creatingQuickExam, setCreatingQuickExam] = useState(false);
	const [launchingId, setLaunchingId] = useState<string | null>(null);
	const [confirmGoalDeleteId, setConfirmGoalDeleteId] = useState<string | null>(null);
	const [confirmSimDeleteId, setConfirmSimDeleteId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const refresh = useCallback(async () => {
		const [gRes, sRes] = await Promise.all([
			fetch("/api/goals", { cache: "no-store" }),
			fetch("/api/exams/simulations", { cache: "no-store" }),
		]);
		if (gRes.ok) {
			const data = (await gRes.json()) as { goals: GoalWithReadiness[] };
			setGoals(data.goals);
		}
		if (sRes.ok) {
			const data = (await sRes.json()) as { simulations: MockExamSimulationSummary[] };
			setSimulations(data.simulations);
		}
	}, []);

	useServerEvent("goals-changed", () => void refresh());
	useServerEvent("learner-memory-changed", () => void refresh());
	useServerEvent("exam-sim-changed", () => void refresh());
	useServerResync(() => void refresh());

	const activeGoals = goals.filter((g) => g.goal.status === "active");
	const exams = activeGoals.filter((g) => g.goal.kind === "exam");
	const learningGoals = activeGoals.filter((g) => g.goal.kind === "learning_goal");

	async function handleCreate(e: React.FormEvent) {
		e.preventDefault();
		if (!title.trim()) {
			setError("Please enter a title.");
			return;
		}
		setCreating(true);
		setError(null);
		try {
			const topics = topicsText
				.split("\n")
				.map((line) => line.trim())
				.filter(Boolean);
			const res = await fetch("/api/goals", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					kind,
					title: title.trim(),
					subject: subject.trim() || title.trim(),
					...(kind === "exam" && examDate ? { examDate } : {}),
					...(topics.length > 0 ? { topics } : {}),
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { goal?: { id: string }; error?: string };
			if (!res.ok || !data.goal) {
				setError(data.error ?? "Could not create exam or goal.");
				return;
			}
			setCreateOpen(false);
			setTitle("");
			setSubject("");
			setExamDate("");
			setTopicsText("");
			router.push(`/exams/${data.goal.id}`);
		} finally {
			setCreating(false);
		}
	}

	async function handleCreateQuickExam(templateOnly: boolean) {
		const topics = quickExamTopics
			.split("\n")
			.map((l) => l.trim())
			.filter(Boolean);
		if (!quickExamTitle.trim() && !quickExamSubject.trim() && topics.length === 0) {
			setError("Enter a subject or at least one topic for your quick practice exam.");
			return;
		}
		setCreatingQuickExam(true);
		setError(null);
		try {
			const res = await fetch("/api/exams/simulations", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					sourceMode: "prompt",
					title: quickExamTitle.trim() || `${quickExamSubject.trim() || topics[0]} Practice Exam`,
					subject: quickExamSubject.trim() || quickExamTitle.trim() || "General Study",
					sourcePrompt: topics.join(", "),
					topics,
					durationMinutes: quickExamDuration,
					taskCount: quickExamTaskCount,
					templateOnly,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { simulation?: { id: string }; error?: string };
			if (!res.ok || !data.simulation) {
				setError(
					data.error ?? "Configure a model in Settings for AI exam generation, or use Quick Template Exam.",
				);
				return;
			}
			setQuickExamOpen(false);
			router.push(`/exams/sim/${data.simulation.id}`);
		} finally {
			setCreatingQuickExam(false);
		}
	}

	async function handleArchiveGoal(goalId: string) {
		setError(null);
		const res = await fetch(`/api/goals/${encodeURIComponent(goalId)}`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ status: "archived" }),
		});
		if (!res.ok) {
			setError("Could not archive this goal.");
			return;
		}
		setGoals((prev) => prev.filter((g) => g.goal.id !== goalId));
	}

	async function handleDeleteGoal(goalId: string) {
		setError(null);
		const res = await fetch(`/api/goals/${encodeURIComponent(goalId)}`, { method: "DELETE" });
		if (!res.ok) {
			setError("Could not delete this goal.");
			return;
		}
		setGoals((prev) => prev.filter((g) => g.goal.id !== goalId));
		setConfirmGoalDeleteId(null);
	}

	async function handleDeleteSim(simId: string) {
		setError(null);
		const res = await fetch(`/api/exams/simulations/${encodeURIComponent(simId)}`, { method: "DELETE" });
		if (!res.ok) {
			setError("Could not delete this practice exam.");
			return;
		}
		setSimulations((prev) => prev.filter((s) => s.id !== simId));
		setConfirmSimDeleteId(null);
	}

	async function studyNext(item: GoalWithReadiness) {
		setLaunchingId(item.goal.id);
		setError(null);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(item.goal.id)}/sessions`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					...(item.readiness.nextRecommendedNodeId ? { nodeId: item.readiness.nextRecommendedNodeId } : {}),
					mode: "teach",
				}),
			});
			if (!res.ok) {
				router.push(`/exams/${item.goal.id}`);
				return;
			}
			const launched = (await res.json()) as { chatId: string; openingPrompt: string };
			stashOpeningPrompt(launched.chatId, launched.openingPrompt);
			router.push(`/chat/${launched.chatId}`);
		} finally {
			setLaunchingId(null);
		}
	}

	function renderGoalCard(item: GoalWithReadiness) {
		const { goal, readiness } = item;
		const total = Math.max(goal.nodes.length, readiness.dimensions.independentMastery.total);
		const confident = readiness.dimensions.independentMastery.consolidated;
		const gettingThere = readiness.dimensions.independentMastery.provisional;
		const dueTotal = readiness.dueCounts.blindRetest + readiness.dueCounts.refresh;

		return (
			<div
				key={goal.id}
				className="flex flex-col justify-between gap-4 rounded-xl border border-border/70 bg-card p-5 transition-colors hover:border-border"
			>
				<div className="space-y-2.5">
					<div className="flex items-start justify-between gap-2">
						<div className="min-w-0">
							<p className="text-xs text-muted-foreground">{goal.subject}</p>
							<Link
								href={`/exams/${goal.id}`}
								className="mt-0.5 block text-base font-medium text-foreground hover:underline"
							>
								{goal.title}
							</Link>
						</div>
						<span className="shrink-0 rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground">
							{formatDaysLeft(readiness.daysRemaining)}
						</span>
					</div>

					{/* Honest 5-segment topic status breakdown (no synthetic single percentage) */}
					<div className="space-y-1.5">
						<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
							<span>
								{total > 0
									? `${confident} confident · ${gettingThere} getting there (${total} topics)`
									: "Study plan not set up yet"}
							</span>
							{dueTotal > 0 && <span className="font-medium text-foreground">{dueTotal} due</span>}
						</div>
						<StatusSegmentBar statusCounts={readiness.statusCounts} />
					</div>

					<p className="text-xs text-muted-foreground line-clamp-2">{readiness.nextRecommendedReason}</p>
				</div>

				<div className="flex flex-wrap items-center justify-between gap-2 pt-1">
					<div className="flex flex-wrap items-center gap-2">
						{goal.nodes.length > 0 ? (
							<Button
								type="button"
								size="sm"
								disabled={launchingId === goal.id}
								onClick={() => void studyNext(item)}
								className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11"
							>
								{launchingId === goal.id ? "Starting…" : "Study Next Topic"}
							</Button>
						) : (
							<Button asChild size="sm" className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11">
								<Link href={`/exams/${goal.id}`}>Create Study Plan</Link>
							</Button>
						)}
						<Button
							asChild
							size="sm"
							variant="outline"
							className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1"
						>
							<Link href={`/exams/${goal.id}`}>
								<span>Open</span>
								<ArrowRightIcon className="size-3.5" />
							</Link>
						</Button>
					</div>

					{confirmGoalDeleteId === goal.id ? (
						<div className="flex items-center gap-1.5">
							<Button type="button" size="xs" variant="destructive" onClick={() => void handleDeleteGoal(goal.id)}>
								Delete
							</Button>
							<Button type="button" size="xs" variant="outline" onClick={() => setConfirmGoalDeleteId(null)}>
								Cancel
							</Button>
						</div>
					) : (
						<div className="flex items-center gap-1">
							<button
								type="button"
								title="Archive goal"
								aria-label={`Archive ${goal.title}`}
								onClick={() => void handleArchiveGoal(goal.id)}
								className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
							>
								<ArchiveIcon className="size-3.5" />
							</button>
							<button
								type="button"
								title="Delete goal"
								aria-label={`Delete ${goal.title}`}
								onClick={() => setConfirmGoalDeleteId(goal.id)}
								className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-destructive"
							>
								<Trash2Icon className="size-3.5" />
							</button>
						</div>
					)}
				</div>
			</div>
		);
	}

	return (
		<div className="flex h-dvh flex-col bg-background text-foreground">
			<TopBar>
				<h1 className="font-title text-3xl tracking-tight max-sm:text-xl truncate">Exams &amp; Goals</h1>
				<div className="flex-1" aria-hidden="true" />
				<div className="flex items-center gap-2">
					<Button
						type="button"
						size="sm"
						variant="outline"
						onClick={() => {
							setQuickExamOpen((v) => !v);
							setCreateOpen(false);
						}}
						className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
					>
						<FileTextIcon className="size-4" />
						<span className="max-sm:hidden">Quick Practice Exam</span>
					</Button>
					<Button
						type="button"
						size="sm"
						onClick={() => {
							setCreateOpen((v) => !v);
							setQuickExamOpen(false);
						}}
						className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
					>
						<PlusIcon className="size-4" />
						<span>New Exam or Goal</span>
					</Button>
				</div>
			</TopBar>

			<main className="flex-1 overflow-y-auto px-6 py-6 max-sm:px-4">
				<div className="mx-auto max-w-5xl space-y-6">
					{error && (
						<p role="alert" className="rounded-lg border border-destructive/40 bg-card px-4 py-2.5 text-sm text-destructive">
							{error}
						</p>
					)}

					{/* Standalone Quick Practice Exam Creator */}
					{quickExamOpen && (
						<section
							data-testid="quick-practice-exam-form"
							className="rounded-xl border border-border bg-card p-5 space-y-4"
						>
							<div>
								<h2 className="text-base font-medium">Start a Quick Practice Exam</h2>
								<p className="text-xs text-muted-foreground">
									Create a timed or untimed practice exam on any topic — no study plan required.
								</p>
							</div>
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<label className="space-y-1 text-xs">
									<span className="text-muted-foreground">Subject</span>
									<input
										type="text"
										value={quickExamSubject}
										onChange={(e) => setQuickExamSubject(e.target.value)}
										placeholder="e.g. Linear Algebra"
										className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
									/>
								</label>
								<label className="space-y-1 text-xs">
									<span className="text-muted-foreground">Exam Title (optional)</span>
									<input
										type="text"
										value={quickExamTitle}
										onChange={(e) => setQuickExamTitle(e.target.value)}
										placeholder="e.g. Eigenvalues Mock Quiz"
										className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
									/>
								</label>
							</div>
							<label className="block space-y-1 text-xs">
								<span className="text-muted-foreground">Topics to test (one per line)</span>
								<textarea
									rows={3}
									value={quickExamTopics}
									onChange={(e) => setQuickExamTopics(e.target.value)}
									placeholder={"Characteristic Polynomial\nDiagonalization\nOrthogonal Projections"}
									className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
								/>
							</label>
							<div className="flex flex-wrap items-center gap-4 text-xs">
								<label className="flex items-center gap-2">
									<span className="text-muted-foreground">Timer:</span>
									<select
										value={quickExamDuration === null ? "untimed" : String(quickExamDuration)}
										onChange={(e) =>
											setQuickExamDuration(e.target.value === "untimed" ? null : Number(e.target.value))
										}
										className="rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
									>
										<option value="untimed">Untimed</option>
										<option value="30">30 minutes</option>
										<option value="45">45 minutes</option>
										<option value="60">60 minutes</option>
									</select>
								</label>
								<label className="flex items-center gap-2">
									<span className="text-muted-foreground">Tasks:</span>
									<select
										value={String(quickExamTaskCount)}
										onChange={(e) => setQuickExamTaskCount(Number(e.target.value))}
										className="rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
									>
										<option value="3">3 tasks</option>
										<option value="4">4 tasks</option>
										<option value="6">6 tasks</option>
									</select>
								</label>
							</div>
							<div className="flex flex-wrap items-center gap-2">
								<Button
									type="button"
									size="sm"
									disabled={creatingQuickExam}
									onClick={() => void handleCreateQuickExam(false)}
									className="gap-1.5"
								>
									<SparklesIcon className="size-3.5" />
									<span>{creatingQuickExam ? "Generating…" : "Generate with AI"}</span>
								</Button>
								<Button
									type="button"
									size="sm"
									variant="outline"
									disabled={creatingQuickExam}
									onClick={() => void handleCreateQuickExam(true)}
								>
									Quick Template Exam
								</Button>
								<Button type="button" size="sm" variant="ghost" onClick={() => setQuickExamOpen(false)}>
									Cancel
								</Button>
							</div>
						</section>
					)}

					{/* Clean Creation Panel */}
					{createOpen && (
						<form
							onSubmit={(e) => void handleCreate(e)}
							data-testid="create-goal-form"
							className="rounded-xl border border-border bg-card p-5 space-y-4"
						>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<h2 className="text-base font-medium">Create an Exam or Learning Goal</h2>
								<div className="inline-flex rounded-lg border border-border bg-background p-0.5">
									<button
										type="button"
										onClick={() => setKind("exam")}
										className={cn(
											"rounded-md px-3 py-1 text-xs font-medium transition-colors",
											kind === "exam" ? "bg-accent text-foreground" : "text-muted-foreground",
										)}
									>
										Exam (with date)
									</button>
									<button
										type="button"
										onClick={() => setKind("learning_goal")}
										className={cn(
											"rounded-md px-3 py-1 text-xs font-medium transition-colors",
											kind === "learning_goal" ? "bg-accent text-foreground" : "text-muted-foreground",
										)}
									>
										Learning Goal (self-paced)
									</button>
								</div>
							</div>

							<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
								<label className="space-y-1 text-xs">
									<span className="text-muted-foreground">Title</span>
									<input
										type="text"
										required
										value={title}
										onChange={(e) => setTitle(e.target.value)}
										placeholder={kind === "exam" ? "e.g. Calculus II Midterm" : "e.g. Organic Chemistry Foundations"}
										className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
									/>
								</label>
								<label className="space-y-1 text-xs">
									<span className="text-muted-foreground">Subject</span>
									<input
										type="text"
										value={subject}
										onChange={(e) => setSubject(e.target.value)}
										placeholder="e.g. Mathematics"
										className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
									/>
								</label>
								{kind === "exam" && (
									<label className="space-y-1 text-xs">
										<span className="text-muted-foreground">Exam Date (optional)</span>
										<input
											type="date"
											value={examDate}
											onChange={(e) => setExamDate(e.target.value)}
											className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
										/>
									</label>
								)}
							</div>

							<label className="block space-y-1 text-xs">
								<span className="text-muted-foreground">
									Initial topics (optional — one per line, or upload your syllabus on the next screen)
								</span>
								<textarea
									rows={3}
									value={topicsText}
									onChange={(e) => setTopicsText(e.target.value)}
									placeholder={"Integration by Parts\nTaylor Series\nDifferential Equations"}
									className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
								/>
							</label>

							<div className="flex flex-wrap items-center gap-2">
								<Button type="submit" size="sm" disabled={creating}>
									{creating ? "Creating…" : "Create & Open Study Plan"}
								</Button>
								<Button type="button" size="sm" variant="outline" onClick={() => setCreateOpen(false)}>
									Cancel
								</Button>
							</div>
						</form>
					)}

					{/* Empty State */}
					{activeGoals.length === 0 && !createOpen && !quickExamOpen ? (
						<div className="rounded-xl border border-border/70 bg-card p-8 text-center space-y-4">
							<GraduationCapIcon className="mx-auto size-8 text-muted-foreground" />
							<div className="space-y-1">
								<h2 className="text-lg font-medium">Organize what you&apos;re studying</h2>
								<p className="mx-auto max-w-md text-sm text-muted-foreground">
									Add an upcoming exam with a target date or a self-paced learning goal. Upload slides or list topics to get a clear study plan and practice exams.
								</p>
							</div>
							<Button type="button" size="sm" onClick={() => setCreateOpen(true)}>
								Create your first Exam or Goal
							</Button>
						</div>
					) : (
						<>
							{/* Upcoming Exams */}
							{exams.length > 0 && (
								<section className="space-y-3">
									<div className="flex items-center gap-2 text-xs font-medium uppercase tracking-widest text-muted-foreground">
										<CalendarIcon className="size-3.5" />
										<h2>Upcoming Exams</h2>
									</div>
									<div className="grid grid-cols-1 gap-4 md:grid-cols-2">
										{exams.map(renderGoalCard)}
									</div>
								</section>
							)}

							{/* Self-Paced Learning Goals */}
							{learningGoals.length > 0 && (
								<section className="space-y-3">
									<div className="flex items-center gap-2 text-xs font-medium uppercase tracking-widest text-muted-foreground">
										<TargetIcon className="size-3.5" />
										<h2>Learning Goals</h2>
									</div>
									<div className="grid grid-cols-1 gap-4 md:grid-cols-2">
										{learningGoals.map(renderGoalCard)}
									</div>
								</section>
							)}
						</>
					)}

					{/* Recent Practice Exams */}
					{simulations.length > 0 && (
						<section className="space-y-3 pt-2 border-t border-border/60">
							<div className="flex items-center gap-2 text-xs font-medium uppercase tracking-widest text-muted-foreground">
								<FileTextIcon className="size-3.5" />
								<h2>Recent Practice Exams</h2>
							</div>
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
								{simulations.slice(0, 9).map((sim) => (
									<div
										key={sim.id}
										className="flex flex-col justify-between gap-2 rounded-lg border border-border/70 bg-card p-4 transition-colors hover:border-border"
									>
										<Link href={`/exams/sim/${sim.id}`} className="space-y-1.5">
											<div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
												<span>{sim.subject}</span>
												<span>
													{sim.status === "graded" && sim.scoreRatio !== null
														? `${Math.round(sim.scoreRatio * 100)}%`
														: sim.status === "in_progress"
															? "In progress"
															: sim.status}
												</span>
											</div>
											<p className="font-medium text-sm text-foreground hover:underline">{sim.title}</p>
											<p className="text-xs text-muted-foreground">
												{sim.taskCount} tasks · {sim.totalPoints} pts
												{sim.durationMinutes ? ` · ${sim.durationMinutes} min` : ""}
											</p>
										</Link>
										<div className="flex justify-end pt-1">
											{confirmSimDeleteId === sim.id ? (
												<div className="flex items-center gap-1.5">
													<Button
														type="button"
														size="xs"
														variant="destructive"
														onClick={() => void handleDeleteSim(sim.id)}
													>
														Delete
													</Button>
													<Button
														type="button"
														size="xs"
														variant="outline"
														onClick={() => setConfirmSimDeleteId(null)}
													>
														Cancel
													</Button>
												</div>
											) : (
												<button
													type="button"
													aria-label={`Delete ${sim.title}`}
													onClick={() => setConfirmSimDeleteId(sim.id)}
													className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-destructive"
												>
													<Trash2Icon className="size-3.5" />
												</button>
											)}
										</div>
									</div>
								))}
							</div>
						</section>
					)}
				</div>
			</main>
		</div>
	);
}
