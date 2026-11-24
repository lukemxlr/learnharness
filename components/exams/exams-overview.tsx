"use client";

/**
 * M3 Exams & Learning Goals Overview (/exams).
 * Calm student-friendly entry point supporting both dated Exams and self-paced Learning Goals,
 * plus quick standalone Practice Exam creation.
 */

import { useCallback, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	ArrowRightIcon,
	CalendarIcon,
	FileTextIcon,
	GraduationCapIcon,
	PlusIcon,
	TargetIcon,
} from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { useServerEvent, useServerResync } from "@/components/server-events";
import type { GoalKind, GoalWithReadiness, MockExamSimulationSummary } from "@/src/core";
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
	const [kind, setKind] = useState<GoalKind>("exam");
	const [title, setTitle] = useState("");
	const [subject, setSubject] = useState("");
	const [examDate, setExamDate] = useState("");
	const [topicsText, setTopicsText] = useState("");
	const [creating, setCreating] = useState(false);
	const [launchingId, setLaunchingId] = useState<string | null>(null);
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
		const progressPct = total > 0 ? Math.round(((confident + gettingThere * 0.5) / total) * 100) : 0;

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

					{/* Calm visual progress bar */}
					<div className="space-y-1">
						<div className="flex items-center justify-between text-xs text-muted-foreground">
							<span>
								{total > 0
									? `${confident} confident · ${gettingThere} getting there (${total} topics)`
									: "Study plan not set up yet"}
							</span>
						</div>
						<div className="h-1.5 overflow-hidden rounded-full bg-background">
							<div
								style={{
									width: `${progressPct}%`,
									backgroundColor: "var(--lh-success)",
								}}
								className="h-full rounded-full transition-all"
							/>
						</div>
					</div>

					<p className="text-xs text-muted-foreground line-clamp-2">{readiness.nextRecommendedReason}</p>
				</div>

				<div className="flex flex-wrap items-center gap-2 pt-1">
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
			</div>
		);
	}

	return (
		<div className="flex h-dvh flex-col bg-background text-foreground">
			<TopBar>
				<h1 className="font-title text-3xl tracking-tight max-sm:text-xl truncate">Exams &amp; Goals</h1>
				<div className="flex-1" aria-hidden="true" />
				<Button
					type="button"
					size="sm"
					onClick={() => setCreateOpen((v) => !v)}
					className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
				>
					<PlusIcon className="size-4" />
					<span>New Exam or Goal</span>
				</Button>
			</TopBar>

			<main className="flex-1 overflow-y-auto px-6 py-6 max-sm:px-4">
				<div className="mx-auto max-w-5xl space-y-6">
					{error && (
						<p role="alert" className="rounded-lg border border-destructive/40 bg-card px-4 py-2.5 text-sm text-destructive">
							{error}
						</p>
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
					{activeGoals.length === 0 && !createOpen ? (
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
								{simulations.slice(0, 6).map((sim) => (
									<Link
										key={sim.id}
										href={`/exams/sim/${sim.id}`}
										className="rounded-lg border border-border/70 bg-card p-4 transition-colors hover:border-border space-y-1.5"
									>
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
										<p className="font-medium text-sm text-foreground">{sim.title}</p>
										<p className="text-xs text-muted-foreground">
											{sim.taskCount} tasks · {sim.totalPoints} pts
											{sim.durationMinutes ? ` · ${sim.durationMinutes} min` : ""}
										</p>
									</Link>
								))}
							</div>
						</section>
					)}
				</div>
			</main>
		</div>
	);
}
