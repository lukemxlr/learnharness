"use client";

/**
 * M3 Roadmap Topic Inspector (Right dock on desktop, slide-over drawer on iPad <1024px).
 * Three calm tabs: Overview | Needs Practice | Edit Topic.
 */

import { useEffect, useState } from "react";
import { BookOpenIcon, DumbbellIcon, Trash2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	buildCanonicalCompetencyMap,
	DUE_STATE_LABELS,
	effectiveAssessmentOf,
	isEvidenceExcluded,
	MASTERY_STATUS_LABELS,
	resolveCanonicalCompetencyId,
	type CompetencyDerivedState,
	type CompetencyRecord,
	type EvidenceEntry,
	type EvidenceOutcome,
	type RoadmapModule,
	type RoadmapNode,
	type Watchpoint,
} from "@/src/core";
import type { RoadmapNodeDisplayMeta } from "./roadmap-graph";
import { cn } from "@/lib/utils";

type InspectorTab = "overview" | "improve" | "edit";

const OUTCOME_LABELS: Record<EvidenceOutcome, string> = {
	solved: "Solved",
	solved_with_hints: "Solved with Hints",
	partial: "Partially Correct",
	incorrect: "Incorrect",
	surrendered: "Needed Solution",
	moved_on: "Moved On",
	dismissed: "Skipped",
	ungraded: "Submitted (Ungraded)",
};

export function NodeInspector({
	node,
	allNodes,
	modules,
	meta,
	competencies,
	canonicalIdMap,
	watchpoints,
	evidence = [],
	launching,
	saving,
	onClose,
	onLaunch,
	onSaveNode,
	onDeleteNode,
}: {
	node: RoadmapNode | null;
	allNodes: readonly RoadmapNode[];
	modules: readonly RoadmapModule[];
	meta: RoadmapNodeDisplayMeta | undefined;
	competencies: ReadonlyArray<CompetencyRecord & { state: CompetencyDerivedState }>;
	canonicalIdMap?: ReadonlyMap<string, string>;
	watchpoints: readonly Watchpoint[];
	evidence?: readonly EvidenceEntry[];
	launching: boolean;
	saving: boolean;
	onClose: () => void;
	onLaunch: (mode: "teach" | "practice" | "blind_retest" | "contrast_drill") => void;
	onSaveNode: (updated: RoadmapNode) => Promise<void>;
	onDeleteNode: (nodeId: string) => Promise<void>;
}) {
	const [tab, setTab] = useState<InspectorTab>("overview");
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [moduleId, setModuleId] = useState("");
	const [optional, setOptional] = useState(false);
	const [estimatedMinutes, setEstimatedMinutes] = useState(25);

	useEffect(() => {
		if (!node) return;
		setTitle(node.title);
		setDescription(node.description);
		setModuleId(node.moduleId);
		setOptional(Boolean(node.optional));
		setEstimatedMinutes(node.estimatedMinutes || 25);
		setTab("overview");
	}, [node]);

	if (!node) return null;

	const resolvedCanonicalMap = canonicalIdMap ?? buildCanonicalCompetencyMap(competencies);
	const canonicalNodeCompIds = new Set(
		node.competencyIds.map((cid) => resolveCanonicalCompetencyId(cid, resolvedCanonicalMap)),
	);
	const linkedComps = competencies.filter((c) =>
		canonicalNodeCompIds.has(resolveCanonicalCompetencyId(c.id, resolvedCanonicalMap)),
	);
	const linkedWatchpoints = watchpoints.filter(
		(w) =>
			w.status === "active" &&
			w.competencyIds.some((cid) => canonicalNodeCompIds.has(resolveCanonicalCompetencyId(cid, resolvedCanonicalMap))),
	);
	const recentEvidence = evidence
		.filter(
			(e) =>
				!isEvidenceExcluded(e) &&
				e.competencyIds.some((cid) => canonicalNodeCompIds.has(resolveCanonicalCompetencyId(cid, resolvedCanonicalMap))),
		)
		.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
		.slice(0, 5);
	const prereqTitles = node.prerequisites
		.map((pid) => allNodes.find((n) => n.id === pid)?.title)
		.filter((t): t is string => Boolean(t));

	const status = meta?.status ?? "untested";
	const dueState = meta?.dueState ?? "none";

	return (
		<>
			<div aria-hidden="true" onClick={onClose} className="fixed inset-0 z-40 bg-black/35 lg:hidden" />
			<aside
				aria-label="Topic details"
				data-testid="roadmap-node-inspector"
				className="flex w-[22rem] max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-50 max-lg:w-[min(22rem,calc(100vw-1rem))] max-lg:shadow-2xl shrink-0 flex-col border-l border-border bg-background"
			>
				<div className="flex items-start justify-between gap-2 border-b border-border px-4 py-3">
					<div className="min-w-0">
						<p className="text-xs text-muted-foreground">{meta?.moduleTitle ?? "Topic"}</p>
						<h3 className="text-base font-medium leading-snug text-foreground">{node.title}</h3>
					</div>
					<button
						type="button"
						aria-label="Close topic details"
						onClick={onClose}
						className="flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
					>
						<XIcon className="size-4" />
					</button>
				</div>

				<div className="flex border-b border-border px-3 pt-2 gap-1">
					{(
						[
							{ id: "overview", label: "Topic" },
							{ id: "improve", label: `Needs Practice (${linkedWatchpoints.length})` },
							{ id: "edit", label: "Edit" },
						] as const
					).map((t) => (
						<button
							key={t.id}
							type="button"
							onClick={() => setTab(t.id)}
							className={cn(
								"min-h-10 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 rounded-t-md px-3 py-1.5 text-xs font-medium transition-colors",
								tab === t.id
									? "border-b-2 border-foreground text-foreground"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							{t.label}
						</button>
					))}
				</div>

				<div className="flex-1 overflow-y-auto p-4 space-y-4 text-sm">
					{tab === "overview" && (
						<>
							<div className="flex flex-wrap items-center gap-2 text-xs">
								<span className="rounded-full border border-border bg-card px-2.5 py-0.5 text-foreground">
									{MASTERY_STATUS_LABELS[status]}
								</span>
								{dueState !== "none" && (
									<span className="rounded-full border border-foreground/40 bg-accent px-2.5 py-0.5 text-foreground">
										{DUE_STATE_LABELS[dueState]}
									</span>
								)}
								<span className="text-muted-foreground">~{node.estimatedMinutes} min</span>
							</div>

							<p className="text-sm text-muted-foreground leading-relaxed">{node.description}</p>

							{/* Direct 1-click Study Actions */}
							<div className="grid grid-cols-1 gap-2 pt-1">
								<Button
									type="button"
									size="sm"
									disabled={launching}
									onClick={() => onLaunch("teach")}
									className="min-h-11 justify-start gap-2"
								>
									<BookOpenIcon className="size-4" />
									<span>{launching ? "Starting…" : "Study This Topic"}</span>
								</Button>
								<Button
									type="button"
									size="sm"
									variant="outline"
									disabled={launching}
									onClick={() => onLaunch("practice")}
									className="min-h-11 justify-start gap-2"
								>
									<DumbbellIcon className="size-4" />
									<span>Practice Problems</span>
								</Button>
								<Button
									type="button"
									size="sm"
									variant="outline"
									disabled={launching}
									onClick={() => onLaunch("blind_retest")}
									className="min-h-11 justify-start gap-2"
								>
									<span>Check My Knowledge (Without Hints)</span>
								</Button>
								{linkedWatchpoints.length > 0 && (
									<Button
										type="button"
										size="sm"
										variant="outline"
										disabled={launching}
										onClick={() => onLaunch("contrast_drill")}
										className="min-h-11 justify-start gap-2"
									>
										<span>Practice Weak Spots</span>
									</Button>
								)}
							</div>

							{/* Progressive disclosure for prerequisites, operators, linked proof counts */}
							<details className="rounded-lg border border-border/60 bg-card/50 p-3 text-xs text-muted-foreground">
								<summary className="cursor-pointer font-medium text-foreground">Show details</summary>
								<div className="mt-2.5 space-y-2">
									{prereqTitles.length > 0 && (
										<div>
											<p className="font-medium text-foreground">Helpful first:</p>
											<p>{prereqTitles.join(", ")}</p>
										</div>
									)}
									{node.operators.length > 0 && (
										<div>
											<p className="font-medium text-foreground">Expected skills:</p>
											<p>{node.operators.join(", ")}</p>
										</div>
									)}
									{linkedComps.length > 0 && (
										<div>
											<p className="font-medium text-foreground">Independent verification:</p>
											{linkedComps.map((c) => (
												<p key={c.id}>
													• {c.title}: {c.state.independentProofCount} unassisted check
													{c.state.independentProofCount === 1 ? "" : "s"}
												</p>
											))}
										</div>
									)}
									{recentEvidence.length > 0 && (
										<div>
											<p className="font-medium text-foreground">Recent checks:</p>
											<ul className="mt-1 space-y-1">
												{recentEvidence.map((e) => {
													const { assessment } = effectiveAssessmentOf(e);
													const hintLabel =
														assessment.rung === "R0" || assessment.rung === null
															? "Without Help"
															: "With Hints";
													return (
														<li key={e.id}>
															• {OUTCOME_LABELS[assessment.outcome]} ({hintLabel}) ·{" "}
															{new Date(e.at).toLocaleDateString()}
														</li>
													);
												})}
											</ul>
										</div>
									)}
									{node.sourceRef && (
										<p>
											<strong className="text-foreground">Source:</strong> {node.sourceRef}
										</p>
									)}
								</div>
							</details>
						</>
					)}

					{tab === "improve" && (
						<div className="space-y-3">
							{linkedWatchpoints.length === 0 ? (
								<p className="text-xs text-muted-foreground">
									No open weak spots recorded for this topic yet.
								</p>
							) : (
								<>
									{linkedWatchpoints.map((wp) => (
										<div key={wp.id} className="rounded-lg border border-border/70 bg-card p-3 space-y-1">
											<p className="text-xs font-medium text-foreground">{wp.title}</p>
											<p className="text-xs text-muted-foreground">{wp.pattern}</p>
										</div>
									))}
									<Button
										type="button"
										size="sm"
										disabled={launching}
										onClick={() => onLaunch("contrast_drill")}
										className="w-full min-h-11"
									>
										Practice Weak Spots
									</Button>
								</>
							)}
						</div>
					)}

					{tab === "edit" && (
						<form
							onSubmit={(e) => {
								e.preventDefault();
								void onSaveNode({
									...node,
									title: title.trim() || node.title,
									description: description.trim(),
									moduleId: moduleId || node.moduleId,
									optional,
									estimatedMinutes: Math.max(5, Math.min(240, estimatedMinutes)),
								});
							}}
							className="space-y-3 text-xs"
						>
							<label className="block space-y-1">
								<span className="text-muted-foreground">Topic Title</span>
								<input
									type="text"
									required
									value={title}
									onChange={(e) => setTitle(e.target.value)}
									className="w-full rounded-md border border-border bg-card px-2.5 py-2 text-sm text-foreground"
								/>
							</label>
							<label className="block space-y-1">
								<span className="text-muted-foreground">Description</span>
								<textarea
									rows={3}
									value={description}
									onChange={(e) => setDescription(e.target.value)}
									className="w-full rounded-md border border-border bg-card px-2.5 py-2 text-sm text-foreground"
								/>
							</label>
							{modules.length > 0 && (
								<label className="block space-y-1">
									<span className="text-muted-foreground">Section</span>
									<select
										value={moduleId}
										onChange={(e) => setModuleId(e.target.value)}
										className="w-full rounded-md border border-border bg-card px-2.5 py-2 text-sm text-foreground"
									>
										{modules.map((m) => (
											<option key={m.id} value={m.id}>
												{m.title}
											</option>
										))}
									</select>
								</label>
							)}
							<label className="block space-y-1">
								<span className="text-muted-foreground">Estimated study time (minutes)</span>
								<input
									type="number"
									min={5}
									max={240}
									value={estimatedMinutes}
									onChange={(e) => setEstimatedMinutes(Number(e.target.value) || 25)}
									className="w-full rounded-md border border-border bg-card px-2.5 py-2 text-sm text-foreground"
								/>
							</label>
							<label className="flex items-center gap-2 text-muted-foreground cursor-pointer">
								<input
									type="checkbox"
									checked={optional}
									onChange={(e) => setOptional(e.target.checked)}
									className="size-4 accent-foreground"
								/>
								<span>Optional / bonus topic</span>
							</label>
							<div className="flex items-center justify-between gap-2 pt-2">
								<Button type="submit" size="sm" disabled={saving}>
									{saving ? "Saving…" : "Save Changes"}
								</Button>
								<Button
									type="button"
									size="sm"
									variant="outline"
									disabled={saving}
									onClick={() => void onDeleteNode(node.id)}
									className="gap-1 text-destructive"
								>
									<Trash2Icon className="size-3.5" />
									<span>Remove</span>
								</Button>
							</div>
						</form>
					)}
				</div>
			</aside>
		</>
	);
}
