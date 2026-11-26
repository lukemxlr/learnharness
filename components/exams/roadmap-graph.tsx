"use client";

/**
 * M3 Visual Study Roadmap Graph (@xyflow/react) with deterministic topological DAG layout.
 * Clean Sans-Serif topic cards (zero label clipping!), theme-matched dark/light Controls,
 * accessible semantic status colors, and crisp prerequisite edges.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	Background,
	Controls,
	Handle,
	MarkerType,
	Position,
	ReactFlow,
	type Edge,
	type Node,
	type NodeProps,
	type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
	MASTERY_STATUS_LABELS,
	type DueState,
	type MasteryStatus,
	type RoadmapModule,
	type RoadmapNode,
} from "@/src/core";
import { MASTERY_VISUALS } from "@/components/ui/study-format";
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
	recommended?: boolean;
	estimatedMinutes: number;
	selected: boolean;
	direction: "TB" | "LR";
};

function shortDueBadge(dueState: DueState): string | null {
	if (dueState === "blind_retest_due") return "Check due";
	if (dueState === "refresh_due") return "Review due";
	return null;
}

function TopicCardNode({ data }: NodeProps<Node<TopicNodeData>>) {
	const targetPos = data.direction === "LR" ? Position.Left : Position.Top;
	const sourcePos = data.direction === "LR" ? Position.Right : Position.Bottom;
	const visual = MASTERY_VISUALS[data.status];
	const dueBadge = shortDueBadge(data.dueState);

	return (
		<div
			title={data.title}
			className={cn(
				"w-[296px] rounded-xl border bg-card px-4 py-3.5 text-left font-sans shadow-sm transition-all",
				data.optional ? "border-dashed border-border/80" : "border-border/80",
				data.recommended && !data.selected && "border-2 border-foreground/85 bg-accent/25 shadow-md",
				data.selected && "ring-2 ring-foreground border-foreground",
			)}
		>
			<Handle type="target" position={targetPos} className="!size-2.5 !bg-muted-foreground !border-0" />
			<div className="flex items-start justify-between gap-2.5">
				<div className="min-w-0 flex-1 space-y-1">
					{data.recommended && (
						<span className="inline-block rounded-full bg-foreground px-2.5 py-0.5 text-[11px] font-semibold text-background">
							Up next
						</span>
					)}
					<p className="line-clamp-2 text-[17px] font-semibold leading-snug text-foreground">
						{data.title}
					</p>
				</div>
				<span
					title={MASTERY_STATUS_LABELS[data.status]}
					className="mt-1 size-3 shrink-0 rounded-full"
					style={{ backgroundColor: visual.color }}
				/>
			</div>
			<div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-sm">
				<span className="font-medium text-muted-foreground">
					{MASTERY_STATUS_LABELS[data.status]} · ~{data.estimatedMinutes}m
				</span>
				{dueBadge ? (
					<span
						className="rounded-full border px-2 py-0.5 text-[11px] font-medium text-foreground"
						style={{ backgroundColor: visual.softBg, borderColor: visual.softBorder }}
					>
						{dueBadge}
					</span>
				) : data.optional ? (
					<span className="text-xs text-muted-foreground">Optional</span>
				) : null}
			</div>
			<Handle type="source" position={sourcePos} className="!size-2.5 !bg-muted-foreground !border-0" />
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
	const colGap = 332;
	const rowGap = 152;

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
	recommendedNodeId,
	onSelectNode,
	expanded = false,
	onToggleExpand,
}: {
	nodes: readonly RoadmapNode[];
	modules: readonly RoadmapModule[];
	metaByNodeId: ReadonlyMap<string, RoadmapNodeDisplayMeta>;
	selectedNodeId: string | null;
	recommendedNodeId?: string | null;
	onSelectNode: (nodeId: string) => void;
	expanded?: boolean;
	onToggleExpand?: () => void;
}) {
	const [direction, setDirection] = useState<"TB" | "LR">("TB");
	const rfInstanceRef = useRef<ReactFlowInstance<Node<TopicNodeData>, Edge> | null>(null);
	const canvasWrapRef = useRef<HTMLDivElement>(null);
	const selectedNodeIdRef = useRef<string | null>(selectedNodeId);
	selectedNodeIdRef.current = selectedNodeId;
	const lastObservedWidthRef = useRef<number>(0);

	// Compute deterministic node positions independent of `selectedNodeId` so selecting/closing the inspector
	// NEVER re-triggers camera recentering on Desktop or iPad.
	const layoutPositions = useMemo(
		() => computeLayeredPositions(nodes, modules, direction),
		[nodes, modules, direction],
	);

	const { flowNodes, flowEdges } = useMemo(() => {
		const fNodes: Node<TopicNodeData>[] = nodes.map((n) => {
			const meta = metaByNodeId.get(n.id);
			const pos = layoutPositions.get(n.id) ?? { x: 0, y: 0 };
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
					recommended: recommendedNodeId === n.id,
					estimatedMinutes: n.estimatedMinutes || 25,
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
				const edgeColor = connectedToSelected
					? "var(--foreground)"
					: "color-mix(in srgb, var(--foreground) 68%, var(--muted-foreground))";
				fEdges.push({
					id: `${pre}->${n.id}`,
					source: pre,
					target: n.id,
					animated: connectedToSelected,
					markerEnd: {
						type: MarkerType.ArrowClosed,
						width: 15,
						height: 15,
						color: edgeColor,
					},
					style: connectedToSelected
						? { stroke: edgeColor, strokeWidth: 2.8 }
						: {
								stroke: edgeColor,
								strokeWidth: 2.3,
								opacity: selectedNodeId !== null ? 0.35 : 0.9,
							},
				});
			}
		}
		return { flowNodes: fNodes, flowEdges: fEdges };
	}, [nodes, layoutPositions, metaByNodeId, selectedNodeId, recommendedNodeId, direction]);

	const focusReadableView = useCallback(
		(instance: ReactFlowInstance<Node<TopicNodeData>, Edge> | null, duration = 220) => {
			if (!instance || nodes.length === 0) return;
			const targetId = recommendedNodeId && layoutPositions.has(recommendedNodeId) ? recommendedNodeId : nodes[0]!.id;
			const targetPos = layoutPositions.get(targetId);
			if (!targetPos) {
				void instance.fitView({ padding: 0.14, minZoom: 0.78, maxZoom: 1.05, duration });
				return;
			}
			const CARD_W = 296;
			const CARD_H = 104;
			// Center horizontally across the graph's span and adapt zoom to actual container width (including narrow Split View!)
			const allPositions = Array.from(layoutPositions.values());
			const minX = Math.min(...allPositions.map((p) => p.x));
			const maxX = Math.max(...allPositions.map((p) => p.x + CARD_W));
			const spanWidth = Math.max(CARD_W, maxX - minX);
			const containerWidth = canvasWrapRef.current?.clientWidth || 900;
			const fitWidthZoom = (containerWidth - 40) / spanWidth;
			const zoom = Math.max(0.62, Math.min(0.92, fitWidthZoom));
			const centerX = spanWidth * zoom <= containerWidth - 20 ? (minX + maxX) / 2 : targetPos.x + CARD_W / 2;
			const centerY = targetPos.y + CARD_H / 2;
			void instance.setCenter(centerX, centerY, { zoom, duration });
		},
		[layoutPositions, nodes, recommendedNodeId],
	);

	const fitAllView = useCallback((duration = 220) => {
		void rfInstanceRef.current?.fitView({ padding: 0.14, minZoom: 0.45, maxZoom: 1.15, duration });
	}, []);

	// Recenter ONLY on layout/dimension changes — NEVER on `selectedNodeId` or inspector open/close!
	useEffect(() => {
		const id = requestAnimationFrame(() => {
			focusReadableView(rfInstanceRef.current, 220);
		});
		return () => cancelAnimationFrame(id);
	}, [direction, nodes.length, expanded, focusReadableView]);

	// Adapt cleanly to window/Split View container resizes while preserving pan/zoom when the inspector is open
	useEffect(() => {
		const el = canvasWrapRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		lastObservedWidthRef.current = el.clientWidth;
		const observer = new ResizeObserver((entries) => {
			const nextW = Math.round(entries[0]?.contentRect.width ?? el.clientWidth);
			if (nextW <= 0) return;
			const prevW = lastObservedWidthRef.current;
			lastObservedWidthRef.current = nextW;
			if (prevW > 0 && Math.abs(nextW - prevW) > 48 && !selectedNodeIdRef.current) {
				requestAnimationFrame(() => focusReadableView(rfInstanceRef.current, 180));
			}
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, [focusReadableView]);

	return (
		<div
			className={cn(
				"lh-roadmap-flow flex w-full flex-col overflow-hidden rounded-2xl border border-border/60 bg-background font-sans",
				expanded ? "h-[calc(100dvh-13rem)] min-h-[540px]" : "h-[580px]",
			)}
		>
			{/* Dedicated non-overlapping top toolbar above canvas */}
			<div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-card/85 px-3.5 py-2">
				<span className="text-xs text-muted-foreground">
					{nodes.length} {nodes.length === 1 ? "topic" : "topics"} · Select a topic to inspect
				</span>
				<div className="flex flex-wrap items-center gap-1.5">
					{recommendedNodeId && (
						<button
							type="button"
							onClick={() => focusReadableView(rfInstanceRef.current, 220)}
							className="min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-lg border border-border/70 bg-background/80 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
						>
							Focus Up Next
						</button>
					)}
					<button
						type="button"
						onClick={() => fitAllView(220)}
						className="min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-lg border border-border/70 bg-background/80 px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						Fit All
					</button>
					<div
						role="group"
						aria-label="Visual map layout direction"
						className="inline-flex rounded-lg border border-border/70 bg-background/80 p-0.5"
					>
						<button
							type="button"
							aria-pressed={direction === "TB"}
							onClick={() => setDirection("TB")}
							className={cn(
								"min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
								direction === "TB" ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
							)}
						>
							Vertical
						</button>
						<button
							type="button"
							aria-pressed={direction === "LR"}
							onClick={() => setDirection("LR")}
							className={cn(
								"min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
								direction === "LR" ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
							)}
						>
							Horizontal
						</button>
					</div>
					{onToggleExpand && (
						<button
							type="button"
							onClick={onToggleExpand}
							className="min-h-9 [@media(pointer:coarse)]:min-h-11 rounded-lg border border-border/70 bg-background/80 px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
						>
							{expanded ? "Exit Full Width" : "Full Width"}
						</button>
					)}
				</div>
			</div>

			<div
				ref={canvasWrapRef}
				className="relative min-h-0 flex-1"
				onKeyDown={(e) => {
					if (e.key !== "Enter" && e.key !== " ") return;
					const target = e.target instanceof HTMLElement ? e.target : null;
					const nodeEl = target?.closest<HTMLElement>(".react-flow__node[data-id]");
					const focusedId = nodeEl?.getAttribute("data-id");
					if (focusedId) {
						e.preventDefault();
						onSelectNode(focusedId);
					}
				}}
			>
				<ReactFlow
					nodes={flowNodes}
					edges={flowEdges}
					nodeTypes={NODE_TYPES}
					onInit={(instance) => {
						rfInstanceRef.current = instance;
						requestAnimationFrame(() => {
							focusReadableView(instance, 0);
						});
					}}
					minZoom={0.4}
					maxZoom={1.25}
					onNodeClick={(_evt, node) => onSelectNode(node.id)}
					proOptions={{ hideAttribution: true }}
				>
					<Background gap={24} size={1} color="color-mix(in srgb, var(--border) 55%, transparent)" />
					<Controls showInteractive={false} />
				</ReactFlow>
			</div>

			{/* Dedicated non-overlapping footer legend bar below canvas */}
			<div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-card/85 px-4 py-2 text-[11px] text-muted-foreground">
				<div className="flex flex-wrap items-center gap-3">
					{(
						[
							"consolidated",
							"provisional_independent",
							"with_hints",
							"watchpoint",
							"untested",
						] as const
					).map((statusKey) => (
						<span key={statusKey} className="inline-flex items-center gap-1.5">
							<span
								aria-hidden="true"
								className="size-2 rounded-full"
								style={{ backgroundColor: MASTERY_VISUALS[statusKey].color }}
							/>
							<span>{MASTERY_STATUS_LABELS[statusKey]}</span>
						</span>
					))}
				</div>
				<span className="inline-flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground/85">
					<span>→ Prerequisite order</span>
					<span>┄ Connected to selected topic</span>
				</span>
			</div>
		</div>
	);
}
