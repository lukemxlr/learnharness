"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AwardIcon, FlameIcon, ShieldCheckIcon, SparklesIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useServerEvent } from "@/components/server-events";
import { ACHIEVEMENT_CATEGORY_LABELS, type StudyStreakOverview } from "@/src/core";
import { cn } from "@/lib/utils";

export function CelebrationBanner({
	initial,
	compactStreak = false,
	onChanged,
}: {
	initial?: StudyStreakOverview;
	compactStreak?: boolean;
	onChanged?: () => void;
}) {
	const [overview, setOverview] = useState<StudyStreakOverview | undefined>(initial);
	const [busyId, setBusyId] = useState<string | null>(null);

	useEffect(() => {
		if (initial) setOverview(initial);
	}, [initial]);

	const reload = useCallback(async () => {
		try {
			const res = await fetch("/api/learner/streak", { cache: "no-store" });
			if (!res.ok) return;
			const data = (await res.json()) as StudyStreakOverview;
			setOverview(data);
		} catch {
			// keep last snapshot
		}
	}, []);

	useEffect(() => {
		if (!initial) void reload();
	}, [initial, reload]);

	useServerEvent("daily-goal-changed", () => void reload());

	async function dismiss(milestoneId?: string) {
		setBusyId(milestoneId ?? "__all__");
		try {
			const body = milestoneId
				? { action: "dismiss_celebration", milestoneId }
				: { action: "dismiss_all_celebrations" };
			const res = await fetch("/api/learner/streak", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (res.ok) {
				const data = (await res.json()) as StudyStreakOverview;
				setOverview(data);
				onChanged?.();
			}
		} finally {
			setBusyId(null);
		}
	}

	if (!overview) return null;

	const { streak, pendingCelebrations, state } = overview;
	const showCelebrations = state.rules.celebrationsEnabled && pendingCelebrations.length > 0;
	const showCompactStreak = compactStreak && (streak.currentStreak > 0 || streak.bestStreak > 0);
	if (!showCelebrations && !showCompactStreak) return null;

	const lead = pendingCelebrations[0];
	const animate = state.rules.animationsEnabled;

	return (
		<div className="space-y-2.5">
			{showCelebrations && lead && (
				<section
					role="status"
					aria-live="polite"
					data-testid="milestone-celebration-banner"
					data-animated={animate ? "true" : "false"}
					className={cn(
						"flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-primary/30 bg-accent/40 px-4 py-3 text-sm",
						animate && "celebration-enter",
					)}
				>
					<div className="flex min-w-0 flex-1 items-start gap-2.5">
						<SparklesIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
						<div className="min-w-0 space-y-0.5">
							<p className="text-xs font-medium text-muted-foreground">
								Milestone reached · {ACHIEVEMENT_CATEGORY_LABELS[lead.category]}
								{pendingCelebrations.length > 1 ? ` (+${pendingCelebrations.length - 1} more)` : ""}
							</p>
							<p className="font-semibold text-foreground">{lead.title}</p>
							<p className="text-xs text-muted-foreground">{lead.message}</p>
						</div>
					</div>
					<div className="flex flex-wrap items-center gap-1.5">
						<Button asChild type="button" variant="ghost" size="sm" className="min-h-11 gap-1.5 text-xs">
							<Link prefetch={false} href="/progress#achievements">
								<AwardIcon className="size-3.5" aria-hidden="true" />
								<span>View collection</span>
							</Link>
						</Button>
						{pendingCelebrations.length > 1 && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={busyId !== null}
								onClick={() => void dismiss()}
								className="min-h-11 text-xs"
							>
								Dismiss all
							</Button>
						)}
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={busyId !== null}
							data-testid="dismiss-celebration-btn"
							aria-label={`Dismiss ${lead.title}`}
							onClick={() => void dismiss(lead.milestoneId)}
							className="min-h-11 gap-1 text-xs"
						>
							<XIcon className="size-3.5" aria-hidden="true" />
							<span>Dismiss</span>
						</Button>
					</div>
				</section>
			)}

			{showCompactStreak && (
				<div
					data-testid="today-streak-strip"
					className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"
				>
					<div className="flex flex-wrap items-center gap-2">
						<span className="inline-flex items-center gap-1 font-medium text-foreground">
							<FlameIcon className="size-3.5 text-primary" aria-hidden="true" />
							<span>
								Study streak: {streak.currentStreak} {streak.currentStreak === 1 ? "day" : "days"}
							</span>
						</span>
						<span>· Best: {streak.bestStreak}</span>
						{streak.todayStatus === "protected" && streak.todayProtectionLabel && (
							<span className="inline-flex items-center gap-1 text-foreground">
								· <ShieldCheckIcon className="size-3.5 text-primary" aria-hidden="true" />
								<span>{streak.todayProtectionLabel}</span>
							</span>
						)}
						{streak.todayStatus === "qualified" && <span>· Active today</span>}
					</div>
					<Link
						prefetch={false}
						href="/activity#streak"
						className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-foreground"
					>
						Streak settings
					</Link>
				</div>
			)}
		</div>
	);
}
