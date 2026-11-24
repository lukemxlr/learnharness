"use client";

/**
 * Honest 5-segment topic status bar for Exam & Learning Goal cards.
 * Replaces synthetic single-percentage progress bars with proportional counts across:
 * Confident | Getting There | With Hints | Needs Practice | Not Started
 */

import type { MasteryStatus } from "@/src/core";

const SEGMENTS: ReadonlyArray<{ key: MasteryStatus; label: string; color: string }> = [
	{ key: "consolidated", label: "Confident", color: "var(--lh-success)" },
	{
		key: "provisional_independent",
		label: "Getting There",
		color: "color-mix(in srgb, var(--lh-success) 52%, var(--foreground))",
	},
	{ key: "with_hints", label: "With Hints", color: "var(--lh-warning)" },
	{ key: "watchpoint", label: "Needs Practice", color: "var(--lh-error)" },
	{ key: "untested", label: "Not Started", color: "var(--border)" },
];

export function StatusSegmentBar({
	statusCounts,
}: {
	statusCounts: Record<MasteryStatus, number>;
}) {
	const total = Object.values(statusCounts).reduce((sum, n) => sum + n, 0);
	if (total <= 0) {
		return <div className="h-1.5 overflow-hidden rounded-full bg-border/40" aria-hidden="true" />;
	}

	const summary = SEGMENTS.filter((seg) => statusCounts[seg.key] > 0)
		.map((seg) => `${statusCounts[seg.key]} ${seg.label}`)
		.join(", ");

	return (
		<div
			role="img"
			aria-label={`Topic breakdown: ${summary}`}
			title={summary}
			className="flex h-1.5 w-full overflow-hidden rounded-full bg-border/40"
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
	);
}
