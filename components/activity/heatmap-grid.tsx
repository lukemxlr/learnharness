"use client";

/**
 * Reusable Classic 7-Row Weekday Calendar Activity Heatmap (Mon–Sun rows).
 * Shared between /activity (12w / 26w / 52w) and the M4 Dashboard (compact 12w).
 * Uses theme-aware CSS variables (`--lh-success`, `--card`, `--border`) for Dark & Light modes.
 */

import { useMemo } from "react";
import type { ActivityDayBucket } from "@/src/core";
import { cn } from "@/lib/utils";

export interface ActivityHeatmapGridProps {
	days: readonly ActivityDayBucket[];
	compact?: boolean;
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

function cellBackground(level: 0 | 1 | 2 | 3 | 4): string {
	switch (level) {
		case 0:
			return "color-mix(in srgb, var(--border) 38%, var(--card))";
		case 1:
			return "color-mix(in srgb, var(--lh-success) 26%, var(--card))";
		case 2:
			return "color-mix(in srgb, var(--lh-success) 48%, var(--card))";
		case 3:
			return "color-mix(in srgb, var(--lh-success) 72%, var(--card))";
		case 4:
			return "var(--lh-success)";
	}
}

function mondayIndex(isoDate: string): number {
	const d = new Date(`${isoDate}T12:00:00Z`);
	const jsDay = d.getUTCDay(); // 0=Sun..6=Sat
	return (jsDay + 6) % 7; // 0=Mon..6=Sun
}

export function ActivityHeatmapGrid({
	days,
	compact = false,
	selectedDate,
	onSelectDate,
	className,
}: ActivityHeatmapGridProps) {
	const { columns, monthHeaders } = useMemo(() => {
		if (days.length === 0) return { columns: [] as Array<Array<ActivityDayBucket | null>>, monthHeaders: [] as string[] };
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
			const firstReal = week.find((d) => d !== null);
			if (firstReal) {
				const m = Number(firstReal.date.slice(5, 7)) - 1;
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
		return { columns: cols, monthHeaders: months };
	}, [days]);

	const cellSize = compact ? "size-3" : "size-3.5";

	return (
		<div className={cn("space-y-2.5", className)} data-testid="activity-heatmap-grid">
			<div className="overflow-x-auto pb-1">
				<div className="inline-flex flex-col gap-1">
					{/* Month labels row */}
					<div className="flex items-center gap-1 pl-8">
						{monthHeaders.map((label, idx) => (
							<span
								key={idx}
								className={cn(
									"shrink-0 text-[10px] leading-none text-muted-foreground",
									compact ? "w-3" : "w-3.5",
								)}
							>
								{label}
							</span>
						))}
					</div>

					{/* 7 weekday rows (Mon–Sun) */}
					<div className="flex gap-1.5">
						<div className="flex flex-col gap-1 pr-1 text-[10px] leading-none text-muted-foreground">
							{WEEKDAY_LABELS.map((dayName, idx) => (
								<span
									key={dayName}
									className={cn(
										"flex items-center justify-end w-6",
										compact ? "h-3" : "h-3.5",
										idx % 2 === 1 && "opacity-0",
									)}
								>
									{dayName}
								</span>
							))}
						</div>

						<div className="flex gap-1">
							{columns.map((week, colIdx) => (
								<div key={colIdx} className="flex flex-col gap-1">
									{week.map((bucket, rowIdx) => {
										if (!bucket) {
											return <span key={rowIdx} aria-hidden="true" className={cn(cellSize, "rounded-[3px]")} />;
										}
										const level = intensityLevel(bucket.focusedMinutes);
										const isSelected = selectedDate === bucket.date;
										const title = `${bucket.date}: ${bucket.focusedMinutes} min (${bucket.sessionIds.length} session${bucket.sessionIds.length === 1 ? "" : "s"})`;
										return (
											<button
												key={bucket.date}
												type="button"
												title={title}
												aria-label={title}
												data-date={bucket.date}
												data-level={level}
												onClick={() => onSelectDate?.(bucket)}
												style={{ backgroundColor: cellBackground(level) }}
												className={cn(
													cellSize,
													"rounded-[3px] transition-transform hover:scale-110",
													onSelectDate ? "cursor-pointer" : "cursor-default",
													isSelected && "ring-1 ring-foreground ring-offset-1 ring-offset-background",
												)}
											/>
										);
									})}
								</div>
							))}
						</div>
					</div>
				</div>
			</div>

			{/* Transparent minutes legend */}
			<div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
				<span>7-day calendar (Mon–Sun)</span>
				<div className="flex items-center gap-1.5">
					<span>0m</span>
					{([0, 1, 2, 3, 4] as const).map((lvl) => (
						<span
							key={lvl}
							aria-hidden="true"
							style={{ backgroundColor: cellBackground(lvl) }}
							className="size-2.5 rounded-[2px] border border-border/30"
						/>
					))}
					<span>90m+</span>
				</div>
			</div>
		</div>
	);
}
