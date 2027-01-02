"use client";

import { useState } from "react";
import { MixedReview } from "../mixed-review";
import Link from "next/link";
import { ArrowRightIcon, BookOpenCheckIcon, CheckIcon, ClockIcon, LayersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDateKey, formatShortDate, MASTERY_VISUALS, todayDateKey } from "@/components/ui/study-format";
import { timeBudgetPhrase } from "@/components/dashboard/time-budget";
import { dueFlashcardsHref, type DashboardSnapshot, type RecommendedAction, type TimeBudget } from "@/src/core";

const tabs = ["Continue", "Suggestions", "Achievements"] as const;

export function TodayShelf({ snapshot, localDay, resumeId, suggestions, budget, hasBudget = true, refreshing = false, launchingId, startAction, resetSkips }: {
	snapshot: DashboardSnapshot;
	localDay: string;
	resumeId?: string;
	suggestions: RecommendedAction[];
	budget: TimeBudget;
	hasBudget?: boolean;
	refreshing?: boolean;
	launchingId: string | null;
	startAction: (action: RecommendedAction, opts?: { fresh?: boolean }) => void;
	resetSkips?: () => void;
}) {
	const [tab, setTab] = useState<typeof tabs[number]>("Continue");
	const sessions = snapshot.recentSessions.filter(session => session.id !== resumeId);
	const showFlashcards = snapshot.flashcards.enabled && snapshot.flashcards.available &&
		(snapshot.flashcards.totalCards > 0 || snapshot.flashcards.dueNow > 0);
	const achievements = snapshot.achievements ?? [];
	function displayDate(iso: string) {
		if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return formatDateKey(iso);
		const date = new Date(iso);
		return localDay && Number.isFinite(date.getTime()) ? formatDateKey(todayDateKey(date)) : formatShortDate(iso);
	}

	return (
		<div className="min-w-0 [overflow-wrap:anywhere]">
			<div role="tablist" aria-label="Study overview" className="flex justify-between gap-1 border-b text-sm font-medium sm:justify-start sm:gap-6">
				{tabs.map((name, index) => (
					<button key={name} type="button" role="tab" id={"today-" + name}
						aria-selected={name === tab} aria-controls="today-panel" tabIndex={name === tab ? 0 : -1}
						className="min-h-11 border-b-2 text-muted-foreground hover:text-foreground"
						onClick={() => setTab(name)}
						onKeyDown={event => {
							const keys: Record<string, number> = {
								ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
								Home: 0, End: tabs.length - 1,
							};
							const next = keys[event.key];
							if (typeof next !== "number") return;
							event.preventDefault();
							setTab(tabs[next]!);
							event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
						}}
					>{name}</button>
				))}
			</div>
			<div id="today-panel" role="tabpanel" aria-labelledby={"today-" + tab} tabIndex={0} className="divide-y">
				{tab === "Continue" && <>
					{showFlashcards && (
						<section
							data-testid="dashboard-flashcards-card"
							className="flex flex-wrap items-center justify-between gap-3 py-4"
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
							<Button asChild className="min-h-11" size="sm" variant={snapshot.flashcards.dueNow > 0 ? "default" : "outline"}>
								<Link prefetch={false} href={snapshot.flashcards.dueNow ? dueFlashcardsHref : "/plugins/flashcards/library"}>{snapshot.flashcards.dueNow ? "Review due" : "Open cards"}</Link>
							</Button>
						</section>
					)}
					{sessions.map(session => (
						<Link prefetch={false} key={session.id} href={`/chat/${session.id}`} aria-label={`Resume ${session.title}`}
							aria-describedby={"today-status-" + session.id}
							className="flex min-h-11 items-center gap-3 py-3 hover:bg-accent/40">
							<div className="min-w-0 flex-1">
								<p className="line-clamp-2 font-medium">{session.title}</p>
								<p id={"today-status-" + session.id} className="text-sm text-muted-foreground">
									{session.pendingProblem ? "Open problem" : session.pendingQuestion ? "Unanswered question" : session.kind === "practice" ? "Practice" : "Lesson"}
									{" · "}{displayDate(session.updatedAt)}
								</p>
							</div>
							<ArrowRightIcon className="size-4 shrink-0" />
						</Link>
					))}
					{!sessions.length && !showFlashcards && <p className="py-5 text-sm text-muted-foreground">
						{resumeId ? "Your open task is above." : "Your recent sessions will appear here."}
					</p>}
				</>}
				{tab === "Suggestions" && <>
					{snapshot.reviewPool && (() => {
						const modeReviewTypes =
							snapshot.studyModes?.active?.mode.reviewTypes ??
							snapshot.studyModes?.state.modes.find((m) => m.id === "normal")?.reviewTypes;
						const typesKey = modeReviewTypes?.join(",") ?? "";
						return <MixedReview key={`${budget}:${typesKey}`} pool={snapshot.reviewPool} budget={budget} defaultTypes={modeReviewTypes} />;
					})()}
					{suggestions.map(action => (
						<div key={action.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
							<div className="min-w-0 flex-[1_1_16rem] space-y-1">
								<p className="text-sm text-muted-foreground">
									{action.subject && action.subject + " · "}~{action.estimatedMinutes} min
									{budget !== "unlimited" && action.estimatedMinutes > budget && <span className="text-warning"> · over {budget} min</span>}
								</p>
								<p className="font-medium">{action.title}</p>
								<p className="text-sm text-muted-foreground">{action.reason}</p>
							</div>
							<div className="flex flex-wrap gap-1">
								<Button type="button" size="sm" variant="outline" disabled={launchingId !== null}
									aria-label={`${action.resumable ? "Continue" : "Start"} ${action.title}`}
									onClick={() => startAction(action)} className="min-h-11">
									{launchingId === action.id ? "Starting…" : action.resumable ? "Continue" : "Start"}
								</Button>
								{action.resumable && <Button type="button" size="sm" variant="ghost" disabled={launchingId !== null}
									aria-label={`Start fresh: ${action.title}`}
									onClick={() => startAction(action, { fresh: true })} className="min-h-11">Start fresh</Button>}
							</div>
						</div>
					))}
					{!hasBudget ? (
						<p className="py-5 text-sm text-muted-foreground">
							{refreshing ? "Updating suggestions…" : `Could not load suggestions for ${timeBudgetPhrase(budget)}.`}
						</p>
					) : !suggestions.length ? (
						<p className="py-5 text-sm text-muted-foreground">
							{budget === "unlimited" ? "No other suggestions." : `No other suggestions for ${timeBudgetPhrase(budget)}.`}
						</p>
					) : null}
					{hasBudget && resetSkips && <div className="py-2"><Button type="button" variant="ghost" onClick={resetSkips} className="min-h-11">Show skipped suggestions</Button></div>}
				</>}
				{tab === "Achievements" && <>
					{achievements.map(item => (
						<div key={item.id} className="flex items-start gap-3 py-4">
							<CheckIcon className="mt-1 size-4 shrink-0 text-[var(--study-ink)]" />
							<div>
								<p className="font-medium">{item.title}</p>
								<p className="text-sm text-muted-foreground">{item.subject} · {displayDate(item.at)}</p>
								<p className="text-sm">{item.proofCount > 1 ? "Solved independently on separate checks" : "Solved without hints"}</p>
							</div>
						</div>
					))}
					{!achievements.length && <p className="py-5 text-sm text-muted-foreground">Topics you solve independently will appear here.</p>}
					<Link
						prefetch={false}
						href="/memory"
						className="block py-4 transition-colors hover:bg-accent/40 space-y-3"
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
							{(snapshot.memorySummary.recallOnly ?? 0) > 0 && (
								<span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium text-foreground">
									<span className="size-2 rounded-full" style={{ backgroundColor: MASTERY_VISUALS.recall_only.color }} />
									{snapshot.memorySummary.recallOnly} {MASTERY_VISUALS.recall_only.label}
								</span>
							)}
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
					<div className="py-1">
						<Link href="/activity" prefetch={false} className="inline-flex min-h-11 items-center gap-2 text-sm font-medium hover:underline">
							View progress <ArrowRightIcon className="size-4" />
						</Link>
					</div>
				</>}
			</div>
		</div>
	);
}
