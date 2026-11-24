"use client";

/**
 * M2 Activity Heatmap & Two-Track Activity Insights (/activity).
 *
 * Strictly separates:
 * - Track A: Study Time & Rhythm (effort, focused minutes, weekly/weekday/time-of-day patterns)
 * - Track B: Verified Mastery Progress (Confident & Getting There topics over time)
 * Zero Duolingo streak pressure!
 */

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { CalendarDaysIcon, DownloadIcon, RefreshCwIcon } from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { ActivityHeatmapGrid } from "@/components/activity/heatmap-grid";
import { useServerEvent, useServerResync } from "@/components/server-events";
import type { ActivityDayBucket, ActivityInsightsPayload } from "@/src/core";
import { cn } from "@/lib/utils";

const RANGE_OPTIONS = [
	{ days: 84, label: "12 weeks" },
	{ days: 182, label: "26 weeks" },
	{ days: 365, label: "1 year" },
] as const;

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

function formatMinutes(total: number): string {
	const mins = Math.max(0, Math.round(total));
	if (mins < 60) return `${mins}m`;
	const h = Math.floor(mins / 60);
	const m = mins % 60;
	return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function ActivityInsightsPage({ initialInsights }: { initialInsights: ActivityInsightsPayload }) {
	const [insights, setInsights] = useState<ActivityInsightsPayload>(initialInsights);
	const [rangeDays, setRangeDays] = useState<number>(initialInsights.rangeDays || 84);
	const [subjectFilter, setSubjectFilter] = useState<string>("");
	const [selectedDay, setSelectedDay] = useState<ActivityDayBucket | null>(() => {
		const active = [...initialInsights.heatmapDays].reverse().find((d) => d.focusedMinutes > 0);
		return active ?? initialInsights.heatmapDays.at(-1) ?? null;
	});
	const [rebuilding, setRebuilding] = useState(false);

	const fetchInsights = useCallback(async (days: number, subject: string) => {
		const params = new URLSearchParams({ days: String(days) });
		if (subject) params.set("subject", subject);
		const res = await fetch(`/api/activity/insights?${params.toString()}`, { cache: "no-store" });
		if (!res.ok) return;
		const next = (await res.json()) as ActivityInsightsPayload;
		setInsights(next);
		setSelectedDay((prev) => {
			if (prev) {
				const found = next.heatmapDays.find((d) => d.date === prev.date);
				if (found) return found;
			}
			return [...next.heatmapDays].reverse().find((d) => d.focusedMinutes > 0) ?? next.heatmapDays.at(-1) ?? null;
		});
	}, []);

	useServerEvent("activity-index-changed", () => void fetchInsights(rangeDays, subjectFilter));
	useServerEvent("learner-memory-changed", () => void fetchInsights(rangeDays, subjectFilter));
	useServerResync(() => void fetchInsights(rangeDays, subjectFilter));

	async function rebuildIndex() {
		setRebuilding(true);
		try {
			await fetch("/api/activity/insights", { method: "POST" });
			await fetchInsights(rangeDays, subjectFilter);
		} finally {
			setRebuilding(false);
		}
	}

	function exportJson() {
		const blob = new Blob([JSON.stringify(insights, null, 2)], { type: "application/json" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `learnharness-activity-${rangeDays}d.json`;
		document.body.appendChild(a);
		a.click();
		a.remove();
		// Defer revokeObjectURL for WebKit / iPadOS Safari compatibility
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	}

	const subjectColorMap = useMemo(() => {
		const palette = [
			"var(--lh-success)",
			"color-mix(in srgb, var(--lh-success) 55%, var(--foreground))",
			"var(--lh-warning)",
			"color-mix(in srgb, var(--lh-warning) 55%, var(--foreground))",
			"color-mix(in srgb, var(--lh-error) 65%, var(--foreground))",
			"var(--muted-foreground)",
		];
		const map = new Map<string, string>();
		insights.subjects.forEach((subj, i) => {
			map.set(subj, palette[i % palette.length]!);
		});
		return map;
	}, [insights.subjects]);

	const maxWeeklyMinutes = useMemo(
		() => Math.max(30, ...insights.weeklyEffort.map((w) => w.totalMinutes)),
		[insights.weeklyEffort],
	);

	const maxWeekdayMinutes = useMemo(
		() => Math.max(10, ...insights.weekdayMinutes),
		[insights.weekdayMinutes],
	);

	const timeOfDayBuckets = useMemo(() => {
		const sumRange = (start: number, end: number) => {
			let total = 0;
			for (let h = start; h < end; h++) total += insights.hourMinutes[h] ?? 0;
			return total;
		};
		const items = [
			{ label: "Morning (6–12)", minutes: sumRange(6, 12) },
			{ label: "Afternoon (12–18)", minutes: sumRange(12, 18) },
			{ label: "Evening (18–23)", minutes: sumRange(18, 23) },
			{ label: "Night (23–6)", minutes: sumRange(23, 24) + sumRange(0, 6) },
		];
		const max = Math.max(10, ...items.map((i) => i.minutes));
		return items.map((i) => ({ ...i, pct: Math.round((i.minutes / max) * 100) }));
	}, [insights.hourMinutes]);

	const masteryChart = useMemo(() => {
		const pts = insights.masterySeries;
		if (pts.length === 0) return null;
		const maxVal = Math.max(2, ...pts.map((p) => p.consolidatedCount + p.provisionalCount));
		const width = 460;
		const height = 150;
		const padX = 16;
		const padY = 14;
		const xFor = (i: number) =>
			pts.length === 1 ? width / 2 : padX + (i / (pts.length - 1)) * (width - padX * 2);
		const yFor = (val: number) => height - padY - (val / maxVal) * (height - padY * 2);

		const consolidatedPath = pts
			.map((p, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(p.consolidatedCount).toFixed(1)}`)
			.join(" ");
		const combinedPath = pts
			.map(
				(p, i) =>
					`${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(p.consolidatedCount + p.provisionalCount).toFixed(1)}`,
			)
			.join(" ");

		return { width, height, consolidatedPath, combinedPath, maxVal, firstDate: pts[0]!.date, lastDate: pts.at(-1)!.date };
	}, [insights.masterySeries]);

	return (
		<div className="flex h-dvh flex-col bg-background text-foreground">
			<TopBar>
				<h1 className="font-title text-3xl tracking-tight max-sm:text-xl truncate">Activity</h1>
				<div className="flex-1" aria-hidden="true" />
				<div className="flex items-center gap-2">
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={exportJson}
						className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
					>
						<DownloadIcon className="size-3.5" />
						<span className="max-sm:hidden">Export JSON</span>
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={rebuilding}
						onClick={() => void rebuildIndex()}
						className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
					>
						<RefreshCwIcon className={cn("size-3.5", rebuilding && "animate-spin")} />
						<span className="max-sm:hidden">Rebuild Index</span>
					</Button>
				</div>
			</TopBar>

			<main className="flex-1 overflow-y-auto px-6 py-6 max-sm:px-4">
				<div className="mx-auto max-w-5xl space-y-6">
					{/* Filter Row */}
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="inline-flex rounded-lg border border-border/70 bg-card p-0.5">
							{RANGE_OPTIONS.map((opt) => (
								<button
									key={opt.days}
									type="button"
									onClick={() => {
										setRangeDays(opt.days);
										void fetchInsights(opt.days, subjectFilter);
									}}
									className={cn(
										"min-h-10 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
										rangeDays === opt.days
											? "bg-accent text-foreground"
											: "text-muted-foreground hover:text-foreground",
									)}
								>
									{opt.label}
								</button>
							))}
						</div>

						{insights.subjects.length > 0 && (
							<select
								value={subjectFilter}
								aria-label="Filter activity by subject"
								onChange={(e) => {
									setSubjectFilter(e.target.value);
									void fetchInsights(rangeDays, e.target.value);
								}}
								className="min-h-10 rounded-md border border-border bg-card px-3 py-1.5 text-xs text-foreground"
							>
								<option value="">All Subjects</option>
								{insights.subjects.map((subj) => (
									<option key={subj} value={subj}>
										{subj}
									</option>
								))}
							</select>
						)}
					</div>

					{/* Summary Row — Calm & Streak-Free */}
					<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
						<div className="rounded-lg border border-border/70 bg-card p-4">
							<p className="text-xs text-muted-foreground">Study Time</p>
							<p className="mt-1 text-2xl font-semibold tabular-nums">
								{formatMinutes(insights.summary.totalMinutes)}
							</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								Active on {insights.summary.activeDays} day{insights.summary.activeDays === 1 ? "" : "s"}
							</p>
						</div>
						<div className="rounded-lg border border-border/70 bg-card p-4">
							<p className="text-xs text-muted-foreground">Sessions</p>
							<p className="mt-1 text-2xl font-semibold tabular-nums">{insights.summary.sessionsTouched}</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								{insights.summary.practiceSolved} practice problems solved
							</p>
						</div>
						<div className="rounded-lg border border-border/70 bg-card p-4">
							<p className="text-xs text-muted-foreground">Confident Topics</p>
							<p className="mt-1 text-2xl font-semibold tabular-nums">{insights.summary.consolidatedNow}</p>
							<p className="mt-0.5 text-xs text-muted-foreground">Verified independently</p>
						</div>
						<div className="rounded-lg border border-border/70 bg-card p-4">
							<p className="text-xs text-muted-foreground">Getting There</p>
							<p className="mt-1 text-2xl font-semibold tabular-nums">{insights.summary.provisionalNow}</p>
							<p className="mt-0.5 text-xs text-muted-foreground">In independent review</p>
						</div>
					</div>

					{/* Classic 7-Row Study Calendar + Clickable Day Detail */}
					<section className="rounded-xl border border-border/70 bg-card p-5 space-y-4">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div>
								<h2 className="text-base font-medium">Study Calendar</h2>
								<p className="text-xs text-muted-foreground">
									Focused study minutes per day. Select any square to inspect that day.
								</p>
							</div>
						</div>

						<ActivityHeatmapGrid
							days={insights.heatmapDays}
							selectedDate={selectedDay?.date ?? null}
							onSelectDate={(bucket) => setSelectedDay(bucket)}
						/>

						{selectedDay && (
							<div
								data-testid="activity-day-detail"
								className="rounded-lg border border-border/60 bg-background/70 px-4 py-3 text-xs space-y-1.5"
							>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<span className="font-medium text-foreground">{selectedDay.date}</span>
									<span className="text-muted-foreground">
										{formatMinutes(selectedDay.focusedMinutes)} · {selectedDay.sessionIds.length} session
										{selectedDay.sessionIds.length === 1 ? "" : "s"}
										{selectedDay.practiceSolved > 0 ? ` · ${selectedDay.practiceSolved} solved` : ""}
										{selectedDay.flashcardReviews > 0 ? ` · ${selectedDay.flashcardReviews} flashcards` : ""}
									</span>
								</div>
								{Object.keys(selectedDay.bySubjectMinutes).length > 0 ? (
									<div className="flex flex-wrap gap-2 pt-0.5">
										{Object.entries(selectedDay.bySubjectMinutes).map(([subj, mins]) => (
											<span
												key={subj}
												className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground"
											>
												{subj}: {formatMinutes(mins)}
											</span>
										))}
									</div>
								) : (
									<p className="text-muted-foreground">No recorded study activity on this day.</p>
								)}
							</div>
						)}
					</section>

					{/* Two-Track Insights: Effort (Track A) vs Verified Mastery Progress (Track B) */}
					<div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
						{/* Track A */}
						<section className="rounded-xl border border-border/70 bg-card p-5 space-y-4">
							<div>
								<p className="text-[11px] uppercase tracking-wider text-muted-foreground">Track A · Effort</p>
								<h2 className="text-base font-medium">Study Time &amp; Rhythm</h2>
								<p className="text-xs text-muted-foreground">
									Weekly focused minutes and when you study most comfortably.
								</p>
							</div>

							{insights.weeklyEffort.some((w) => w.totalMinutes > 0) ? (
								<div className="space-y-2.5">
									<div className="flex h-36 items-end gap-1.5 pt-2">
										{insights.weeklyEffort.slice(-12).map((week) => {
											const heightPct = Math.max(4, Math.round((week.totalMinutes / maxWeeklyMinutes) * 100));
											const subjectSegments = Object.entries(week.bySubject)
												.filter(([, mins]) => mins > 0)
												.sort((a, b) => b[1] - a[1]);
											const tooltip =
												subjectSegments.length > 0
													? `Week of ${week.weekStart}: ${formatMinutes(week.totalMinutes)} (${subjectSegments.map(([s, m]) => `${s} ${formatMinutes(m)}`).join(", ")})`
													: `Week of ${week.weekStart}: ${formatMinutes(week.totalMinutes)}`;
											return (
												<div
													key={week.weekStart}
													title={tooltip}
													className="flex flex-1 flex-col items-center gap-1 h-full justify-end"
												>
													<div
														style={{ height: `${heightPct}%` }}
														className="flex w-full max-w-8 flex-col-reverse overflow-hidden rounded-t-sm bg-border transition-all"
													>
														{subjectSegments.length > 0 ? (
															subjectSegments.map(([subj, mins]) => {
																const segPct = week.totalMinutes > 0 ? (mins / week.totalMinutes) * 100 : 0;
																return (
																	<div
																		key={subj}
																		style={{
																			height: `${segPct}%`,
																			backgroundColor: subjectColorMap.get(subj) ?? "var(--lh-success)",
																		}}
																	/>
																);
															})
														) : (
															<div className="h-full w-full bg-border" />
														)}
													</div>
													<span className="text-[10px] text-muted-foreground truncate max-w-full">
														{week.weekStart.slice(5)}
													</span>
												</div>
											);
										})}
									</div>
									{insights.subjects.length > 1 && !subjectFilter && (
										<div className="flex flex-wrap gap-2 text-[11px] text-muted-foreground">
											{insights.subjects.slice(0, 6).map((subj) => (
												<span key={subj} className="inline-flex items-center gap-1">
													<span
														className="size-2 rounded-full"
														style={{ backgroundColor: subjectColorMap.get(subj) ?? "var(--lh-success)" }}
													/>
													{subj}
												</span>
											))}
										</div>
									)}
								</div>
							) : (
								<div className="rounded-lg border border-dashed border-border p-5 text-center text-xs text-muted-foreground">
									<CalendarDaysIcon className="mx-auto mb-1.5 size-5 opacity-60" />
									Start a teaching or practice session to see weekly study rhythm here.
								</div>
							)}

							<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 pt-2 border-t border-border/50">
								<div className="space-y-1.5">
									<p className="text-xs font-medium text-foreground">By Weekday</p>
									{WEEKDAYS.map((day, idx) => {
										const mins = insights.weekdayMinutes[idx] ?? 0;
										const pct = Math.round((mins / maxWeekdayMinutes) * 100);
										return (
											<div key={day} className="flex items-center gap-2 text-[11px]">
												<span className="w-7 text-muted-foreground">{day}</span>
												<div className="h-2 flex-1 overflow-hidden rounded-full bg-background">
													<div
														style={{
															width: `${pct}%`,
															backgroundColor: "var(--lh-accent)",
														}}
														className="h-full rounded-full"
													/>
												</div>
												<span className="w-10 text-right tabular-nums text-muted-foreground">
													{formatMinutes(mins)}
												</span>
											</div>
										);
									})}
								</div>

								<div className="space-y-1.5">
									<p className="text-xs font-medium text-foreground">Time of Day</p>
									{timeOfDayBuckets.map((b) => (
										<div key={b.label} className="space-y-0.5 text-[11px]">
											<div className="flex justify-between text-muted-foreground">
												<span>{b.label}</span>
												<span className="tabular-nums">{formatMinutes(b.minutes)}</span>
											</div>
											<div className="h-2 overflow-hidden rounded-full bg-background">
												<div
													style={{
														width: `${b.pct}%`,
														backgroundColor: "var(--lh-success)",
													}}
													className="h-full rounded-full"
												/>
											</div>
										</div>
									))}
								</div>
							</div>
						</section>

						{/* Track B */}
						<section className="rounded-xl border border-border/70 bg-card p-5 space-y-4">
							<div>
								<p className="text-[11px] uppercase tracking-wider text-muted-foreground">Track B · Real Progress</p>
								<h2 className="text-base font-medium">Verified Mastery Progress</h2>
								<p className="text-xs text-muted-foreground">
									Topics verified through independent checks — shown separately from study time.
								</p>
							</div>

							{masteryChart && (insights.summary.consolidatedNow > 0 || insights.summary.provisionalNow > 0) ? (
								<div className="space-y-3">
									<svg
										viewBox={`0 0 ${masteryChart.width} ${masteryChart.height}`}
										className="w-full h-40 rounded-lg border border-border/50 bg-background/60"
										role="img"
										aria-label="Verified mastery progress over time"
									>
										<path
											d={masteryChart.combinedPath}
											fill="none"
											stroke="var(--lh-accent)"
											strokeWidth="2"
											strokeDasharray="4 3"
										/>
										<path
											d={masteryChart.consolidatedPath}
											fill="none"
											stroke="var(--lh-success)"
											strokeWidth="2.5"
										/>
									</svg>
									<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
										<div className="flex items-center gap-4">
											<span className="inline-flex items-center gap-1.5">
												<span className="h-0.5 w-4 inline-block" style={{ backgroundColor: "var(--lh-success)" }} />
												Confident ({insights.summary.consolidatedNow})
											</span>
											<span className="inline-flex items-center gap-1.5">
												<span className="h-0.5 w-4 inline-block" style={{ backgroundColor: "var(--lh-accent)" }} />
												Confident + Getting There ({insights.summary.consolidatedNow + insights.summary.provisionalNow})
											</span>
										</div>
										<span className="text-[11px]">
											{masteryChart.firstDate} → {masteryChart.lastDate}
										</span>
									</div>
								</div>
							) : (
								<div className="rounded-lg border border-dashed border-border p-6 text-center space-y-2 text-xs text-muted-foreground">
									<p>
										Complete independent practice checks to track your verified mastery curve separately from hours studied.
									</p>
									<Link href="/memory" className="inline-block underline hover:text-foreground">
										View Learning Profile
									</Link>
								</div>
							)}

							<p className="rounded-md border border-border/50 bg-background/50 px-3 py-2 text-xs text-muted-foreground">
								Study time reflects consistency; verified mastery reflects what you can solve without hints on your own.
							</p>
						</section>
					</div>
				</div>
			</main>
		</div>
	);
}
