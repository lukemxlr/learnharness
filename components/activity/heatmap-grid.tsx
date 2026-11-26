"use client";

/**
 * Reusable Classic 7-Row Weekday Calendar Activity Heatmap (Mon–Sun rows).
 * Shared between /activity (12w / 26w / 52w) and the Dashboard (compact 12w).
 * Uses theme-aware CSS variables (`--lh-success`, `--card`, `--border`) for Dark & Light modes,
 * clean Sans-Serif labels, accurate time-range caption, and proportional cell sizing.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { ActivityDayBucket } from "@/src/core";
import { formatDateKey } from "@/components/ui/study-format";
import { cn } from "@/lib/utils";

export interface ActivityHeatmapGridProps {
	days: readonly ActivityDayBucket[];
	compact?: boolean;
	rangeLabel?: string;
	selectedDate?: string | null;
	onSelectDate?: (bucket: ActivityDayBucket) => void;
	className?: string;
}

const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function intensityLevel(minutes: number): 0 | 1 | 2 | 3 | 4 {
	if (minutes <= 0) return 0;
	if (minutes < 20) return 1;
	if (minutes < 45) return 2;
	if (minutes < 90) return 3;
	return 4;
}

function weeklyIntensityLevel(minutes: number): 0 | 1 | 2 | 3 | 4 {
	if (minutes <= 0) return 0;
	if (minutes < 45) return 1;
	if (minutes < 120) return 2;
	if (minutes < 240) return 3;
	return 4;
}

function cellBackground(level: 0 | 1 | 2 | 3 | 4): string {
	switch (level) {
		case 0:
			return "color-mix(in srgb, var(--border) 38%, var(--card))";
		case 1:
			return "color-mix(in srgb, var(--lh-success) 26%, var(--card))";
		case 2:
			return "color-mix(in srgb, var(--lh-success) 50%, var(--card))";
		case 3:
			return "color-mix(in srgb, var(--lh-success) 76%, var(--card))";
		case 4:
			return "var(--lh-success)";
	}
}

function formatCompactMinutes(minutes: number): string {
	const rounded = Math.max(0, Math.round(minutes));
	if (rounded < 60) return `${rounded}m`;
	const h = Math.floor(rounded / 60);
	const m = rounded % 60;
	return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function mondayIndex(isoDate: string): number {
	const d = new Date(`${isoDate}T12:00:00Z`);
	const jsDay = d.getUTCDay(); // 0=Sun..6=Sat
	return (jsDay + 6) % 7; // 0=Mon..6=Sun
}

export function ActivityHeatmapGrid({
	days,
	compact = false,
	rangeLabel,
	selectedDate,
	onSelectDate,
	className,
}: ActivityHeatmapGridProps) {
	const { columns, monthHeaders, inferredRangeLabel } = useMemo(() => {
		if (days.length === 0) {
			return {
				columns: [] as Array<Array<ActivityDayBucket | null>>,
				monthHeaders: [] as string[],
				inferredRangeLabel: "Study calendar",
			};
		}
		const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
		const firstWeekday = mondayIndex(sorted[0]!.date);
		const padded: Array<ActivityDayBucket | null> = [];
		for (let i = 0; i < firstWeekday; i++) padded.push(null);
		for (const bucket of sorted) padded.push(bucket);
		while (padded.length % 7 !== 0) padded.push(null);

		const cols: Array<Array<ActivityDayBucket | null>> = [];
		const months: string[] = [];
		let lastMonth = -1;

		for (let c = 0; c < padded.length; c += 7) {
			const week = padded.slice(c, c + 7);
			cols.push(week);
			const realDays = week.filter((d): d is ActivityDayBucket => d !== null);
			// Stamp a month header on the column containing the 1st of a new month,
			// or on the first full column when starting mid-month (avoiding leading padding columns).
			const firstOfMonth = realDays.find((d) => d.date.endsWith("-01"));
			const anchor = firstOfMonth ?? (c === 0 && realDays.length >= 4 ? realDays[0] : c === 7 && lastMonth === -1 ? realDays[0] : null);
			if (anchor) {
				const m = Number(anchor.date.slice(5, 7)) - 1;
				if (m !== lastMonth) {
					months.push(MONTHS[m] ?? "");
					lastMonth = m;
				} else {
					months.push("");
				}
			} else {
				months.push("");
			}
		}

		const weeks = Math.max(1, Math.round(sorted.length / 7));
		const label = weeks >= 50 ? "Last 12 months" : `Last ${weeks} weeks`;
		return { columns: cols, monthHeaders: months, inferredRangeLabel: label };
	}, [days]);

	const sortedDays = useMemo(
		() => [...days].sort((a, b) => a.date.localeCompare(b.date)),
		[days],
	);
	const cellRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
	const [focusedDate, setFocusedDate] = useState<string | null>(null);
	const activeTabDate = useMemo(() => {
		if (focusedDate && sortedDays.some((d) => d.date === focusedDate)) return focusedDate;
		if (selectedDate && sortedDays.some((d) => d.date === selectedDate)) return selectedDate;
		return sortedDays[sortedDays.length - 1]?.date ?? null;
	}, [focusedDate, selectedDate, sortedDays]);

	const moveFocusToDate = (nextBucket: ActivityDayBucket | undefined) => {
		if (!nextBucket) return;
		setFocusedDate(nextBucket.date);
		onSelectDate?.(nextBucket);
		requestAnimationFrame(() => {
			cellRefs.current.get(nextBucket.date)?.focus();
		});
	};

	const summaryStats = useMemo(() => {
		let activeDays = 0;
		let totalMinutes = 0;
		for (const d of days) {
			if (d.focusedMinutes > 0) {
				activeDays += 1;
				totalMinutes += d.focusedMinutes;
			}
		}
		return { activeDays, totalMinutes };
	}, [days]);
	const compactSummaryText =
		summaryStats.activeDays > 0
			? `${summaryStats.activeDays} active ${summaryStats.activeDays === 1 ? "day" : "days"} · ${formatCompactMinutes(summaryStats.totalMinutes)}`
			: "No study logged yet";

	// Offer Weekly summary + large 7-day picker across ALL interactive ranges (including 12w!)
	// and dynamically follow pointer/viewport changes (e.g. resizing into iPad Split View) until the learner chooses manually.
	const isLongRange = columns.length > 20;
	const supportsWeeklyToggle = Boolean(onSelectDate && !compact && columns.length >= 2);
	const [densityMode, setDensityMode] = useState<"daily" | "weekly">("daily");
	const userChoseDensityRef = useRef(false);
	const weekPickerRef = useRef<HTMLDivElement>(null);
	const weekPickerHeadingRef = useRef<HTMLParagraphElement>(null);

	useEffect(() => {
		if (!supportsWeeklyToggle || typeof window === "undefined") return;
		const mqCoarse = window.matchMedia("(pointer: coarse)");
		const mqSplit = window.matchMedia("(max-width: 640px)");
		const mqNarrow = window.matchMedia("(max-width: 1023px)");
		const syncDensity = () => {
			if (userChoseDensityRef.current) return;
			const shouldUseWeekly = mqCoarse.matches || mqSplit.matches || (isLongRange && mqNarrow.matches);
			setDensityMode(shouldUseWeekly ? "weekly" : "daily");
		};
		syncDensity();
		mqCoarse.addEventListener("change", syncDensity);
		mqSplit.addEventListener("change", syncDensity);
		mqNarrow.addEventListener("change", syncDensity);
		return () => {
			mqCoarse.removeEventListener("change", syncDensity);
			mqSplit.removeEventListener("change", syncDensity);
			mqNarrow.removeEventListener("change", syncDensity);
		};
	}, [supportsWeeklyToggle, isLongRange]);

	const showWeeklyView = Boolean(supportsWeeklyToggle && densityMode === "weekly");
	const [showAllWeeks, setShowAllWeeks] = useState(false);
	const dailyScrollRef = useRef<HTMLDivElement>(null);
	const cellSize = compact
		? "size-3.5 sm:size-4"
		: isLongRange
			? "size-5 [@media(pointer:coarse)]:size-11"
			: "size-5 sm:size-6 [@media(pointer:coarse)]:size-11";
	const cellWidthClass = compact
		? "w-3.5 sm:w-4"
		: isLongRange
			? "w-5 [@media(pointer:coarse)]:w-11"
			: "w-5 sm:w-6 [@media(pointer:coarse)]:w-11";
	const rowHeightClass = compact
		? "h-3.5 sm:h-4"
		: isLongRange
			? "h-5 [@media(pointer:coarse)]:h-11"
			: "h-5 sm:h-6 [@media(pointer:coarse)]:h-11";
	const gapClass = compact ? "gap-1" : "gap-1.5";

	// Keep the most recent active weeks visible when the Daily grid overflows horizontally (e.g. coarse-pointer 44px tiles or 1-year range)
	useEffect(() => {
		if (showWeeklyView) return;
		const el = dailyScrollRef.current;
		if (!el) return;
		if (el.scrollWidth > el.clientWidth) {
			el.scrollLeft = el.scrollWidth;
		}
	}, [showWeeklyView, columns.length]);

	const weekSummaries = useMemo(() => {
		return columns.map((week, idx) => {
			const real = week.filter((d): d is ActivityDayBucket => d !== null);
			const totalMinutes = real.reduce((s, d) => s + d.focusedMinutes, 0);
			const activeDay = [...real].reverse().find((d) => d.focusedMinutes > 0) ?? real[0] ?? null;
			const startLabel = real[0] ? formatDateKey(real[0].date).replace(/,\s*\d{4}$/, "") : `W${idx + 1}`;
			const containsSelected = Boolean(selectedDate && real.some((d) => d.date === selectedDate));
			return { idx, startLabel, totalMinutes, activeDay, days: real, containsSelected };
		});
	}, [columns, selectedDate]);

	// Always derive the active week from `selectedDate` so Prev/Next day, the date picker,
	// and range switches stay 100% in sync with the 7-day picker!
	const activeWeek = useMemo(() => {
		if (!showWeeklyView) return null;
		return weekSummaries.find((w) => w.containsSelected) ?? weekSummaries.at(-1) ?? null;
	}, [showWeeklyView, weekSummaries]);

	// Keep touch / iPad Weekly summary scannable above the fold: collapse older empty 0m weeks by default
	// while keeping every active week, the selected week, and the most recent 4 weeks visible (with 1-tap expand).
	const { visibleWeekSummaries, hiddenEmptyWeeksCount } = useMemo(() => {
		if (showAllWeeks || weekSummaries.length <= 6) {
			return { visibleWeekSummaries: weekSummaries, hiddenEmptyWeeksCount: 0 };
		}
		const recentCutoff = Math.max(0, weekSummaries.length - 4);
		const filtered = weekSummaries.filter(
			(wk, idx) => idx >= recentCutoff || wk.totalMinutes > 0 || wk.containsSelected,
		);
		const hidden = weekSummaries.length - filtered.length;
		if (hidden < 2) {
			return { visibleWeekSummaries: weekSummaries, hiddenEmptyWeeksCount: 0 };
		}
		return { visibleWeekSummaries: filtered, hiddenEmptyWeeksCount: hidden };
	}, [showAllWeeks, weekSummaries]);

	return (
		<div className={cn("space-y-3 font-sans", className)} data-testid="activity-heatmap-grid">
			{supportsWeeklyToggle && (
				<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
					<span className="text-muted-foreground">
						{showWeeklyView
							? "Select any week below, then pick a day to inspect details."
							: isLongRange
								? "Select any day or scroll horizontally, or switch to Weekly summary for larger tiles."
								: "Select any day below to inspect details, or switch to Weekly summary for larger tiles."}
					</span>
					<div
						role="group"
						aria-label="Calendar view density"
						className="inline-flex rounded-lg border border-border/70 bg-background p-0.5"
					>
						<button
							type="button"
							aria-pressed={!showWeeklyView}
							onClick={() => {
								userChoseDensityRef.current = true;
								setDensityMode("daily");
							}}
							className={cn(
								"min-h-9 lg:min-h-7 [@media(pointer:coarse)]:min-h-11 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
								!showWeeklyView ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
							)}
						>
							Daily grid
						</button>
						<button
							type="button"
							aria-pressed={showWeeklyView}
							onClick={() => {
								userChoseDensityRef.current = true;
								setDensityMode("weekly");
							}}
							className={cn(
								"min-h-9 lg:min-h-7 [@media(pointer:coarse)]:min-h-11 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
								showWeeklyView ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
							)}
						>
							Weekly summary
						</button>
					</div>
				</div>
			)}

			{showWeeklyView ? (
				<div className="space-y-3">
					{/* Weekly tiles first (top → bottom matches instruction: pick a week, then pick a day!) */}
					<div className="space-y-2">
						{(hiddenEmptyWeeksCount > 0 || (showAllWeeks && weekSummaries.length > 6)) && (
							<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
								<span className="text-muted-foreground">
									{showAllWeeks
										? `Showing all ${weekSummaries.length} weeks`
										: `Showing ${visibleWeekSummaries.length} recent & active weeks (${hiddenEmptyWeeksCount} older empty weeks hidden)`}
								</span>
								<button
									type="button"
									onClick={() => setShowAllWeeks((v) => !v)}
									className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center rounded-lg border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
								>
									{showAllWeeks ? "Hide older empty weeks" : `Show all ${weekSummaries.length} weeks`}
								</button>
							</div>
						)}
						<div
							role="group"
							aria-label={`${rangeLabel ?? inferredRangeLabel} weekly study summary`}
							className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2"
						>
							{visibleWeekSummaries.map((wk) => {
								const lvl = weeklyIntensityLevel(wk.totalMinutes);
								const isCurrentWeek = activeWeek?.idx === wk.idx;
								return (
									<button
										key={wk.idx}
										type="button"
										disabled={!wk.activeDay}
										onClick={() => {
											if (wk.activeDay) onSelectDate?.(wk.activeDay);
											requestAnimationFrame(() => {
												weekPickerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
												weekPickerHeadingRef.current?.focus({ preventScroll: true });
											});
										}}
										aria-pressed={isCurrentWeek}
										className={cn(
											"flex min-h-11 flex-col items-start justify-center rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors",
											isCurrentWeek
												? "border-foreground bg-accent text-foreground ring-1 ring-foreground/70"
												: "border-border/70 bg-card text-foreground hover:border-foreground/50",
										)}
									>
										<span className="flex items-center gap-1.5 font-medium">
											<span
												aria-hidden="true"
												className="size-2.5 rounded-[3px] shrink-0"
												style={{ backgroundColor: cellBackground(lvl) }}
											/>
											<span>{wk.startLabel}</span>
										</span>
										<span className="font-mono text-[11px] text-muted-foreground">
											{wk.totalMinutes > 0 ? formatCompactMinutes(wk.totalMinutes) : "0m"}
										</span>
									</button>
								);
							})}
						</div>
					</div>
					{activeWeek && activeWeek.days.length > 0 && (
						<div
							ref={weekPickerRef}
							className="rounded-xl border border-border/70 bg-background/80 p-3 space-y-2"
						>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<p
									ref={weekPickerHeadingRef}
									tabIndex={-1}
									className="text-xs font-medium text-foreground focus:outline-none"
								>
									Days in week of {activeWeek.startLabel}
								</p>
								<span className="text-[11px] text-muted-foreground">Day scale: 0 → 90m+/day</span>
							</div>
							<div
								role="group"
								aria-label={`Days in week of ${activeWeek.startLabel}`}
								className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-1.5"
							>
								{activeWeek.days.map((bucket) => {
									const isSelected = selectedDate === bucket.date;
									const lvl = intensityLevel(bucket.focusedMinutes);
									const shortLabel = formatDateKey(bucket.date).replace(/,\s*\d{4}$/, "");
									return (
										<button
											key={bucket.date}
											type="button"
											aria-pressed={isSelected}
											onClick={() => {
												setFocusedDate(bucket.date);
												onSelectDate?.(bucket);
											}}
											className={cn(
												"flex min-h-11 flex-col items-start justify-center rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors",
												isSelected
													? "border-foreground bg-accent text-foreground ring-1 ring-foreground/70"
													: "border-border/70 bg-card text-foreground hover:border-foreground/50",
											)}
										>
											<span className="flex items-center gap-1.5 font-medium">
												<span
													aria-hidden="true"
													className="size-2.5 rounded-[3px] shrink-0"
													style={{ backgroundColor: cellBackground(lvl) }}
												/>
												<span>{shortLabel}</span>
											</span>
											<span className="font-mono text-[11px] text-muted-foreground">
												{bucket.focusedMinutes > 0 ? formatCompactMinutes(bucket.focusedMinutes) : "0m"}
											</span>
										</button>
									);
								})}
							</div>
						</div>
					)}
				</div>
			) : (
			<div ref={dailyScrollRef} className="overflow-x-auto pb-1">
				<div className={cn("inline-flex flex-col", gapClass)}>
					{/* Month labels row */}
					<div className={cn("flex items-center pl-8", gapClass)}>
						{monthHeaders.map((label, idx) => (
							<span
								key={idx}
								className={cn(
									"shrink-0 text-[11px] font-medium leading-none text-muted-foreground",
									cellWidthClass,
								)}
							>
								{label}
							</span>
						))}
					</div>

					{/* 7 visual weekday rows (Mon–Sun) aligned 1:1 with ARIA grid rows & week columns */}
					<div
						role={onSelectDate ? "grid" : "img"}
						aria-label={
							onSelectDate
								? `${rangeLabel ?? inferredRangeLabel} study calendar (${compactSummaryText}) — use arrow keys to move across weekdays and weeks`
								: `${rangeLabel ?? inferredRangeLabel} study activity: ${compactSummaryText}`
						}
						className={cn("flex flex-col", gapClass)}
					>
						{WEEKDAY_LABELS.map((dayName, rowIdx) => (
							<div
								key={dayName}
								role={onSelectDate ? "row" : undefined}
								className={cn("flex items-center", gapClass)}
							>
								<span
									role={onSelectDate ? "rowheader" : undefined}
									className={cn(
										"mr-1 flex w-6 shrink-0 items-center justify-end text-[11px] leading-none text-muted-foreground",
										rowHeightClass,
										rowIdx % 2 === 1 && "opacity-0",
									)}
								>
									{dayName}
								</span>
								{columns.map((week, colIdx) => {
									const bucket = week[rowIdx] ?? null;
									if (!bucket) {
										return (
											<span
												key={`${rowIdx}-${colIdx}`}
												role={onSelectDate ? "gridcell" : undefined}
												aria-hidden={!onSelectDate ? "true" : undefined}
												className={cn(cellSize, "shrink-0 rounded-[4px]")}
											/>
										);
									}
									const level = intensityLevel(bucket.focusedMinutes);
									const isSelected = selectedDate === bucket.date;
									const title = `${formatDateKey(bucket.date)}: ${bucket.focusedMinutes} min`;
									if (!onSelectDate) {
										return (
											<div
												key={bucket.date}
												aria-hidden="true"
												title={title}
												data-date={bucket.date}
												data-level={level}
												style={{ backgroundColor: cellBackground(level) }}
												className={cn(cellSize, "shrink-0 rounded-[4px]")}
											/>
										);
									}
									const dayIndex = sortedDays.findIndex((d) => d.date === bucket.date);
									const isTabStop = activeTabDate === bucket.date;
									return (
										<button
											key={bucket.date}
											ref={(el) => {
												if (el) cellRefs.current.set(bucket.date, el);
												else cellRefs.current.delete(bucket.date);
											}}
											type="button"
											role="gridcell"
											tabIndex={isTabStop ? 0 : -1}
											aria-selected={isSelected}
											title={title}
											aria-label={title}
											data-date={bucket.date}
											data-level={level}
											onFocus={() => setFocusedDate(bucket.date)}
											onClick={() => {
												setFocusedDate(bucket.date);
												onSelectDate(bucket);
											}}
											onKeyDown={(e) => {
												if (dayIndex < 0) return;
												if (e.key === "ArrowDown") {
													e.preventDefault();
													moveFocusToDate(sortedDays[Math.min(sortedDays.length - 1, dayIndex + 1)]);
												} else if (e.key === "ArrowUp") {
													e.preventDefault();
													moveFocusToDate(sortedDays[Math.max(0, dayIndex - 1)]);
												} else if (e.key === "ArrowRight") {
													e.preventDefault();
													moveFocusToDate(sortedDays[Math.min(sortedDays.length - 1, dayIndex + 7)]);
												} else if (e.key === "ArrowLeft") {
													e.preventDefault();
													moveFocusToDate(sortedDays[Math.max(0, dayIndex - 7)]);
												} else if (e.key === "Home") {
													e.preventDefault();
													moveFocusToDate(sortedDays[0]);
												} else if (e.key === "End") {
													e.preventDefault();
													moveFocusToDate(sortedDays[sortedDays.length - 1]);
												}
											}}
											style={{ backgroundColor: cellBackground(level) }}
											className={cn(
												cellSize,
												"shrink-0 rounded-[4px] cursor-pointer transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground",
												isSelected && "ring-2 ring-foreground ring-offset-1 ring-offset-background",
											)}
										/>
									);
								})}
							</div>
						))}
					</div>
				</div>
			</div>
			)}

			{/* Clear range label + compact summary stats + adjacent color scale legend */}
			<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
				<span>
					{rangeLabel ?? inferredRangeLabel}
					{compact ? ` · ${compactSummaryText}` : ""}
				</span>
				<div className="flex items-center gap-1.5">
					<span>{showWeeklyView ? "Weeks: 0" : "Less"}</span>
					{([0, 1, 2, 3, 4] as const).map((lvl) => (
						<span
							key={lvl}
							aria-hidden="true"
							style={{ backgroundColor: cellBackground(lvl) }}
							className="size-3 rounded-[3px] border border-border/30"
						/>
					))}
					<span>{showWeeklyView ? "4h+/wk (45m · 2h · 4h+)" : "90m+/day"}</span>
				</div>
			</div>
		</div>
	);
}
