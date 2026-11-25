"use client";

/**
 * M3 6-Dimension Exam Preparation View (NO fake single overall percentage!).
 */

import {
	buildCanonicalCompetencyMap,
	detectPrerequisiteGaps,
	type CompetencyDerivedState,
	type CompetencyRecord,
	type ExamReadinessBreakdown,
	type LearningGoal,
	type RoadmapNode,
} from "@/src/core";

export function ReadinessPanel({
	goal,
	readiness,
	nodes,
	competencies = [],
	canonicalIdMap,
	onJumpToNode,
}: {
	goal: LearningGoal;
	readiness: ExamReadinessBreakdown;
	nodes: readonly RoadmapNode[];
	competencies?: ReadonlyArray<CompetencyRecord & { state: CompetencyDerivedState }>;
	canonicalIdMap?: ReadonlyMap<string, string>;
	onJumpToNode: (nodeId: string) => void;
}) {
	const { dimensions } = readiness;
	const stateMap = new Map(competencies.map((c) => [c.id, c.state]));
	const resolvedCanonicalIdMap = canonicalIdMap ?? buildCanonicalCompetencyMap(competencies);
	const prerequisiteGaps = detectPrerequisiteGaps(goal, stateMap, resolvedCanonicalIdMap);
	const coveragePct =
		dimensions.scopeCoverage.total > 0
			? Math.round((dimensions.scopeCoverage.tested / dimensions.scopeCoverage.total) * 100)
			: 0;
	const confidentPct =
		dimensions.independentMastery.total > 0
			? Math.round((dimensions.independentMastery.consolidated / dimensions.independentMastery.total) * 100)
			: 0;
	const dueTotal = dimensions.retentionHealth.dueBlindRetests + dimensions.retentionHealth.dueRefreshChecks;

	const findNodeByTitle = (title: string) => nodes.find((n) => n.title === title);

	return (
		<div className="space-y-5" data-testid="exam-readiness-panel">
			<div className="rounded-xl border border-border/70 bg-card p-4">
				<p className="text-xs uppercase tracking-wider text-muted-foreground">Recommended Focus</p>
				<p className="mt-1 text-sm text-foreground">{readiness.nextRecommendedReason}</p>
			</div>

			{prerequisiteGaps.length > 0 && (
				<div className="rounded-xl border border-border/70 bg-card p-4 space-y-2">
					<p className="text-xs uppercase tracking-wider text-muted-foreground">
						Foundation Topics to Review First ({prerequisiteGaps.length})
					</p>
					<ul className="space-y-1.5 text-xs text-muted-foreground">
						{prerequisiteGaps.slice(0, 5).map((gap) => (
							<li key={`${gap.nodeId}-${gap.blockingPrerequisiteId}`} className="flex flex-wrap items-center justify-between gap-2">
								<span>{gap.reason}</span>
								<button
									type="button"
									onClick={() => onJumpToNode(gap.blockingPrerequisiteId)}
									className="shrink-0 font-medium text-foreground underline hover:opacity-80"
								>
									Open {gap.blockingPrerequisiteTitle}
								</button>
							</li>
						))}
					</ul>
				</div>
			)}

			<div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
				{/* 1. Scope Coverage */}
				<div className="rounded-xl border border-border/70 bg-card p-4 space-y-2.5">
					<p className="text-xs text-muted-foreground">1 · Topics Covered</p>
					<p className="text-xl font-semibold tabular-nums">
						{dimensions.scopeCoverage.tested} / {dimensions.scopeCoverage.total}
					</p>
					<div className="h-1.5 overflow-hidden rounded-full bg-background">
						<div style={{ width: `${coveragePct}%`, backgroundColor: "var(--lh-accent)" }} className="h-full" />
					</div>
					<p className="text-xs text-muted-foreground">
						Topics you have practiced or tested at least once.
					</p>
					{dimensions.scopeCoverage.untestedTitles.length > 0 && (
						<details className="text-xs text-muted-foreground">
							<summary className="cursor-pointer hover:text-foreground">
								Not started yet ({dimensions.scopeCoverage.untestedTitles.length})
							</summary>
							<ul className="mt-1.5 space-y-1">
								{dimensions.scopeCoverage.untestedTitles.slice(0, 8).map((t) => {
									const match = findNodeByTitle(t);
									return (
										<li key={t}>
											{match ? (
												<button
													type="button"
													onClick={() => onJumpToNode(match.id)}
													className="underline hover:text-foreground text-left"
												>
													{t}
												</button>
											) : (
												t
											)}
										</li>
									);
								})}
							</ul>
						</details>
					)}
				</div>

				{/* 2. Independent Confidence */}
				<div className="rounded-xl border border-border/70 bg-card p-4 space-y-2.5">
					<p className="text-xs text-muted-foreground">2 · Independent Confidence</p>
					<p className="text-xl font-semibold tabular-nums">
						{dimensions.independentMastery.consolidated} confident
					</p>
					<div className="h-1.5 overflow-hidden rounded-full bg-background">
						<div style={{ width: `${confidentPct}%`, backgroundColor: "var(--lh-success)" }} className="h-full" />
					</div>
					<p className="text-xs text-muted-foreground">
						{dimensions.independentMastery.provisional} getting there · {dimensions.independentMastery.withHints} with hints
					</p>
				</div>

				{/* 3. Topics to Improve */}
				<div className="rounded-xl border border-border/70 bg-card p-4 space-y-2.5">
					<p className="text-xs text-muted-foreground">3 · Topics to Improve</p>
					<p className="text-xl font-semibold tabular-nums">{dimensions.activeWatchpoints.count} open</p>
					<p className="text-xs text-muted-foreground">
						{dimensions.activeWatchpoints.count === 0
							? "No active weak spots recorded for this plan."
							: "Resolve open weak spots with short targeted practice."}
					</p>
					{dimensions.activeWatchpoints.criticalTitles.length > 0 && (
						<details className="text-xs text-muted-foreground">
							<summary className="cursor-pointer hover:text-foreground">Show items</summary>
							<ul className="mt-1.5 space-y-1">
								{dimensions.activeWatchpoints.criticalTitles.map((t) => (
									<li key={t}>• {t}</li>
								))}
							</ul>
						</details>
					)}
				</div>

				{/* 4. Review Schedule */}
				<div className="rounded-xl border border-border/70 bg-card p-4 space-y-2.5">
					<p className="text-xs text-muted-foreground">4 · Review Schedule</p>
					<p className="text-xl font-semibold tabular-nums">
						{dueTotal === 0 ? "Up to date" : `${dueTotal} due`}
					</p>
					<p className="text-xs text-muted-foreground">
						{dimensions.retentionHealth.dueBlindRetests} knowledge checks · {dimensions.retentionHealth.dueRefreshChecks} quick reviews · {dimensions.retentionHealth.upToDate} fresh
					</p>
				</div>

				{/* 5. Practice Exams */}
				<div className="rounded-xl border border-border/70 bg-card p-4 space-y-2.5">
					<p className="text-xs text-muted-foreground">5 · Practice Exams</p>
					<p className="text-xl font-semibold tabular-nums">
						{dimensions.examSimulationProof.completedCount} completed
					</p>
					<p className="text-xs text-muted-foreground">
						{dimensions.examSimulationProof.latestScoreRatio !== null
							? `Latest practice exam: ${Math.round(dimensions.examSimulationProof.latestScoreRatio * 100)}%`
							: "Take a timed or untimed practice exam to test yourself under realistic conditions."}
					</p>
				</div>

				{/* 6. Evidence Strength */}
				<div className="rounded-xl border border-border/70 bg-card p-4 space-y-2.5">
					<p className="text-xs text-muted-foreground">6 · Verification Strength</p>
					<p className="text-xl font-semibold capitalize">{dimensions.evidenceConfidence.level}</p>
					<p className="text-xs text-muted-foreground">{dimensions.evidenceConfidence.reason}</p>
				</div>
			</div>
		</div>
	);
}
