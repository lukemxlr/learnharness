"use client";

import { ProgressNav } from "@/components/progress-nav";
import { DailyGoal } from "@/components/dashboard/daily-goal";
import { StreakCard } from "@/components/progress/streak-card";
import { activityKinds } from "@/src/core";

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
	{ days: 7, label: "Week", caption: "Last 7 days" },
	{ days: 30, label: "Month", caption: "Last 30 days" },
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

function hasDayActivity(day: ActivityDayBucket) {
	return day.focusedMinutes > 0 || day.practiceSolved > 0 || day.flashcardReviews > 0;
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
		if (day.focusedMinutes > 0) parts.push(formatMinutes(day.focusedMinutes));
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
		parts.push(`${day.flashcardReviews} flashcard${day.flashcardReviews === 1 ? "" : "s"}`);
	}
	return parts.join(" · ");
}

export function ActivityInsightsPage({ initialInsights }: { initialInsights: ActivityInsightsPayload }) {
	const [insights, setInsights] = useState<ActivityInsightsPayload>(initialInsights);
	const [rangeDays, setRangeDays] = useState<number>(initialInsights.rangeDays || 365);
	const [loadedRangeDays, setLoadedRangeDays] = useState<number>(initialInsights.rangeDays || 365);
	const [subjectFilter, setSubjectFilter] = useState(initialInsights.subjectFilter ?? "");
	const [loadedSubject, setLoadedSubject] = useState(initialInsights.subjectFilter ?? "");
	const [loadingFilter, setLoadingFilter] = useState(false);
	const [filterError, setFilterError] = useState<string | null>(null);
	const fetchSeqRef = useRef(0);
	const abortRef = useRef<AbortController | null>(null);
	const [selectedDay, setSelectedDay] = useState<ActivityDayBucket | null>(() => {
		const active = [...initialInsights.heatmapDays].reverse().find(hasDayActivity);
		return active ?? initialInsights.heatmapDays.at(-1) ?? null;
	});
	const [selectedWeekStart, setSelectedWeekStart] = useState<string | null>(null);
	const [weeklyDisplayMode, setWeeklyDisplayMode] = useState<"bars" | "list">("bars");
	const userChoseWeeklyModeRef = useRef(false);
	const weeklyBarsScrollRef = useRef<HTMLDivElement>(null);
	const [menuOpen, setMenuOpen] = useState(false);
	const [rebuilding, setRebuilding] = useState(false);
	const [rebuildError, setRebuildError] = useState<string | null>(null);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const mqCoarse = window.matchMedia("(pointer: coarse)");
		const mqCompact = window.matchMedia("(max-width: 640px)");
		const syncMode = () => {
			if (userChoseWeeklyModeRef.current) return;
			setWeeklyDisplayMode(mqCoarse.matches || mqCompact.matches ? "list" : "bars");
		};
		syncMode();
		mqCoarse.addEventListener("change", syncMode);
		mqCompact.addEventListener("change", syncMode);
		return () => {
			mqCoarse.removeEventListener("change", syncMode);
			mqCompact.removeEventListener("change", syncMode);
		};
	}, []);

	const [filters, setFilters] = useState({from:"",to:"",goalId:"",kind:""});
	const [loadedFilters, setLoadedFilters] = useState(filters);
	const [dates, setDates] = useState({from:"",to:""});
	const fetchInsights = useCallback(async (days: number, subject: string, extra = filters) => {
		setFilters(extra);
		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		const seq = ++fetchSeqRef.current;
		setLoadingFilter(true);
		setFilterError(null);
		try {
			const params = new URLSearchParams({ days: String(days) });
			for (const [key,value] of Object.entries(extra)) if (value) params.set(key,value);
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
			setLoadedFilters(extra);
			setLoadedRangeDays(days);
			setLoadedSubject(subject);
			setSelectedWeekStart(null);
			setSelectedDay((prev) => {
				const latestActive = [...next.heatmapDays].reverse().find(hasDayActivity);
				if (prev) {
					const found = next.heatmapDays.find((d) => d.date === prev.date);
					if (found && (hasDayActivity(found) || !latestActive)) return found;
				}
				return latestActive ?? next.heatmapDays.at(-1) ?? null;
			});
		} catch (err) {
			if (err instanceof DOMException && err.name === "AbortError") return;
			if (seq !== fetchSeqRef.current) return;
			setFilterError("Could not reach the server to update activity. Showing your last loaded view.");
		} finally {
			if (seq === fetchSeqRef.current) setLoadingFilter(false);
		}
	}, [filters]);

	useEffect(() => () => abortRef.current?.abort(), []);
	useServerEvent("daily-goal-changed", () => void fetchInsights(rangeDays, subjectFilter));

	useServerEvent("chats-changed", () => void fetchInsights(rangeDays, subjectFilter));
	useServerEvent("activity-index-changed", () => void fetchInsights(rangeDays, subjectFilter));
	useServerEvent("learner-memory-changed", () => void fetchInsights(rangeDays, subjectFilter));
	useServerEvent("plugin-message", () => void fetchInsights(rangeDays, subjectFilter));
	useServerResync(() => void fetchInsights(rangeDays, subjectFilter));

	async function rebuildIndex() {
		setRebuilding(true);
		setMenuOpen(false);
		setRebuildError(null);
		try {
			const res = await fetch("/api/activity/insights", { method: "POST" });
			if (!res.ok) {
				setRebuildError("Could not rebuild activity data right now — showing your last loaded view.");
				return;
			}
			setRebuildError(null);
			await fetchInsights(rangeDays, subjectFilter);
		} catch {
			setRebuildError("Network error while rebuilding activity data — showing your last loaded view.");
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
		const activeDays = recent.filter(hasDayActivity).length;
		const solved = recent.reduce((acc, d) => acc + d.practiceSolved, 0);
		const reviews = recent.reduce((acc, d) => acc + d.flashcardReviews, 0);
		return { minutes, activeDays, solved, reviews };
	}, [insights.heatmapDays]);

	const visibleWeeks = useMemo(() => insights.weeklyEffort.slice(-12), [insights.weeklyEffort]);
	const maxWeeklyMinutes = useMemo(
		() => Math.max(30, ...visibleWeeks.map((w) => w.totalMinutes)),
		[visibleWeeks],
	);
	const latestCalendarWeek = useMemo(() => visibleWeeks.at(-1) ?? null, [visibleWeeks]);
	const latestActiveWeek = useMemo(
		() => [...visibleWeeks].reverse().find((w) => w.totalMinutes > 0) ?? latestCalendarWeek,
		[visibleWeeks, latestCalendarWeek],
	);
	const isLatestActiveCurrentWeek = Boolean(
		latestActiveWeek && latestCalendarWeek && latestActiveWeek.weekStart === latestCalendarWeek.weekStart,
	);
	const activeWeek = useMemo(() => {
		if (selectedWeekStart) {
			const found = visibleWeeks.find((w) => w.weekStart === selectedWeekStart);
			if (found) return found;
		}
		return latestActiveWeek;
	}, [visibleWeeks, selectedWeekStart, latestActiveWeek]);

	useEffect(() => {
		if (weeklyDisplayMode !== "bars") return;
		const el = weeklyBarsScrollRef.current;
		if (!el) return;
		if (el.scrollWidth > el.clientWidth) {
			el.scrollLeft = el.scrollWidth;
		}
	}, [weeklyDisplayMode, visibleWeeks]);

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

	const activeRangeCaption = loadedFilters.from ? loadedFilters.from + " – " + loadedFilters.to : RANGE_OPTIONS.find((o) => o.days === loadedRangeDays)?.caption ?? `Last ${loadedRangeDays} days`;

	const activeDays = useMemo(
		() => insights.heatmapDays.filter(hasDayActivity).sort((a, b) => a.date.localeCompare(b.date)),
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
		<div className="study-page flex h-dvh flex-col bg-background text-foreground font-sans">
			<TopBar>
				<h1 className="font-title text-2xl sm:text-3xl tracking-tight truncate">Progress</h1>
				<div className="flex-1" aria-hidden="true" />
				<div className="relative" data-activity-menu>
					<button
						type="button"
						aria-label="Activity data options"
						aria-expanded={menuOpen}
						onClick={() => setMenuOpen((v) => !v)}
						className="flex size-11 items-center justify-center rounded-lg border border-border/70 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<MoreHorizontalIcon className="size-4" />
					</button>
					{menuOpen && (
						<div className="absolute right-0 top-12 z-30 w-52 rounded-xl border border-border bg-popover p-1.5 shadow-xl space-y-0.5 text-xs">
							<button
								type="button"
								onClick={exportJson}
								className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground hover:bg-accent"
							>
								<DownloadIcon className="size-3.5" />
								<span>Download Activity (JSON)</span>
							</button>
							<button
								type="button"
								disabled={rebuilding}
								onClick={() => void rebuildIndex()}
								className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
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
					<ProgressNav activity />
					{/* Actionable Weekly Summary Banner */}
					<section className="study-focus rounded-xl p-6 flex flex-wrap items-center justify-between gap-4">
						<div className="space-y-1">
							<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
								Study activity · {loadedFilters.from ? insights.heatmapDays.slice(-7)[0]?.date + " – " + loadedFilters.to : "past 7 days"}
							</p>
							<p className="text-xl font-semibold text-foreground">
								{last7DaysSummary.minutes > 0
									? `${formatMinutes(last7DaysSummary.minutes)} studied across ${last7DaysSummary.activeDays} day${last7DaysSummary.activeDays === 1 ? "" : "s"}${
											last7DaysSummary.solved > 0
												? ` · ${last7DaysSummary.solved} problem${last7DaysSummary.solved === 1 ? "" : "s"} solved`
												: ""
										}`
									: last7DaysSummary.solved > 0
										? `${last7DaysSummary.solved} problem${last7DaysSummary.solved === 1 ? "" : "s"} solved`
										: last7DaysSummary.reviews > 0
											? `${last7DaysSummary.reviews} card review${last7DaysSummary.reviews === 1 ? "" : "s"}`
											: "No study sessions in this period"}
							</p>
							<p className="text-xs text-muted-foreground">
								{activeRangeCaption}
								{loadedSubject ? ` (${loadedSubject})` : ""}: {formatMinutes(insights.summary.totalMinutes)} total ·{" "}
								{insights.summary.activeDays} active day{insights.summary.activeDays === 1 ? "" : "s"}
								{latestActiveWeek && latestActiveWeek.totalMinutes > 0
									? isLatestActiveCurrentWeek
										? ` · This week: ${formatMinutes(latestActiveWeek.totalMinutes)}`
										: ` · Last active week (${formatWeekTick(latestActiveWeek.weekStart)}): ${formatMinutes(latestActiveWeek.totalMinutes)}`
									: ""}
							</p>
						</div>
						<Button asChild size="sm" variant="outline" className="min-h-11 gap-1.5">
							<Link
								prefetch={false}
								href={
									loadedSubject && loadedSubject.toLowerCase() === "flashcards"
										? "/plugins/flashcards/library"
										: loadedSubject
											? `/memory?due=1&subject=${encodeURIComponent(loadedSubject)}`
											: "/memory?due=1"
								}
							>
								<span>
									{loadedSubject && loadedSubject.toLowerCase() === "flashcards"
										? "Review Due Flashcards"
										: loadedSubject
											? `Review Due in ${loadedSubject}`
											: "Review Due Topics"}
								</span>
								<ArrowRightIcon className="size-3.5" />
							</Link>
						</Button>
					</section>

					<StreakCard />

					{rebuildError && (
						<div
							role="alert"
							data-testid="activity-rebuild-error"
							className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-card px-4 py-2.5 text-xs text-destructive"
						>
							<span>{rebuildError}</span>
							<div className="flex items-center gap-2">
								<Button
									type="button"
									size="xs"
									variant="outline"
									disabled={rebuilding}
									onClick={() => void rebuildIndex()}
									className="min-h-11"
								>
									{rebuilding ? "Rebuilding…" : "Retry rebuild"}
								</Button>
								<Button
									type="button"
									size="xs"
									variant="ghost"
									onClick={() => setRebuildError(null)}
									className="min-h-11"
								>
									Dismiss
								</Button>
							</div>
						</div>
					)}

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
									disabled={loadingFilter}
									onClick={() => void fetchInsights(rangeDays, subjectFilter)}
									className="min-h-11"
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
										setFilters(loadedFilters);
										setFilterError(null);
									}}
									className="min-h-11"
								>
									Reset filter
								</Button>
							</div>
						</div>
					)}

					<section className="py-2 space-y-4">
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div className="flex items-center gap-2.5">
								<h2 className="text-xl font-semibold text-foreground">Study Calendar</h2>
								{loadingFilter && (
									<span role="status" className="text-xs text-muted-foreground">
										Updating…
									</span>
								)}
							</div>

							<div className="flex flex-wrap items-center gap-2">
								<div className="inline-flex flex-wrap rounded-xl border border-border/70 bg-background/70 p-0.5">
									{RANGE_OPTIONS.map((opt) => (
										<button
											key={opt.days}
											type="button"
											aria-pressed={!filters.from && rangeDays === opt.days}
											onClick={() => {
												setRangeDays(opt.days);
												setDates({from:"",to:""});
												void fetchInsights(opt.days, subjectFilter, {...filters,from:"",to:""});
											}}
											className={cn(
												"min-h-11 rounded-lg px-3 py-1 text-xs font-medium transition-colors",
												!filters.from && rangeDays === opt.days
													? "bg-accent text-foreground"
													: "text-muted-foreground hover:text-foreground",
											)}
										>
											{opt.label}
										</button>
									))}
								</div>

								<form className="flex flex-wrap items-center gap-2" onSubmit={event => {
									event.preventDefault();
									void fetchInsights(rangeDays,subjectFilter,{...filters,...dates});
								}}>
									{(["from","to"] as const).map(key => <label key={key} className="text-sm capitalize">{key} <input required type="date" className="min-h-11 rounded-lg border px-2" value={dates[key]} min={key === "to" ? dates.from : undefined} onChange={event => setDates({...dates,[key]:event.target.value})}/></label>)}
									<button className="min-h-11 rounded-lg border px-3 text-sm">Apply dates</button>
								</form>
								<select aria-label="Learning goal" className="min-h-11 max-w-full rounded-lg border bg-background px-2" value={filters.goalId} onChange={event=>void fetchInsights(rangeDays,subjectFilter,{...filters,goalId:event.target.value})}>
									<option value="">All goals</option>
									{insights.goals?.map(g=><option key={g.id} value={g.id}>{g.title}</option>)}
								</select>
								<select aria-label="Activity type" className="min-h-11 rounded-lg border bg-background px-2" value={filters.kind} onChange={event=>void fetchInsights(rangeDays,subjectFilter,{...filters,kind:event.target.value})}>
									<option value="">All activity types</option>
									{activityKinds.map(k=><option key={k} value={k}>{k}</option>)}
								</select>
								{(insights.subjects.length > 0 || subjectFilter) && (
									<select
										value={subjectFilter}
										aria-label="Filter activity by subject"
										onChange={(e) => {
											setSubjectFilter(e.target.value);
											void fetchInsights(rangeDays, e.target.value);
										}}
										className="min-h-11 rounded-lg border border-border bg-background/70 px-3 py-1 text-xs text-foreground"
									>
										<option value="">All Subjects</option>
										{subjectFilter && !insights.subjects.includes(subjectFilter) && <option value={subjectFilter}>{subjectFilter}</option>}
										{insights.subjects.map((subj) => (
											<option key={subj} value={subj}>
												{subj}
											</option>
										))}
									</select>
								)}
							</div>
						</div>

						{activeDays.length === 0 ? (
							<div className="space-y-3 rounded-xl bg-background/60 p-6 text-center">
								<p className="text-sm text-muted-foreground">No activity for this period. Lessons, practice, exams and card reviews appear here.</p>
								<Link prefetch={false} href="/chat/new" className="study-primary inline-flex min-h-11 items-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground">Start a lesson</Link>
							</div>
						) : <ActivityHeatmapGrid
							days={insights.heatmapDays}
							rangeLabel={activeRangeCaption}
							selectedDate={selectedDay?.date ?? null}
							onSelectDate={(bucket) => setSelectedDay(bucket)}
						/>}

						{selectedDay && (
							<div
								data-testid="activity-day-detail"
								className="min-w-0 border-t border-border/50 pt-4 text-xs space-y-3"
							>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 min-w-0">
										<span className="text-sm font-semibold text-foreground">
											{formatDateKey(selectedDay.date)}
										</span>
										<span className="text-muted-foreground">
											{hasDayActivity(selectedDay)
												? describeDayTotals(selectedDay)
												: "No recorded study activity on this day."}
										</span>
									</div>
									{activeDays.length > 1 && (
										<div className="flex shrink-0 items-center gap-1.5">
											<button
												type="button"
												aria-label="Previous study day"
												title="Jump to previous day with study activity"
												disabled={!prevActiveDay}
												onClick={() => stepActiveDay(-1)}
												className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-border/70 bg-background/70 px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
											>
												<ChevronLeftIcon className="size-3.5" />
												<span>Prev</span>
											</button>
											<button
												type="button"
												aria-label="Next study day"
												title="Jump to next day with study activity"
												disabled={!nextActiveDay}
												onClick={() => stepActiveDay(1)}
												className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-border/70 bg-background/70 px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
											>
												<span>Next</span>
												<ChevronRightIcon className="size-3.5" />
											</button>
										</div>
									)}
								</div>

								{selectedDay.time && <p className="text-sm text-muted-foreground">
									Estimated {selectedDay.time.basis.estimatedMinutes} min · External {selectedDay.time.basis.externalMinutes} min · Timer {selectedDay.time.basis.timerMinutes} min · Corrections {selectedDay.time.correctionMinutes} min · Overlap removed {selectedDay.time.overlapMinutes} min
								</p>}
								<details key={selectedDay.date}><summary className="cursor-pointer py-3">Edit learning time for this day (all activities)</summary>
									<DailyGoal initialDate={selectedDay.date} />
								</details>
								{(Object.keys(selectedDay.bySubjectMinutes).length > 1 ||
									selectedDay.sessionIds[0] ||
									selectedDay.examSimMinutes > 0) && (
									<div className="space-y-2.5">
										{Object.keys(selectedDay.bySubjectMinutes).length > 1 && (
											<div className="flex flex-wrap gap-1.5">
												{Object.entries(selectedDay.bySubjectMinutes).map(([subj, mins]) => (
													<span
														key={subj}
														className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-background/70 px-2.5 py-0.5 text-[11px] text-foreground"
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
										{(() => {
											const dayItems: Array<{ key: string; href: string; label: string; kind: "Session" | "Practice exam" }> = [
												...selectedDay.sessionIds.map((sid, idx) => ({
													key: `chat:${sid}`,
													href: `/chat/${encodeURIComponent(sid)}`,
													label: (insights.sessionTitles?.[sid] || `Study session ${idx + 1}`) + " · " + formatMinutes(selectedDay.durations?.[sid] ?? 0),
													kind: "Session" as const,
												})),
												...(selectedDay.examSimIds ?? []).map((eid, idx) => ({
													key: `exam:${eid}`,
													href: `/exams/sim/${eid}`,
													label: (insights.examSimTitles?.[eid] || `Practice exam ${idx + 1}`) + " · " + formatMinutes(selectedDay.durations?.[eid] ?? 0),
													kind: "Practice exam" as const,
												})),
											];
											if (dayItems.length === 0 && selectedDay.examSimMinutes > 0) {
												dayItems.push({
													key: "exams-fallback",
													href: "/exams",
													label: "Practice exams",
													kind: "Practice exam",
												});
											}
											if (dayItems.length === 0) return null;
											const visibleItems = dayItems.slice(0, 4);
											const extraItems = dayItems.slice(4);
											return (
												<div className="space-y-1.5">
													<div className="flex flex-wrap items-center gap-2">
														{visibleItems.map((item) => (
															<Link
																prefetch={false}
																key={item.key}
																href={item.href}
																className="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-lg border border-border/70 bg-background/70 px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
															>
																<span className="text-[10px] uppercase tracking-wide text-muted-foreground shrink-0">
																	{item.kind}
																</span>
																<span className="truncate max-w-60">{item.label}</span>
																<ArrowRightIcon className="size-3 shrink-0 text-muted-foreground" />
															</Link>
														))}
													</div>
													{extraItems.length > 0 && (
														<details className="text-xs">
															<summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
																<span>Show {extraItems.length} more from this day</span>
															</summary>
															<div className="mt-1.5 flex flex-wrap items-center gap-2">
																{extraItems.map((item) => (
																	<Link
																		prefetch={false}
																		key={item.key}
																		href={item.href}
																		className="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-lg border border-border/70 bg-background/70 px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
																	>
																		<span className="text-[10px] uppercase tracking-wide text-muted-foreground shrink-0">
																			{item.kind}
																		</span>
																		<span className="truncate max-w-60">{item.label}</span>
																		<ArrowRightIcon className="size-3 shrink-0 text-muted-foreground" />
																	</Link>
																))}
															</div>
														</details>
													)}
												</div>
											);
										})()}
									</div>
								)}
							</div>
						)}
					</section>

					{/* Two-Track Trend Charts: Study Time & Rhythm vs. Topics Mastered Without Help */}
					{(insights.summary.activeDays > 0 || insights.summary.consolidatedNow > 0 || insights.summary.provisionalNow > 0) && <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
						{/* Chart 1: Study Time & Rhythm */}
						<section className="rounded-2xl border border-border/60 bg-card/85 p-5 space-y-3.5">
							<div className="space-y-2">
								<div className="flex flex-wrap items-start justify-between gap-2">
									<h2 className="text-xl font-semibold text-foreground">Study Time &amp; Rhythm</h2>
									{visibleWeeks.some((w) => w.totalMinutes > 0) && (
										<div
											role="group"
											aria-label="Weekly study time view"
											className="inline-flex rounded-lg border border-border/70 bg-background p-0.5 text-xs"
										>
											<button
												type="button"
												aria-pressed={weeklyDisplayMode === "bars"}
												onClick={() => {
													userChoseWeeklyModeRef.current = true;
													setWeeklyDisplayMode("bars");
												}}
												className={cn(
													"min-h-11 rounded-md px-2.5 py-1 font-medium transition-colors",
													weeklyDisplayMode === "bars"
														? "bg-accent text-foreground"
														: "text-muted-foreground hover:text-foreground",
												)}
											>
												Chart
											</button>
											<button
												type="button"
												aria-pressed={weeklyDisplayMode === "list"}
												onClick={() => {
													userChoseWeeklyModeRef.current = true;
													setWeeklyDisplayMode("list");
												}}
												className={cn(
													"min-h-11 rounded-md px-2.5 py-1 font-medium transition-colors",
													weeklyDisplayMode === "list"
														? "bg-accent text-foreground"
														: "text-muted-foreground hover:text-foreground",
												)}
											>
												Weekly list
											</button>
										</div>
									)}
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
									{weeklyDisplayMode === "bars" ? (
										/* Proportional Stacked Bar Chart with Y-Axis Scale (fits 12w cleanly on Desktop; 44px touch columns + right-scroll on coarse pointers) */
										<div className="flex gap-2 pt-1">
											<div className="flex h-36 flex-col justify-between pb-5 text-right font-mono text-[10px] text-muted-foreground tabular-nums w-9 shrink-0">
												<span>{formatMinutes(maxWeeklyMinutes)}</span>
												<span>{formatMinutes(Math.round(maxWeeklyMinutes / 2))}</span>
												<span>0m</span>
											</div>
											<div ref={weeklyBarsScrollRef} className="flex-1 overflow-x-auto pb-1">
												<div className="flex h-36 w-max min-w-full items-end gap-1.5 border-b border-l border-border/60 px-2 pb-1">
													{visibleWeeks.map((week) => {
														const exactPct =
															week.totalMinutes > 0
																? Math.min(100, (week.totalMinutes / maxWeeklyMinutes) * 100)
																: 0;
														const subjectSegments = Object.entries(week.bySubject)
															.filter(([, mins]) => mins > 0)
															.sort((a, b) => b[1] - a[1]);
														const isActive = activeWeek?.weekStart === week.weekStart;
														return (
															<button
																key={week.weekStart}
																type="button"
																aria-pressed={isActive}
																onClick={() => setSelectedWeekStart(week.weekStart)}
																onMouseEnter={() => setSelectedWeekStart(week.weekStart)}
																title={`Week of ${formatDateKey(week.weekStart)}: ${formatMinutes(week.totalMinutes)}`}
																className="group flex flex-1 min-w-0 [@media(pointer:coarse)]:min-w-11 flex-col items-center gap-1 h-full justify-end rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
															>
																<div className="flex w-full flex-1 items-end justify-center">
																	<div
																		style={{
																			height: `${exactPct}%`,
																			minHeight: week.totalMinutes > 0 ? "2px" : undefined,
																		}}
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
																</div>
																<span className="text-[10px] text-muted-foreground truncate max-w-full">
																	{formatWeekTick(week.weekStart)}
																</span>
															</button>
														);
													})}
												</div>
											</div>
										</div>
									) : (
										/* Touch-friendly Weekly List View (44px rows with exact proportional horizontal bars) */
										<div className="space-y-1.5" role="group" aria-label="Weekly study breakdown">
											{[...visibleWeeks].reverse().map((week) => {
												const isActive = activeWeek?.weekStart === week.weekStart;
												const widthPct =
													week.totalMinutes > 0
														? Math.min(100, (week.totalMinutes / maxWeeklyMinutes) * 100)
														: 0;
												const subjectSegments = Object.entries(week.bySubject)
													.filter(([, mins]) => mins > 0)
													.sort((a, b) => b[1] - a[1]);
												return (
													<button
														key={week.weekStart}
														type="button"
														aria-pressed={isActive}
														onClick={() => setSelectedWeekStart(week.weekStart)}
														className={cn(
															"flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-xs transition-colors",
															isActive
																? "border-foreground bg-accent text-foreground"
																: "border-border/60 bg-background/60 text-foreground hover:border-border",
														)}
													>
														<span className="w-16 shrink-0 font-medium">{formatWeekTick(week.weekStart)}</span>
														<div className="h-2.5 flex-1 overflow-hidden rounded-full bg-border/40">
															{week.totalMinutes > 0 && (
																<div
																	style={{ width: `${widthPct}%`, minWidth: "2px" }}
																	className="flex h-full overflow-hidden rounded-full"
																>
																	{subjectSegments.map(([subj, mins]) => (
																		<div
																			key={subj}
																			style={{
																				width: `${(mins / week.totalMinutes) * 100}%`,
																				backgroundColor: subjectColorMap.get(subj) ?? "#22c55e",
																			}}
																		/>
																	))}
																</div>
															)}
														</div>
														<span className="w-14 shrink-0 text-right font-mono tabular-nums text-muted-foreground">
															{formatMinutes(week.totalMinutes)}
														</span>
													</button>
												);
											})}
										</div>
									)}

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
									<p className="text-xs font-semibold text-foreground">When you usually study · in-app estimates only</p>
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
							<p className="text-xs text-muted-foreground">All subjects · past year · unaffected by activity filters</p>
							<div className="space-y-2">
								<div>
									<h2 className="text-xl font-semibold text-foreground">Topics Mastered Without Help</h2>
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
													<title>{`${formatDateKey(pt.date)}: ${pt.consolidatedCount} Confident, ${pt.provisionalCount} Getting There`}</title>
												</circle>
												<circle
													cx={masteryChart.xFor(idx)}
													cy={masteryChart.yFor(pt.consolidatedCount)}
													r="3"
													fill={MASTERY_VISUALS.consolidated.color}
												>
													<title>{`${formatDateKey(pt.date)}: ${pt.consolidatedCount} Confident`}</title>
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
										<summary className="flex min-h-11 items-center cursor-pointer font-medium text-foreground/85 hover:text-foreground">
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
									<Link prefetch={false} href="/memory" className="inline-flex min-h-11 items-center font-medium text-foreground underline">
										See skills &amp; weak spots
									</Link>
								</div>
							)}

							<p className="rounded-xl border border-border/50 bg-background/50 px-3.5 py-2.5 text-xs text-muted-foreground leading-relaxed">
								Study time measures effort. Skills are confirmed through separate checks without help.
							</p>
						</section>
					</div>}
				</div>
			</main>
		</div>
	);
}
