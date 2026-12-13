"use client";

/**
 * M4 Student-Friendly Dashboard (Default Start Page on `/`).
 *
 * Action-first hierarchy on Desktop AND iPad (Portrait / Landscape / Split View):
 * 1. "What to study next" at the VERY TOP with time-budget selector (10m | 25m | 45m),
 *    ONE highlighted hero recommendation fitting the selected budget, up to 2 quiet
 *    alternatives, plus a compact "Continue where you left off" shortcut when a recent session exists.
 * 2. Calm 2-column Cockpit below: Upcoming Exams & Goals (with clear status legend)
 *    + Recent Activity (12-week heatmap) + Learning Profile summary (+ Flashcards only when cards exist).
 * 3. Clean 3-path Cold Start focused on student goals (no redundant TopBar buttons or dead-end empty graph).
 */

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	ArrowRightIcon,
	BookOpenCheckIcon,
	BookOpenIcon,
	CalendarDaysIcon,
	ClockIcon,
	DumbbellIcon,
	GraduationCapIcon,
	LayersIcon,
	PlayIcon,
	RotateCcwIcon,
} from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { ActivityHeatmapGrid } from "@/components/activity/heatmap-grid";
import { StatusSegmentBar, StatusSegmentLegend } from "@/components/exams/status-segment-bar";
import { useModelCatalog } from "@/components/model-catalog";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { savedSlotsConfigured } from "@/components/setup-cta";
import { SetupDialog } from "@/components/setup-dialog";
import { formatDaysCountdown, formatShortDate, MASTERY_VISUALS } from "@/components/ui/study-format";
import type { DashboardSnapshot, RecommendedAction, TimeBudgetMinutes } from "@/src/core";
import { cn } from "@/lib/utils";

const BUDGETS: readonly TimeBudgetMinutes[] = [10, 25, 45];

export function DashboardPage({ initialSnapshot }: { initialSnapshot: DashboardSnapshot }) {
	const router = useRouter();
	const [snapshot, setSnapshot] = useState<DashboardSnapshot>(initialSnapshot);
	const [budget, setBudget] = useState<TimeBudgetMinutes>(25);
	const [skippedIds, setSkippedIds] = useState<Set<string>>(() => new Set());
	const [launchingId, setLaunchingId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [failedAction, setFailedAction] = useState<RecommendedAction | null>(null);
	const [refreshError, setRefreshError] = useState<string | null>(null);
	const [refreshing, setRefreshing] = useState(false);
	const [setupOpen, setSetupOpen] = useState(false);
	const { catalog: modelCatalog } = useModelCatalog();
	const needsAiSetup = !!modelCatalog && !savedSlotsConfigured(modelCatalog.slots);

	const refresh = useCallback(async () => {
		setRefreshing(true);
		try {
			const res = await fetch("/api/dashboard", { cache: "no-store" });
			if (!res.ok) {
				setRefreshError("Could not refresh dashboard — showing your last loaded view.");
				return;
			}
			setSnapshot((await res.json()) as DashboardSnapshot);
			setRefreshError(null);
		} catch {
			setRefreshError("Could not refresh dashboard — showing your last loaded view.");
		} finally {
			setRefreshing(false);
		}
	}, []);

	useServerEvent("learner-memory-changed", () => void refresh());
	useServerEvent("goals-changed", () => void refresh());
	useServerEvent("activity-index-changed", () => void refresh());
	useServerEvent("chats-changed", () => void refresh());
	useServerEvent("exam-sim-changed", () => void refresh());
	useServerEvent("plugin-message", () => void refresh());
	useServerResync(() => void refresh());

	const [skipping, setSkipping] = useState(false);
	const [skipError, setSkipError] = useState<string | null>(null);
	const [skipRetry, setSkipRetry] = useState<(() => void) | null>(null);

	const visibleRecommendations = useMemo(() => {
		const list = snapshot.recommendationsByBudget[String(budget) as "10" | "25" | "45"] ?? [];
		return list.filter((item) => !skippedIds.has(item.id)).slice(0, 3);
	}, [snapshot.recommendationsByBudget, budget, skippedIds]);

	const fetchRecommendationsWithSkips = useCallback(async (nextSkipped: Set<string>): Promise<boolean> => {
		setSkipping(true);
		setSkipError(null);
		setSkipRetry(null);
		try {
			const skipParam = [...nextSkipped].join(",");
			const url = skipParam
				? `/api/learner/recommendations?skip=${encodeURIComponent(skipParam)}`
				: "/api/learner/recommendations";
			const res = await fetch(url, { cache: "no-store" });
			if (!res.ok) {
				setSkipError("Could not load another suggestion right now. Your current suggestion was kept.");
				setSkipRetry(() => () => void fetchRecommendationsWithSkips(nextSkipped));
				return false;
			}
			const data = (await res.json().catch(() => ({}))) as {
				recommendations?: DashboardSnapshot["recommendationsByBudget"];
			};
			if (!data.recommendations) {
				setSkipError("Received an unexpected response while refreshing suggestions. Please retry.");
				setSkipRetry(() => () => void fetchRecommendationsWithSkips(nextSkipped));
				return false;
			}
			setSkippedIds(nextSkipped);
			setSnapshot((prev) => ({ ...prev, recommendationsByBudget: data.recommendations! }));
			return true;
		} catch {
			setSkipError("Network error while loading another suggestion. Check your connection and retry.");
			setSkipRetry(() => () => void fetchRecommendationsWithSkips(nextSkipped));
			return false;
		} finally {
			setSkipping(false);
		}
	}, []);

	function handleSkipAction(actionId: string) {
		const nextSkipped = new Set([...skippedIds, actionId]);
		void fetchRecommendationsWithSkips(nextSkipped);
	}

	function handleResetSkips() {
		const empty = new Set<string>();
		void fetchRecommendationsWithSkips(empty);
	}

	async function startAction(action: RecommendedAction, opts?: { fresh?: boolean }) {
		setLaunchingId(action.id);
		setError(null);
		setFailedAction(null);
		try {
			if (action.launch.type === "navigate") {
				router.push(action.launch.href);
				return;
			}
			const goalId = action.launch.learningContext?.goalId ?? action.goalId;
			let fallbackLearningContext = action.launch.learningContext;
			if (goalId) {
				const intent = action.launch.learningContext?.sessionIntent;
				const mode =
					intent === "practice" ||
					intent === "blind_retest" ||
					intent === "contrast_drill" ||
					intent === "refresh_check"
						? intent
						: action.launch.kind === "practice"
							? "practice"
							: "teach";
				const goalRes = await fetch(`/api/goals/${encodeURIComponent(goalId)}/sessions`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						...(action.launch.learningContext?.roadmapNodeId
							? { nodeId: action.launch.learningContext.roadmapNodeId }
							: action.roadmapNodeId
								? { nodeId: action.roadmapNodeId }
								: {}),
						mode,
						...(opts?.fresh ? { fresh: true } : {}),
						title: action.launch.title,
						openingPrompt: action.launch.openingPrompt,
						competencyIds: action.launch.learningContext?.competencyIds,
						hiddenWatchpointIds: action.launch.learningContext?.hiddenWatchpointIds,
					}),
				});
				if (goalRes.ok) {
					const launched = (await goalRes.json()) as { chatId: string; openingPrompt?: string; resumed?: boolean };
					if (launched.openingPrompt) stashOpeningPrompt(launched.chatId, launched.openingPrompt, launched.resumed);
					router.push(`/chat/${launched.chatId}`);
					return;
				}
				if (goalRes.status !== 404) {
					const payload = (await goalRes.json().catch(() => ({}))) as { error?: string };
					setFailedAction(action);
					setError(payload.error ?? `Could not start "${action.title}" (HTTP ${goalRes.status}). Please try again.`);
					return;
				}
				// Goal was deleted: strip dead goal references from the fallback free session and refresh.
				const restContext = { ...(action.launch.learningContext ?? {}) };
				delete restContext.goalId;
				delete restContext.roadmapNodeId;
				fallbackLearningContext = restContext;
				void refresh();
			}
			const res = await fetch("/api/chats", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					title: action.launch.title,
					kind: action.launch.kind,
					learningContext: fallbackLearningContext,
				}),
			});
			if (!res.ok) {
				const payload = (await res.json().catch(() => ({}))) as { error?: string };
				setFailedAction(action);
				setError(
					payload.error ??
						(res.status === 400 || res.status === 503
							? "Could not start this session — check your AI provider in Settings or try again."
							: `Could not start "${action.title}" (HTTP ${res.status}). Please try again.`),
				);
				return;
			}
			const created = (await res.json()) as { id: string };
			stashOpeningPrompt(created.id, action.launch.openingPrompt);
			router.push(`/chat/${created.id}`);
		} catch {
			setFailedAction(action);
			setError("Could not reach the server. Check your connection and try again.");
		} finally {
			setLaunchingId(null);
		}
	}

	const topGoals = [...snapshot.exams, ...snapshot.learningGoals].slice(0, 4);
	const heroRecommendation = visibleRecommendations[0] ?? null;
	const alternativeRecommendations = visibleRecommendations.slice(1, 3);
	const latestSession = snapshot.recentSessions[0] ?? null;
	const showFlashcards =
		snapshot.flashcards.enabled &&
		snapshot.flashcards.available &&
		(snapshot.flashcards.totalCards > 0 || snapshot.flashcards.dueNow > 0);

	return (
		<div className="flex h-dvh flex-col bg-background text-foreground font-sans">
			<TopBar>
				<h1 className="font-title text-2xl sm:text-3xl tracking-tight truncate">Dashboard</h1>
			</TopBar>

			<main className="flex-1 overflow-y-auto px-5 py-5 sm:px-6 sm:py-6">
				<div className="mx-auto max-w-5xl space-y-6">
					{refreshError && (
						<div
							role="alert"
							data-testid="dashboard-refresh-error"
							className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-4 py-2.5 text-sm text-foreground"
						>
							<span>{refreshError}</span>
							<div className="flex items-center gap-2">
								<Button
									type="button"
									size="xs"
									variant="outline"
									disabled={refreshing}
									onClick={() => void refresh()}
									className="[@media(pointer:coarse)]:min-h-11"
								>
									{refreshing ? "Refreshing…" : "Retry"}
								</Button>
								<Button
									type="button"
									size="xs"
									variant="ghost"
									onClick={() => setRefreshError(null)}
									className="[@media(pointer:coarse)]:min-h-11"
								>
									Dismiss
								</Button>
							</div>
						</div>
					)}

					{error && (
						<div
							role="alert"
							className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-card px-4 py-3 text-sm text-destructive"
						>
							<span>{error}</span>
							<div className="flex items-center gap-2">
								{failedAction && (
									<Button
										type="button"
										size="xs"
										variant="outline"
										disabled={launchingId !== null}
										onClick={() => void startAction(failedAction)}
										className="[@media(pointer:coarse)]:min-h-11"
									>
										Retry
									</Button>
								)}
								<Button
									type="button"
									size="xs"
									variant="ghost"
									onClick={() => {
										setError(null);
										setFailedAction(null);
									}}
									className="[@media(pointer:coarse)]:min-h-11"
								>
									Dismiss
								</Button>
							</div>
						</div>
					)}

					{needsAiSetup && (
						<div
							data-testid="dashboard-ai-setup-banner"
							className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-foreground/20 bg-card px-4 py-3 text-sm"
						>
							<div className="space-y-0.5">
								<p className="font-medium text-foreground">Connect an AI provider to get started</p>
								<p className="text-xs text-muted-foreground">
									Connect ChatGPT, Claude, or an API key once so your tutor, practice coach, and study planner are ready.
								</p>
							</div>
							<Button
								type="button"
								size="sm"
								onClick={() => setSetupOpen(true)}
								className="min-h-10 [@media(pointer:coarse)]:min-h-11 shrink-0"
							>
								Set up AI provider
							</Button>
						</div>
					)}

					{snapshot.isColdStart ? (
						<section
							data-testid="dashboard-cold-start"
							className="rounded-2xl border border-border/60 bg-card/85 p-6 sm:p-8 space-y-6"
						>
							<div className="space-y-2">
								<h2 className="font-title text-2xl sm:text-3xl tracking-tight">Welcome to LearnHarness</h2>
								<p className="max-w-xl text-sm sm:text-base text-muted-foreground leading-relaxed">
									Choose how you want to start today. As you learn and practice, your dashboard automatically organizes your exams, study progress, and next best review steps.
								</p>
							</div>
							<div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
								<Link
									href="/exams"
									className="group flex flex-col justify-between gap-4 rounded-xl border border-foreground/25 bg-background/70 p-5 transition-colors hover:border-foreground/50 hover:bg-background"
								>
									<div className="space-y-2">
										<div className="flex size-10 items-center justify-center rounded-lg bg-accent text-foreground">
											<GraduationCapIcon className="size-5" />
										</div>
										<p className="text-base font-semibold text-foreground">Plan an Exam or Goal</p>
										<p className="text-sm text-muted-foreground leading-relaxed">
											Chat with your AI Study Plan Coach, attach lecture slides or syllabi, and build a clear roadmap.
										</p>
									</div>
									<span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
										<span>Set up a plan</span>
										<ArrowRightIcon className="size-4 transition-transform group-hover:translate-x-0.5" />
									</span>
								</Link>

								<Link
									href="/chat/new"
									className="group flex flex-col justify-between gap-4 rounded-xl border border-border/60 bg-background/50 p-5 transition-colors hover:border-border hover:bg-background/80"
								>
									<div className="space-y-2">
										<div className="flex size-10 items-center justify-center rounded-lg bg-accent/70 text-foreground">
											<BookOpenIcon className="size-5" />
										</div>
										<p className="text-base font-semibold text-foreground">Learn a Topic</p>
										<p className="text-sm text-muted-foreground leading-relaxed">
											Understand any concept step-by-step with clear explanations, examples, and quick check-ins.
										</p>
									</div>
									<span className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground group-hover:text-foreground">
										<span>Start a lesson</span>
										<ArrowRightIcon className="size-4 transition-transform group-hover:translate-x-0.5" />
									</span>
								</Link>

								<Link
									href="/chat/new?mode=practice"
									className="group flex flex-col justify-between gap-4 rounded-xl border border-border/60 bg-background/50 p-5 transition-colors hover:border-border hover:bg-background/80"
								>
									<div className="space-y-2">
										<div className="flex size-10 items-center justify-center rounded-lg bg-accent/70 text-foreground">
											<DumbbellIcon className="size-5" />
										</div>
										<p className="text-base font-semibold text-foreground">Practice Problems</p>
										<p className="text-sm text-muted-foreground leading-relaxed">
											Test yourself on fresh problems with adaptive hints and track what you can solve on your own.
										</p>
									</div>
									<span className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground group-hover:text-foreground">
										<span>Start practicing</span>
										<ArrowRightIcon className="size-4 transition-transform group-hover:translate-x-0.5" />
									</span>
								</Link>
							</div>
						</section>
					) : (
						<>
							{/* ZONE 1 (TOP HERO): What should I study right now? Always above the fold on Desktop & iPad Split View */}
							<section
								data-testid="dashboard-next-actions"
								className="rounded-2xl border border-border/60 bg-card/90 p-5 sm:p-6 space-y-4"
							>
								<div className="flex flex-wrap items-center justify-between gap-3">
									<div className="space-y-0.5">
										<h2 className="text-lg font-semibold tracking-tight text-foreground">What to study next</h2>
										<p className="text-sm text-muted-foreground">
											Pick your available time and start one focused step.
										</p>
									</div>
									<div
										role="group"
										aria-label="Study time budget"
										className="inline-flex items-center gap-1 rounded-xl border border-border/70 bg-background/80 p-1"
									>
										<ClockIcon className="ml-2 mr-0.5 size-3.5 text-muted-foreground" />
										{BUDGETS.map((m) => (
											<button
												key={m}
												type="button"
												data-testid={`budget-${m}`}
												aria-pressed={budget === m}
												onClick={() => setBudget(m)}
												className={cn(
													"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-lg px-3 py-1 text-xs font-medium transition-colors",
													budget === m
														? "bg-accent text-foreground shadow-xs"
														: "text-muted-foreground hover:text-foreground",
												)}
											>
												{m} min
											</button>
										))}
									</div>
								</div>

								{skipError && (
									<div
										role="alert"
										data-testid="dashboard-skip-error"
										className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-background/80 px-3.5 py-2.5 text-xs text-destructive"
									>
										<span>{skipError}</span>
										<div className="flex items-center gap-2">
											{skipRetry && (
												<Button
													type="button"
													size="xs"
													variant="outline"
													disabled={skipping}
													onClick={skipRetry}
													className="[@media(pointer:coarse)]:min-h-11"
												>
													{skipping ? "Retrying…" : "Retry"}
												</Button>
											)}
											<button
												type="button"
												onClick={() => {
													setSkipError(null);
													setSkipRetry(null);
												}}
												className="min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-md px-2 text-muted-foreground hover:text-foreground"
											>
												Dismiss
											</button>
										</div>
									</div>
								)}

								{!heroRecommendation ? (
									<div className="rounded-xl border border-dashed border-border/80 bg-background/40 p-5 text-center space-y-2.5 text-sm text-muted-foreground">
										{skippedIds.size > 0 ? (
											<>
												<p>You&apos;ve skipped all suggestions for {budget} minutes.</p>
												<Button type="button" size="sm" variant="outline" onClick={handleResetSkips} className="gap-1.5">
													<RotateCcwIcon className="size-3.5" />
													<span>Show skipped suggestions</span>
												</Button>
											</>
										) : (
											<>
												<p>No study recommendations are available right now.</p>
												<Button asChild size="sm" variant="outline">
													<Link href="/chat/new?mode=practice">Start Practice Problems</Link>
												</Button>
											</>
										)}
									</div>
								) : (
									<div className="space-y-2.5">
										{/* #1 Highlighted Hero Recommendation — the single high-contrast primary CTA */}
										<div className="flex flex-col justify-between gap-4 rounded-xl border border-foreground/20 bg-background/75 p-4 sm:flex-row sm:items-center sm:p-5">
											<div className="min-w-0 flex-1 space-y-1.5">
												<div className="flex flex-wrap items-center gap-2 text-xs">
													<span className="rounded-full bg-accent px-2.5 py-0.5 font-medium text-foreground">
														Up next · ~{heroRecommendation.estimatedMinutes} min
													</span>
													{heroRecommendation.subject && (
														<span className="text-foreground/75">{heroRecommendation.subject}</span>
													)}
													{heroRecommendation.estimatedMinutes <= budget ? (
														<span className="text-muted-foreground">
															(fits your {budget} min slot)
														</span>
													) : (
														<span className="text-warning">
															(shortest option · over your {budget} min slot)
														</span>
													)}
												</div>
												<h3 className="text-base sm:text-lg font-semibold leading-snug text-foreground">
													{heroRecommendation.title}
												</h3>
												<p className="text-sm text-foreground/75 leading-relaxed">
													{heroRecommendation.reason}
												</p>
											</div>

											<div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-stretch">
												<Button
													type="button"
													size="sm"
													disabled={launchingId === heroRecommendation.id}
													onClick={() => void startAction(heroRecommendation)}
													className="flex-1 sm:flex-none min-h-11 px-5 gap-1.5 font-medium"
												>
													<PlayIcon className="size-3.5" />
													<span>
														{launchingId === heroRecommendation.id ? "Starting…" : heroRecommendation.resumable ? "Continue Learning" : "Start Now"}
													</span>
												</Button>
												{heroRecommendation.resumable && (
													<Button
														type="button"
														size="sm"
														variant="outline"
														disabled={launchingId === heroRecommendation.id}
														onClick={() => void startAction(heroRecommendation, { fresh: true })}
														className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 px-3 text-xs"
													>
														Start fresh
													</Button>
												)}
												<Button
													type="button"
													size="sm"
													variant="ghost"
													disabled={skipping}
													onClick={() => handleSkipAction(heroRecommendation.id)}
													className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 text-xs text-muted-foreground hover:text-foreground"
												>
													{skipping ? "Loading…" : "Show another"}
												</Button>
											</div>
										</div>

										{/* Quiet Secondary Alternatives (up to 2) — stacked 1-col on <lg so iPad Portrait never truncates titles */}
										{alternativeRecommendations.length > 0 && (
											<div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
												{alternativeRecommendations.map((action) => (
													<div
														key={action.id}
														className="flex items-center justify-between gap-3 rounded-xl border border-border/40 bg-background/45 px-4 py-3 transition-colors hover:border-border/80"
													>
														<div className="min-w-0 flex-1 space-y-0.5">
															<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
																<span>{action.subject ?? "Alternative"}</span>
																<span>·</span>
																<span className="font-mono">~{action.estimatedMinutes} min</span>
																{action.estimatedMinutes > budget && (
															<span className="text-warning">
																		· over {budget} min
																	</span>
																)}
															</div>
															<p className="line-clamp-2 text-sm font-medium leading-snug text-foreground">
																{action.title}
															</p>
														</div>
														<div className="flex shrink-0 flex-wrap items-center gap-1.5">
															<Button
																type="button"
																size="sm"
																variant="outline"
																disabled={launchingId === action.id}
																onClick={() => void startAction(action)}
																className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 shrink-0 px-3.5 text-xs"
															>
																{launchingId === action.id ? "Starting…" : action.resumable ? "Continue" : "Start"}
															</Button>
															{action.resumable && (
																<Button
																	type="button"
																	size="sm"
																	variant="ghost"
																	disabled={launchingId === action.id}
																	onClick={() => void startAction(action, { fresh: true })}
																	className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 shrink-0 px-3 text-xs"
																>
																	Start fresh
																</Button>
															)}
														</div>
													</div>
												))}
											</div>
										)}
									</div>
								)}

								{/* Compact "Continue where you left off" bar with session date */}
								{latestSession && (
									<div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3 text-sm">
										<div className="flex min-w-0 flex-wrap items-center gap-2 text-muted-foreground">
											<span className="shrink-0 text-xs font-medium uppercase tracking-wide">
												Continue last session:
											</span>
											<span className="truncate font-medium text-foreground">{latestSession.title}</span>
											{latestSession.updatedAt && (
												<span className="text-xs text-muted-foreground">
													· {formatShortDate(latestSession.updatedAt)}
												</span>
											)}
										</div>
										<Link
											href={`/chat/${latestSession.id}`}
											className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
										>
											<span>Resume</span>
											<ArrowRightIcon className="size-3.5" />
										</Link>
									</div>
								)}
							</section>

							{/* ZONE 2: Calm 2-Column Cockpit (Exams & Goals + Activity & Profile Snapshot) */}
							<div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.25fr_1fr]">
								{/* Exams & Learning Goals */}
								<section className="rounded-2xl border border-border/60 bg-card/80 p-5 space-y-4">
									<div className="flex items-center justify-between gap-2">
										<div className="flex items-center gap-2">
											<GraduationCapIcon className="size-4 text-muted-foreground" />
											<h2 className="text-base font-semibold text-foreground">Exams &amp; Goals</h2>
										</div>
										<Link
											href="/exams"
											className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-lg px-2 -mr-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
										>
											<span>View all</span>
											<ArrowRightIcon className="size-3.5" />
										</Link>
									</div>

									{topGoals.length === 0 ? (
										<div className="rounded-xl border border-dashed border-border/80 bg-background/40 p-5 text-center space-y-2.5">
											<p className="text-sm text-muted-foreground">
												No active exams or study plans yet.
											</p>
											<Button asChild size="sm" variant="outline">
												<Link href="/exams">Plan for an Exam</Link>
											</Button>
										</div>
									) : (
										<div className="space-y-3">
											<StatusSegmentLegend className="pb-0.5" />
											{topGoals.map(({ goal, readiness }) => {
												const coreTotal = readiness.dimensions.independentMastery.total;
												const totalTopics = goal.nodes.length;
												const confident = readiness.dimensions.independentMastery.consolidated;
												const dueTotal = readiness.dueCounts.blindRetest + readiness.dueCounts.refresh;
												return (
													<Link
														key={goal.id}
														href={`/exams/${goal.id}`}
														className="block rounded-xl border border-border/50 bg-background/55 p-4 transition-colors hover:border-border hover:bg-background/80 space-y-2.5"
													>
														<div className="flex items-start justify-between gap-2">
															<div className="min-w-0">
																<p className="truncate text-sm font-semibold text-foreground">
																	{goal.title}
																</p>
																<p className="mt-0.5 text-xs text-muted-foreground">
																	{goal.subject}
																	{totalTopics > 0
																		? ` · ${confident} of ${coreTotal} core topics confident`
																		: goal.draftPlan && goal.draftPlan.nodes.length > 0
																			? ` · Draft study plan ready (${goal.draftPlan.nodes.length} topics)`
																			: " · Study plan not set up yet"}
																	{dueTotal > 0 ? ` · ${dueTotal} ready to review` : ""}
																</p>
															</div>
															<span className="shrink-0 rounded-full border border-border/70 bg-card px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
																{formatDaysCountdown(readiness.daysRemaining, goal.kind)}
															</span>
														</div>
														<StatusSegmentBar statusCounts={readiness.statusCounts} />
													</Link>
												);
											})}
										</div>
									)}
								</section>

								{/* Right Column: Recent Activity + Learning Profile (+ Flashcards only when cards exist) */}
								<div className="space-y-4">
									<section className="rounded-2xl border border-border/60 bg-card/80 p-5 space-y-3">
										<div className="flex items-center justify-between gap-2">
											<div className="flex items-center gap-2">
												<CalendarDaysIcon className="size-4 text-muted-foreground" />
												<h2 className="text-base font-semibold text-foreground">Recent Activity</h2>
											</div>
											<Link
												href="/activity"
												className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-lg px-2 -mr-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
											>
												<span>Insights</span>
												<ArrowRightIcon className="size-3.5" />
											</Link>
										</div>
										<ActivityHeatmapGrid
											days={snapshot.heatmap12Weeks}
											rangeLabel="Last 12 weeks"
											compact
										/>
									</section>

									{showFlashcards && (
										<section
											data-testid="dashboard-flashcards-card"
											className="rounded-2xl border border-border/60 bg-card/80 px-5 py-4 flex items-center justify-between gap-3"
										>
											<div className="flex items-center gap-3 min-w-0">
												<LayersIcon className="size-4 shrink-0 text-muted-foreground" />
												<div className="min-w-0">
													<p className="text-sm font-semibold text-foreground">
														{snapshot.flashcards.dueNow > 0
															? `${snapshot.flashcards.dueNow} flashcard${snapshot.flashcards.dueNow === 1 ? "" : "s"} due`
															: "Flashcards up to date"}
													</p>
													<p className="text-xs text-muted-foreground truncate">
														{snapshot.flashcards.totalCards} card{snapshot.flashcards.totalCards === 1 ? "" : "s"} across{" "}
														{snapshot.flashcards.decks.length} deck{snapshot.flashcards.decks.length === 1 ? "" : "s"}
													</p>
												</div>
											</div>
											<Button asChild size="sm" variant={snapshot.flashcards.dueNow > 0 ? "default" : "outline"}>
												<Link href="/plugins/flashcards/library">Review</Link>
											</Button>
										</section>
									)}

									<Link
										href="/memory"
										className="block rounded-2xl border border-border/60 bg-card/80 p-5 transition-colors hover:border-border space-y-3"
									>
										<div className="flex items-center justify-between gap-3">
											<div className="flex items-center gap-2 min-w-0">
												<BookOpenCheckIcon className="size-4 shrink-0 text-muted-foreground" />
												<span className="text-base font-semibold text-foreground">Learning Profile</span>
											</div>
											<span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
												<span>Open</span>
												<ArrowRightIcon className="size-3.5" />
											</span>
										</div>
										<div className="flex flex-wrap gap-2 text-xs">
											{(snapshot.memorySummary.dueBlindRetests + snapshot.memorySummary.dueRefreshChecks) > 0 && (
												<span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-background/80 px-2.5 py-1 font-medium text-foreground">
													<ClockIcon className="size-3 text-foreground/80" />
													{snapshot.memorySummary.dueBlindRetests + snapshot.memorySummary.dueRefreshChecks} Ready to Review
												</span>
											)}
											<span
												className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium text-foreground"
												style={{
													backgroundColor: MASTERY_VISUALS.consolidated.softBg,
													borderColor: MASTERY_VISUALS.consolidated.softBorder,
												}}
											>
												<span className="size-2 rounded-full" style={{ backgroundColor: MASTERY_VISUALS.consolidated.color }} />
												{snapshot.memorySummary.consolidated} Confident
											</span>
											<span
												className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium text-foreground"
												style={{
													backgroundColor: MASTERY_VISUALS.provisional_independent.softBg,
													borderColor: MASTERY_VISUALS.provisional_independent.softBorder,
												}}
											>
												<span
													className="size-2 rounded-full"
													style={{ backgroundColor: MASTERY_VISUALS.provisional_independent.color }}
												/>
												{snapshot.memorySummary.provisional} Getting There
											</span>
											{(snapshot.memorySummary.withHints ?? 0) > 0 && (
												<span
													className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium text-foreground"
													style={{
														backgroundColor: MASTERY_VISUALS.with_hints.softBg,
														borderColor: MASTERY_VISUALS.with_hints.softBorder,
													}}
												>
													<span className="size-2 rounded-full" style={{ backgroundColor: MASTERY_VISUALS.with_hints.color }} />
													{snapshot.memorySummary.withHints} With Hints
												</span>
											)}
											<span
												className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium text-foreground"
												style={{
													backgroundColor: MASTERY_VISUALS.watchpoint.softBg,
													borderColor: MASTERY_VISUALS.watchpoint.softBorder,
												}}
											>
												<span className="size-2 rounded-full" style={{ backgroundColor: MASTERY_VISUALS.watchpoint.color }} />
												{snapshot.memorySummary.needsPractice ?? 0} Needs Practice
											</span>
											{snapshot.memorySummary.activeWatchpoints > 0 && (
												<span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-background/80 px-2.5 py-1 font-medium text-muted-foreground">
													{snapshot.memorySummary.activeWatchpoints} Open Weak Spot{snapshot.memorySummary.activeWatchpoints === 1 ? "" : "s"}
												</span>
											)}
										</div>
									</Link>
								</div>
							</div>
						</>
					)}
				</div>
			</main>
			<SetupDialog
				open={setupOpen}
				onClose={() => setSetupOpen(false)}
				onDone={() => setSetupOpen(false)}
			/>
		</div>
	);
}
