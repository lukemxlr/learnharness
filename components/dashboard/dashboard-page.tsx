"use client";

/**
 * M4 Student-Friendly Dashboard (New Default Start Page on `/`).
 *
 * Calm two-zone layout:
 * - Top Cockpit: Upcoming Exams, Compact 12-Week 7-Row Heatmap, Flashcards Due (when enabled), Recent Sessions
 * - Bottom Action Focus: "What should I do next?" with 10m | 25m | 45m budget pills, explained next steps, 1-click Start & Skip
 * - Permanent 1-click switch to Knowledge Graph (`/graph`) in TopBar & Sidebar.
 * - Clean Cold-Start experience for first-time learners.
 */

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	ArrowRightIcon,
	BookOpenCheckIcon,
	CalendarDaysIcon,
	ClockIcon,
	DumbbellIcon,
	GraduationCapIcon,
	LayersIcon,
	PlusIcon,
	Share2Icon,
	SkipForwardIcon,
} from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { ActivityHeatmapGrid } from "@/components/activity/heatmap-grid";
import { StatusSegmentBar } from "@/components/exams/status-segment-bar";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { useServerEvent, useServerResync } from "@/components/server-events";
import type { DashboardSnapshot, RecommendedAction, TimeBudgetMinutes } from "@/src/core";
import { cn } from "@/lib/utils";

const BUDGETS: readonly TimeBudgetMinutes[] = [10, 25, 45];

function daysBadge(days: number | null): string {
	if (days === null) return "Self-paced";
	if (days < 0) return `${Math.abs(days)}d ago`;
	if (days === 0) return "Today";
	return `${days}d left`;
}

export function DashboardPage({ initialSnapshot }: { initialSnapshot: DashboardSnapshot }) {
	const router = useRouter();
	const [snapshot, setSnapshot] = useState<DashboardSnapshot>(initialSnapshot);
	const [budget, setBudget] = useState<TimeBudgetMinutes>(25);
	const [skippedIds, setSkippedIds] = useState<Set<string>>(() => new Set());
	const [launchingId, setLaunchingId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const refresh = useCallback(async () => {
		const res = await fetch("/api/dashboard", { cache: "no-store" });
		if (res.ok) setSnapshot((await res.json()) as DashboardSnapshot);
	}, []);

	useServerEvent("learner-memory-changed", () => void refresh());
	useServerEvent("goals-changed", () => void refresh());
	useServerEvent("activity-index-changed", () => void refresh());
	useServerEvent("chats-changed", () => void refresh());
	useServerResync(() => void refresh());

	const visibleRecommendations = useMemo(() => {
		const list = snapshot.recommendationsByBudget[String(budget) as "10" | "25" | "45"] ?? [];
		return list.filter((item) => !skippedIds.has(item.id)).slice(0, 3);
	}, [snapshot.recommendationsByBudget, budget, skippedIds]);

	const fetchRecommendationsWithSkips = useCallback(async (nextSkipped: Set<string>) => {
		const skipParam = [...nextSkipped].join(",");
		const url = skipParam
			? `/api/learner/recommendations?skip=${encodeURIComponent(skipParam)}`
			: "/api/learner/recommendations";
		const res = await fetch(url, { cache: "no-store" });
		if (!res.ok) return;
		const data = (await res.json()) as {
			recommendations?: DashboardSnapshot["recommendationsByBudget"];
		};
		if (data.recommendations) {
			setSnapshot((prev) => ({ ...prev, recommendationsByBudget: data.recommendations! }));
		}
	}, []);

	function handleSkipAction(actionId: string) {
		const nextSkipped = new Set([...skippedIds, actionId]);
		setSkippedIds(nextSkipped);
		void fetchRecommendationsWithSkips(nextSkipped);
	}

	function handleResetSkips() {
		const empty = new Set<string>();
		setSkippedIds(empty);
		void fetchRecommendationsWithSkips(empty);
	}

	async function startAction(action: RecommendedAction) {
		setLaunchingId(action.id);
		setError(null);
		try {
			if (action.launch.type === "navigate") {
				router.push(action.launch.href);
				return;
			}
			const res = await fetch("/api/chats", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					title: action.launch.title,
					kind: action.launch.kind,
					learningContext: action.launch.learningContext,
				}),
			});
			if (!res.ok) {
				setError("Could not start session. Please check your model setup in Settings.");
				return;
			}
			const created = (await res.json()) as { id: string };
			stashOpeningPrompt(created.id, action.launch.openingPrompt);
			router.push(`/chat/${created.id}`);
		} finally {
			setLaunchingId(null);
		}
	}

	const topGoals = [...snapshot.exams, ...snapshot.learningGoals].slice(0, 4);

	return (
		<div className="flex h-dvh flex-col bg-background text-foreground">
			<TopBar>
				<h1 className="font-title text-3xl tracking-tight max-sm:text-xl truncate">Dashboard</h1>
				<div className="flex-1" aria-hidden="true" />
				<div className="flex items-center gap-2">
					<Button
						asChild
						size="sm"
						variant="outline"
						className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
					>
						<Link href="/graph" data-testid="dashboard-open-graph">
							<Share2Icon className="size-3.5" />
							<span className="max-sm:hidden">Knowledge Graph</span>
						</Link>
					</Button>
					<Button
						asChild
						size="sm"
						variant="outline"
						className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5 max-md:hidden"
					>
						<Link href="/chat/new?mode=practice">
							<DumbbellIcon className="size-3.5" />
							<span>Practice</span>
						</Link>
					</Button>
					<Button
						asChild
						size="sm"
						className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
					>
						<Link href="/chat/new">
							<PlusIcon className="size-3.5" />
							<span>New Session</span>
						</Link>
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

					{snapshot.isColdStart ? (
						<section
							data-testid="dashboard-cold-start"
							className="rounded-xl border border-border/70 bg-card p-7 space-y-6"
						>
							<div className="space-y-1.5">
								<h2 className="font-title text-2xl tracking-tight">Welcome to LearnHarness</h2>
								<p className="max-w-xl text-sm text-muted-foreground">
									Pick how you want to start. As you study, your dashboard automatically brings together your exams, study calendar, and next best review steps.
								</p>
							</div>
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<Link
									href="/exams"
									className="rounded-xl border border-border/70 bg-background/60 p-4 transition-colors hover:border-border space-y-1.5"
								>
									<GraduationCapIcon className="size-5 text-foreground" />
									<p className="font-medium text-sm">Set up an Exam or Learning Goal</p>
									<p className="text-xs text-muted-foreground">
										Upload slides or list topics to get a structured study plan and practice exams.
									</p>
								</Link>
								<Link
									href="/chat/new"
									className="rounded-xl border border-border/70 bg-background/60 p-4 transition-colors hover:border-border space-y-1.5"
								>
									<PlusIcon className="size-5 text-foreground" />
									<p className="font-medium text-sm">Start a Teaching Session</p>
									<p className="text-xs text-muted-foreground">
										Learn any topic interactively with adaptive explanations and check-ins.
									</p>
								</Link>
								<Link
									href="/chat/new?mode=practice"
									className="rounded-xl border border-border/70 bg-background/60 p-4 transition-colors hover:border-border space-y-1.5"
								>
									<DumbbellIcon className="size-5 text-foreground" />
									<p className="font-medium text-sm">Jump into Practice</p>
									<p className="text-xs text-muted-foreground">
										Work through problems step-by-step and build verified confidence.
									</p>
								</Link>
								<Link
									href="/graph"
									className="rounded-xl border border-border/70 bg-background/60 p-4 transition-colors hover:border-border space-y-1.5"
								>
									<Share2Icon className="size-5 text-foreground" />
									<p className="font-medium text-sm">Open Knowledge Graph</p>
									<p className="text-xs text-muted-foreground">
										Explore connected concepts from your sessions and notes visually.
									</p>
								</Link>
							</div>
						</section>
					) : (
						<>
							{/* TOP COCKPIT: What am I learning & how far along am I? */}
							<div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.25fr_1fr]">
								{/* Exams & Learning Goals */}
								<section className="rounded-xl border border-border/70 bg-card p-5 space-y-4">
									<div className="flex items-center justify-between gap-2">
										<div className="flex items-center gap-2">
											<GraduationCapIcon className="size-4 text-muted-foreground" />
											<h2 className="text-base font-medium">Exams &amp; Goals</h2>
										</div>
										<Link href="/exams" className="text-xs text-muted-foreground hover:text-foreground">
											View all
										</Link>
									</div>

									{topGoals.length === 0 ? (
										<div className="rounded-lg border border-dashed border-border p-5 text-center space-y-2">
											<p className="text-xs text-muted-foreground">
												No active exams or study plans yet.
											</p>
											<Button asChild size="xs" variant="outline">
												<Link href="/exams">Add Exam or Goal</Link>
											</Button>
										</div>
									) : (
										<div className="space-y-3">
											{topGoals.map(({ goal, readiness }) => {
												const total = Math.max(goal.nodes.length, readiness.dimensions.independentMastery.total);
												const confident = readiness.dimensions.independentMastery.consolidated;
												const dueTotal = readiness.dueCounts.blindRetest + readiness.dueCounts.refresh;
												return (
													<Link
														key={goal.id}
														href={`/exams/${goal.id}`}
														className="block rounded-lg border border-border/60 bg-background/60 p-3.5 transition-colors hover:border-border space-y-2"
													>
														<div className="flex items-center justify-between gap-2">
															<div className="min-w-0">
																<p className="truncate font-medium text-sm text-foreground">{goal.title}</p>
																<p className="text-xs text-muted-foreground">
																	{goal.subject}
																	{total > 0 ? ` · ${confident}/${total} confident` : ""}
																	{dueTotal > 0 ? ` · ${dueTotal} due` : ""}
																</p>
															</div>
															<span className="shrink-0 rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground">
																{daysBadge(readiness.daysRemaining)}
															</span>
														</div>
														<StatusSegmentBar statusCounts={readiness.statusCounts} />
													</Link>
												);
											})}
										</div>
									)}
								</section>

								{/* Right Cockpit Column: Compact 12-Week Study Calendar + Flashcards + Profile Snapshot */}
								<div className="space-y-4">
									<section className="rounded-xl border border-border/70 bg-card p-5 space-y-3">
										<div className="flex items-center justify-between gap-2">
											<div className="flex items-center gap-2">
												<CalendarDaysIcon className="size-4 text-muted-foreground" />
												<h2 className="text-base font-medium">Recent Activity</h2>
											</div>
											<Link href="/activity" className="text-xs text-muted-foreground hover:text-foreground">
												Insights
											</Link>
										</div>
										<ActivityHeatmapGrid days={snapshot.heatmap12Weeks} compact />
									</section>

									{/* Read-Only Flashcards Due Card (shown gracefully only when enabled & available) */}
									{snapshot.flashcards.enabled && snapshot.flashcards.available && (
										<section
											data-testid="dashboard-flashcards-card"
											className="rounded-xl border border-border/70 bg-card px-5 py-4 flex items-center justify-between gap-3"
										>
											<div className="flex items-center gap-3 min-w-0">
												<LayersIcon className="size-4 shrink-0 text-muted-foreground" />
												<div className="min-w-0">
													<p className="text-sm font-medium text-foreground">
														{snapshot.flashcards.dueNow > 0
															? `${snapshot.flashcards.dueNow} flashcard${snapshot.flashcards.dueNow === 1 ? "" : "s"} due`
															: "Flashcards up to date"}
													</p>
													<p className="text-xs text-muted-foreground truncate">
														{snapshot.flashcards.totalCards} cards across {snapshot.flashcards.decks.length} deck
														{snapshot.flashcards.decks.length === 1 ? "" : "s"}
													</p>
												</div>
											</div>
											<Button asChild size="xs" variant={snapshot.flashcards.dueNow > 0 ? "default" : "outline"}>
												<Link href="/plugins/flashcards/library">Review</Link>
											</Button>
										</section>
									)}

									{/* Compact Learning Profile Summary */}
									<Link
										href="/memory"
										className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-card px-5 py-3.5 transition-colors hover:border-border"
									>
										<div className="flex items-center gap-3 min-w-0">
											<BookOpenCheckIcon className="size-4 shrink-0 text-muted-foreground" />
											<div className="min-w-0">
												<p className="text-sm font-medium text-foreground">Learning Profile</p>
												<p className="text-xs text-muted-foreground">
													{snapshot.memorySummary.consolidated} confident ·{" "}
													{snapshot.memorySummary.provisional} getting there ·{" "}
													{snapshot.memorySummary.activeWatchpoints} to improve
												</p>
											</div>
										</div>
										<ArrowRightIcon className="size-4 shrink-0 text-muted-foreground" />
									</Link>
								</div>
							</div>

							{/* BOTTOM ACTION FOCUS: What should I do next? */}
							<section
								data-testid="dashboard-next-actions"
								className="rounded-xl border border-border/70 bg-card p-5 space-y-4"
							>
								<div className="flex flex-wrap items-center justify-between gap-3">
									<div>
										<h2 className="text-base font-medium">What to do next</h2>
										<p className="text-xs text-muted-foreground">
											Pick how much time you have right now for focused, high-value study steps.
										</p>
									</div>
									<div className="inline-flex items-center gap-1 rounded-lg border border-border bg-background p-0.5">
										<ClockIcon className="ml-2 size-3.5 text-muted-foreground" />
										{BUDGETS.map((m) => (
											<button
												key={m}
												type="button"
												data-testid={`budget-${m}`}
												onClick={() => setBudget(m)}
												className={cn(
													"min-h-10 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 rounded-md px-3 py-1 text-xs font-medium transition-colors",
													budget === m ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
												)}
											>
												{m} min
											</button>
										))}
									</div>
								</div>

								{visibleRecommendations.length === 0 ? (
									<div className="rounded-lg border border-dashed border-border p-5 text-center space-y-2 text-xs text-muted-foreground">
										<p>You&apos;ve skipped or finished all suggestions for this time budget.</p>
										{skippedIds.size > 0 && (
											<button
												type="button"
												onClick={handleResetSkips}
												className="underline hover:text-foreground"
											>
												Show skipped suggestions again
											</button>
										)}
									</div>
								) : (
									<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
										{visibleRecommendations.map((action) => (
											<div
												key={action.id}
												className="flex flex-col justify-between gap-3 rounded-xl border border-border/60 bg-background/60 p-4"
											>
												<div className="space-y-1.5">
													<div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
														<span>{action.subject ?? "Study Step"}</span>
														<span>~{action.estimatedMinutes} min</span>
													</div>
													<h3 className="text-sm font-medium leading-snug text-foreground">
														{action.title}
													</h3>
													<p className="text-xs text-muted-foreground leading-relaxed">
														{action.reason}
													</p>
												</div>

												<div className="flex items-center gap-2 pt-1">
													<Button
														type="button"
														size="sm"
														disabled={launchingId === action.id}
														onClick={() => void startAction(action)}
														className="flex-1 min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11"
													>
														{launchingId === action.id ? "Starting…" : "Start"}
													</Button>
													<Button
														type="button"
														size="sm"
														variant="outline"
														title="Skip for now"
														aria-label={`Skip ${action.title}`}
														onClick={() => handleSkipAction(action.id)}
														className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 px-2.5"
													>
														<SkipForwardIcon className="size-3.5" />
													</Button>
												</div>
											</div>
										))}
									</div>
								)}
							</section>

							{/* Recent Sessions */}
							{snapshot.recentSessions.length > 0 && (
								<section className="space-y-2.5">
									<h2 className="text-xs font-medium uppercase tracking-widest text-muted-foreground">
										Continue a Recent Session
									</h2>
									<div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
										{snapshot.recentSessions.map((chat) => (
											<Link
												key={chat.id}
												href={`/chat/${chat.id}`}
												className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-card px-4 py-3 transition-colors hover:border-border"
											>
												<span className="truncate text-sm font-medium text-foreground">
													{chat.title}
												</span>
												<span className="shrink-0 text-xs text-muted-foreground">
													{chat.kind === "practice" ? "Practice" : "Teach"}
												</span>
											</Link>
										))}
									</div>
								</section>
							)}
						</>
					)}
				</div>
			</main>
		</div>
	);
}
