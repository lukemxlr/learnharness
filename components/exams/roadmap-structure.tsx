"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { BookOpenIcon, CheckCircle2Icon, DumbbellIcon, PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	MASTERY_STATUS_LABELS,
	recommendedActionForTopic,
	type SessionOpeningMode,
	type RoadmapModule,
	type RoadmapNode,
} from "@/src/core";
import { MASTERY_VISUALS } from "@/components/ui/study-format";
import type { RoadmapNodeDisplayMeta } from "./roadmap-graph";
import { cn } from "@/lib/utils";

type FilterKind = "all" | "focus" | "progress" | "confident";
export type TopicLaunchMode = SessionOpeningMode;
export { recommendedActionForTopic };

type ListState = { query: string; filter: FilterKind; expanded: string[]; collapsed: string[] };
const initialList: ListState = { query: "", filter: "all", expanded: [], collapsed: [] };

export function needsReview(meta?: RoadmapNodeDisplayMeta) {
	return !!meta && (meta.dueState !== "none" || meta.status === "watchpoint" || meta.status === "with_hints");
}

export function RoadmapStructure({
	goalId,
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
	goalId: string;
	nodes: readonly RoadmapNode[];
	modules: readonly RoadmapModule[];
	metaByNodeId: ReadonlyMap<string, RoadmapNodeDisplayMeta>;
	selectedNodeId: string | null;
	recommendedNodeId?: string | null;
	launchingNodeId: string | null;
	resumableTopicIds?: readonly string[];
	onSelectNode: (nodeId: string, keyboardOpener?: HTMLButtonElement) => void;
	onLaunchNode?: (nodeId: string, mode: TopicLaunchMode, opts?: { fresh?: boolean }) => void;
}) {
	const [list, setList] = useState(initialList);
	const { query, filter, expanded, collapsed } = list;
	const root = useRef<HTMLDivElement>(null);
	const key = "study-plan:" + goalId;
	const titleById = useMemo(() => new Map(nodes.map(n => [n.id, n.title])), [nodes]);
	const chapters = useMemo(() => {
		const groups = new Map([...modules].sort((a, b) => a.order - b.order)
			.map(m => [m.id, { title: m.title, items: [] as RoadmapNode[] }]));
		for (const node of nodes) {
			if (!groups.has(node.moduleId)) groups.set(node.moduleId, { title: "Study Topics", items: [] });
			groups.get(node.moduleId)!.items.push(node);
		}
		return [...groups];
	}, [modules, nodes]);

	// The workspace scrolls independently of the browser window. Restore after rows mount.
	const pendingScroll = useRef<number | null>(null);
	useLayoutEffect(() => {
		const panel = root.current?.closest("main");
		if (!panel) return;
		try {
			const raw = sessionStorage.getItem(key);
			const saved = raw ? JSON.parse(raw) : { ...initialList };
			if (saved && typeof saved.query === "string" && Array.isArray(saved.expanded) && Array.isArray(saved.collapsed)) {
				pendingScroll.current = Number(sessionStorage.getItem(key + ":top"));
				setList(saved);
			}
		} catch { /* Storage is optional in private windows. */ }
		const remember = () => {
			try { sessionStorage.setItem(key + ":top", String(panel.scrollTop)); } catch { /* No persistent storage. */ }
		};
		panel.addEventListener("scroll", remember);
		return () => panel.removeEventListener("scroll", remember);
	}, [key]);

	useLayoutEffect(() => {
		const panel = root.current?.closest("main");
		if (panel && pendingScroll.current !== null && list !== initialList) {
			panel.scrollTop = pendingScroll.current;
			pendingScroll.current = null;
		}
		if (list !== initialList) {
			try { sessionStorage.setItem(key, JSON.stringify(list)); } catch { /* No persistent storage. */ }
		}
	}, [list, key]);

	const revealed = useRef<string | null>(null);
	useLayoutEffect(() => {
		if (!selectedNodeId || revealed.current === selectedNodeId) {
			revealed.current = selectedNodeId;
			return;
		}
		const node = nodes.find(n => n.id === selectedNodeId);
		if (!node) return;
		const row = root.current?.querySelector('[data-topic-id="' + CSS.escape(node.id) + '"]');
		if (pendingScroll.current !== null) return;
		if (row) {
			revealed.current = node.id;
			row.scrollIntoView({ block: "nearest" });
			return;
		}
		const group = node.moduleId + (metaByNodeId.get(node.id)?.status === "consolidated" ? ":done" : ":open");
		setList(prev => ({ ...initialList, expanded: [...new Set([...prev.expanded, group])],
			collapsed: prev.collapsed.filter(id => id !== group) }));
	}, [selectedNodeId, nodes, metaByNodeId, list]);

	function toggle(field: "expanded" | "collapsed", id: string) {
		const ids = list[field];
		setList({ ...list, [field]: ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id] });
	}

	function topic(node: RoadmapNode) {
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
				data-topic-id={node.id}
				className={cn(
					"flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card/85 px-4 py-3.5 transition-colors",
					node.optional ? "border-dashed border-border/70" : "border-border/60",
					isRecommended && "border-foreground/35 bg-card",
					selected && "border-foreground bg-accent/30",
				)}
			>
				<button
					type="button"
					onClick={event => onSelectNode(node.id, event.detail === 0 ? event.currentTarget : undefined)}
					className="min-w-0 basis-48 grow [overflow-wrap:anywhere] text-left space-y-1"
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

				{onLaunchNode && <div className="flex flex-wrap items-center justify-end gap-2">
					<Button
						type="button"
						size="sm"
						variant={isRecommended ? "default" : "outline"}
						disabled={launchingNodeId !== null}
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
							disabled={launchingNodeId !== null}
							onClick={() => onLaunchNode(node.id, "teach")}
							className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11">
							Continue Learning
						</Button>
					)}
					{canResume && primaryAction.mode === "teach" && (
						<Button type="button" size="sm" variant="outline"
							disabled={launchingNodeId !== null}
							onClick={() => onLaunchNode(node.id, "teach", { fresh: true })}
							className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11">
							Start fresh
						</Button>
					)}
				</div>}
			</div>
		);
	}

	const needle = query.trim().toLowerCase();
	const searching = !!needle || filter !== "all";
	const sections = chapters.map(([id, { title, items }]) => {
		const matches = items.filter(n => {
			if (needle && ![title, n.title, n.description].some(s => s?.toLowerCase().includes(needle))) return false;
			const meta = metaByNodeId.get(n.id);
			const status = meta?.status ?? "untested";
			if (filter === "focus") return needsReview(meta) || status === "untested";
			if (filter === "progress") return status === "recall_only" || status === "with_hints" || status === "provisional_independent";
			return filter !== "confident" || status === "consolidated";
		});
		if (!matches.length) return null;
		const confident = (n: RoadmapNode) => metaByNodeId.get(n.id)?.status === "consolidated";
		const priority = (n: RoadmapNode) => n.id === recommendedNodeId ? 0 : needsReview(metaByNodeId.get(n.id)) ? 1 : 2;
		const open = matches.filter(n => !confident(n)).sort((a, b) => priority(a) - priority(b));
		const done = matches.filter(confident);
		return (
			<section key={id} className="space-y-2 border-t pt-4">
				<h3 className="flex flex-wrap justify-between gap-2 font-semibold">
					{title}
					<span className="text-sm font-normal text-muted-foreground">{items.filter(confident).length} of {items.length} confident</span>
				</h3>
				{[open, done].map((group, i) => {
					if (!group.length) return null;
					const groupId = id + (i ? ":done" : ":open");
					const visible = !collapsed.includes(groupId) && (!i || searching || expanded.includes(groupId));
					const preview = !i && !searching && group.length > 3 && !expanded.includes(groupId);
					return (
						<div key={groupId} className="space-y-2">
							<button type="button" className="min-h-11 w-full text-left text-sm font-medium"
								aria-expanded={visible} onClick={() => toggle(i && !searching && !collapsed.includes(groupId) ? "expanded" : "collapsed", groupId)}>
								<span aria-hidden="true">{visible ? "▾" : "▸"} </span>{i ? "Confident" : "Open"} ({group.length})
							</button>
							{visible && (preview ? group.slice(0, 3) : group).map(topic)}
							{visible && !i && !searching && group.length > 3 && (
								<Button type="button" variant="ghost" className="min-h-11" onClick={() => toggle("expanded", groupId)}>
									{preview ? "Show all " + group.length + " open topics" : "Show fewer topics"}
								</Button>
							)}
						</div>
					);
				})}
			</section>
		);
	});

	return (
		<div ref={root} className="space-y-4 font-sans">
			<input type="search" aria-label="Search topics" placeholder="Search topics and chapters"
				value={query} onChange={event => setList({ ...list, query: event.target.value, collapsed: [] })}
				className="min-h-11 w-full rounded-xl border bg-card px-4 text-base" />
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
						aria-pressed={filter === pill.id}
						onClick={() => setList({ ...list, filter: pill.id, collapsed: [] })}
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

			{sections.some(Boolean) ? sections : <p className="text-sm text-muted-foreground">No topics match this filter.</p>}
		</div>
	);
}
