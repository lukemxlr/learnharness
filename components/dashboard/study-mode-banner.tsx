"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CalendarIcon, PauseCircleIcon, SparklesIcon, SlidersHorizontalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useReviewHost } from "@/components/mixed-review";
import {
	PERSONAL_PROFILE_DAILY_GOAL_MAX,
	PERSONAL_PROFILE_DAILY_GOAL_MIN,
	type StudyModesOverview,
} from "@/src/core";

const INPUT_CLASS =
	"min-h-11 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring";

export function StudyModeBanner({
	initial,
	onChanged,
}: {
	initial?: StudyModesOverview;
	onChanged?: () => void;
}) {
	const reviewHost = useReviewHost();
	const [overview, setOverview] = useState<StudyModesOverview | undefined>(initial);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [customizingExam, setCustomizingExam] = useState(false);
	const [examStart, setExamStart] = useState(initial?.examSprintProposal?.suggestedStartDate ?? "");
	const [examEnd, setExamEnd] = useState(initial?.examSprintProposal?.suggestedEndDate ?? "");
	const [examGoal, setExamGoal] = useState(
		initial?.examSprintProposal ? String(initial.examSprintProposal.suggestedDailyGoalMinutes) : "60",
	);

	useEffect(() => {
		setOverview(initial);
		if (initial?.examSprintProposal) {
			setExamStart(initial.examSprintProposal.suggestedStartDate);
			setExamEnd(initial.examSprintProposal.suggestedEndDate);
			setExamGoal(String(initial.examSprintProposal.suggestedDailyGoalMinutes));
		}
	}, [initial]);

	if (!overview) return null;

	async function mutate(body: Record<string, unknown>) {
		setBusy(true);
		setError("");
		try {
			const res = await fetch("/api/learner/study-modes", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			const data = (await res.json().catch(() => ({}))) as StudyModesOverview & { error?: string };
			if (!res.ok) throw new Error(data.error || "Could not update study mode.");
			setOverview(data);
			setCustomizingExam(false);
			onChanged?.();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not update study mode.");
		} finally {
			setBusy(false);
		}
	}

	const { active, upcomingPausePrep, examSprintProposal, reentry } = overview;

	const activeSummaryParts: string[] = [];
	if (active) {
		if (active.effectiveDailyGoalMode === "paused") activeSummaryParts.push("Daily goal paused");
		else if (active.effectiveDailyGoalMode === "custom" && active.effectiveDailyGoalMinutes) {
			activeSummaryParts.push(`${active.effectiveDailyGoalMinutes} min/day`);
		}
		if (active.mode.pauseStreak) activeSummaryParts.push("Streak protected");
		if (active.mode.newTopics === "paused") activeSummaryParts.push("New topics paused");
		if (active.mode.reviews === "intensive") activeSummaryParts.push("Intensive reviews");
		if (active.effectivePrioritySubjects.length > 0) {
			activeSummaryParts.push(`Focus: ${active.effectivePrioritySubjects.join(", ")}`);
		}
	}

	return (
		<div className="space-y-3" data-testid="today-study-modes">
			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}

			{active ? (
				<section
					data-testid="today-active-study-mode"
					className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card/80 px-4 py-3"
				>
					<div className="flex min-w-0 items-start gap-2.5">
						<PauseCircleIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
						<div className="min-w-0 space-y-0.5">
							<p className="text-sm font-semibold text-foreground">
								Active mode: {active.mode.name}
								{active.schedule.endDate ? ` (until ${active.schedule.endDate})` : ""}
							</p>
							{activeSummaryParts.length > 0 && (
								<p className="text-xs text-muted-foreground">{activeSummaryParts.join(" · ")}</p>
							)}
						</div>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={busy}
							data-testid="today-end-mode-early"
							onClick={() => void mutate({ action: "end_active_early", scheduleId: active.schedule.id })}
							className="min-h-11"
						>
							End early
						</Button>
						<Button asChild type="button" variant="ghost" size="sm" className="min-h-11 gap-1.5">
							<Link prefetch={false} href="/profile#study-modes">
								<SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
								<span>Manage modes</span>
							</Link>
						</Button>
					</div>
				</section>
			) : (
				<div
					data-testid="today-normal-study-mode"
					className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"
				>
					<span>Study mode: Normal</span>
					<Link
						prefetch={false}
						href="/profile#study-modes"
						className="inline-flex min-h-11 items-center gap-1 underline underline-offset-4 hover:text-foreground"
					>
						<SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
						<span>Plan vacation or exam phase</span>
					</Link>
				</div>
			)}

			{upcomingPausePrep && (
				<section
					data-testid="today-pause-prep"
					className="space-y-2 rounded-2xl border border-border bg-card/60 px-4 py-3 text-sm"
				>
					<div className="flex items-center gap-2">
						<CalendarIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<p className="font-medium text-foreground">
							{upcomingPausePrep.modeName} starts in {upcomingPausePrep.daysUntilStart}{" "}
							{upcomingPausePrep.daysUntilStart === 1 ? "day" : "days"} ({upcomingPausePrep.startDate} –{" "}
							{upcomingPausePrep.endDate}, {upcomingPausePrep.pauseDays} days)
						</p>
					</div>
					{upcomingPausePrep.items.length > 0 ? (
						<ul className="space-y-1 text-xs">
							{upcomingPausePrep.items.map((item) => (
								<li key={item.id}>
									<Link
										prefetch={false}
										href={item.href}
										className="inline-flex min-h-11 items-center gap-2 underline underline-offset-4"
									>
										<span>{item.title}</span>
										<span className="text-muted-foreground no-underline">· {item.reason}</span>
									</Link>
								</li>
							))}
						</ul>
					) : (
						<p className="text-xs text-muted-foreground">
							No urgent items open before your break. Your card intervals and evidence stay intact.
						</p>
					)}
				</section>
			)}

			{examSprintProposal && (
				<section
					data-testid="today-exam-proposal"
					className="space-y-3 rounded-2xl border border-border bg-card/70 px-4 py-3.5 text-sm"
				>
					<div className="space-y-1">
						<p className="font-semibold text-foreground">
							Voluntary exam phase for {examSprintProposal.goalTitle} ({examSprintProposal.daysRemaining}{" "}
							{examSprintProposal.daysRemaining === 1 ? "day" : "days"} left)
						</p>
						<p className="text-xs text-muted-foreground">
							Temporarily focus on {examSprintProposal.subject} ({examSprintProposal.suggestedStartDate} –{" "}
							{examSprintProposal.suggestedEndDate}, {examSprintProposal.suggestedDailyGoalMinutes} min/day). Normal settings
							return automatically afterwards. Rejecting activates nothing.
						</p>
					</div>

					{customizingExam ? (
						<div className="space-y-2.5 rounded-xl border border-border/80 bg-background/70 p-3 text-xs">
							<div className="flex flex-wrap gap-3">
								<label className="flex flex-col gap-1">
									<span>Start date</span>
									<input
										type="date"
										className={INPUT_CLASS}
										value={examStart}
										onChange={(e) => setExamStart(e.target.value)}
									/>
								</label>
								<label className="flex flex-col gap-1">
									<span>End date</span>
									<input
										type="date"
										className={INPUT_CLASS}
										value={examEnd}
										onChange={(e) => setExamEnd(e.target.value)}
									/>
								</label>
								<label className="flex flex-col gap-1">
									<span>Daily goal (min)</span>
									<input
										type="number"
										min={PERSONAL_PROFILE_DAILY_GOAL_MIN}
										max={PERSONAL_PROFILE_DAILY_GOAL_MAX}
										className={`${INPUT_CLASS} w-28`}
										value={examGoal}
										onChange={(e) => setExamGoal(e.target.value)}
									/>
								</label>
							</div>
							<div className="flex flex-wrap gap-2">
								<Button
									type="button"
									size="sm"
									disabled={busy}
									data-testid="today-exam-proposal-confirm"
									onClick={() =>
										void mutate({
											action: "accept_exam_proposal",
											goalId: examSprintProposal.goalId,
											startDate: examStart,
											endDate: examEnd,
											dailyGoalMinutes: Number(examGoal),
										})
									}
									className="min-h-11"
								>
									Start exam phase
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									disabled={busy}
									onClick={() => setCustomizingExam(false)}
									className="min-h-11"
								>
									Cancel
								</Button>
							</div>
						</div>
					) : (
						<div className="flex flex-wrap gap-2">
							<Button
								type="button"
								size="sm"
								disabled={busy}
								data-testid="today-exam-proposal-accept"
								onClick={() =>
									void mutate({
										action: "accept_exam_proposal",
										goalId: examSprintProposal.goalId,
										startDate: examSprintProposal.suggestedStartDate,
										endDate: examSprintProposal.suggestedEndDate,
										dailyGoalMinutes: examSprintProposal.suggestedDailyGoalMinutes,
									})
								}
								className="min-h-11"
							>
								Start exam phase
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={busy}
								onClick={() => setCustomizingExam(true)}
								className="min-h-11"
							>
								Customize
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={busy}
								data-testid="today-exam-proposal-dismiss"
								onClick={() =>
									void mutate({
										action: "dismiss_exam_proposal",
										goalId: examSprintProposal.goalId,
										examDate: examSprintProposal.examDate,
									})
								}
								className="min-h-11"
							>
								Not now
							</Button>
						</div>
					)}
				</section>
			)}

			{reentry && (
				<section
					data-testid="today-pause-reentry"
					className="space-y-3 rounded-2xl border border-border bg-card/70 px-4 py-3.5 text-sm"
				>
					<div className="flex items-start gap-2.5">
						<SparklesIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
						<div className="space-y-1">
							<p className="font-semibold text-foreground">
								Welcome back after {reentry.pauseDays} days ({reentry.modeName})
							</p>
							<p className="text-xs text-muted-foreground">
								Your normal settings are back. Your flashcard schedule and learning evidence stayed intact. Pick a gentle
								warm-up or continue normally.
							</p>
						</div>
					</div>

					<div className="flex flex-wrap gap-2">
						{reentry.quickReviewSteps.length > 0 && reviewHost && (
							<Button
								type="button"
								size="sm"
								disabled={busy || reviewHost.busy}
								data-testid="today-reentry-quick-review"
								onClick={() => reviewHost.start(reentry.quickReviewSteps)}
								className="min-h-11"
							>
								Start quick review ({reentry.quickReviewMinutes} min)
							</Button>
						)}
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={busy}
							data-testid="today-reentry-dismiss"
							onClick={() => void mutate({ action: "dismiss_reentry", scheduleId: reentry.scheduleId })}
							className="min-h-11"
						>
							Continue normally
						</Button>
					</div>

					{reentry.multiDayPlan.length > 0 && (
						<details className="text-xs">
							<summary className="min-h-11 cursor-pointer py-2 font-medium underline">
								Multi-day catch-up plan ({reentry.multiDayPlan.length} days)
							</summary>
							<div className="space-y-2 pt-1">
								{reentry.multiDayPlan.map((day) => (
									<div key={day.date} className="rounded-lg border border-border/70 bg-background/60 p-2.5">
										<p className="font-medium text-foreground">
											{day.date} · ~{day.totalMinutes} min
										</p>
										<ul className="mt-1 space-y-0.5 text-muted-foreground">
											{day.items.map((item, idx) => (
												<li key={`${day.date}-${idx}`}>
													{item.kind}: {item.label} (~{item.minutes} min)
												</li>
											))}
										</ul>
									</div>
								))}
							</div>
						</details>
					)}
				</section>
			)}
		</div>
	);
}
