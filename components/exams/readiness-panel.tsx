"use client";

/**
 * M3 Student-Friendly Exam Preparation Overview (Honest multi-dimensional breakdown — NO fake single %).
 * Answers "Am I ready for this exam?" in plain student English with a direct Start Recommended Focus CTA,
 * transparent core vs. optional counts, proper grammar, and clickable topic links.
 */

import { PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	buildCanonicalCompetencyMap,
	detectPrerequisiteGaps,
	type CompetencyDerivedState,
	type CompetencyRecord,
	type ExamReadinessBreakdown,
	type LearningGoal,
	type RoadmapNode,
} from "@/src/core";
import { StatusSegmentBar } from "./status-segment-bar";

export function ReadinessPanel({
	goal,
	readiness,
	nodes,
	competencies = [],
	canonicalIdMap,
	launching = false,
	onJumpToNode,
	onStartRecommended,
	onOpenPracticeExams,
}: {
	goal: LearningGoal;
	readiness: ExamReadinessBreakdown;
	nodes: readonly RoadmapNode[];
	competencies?: ReadonlyArray<CompetencyRecord & { state: CompetencyDerivedState }>;
	canonicalIdMap?: ReadonlyMap<string, string>;
	launching?: boolean;
	onJumpToNode: (nodeId: string) => void;
	onStartRecommended?: () => void;
	onOpenPracticeExams?: () => void;
}) {
	const { dimensions } = readiness;
	const stateMap = new Map(competencies.map((c) => [c.id, c.state]));
	const resolvedCanonicalIdMap = canonicalIdMap ?? buildCanonicalCompetencyMap(competencies);
	const prerequisiteGaps = detectPrerequisiteGaps(goal, stateMap, resolvedCanonicalIdMap);
	const optionalCount = nodes.filter((n) => n.optional).length;
	const coveragePct =
		dimensions.scopeCoverage.total > 0
			? Math.round((dimensions.scopeCoverage.tested / dimensions.scopeCoverage.total) * 100)
			: 0;
	const confidentPct =
		dimensions.independentMastery.total > 0
			? Math.round((dimensions.independentMastery.consolidated / dimensions.independentMastery.total) * 100)
			: 0;
	const dueTotal = dimensions.retentionHealth.dueBlindRetests + dimensions.retentionHealth.dueRefreshChecks;
	const nextNode = readiness.nextRecommendedNodeId
		? nodes.find((n) => n.id === readiness.nextRecommendedNodeId)
		: null;

	const findNodeByTitle = (title: string) => nodes.find((n) => n.title === title);

	const plural = (n: number, singular: string, pluralWord: string) =>
		`${n} ${n === 1 ? singular : pluralWord}`;

	return (
		<div className="space-y-5 font-sans" data-testid="exam-readiness-panel">
			{/* Clear Top Action Banner */}
			<section className="rounded-2xl border border-foreground/20 bg-card p-5 space-y-4">
				<div className="flex flex-wrap items-center justify-between gap-4">
					<div className="min-w-0 flex-1 space-y-1">
						<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
							Recommended next focus
						</p>
						<h2 className="text-base sm:text-lg font-semibold text-foreground">
							{nextNode ? nextNode.title : "Keep building steady coverage"}
						</h2>
						<p className="text-sm text-muted-foreground leading-relaxed">
							{readiness.nextRecommendedReason}
						</p>
					</div>
					{onStartRecommended && (
						<Button
							type="button"
							size="sm"
							disabled={launching}
							onClick={onStartRecommended}
							className="min-h-11 shrink-0 gap-1.5 px-4"
						>
							<PlayIcon className="size-3.5" />
							<span>{launching ? "Starting…" : "Start Recommended Focus"}</span>
						</Button>
					)}
				</div>
				<StatusSegmentBar statusCounts={readiness.statusCounts} showLegend />
			</section>

			{/* Foundation Prerequisite Alerts */}
			{prerequisiteGaps.length > 0 && (
				<section className="rounded-2xl border border-border/60 bg-card/85 p-4 space-y-2.5">
					<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
						Foundation topics to strengthen first ({prerequisiteGaps.length})
					</p>
					<ul className="space-y-2 text-sm text-muted-foreground">
						{prerequisiteGaps.slice(0, 5).map((gap) => (
							<li
								key={`${gap.nodeId}-${gap.blockingPrerequisiteId}`}
								className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-background/60 px-3 py-2"
							>
								<span>{gap.reason}</span>
								<button
									type="button"
									onClick={() => onJumpToNode(gap.blockingPrerequisiteId)}
									className="shrink-0 text-xs font-semibold text-foreground underline hover:opacity-80"
								>
									Open {gap.blockingPrerequisiteTitle}
								</button>
							</li>
						))}
					</ul>
				</section>
			)}

			{/* 4 Clear, Plain-English Readiness Cards (preserving all multi-dimensional honesty) */}
			<div className="grid grid-cols-1 gap-4 md:grid-cols-2">
				{/* 1. Core Topics Covered */}
				<div className="rounded-2xl border border-border/60 bg-card/85 p-5 space-y-3">
					<div className="flex items-baseline justify-between gap-2">
						<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
							Core topics practiced
						</p>
						{optionalCount > 0 && (
							<span className="text-xs text-muted-foreground">+{optionalCount} optional</span>
						)}
					</div>
					<p className="text-2xl font-semibold tabular-nums text-foreground">
						{dimensions.scopeCoverage.tested} of {dimensions.scopeCoverage.total}
						<span className="ml-2 text-sm font-normal text-muted-foreground">core topics</span>
					</p>
					<div className="h-2 overflow-hidden rounded-full bg-background">
						<div style={{ width: `${coveragePct}%`, backgroundColor: "#38bdf8" }} className="h-full rounded-full" />
					</div>
					<p className="text-xs text-muted-foreground">
						Core exam topics you have practiced or tested at least once.
					</p>
					{dimensions.scopeCoverage.untestedTitles.length > 0 && (
						<div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs">
							<span className="text-muted-foreground">Not started yet:</span>
							{dimensions.scopeCoverage.untestedTitles.slice(0, 6).map((t) => {
								const match = findNodeByTitle(t);
								return match ? (
									<button
										key={t}
										type="button"
										onClick={() => onJumpToNode(match.id)}
										className="rounded-full border border-border/70 bg-background px-2.5 py-0.5 text-foreground hover:bg-accent"
									>
										{t}
									</button>
								) : (
									<span key={t} className="rounded-full border border-border/70 px-2.5 py-0.5 text-muted-foreground">
										{t}
									</span>
								);
							})}
						</div>
					)}
				</div>

				{/* 2. Solid Without Hints */}
				<div className="rounded-2xl border border-border/60 bg-card/85 p-5 space-y-3">
					<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
						Solid without hints
					</p>
					<p className="text-2xl font-semibold tabular-nums text-foreground">
						{dimensions.independentMastery.consolidated}
						<span className="ml-2 text-sm font-normal text-muted-foreground">
							of {dimensions.independentMastery.total} confident
						</span>
					</p>
					<div className="h-2 overflow-hidden rounded-full bg-background">
						<div style={{ width: `${confidentPct}%`, backgroundColor: "#22c55e" }} className="h-full rounded-full" />
					</div>
					<p className="text-xs text-muted-foreground">
						{plural(dimensions.independentMastery.provisional, "topic", "topics")} getting there ·{" "}
						{plural(dimensions.independentMastery.withHints, "topic", "topics")} solved with hints ·{" "}
						{plural(dimensions.independentMastery.watchpoint, "topic", "topics")} needing more practice
					</p>
				</div>

				{/* 3. Due Reviews & Weak Spots */}
				<div className="rounded-2xl border border-border/60 bg-card/85 p-5 space-y-3">
					<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
						Reviews &amp; weak spots
					</p>
					<p className="text-2xl font-semibold tabular-nums text-foreground">
						{dueTotal === 0 && dimensions.activeWatchpoints.count === 0
							? "All caught up"
							: `${dueTotal} due · ${dimensions.activeWatchpoints.count} weak spot${dimensions.activeWatchpoints.count === 1 ? "" : "s"}`}
					</p>
					<p className="text-xs text-muted-foreground">
						{plural(dimensions.retentionHealth.dueBlindRetests, "knowledge check", "knowledge checks")} ·{" "}
						{plural(dimensions.retentionHealth.dueRefreshChecks, "quick review", "quick reviews")} ·{" "}
						{dimensions.retentionHealth.upToDate} fresh
					</p>
					{dimensions.activeWatchpoints.criticalTitles.length > 0 && (
						<div className="space-y-1 pt-1 text-xs">
							<p className="font-medium text-foreground">Open weak spots:</p>
							<ul className="space-y-1 text-muted-foreground">
								{dimensions.activeWatchpoints.criticalTitles.map((t) => (
									<li key={t}>• {t}</li>
								))}
							</ul>
						</div>
					)}
				</div>

				{/* 4. Practice Exams & Picture Reliability */}
				<div className="rounded-2xl border border-border/60 bg-card/85 p-5 space-y-3">
					<div className="flex items-center justify-between gap-2">
						<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
							Practice exams &amp; check depth
						</p>
						<span className="rounded-full border border-border/70 bg-background px-2.5 py-0.5 text-[11px] font-medium capitalize text-foreground">
							{dimensions.evidenceConfidence.level} picture
						</span>
					</div>
					<p className="text-2xl font-semibold tabular-nums text-foreground">
						{dimensions.examSimulationProof.completedCount} completed
						{dimensions.examSimulationProof.latestScoreRatio !== null && (
							<span className="ml-2 text-sm font-normal text-muted-foreground">
								(latest: {Math.round(dimensions.examSimulationProof.latestScoreRatio * 100)}%)
							</span>
						)}
					</p>
					<p className="text-xs text-muted-foreground leading-relaxed">
						{dimensions.evidenceConfidence.reason}
					</p>
					{onOpenPracticeExams && (
						<Button type="button" size="xs" variant="outline" onClick={onOpenPracticeExams}>
							{dimensions.examSimulationProof.completedCount > 0
								? "View or Start Practice Exam"
								: "Take a Practice Exam"}
						</Button>
					)}
				</div>
			</div>
		</div>
	);
}
