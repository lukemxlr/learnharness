"use client";

import { useEffect, useState } from "react";
import { AlertTriangleIcon, CheckCircle2Icon, ChevronDownIcon, EyeOffIcon, FileTextIcon } from "lucide-react";
import type { MaterialCoverageEntry } from "@/src/core";
import { cn } from "@/lib/utils";

function formatUnitLabel(entry: MaterialCoverageEntry): string {
	const count = entry.unitsTotal;
	const kind = entry.unitKind;
	if (count === 1) {
		const singular: Record<MaterialCoverageEntry["unitKind"], string> = {
			pages: "page",
			slides: "slide",
			sheets: "sheet",
			chapters: "chapter",
			lines: "line",
			cells: "cell",
			images: "image",
		};
		return `1 ${singular[kind]}`;
	}
	return `${count} ${kind}`;
}

function statusBadge(status: MaterialCoverageEntry["status"]): {
	label: string;
	tone: "ok" | "warn" | "error";
} {
	switch (status) {
		case "full":
			return { label: "Full", tone: "ok" };
		case "partial_budget":
			return { label: "Partial", tone: "warn" };
		case "text_only_no_vision":
			return { label: "Text only", tone: "warn" };
		case "outline_only":
			return { label: "Outline only", tone: "warn" };
		case "unreadable":
			return { label: "Unreadable", tone: "error" };
	}
}

export function MaterialCoverageStrip({
	coverage,
	title = "Source coverage",
	className,
	autoExpandOnAttention = false,
}: {
	coverage?: readonly MaterialCoverageEntry[] | null;
	title?: string;
	className?: string;
	autoExpandOnAttention?: boolean;
}) {
	const fullCount = coverage ? coverage.filter((c) => c.status === "full").length : 0;
	const attentionCount = coverage ? coverage.length - fullCount : 0;
	const [expanded, setExpanded] = useState(autoExpandOnAttention && attentionCount > 0);
	useEffect(() => {
		if (autoExpandOnAttention && attentionCount > 0) setExpanded(true);
	}, [autoExpandOnAttention, attentionCount]);
	if (!coverage || coverage.length === 0) return null;

	return (
		<div
			data-testid="material-coverage-strip"
			className={cn("rounded-xl border border-border/60 bg-background/50 text-xs", className)}
		>
			<button
				type="button"
				onClick={() => setExpanded((v) => !v)}
				aria-expanded={expanded}
				className="flex min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 w-full items-center justify-between gap-2 px-3.5 py-2 text-left transition-colors hover:bg-accent/40"
			>
				<div className="flex min-w-0 items-center gap-2">
					{attentionCount > 0 ? (
						<AlertTriangleIcon className="size-3.5 shrink-0 text-[var(--lh-warning)]" aria-hidden />
					) : (
						<CheckCircle2Icon className="size-3.5 shrink-0 text-[var(--lh-success)]" aria-hidden />
					)}
					<span className="font-medium text-foreground">{title}:</span>
					<span className="truncate text-muted-foreground">
						{attentionCount === 0
							? `${fullCount}/${coverage.length} read in full`
							: `${fullCount} full · ${attentionCount} partial or limited`}
					</span>
				</div>
				<ChevronDownIcon
					className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-180")}
					aria-hidden
				/>
			</button>

			{expanded && (
				<div className="border-t border-border/50 divide-y divide-border/40 px-3.5 py-2 space-y-2">
					{coverage.map((entry) => {
						const badge = statusBadge(entry.status);
						const pct =
							entry.charsTotal > 0 ? Math.min(100, Math.round((entry.charsIncluded / entry.charsTotal) * 100)) : null;
						return (
							<div key={`${entry.sourceKind}:${entry.sourceId}`} className="pt-2 first:pt-0 space-y-1">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="flex min-w-0 items-center gap-1.5">
										<FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
										<span className="truncate font-medium text-foreground">{entry.displayName}</span>
										<span className="font-ui text-[11px] uppercase text-muted-foreground">
											{entry.format}
										</span>
									</div>
									<div className="flex flex-wrap items-center gap-1.5">
										<span className="text-muted-foreground">{formatUnitLabel(entry)}</span>
										{pct !== null && pct < 100 && (
											<span className="font-ui text-[11px] text-muted-foreground">{pct}% text</span>
										)}
										{entry.visualAssetsTotal > 0 && (
											<span className="inline-flex items-center gap-1 font-ui text-[11px] text-muted-foreground">
												{entry.visualAssetsInspected === 0 && (
													<EyeOffIcon className="size-3" aria-hidden />
												)}
												{entry.visualAssetsInspected}/{entry.visualAssetsTotal} visuals
											</span>
										)}
										<span
											className={cn(
												"rounded-full border px-2 py-0.5 font-ui text-[11px] font-medium",
												badge.tone === "ok" &&
													"border-[var(--lh-success)]/40 bg-[var(--lh-success)]/10 text-[var(--lh-success)]",
												badge.tone === "warn" &&
													"border-[var(--lh-warning)]/40 bg-[var(--lh-warning)]/10 text-[var(--lh-warning)]",
												badge.tone === "error" &&
													"border-[var(--lh-error)]/40 bg-[var(--lh-error)]/10 text-[var(--lh-error)]",
											)}
										>
											{badge.label}
										</span>
									</div>
								</div>
								{entry.warnings.length > 0 && (
									<ul className="list-disc pl-5 text-[11px] text-muted-foreground space-y-0.5">
										{entry.warnings.map((w, idx) => (
											<li key={idx}>{w}</li>
										))}
									</ul>
								)}
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}
