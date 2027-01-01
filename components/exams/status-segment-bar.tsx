"use client";

/**
 * Honest topic status bar + compact legend for Exam & Learning Goal cards.
 * Uses the unified accessible MASTERY_VISUALS palette across all M1–M5 surfaces.
 */

import type { MasteryStatus } from "@/src/core";
import { MASTERY_VISUALS } from "@/components/ui/study-format";
import { cn } from "@/lib/utils";

const SEGMENTS: ReadonlyArray<{ key: MasteryStatus; label: string; color: string }> = [
	{ key: "consolidated", label: MASTERY_VISUALS.consolidated.label, color: MASTERY_VISUALS.consolidated.color },
	{
		key: "provisional_independent",
		label: MASTERY_VISUALS.provisional_independent.label,
		color: MASTERY_VISUALS.provisional_independent.color,
	},
	{ key: "recall_only", label: MASTERY_VISUALS.recall_only.label, color: MASTERY_VISUALS.recall_only.color },
	{ key: "with_hints", label: MASTERY_VISUALS.with_hints.label, color: MASTERY_VISUALS.with_hints.color },
	{ key: "watchpoint", label: MASTERY_VISUALS.watchpoint.label, color: MASTERY_VISUALS.watchpoint.color },
	{ key: "untested", label: MASTERY_VISUALS.untested.label, color: "var(--border)" },
];

export function StatusSegmentBar({
	statusCounts,
	showLegend = false,
}: {
	statusCounts: Record<MasteryStatus, number>;
	showLegend?: boolean;
}) {
	const total = Object.values(statusCounts).reduce((sum, n) => sum + n, 0);
	if (total <= 0) {
		return <div className="h-2 overflow-hidden rounded-full bg-border/35" aria-hidden="true" />;
	}

	const summary = SEGMENTS.filter((seg) => statusCounts[seg.key] > 0)
		.map((seg) => `${statusCounts[seg.key]} ${seg.label}`)
		.join(", ");

	return (
		<div className="space-y-1.5">
			<div
				role="img"
				aria-label={`Topic breakdown: ${summary}`}
				title={summary}
				className="flex h-2 w-full overflow-hidden rounded-full bg-border/35"
			>
				{SEGMENTS.map((seg) => {
					const count = statusCounts[seg.key];
					if (count <= 0) return null;
					const pct = (count / total) * 100;
					return (
						<div
							key={seg.key}
							style={{ width: `${pct}%`, backgroundColor: seg.color }}
							className="h-full transition-all"
						/>
					);
				})}
			</div>
			{showLegend && (
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
					{SEGMENTS.filter((seg) => statusCounts[seg.key] > 0).map((seg) => (
						<span key={seg.key} className="inline-flex items-center gap-1.5">
							<span
								aria-hidden="true"
								className="size-2 shrink-0 rounded-full"
								style={{ backgroundColor: seg.color }}
							/>
							<span>
								{statusCounts[seg.key]} {seg.label}
							</span>
						</span>
					))}
				</div>
			)}
		</div>
	);
}

export function StatusSegmentLegend({ className }: { className?: string }) {
	return (
		<div className={cn("flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] text-muted-foreground", className)}>
			{SEGMENTS.map((seg) => (
				<span key={seg.key} className="inline-flex items-center gap-1.5">
					<span
						aria-hidden="true"
						className="size-2 shrink-0 rounded-full"
						style={{ backgroundColor: seg.color }}
					/>
					<span>{seg.label}</span>
				</span>
			))}
		</div>
	);
}
