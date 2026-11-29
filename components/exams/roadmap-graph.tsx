"use client";

import { useId, useMemo } from "react";
import { MaximizeIcon, MinimizeIcon } from "lucide-react";
import { GLOW_REACH, PlanDiagram, PlanLayoutProbe, usePlanLayout } from "@/components/plan-block";
import { Button } from "@/components/ui/button";
import type { DueState, MasteryStatus, RoadmapNode } from "@/src/core";

export interface RoadmapNodeDisplayMeta {
	status: MasteryStatus;
	dueState: DueState;
	moduleTitle?: string;
}

export function RoadmapGraph({ nodes, selectedNodeId, recommendedNodeId, onSelectNode, expanded, onToggleExpand }: {
	nodes: RoadmapNode[];
	selectedNodeId: string | null;
	recommendedNodeId?: string | null;
	onSelectNode: (id: string) => void;
	expanded: boolean;
	onToggleExpand: () => void;
}) {
	const markerId = useId().replace(/[^a-zA-Z0-9-]/g, "");
	const edges = useMemo(() => nodes.flatMap(({ id, prerequisites }) =>
		prerequisites.map((from) => ({ from, to: id }))
	), [nodes]);
	const { layout, probe } = usePlanLayout({ nodes, edges });
	const ResizeIcon = expanded ? MinimizeIcon : MaximizeIcon;
	const resizeLabel = expanded ? "Restore Visual Map width" : "Expand Visual Map";

	return (
		<div className="relative min-w-0 rounded-xl border border-border">
			<Button type="button" variant="ghost" size="icon" className="absolute right-2 top-2 z-10 bg-background"
				aria-label={resizeLabel} title={resizeLabel} onClick={onToggleExpand}>
				<ResizeIcon className="size-4" />
			</Button>
			<div className={`${expanded ? "max-h-[80vh]" : "max-h-[65vh]"} overflow-auto p-4 pt-10`} tabIndex={0} aria-label="Scroll Visual Map">
				<PlanLayoutProbe probe={probe} />
				<PlanDiagram layout={layout} nodes={nodes} edges={edges}
					statusOf={(id) => id === recommendedNodeId ? "current" : "visited"}
					markerId={markerId} glowId={recommendedNodeId} pad={GLOW_REACH} naturalSize
					nodeSelection={{ selectedId: selectedNodeId, recommendedId: recommendedNodeId, onSelect: onSelectNode }} />
			</div>
		</div>
	);
}
