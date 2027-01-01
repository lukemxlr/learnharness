"use client";

/**
 * M3 Roadmap Topic Inspector (Right dock on Desktop, slide-over sheet on iPad <1024px).
 * Streamlined to 1 status-matched Primary Action + 1 Secondary Action + collapsible "More study modes"
 * (eliminating the 4-button wall and matching the topic's actual recommendation!).
 */

import { useEffect, useId, useRef, useState } from "react";
import { BookOpenIcon, ChevronDownIcon, DumbbellIcon, PlayIcon, Trash2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	validateRoadmapDag,
	attemptQualification,
	buildCanonicalCompetencyMap,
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
import { formatShortDate, MASTERY_VISUALS } from "@/components/ui/study-format";
import type { RoadmapNodeDisplayMeta } from "./roadmap-graph";
import { recommendedActionForTopic, type TopicLaunchMode } from "./roadmap-structure";
import { cn } from "@/lib/utils";

type InspectorTab = "overview" | "weakspots" | "edit";

const OUTCOME_LABELS: Record<EvidenceOutcome, string> = {
	solved: "Solved",
	solved_with_hints: "Solved with Hints",
	partial: "Partially Correct",
	incorrect: "Needs Review",
	surrendered: "Needed Solution",
	moved_on: "Moved On",
	dismissed: "Skipped",
	ungraded: "Submitted",
};

export function NodeInspector({
	node,
	readOnly = false,
	metaByNodeId,
	sourcePaths = [],
	allNodes,
	modules,
	meta,
	isRecommended = false,
	canResume,
	competencies,
	canonicalIdMap,
	watchpoints,
	evidence = [],
	launching,
	saving,
	onClose,
	onSelectNode,
	onLaunch,
	onSaveNode,
	onDeleteNode,
}: {
	node: RoadmapNode | null;
	readOnly?: boolean;
	metaByNodeId?: ReadonlyMap<string, RoadmapNodeDisplayMeta>;
	sourcePaths?: readonly string[];
	allNodes: readonly RoadmapNode[];
	modules: readonly RoadmapModule[];
	meta: RoadmapNodeDisplayMeta | undefined;
	isRecommended?: boolean;
	canResume?: boolean;
	competencies: ReadonlyArray<CompetencyRecord & { state: CompetencyDerivedState }>;
	canonicalIdMap?: ReadonlyMap<string, string>;
	watchpoints: readonly Watchpoint[];
	evidence?: readonly EvidenceEntry[];
	launching: boolean;
	saving: boolean;
	onClose: () => void;
	onSelectNode?: (nodeId: string) => void;
	onLaunch: (mode: TopicLaunchMode, opts?: { fresh?: boolean; openingPrompt?: string }) => void;
	onSaveNode: (updated: RoadmapNode) => Promise<void>;
	onDeleteNode: (nodeId: string) => Promise<void>;
}) {
	const [tab, setTab] = useState<InspectorTab>("overview");
	const [title, setTitle] = useState("");
	const sourceListId = useId();
	const [sourceRef, setSourceRef] = useState("");
	const [description, setDescription] = useState("");
	const [moduleId, setModuleId] = useState("");
	const [optional, setOptional] = useState(false);
	const [estimatedMinutes, setEstimatedMinutes] = useState(25);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [isOverlay, setIsOverlay] = useState(false);
	const asideRef = useRef<HTMLElement>(null);
	const headingRef = useRef<HTMLHeadingElement>(null);
	const previousFocusRef = useRef<HTMLElement | SVGElement | null>(null);
	const lastModalNodeIdRef = useRef<string | null>(null);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;

	useEffect(() => {
		if (typeof window === "undefined") return;
		const mq = window.matchMedia("(max-width: 1279px)");
		const sync = () => setIsOverlay(mq.matches);
		sync();
		mq.addEventListener("change", sync);
		return () => mq.removeEventListener("change", sync);
	}, []);

	const activeNodeId = node?.id ?? null;
	const isModalOpen = Boolean(activeNodeId && isOverlay);

	// Accessible modal sheet on iPad / narrow viewports (<1280px):
	// capture return focus ONCE on closed->open transition (never overwritten by internal prerequisite jumps!),
	// mark ALL underlying siblings (including TopBar & workspace tabs) inert, trap Tab, and restore focus on close.
	useEffect(() => {
		if (!isModalOpen) {
			lastModalNodeIdRef.current = null;
			return;
		}
		const opener = document.activeElement;
		previousFocusRef.current = opener instanceof HTMLElement || opener instanceof SVGElement ? opener : null;
		const asideEl = asideRef.current;
		const inertTargets: HTMLElement[] = [];
		const markSiblingsInert = (container: HTMLElement | null, keepChild: HTMLElement | null) => {
			if (!container) return;
			for (const child of Array.from(container.children)) {
				if (!(child instanceof HTMLElement)) continue;
				if (child === keepChild || child.getAttribute("aria-hidden") === "true") continue;
				if (!child.hasAttribute("inert")) {
					child.setAttribute("inert", "");
					inertTargets.push(child);
				}
			}
		};
		const flexContainer = asideEl?.parentElement ?? null;
		markSiblingsInert(flexContainer, asideEl);
		markSiblingsInert(flexContainer?.parentElement ?? null, flexContainer);
		(headingRef.current ?? asideEl)?.focus({ preventScroll: true });

		const focusableSelector =
			'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				onCloseRef.current();
				return;
			}
			if (e.key === "Tab" && asideEl) {
				const items = Array.from(asideEl.querySelectorAll<HTMLElement>(focusableSelector)).filter(
					(el) => el.offsetParent !== null && !el.hasAttribute("disabled"),
				);
				if (items.length === 0) return;
				const first = items[0]!;
				const last = items[items.length - 1]!;
				const active = document.activeElement as HTMLElement | null;
				if (e.shiftKey) {
					if (!active || active === first || !asideEl.contains(active)) {
						e.preventDefault();
						last.focus();
					}
				} else if (!active || active === last || !asideEl.contains(active)) {
					e.preventDefault();
					first.focus();
				}
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => {
			for (const el of inertTargets) el.removeAttribute("inert");
			window.removeEventListener("keydown", onKeyDown);
			const prev = previousFocusRef.current;
			previousFocusRef.current = null;
			if (prev && prev.isConnected) {
				requestAnimationFrame(() => prev.focus({ preventScroll: true }));
			}
		};
	}, [isModalOpen]);

	// When jumping between topics inside an already-open inspector (e.g. clicking a prerequisite chip),
	// move focus cleanly to the new topic heading while preserving the original opener in previousFocusRef!
	useEffect(() => {
		if (!activeNodeId) return;
		if (lastModalNodeIdRef.current && lastModalNodeIdRef.current !== activeNodeId) {
			requestAnimationFrame(() => {
				headingRef.current?.focus({ preventScroll: true });
			});
		}
		lastModalNodeIdRef.current = activeNodeId;
	}, [activeNodeId]);

	useEffect(() => {
		if (!node) return;
		setTitle(node.title);
		setDescription(node.description);
		setSourceRef(node.sourceRef ?? "");
		setModuleId(node.moduleId);
		setOptional(Boolean(node.optional));
		setEstimatedMinutes(node.estimatedMinutes || 25);
		setConfirmDelete(false);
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
	const status = meta?.status ?? "untested";
	const dueState = meta?.dueState ?? "none";
	const visual = MASTERY_VISUALS[status];

	// Status-matched primary & secondary CTA — consistent with RoadmapStructure!
	const primary = recommendedActionForTopic(status, dueState, canResume);
	const secondary: { mode: TopicLaunchMode; label: string } =
		primary.mode === "teach"
			? { mode: "practice", label: "Practice" }
			: { mode: "teach", label: canResume ? "Continue Learning" : "Learn Topic" };

	const extraModes: Array<{ mode: TopicLaunchMode; label: string; hint: string }> = (
		[
			{ mode: "teach", label: "Learn Topic", hint: "Guided explanation with check-ins" },
			{ mode: "practice", label: "Practice", hint: "Step-by-step problems with hints if needed" },
			{ mode: "blind_retest", label: "Check Without Hints", hint: "Solve a fresh problem independently" },
			...(linkedWatchpoints.length > 0
				? [{ mode: "contrast_drill" as const, label: "Practice Weak Spots", hint: "Target your tricky patterns" }]
				: []),
		] as const
	).filter((m) => m.mode !== primary.mode && m.mode !== secondary.mode);

	return (
		<>
			<div aria-hidden="true" onClick={onClose} className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[1px] xl:hidden" />
			<aside
				ref={asideRef}
				tabIndex={isOverlay ? -1 : undefined}
				role={isOverlay ? "dialog" : undefined}
				aria-modal={isOverlay ? true : undefined}
				aria-label="Topic details"
				data-testid="roadmap-node-inspector"
				className="flex w-[22rem] max-xl:fixed max-xl:inset-y-0 max-xl:right-0 max-xl:z-50 max-xl:w-[min(23rem,calc(100vw-1rem))] max-xl:shadow-2xl shrink-0 flex-col border-l border-border/70 bg-background font-sans focus:outline-none"
			>
				<div className="flex items-start justify-between gap-2 border-b border-border/70 px-4 py-3.5">
					<div className="min-w-0 space-y-0.5">
						<div className="flex items-center gap-2">
							<p className="text-xs font-medium text-muted-foreground">{meta?.moduleTitle ?? "Topic"}</p>
							{isRecommended && (
								<span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-medium text-foreground">
									Up next
								</span>
							)}
						</div>
						<h3
							ref={headingRef}
							tabIndex={-1}
							className="text-base font-semibold leading-snug text-foreground focus:outline-none"
						>
							{node.title}
						</h3>
					</div>
					<button
						type="button"
						aria-label="Close topic details"
						onClick={onClose}
						className="flex size-10 [@media(pointer:coarse)]:size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
					>
						<XIcon className="size-4" />
					</button>
				</div>

				<div className="flex border-b border-border/70 px-3 pt-1.5 gap-1">
					{(
						[
							{ id: "overview", label: "Overview" },
							{ id: "weakspots", label: `Weak Spots (${linkedWatchpoints.length})` },
							{ id: "edit", label: "Edit" },
						] as const
					).filter(t => !readOnly || t.id !== "edit").map((t) => (
						<button
							key={t.id}
							type="button"
							onClick={() => setTab(t.id)}
							className={cn(
								"min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 rounded-t-md px-3 py-1.5 text-xs font-medium transition-colors",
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
								<span
									className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium text-foreground"
									style={{ backgroundColor: visual.softBg, borderColor: visual.softBorder }}
								>
									<span className="size-2 rounded-full" style={{ backgroundColor: visual.color }} />
									{MASTERY_STATUS_LABELS[status]}
								</span>
								{dueState !== "none" && (
									<span className="rounded-full bg-accent px-2.5 py-0.5 font-medium text-foreground">
										{dueState === "blind_retest_due"
											? "Check due (solve without hints)"
											: "Review due (quick refresher)"}
									</span>
								)}
								<span className="text-muted-foreground">~{node.estimatedMinutes} min</span>
							</div>

							<p className="text-sm text-muted-foreground leading-relaxed">{node.description}</p>

							<Prerequisites key={JSON.stringify([node.id, node.prerequisites, readOnly])} node={node} nodes={allNodes} meta={metaByNodeId}
								onExplain={readOnly ? undefined : prerequisite => onLaunch("teach", {
									fresh: true,
									openingPrompt: `How does "${node.title}" use "${prerequisite.title}"? Show a concrete example. If the prerequisite is unnecessary or uncertain, say so.`,
								})}
								launching={launching} onSelect={onSelectNode} onSave={readOnly ? undefined : onSaveNode} saving={saving} />
							{!readOnly && <>
							{/* Recommended Primary CTA + Secondary CTA */}
							<div className="grid grid-cols-1 gap-2 pt-1">
								<Button
									type="button"
									size="sm"
									disabled={launching}
									onClick={() => onLaunch(primary.mode)}
									className="min-h-11 justify-center gap-2 font-medium"
								>
									<PlayIcon className="size-4" />
									<span>{launching ? "Starting…" : primary.label}</span>
								</Button>
								<Button
									type="button"
									size="sm"
									variant="outline"
									disabled={launching}
									onClick={() => onLaunch(secondary.mode)}
									className="min-h-11 justify-center gap-2"
								>
									{secondary.mode === "teach" ? (
										<BookOpenIcon className="size-4" />
									) : (
										<DumbbellIcon className="size-4" />
									)}
									<span>{secondary.label}</span>
								</Button>
								{canResume && (
									<Button
										type="button"
										size="sm"
										variant="ghost"
										disabled={launching}
										onClick={() => onLaunch("teach", { fresh: true })}
										className="min-h-11 justify-center gap-2"
									>
										<span>Start fresh</span>
									</Button>
								)}
							</div>

							{extraModes.length > 0 && (
								<details className="rounded-xl border border-border/50 bg-card/50 px-3 py-2.5 text-xs">
									<summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium text-muted-foreground hover:text-foreground">
										<span>More study options</span>
										<ChevronDownIcon className="size-3.5" />
									</summary>
									<div className="mt-2.5 space-y-1.5">
										{extraModes.map((m) => (
											<button
												key={m.mode}
												type="button"
												disabled={launching}
												onClick={() => onLaunch(m.mode)}
												className="flex w-full flex-col rounded-lg border border-border/50 bg-background/70 px-3 py-2 text-left transition-colors hover:bg-accent"
											>
												<span className="font-medium text-foreground">{m.label}</span>
												<span className="text-[11px] text-muted-foreground">{m.hint}</span>
											</button>
										))}
									</div>
								</details>
							)}

							</>}

							{/* Progressive disclosure for skills, and recent checks */}
							<details className="rounded-xl border border-border/50 bg-card/50 px-3 py-2.5 text-xs text-muted-foreground">
								<summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium text-foreground">
									<span>Skills &amp; history</span>
									<ChevronDownIcon className="size-3.5" />
								</summary>
								<div className="mt-2.5 space-y-2.5">
									{node.operators.length > 0 && (
										<div>
											<p className="font-medium text-foreground">Skills practiced:</p>
											<p>{node.operators.join(", ")}</p>
										</div>
									)}
									{linkedComps.length > 0 && (
										<div>
											<p className="font-medium text-foreground">Solved without hints:</p>
											{linkedComps.map((c) => (
												<p key={c.id}>
													• {c.title}: {c.state.independentProofCount} check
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
													const hintLabel = attemptQualification(e) ??
														(assessment.rung === "R0" || assessment.rung === null ? "Without help" : "With hints");
													return (
														<li key={e.id}>
															• {OUTCOME_LABELS[assessment.outcome]} ({hintLabel}) ·{" "}
															{formatShortDate(e.at)}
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

					{tab === "weakspots" && (
						<div className="space-y-3">
							{linkedWatchpoints.length === 0 ? (
								<p className="text-xs text-muted-foreground">
									No open weak spots recorded for this topic yet.
								</p>
							) : (
								<>
									{linkedWatchpoints.map((wp) => (
										<div key={wp.id} className="rounded-xl border border-border/60 bg-card/80 p-3.5 space-y-1">
											<p className="text-xs font-semibold text-foreground">{wp.title}</p>
											<p className="text-xs text-muted-foreground leading-relaxed">{wp.pattern}</p>
										</div>
									))}
									{!readOnly && <Button
										type="button"
										size="sm"
										disabled={launching}
										onClick={() => onLaunch("contrast_drill")}
										className="w-full min-h-11"
									>
										Practice Weak Spots
									</Button>}
								</>
							)}
						</div>
					)}

					{!readOnly && tab === "edit" && (
						<form
							onSubmit={(e) => {
								e.preventDefault();
								void onSaveNode({
									...node,
									title: title.trim() || node.title,
									description: description.trim(),
									sourceRef: sourceRef.trim() || undefined,
									moduleId: moduleId || node.moduleId,
									optional,
									estimatedMinutes: Math.max(5, Math.min(240, estimatedMinutes)),
								});
							}}
							className="space-y-3.5 text-xs"
						>
							<label className="block space-y-1">
								<span className="font-medium text-muted-foreground">Topic Title</span>
								<input
									type="text"
									required
									value={title}
									onChange={(e) => setTitle(e.target.value)}
									className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
								/>
							</label>
							<label className="block space-y-1">
								<span className="font-medium text-muted-foreground">Description</span>
								<textarea
									rows={3}
									value={description}
									onChange={(e) => setDescription(e.target.value)}
									className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
								/>
							</label>
							<label className="block space-y-1">
								<span className="font-medium text-muted-foreground">Lesson source</span>
								<input
									type="text"
									list={sourceListId}
									value={sourceRef}
									onChange={(e) => setSourceRef(e.target.value)}
									placeholder="library://Course/Lecture.pdf"
									className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
								/>
								<datalist id={sourceListId}>
									{sourcePaths.map(path => <option key={path} value={path} />)}
								</datalist>
								<span className="block text-muted-foreground">
									Choose or paste an exact library:// file path. The tutor can prioritize it only if the session has access.
								</span>
							</label>
							{modules.length > 0 && (
								<label className="block space-y-1">
									<span className="font-medium text-muted-foreground">Section</span>
									<select
										value={moduleId}
										onChange={(e) => setModuleId(e.target.value)}
										className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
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
								<span className="font-medium text-muted-foreground">Estimated study time (minutes)</span>
								<input
									type="number"
									min={5}
									max={240}
									value={estimatedMinutes}
									onChange={(e) => setEstimatedMinutes(Number(e.target.value) || 25)}
									className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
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
							{confirmDelete ? (
								<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-background/80 p-2.5 text-xs">
									<span className="text-foreground">Remove this topic from the plan?</span>
									<div className="flex items-center gap-1.5">
										<Button
											type="button"
											size="sm"
											variant="destructive"
											disabled={saving}
											onClick={() => void onDeleteNode(node.id)}
											className="min-h-9 [@media(pointer:coarse)]:min-h-11 px-3 text-xs"
										>
											Yes, Remove
										</Button>
										<Button
											type="button"
											size="sm"
											variant="outline"
											onClick={() => setConfirmDelete(false)}
											className="min-h-9 [@media(pointer:coarse)]:min-h-11 px-3 text-xs"
										>
											Cancel
										</Button>
									</div>
								</div>
							) : (
								<div className="flex items-center justify-between gap-2 pt-2">
									<Button
										type="submit"
										size="sm"
										disabled={saving}
										className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
									>
										{saving ? "Saving…" : "Save Changes"}
									</Button>
									<Button
										type="button"
										size="sm"
										variant="outline"
										disabled={saving}
										onClick={() => setConfirmDelete(true)}
										className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1 text-destructive"
									>
										<Trash2Icon className="size-3.5" />
										<span>Remove</span>
									</Button>
								</div>
							)}
						</form>
					)}
				</div>
			</aside>
		</>
	);
}

function Prerequisites({ node, nodes, meta, saving, onSave, onSelect, onExplain, launching }: {
	onExplain?: (prerequisite: RoadmapNode) => void;
	launching: boolean;
	node: RoadmapNode;
	nodes: readonly RoadmapNode[];
	meta?: ReadonlyMap<string, RoadmapNodeDisplayMeta>;
	saving: boolean;
	onSave?: (node: RoadmapNode) => Promise<void>;
	onSelect?: (id: string) => void;
}) {
	const [draft, setDraft] = useState<string[] | null>(null);
	const [query, setQuery] = useState("");
	const [error, setError] = useState("");
	const ids = draft ?? node.prerequisites;
	function change(next: string[]) {
		const dag = validateRoadmapDag(nodes.map(n => n.id === node.id ? { ...n, prerequisites: next } : n));
		if (!dag.valid) {
			setError("This would create a cycle. Choose another prerequisite.");
			return;
		}
		setError("");
		setDraft(next);
	}
	return (
		<section className="space-y-2 rounded-xl border p-3 text-xs">
			<h3 className="font-medium">Prerequisites</h3>
			{!ids.length && <p>No prerequisites.</p>}
			{nodes.filter(n => ids.includes(n.id)).map(n => {
				const status = meta?.get(n.id)?.status ?? "untested";
				const ready = status === "consolidated" || status === "provisional_independent";
				return (
					<div key={n.id} className="flex items-start gap-2">
						<button type="button" className="min-h-11 min-w-0 flex-1 text-left [overflow-wrap:anywhere]"
							disabled={!!draft || !onSelect} onClick={() => onSelect?.(n.id)}>
							<strong>{n.title}</strong> · {MASTERY_STATUS_LABELS[status]}
							{!ready && <span className="block text-muted-foreground">Review before {node.title}</span>}
							{n.description && <span className="block text-muted-foreground">{n.description}</span>}
						</button>
						{!draft && onExplain && <button type="button" className="min-h-11 text-primary underline"
							aria-label={`Explain why ${node.title} needs ${n.title}`} disabled={saving || launching}
							onClick={() => onExplain(n)}>Explain</button>}
						{draft && <button type="button" aria-label={"Remove " + n.title} className="min-h-11"
							onClick={() => change(ids.filter(id => id !== n.id))}>Remove</button>}
					</div>
				);
			})}
			{onSave && (draft ? <>
				<input className="min-h-11 w-full rounded-lg border px-2" aria-label="Find prerequisites"
					placeholder="Find prerequisites" value={query} onChange={event => setQuery(event.target.value)} />
				<div className="max-h-48 overflow-auto">
					{nodes.filter(n => n.id !== node.id && !ids.includes(n.id) && n.title.toLowerCase().includes(query.trim().toLowerCase()))
						.map(n => <button key={n.id} type="button" className="block min-h-11 w-full text-left [overflow-wrap:anywhere]"
							onClick={() => change([...ids, n.id])}>Add {n.title}</button>)}
				</div>
				{error && <p role="alert" className="text-destructive">{error}</p>}
				<div className="flex flex-wrap gap-2">
					<Button type="button" className="min-h-11" disabled={saving || !!error}
						onClick={() => void onSave({...node, prerequisites: draft})}>Save prerequisites</Button>
					<Button type="button" className="min-h-11" variant="ghost" disabled={saving}
						onClick={() => { setDraft(null); setError(""); setQuery(""); }}>Cancel</Button>
				</div>
			</> : <Button type="button" className="min-h-11" variant="outline"
				onClick={() => setDraft(node.prerequisites)}>Edit prerequisites</Button>)}
		</section>
	);
}
