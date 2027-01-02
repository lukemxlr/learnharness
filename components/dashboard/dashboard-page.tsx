"use client";

import { DailyGoal } from "@/components/dashboard/daily-goal";
import { CelebrationBanner } from "@/components/dashboard/celebration-banner";
import { ReviewNoticeBanner } from "@/components/dashboard/review-notice-banner";
import { StudyModeBanner } from "@/components/dashboard/study-mode-banner";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	ArrowRightIcon,
	BookOpenIcon,
	CheckIcon,
	ChevronDownIcon,
	ClockIcon,
	DumbbellIcon,
	GraduationCapIcon,
	PlayIcon,
	RotateCcwIcon,
} from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusSegmentBar, StatusSegmentLegend } from "@/components/exams/status-segment-bar";
import { useModelCatalog } from "@/components/model-catalog";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { savedSlotsConfigured, strongKeyless } from "@/components/setup-cta";
import { SetupDialog } from "@/components/setup-dialog";
import { formatDaysCountdown, todayDateKey } from "@/components/ui/study-format";
import {
	DEFAULT_TIME_BUDGET_MINUTES,
	DIRECT_TIME_BUDGETS,
	MAX_TIME_BUDGET_MINUTES,
	MIN_TIME_BUDGET_MINUTES,
	MORE_TIME_BUDGETS,
	parseTimeBudget,
	timeBudgetKey,
	type DashboardSnapshot,
	type PersonalLearningProfile,
	type RecommendedAction,
	type TimeBudget,
} from "@/src/core";
import { cn } from "@/lib/utils";
import { subjectMotifFor } from "./subject-motif";
import { ColdStart } from "./cold-start";
import { TodayShelf } from "./today-shelf";
import { timeBudgetLabel, timeBudgetPhrase } from "./time-budget";

const MORE_OPTIONS: readonly TimeBudget[] = [...MORE_TIME_BUDGETS, "unlimited"];
const isDirectBudget = (budget: TimeBudget) =>
	typeof budget === "number" && (DIRECT_TIME_BUDGETS as readonly number[]).includes(budget);

// The learner's calendar can differ from the server's. Recheck after sleep
// as well as at midnight, without changing the server-rendered first frame.
function useLocalDay(refresh: () => void) {
	const subscribe = useCallback((notify: () => void) => {
		let day = todayDateKey();
		let timer: ReturnType<typeof setTimeout>;
		function check() {
			clearTimeout(timer);
			const now = new Date();
			const next = todayDateKey(now);
			if (next !== day) {
				day = next;
				notify();
				refresh();
			}
			const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
			timer = setTimeout(check, midnight.getTime() - now.getTime());
		}
		check();
		document.addEventListener("visibilitychange", check);
		return () => {
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", check);
		};
	}, [refresh]);
	return useSyncExternalStore(subscribe, todayDateKey, () => "");
}

export function DashboardPage({
	initialSnapshot,
	initialConfigured = false,
	initialProfile,
}: {
	initialSnapshot: DashboardSnapshot;
	initialConfigured?: boolean;
	initialProfile?: PersonalLearningProfile;
}) {
	const router = useRouter();
	const [snapshot, setSnapshot] = useState<DashboardSnapshot>(initialSnapshot);
	const [budget, setBudget] = useState<TimeBudget>(DEFAULT_TIME_BUDGET_MINUTES);
	const [moreBudgetsOpen, setMoreBudgetsOpen] = useState(false);
	const [customBudgetInput, setCustomBudgetInput] = useState(String(DEFAULT_TIME_BUDGET_MINUTES));
	const [customBudgetError, setCustomBudgetError] = useState<string | null>(null);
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
	const [failedSkipIds, setFailedSkipIds] = useState<Set<string> | null>(null);

	const budgetKey = timeBudgetKey(budget);
	const hasBudget = Object.prototype.hasOwnProperty.call(snapshot.recommendationsByBudget, budgetKey);
	const visibleRecommendations = useMemo(() => {
		const list = snapshot.recommendationsByBudget[timeBudgetKey(budget)] ?? [];
		return list.filter((item) => !skippedIds.has(item.id)).slice(0, 3);
	}, [snapshot.recommendationsByBudget, budget, skippedIds]);

	const requestId = useRef(0);
	const pendingSkips = useRef<Set<string> | null>(null);
	const snapshotRef = useRef(snapshot);
	snapshotRef.current = snapshot;
	const refresh = useCallback(async (nextSkipped?: Set<string>, budgetOverride?: TimeBudget) => {
		const id = ++requestId.current;
		if (nextSkipped) pendingSkips.current = nextSkipped;
		const pending = pendingSkips.current;
		const skip = [...(pending ?? skippedIds)].join(",");
		const effectiveBudget = budgetOverride ?? budget;
		const query = new URLSearchParams();
		if (skip) query.set("skip", skip);
		query.set("budget", timeBudgetKey(effectiveBudget));
		setRefreshing(true);
		setSkipping(!!pending);
		try {
			const res = await fetch(`/api/dashboard?${query.toString()}`, { cache: "no-store" });
			if (!res.ok) throw new Error();
			const data = await res.json() as DashboardSnapshot;
			if (id !== requestId.current) return;
			setSnapshot(data);
			setRefreshError(null);
			// A snapshot refresh alone cannot resolve a failed skip or reset.
			if (pending) {
				setSkippedIds(pending);
				setSkipError(null);
				setFailedSkipIds(null);
			}
		} catch {
			if (id !== requestId.current) return;
			if (pending) {
				setSkipError("Could not load another suggestion right now. Your current suggestion was kept.");
				setFailedSkipIds(pending);
			}
			if (!pending || !Object.prototype.hasOwnProperty.call(snapshotRef.current.recommendationsByBudget, timeBudgetKey(effectiveBudget))) {
				setRefreshError("Could not refresh dashboard. Showing your last loaded view.");
			}
		} finally {
			if (id === requestId.current) {
				pendingSkips.current = null;
				setRefreshing(false);
				setSkipping(false);
			}
		}
	}, [skippedIds, budget]);

	useServerEvent("learner-memory-changed", () => void refresh());
	useServerEvent("daily-goal-changed", () => void refresh());
	useServerEvent("goals-changed", () => void refresh());
	useServerEvent("activity-index-changed", () => void refresh());
	useServerEvent("chats-changed", () => void refresh());
	useServerEvent("record-changed", () => void refresh());
	useServerEvent("turn-settled", () => void refresh());
	useServerEvent("exam-sim-changed", () => void refresh());
	useServerEvent("plugin-message", () => void refresh());
	useServerResync(() => void refresh());
	// Browser Back can restore a cached page after changes that occurred
	// while this listener was unmounted and the shared channel stayed open.
	const mountRefresh = useRef(refresh);
	useEffect(() => { mountRefresh.current = refresh; }, [refresh]);
	useEffect(() => {
		void mountRefresh.current();
		const onPageShow = (event: PageTransitionEvent) => {
			if (event.persisted) void mountRefresh.current();
		};
		window.addEventListener("pageshow", onPageShow);
		return () => window.removeEventListener("pageshow", onPageShow);
	}, []);

	function handleSkipAction(actionId: string) {
		const nextSkipped = new Set([...skippedIds, actionId]);
		void refresh(nextSkipped);
	}

	function handleResetSkips() {
		const empty = new Set<string>();
		void refresh(empty);
	}

	function chooseBudget(next: TimeBudget) {
		setBudget(next);
		setMoreBudgetsOpen(false);
		setCustomBudgetError(null);
		// An in-flight snapshot may replace the cached custom budget with a different one.
		if (refreshing || !Object.prototype.hasOwnProperty.call(snapshot.recommendationsByBudget, timeBudgetKey(next))) {
			void refresh(undefined, next);
		}
	}

	function toggleMoreBudgets() {
		if (!moreBudgetsOpen) {
			setCustomBudgetInput(String(typeof budget === "number" ? budget : 30));
			setCustomBudgetError(null);
		}
		setMoreBudgetsOpen((open) => !open);
	}

	function applyCustomBudget() {
		const parsed = parseTimeBudget(customBudgetInput);
		if (typeof parsed !== "number") {
			setCustomBudgetError(`Enter a whole number of minutes from ${MIN_TIME_BUDGET_MINUTES} to ${MAX_TIME_BUDGET_MINUTES}.`);
			return;
		}
		chooseBudget(parsed);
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
	const localDay = useLocalDay(refresh);
	const latest = snapshot.recentSessions[0];
	const latestDay = latest
		? (/^\d{4}-\d{2}-\d{2}$/.test(latest.updatedAt) ? latest.updatedAt : todayDateKey(new Date(latest.updatedAt)))
		: "";
	const resume = latest && (latest.pendingQuestion || latest.pendingProblem) &&
		latestDay === localDay ? latest : null;
	const heroRecommendation = resume ? null : visibleRecommendations[0];
	const suggestions = resume ? visibleRecommendations : visibleRecommendations.slice(1);

	return (
		<div className="study-page study-today flex h-dvh flex-col bg-background text-foreground font-sans">
			<TopBar>
				<h1 className="font-title text-2xl sm:text-3xl tracking-tight truncate">Today</h1>
				{!snapshot.isColdStart && (
					<nav aria-label="Free study" className="ml-auto flex gap-1">
						<Link prefetch={false} href="/chat/new" className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-2 text-sm font-medium hover:bg-accent min-[25rem]:px-3">
							<BookOpenIcon className="hidden size-4 min-[25rem]:block" />Learn
						</Link>
						<Link prefetch={false} href="/chat/new?mode=practice" className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-2 text-sm font-medium hover:bg-accent min-[25rem]:px-3">
							<DumbbellIcon className="hidden size-4 min-[25rem]:block" />Practice
						</Link>
					</nav>
				)}
			</TopBar>

			<main className="flex-1 overflow-y-auto px-3 py-5 sm:px-6 sm:py-6">
				<div className="today-content mx-auto max-w-6xl space-y-6">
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

					<StudyModeBanner initial={snapshot.studyModes} onChanged={() => void refresh()} />

					<ReviewNoticeBanner initial={snapshot.unreadPeriodReview} onChanged={() => void refresh()} />

					<CelebrationBanner initial={snapshot.studyStreak} compactStreak onChanged={() => void refresh()} />

					<DailyGoal />

					{snapshot.isColdStart ? (
						<ColdStart
							initialConfigured={initialConfigured}
							initialProfile={initialProfile}
							needsAiSetup={needsAiSetup}
							onOpenSetup={() => setSetupOpen(true)}
							orbit={<StudyOrbit />}
						/>
					) : (
						<div className="today-grid grid items-start gap-7">
							<section
								data-testid="dashboard-next-actions"
								className="min-w-0 space-y-5"
							>
								<div className="flex flex-wrap items-center justify-between gap-3">
									<div className="space-y-0.5">
										<h2 className="font-title text-2xl tracking-tight text-foreground">{resume ? "Where you left off" : "What to study next"}</h2>
										<p className="text-sm text-muted-foreground">
											How much time do you have?
										</p>
									</div>
									<div
										className="relative"
										onKeyDown={(event) => {
											if (event.key === "Escape" && moreBudgetsOpen) setMoreBudgetsOpen(false);
										}}
									>
										<div
											role="group"
											aria-label="Study time budget"
											className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-border/70 bg-background/80 p-1"
										>
											<ClockIcon className="ml-2 mr-0.5 size-3.5 text-muted-foreground" />
											{DIRECT_TIME_BUDGETS.map((m) => (
												<button
													key={m}
													type="button"
													data-testid={`budget-${m}`}
													aria-pressed={budget === m}
													onClick={() => chooseBudget(m)}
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
											<button
												type="button"
												data-testid="budget-more"
												aria-haspopup="true"
												aria-expanded={moreBudgetsOpen}
												aria-controls="budget-more-panel"
												aria-pressed={!isDirectBudget(budget)}
												onClick={toggleMoreBudgets}
												className={cn(
													"inline-flex min-h-11 items-center gap-1 rounded-lg px-3 py-1 text-xs font-medium transition-colors",
													!isDirectBudget(budget)
														? "bg-accent text-foreground shadow-xs"
														: "text-muted-foreground hover:text-foreground",
												)}
											>
												<span>{isDirectBudget(budget) ? "More" : timeBudgetLabel(budget)}</span>
												<ChevronDownIcon className={cn("size-3.5 transition-transform", moreBudgetsOpen && "rotate-180")} />
											</button>
										</div>
										{moreBudgetsOpen && (
											<div
												id="budget-more-panel"
												data-testid="budget-more-panel"
												role="group"
												aria-label="More time budgets"
												className="absolute right-0 top-full z-30 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-card p-2 text-left shadow-lg"
											>
												{MORE_OPTIONS.map((option) => (
													<button
														key={option}
														type="button"
														data-testid={`budget-${option}`}
														aria-pressed={budget === option}
														onClick={() => chooseBudget(option)}
														className={cn(
															"flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-sm transition-colors",
															budget === option
																? "bg-accent text-foreground"
																: "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
														)}
													>
														<span>{timeBudgetLabel(option)}</span>
														{budget === option && <CheckIcon className="size-4" />}
													</button>
												))}
												<div className="my-1.5 h-px bg-border" />
												<div className="space-y-1.5 px-2 pb-1 pt-1">
													<label htmlFor="budget-custom-input" className="block text-xs font-medium text-muted-foreground">
														Custom duration (minutes)
													</label>
													<div className="flex items-center gap-2">
														<Input
															id="budget-custom-input"
															data-testid="budget-custom-input"
															type="number"
															inputMode="numeric"
															min={MIN_TIME_BUDGET_MINUTES}
															max={MAX_TIME_BUDGET_MINUTES}
															step={1}
															value={customBudgetInput}
															onChange={(event) => {
																setCustomBudgetInput(event.target.value);
																setCustomBudgetError(null);
															}}
															aria-invalid={!!customBudgetError}
															aria-describedby={customBudgetError ? "budget-custom-error" : undefined}
															className="h-11"
														/>
														<Button
															type="button"
															size="sm"
															data-testid="budget-custom-apply"
															onClick={applyCustomBudget}
															className="min-h-11"
														>
															Use
														</Button>
													</div>
													{customBudgetError && (
														<p id="budget-custom-error" data-testid="budget-custom-error" role="alert" className="text-xs text-destructive">
															{customBudgetError}
														</p>
													)}
												</div>
											</div>
										)}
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
											{failedSkipIds && (
												<Button
													type="button"
													size="xs"
													variant="outline"
													disabled={skipping}
													onClick={() => void refresh(failedSkipIds)}
													className="min-h-11 min-w-11"
												>
													{skipping ? "Retrying…" : "Retry"}
												</Button>
											)}
											<button
												type="button"
												onClick={() => {
													setSkipError(null);
													setFailedSkipIds(null);
												}}
												className="min-h-11 rounded-md px-2 text-muted-foreground hover:text-foreground"
											>
												Dismiss
											</button>
										</div>
									</div>
								)}

								{resume ? (
									<div className="study-focus space-y-4 rounded-xl p-5 sm:p-6 [overflow-wrap:anywhere]">
										<p className="text-sm font-medium text-[var(--study-ink)]">
											{resume.pendingProblem ? "Open problem" : "Unanswered question"} · Today
										</p>
										<h3 className="font-title text-2xl leading-snug sm:text-3xl">{resume.title}</h3>
										<p className="text-foreground/90">
											{resume.pendingProblem ? "You left a practice problem unfinished." : "Your tutor is waiting for your answer."}
										</p>
										<Button asChild className="study-primary min-h-11 gap-2 px-5">
											<Link href={`/chat/${resume.id}`} prefetch={false} aria-label={`Resume ${resume.title}`}>
												Resume <ArrowRightIcon className="size-4" />
											</Link>
										</Button>
									</div>
								) : !heroRecommendation ? (
									<div className="rounded-xl border border-dashed border-border/80 bg-background/40 p-5 text-center space-y-2.5 text-sm text-muted-foreground">
										{!hasBudget ? (
											<p>{refreshing ? "Updating suggestions…" : `Could not load suggestions for ${timeBudgetPhrase(budget)}.`}</p>
										) : skippedIds.size > 0 ? (
											<>
												<p>You&apos;ve skipped all suggestions for {timeBudgetPhrase(budget)}.</p>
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
									<div className="study-focus space-y-5 rounded-xl p-5 sm:p-6 [overflow-wrap:anywhere]">
										<div className="flex items-center gap-4">
											<div className="min-w-0 flex-1 space-y-1.5">
												<div className="flex flex-wrap items-center gap-2 text-xs">
													<span className="font-mono font-medium text-[var(--study-ink)]">
														Up next · ~{heroRecommendation.estimatedMinutes} min
													</span>
													{heroRecommendation.subject && (
														<span className="text-foreground/75">{heroRecommendation.subject}</span>
													)}
													{budget === "unlimited" ? (
														<span className="sr-only">(no time limit)</span>
													) : heroRecommendation.estimatedMinutes <= budget ? (
														<span className="sr-only">
															(fits your {budget} min slot)
														</span>
													) : (
														<span className="text-warning">
															(This suggestion exceeds {budget} min. Start only if you have extra time.)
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
										</div>
										<div className="flex flex-wrap items-center gap-2">
											<Button
												type="button"
												size="sm"
												disabled={launchingId !== null}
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
													disabled={launchingId !== null}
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
								)}
								<TodayShelf snapshot={snapshot} localDay={localDay} resumeId={resume?.id} budget={budget}
									hasBudget={hasBudget} refreshing={refreshing} suggestions={suggestions}
									launchingId={launchingId} startAction={startAction}
									resetSkips={skippedIds.size && !skipping ? handleResetSkips : undefined} />
							</section>
							<section className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
								<div className="flex items-center justify-between gap-2">
									<div className="flex items-center gap-2">
										<GraduationCapIcon className="size-4 text-muted-foreground" />
										<h2 className="text-xl font-semibold text-foreground">Study Plans</h2>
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
													className="block space-y-2.5 border-t py-4 transition-colors hover:bg-accent/40"
												>
													<div className="flex flex-wrap items-start justify-between gap-2">
														<div className="min-w-0">
															<p className="text-base font-semibold text-foreground">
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
						</div>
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
