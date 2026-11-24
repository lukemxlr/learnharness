"use client";

/**
 * M3 Structured Roadmap View — default on iPad (<1024px) and toggleable on Desktop.
 * Grouped by module with full readable titles, simple filter pills, and 44px touch targets.
 */

import { useMemo, useState } from "react";
import { BookOpenIcon, DumbbellIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	DUE_STATE_LABELS,
	MASTERY_STATUS_LABELS,
	type MasteryStatus,
	type RoadmapModule,
	type RoadmapNode,
} from "@/src/core";
import type { RoadmapNodeDisplayMeta } from "./roadmap-graph";
import { cn } from "@/lib/utils";

type FilterKind = "all" | "focus" | "progress" | "confident";

function statusColor(status: MasteryStatus): string {
	switch (status) {
		case "consolidated":
			return "var(--lh-success)";
		case "provisional_independent":
			return "color-mix(in srgb, var(--lh-success) 52%, var(--foreground))";
		case "with_hints":
			return "var(--lh-warning)";
		case "watchpoint":
			return "var(--lh-error)";
		default:
			return "var(--muted-foreground)";
	}
}

export function RoadmapStructure({
	nodes,
	modules,
	metaByNodeId,
	selectedNodeId,
	launchingNodeId,
	onSelectNode,
	onLaunchNode,
}: {
	nodes: readonly RoadmapNode[];
	modules: readonly RoadmapModule[];
	metaByNodeId: ReadonlyMap<string, RoadmapNodeDisplayMeta>;
	selectedNodeId: string | null;
	launchingNodeId: string | null;
	onSelectNode: (nodeId: string) => void;
	onLaunchNode: (nodeId: string, mode: "teach" | "practice") => void;
}) {
	const [filter, setFilter] = useState<FilterKind>("all");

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
		const byMod = new Map<string, RoadmapNode[]>();
		for (const n of visibleNodes) {
			const list = byMod.get(n.moduleId) ?? [];
			list.push(n);
			byMod.set(n.moduleId, list);
		}
		const result: Array<{ id: string; title: string; items: RoadmapNode[] }> = [];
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
	}, [modules, visibleNodes]);

	return (
		<div className="space-y-4">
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
							"min-h-10 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
							filter === pill.id
								? "border-foreground/50 bg-accent text-foreground"
								: "border-border text-muted-foreground hover:text-foreground",
						)}
					>
						{pill.label}
					</button>
				))}
			</div>

			{sections.length === 0 ? (
				<p className="rounded-lg border border-border/60 bg-card p-5 text-center text-sm text-muted-foreground">
					No topics match this filter.
				</p>
			) : (
				<div className="space-y-5">
					{sections.map((section) => (
						<section key={section.id} className="space-y-2">
							<h3 className="text-xs font-medium uppercase tracking-widest text-muted-foreground">
								{section.title}
							</h3>
							<div className="space-y-2">
								{section.items.map((node) => {
									const meta = metaByNodeId.get(node.id);
									const status = meta?.status ?? "untested";
									const dueState = meta?.dueState ?? "none";
									const selected = selectedNodeId === node.id;
									return (
										<div
											key={node.id}
											className={cn(
												"flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 transition-colors",
												node.optional ? "border-dashed border-border/80" : "border-border/70",
												selected && "border-foreground/60 bg-accent/30",
											)}
										>
											<button
												type="button"
												onClick={() => onSelectNode(node.id)}
												className="min-w-0 flex-1 text-left space-y-0.5"
											>
												<div className="flex items-center gap-2">
													<span
														aria-hidden="true"
														className="size-2.5 shrink-0 rounded-full"
														style={{ backgroundColor: statusColor(status) }}
													/>
													<span className="font-medium text-foreground">{node.title}</span>
												</div>
												<p className="text-xs text-muted-foreground">
													{MASTERY_STATUS_LABELS[status]}
													{dueState !== "none" ? ` · ${DUE_STATE_LABELS[dueState]}` : ""}
													{node.optional ? " · Optional" : ""}
													{` · ~${node.estimatedMinutes} min`}
												</p>
											</button>

											<div className="flex items-center gap-2">
												<Button
													type="button"
													size="sm"
													variant="outline"
													disabled={launchingNodeId === node.id}
													onClick={() => onLaunchNode(node.id, "teach")}
													className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
												>
													<BookOpenIcon className="size-3.5" />
													<span>Study</span>
												</Button>
												<Button
													type="button"
													size="sm"
													disabled={launchingNodeId === node.id}
													onClick={() => onLaunchNode(node.id, "practice")}
													className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
												>
													<DumbbellIcon className="size-3.5" />
													<span>Practice</span>
												</Button>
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
