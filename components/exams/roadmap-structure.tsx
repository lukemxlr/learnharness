"use client";

/**
 * M3 Structured Study Plan List — fast, scannable default on iPad (<1024px) and toggleable on Desktop.
 * Status-aware single primary CTA per topic (NO wall of 7 blinding-white Practice buttons!),
 * clear prerequisite hints, accessible status colors, and >=44px touch targets.
 */

import { useMemo, useState } from "react";
import { BookOpenIcon, CheckCircle2Icon, DumbbellIcon, PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	MASTERY_STATUS_LABELS,
	type DueState,
	type MasteryStatus,
	type RoadmapModule,
	type RoadmapNode,
} from "@/src/core";
import { MASTERY_VISUALS } from "@/components/ui/study-format";
import type { RoadmapNodeDisplayMeta } from "./roadmap-graph";
import { cn } from "@/lib/utils";

type FilterKind = "all" | "focus" | "progress" | "confident";
export type TopicLaunchMode = "teach" | "practice" | "blind_retest" | "contrast_drill";

/** Recommended action matched honestly to the student's current mastery state on this topic. */
export function recommendedActionForTopic(
	status: MasteryStatus,
	dueState: DueState,
	canResume = false,
): { mode: TopicLaunchMode; label: string } {
	if (dueState === "blind_retest_due") return { mode: "blind_retest", label: "Check Without Hints" };
	if (status === "watchpoint") return { mode: "contrast_drill", label: "Practice Weak Spots" };
	if (dueState === "refresh_due") return { mode: "blind_retest", label: "Quick Review" };
	if (status === "untested") return { mode: "teach", label: canResume ? "Continue Learning" : "Learn Topic" };
	if (status === "provisional_independent") return { mode: "blind_retest", label: "Check Without Hints" };
	if (status === "consolidated") return { mode: "practice", label: "Refresh Topic" };
	return { mode: "practice", label: "Practice" };
}

export function RoadmapStructure({
	nodes,
	modules,
	metaByNodeId,
	selectedNodeId,
	recommendedNodeId,
	launchingNodeId,
	resumableTopicIds,
	onSelectNode,
	onLaunchNode,
}: {
	nodes: readonly RoadmapNode[];
	modules: readonly RoadmapModule[];
	metaByNodeId: ReadonlyMap<string, RoadmapNodeDisplayMeta>;
	selectedNodeId: string | null;
	recommendedNodeId?: string | null;
	launchingNodeId: string | null;
	resumableTopicIds?: readonly string[];
	onSelectNode: (nodeId: string) => void;
	onLaunchNode: (nodeId: string, mode: TopicLaunchMode, opts?: { fresh?: boolean }) => void;
}) {
	const [filter, setFilter] = useState<FilterKind>("all");

	const titleById = useMemo(() => new Map(nodes.map((n) => [n.id, n.title])), [nodes]);

	const visibleNodes = useMemo(() => {
		return nodes.filter((n) => {
			const meta = metaByNodeId.get(n.id);
			const status = meta?.status ?? "untested";
			const due = meta?.dueState ?? "none";
			if (filter === "focus") {
				return status === "watchpoint" || status === "untested" || due !== "none";
			}
			if (filter === "progress") {
				return status === "with_hints" || status === "provisional_independent";
			}
			if (filter === "confident") {
				return status === "consolidated";
			}
			return true;
		});
	}, [nodes, metaByNodeId, filter]);

	const sections = useMemo(() => {
		const orderedModules = [...modules].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
		const result: Array<{ id: string; title: string; items: RoadmapNode[] }> = [];
		const pinnedNode = recommendedNodeId ? visibleNodes.find((n) => n.id === recommendedNodeId) : null;
		if (pinnedNode) {
			result.push({ id: "__up_next__", title: "Recommended Next Step", items: [pinnedNode] });
		}
		const byMod = new Map<string, RoadmapNode[]>();
		for (const n of visibleNodes) {
			if (pinnedNode && n.id === pinnedNode.id) continue;
			const list = byMod.get(n.moduleId) ?? [];
			list.push(n);
			byMod.set(n.moduleId, list);
		}
		const seenMod = new Set<string>();
		for (const mod of orderedModules) {
			const items = byMod.get(mod.id);
			if (items && items.length > 0) {
				result.push({ id: mod.id, title: mod.title, items });
				seenMod.add(mod.id);
			}
		}
		for (const [modId, items] of byMod.entries()) {
			if (!seenMod.has(modId)) {
				result.push({ id: modId, title: "Study Topics", items });
			}
		}
		return result;
	}, [modules, visibleNodes, recommendedNodeId]);

	return (
		<div className="space-y-4 font-sans">
			<div className="flex flex-wrap gap-1.5">
				{(
					[
						{ id: "all", label: `All Topics (${nodes.length})` },
						{ id: "focus", label: "Needs Focus" },
						{ id: "progress", label: "In Progress" },
						{ id: "confident", label: "Confident" },
					] as const
				).map((pill) => (
					<button
						key={pill.id}
						type="button"
						onClick={() => setFilter(pill.id)}
						className={cn(
							"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-full border px-3.5 py-1 text-xs font-medium transition-colors",
							filter === pill.id
								? "border-foreground/50 bg-accent text-foreground"
								: "border-border/70 text-muted-foreground hover:text-foreground",
						)}
					>
						{pill.label}
					</button>
				))}
			</div>

			{sections.length === 0 ? (
				<p className="rounded-xl border border-border/60 bg-card/80 p-5 text-center text-sm text-muted-foreground">
					No topics match this filter.
				</p>
			) : (
				<div className="space-y-5">
					{sections.map((section) => (
						<section key={section.id} className="space-y-2">
							<h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
								{section.title}
							</h3>
							<div className="space-y-2">
								{section.items.map((node) => {
									const meta = metaByNodeId.get(node.id);
									const status = meta?.status ?? "untested";
									const dueState = meta?.dueState ?? "none";
									const visual = MASTERY_VISUALS[status];
									const selected = selectedNodeId === node.id;
									const isRecommended = recommendedNodeId === node.id;
									const canResume = resumableTopicIds?.includes(node.id);
									const primaryAction = recommendedActionForTopic(status, dueState, canResume);
									const prereqs = node.prerequisites
										.map((pid) => titleById.get(pid))
										.filter((t): t is string => Boolean(t));

									return (
										<div
											key={node.id}
											className={cn(
												"flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card/85 px-4 py-3.5 transition-colors",
												node.optional ? "border-dashed border-border/70" : "border-border/60",
												isRecommended && "border-foreground/35 bg-card",
												selected && "border-foreground bg-accent/30",
											)}
										>
											<button
												type="button"
												onClick={() => onSelectNode(node.id)}
												className="min-w-0 flex-1 text-left space-y-1"
											>
												<div className="flex flex-wrap items-center gap-2">
													<span
														aria-hidden="true"
														className="size-2.5 shrink-0 rounded-full"
														style={{ backgroundColor: visual.color }}
													/>
													<span className="text-[15px] font-semibold text-foreground">{node.title}</span>
													{isRecommended && (
														<span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-medium text-foreground">
															Up next
														</span>
													)}
													{node.optional && (
														<span className="rounded-full border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground">
															Optional
														</span>
													)}
												</div>
												<p className="pl-4.5 text-xs text-muted-foreground">
													<span>{MASTERY_STATUS_LABELS[status]}</span>
													{dueState === "blind_retest_due" && (
														<span className="font-medium text-foreground"> · Check due (try without hints)</span>
													)}
													{dueState === "refresh_due" && (
														<span className="font-medium text-foreground"> · Review due (quick refresher)</span>
													)}
													<span> · ~{node.estimatedMinutes} min</span>
													{prereqs.length > 0 && <span> · Builds on {prereqs.join(", ")}</span>}
												</p>
											</button>

											<div className="flex flex-wrap items-center justify-end gap-2">
												<Button
													type="button"
													size="sm"
													variant={isRecommended ? "default" : "outline"}
													disabled={launchingNodeId === node.id}
													onClick={() => onLaunchNode(node.id, primaryAction.mode)}
													className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5"
												>
													{primaryAction.mode === "teach" ? (
														<BookOpenIcon className="size-3.5" />
													) : status === "consolidated" ? (
														<CheckCircle2Icon className="size-3.5" />
													) : isRecommended ? (
														<PlayIcon className="size-3.5" />
													) : (
														<DumbbellIcon className="size-3.5" />
													)}
													<span>
														{launchingNodeId === node.id ? "Starting…" : primaryAction.label}
													</span>
												</Button>
												{canResume && primaryAction.mode !== "teach" && (
													<Button type="button" size="sm" variant="ghost"
														disabled={launchingNodeId === node.id}
														onClick={() => onLaunchNode(node.id, "teach")}
														className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11">
														Continue Learning
													</Button>
												)}
												{canResume && primaryAction.mode === "teach" && (
													<Button type="button" size="sm" variant="outline"
														disabled={launchingNodeId === node.id}
														onClick={() => onLaunchNode(node.id, "teach", { fresh: true })}
														className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11">
														Start fresh
													</Button>
												)}
											</div>
										</div>
									);
								})}
							</div>
						</section>
					))}
				</div>
			)}
		</div>
	);
}
