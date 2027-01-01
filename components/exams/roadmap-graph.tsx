"use client";

import { useId, useMemo, useState } from "react";
import { MaximizeIcon, MinimizeIcon } from "lucide-react";
import { GLOW_REACH, PlanDiagram, PlanLayoutProbe, usePlanLayout } from "@/components/plan-block";
import { Button } from "@/components/ui/button";
import { MASTERY_VISUALS } from "@/components/ui/study-format";
import { validateRoadmapDag, DUE_STATE_LABELS, MASTERY_STATUS_LABELS, type DueState, type MasteryStatus, type RoadmapNode } from "@/src/core";

export interface RoadmapNodeDisplayMeta {
	status: MasteryStatus;
	dueState: DueState;
	moduleTitle?: string;
}

export function RoadmapGraph({ nodes: topics, metaByNodeId, selectedNodeId, recommendedNodeId, onSelectNode, expanded, onToggleExpand }: {
	nodes: RoadmapNode[];
	metaByNodeId: ReadonlyMap<string, RoadmapNodeDisplayMeta>;
	selectedNodeId: string | null;
	recommendedNodeId?: string | null;
	onSelectNode: (id: string) => void;
	expanded: boolean;
	onToggleExpand: () => void;
}) {
	const markerId = useId().replace(/[^a-zA-Z0-9-]/g, "");
	const [zoom, setZoom] = useState(100);
	const [showPath, setShowPath] = useState(false);
	const [hidden, setHidden] = useState<string[]>([]);
	const chapters = new Map<string, string>();
	for (const topic of topics) {
		const title = metaByNodeId.get(topic.id)?.moduleTitle;
		if (title) chapters.set(topic.moduleId, title);
	}
	const dag = useMemo(() => validateRoadmapDag(topics), [topics]);
	const path = showPath && dag.valid && !dag.danglingPrerequisites.length
		? new Map(dag.orderedNodeIds.map((id, i) => [id, i + 1])) : null;
	const nodes = topics.filter(n => !hidden.includes(n.moduleId)).map(node => {
		const meta = metaByNodeId.get(node.id);
		const title = [path && "Step " + path.get(node.id), node.title,
			meta && MASTERY_STATUS_LABELS[meta.status], meta && DUE_STATE_LABELS[meta.dueState]]
			.filter(Boolean).join(" · ");
		return { ...node, title };
	});
	const visible = new Set(nodes.map(n => n.id));
	const edges = nodes.flatMap(({ id, prerequisites }) =>
		prerequisites.filter(from => visible.has(from)).map(from => ({ from, to: id }))
	);
	const { layout, probe } = usePlanLayout({ nodes, edges });
	const ResizeIcon = expanded ? MinimizeIcon : MaximizeIcon;
	const resizeLabel = expanded ? "Restore Visual Map width" : "Expand Visual Map";

	return (
		<div className="relative min-w-0 rounded-xl border border-border">
			<div className="flex flex-wrap items-center gap-2 p-2 pr-14 text-sm">
				<Button variant="outline" aria-pressed={!!path} className="min-h-11"
					disabled={!dag.valid || !!dag.danglingPrerequisites.length || !topics.length}
					onClick={() => setShowPath(!showPath)}>Recommended path</Button>
				<Button variant="outline" className="size-11" aria-label="Zoom out" disabled={zoom <= 25} onClick={() => setZoom(zoom - 25)}>−</Button>
				<output>{zoom}%</output>
				<Button variant="outline" className="size-11" aria-label="Zoom in" disabled={zoom >= 200} onClick={() => setZoom(zoom + 25)}>+</Button>
			</div>
			<p className="px-4 text-xs text-muted-foreground">Arrows point from a prerequisite to the topic that uses it. Select a topic to see its prerequisites.
				{path && " Steps follow prerequisites across the whole plan. Your chapter order stays the same."}</p>
			{chapters.size > 1 && <details className="px-4 text-sm">
				<summary className="cursor-pointer py-3">Visible chapters ({chapters.size - hidden.length}/{chapters.size})</summary>
				<div className="flex flex-wrap gap-2">
					{[...chapters].map(([id, title]) => (
						<Button key={id} variant="outline" className="min-h-11 h-auto max-w-full whitespace-normal [overflow-wrap:anywhere]"
							onClick={() => setHidden(hidden.includes(id) ? hidden.filter(h => h !== id) : [...hidden, id])}>
							{hidden.includes(id) ? "Show " : "Hide "}{title}
						</Button>
					))}
				</div>
			</details>}
			{!nodes.length && <p className="p-4 text-sm">No visible topics.</p>}
			<Button type="button" variant="ghost" size="icon" className="absolute right-2 top-2 z-10 bg-background"
				aria-label={resizeLabel} title={resizeLabel} onClick={onToggleExpand}>
				<ResizeIcon className="size-4" />
			</Button>
			<div className={`${expanded ? "max-h-[80vh]" : "max-h-[65vh]"} overflow-auto p-4`} tabIndex={0} aria-label="Scroll Visual Map">
				<PlanLayoutProbe probe={probe} />
				<div className="w-max" style={{ zoom: zoom / 100 }}>
				<PlanDiagram layout={layout} nodes={nodes} edges={edges}
					statusOf={(id) => metaByNodeId.get(id)?.status === "untested" ? "upcoming" : "visited"}
					markerId={markerId} glowId={recommendedNodeId} pad={GLOW_REACH} naturalSize
					nodeSelection={{ selectedId: selectedNodeId, recommendedId: recommendedNodeId, onSelect: onSelectNode,
						color: id => MASTERY_VISUALS[metaByNodeId.get(id)?.status ?? "untested"].color }} />
				</div>
			</div>
		</div>
	);
}
