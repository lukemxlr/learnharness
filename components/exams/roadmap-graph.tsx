"use client";

/**
 * M3 Visual Roadmap Graph (@xyflow/react) with deterministic topological DAG layout.
 * Clean, readable multi-line topic cards (no 15-char truncation!), TB / LR layout toggle,
 * theme-safe colors for Dark & Light modes, and quiet status indicators.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
	Background,
	Controls,
	Handle,
	Position,
	ReactFlow,
	type Edge,
	type Node,
	type NodeProps,
	type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
	DUE_STATE_LABELS,
	MASTERY_STATUS_LABELS,
	type DueState,
	type MasteryStatus,
	type RoadmapModule,
	type RoadmapNode,
} from "@/src/core";
import { cn } from "@/lib/utils";

export interface RoadmapNodeDisplayMeta {
	status: MasteryStatus;
	dueState: DueState;
	moduleTitle?: string;
}

type TopicNodeData = {
	title: string;
	moduleTitle?: string;
	status: MasteryStatus;
	dueState: DueState;
	optional?: boolean;
	selected: boolean;
	direction: "TB" | "LR";
};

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

function TopicCardNode({ data }: NodeProps<Node<TopicNodeData>>) {
	const targetPos = data.direction === "LR" ? Position.Left : Position.Top;
	const sourcePos = data.direction === "LR" ? Position.Right : Position.Bottom;
	return (
		<div
			title={data.title}
			className={cn(
				"w-[232px] rounded-xl border bg-card px-3.5 py-2.5 text-left shadow-sm transition-all",
				data.optional ? "border-dashed border-border/80" : "border-border",
				data.selected && "ring-2 ring-foreground border-foreground",
			)}
		>
			<Handle type="target" position={targetPos} className="!size-2 !bg-border !border-0" />
			<div className="flex items-start justify-between gap-2">
				<div className="min-w-0 flex-1 space-y-0.5">
					{data.moduleTitle && (
						<p className="truncate text-[10px] uppercase tracking-wider text-muted-foreground">
							{data.moduleTitle}
						</p>
					)}
					<p className="line-clamp-2 text-sm font-medium leading-snug text-foreground">
						{data.title}
					</p>
				</div>
				<span
					title={MASTERY_STATUS_LABELS[data.status]}
					className="mt-1 size-2.5 shrink-0 rounded-full"
					style={{ backgroundColor: statusColor(data.status) }}
				/>
			</div>
			<div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
				<span>{MASTERY_STATUS_LABELS[data.status]}</span>
				{data.dueState !== "none" ? (
					<span className="truncate font-medium text-foreground">
						{DUE_STATE_LABELS[data.dueState]}
					</span>
				) : data.optional ? (
					<span>Optional</span>
				) : null}
			</div>
			<Handle type="source" position={sourcePos} className="!size-2 !bg-border !border-0" />
		</div>
	);
}

const NODE_TYPES = { topicCard: TopicCardNode };

function computeLayeredPositions(
	nodes: readonly RoadmapNode[],
	modules: readonly RoadmapModule[],
	direction: "TB" | "LR",
): Map<string, { x: number; y: number }> {
	const moduleOrder = new Map(modules.map((m, idx) => [m.id, m.order ?? idx]));
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const depthCache = new Map<string, number>();

	const depthOf = (id: string, visiting = new Set<string>()): number => {
		if (depthCache.has(id)) return depthCache.get(id)!;
		if (visiting.has(id)) return 0;
		visiting.add(id);
		const node = byId.get(id);
		if (!node || node.prerequisites.length === 0) {
			depthCache.set(id, 0);
			return 0;
		}
		let maxParent = 0;
		for (const pre of node.prerequisites) {
			if (byId.has(pre)) {
				maxParent = Math.max(maxParent, depthOf(pre, visiting) + 1);
			}
		}
		depthCache.set(id, maxParent);
		return maxParent;
	};

	const layers = new Map<number, RoadmapNode[]>();
	for (const node of nodes) {
		const d = depthOf(node.id);
		const list = layers.get(d) ?? [];
		list.push(node);
		layers.set(d, list);
	}

	const positions = new Map<string, { x: number; y: number }>();
	const sortedLayers = [...layers.keys()].sort((a, b) => a - b);
	const colGap = 276;
	const rowGap = 136;

	for (const layerIdx of sortedLayers) {
		const row = (layers.get(layerIdx) ?? []).sort((a, b) => {
			const ma = moduleOrder.get(a.moduleId) ?? 999;
			const mb = moduleOrder.get(b.moduleId) ?? 999;
			return ma !== mb ? ma - mb : a.title.localeCompare(b.title);
		});
		const offset = -((row.length - 1) * (direction === "TB" ? colGap : rowGap)) / 2;
		row.forEach((node, idx) => {
			if (direction === "TB") {
				positions.set(node.id, { x: offset + idx * colGap, y: layerIdx * rowGap });
			} else {
				positions.set(node.id, { x: layerIdx * (colGap + 24), y: offset + idx * rowGap });
			}
		});
	}

	return positions;
}

export function RoadmapGraph({
	nodes,
	modules,
	metaByNodeId,
	selectedNodeId,
	onSelectNode,
}: {
	nodes: readonly RoadmapNode[];
	modules: readonly RoadmapModule[];
	metaByNodeId: ReadonlyMap<string, RoadmapNodeDisplayMeta>;
	selectedNodeId: string | null;
	onSelectNode: (nodeId: string) => void;
}) {
	const [direction, setDirection] = useState<"TB" | "LR">("TB");
	const rfInstanceRef = useRef<ReactFlowInstance<Node<TopicNodeData>, Edge> | null>(null);

	useEffect(() => {
		const id = requestAnimationFrame(() => {
			void rfInstanceRef.current?.fitView({ padding: 0.2, duration: 220 });
		});
		return () => cancelAnimationFrame(id);
	}, [direction, nodes.length]);

	const { flowNodes, flowEdges } = useMemo(() => {
		const positions = computeLayeredPositions(nodes, modules, direction);
		const fNodes: Node<TopicNodeData>[] = nodes.map((n) => {
			const meta = metaByNodeId.get(n.id);
			const pos = positions.get(n.id) ?? { x: 0, y: 0 };
			return {
				id: n.id,
				type: "topicCard",
				position: pos,
				data: {
					title: n.title,
					moduleTitle: meta?.moduleTitle,
					status: meta?.status ?? "untested",
					dueState: meta?.dueState ?? "none",
					optional: n.optional,
					selected: selectedNodeId === n.id,
					direction,
				},
			};
		});

		const validIds = new Set(nodes.map((n) => n.id));
		const fEdges: Edge[] = [];
		for (const n of nodes) {
			for (const pre of n.prerequisites) {
				if (!validIds.has(pre)) continue;
				const connectedToSelected = selectedNodeId !== null && (pre === selectedNodeId || n.id === selectedNodeId);
				fEdges.push({
					id: `${pre}->${n.id}`,
					source: pre,
					target: n.id,
					animated: connectedToSelected,
					style: connectedToSelected
						? { stroke: "var(--foreground)", strokeWidth: 2.25 }
						: {
								stroke: "var(--border)",
								strokeWidth: 1.5,
								opacity: selectedNodeId !== null ? 0.35 : 0.9,
							},
				});
			}
		}
		return { flowNodes: fNodes, flowEdges: fEdges };
	}, [nodes, modules, metaByNodeId, selectedNodeId, direction]);

	return (
		<div className="relative h-[540px] w-full overflow-hidden rounded-xl border border-border/70 bg-background [&_.react-flow__controls]:border [&_.react-flow__controls]:border-border [&_.react-flow__controls]:bg-card [&_.react-flow__controls]:shadow-sm [&_.react-flow__controls-button]:bg-card [&_.react-flow__controls-button]:text-foreground [&_.react-flow__controls-button]:border-border [&_.react-flow__controls-button]:fill-current [&_.react-flow__controls-button:hover]:bg-accent">
			<div className="absolute left-3 top-3 z-10 inline-flex rounded-lg border border-border bg-card p-0.5 shadow-sm">
				<button
					type="button"
					onClick={() => setDirection("TB")}
					className={cn(
						"rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
						direction === "TB" ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
					)}
				>
					Top to Bottom
				</button>
				<button
					type="button"
					onClick={() => setDirection("LR")}
					className={cn(
						"rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
						direction === "LR" ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
					)}
				>
					Left to Right
				</button>
			</div>

			<ReactFlow
				nodes={flowNodes}
				edges={flowEdges}
				nodeTypes={NODE_TYPES}
				onInit={(instance) => {
					rfInstanceRef.current = instance;
				}}
				fitView
				fitViewOptions={{ padding: 0.2 }}
				minZoom={0.35}
				maxZoom={1.5}
				onNodeClick={(_evt, node) => onSelectNode(node.id)}
				proOptions={{ hideAttribution: true }}
			>
				<Background gap={22} size={1} color="var(--border)" />
				<Controls showInteractive={false} />
			</ReactFlow>
		</div>
	);
}
