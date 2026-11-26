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
				"w-[296px] rounded-xl border bg-card px-3.5 py-2.5 text-left font-sans shadow-sm transition-all",
				data.optional ? "border-dashed border-border/80" : "border-border/80",
				data.recommended && !data.selected && "border-2 border-foreground/85 bg-accent/25 shadow-md",
				data.selected && "ring-2 ring-foreground border-foreground",
			)}
		>
			<Handle type="target" position={targetPos} className="!size-2.5 !bg-muted-foreground !border-0" />
			<div className="flex items-start justify-between gap-2">
				<div className="min-w-0 flex-1 space-y-1">
					{data.recommended && (
						<span className="inline-block rounded-full bg-foreground px-2.5 py-0.5 text-[14px] font-semibold leading-tight text-background">
							Up next
						</span>
					)}
					<p className="line-clamp-2 text-[19px] font-semibold leading-snug text-foreground">
						{data.title}
					</p>
				</div>
				<span
					title={MASTERY_STATUS_LABELS[data.status]}
					className="mt-1 size-3.5 shrink-0 rounded-full"
					style={{ backgroundColor: visual.color }}
				/>
			</div>
			<div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[16px]">
				<span className="font-medium text-foreground/85">
					{MASTERY_STATUS_LABELS[data.status]} · ~{data.estimatedMinutes}m
				</span>
				{dueBadge ? (
					<span
						className="rounded-full border px-2.5 py-0.5 text-[14px] font-semibold leading-tight text-foreground"
						style={{ backgroundColor: visual.softBg, borderColor: visual.softBorder }}
					>
						{dueBadge}
					</span>
				) : data.optional ? (
					<span className="text-[14px] text-muted-foreground">Optional</span>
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
	const colGap = 316;
	const rowGap = 114;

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
	const [showingFocusSubset, setShowingFocusSubset] = useState(false);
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

	const userPannedRef = useRef(false);
	const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const focusReadableView = useCallback(
		(instance: ReactFlowInstance<Node<TopicNodeData>, Edge> | null, duration = 220, explicitNodeId?: string) => {
			if (!instance || nodes.length === 0) return;
			const CARD_W = 296;
			const CARD_H = 98;
			const containerWidth = canvasWrapRef.current?.clientWidth || 900;
			const containerHeight = canvasWrapRef.current?.clientHeight || 520;
			const allPositions = Array.from(layoutPositions.values());
			if (allPositions.length === 0) return;

			const minX = Math.min(...allPositions.map((p) => p.x));
			const maxX = Math.max(...allPositions.map((p) => p.x + CARD_W));
			const minY = Math.min(...allPositions.map((p) => p.y));
			const maxY = Math.max(...allPositions.map((p) => p.y + CARD_H));
			const spanWidth = Math.max(CARD_W, maxX - minX);
			const spanHeight = Math.max(CARD_H, maxY - minY);

			// 1. Explicit topic focus (Readable Reading View): frame the chosen topic at readable zoom (>= 0.80),
			// including direct prerequisites ONLY when they fit cleanly at >= 0.78 zoom (otherwise keep the topic readable
			// and let the linked Prerequisites bar below jump directly to each prerequisite).
			if (explicitNodeId && layoutPositions.has(explicitNodeId)) {
				const chosen = nodes.find((n) => n.id === explicitNodeId);
				const chosenPos = layoutPositions.get(explicitNodeId)!;
				const groupIds = [explicitNodeId, ...(chosen?.prerequisites ?? []).filter((pid) => layoutPositions.has(pid))];
				const pts = groupIds.map((id) => layoutPositions.get(id)!);
				const gMinX = Math.min(...pts.map((p) => p.x));
				const gMaxX = Math.max(...pts.map((p) => p.x + CARD_W));
				const gMinY = Math.min(...pts.map((p) => p.y));
				const gMaxY = Math.max(...pts.map((p) => p.y + CARD_H));
				const fitW = (containerWidth - 48) / Math.max(CARD_W, gMaxX - gMinX);
				const fitH = (containerHeight - 48) / Math.max(CARD_H, gMaxY - gMinY);
				const groupZoom = Math.min(fitW, fitH);
				setShowingFocusSubset(nodes.length > groupIds.length);
				if (groupZoom >= 0.78) {
					const zoom = Math.min(0.95, groupZoom);
					void instance.setCenter((gMinX + gMaxX) / 2, (gMinY + gMaxY) / 2, { zoom, duration });
				} else {
					const singleZoom = Math.max(
						0.84,
						Math.min(0.96, (containerWidth - 64) / CARD_W, (containerHeight - 64) / CARD_H),
					);
					void instance.setCenter(chosenPos.x + CARD_W / 2, chosenPos.y + CARD_H / 2, {
						zoom: singleZoom,
						duration,
					});
				}
				return;
			}

			// 2. Overview check: fit the ENTIRE DAG cleanly with full top/bottom margin whenever zoom >= 0.56
			// so all topics stay readable without slicing off the top or bottom heading on Desktop or iPad Landscape!
			const fullFitW = (containerWidth - 32) / spanWidth;
			const fullFitH = (containerHeight - 28) / spanHeight;
			const fullFitZoom = Math.min(fullFitW, fullFitH);
			if (fullFitZoom >= 0.56) {
				setShowingFocusSubset(false);
				const zoom = Math.min(0.96, fullFitZoom);
				void instance.setCenter((minX + maxX) / 2, (minY + maxY) / 2, { zoom, duration });
				return;
			}

			// 3. Very large / narrow canvases: focus "Up next" at readable zoom and show a visible "Showing focus area · Fit All" chip
			const targetId = recommendedNodeId && layoutPositions.has(recommendedNodeId) ? recommendedNodeId : nodes[0]!.id;
			const targetNode = nodes.find((n) => n.id === targetId);
			const targetPos = layoutPositions.get(targetId);
			const focusIds = [targetId, ...(targetNode?.prerequisites ?? []).filter((pid) => layoutPositions.has(pid))];
			const focusPts = focusIds
				.map((id) => layoutPositions.get(id))
				.filter((p): p is { x: number; y: number } => Boolean(p));
			if (focusPts.length === 0 || !targetPos) {
				setShowingFocusSubset(false);
				void instance.fitView({ padding: 0.14, minZoom: 0.62, maxZoom: 1.0, duration });
				return;
			}
			setShowingFocusSubset(nodes.length > focusIds.length);
			const fMinX = Math.min(...focusPts.map((p) => p.x));
			const fMaxX = Math.max(...focusPts.map((p) => p.x + CARD_W));
			const fMinY = Math.min(...focusPts.map((p) => p.y));
			const fMaxY = Math.max(...focusPts.map((p) => p.y + CARD_H));
			const focusFitW = (containerWidth - 48) / Math.max(CARD_W, fMaxX - fMinX);
			const focusFitH = (containerHeight - 48) / Math.max(CARD_H, fMaxY - fMinY);
			const focusZoom = Math.min(focusFitW, focusFitH);
			if (focusZoom >= 0.74) {
				void instance.setCenter((fMinX + fMaxX) / 2, (fMinY + fMaxY) / 2, {
					zoom: Math.min(0.95, focusZoom),
					duration,
				});
			} else {
				const singleZoom = Math.max(
					0.84,
					Math.min(0.96, (containerWidth - 64) / CARD_W, (containerHeight - 64) / CARD_H),
				);
				void instance.setCenter(targetPos.x + CARD_W / 2, targetPos.y + CARD_H / 2, {
					zoom: singleZoom,
					duration,
				});
			}
		},
		[layoutPositions, nodes, recommendedNodeId],
	);

	const fitAllView = useCallback((duration = 220) => {
		userPannedRef.current = false;
		setShowingFocusSubset(false);
		void rfInstanceRef.current?.fitView({ padding: 0.12, minZoom: 0.2, maxZoom: 1.15, duration });
	}, []);

	// Recenter ONLY on layout/dimension changes — NEVER on `selectedNodeId` or inspector open/close!
	useEffect(() => {
		userPannedRef.current = false;
		const id = requestAnimationFrame(() => {
			focusReadableView(rfInstanceRef.current, 220);
		});
		return () => cancelAnimationFrame(id);
	}, [direction, nodes.length, expanded, focusReadableView]);

	// Debounced ResizeObserver handling both gradual & sudden container resizes (including Split View):
	// preserves user panning unless the active/recommended node falls completely outside the visible canvas.
	useEffect(() => {
		const el = canvasWrapRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		lastObservedWidthRef.current = el.clientWidth;
		const observer = new ResizeObserver(() => {
			if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
			resizeTimerRef.current = setTimeout(() => {
				const inst = rfInstanceRef.current;
				if (!inst || !canvasWrapRef.current) return;
				const w = canvasWrapRef.current.clientWidth;
				const h = canvasWrapRef.current.clientHeight;
				if (w <= 0 || h <= 0) return;
				lastObservedWidthRef.current = w;
				if (!userPannedRef.current && !selectedNodeIdRef.current) {
					focusReadableView(inst, 180);
					return;
				}
				// User manually panned or inspector is open: only intervene if the focus node fell completely out of view
				const focusId =
					selectedNodeIdRef.current ??
					(recommendedNodeId && layoutPositions.has(recommendedNodeId) ? recommendedNodeId : nodes[0]?.id);
				const pos = focusId ? layoutPositions.get(focusId) : undefined;
				if (!pos) return;
				const vp = inst.getViewport();
				const screenX = pos.x * vp.zoom + vp.x;
				const screenY = pos.y * vp.zoom + vp.y;
				const cardW = 296 * vp.zoom;
				const cardH = 104 * vp.zoom;
				const outOfBounds = screenX + cardW < 24 || screenX > w - 24 || screenY + cardH < 24 || screenY > h - 24;
				if (outOfBounds) {
					focusReadableView(inst, 180, focusId);
				}
			}, 140);
		});
		observer.observe(el);
		return () => {
			if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
			observer.disconnect();
		};
	}, [focusReadableView, layoutPositions, nodes, recommendedNodeId]);

	const activeContextNode = useMemo(() => {
		const id = selectedNodeId ?? recommendedNodeId ?? null;
		return id ? (nodes.find((n) => n.id === id) ?? null) : null;
	}, [nodes, selectedNodeId, recommendedNodeId]);

	const activePrereqNodes = useMemo(() => {
		if (!activeContextNode || activeContextNode.prerequisites.length === 0) return [];
		return activeContextNode.prerequisites
			.map((pid) => nodes.find((n) => n.id === pid))
			.filter((n): n is RoadmapNode => Boolean(n));
	}, [activeContextNode, nodes]);

	return (
		<div
			className={cn(
				"lh-roadmap-flow flex w-full flex-col overflow-hidden rounded-2xl border border-border/60 bg-background font-sans",
				expanded ? "h-[calc(100dvh-13rem)] min-h-[460px]" : "h-[clamp(420px,calc(100dvh-17rem),580px)]",
			)}
		>
			{/* Dedicated non-overlapping top toolbar above canvas */}
			<div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-card/85 px-3.5 py-2">
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-xs text-muted-foreground">
						{nodes.length} {nodes.length === 1 ? "topic" : "topics"}
					</span>
					<select
						aria-label="Open topic details on visual map"
						value={selectedNodeId ?? ""}
						onChange={(e) => {
							const id = e.target.value;
							if (!id) return;
							userPannedRef.current = false;
							onSelectNode(id);
							focusReadableView(rfInstanceRef.current, 220, id);
						}}
						className="min-h-8 [@media(pointer:coarse)]:min-h-11 max-w-[14rem] rounded-lg border border-border/70 bg-background/80 px-2.5 py-1 text-xs font-medium text-foreground"
					>
						<option value="">Open topic details…</option>
						{nodes.map((n) => (
							<option key={n.id} value={n.id}>
								{n.title}
							</option>
						))}
					</select>
					{showingFocusSubset && (
						<button
							type="button"
							onClick={() => fitAllView(220)}
							className="inline-flex min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-full border border-border/70 bg-background px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
						>
							<span>Showing focus area · Fit all {nodes.length}</span>
						</button>
					)}
				</div>
				<div className="flex flex-wrap items-center gap-1.5">
					<div role="group" aria-label="Map zoom and focus" className="inline-flex items-center gap-1">
						{recommendedNodeId && (
							<button
								type="button"
								title="Zoom and center on your next recommended topic"
								onClick={() => {
									userPannedRef.current = false;
									focusReadableView(rfInstanceRef.current, 220, recommendedNodeId);
								}}
								className="min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-lg border border-border/70 bg-background/80 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
							>
								Focus Up Next
							</button>
						)}
						<button
							type="button"
							title="Zoom out to show all topics in the roadmap"
							onClick={() => fitAllView(220)}
							className="min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-lg border border-border/70 bg-background/80 px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							Fit Map
						</button>
					</div>
					<span aria-hidden="true" className="hidden sm:block h-4 w-px bg-border/70 mx-0.5" />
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
						<>
							<span aria-hidden="true" className="hidden sm:block h-4 w-px bg-border/70 mx-0.5" />
							<button
								type="button"
								title={expanded ? "Return roadmap canvas to default width" : "Expand roadmap canvas to full page width"}
								onClick={onToggleExpand}
								className="min-h-9 [@media(pointer:coarse)]:min-h-11 rounded-lg border border-border/70 bg-background/80 px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
							>
								{expanded ? "Default Size" : "Expand Canvas"}
							</button>
						</>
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
					onMoveStart={(evt) => {
						if (evt) userPannedRef.current = true;
					}}
					minZoom={0.2}
					maxZoom={1.25}
					onNodeClick={(_evt, node) => onSelectNode(node.id)}
					proOptions={{ hideAttribution: true }}
				>
					<Background gap={24} size={1} color="color-mix(in srgb, var(--border) 55%, transparent)" />
					<Controls showInteractive={false} showFitView={false} />
				</ReactFlow>
			</div>

			{/* Linked prerequisite shortcuts for the active/selected topic (always reachable even when zoomed in on wide roadmaps) */}
			{activeContextNode && activePrereqNodes.length > 0 && (
				<div className="shrink-0 flex flex-wrap items-center gap-1.5 border-t border-border/50 bg-card/70 px-4 py-2 text-xs">
					<span className="text-muted-foreground">
						Prerequisites for <strong className="font-medium text-foreground">{activeContextNode.title}</strong>:
					</span>
					{activePrereqNodes.map((pn) => (
						<button
							key={`prereq-bar-${pn.id}`}
							type="button"
							onClick={() => {
								userPannedRef.current = false;
								onSelectNode(pn.id);
								focusReadableView(rfInstanceRef.current, 220, pn.id);
							}}
							className="inline-flex min-h-8 [@media(pointer:coarse)]:min-h-11 items-center rounded-full border border-border/70 bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
						>
							{pn.title}
						</button>
					))}
				</div>
			)}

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
