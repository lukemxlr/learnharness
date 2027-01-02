"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BookOpenTextIcon, ClockIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PeriodReviewRecord } from "@/src/core";

export function ReviewNoticeBanner({
	initial,
	onChanged,
}: {
	initial?: PeriodReviewRecord | null;
	onChanged?: () => void;
}) {
	const [review, setReview] = useState<PeriodReviewRecord | null | undefined>(initial);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		setReview(initial);
	}, [initial]);

	if (!review) return null;

	async function snooze() {
		if (!review) return;
		setBusy(true);
		try {
			const res = await fetch("/api/progress/journal", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "snooze_review_notice", reviewId: review.id }),
			});
			if (res.ok) {
				setReview(null);
				onChanged?.();
			}
		} finally {
			setBusy(false);
		}
	}

	return (
		<section
			role="status"
			data-testid="today-review-notice"
			className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card/80 px-4 py-3 text-sm"
		>
			<div className="flex min-w-0 flex-1 items-start gap-2.5">
				<BookOpenTextIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
				<div className="min-w-0 space-y-0.5">
					<p className="font-semibold text-foreground">{review.label} is ready</p>
					<p className="text-xs text-muted-foreground">
						{review.metrics.totalMinutes} min across {review.metrics.activeDays} active{" "}
						{review.metrics.activeDays === 1 ? "day" : "days"}
						{review.metrics.independentProofCount > 0
							? ` · ${review.metrics.independentProofCount} independent ${
									review.metrics.independentProofCount === 1 ? "success" : "successes"
								}`
							: ""}
					</p>
				</div>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<Button asChild size="sm" variant="outline" data-testid="today-review-open" className="min-h-11">
					<Link prefetch={false} href={`/progress/journal?review=${encodeURIComponent(review.id)}`}>
						View review
					</Link>
				</Button>
				<Button
					type="button"
					size="sm"
					variant="ghost"
					disabled={busy}
					data-testid="today-review-later"
					onClick={() => void snooze()}
					className="min-h-11 gap-1"
				>
					<ClockIcon className="size-3.5" aria-hidden="true" />
					<span>Later</span>
				</Button>
			</div>
		</section>
	);
}
