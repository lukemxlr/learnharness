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

import { useCallback, useMemo, useRef, useState } from "react";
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
import { savedSlotsConfigured, strongKeyless } from "@/components/setup-cta";
import { SetupDialog } from "@/components/setup-dialog";
import { formatDaysCountdown, formatShortDate, MASTERY_VISUALS } from "@/components/ui/study-format";
import { dueFlashcardsHref, type DashboardSnapshot, type RecommendedAction, type TimeBudgetMinutes } from "@/src/core";
import { cn } from "@/lib/utils";
import { subjectMotifFor } from "./subject-motif";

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
	const needsAiSetup = !!modelCatalog && (!savedSlotsConfigured(modelCatalog.slots) || strongKeyless(modelCatalog));

	const [skipping, setSkipping] = useState(false);
	const [skipError, setSkipError] = useState<string | null>(null);
	const [skipRetry, setSkipRetry] = useState<(() => void) | null>(null);

	const visibleRecommendations = useMemo(() => {
		const list = snapshot.recommendationsByBudget[String(budget) as "10" | "25" | "45"] ?? [];
		return list.filter((item) => !skippedIds.has(item.id)).slice(0, 3);
	}, [snapshot.recommendationsByBudget, budget, skippedIds]);

	const requestId = useRef(0);
	const pendingSkips = useRef<Set<string> | null>(null);
	const refresh = useCallback(async (nextSkipped?: Set<string>) => {
		const id = ++requestId.current;
		if (nextSkipped) pendingSkips.current = nextSkipped;
		const pending = pendingSkips.current;
		const skip = [...(pending ?? skippedIds)].join(",");
		setRefreshing(true);
		setSkipping(!!pending);
		try {
			const res = await fetch(skip ? `/api/dashboard?skip=${encodeURIComponent(skip)}` : "/api/dashboard", { cache: "no-store" });
			if (!res.ok) throw new Error();
			const data = await res.json() as DashboardSnapshot;
			if (id !== requestId.current) return;
			setSnapshot(data);
			if (pending) setSkippedIds(pending);
			setRefreshError(null);
			setSkipError(null);
			setSkipRetry(null);
		} catch {
			if (id !== requestId.current) return;
			if (pending) {
				setSkipError("Could not load another suggestion right now. Your current suggestion was kept.");
				setSkipRetry(() => () => void refresh(pending));
			} else {
				setRefreshError("Could not refresh dashboard. Showing your last loaded view.");
			}
		} finally {
			if (id === requestId.current) {
				pendingSkips.current = null;
				setRefreshing(false);
				setSkipping(false);
			}
		}
	}, [skippedIds]);

	useServerEvent("learner-memory-changed", () => void refresh());
	useServerEvent("goals-changed", () => void refresh());
	useServerEvent("activity-index-changed", () => void refresh());
	useServerEvent("chats-changed", () => void refresh());
	useServerEvent("exam-sim-changed", () => void refresh());
	useServerEvent("plugin-message", () => void refresh());
	useServerResync(() => void refresh());

	function handleSkipAction(actionId: string) {
		const nextSkipped = new Set([...skippedIds, actionId]);
		void refresh(nextSkipped);
	}

	function handleResetSkips() {
		const empty = new Set<string>();
		void refresh(empty);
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
		<div className="study-page study-today flex h-dvh flex-col bg-background text-foreground font-sans">
			<TopBar>
				<h1 className="font-title text-2xl sm:text-3xl tracking-tight truncate">Today</h1>
				{!snapshot.isColdStart && (
					<nav aria-label="Free study" className="ml-auto flex gap-1">
						<Link prefetch={false} href="/chat/new" className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium hover:bg-accent"><BookOpenIcon className="size-4" />Learn</Link>
						<Link prefetch={false} href="/chat/new?mode=practice" className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium hover:bg-accent"><DumbbellIcon className="size-4" />Practice</Link>
					</nav>
				)}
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
									className="min-h-11 min-w-11"
								>
									{refreshing ? "Refreshing…" : "Retry"}
								</Button>
								<Button
									type="button"
									size="xs"
									variant="ghost"
									onClick={() => setRefreshError(null)}
									className="min-h-11 min-w-11"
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
										className="min-h-11 min-w-11"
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
									className="min-h-11 min-w-11"
								>
									Dismiss
								</Button>
							</div>
						</div>
					)}

					{needsAiSetup && !snapshot.isColdStart && (
						<div data-testid="dashboard-ai-setup-banner" className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
							<p>Connect your tutor to continue lessons and practice.</p>
							<Button onClick={() => setSetupOpen(true)} className="study-primary min-h-11">Set up tutor</Button>
						</div>
					)}

					{snapshot.isColdStart ? (
						<section data-testid="dashboard-cold-start" className="study-start mx-auto max-w-4xl">
							<div className="flex items-center justify-between gap-6 py-8 sm:py-12">
								<div className="max-w-lg">
									<h2 className="font-title text-balance tracking-tight">What would you like to study?</h2>
									{needsAiSetup ? (
										<div data-testid="dashboard-ai-setup-banner">
											<p className="my-5 max-w-sm text-lg text-muted-foreground">Connect a subscription or an API key to learn and practice with your tutor.</p>
											<Button onClick={() => setSetupOpen(true)} className="study-primary min-h-12 gap-3 px-5">
												Set up tutor <ArrowRightIcon />
											</Button>
										</div>
									) : (
										<p className="mt-4 text-lg text-muted-foreground">Start with a question or a problem. You can make a plan later.</p>
									)}
								</div>
								<StudyOrbit />
							</div>
							<div className="divide-y border-y">
								{[
									{ href: "/chat/new", Icon: BookOpenIcon, title: "Learn", detail: "Ask a question and work through an example with your tutor.", action: "Start a lesson" },
									{ href: "/chat/new?mode=practice", Icon: DumbbellIcon, title: "Practice", detail: "Try a problem on your own and ask for hints when you need them.", action: "Start practicing" },
									{ href: "/exams", Icon: GraduationCapIcon, title: "Make a study plan", detail: "Set a goal and turn your materials into a study schedule.", action: "Plan for an exam or goal" },
								].map(({ href, Icon, title, detail, action }) => (
									<Link prefetch={false} key={href} href={href} className="group flex items-center gap-4 py-5 sm:gap-6 sm:px-3 transition-colors hover:bg-accent/40">
										<Icon className="size-6 shrink-0 text-[var(--study-ink)]" strokeWidth={1.6} />
										<span className="flex-1 sm:grid sm:grid-cols-[32%_1fr] sm:items-center sm:gap-3">
											<span className="block text-xl font-semibold">{title}</span>
											<span className="text-lg text-muted-foreground">{detail}</span>
										</span>
										<span className="sr-only">{action}</span>
										<ArrowRightIcon className="size-5 transition-transform group-hover:translate-x-1" />
									</Link>
								))}
							</div>
						</section>
					) : (
						<>
							{/* ZONE 1 (TOP HERO): What should I study right now? Always above the fold on Desktop & iPad Split View */}
							<section
								data-testid="dashboard-next-actions"
								className="space-y-5"
							>
								<div className="flex flex-wrap items-center justify-between gap-3">
									<div className="space-y-0.5">
										<h2 className="font-title text-2xl tracking-tight text-foreground">What to study next</h2>
										<p className="text-sm text-muted-foreground">
											How much time do you have?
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
													"min-h-11 rounded-lg px-3 py-1 text-xs font-medium transition-colors",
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
													className="min-h-11 min-w-11"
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
												className="min-h-11 rounded-md px-2 text-muted-foreground hover:text-foreground"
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
													<Link prefetch={false} href="/chat/new?mode=practice">Start Practice Problems</Link>
												</Button>
											</>
										)}
									</div>
								) : (
									<div className="space-y-2.5">
										{/* #1 Highlighted Hero Recommendation — the single high-contrast primary CTA */}
										<div className="study-focus flex flex-col justify-between gap-5 rounded-xl p-5 sm:flex-row sm:items-center sm:p-8">
											<div className="min-w-0 flex-1 space-y-1.5">
												<div className="flex flex-wrap items-center gap-2 text-xs">
													<span className="font-mono font-medium text-[var(--study-ink)]">
														Up next · ~{heroRecommendation.estimatedMinutes} min
													</span>
													{heroRecommendation.subject && (
														<span className="text-foreground/75">{heroRecommendation.subject}</span>
													)}
													{heroRecommendation.estimatedMinutes <= budget ? (
														<span className="sr-only">
															(fits your {budget} min slot)
														</span>
													) : (
														<span className="text-warning">
															(No remaining option fits {budget} min. Start only if you have extra time.)
														</span>
													)}
												</div>
												<h3 className="font-title text-2xl sm:text-3xl leading-snug text-foreground [overflow-wrap:anywhere]">
													{heroRecommendation.title}
												</h3>
												<p className="max-w-prose text-base leading-relaxed text-foreground/90">
													{heroRecommendation.reason}
												</p>
											</div>

											{subjectMotifFor(heroRecommendation.subject) === "math" && <HeroMathMotif />}

											<div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-stretch">
												<Button
													type="button"
													size="sm"
													disabled={launchingId === heroRecommendation.id}
													onClick={() => void startAction(heroRecommendation)}
													variant={needsAiSetup ? "outline" : "default"}
													className={cn("flex-1 sm:flex-none min-h-11 px-5 gap-1.5 font-medium", !needsAiSetup && "study-primary")}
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
														className="min-h-11 px-3 text-xs"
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
													className="min-h-11 text-xs text-muted-foreground hover:text-foreground"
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
														className="flex items-center justify-between gap-3 px-1 py-2"
													>
														<div className="min-w-0 flex-1 space-y-0.5">
															<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
																<span>{action.subject ?? "Alternative"}</span>
																<span>·</span>
																<span className="tabular-nums">~{action.estimatedMinutes} min</span>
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
																className="min-h-11 shrink-0 px-3.5 text-xs"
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
																	className="min-h-11 shrink-0 px-3 text-xs"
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
									<div className="flex items-center justify-between gap-3 border-t border-border pt-4">
										<div className="grid min-w-0 gap-1 text-muted-foreground">
											<span className="text-xs font-medium uppercase tracking-wide">
												Continue last session:
											</span>
											<span className="line-clamp-2 font-semibold text-foreground [overflow-wrap:anywhere]">{latestSession.title}</span>
											{latestSession.updatedAt && (
												<span className="text-xs text-muted-foreground">
													{formatShortDate(latestSession.updatedAt)}
												</span>
											)}
										</div>
										<Link
											prefetch={false}
											href={`/chat/${latestSession.id}`}
											aria-label={`Resume ${latestSession.title}`}
											className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium text-foreground hover:bg-accent"
										>
											<span>Resume</span>
											<ArrowRightIcon className="size-3.5" />
										</Link>
									</div>
								)}
							</section>

							{/* ZONE 2: Calm 2-Column Cockpit (Exams & Goals + Activity & Profile Snapshot) */}
							<div className="grid grid-cols-1 gap-7 xl:grid-cols-[1.15fr_1fr]">
								{/* Exams & Learning Goals */}
								<section className="border-t pt-3 space-y-4">
									<div className="flex items-center justify-between gap-2">
										<div className="flex items-center gap-2">
											<GraduationCapIcon className="size-4 text-muted-foreground" />
											<h2 className="text-xl font-semibold text-foreground">Exams &amp; Goals</h2>
										</div>
										<Link
											prefetch={false}
											href="/exams"
											className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 -mr-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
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
												<Link prefetch={false} href="/exams">Plan for an Exam</Link>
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
														prefetch={false}
														key={goal.id}
														href={`/exams/${goal.id}`}
														className="block rounded-lg bg-card p-4 transition-colors hover:bg-accent space-y-2.5"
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
									<section className="border-t pt-3 space-y-3">
										<div className="flex items-center justify-between gap-2">
											<div className="flex items-center gap-2">
												<CalendarDaysIcon className="size-4 text-muted-foreground" />
												<h2 className="text-xl font-semibold text-foreground">Recent Activity</h2>
											</div>
											<Link
												prefetch={false}
												href="/activity"
												className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 -mr-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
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
												<Link prefetch={false} href={snapshot.flashcards.dueNow ? dueFlashcardsHref : "/plugins/flashcards/library"}>{snapshot.flashcards.dueNow ? "Review due" : "Open cards"}</Link>
											</Button>
										</section>
									)}

									<Link
										prefetch={false}
										href="/memory"
										className="block rounded-2xl border border-border/60 bg-card/80 p-5 transition-colors hover:border-border space-y-3"
									>
										<div className="flex items-center justify-between gap-3">
											<div className="flex items-center gap-2 min-w-0">
												<BookOpenCheckIcon className="size-4 shrink-0 text-muted-foreground" />
												<span className="text-base font-semibold text-foreground">Skills &amp; weak spots</span>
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

/** Subtle geometric line motif for explicit Mathematics recommendations on Today. */
function HeroMathMotif() {
	return (
		<svg
			viewBox="0 0 120 84"
			aria-hidden="true"
			data-testid="hero-subject-motif"
			data-subject-motif="math"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.25"
			strokeLinecap="round"
			strokeLinejoin="round"
			className="study-focus-motif pointer-events-none h-20 w-28 shrink-0 select-none text-[var(--study-ink)]/50"
		>
			{/* Coordinate axes */}
			<path d="M12 68H110M24 10V76" opacity="0.45" />
			{/* Unit arc & construction geometry */}
			<circle cx="56" cy="48" r="20" strokeDasharray="2.5 3.5" opacity="0.55" />
			{/* Smooth curve and tangent line */}
			<path d="M16 64C34 62 46 50 58 34C70 18 86 16 104 20" strokeWidth="1.5" opacity="0.85" />
			<path d="M36 58L82 14" opacity="0.6" />
			<circle cx="58" cy="34" r="2.75" fill="currentColor" />
		</svg>
	);
}

/** The two points of the workspace mark on a tilted orbital diagram. */
function StudyOrbit() {
	return (
		<svg viewBox="-145 -125 290 250" aria-hidden="true" fill="none" stroke="currentColor"
			className="hidden w-[36%] shrink-0 text-[var(--study-ink)] sm:block">
			<g transform="rotate(-23)">
				<circle r="88" opacity=".65" />
				{Array.from({ length: 72 }, (_, i) => (
					<path key={i} transform={`rotate(${i * 5})`} d={i % 6 ? "M0 94v3" : "M0 92v9"} opacity=".6" />
				))}
				<path d="M0 -120V120 M-135 0H135" strokeDasharray="3 5" opacity=".55" />
				{[28, 55, 76].map(rx => <ellipse key={rx} rx={rx} ry="88" opacity=".45" />)}
				<ellipse rx="88" ry="27" opacity=".6" />
				<ellipse rx="142" ry="36" strokeWidth="1.5" />
				<circle cx="-108" cy="23.4" r="9" fill="currentColor" />
				<circle cx="108" cy="-23.4" r="9" fill="var(--background)" strokeWidth="2" />
			</g>
		</svg>
	);
}
