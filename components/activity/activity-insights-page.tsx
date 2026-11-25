"use client";

/**
 * M2 Student-Friendly Activity & Progress Over Time (/activity).
 *
 * - Calm TopBar (Export & Recalculate moved cleanly into a `...` overflow menu)
 * - Plain-English Weekly Summary Banner + direct action bridge at the top
 * - Study Calendar with accurate range label, proportional heatmap cells,
 *   clear exam-vs-session day breakdown, and clickable jump links
 * - Two clear trend charts ("Study Time & Rhythm" vs. "Topics Mastered Without Help")
 *   with explicit Y-axis labels, visible legends, and interactive value tooltips
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
	ArrowRightIcon,
	CalendarDaysIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	DownloadIcon,
	MoreHorizontalIcon,
	RefreshCwIcon,
} from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { ActivityHeatmapGrid } from "@/components/activity/heatmap-grid";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { formatDateKey, MASTERY_VISUALS } from "@/components/ui/study-format";
import type { ActivityDayBucket, ActivityInsightsPayload } from "@/src/core";
import { cn } from "@/lib/utils";

const RANGE_OPTIONS = [
	{ days: 84, label: "12 weeks", caption: "Last 12 weeks" },
	{ days: 182, label: "26 weeks", caption: "Last 26 weeks" },
	{ days: 365, label: "1 year", caption: "Last 12 months" },
] as const;

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

function formatMinutes(total: number): string {
	const mins = Math.max(0, Math.round(total));
	if (mins < 60) return `${mins}m`;
	const h = Math.floor(mins / 60);
	const m = mins % 60;
	return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function formatWeekTick(dateKey: string): string {
	const parts = dateKey.split("-");
	const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
	const mIdx = Number(parts[1]) - 1;
	const day = Number(parts[2]);
	if (mIdx >= 0 && mIdx < 12 && Number.isFinite(day)) {
		return `${months[mIdx]} ${day}`;
	}
	return dateKey.slice(5);
}

function describeDayTotals(day: ActivityDayBucket): string {
	const hasSessions = day.sessionIds.length > 0;
	const hasExam = day.examSimMinutes > 0;
	const examOnly = hasExam && !hasSessions && day.examSimMinutes >= day.focusedMinutes;
	const subjects = Object.keys(day.bySubjectMinutes);
	const parts: string[] = [];
	if (examOnly) {
		const subjectSuffix = subjects.length === 1 ? ` · ${subjects[0]}` : "";
		parts.push(`${Math.round(day.examSimMinutes)} min practice exam${subjectSuffix}`);
	} else {
		parts.push(formatMinutes(day.focusedMinutes));
		if (subjects.length === 1) {
			parts.push(subjects[0]!);
		}
		if (hasSessions) {
			parts.push(`${day.sessionIds.length} study session${day.sessionIds.length === 1 ? "" : "s"}`);
		}
		if (hasExam) {
			parts.push(`${formatMinutes(day.examSimMinutes)} in practice exams`);
		}
	}
	if (day.practiceSolved > 0) {
		parts.push(`${day.practiceSolved} problem${day.practiceSolved === 1 ? "" : "s"} solved`);
	}
	if (day.flashcardReviews > 0) {
		parts.push(`${day.flashcardReviews} flashcards`);
	}
	return parts.join(" · ");
}

export function ActivityInsightsPage({ initialInsights }: { initialInsights: ActivityInsightsPayload }) {
	const [insights, setInsights] = useState<ActivityInsightsPayload>(initialInsights);
	const [rangeDays, setRangeDays] = useState<number>(initialInsights.rangeDays || 84);
	const [loadedRangeDays, setLoadedRangeDays] = useState<number>(initialInsights.rangeDays || 84);
	const [subjectFilter, setSubjectFilter] = useState<string>("");
	const [loadedSubject, setLoadedSubject] = useState<string>("");
	const [loadingFilter, setLoadingFilter] = useState(false);
	const [filterError, setFilterError] = useState<string | null>(null);
	const fetchSeqRef = useRef(0);
	const abortRef = useRef<AbortController | null>(null);
	const [selectedDay, setSelectedDay] = useState<ActivityDayBucket | null>(() => {
		const active = [...initialInsights.heatmapDays].reverse().find((d) => d.focusedMinutes > 0);
		return active ?? initialInsights.heatmapDays.at(-1) ?? null;
	});
	const [selectedWeekStart, setSelectedWeekStart] = useState<string | null>(null);
	const [menuOpen, setMenuOpen] = useState(false);
	const [rebuilding, setRebuilding] = useState(false);

	const fetchInsights = useCallback(async (days: number, subject: string) => {
		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		const seq = ++fetchSeqRef.current;
		setLoadingFilter(true);
		setFilterError(null);
		try {
			const params = new URLSearchParams({ days: String(days) });
			if (subject) params.set("subject", subject);
			const res = await fetch(`/api/activity/insights?${params.toString()}`, {
				cache: "no-store",
				signal: controller.signal,
			});
			if (seq !== fetchSeqRef.current) return;
			if (!res.ok) {
				setFilterError("Could not load activity for that filter. Showing your last loaded view.");
				return;
			}
			const next = (await res.json()) as ActivityInsightsPayload;
			if (seq !== fetchSeqRef.current) return;
			setInsights(next);
			setLoadedRangeDays(days);
			setLoadedSubject(subject);
			setSelectedWeekStart(null);
			setSelectedDay((prev) => {
				if (prev) {
					const found = next.heatmapDays.find((d) => d.date === prev.date);
					if (found) return found;
				}
				return [...next.heatmapDays].reverse().find((d) => d.focusedMinutes > 0) ?? next.heatmapDays.at(-1) ?? null;
			});
		} catch (err) {
			if (err instanceof DOMException && err.name === "AbortError") return;
			if (seq !== fetchSeqRef.current) return;
			setFilterError("Could not reach the server to update activity. Showing your last loaded view.");
		} finally {
			if (seq === fetchSeqRef.current) setLoadingFilter(false);
		}
	}, []);

	useEffect(() => () => abortRef.current?.abort(), []);

	useServerEvent("activity-index-changed", () => void fetchInsights(rangeDays, subjectFilter));
	useServerEvent("learner-memory-changed", () => void fetchInsights(rangeDays, subjectFilter));
	useServerResync(() => void fetchInsights(rangeDays, subjectFilter));

	async function rebuildIndex() {
		setRebuilding(true);
		setMenuOpen(false);
		try {
			await fetch("/api/activity/insights", { method: "POST" });
			await fetchInsights(rangeDays, subjectFilter);
		} finally {
			setRebuilding(false);
		}
	}

	function exportJson() {
		setMenuOpen(false);
		const blob = new Blob([JSON.stringify(insights, null, 2)], { type: "application/json" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `learnharness-activity-${rangeDays}d.json`;
		document.body.appendChild(a);
		a.click();
		a.remove();
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	}

	const subjectColorMap = useMemo(() => {
		// Deliberately avoid amber/orange here so subject colors never collide with "With Hints / Needs review"
		const palette = ["#22c55e", "#38bdf8", "#a78bfa", "#2dd4bf", "#f472b6", "#94a3b8"];
		const map = new Map<string, string>();
		insights.subjects.forEach((subj, i) => {
			map.set(subj, palette[i % palette.length]!);
		});
		return map;
	}, [insights.subjects]);

	// Last 7 days quick reflection banner
	const last7DaysSummary = useMemo(() => {
		const recent = insights.heatmapDays.slice(-7);
		const minutes = recent.reduce((acc, d) => acc + d.focusedMinutes, 0);
		const activeDays = recent.filter((d) => d.focusedMinutes > 0).length;
		const solved = recent.reduce((acc, d) => acc + d.practiceSolved, 0);
		return { minutes, activeDays, solved };
	}, [insights.heatmapDays]);

	const visibleWeeks = useMemo(() => insights.weeklyEffort.slice(-12), [insights.weeklyEffort]);
	const maxWeeklyMinutes = useMemo(
		() => Math.max(30, ...visibleWeeks.map((w) => w.totalMinutes)),
		[visibleWeeks],
	);
	const latestCalendarWeek = useMemo(
		() => [...visibleWeeks].reverse().find((w) => w.totalMinutes > 0) ?? visibleWeeks.at(-1) ?? null,
		[visibleWeeks],
	);
	const activeWeek = useMemo(() => {
		if (selectedWeekStart) {
			const found = visibleWeeks.find((w) => w.weekStart === selectedWeekStart);
			if (found) return found;
		}
		return latestCalendarWeek;
	}, [visibleWeeks, selectedWeekStart, latestCalendarWeek]);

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
		const rawMax = Math.max(2, ...pts.map((p) => p.consolidatedCount + p.provisionalCount));
		const maxVal = Math.ceil(rawMax / 2) * 2;
		const width = 460;
		const height = 172;
		const padLeft = 34;
		const padRight = 72;
		const padTop = 16;
		const padBottom = 26;
		const plotW = width - padLeft - padRight;
		const plotH = height - padTop - padBottom;
		const xFor = (i: number) => (pts.length === 1 ? padLeft + plotW / 2 : padLeft + (i / (pts.length - 1)) * plotW);
		const yFor = (val: number) => padTop + plotH - (val / maxVal) * plotH;

		const consolidatedPath = pts
			.map((p, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(p.consolidatedCount).toFixed(1)}`)
			.join(" ");
		const combinedPath = pts
			.map(
				(p, i) =>
					`${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(p.consolidatedCount + p.provisionalCount).toFixed(1)}`,
			)
			.join(" ");

		const yTicks = [0, Math.round(maxVal / 2), maxVal];
		const lastPt = pts.at(-1)!;
		return {
			width,
			height,
			padLeft,
			padRight,
			padTop,
			padBottom,
			consolidatedPath,
			combinedPath,
			yTicks,
			yFor,
			xFor,
			pts,
			lastPt,
			firstDate: formatDateKey(pts[0]!.date),
			lastDate: formatDateKey(lastPt.date),
		};
	}, [insights.masterySeries]);

	const activeRangeCaption = RANGE_OPTIONS.find((o) => o.days === rangeDays)?.caption ?? `Last ${rangeDays} days`;

	const activeDays = useMemo(
		() => insights.heatmapDays.filter((d) => d.focusedMinutes > 0).sort((a, b) => a.date.localeCompare(b.date)),
		[insights.heatmapDays],
	);

	// Chronological Prev / Next active study day relative to ANY selected date (even inactive days!)
	const prevActiveDay = useMemo(() => {
		if (activeDays.length === 0) return null;
		if (!selectedDay) return activeDays.at(-1) ?? null;
		return activeDays.filter((d) => d.date < selectedDay.date).at(-1) ?? null;
	}, [activeDays, selectedDay]);

	const nextActiveDay = useMemo(() => {
		if (activeDays.length === 0) return null;
		if (!selectedDay) return activeDays[0] ?? null;
		return activeDays.find((d) => d.date > selectedDay.date) ?? null;
	}, [activeDays, selectedDay]);

	// Group active days by YYYY-MM so long ranges (26w / 1y) offer effortless touch month picking
	const [selectedMonthKey, setSelectedMonthKey] = useState<string>("recent");
	const activeMonths = useMemo(() => {
		const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
		const map = new Map<string, { key: string; label: string; days: ActivityDayBucket[] }>();
		for (const d of activeDays) {
			const key = d.date.slice(0, 7);
			const mIdx = Number(d.date.slice(5, 7)) - 1;
			const label = `${months[mIdx] ?? key} ${d.date.slice(0, 4)}`;
			const entry = map.get(key) ?? { key, label, days: [] };
			entry.days.push(d);
			map.set(key, entry);
		}
		return [...map.values()].reverse();
	}, [activeDays]);

	const pickerDays = useMemo(() => {
		if (selectedMonthKey === "recent") return activeDays.slice(-6).reverse();
		const found = activeMonths.find((m) => m.key === selectedMonthKey);
		return found ? [...found.days].reverse() : activeDays.slice(-6).reverse();
	}, [activeDays, activeMonths, selectedMonthKey]);

	function stepActiveDay(delta: -1 | 1) {
		const target = delta < 0 ? prevActiveDay : nextActiveDay;
		if (target) setSelectedDay(target);
	}

	// Dismiss top-right "..." menu on outside click or Escape
	useEffect(() => {
		if (!menuOpen) return;
		const onPointerDown = (e: PointerEvent) => {
			if ((e.target as HTMLElement | null)?.closest("[data-activity-menu]")) return;
			setMenuOpen(false);
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") setMenuOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [menuOpen]);

	return (
		<div className="flex h-dvh flex-col bg-background text-foreground font-sans">
			<TopBar>
				<h1 className="font-title text-2xl sm:text-3xl tracking-tight truncate">Activity</h1>
				<div className="flex-1" aria-hidden="true" />
				<div className="relative" data-activity-menu>
					<button
						type="button"
						aria-label="Activity data options"
						aria-expanded={menuOpen}
						onClick={() => setMenuOpen((v) => !v)}
						className="flex size-10 items-center justify-center rounded-lg border border-border/70 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<MoreHorizontalIcon className="size-4" />
					</button>
					{menuOpen && (
						<div className="absolute right-0 top-12 z-30 w-52 rounded-xl border border-border bg-popover p-1.5 shadow-xl space-y-0.5 text-xs">
							<button
								type="button"
								onClick={exportJson}
								className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground hover:bg-accent"
							>
								<DownloadIcon className="size-3.5" />
								<span>Download Activity (JSON)</span>
							</button>
							<button
								type="button"
								disabled={rebuilding}
								onClick={() => void rebuildIndex()}
								className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
							>
								<RefreshCwIcon className={cn("size-3.5", rebuilding && "animate-spin")} />
								<span>{rebuilding ? "Refreshing…" : "Refresh activity totals"}</span>
							</button>
						</div>
					)}
				</div>
			</TopBar>

			<main className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
				<div className="mx-auto max-w-5xl space-y-5">
					{/* Actionable Weekly Summary Banner */}
					<section className="rounded-2xl border border-border/60 bg-card/90 p-5 flex flex-wrap items-center justify-between gap-4">
						<div className="space-y-1">
							<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
								Your past 7 days
							</p>
							<p className="text-base sm:text-lg font-semibold text-foreground">
								{last7DaysSummary.minutes > 0
									? `${formatMinutes(last7DaysSummary.minutes)} studied across ${last7DaysSummary.activeDays} day${last7DaysSummary.activeDays === 1 ? "" : "s"}${
											last7DaysSummary.solved > 0
												? ` · ${last7DaysSummary.solved} problem${last7DaysSummary.solved === 1 ? "" : "s"} solved`
												: ""
										}`
									: "No recorded study sessions in the last 7 days yet"}
							</p>
							<p className="text-xs text-muted-foreground">
								{RANGE_OPTIONS.find((r) => r.days === loadedRangeDays)?.caption ?? `Last ${Math.round(loadedRangeDays / 7)} weeks`}
								{loadedSubject ? ` (${loadedSubject})` : ""}: {formatMinutes(insights.summary.totalMinutes)} total ·{" "}
								{insights.summary.activeDays} active day{insights.summary.activeDays === 1 ? "" : "s"}
								{latestCalendarWeek && latestCalendarWeek.totalMinutes > 0
									? ` · Latest week: ${formatMinutes(latestCalendarWeek.totalMinutes)}`
									: ""}
								{(insights.summary.consolidatedNow > 0 || insights.summary.provisionalNow > 0) && (
									<>
										{" "}·{" "}
										<span className="font-medium text-foreground">
											{insights.summary.consolidatedNow} topic{insights.summary.consolidatedNow === 1 ? "" : "s"} confirmed without help
											{insights.summary.provisionalNow > 0
												? `, ${insights.summary.provisionalNow} still to confirm`
												: ""}
										</span>
									</>
								)}
							</p>
						</div>
						<Button asChild size="sm" variant="outline" className="min-h-11 lg:min-h-9 gap-1.5">
							<Link
								href={
									loadedSubject
										? `/memory?due=1&subject=${encodeURIComponent(loadedSubject)}`
										: "/memory?due=1"
								}
							>
								<span>
									{loadedSubject ? `Review Due in ${loadedSubject}` : "Review Due Topics"}
								</span>
								<ArrowRightIcon className="size-3.5" />
							</Link>
						</Button>
					</section>

					{filterError && (
						<div
							role="alert"
							className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-card px-4 py-2.5 text-xs text-destructive"
						>
							<span>{filterError}</span>
							<div className="flex items-center gap-2">
								<Button
									type="button"
									size="xs"
									variant="outline"
									onClick={() => void fetchInsights(rangeDays, subjectFilter)}
								>
									Retry
								</Button>
								<Button
									type="button"
									size="xs"
									variant="ghost"
									onClick={() => {
										setRangeDays(loadedRangeDays);
										setSubjectFilter(loadedSubject);
										setFilterError(null);
									}}
								>
									Reset filter
								</Button>
							</div>
						</div>
					)}

					{/* Filter Row */}
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="flex items-center gap-2">
							<div className="inline-flex rounded-xl border border-border/70 bg-card p-1">
								{RANGE_OPTIONS.map((opt) => (
									<button
										key={opt.days}
										type="button"
										aria-pressed={rangeDays === opt.days}
										onClick={() => {
											setRangeDays(opt.days);
											void fetchInsights(opt.days, subjectFilter);
										}}
										className={cn(
											"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-lg px-3.5 py-1 text-xs font-medium transition-colors",
											rangeDays === opt.days
												? "bg-accent text-foreground"
												: "text-muted-foreground hover:text-foreground",
										)}
									>
										{opt.label}
									</button>
								))}
							</div>
							{loadingFilter && (
								<span role="status" className="text-xs text-muted-foreground">
									Updating…
								</span>
							)}
						</div>

						{insights.subjects.length > 0 && (
							<select
								value={subjectFilter}
								aria-label="Filter activity by subject"
								onChange={(e) => {
									setSubjectFilter(e.target.value);
									void fetchInsights(rangeDays, e.target.value);
								}}
								className="min-h-10 rounded-lg border border-border bg-card px-3 py-1.5 text-xs text-foreground"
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

					{/* Study Calendar + Side-by-Side Selected Day Detail on Desktop (zero dead black space!) */}
					<section className="rounded-2xl border border-border/60 bg-card/85 p-5 space-y-4">
						<div>
							<h2 className="text-base font-semibold text-foreground">Study Calendar</h2>
							<p className="text-xs text-muted-foreground">
								Active minutes spent in lessons, practice, and practice exams. Tap any day to inspect details.
							</p>
						</div>

						<div className="grid grid-cols-1 gap-4 lg:grid-cols-[auto_1fr] lg:items-start">
							<ActivityHeatmapGrid
								days={insights.heatmapDays}
								rangeLabel={activeRangeCaption}
								selectedDate={selectedDay?.date ?? null}
								onSelectDate={(bucket) => setSelectedDay(bucket)}
							/>

							{selectedDay && (
								<div
									data-testid="activity-day-detail"
									className="rounded-xl border border-border/60 bg-background/70 p-4 text-xs space-y-3"
								>
									<div className="flex flex-wrap items-start justify-between gap-2">
										<div className="space-y-0.5 min-w-0">
											<span className="block text-sm font-semibold text-foreground">
												{formatDateKey(selectedDay.date)}
											</span>
											<p className="text-muted-foreground leading-relaxed">
												{selectedDay.focusedMinutes > 0
													? describeDayTotals(selectedDay)
													: "No recorded study activity on this day."}
											</p>
										</div>
										{activeDays.length > 0 && (
											<div className="flex shrink-0 items-center gap-1.5">
												<button
													type="button"
													aria-label="Previous study day"
													title="Jump to previous day with study activity"
													disabled={!prevActiveDay}
													onClick={() => stepActiveDay(-1)}
													className="inline-flex min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-lg border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
												>
													<ChevronLeftIcon className="size-3.5" />
													<span>Prev study day</span>
												</button>
												<button
													type="button"
													aria-label="Next study day"
													title="Jump to next day with study activity"
													disabled={!nextActiveDay}
													onClick={() => stepActiveDay(1)}
													className="inline-flex min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-lg border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
												>
													<span>Next</span>
													<ChevronRightIcon className="size-3.5" />
												</button>
											</div>
										)}
									</div>

									{/* Touch-friendly Month + Study Days picker (effortless on iPad even for 26w / 1y ranges!) */}
									{activeDays.length > 1 && (
										<div className="space-y-2 border-t border-border/50 pt-2.5">
											<div className="flex flex-wrap items-center justify-between gap-2">
												<span className="text-[11px] font-medium text-muted-foreground">
													{selectedMonthKey === "recent" ? "Recent study days" : "Study days in month"}
												</span>
												<div className="flex flex-wrap items-center gap-1.5">
													{activeDays.length > 6 && (
														<select
															aria-label="Jump to any study day"
															value={activeDays.some((d) => d.date === selectedDay.date) ? selectedDay.date : ""}
															onChange={(e) => {
																const match = activeDays.find((d) => d.date === e.target.value);
																if (match) setSelectedDay(match);
															}}
															className="min-h-9 rounded-md border border-border bg-card px-2 py-1 text-[11px] text-foreground"
														>
															<option value="" disabled>
																Jump to study day…
															</option>
															{[...activeDays].reverse().map((d) => (
																<option key={d.date} value={d.date}>
																	{formatDateKey(d.date)} ({formatMinutes(d.focusedMinutes)})
																</option>
															))}
														</select>
													)}
													{activeMonths.length > 1 && (
														<div className="flex flex-wrap items-center gap-1">
															<button
																type="button"
																onClick={() => setSelectedMonthKey("recent")}
																className={cn(
																	"min-h-8 [@media(pointer:coarse)]:min-h-10 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
																	selectedMonthKey === "recent"
																		? "bg-accent text-foreground"
																		: "text-muted-foreground hover:text-foreground",
																)}
															>
																Recent
															</button>
															{activeMonths.slice(0, 6).map((m) => (
																<button
																	key={m.key}
																	type="button"
																	onClick={() => setSelectedMonthKey(m.key)}
																	className={cn(
																		"min-h-8 [@media(pointer:coarse)]:min-h-10 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
																		selectedMonthKey === m.key
																			? "bg-accent text-foreground"
																			: "text-muted-foreground hover:text-foreground",
																	)}
																>
																	{m.label.split(" ")[0]}
																</button>
															))}
														</div>
													)}
												</div>
											</div>
											<div className="flex flex-wrap gap-1.5">
												{pickerDays.map((day) => {
													const isCurrent = selectedDay.date === day.date;
													return (
														<button
															key={day.date}
															type="button"
															onClick={() => setSelectedDay(day)}
															aria-pressed={isCurrent}
															className={cn(
																"inline-flex min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
																isCurrent
																	? "border-foreground/60 bg-accent text-foreground"
																	: "border-border/70 bg-card text-muted-foreground hover:text-foreground",
															)}
														>
															<span>{formatDateKey(day.date)}</span>
															<span className="font-mono text-[11px] opacity-80">
																{formatMinutes(day.focusedMinutes)}
															</span>
														</button>
													);
												})}
											</div>
										</div>
									)}

									{(Object.keys(selectedDay.bySubjectMinutes).length > 1 ||
										selectedDay.sessionIds[0] ||
										selectedDay.examSimMinutes > 0) && (
										<div className="space-y-2.5 border-t border-border/50 pt-2.5">
											{Object.keys(selectedDay.bySubjectMinutes).length > 1 && (
												<div className="flex flex-wrap gap-1.5">
													{Object.entries(selectedDay.bySubjectMinutes).map(([subj, mins]) => (
														<span
															key={subj}
															className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-card px-2.5 py-0.5 text-[11px] text-foreground"
														>
															<span
																className="size-2 rounded-full"
																style={{ backgroundColor: subjectColorMap.get(subj) ?? "#22c55e" }}
															/>
															{subj}: {formatMinutes(mins)}
														</span>
													))}
												</div>
											)}
											<div className="flex flex-wrap items-center gap-3">
												{selectedDay.sessionIds[0] && (
													<Link
														href={`/chat/${selectedDay.sessionIds[0]}`}
														className="inline-flex min-h-8 items-center font-medium text-foreground underline underline-offset-2 hover:opacity-80"
													>
														Open session →
													</Link>
												)}
												{selectedDay.examSimMinutes > 0 && (
													<Link
														href={
															selectedDay.examSimIds?.length === 1
																? `/exams/sim/${selectedDay.examSimIds[0]}`
																: "/exams"
														}
														className="inline-flex min-h-8 items-center font-medium text-foreground underline underline-offset-2 hover:opacity-80"
													>
														{selectedDay.examSimIds?.length === 1
															? "View this practice exam →"
															: "View practice exams →"}
													</Link>
												)}
											</div>
										</div>
									)}
								</div>
							)}
						</div>
					</section>

					{/* Two-Track Trend Charts: Study Time & Rhythm vs. Topics Mastered Without Help */}
					<div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
						{/* Chart 1: Study Time & Rhythm */}
						<section className="rounded-2xl border border-border/60 bg-card/85 p-5 space-y-3.5">
							<div className="space-y-2">
								<div>
									<h2 className="text-base font-semibold text-foreground">Study Time &amp; Rhythm</h2>
									<p className="text-xs text-muted-foreground">
										Weekly study minutes by subject (last 12 weeks) and when you usually study.
									</p>
								</div>
								{insights.subjects.length > 0 && !subjectFilter && (
									<div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
										{insights.subjects.slice(0, 6).map((subj) => (
											<span key={subj} className="inline-flex items-center gap-1.5 text-foreground/90">
												<span
													className="size-2.5 rounded-full"
													style={{ backgroundColor: subjectColorMap.get(subj) ?? "#22c55e" }}
												/>
												{subj}
											</span>
										))}
									</div>
								)}
							</div>

							{visibleWeeks.some((w) => w.totalMinutes > 0) ? (
								<div className="space-y-3">
									{/* Stacked Bar Chart with Y-Axis Scale */}
									<div className="flex gap-2 pt-1">
										<div className="flex h-36 flex-col justify-between pb-5 text-right font-mono text-[10px] text-muted-foreground tabular-nums w-9 shrink-0">
											<span>{formatMinutes(maxWeeklyMinutes)}</span>
											<span>{formatMinutes(Math.round(maxWeeklyMinutes / 2))}</span>
											<span>0m</span>
										</div>
										<div className="flex h-36 flex-1 items-end gap-1.5 border-b border-l border-border/60 px-2 pb-1">
											{visibleWeeks.map((week) => {
												const heightPct =
													week.totalMinutes > 0
														? Math.max(8, Math.round((week.totalMinutes / maxWeeklyMinutes) * 100))
														: 0;
												const subjectSegments = Object.entries(week.bySubject)
													.filter(([, mins]) => mins > 0)
													.sort((a, b) => b[1] - a[1]);
												const isActive = activeWeek?.weekStart === week.weekStart;
												return (
													<button
														key={week.weekStart}
														type="button"
														onClick={() => setSelectedWeekStart(week.weekStart)}
														onMouseEnter={() => setSelectedWeekStart(week.weekStart)}
														title={`Week of ${formatDateKey(week.weekStart)}: ${formatMinutes(week.totalMinutes)}`}
														className="group flex flex-1 flex-col items-center gap-1 h-full justify-end"
													>
														<div
															style={{ height: `${heightPct}%` }}
															className={cn(
																"flex w-full max-w-8 flex-col-reverse overflow-hidden rounded-t-md bg-border/40 transition-all",
																isActive && "ring-1 ring-foreground",
															)}
														>
															{subjectSegments.map(([subj, mins]) => {
																const segPct = week.totalMinutes > 0 ? (mins / week.totalMinutes) * 100 : 0;
																return (
																	<div
																		key={subj}
																		style={{
																			height: `${segPct}%`,
																			backgroundColor: subjectColorMap.get(subj) ?? "#22c55e",
																		}}
																	/>
																);
															})}
														</div>
														<span className="text-[10px] text-muted-foreground truncate max-w-full">
															{formatWeekTick(week.weekStart)}
														</span>
													</button>
												);
											})}
										</div>
									</div>

									{/* Interactive Selected Week Readout */}
									{activeWeek && (
										<p className="rounded-lg bg-background/60 px-3 py-1.5 text-xs text-muted-foreground">
											<strong className="text-foreground">Week of {formatDateKey(activeWeek.weekStart)}:</strong>{" "}
											{formatMinutes(activeWeek.totalMinutes)}
											{Object.keys(activeWeek.bySubject).length > 0 &&
												` (${Object.entries(activeWeek.bySubject)
													.map(([s, m]) => `${s} ${formatMinutes(m)}`)
													.join(", ")})`}
										</p>
									)}
								</div>
							) : (
								<div className="rounded-xl border border-dashed border-border p-5 text-center text-xs text-muted-foreground">
									<CalendarDaysIcon className="mx-auto mb-1.5 size-5 opacity-60" />
									Start a lesson or practice session to see your weekly rhythm here.
								</div>
							)}

							<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 border-t border-border/50 pt-3">
								<div className="space-y-1.5">
									<p className="text-xs font-semibold text-foreground">By Weekday</p>
									{WEEKDAYS.map((day, idx) => {
										const mins = insights.weekdayMinutes[idx] ?? 0;
										const pct = Math.round((mins / maxWeekdayMinutes) * 100);
										return (
											<div key={day} className="flex items-center gap-2 text-xs">
												<span className="w-8 text-muted-foreground">{day}</span>
												<div className="h-2 flex-1 overflow-hidden rounded-full bg-background">
													<div
														style={{ width: `${pct}%` }}
														className="h-full rounded-full bg-foreground/65"
													/>
												</div>
												<span className="w-10 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
													{formatMinutes(mins)}
												</span>
											</div>
										);
									})}
								</div>

								<div className="space-y-2">
									<p className="text-xs font-semibold text-foreground">When you usually study</p>
									{timeOfDayBuckets.map((b) => (
										<div key={b.label} className="space-y-1 text-xs">
											<div className="flex justify-between text-muted-foreground">
												<span>{b.label}</span>
												<span className="font-mono text-[11px] tabular-nums">{formatMinutes(b.minutes)}</span>
											</div>
											<div className="h-2 overflow-hidden rounded-full bg-background">
												<div
													style={{ width: `${b.pct}%` }}
													className="h-full rounded-full bg-foreground/50"
												/>
											</div>
										</div>
									))}
								</div>
							</div>
						</section>

						{/* Chart 2: Topics Mastered Without Help */}
						<section className="rounded-2xl border border-border/60 bg-card/85 p-5 space-y-3.5">
							<div className="space-y-2">
								<div>
									<h2 className="text-base font-semibold text-foreground">Topics Mastered Without Help</h2>
									<p className="text-xs text-muted-foreground">
										{insights.summary.consolidatedNow > 0 || insights.summary.provisionalNow > 0
											? `${insights.summary.consolidatedNow} topic${insights.summary.consolidatedNow === 1 ? "" : "s"} confirmed across spaced checks · ${insights.summary.provisionalNow} solved once, ready for a second check.`
											: "Real understanding proved through unassisted checks — tracked separately from hours spent."}
									</p>
								</div>
								{(insights.summary.consolidatedNow > 0 || insights.summary.provisionalNow > 0) && (
									<div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
										<span className="inline-flex items-center gap-2 text-foreground">
											<span
												className="h-0.5 w-4 inline-block rounded-full"
												style={{ backgroundColor: MASTERY_VISUALS.consolidated.color }}
											/>
											Confident ({insights.summary.consolidatedNow})
										</span>
										<span className="inline-flex items-center gap-2 text-foreground">
											<span
												className="h-0.5 w-4 inline-block border-t-2 border-dashed"
												style={{ borderColor: MASTERY_VISUALS.provisional_independent.color }}
											/>
											Including 1st-time solves ({insights.summary.consolidatedNow + insights.summary.provisionalNow})
										</span>
									</div>
								)}
							</div>

							{masteryChart && (insights.summary.consolidatedNow > 0 || insights.summary.provisionalNow > 0) ? (
								<div className="space-y-3">
									<svg
										viewBox={`0 0 ${masteryChart.width} ${masteryChart.height}`}
										className="w-full h-44 rounded-xl border border-border/50 bg-background/60"
										role="img"
										aria-label={`Topics mastered without help from ${masteryChart.firstDate} to ${masteryChart.lastDate}: ${masteryChart.lastPt.consolidatedCount} Confident and ${masteryChart.lastPt.consolidatedCount + masteryChart.lastPt.provisionalCount} including first-time solves`}
									>
										{/* Horizontal gridlines + Y-axis labels */}
										{masteryChart.yTicks.map((tick) => {
											const y = masteryChart.yFor(tick);
											return (
												<g key={tick}>
													<line
														x1={masteryChart.padLeft}
														y1={y}
														x2={masteryChart.width - masteryChart.padRight}
														y2={y}
														stroke="var(--border)"
														strokeOpacity="0.45"
														strokeWidth="1"
													/>
													<text
														x={masteryChart.padLeft - 6}
														y={y + 3.5}
														textAnchor="end"
														fill="var(--muted-foreground)"
														fontSize="10"
													>
														{tick}
													</text>
												</g>
											);
										})}

										{/* Confident + Getting There (sky dashed) */}
										<path
											d={masteryChart.combinedPath}
											fill="none"
											stroke={MASTERY_VISUALS.provisional_independent.color}
											strokeWidth="2"
											strokeDasharray="4 3"
										/>
										{/* Confident (emerald solid) */}
										<path
											d={masteryChart.consolidatedPath}
											fill="none"
											stroke={MASTERY_VISUALS.consolidated.color}
											strokeWidth="2.5"
										/>

										{/* End points */}
										{masteryChart.pts.map((pt, idx) => (
											<g key={pt.date}>
												<circle
													cx={masteryChart.xFor(idx)}
													cy={masteryChart.yFor(pt.consolidatedCount + pt.provisionalCount)}
													r="2.5"
													fill={MASTERY_VISUALS.provisional_independent.color}
												>
													<title>
														{formatDateKey(pt.date)}: {pt.consolidatedCount} Confident, {pt.provisionalCount} Getting There
													</title>
												</circle>
												<circle
													cx={masteryChart.xFor(idx)}
													cy={masteryChart.yFor(pt.consolidatedCount)}
													r="3"
													fill={MASTERY_VISUALS.consolidated.color}
												>
													<title>
														{formatDateKey(pt.date)}: {pt.consolidatedCount} Confident
													</title>
												</circle>
											</g>
										))}

										{/* Direct end-of-line labels inside SVG */}
										{(() => {
											const endX = masteryChart.xFor(masteryChart.pts.length - 1) + 6;
											const yConf = masteryChart.yFor(masteryChart.lastPt.consolidatedCount);
											const yTotal = masteryChart.yFor(
												masteryChart.lastPt.consolidatedCount + masteryChart.lastPt.provisionalCount,
											);
											const sameY = Math.abs(yConf - yTotal) < 12;
											return (
												<>
													<text
														x={endX}
														y={sameY ? yTotal - 5 : yTotal + 3}
														fill={MASTERY_VISUALS.provisional_independent.color}
														fontSize="10"
														fontWeight="600"
													>
														{masteryChart.lastPt.consolidatedCount + masteryChart.lastPt.provisionalCount} total
													</text>
													<text
														x={endX}
														y={sameY ? yConf + 8 : yConf + 3}
														fill={MASTERY_VISUALS.consolidated.color}
														fontSize="10"
														fontWeight="600"
													>
														{masteryChart.lastPt.consolidatedCount} confident
													</text>
												</>
											);
										})()}

										{/* X-axis start & end dates */}
										<text
											x={masteryChart.padLeft}
											y={masteryChart.height - 6}
											fill="var(--muted-foreground)"
											fontSize="10"
										>
											{masteryChart.firstDate}
										</text>
										<text
											x={masteryChart.width - masteryChart.padRight}
											y={masteryChart.height - 6}
											textAnchor="end"
											fill="var(--muted-foreground)"
											fontSize="10"
										>
											{masteryChart.lastDate}
										</text>
									</svg>
									<details className="rounded-lg border border-border/50 bg-background/40 px-3 py-2 text-xs text-muted-foreground">
										<summary className="cursor-pointer font-medium text-foreground/85 hover:text-foreground">
											View mastery timeline table ({masteryChart.pts.length} checkpoints)
										</summary>
										<div className="mt-2 max-h-40 overflow-y-auto">
											<table className="w-full text-left text-[11px]">
												<thead className="border-b border-border/50 text-muted-foreground">
													<tr>
														<th className="py-1 pr-3 font-medium">Date</th>
														<th className="py-1 pr-3 font-medium">Confident</th>
														<th className="py-1 font-medium">Including 1st-time solves</th>
													</tr>
												</thead>
												<tbody>
													{masteryChart.pts.map((pt) => (
														<tr key={pt.date} className="border-b border-border/30 last:border-0">
															<td className="py-1 pr-3 text-foreground">{formatDateKey(pt.date)}</td>
															<td className="py-1 pr-3 font-mono">{pt.consolidatedCount}</td>
															<td className="py-1 font-mono">{pt.consolidatedCount + pt.provisionalCount}</td>
														</tr>
													))}
												</tbody>
											</table>
										</div>
									</details>
								</div>
							) : (
								<div className="rounded-xl border border-dashed border-border p-6 text-center space-y-2 text-xs text-muted-foreground">
									<p>
										Solve practice checks without hints to watch your mastery progress grow here.
									</p>
									<Link href="/memory" className="inline-block font-medium text-foreground underline">
										Open Learning Profile
									</Link>
								</div>
							)}

							<p className="rounded-xl border border-border/50 bg-background/50 px-3.5 py-2.5 text-xs text-muted-foreground leading-relaxed">
								Time spent shows your steady routine; topics mastered shows what you can reliably solve on your own on exam day.
							</p>
						</section>
					</div>
				</div>
			</main>
		</div>
	);
}
