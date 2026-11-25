"use client";

/**
 * M3 Exam & Learning Goal Workspace (/exams/[id]).
 *
 * Calm tabs: Study Plan | Exam Preparation | Materials & Setup | Sessions | Practice Exams
 * Hybrid Roadmap defaults to Structured List on iPad (<1024px) and Visual Map on Desktop (>=1024px).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	ArchiveIcon,
	ArrowLeftIcon,
	FileTextIcon,
	ListIcon,
	MapIcon,
	PlusIcon,
	SparklesIcon,
	Trash2Icon,
} from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { useServerEvent, useServerResync } from "@/components/server-events";
import {
	buildCanonicalCompetencyMap,
	randomUuid,
	resolveCanonicalCompetencyId,
	type ChatListItem,
	type CompetencyDerivedState,
	type CompetencyRecord,
	type DueState,
	type EvidenceEntry,
	type GoalWithReadiness,
	type MasteryStatus,
	type MockExamSimulationSummary,
	type RoadmapNode,
	type Watchpoint,
} from "@/src/core";
import { RoadmapGraph, type RoadmapNodeDisplayMeta } from "./roadmap-graph";
import { RoadmapStructure } from "./roadmap-structure";
import { NodeInspector } from "./node-inspector";
import { ReadinessPanel } from "./readiness-panel";
import { ScopeArchitectPanel } from "./scope-architect-panel";
import { cn } from "@/lib/utils";

type WorkspaceTab = "plan" | "preparation" | "setup" | "sessions" | "practice-exams";

const STATUS_PRIORITY: Record<MasteryStatus, number> = {
	watchpoint: 0,
	untested: 1,
	with_hints: 2,
	provisional_independent: 3,
	consolidated: 4,
};

export function ExamWorkspace({
	initialData,
	initialCompetencies,
	initialCanonicalCompetencyIds = {},
	initialWatchpoints,
	initialEvidence = [],
	initialSimulations,
	initialSessions,
}: {
	initialData: GoalWithReadiness;
	initialCompetencies: Array<CompetencyRecord & { state: CompetencyDerivedState }>;
	initialCanonicalCompetencyIds?: Record<string, string>;
	initialWatchpoints: Watchpoint[];
	initialEvidence?: EvidenceEntry[];
	initialSimulations: MockExamSimulationSummary[];
	initialSessions: ChatListItem[];
}) {
	const router = useRouter();
	const [data, setData] = useState<GoalWithReadiness>(initialData);
	const [competencies, setCompetencies] = useState(initialCompetencies);
	const [canonicalCompetencyIds, setCanonicalCompetencyIds] = useState<Record<string, string>>(
		initialCanonicalCompetencyIds,
	);
	const [watchpoints, setWatchpoints] = useState(initialWatchpoints);
	const [evidence, setEvidence] = useState(initialEvidence);
	const [simulations, setSimulations] = useState(initialSimulations);
	const [tab, setTab] = useState<WorkspaceTab>(initialData.goal.nodes.length === 0 ? "setup" : "plan");
	const [roadmapMode, setRoadmapMode] = useState<"graph" | "structure">("structure");
	const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
	const [launchingNodeId, setLaunchingNodeId] = useState<string | null>(null);
	const [savingNode, setSavingNode] = useState(false);
	const [creatingSim, setCreatingSim] = useState(false);
	const [simDuration, setSimDuration] = useState<number | null>(45);
	const [simTaskCount, setSimTaskCount] = useState<number>(4);
	const [banner, setBanner] = useState<string | null>(null);
	const [newTopicTitle, setNewTopicTitle] = useState("");
	const [confirmGoalAction, setConfirmGoalAction] = useState<"archive" | "delete" | null>(null);
	const [confirmDeleteSimId, setConfirmDeleteSimId] = useState<string | null>(null);
	const [mutatingGoal, setMutatingGoal] = useState(false);

	// Honor deep links (?tab=practice-exams | ?tab=preparation | ?tab=setup | ?tab=sessions | legacy ?tab=mock-exams)
	useEffect(() => {
		if (typeof window === "undefined") return;
		const params = new URLSearchParams(window.location.search);
		const rawTab = params.get("tab");
		if (rawTab === "mock-exams" || rawTab === "practice-exams") setTab("practice-exams");
		else if (rawTab === "plan" || rawTab === "preparation" || rawTab === "setup" || rawTab === "sessions") {
			setTab(rawTab);
		}
		if (window.innerWidth >= 1024) {
			setRoadmapMode("graph");
		}
	}, []);

	const refresh = useCallback(async () => {
		const [gRes, mRes, sRes] = await Promise.all([
			fetch(`/api/goals/${encodeURIComponent(data.goal.id)}`, { cache: "no-store" }),
			fetch("/api/learner/memory", { cache: "no-store" }),
			fetch(`/api/exams/simulations?goalId=${encodeURIComponent(data.goal.id)}`, { cache: "no-store" }),
		]);
		if (gRes.ok) setData((await gRes.json()) as GoalWithReadiness);
		if (mRes.ok) {
			const mem = (await mRes.json()) as {
				competencies: Array<CompetencyRecord & { state: CompetencyDerivedState }>;
				canonicalCompetencyIds?: Record<string, string>;
				watchpoints: Watchpoint[];
				evidence?: EvidenceEntry[];
			};
			setCompetencies(mem.competencies);
			if (mem.canonicalCompetencyIds) setCanonicalCompetencyIds(mem.canonicalCompetencyIds);
			setWatchpoints(mem.watchpoints);
			if (Array.isArray(mem.evidence)) setEvidence(mem.evidence);
		}
		if (sRes.ok) {
			const sims = (await sRes.json()) as { simulations: MockExamSimulationSummary[] };
			setSimulations(sims.simulations);
		}
	}, [data.goal.id]);

	useServerEvent("goals-changed", () => void refresh());
	useServerEvent("learner-memory-changed", () => void refresh());
	useServerEvent("exam-sim-changed", () => void refresh());
	useServerResync(() => void refresh());

	const canonicalIdMap = useMemo(() => {
		const map = buildCanonicalCompetencyMap(competencies);
		for (const [src, dst] of Object.entries(canonicalCompetencyIds)) {
			map.set(src, dst);
		}
		return map;
	}, [competencies, canonicalCompetencyIds]);

	const metaByNodeId = useMemo(() => {
		const compMap = new Map(competencies.map((c) => [c.id, c]));
		const modMap = new Map(data.goal.modules.map((m) => [m.id, m.title]));
		const out = new Map<string, RoadmapNodeDisplayMeta>();
		for (const node of data.goal.nodes) {
			let worstStatus: MasteryStatus = "untested";
			let dueState: DueState = "none";
			const linked = node.competencyIds
				.map((id) => compMap.get(resolveCanonicalCompetencyId(id, canonicalIdMap)))
				.filter((c): c is CompetencyRecord & { state: CompetencyDerivedState } => Boolean(c));
			if (linked.length > 0) {
				worstStatus = linked[0]!.state.masteryStatus;
				for (const c of linked) {
					if (STATUS_PRIORITY[c.state.masteryStatus] < STATUS_PRIORITY[worstStatus]) {
						worstStatus = c.state.masteryStatus;
					}
					if (c.state.dueState === "blind_retest_due") dueState = "blind_retest_due";
					else if (c.state.dueState === "refresh_due" && dueState === "none") dueState = "refresh_due";
				}
			}
			out.set(node.id, {
				status: worstStatus,
				dueState,
				moduleTitle: modMap.get(node.moduleId),
			});
		}
		return out;
	}, [data.goal.nodes, data.goal.modules, competencies, canonicalIdMap]);

	const selectedNode = useMemo(
		() => data.goal.nodes.find((n) => n.id === selectedNodeId) ?? null,
		[data.goal.nodes, selectedNodeId],
	);

	async function launchSession(nodeId: string | undefined, mode: "teach" | "practice" | "blind_retest" | "contrast_drill") {
		setLaunchingNodeId(nodeId ?? "__next");
		setBanner(null);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(data.goal.id)}/sessions`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ ...(nodeId ? { nodeId } : {}), mode }),
			});
			const payload = (await res.json().catch(() => ({}))) as { chatId?: string; openingPrompt?: string; error?: string };
			if (!res.ok || !payload.chatId) {
				setBanner(payload.error ?? "Could not start session.");
				return;
			}
			stashOpeningPrompt(payload.chatId, payload.openingPrompt ?? "");
			router.push(`/chat/${payload.chatId}`);
		} finally {
			setLaunchingNodeId(null);
		}
	}

	async function saveNode(updated: RoadmapNode) {
		setSavingNode(true);
		try {
			const nextNodes = data.goal.nodes.map((n) => (n.id === updated.id ? updated : n));
			const res = await fetch(`/api/goals/${encodeURIComponent(data.goal.id)}`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ nodes: nextNodes }),
			});
			if (res.ok) setData((await res.json()) as GoalWithReadiness);
		} finally {
			setSavingNode(false);
		}
	}

	async function deleteNode(nodeId: string) {
		setSavingNode(true);
		try {
			const nextNodes = data.goal.nodes
				.filter((n) => n.id !== nodeId)
				.map((n) => ({ ...n, prerequisites: n.prerequisites.filter((p) => p !== nodeId) }));
			const res = await fetch(`/api/goals/${encodeURIComponent(data.goal.id)}`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ nodes: nextNodes }),
			});
			if (res.ok) {
				setData((await res.json()) as GoalWithReadiness);
				setSelectedNodeId(null);
			}
		} finally {
			setSavingNode(false);
		}
	}

	async function quickAddTopic(e: React.FormEvent) {
		e.preventDefault();
		if (!newTopicTitle.trim()) return;
		const moduleId = data.goal.modules[0]?.id ?? "core";
		const modules =
			data.goal.modules.length > 0
				? data.goal.modules
				: [{ id: "core", title: "Core Topics", order: 0 }];
		const added: RoadmapNode = {
			id: randomUuid(),
			moduleId,
			title: newTopicTitle.trim(),
			description: `Study and practice ${newTopicTitle.trim()}.`,
			operators: ["explain", "apply"],
			prerequisites: [],
			competencyIds: [],
			estimatedMinutes: 25,
		};
		const res = await fetch(`/api/goals/${encodeURIComponent(data.goal.id)}`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ modules, nodes: [...data.goal.nodes, added] }),
		});
		if (res.ok) {
			setData((await res.json()) as GoalWithReadiness);
			setNewTopicTitle("");
			setSelectedNodeId(added.id);
		}
	}

	async function createPracticeExam(templateOnly: boolean) {
		setCreatingSim(true);
		setBanner(null);
		try {
			const res = await fetch("/api/exams/simulations", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					goalId: data.goal.id,
					subject: data.goal.subject,
					sourceMode: "goal_scope",
					durationMinutes: simDuration,
					taskCount: simTaskCount,
					templateOnly,
				}),
			});
			const payload = (await res.json().catch(() => ({}))) as { simulation?: { id: string }; error?: string };
			if (!res.ok || !payload.simulation) {
				setBanner(
					payload.error ?? "Configure a model in Settings to generate a custom AI practice exam, or use Quick Template Exam.",
				);
				return;
			}
			router.push(`/exams/sim/${payload.simulation.id}`);
		} finally {
			setCreatingSim(false);
		}
	}

	async function handleGoalArchiveOrDelete(action: "archive" | "delete") {
		setMutatingGoal(true);
		setBanner(null);
		try {
			const res =
				action === "archive"
					? await fetch(`/api/goals/${encodeURIComponent(data.goal.id)}`, {
							method: "PUT",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ status: "archived" }),
						})
					: await fetch(`/api/goals/${encodeURIComponent(data.goal.id)}`, { method: "DELETE" });
			if (!res.ok) {
				setBanner(action === "archive" ? "Could not archive this goal." : "Could not delete this goal.");
				return;
			}
			router.push("/exams");
		} finally {
			setMutatingGoal(false);
			setConfirmGoalAction(null);
		}
	}

	async function handleDeleteSimulation(simId: string) {
		setBanner(null);
		const res = await fetch(`/api/exams/simulations/${encodeURIComponent(simId)}`, { method: "DELETE" });
		if (!res.ok) {
			setBanner("Could not delete practice exam.");
			return;
		}
		setSimulations((prev) => prev.filter((s) => s.id !== simId));
		setConfirmDeleteSimId(null);
	}

	return (
		<div className="flex h-dvh flex-col bg-background text-foreground">
			<TopBar>
				<Link
					href="/exams"
					aria-label="Back to Exams and Goals"
					className="flex size-10 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<ArrowLeftIcon className="size-4" />
				</Link>
				<h1 className="font-title text-2xl sm:text-3xl tracking-tight truncate">{data.goal.title}</h1>
				{data.readiness.daysRemaining !== null && (
					<span className="shrink-0 rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground max-sm:hidden">
						{data.readiness.daysRemaining === 0
							? "Exam today"
							: data.readiness.daysRemaining > 0
								? `${data.readiness.daysRemaining}d left`
								: `${Math.abs(data.readiness.daysRemaining)}d ago`}
					</span>
				)}
				<div className="flex-1" aria-hidden="true" />
				<div className="flex items-center gap-1.5">
					<Button
						type="button"
						size="xs"
						variant="outline"
						title="Archive goal"
						aria-label="Archive goal"
						onClick={() => setConfirmGoalAction("archive")}
						className="min-h-10 lg:min-h-0 [@media(pointer:coarse)]:min-h-11"
					>
						<ArchiveIcon className="size-3.5" />
						<span className="max-md:hidden">Archive</span>
					</Button>
					<Button
						type="button"
						size="xs"
						variant="outline"
						title="Delete goal"
						aria-label="Delete goal"
						onClick={() => setConfirmGoalAction("delete")}
						className="min-h-10 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 text-destructive"
					>
						<Trash2Icon className="size-3.5" />
					</Button>
					{data.goal.nodes.length > 0 && (
						<Button
							type="button"
							size="sm"
							disabled={launchingNodeId !== null}
							onClick={() => void launchSession(data.readiness.nextRecommendedNodeId ?? undefined, "teach")}
							className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11"
						>
							{launchingNodeId ? "Starting…" : "Study Next Topic"}
						</Button>
					)}
				</div>
			</TopBar>

			{/* Clean Workspace Sub-Tabs */}
			<div className="flex items-center gap-1 overflow-x-auto border-b border-border px-6 max-sm:px-3">
				{(
					[
						{ id: "plan", label: "Study Plan" },
						{ id: "preparation", label: "Exam Preparation" },
						{ id: "setup", label: "Materials & Setup" },
						{ id: "sessions", label: `Sessions (${initialSessions.length})` },
						{ id: "practice-exams", label: `Practice Exams (${simulations.length})` },
					] as const
				).map((t) => (
					<button
						key={t.id}
						type="button"
						onClick={() => setTab(t.id)}
						className={cn(
							"min-h-11 shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors",
							tab === t.id
								? "border-foreground text-foreground"
								: "border-transparent text-muted-foreground hover:text-foreground",
						)}
					>
						{t.label}
					</button>
				))}
			</div>

			<div className="relative flex min-h-0 flex-1">
				<main className="flex-1 overflow-y-auto px-6 py-5 max-sm:px-4">
					<div className="mx-auto max-w-5xl space-y-5">
						{banner && (
							<div role="status" className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-2.5 text-sm">
								<span>{banner}</span>
								<button type="button" onClick={() => setBanner(null)} className="text-xs text-muted-foreground hover:text-foreground">
									Dismiss
								</button>
							</div>
						)}

						{confirmGoalAction && (
							<div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm">
								<p className="text-foreground">
									{confirmGoalAction === "archive"
										? "Archive this exam/goal? Your study history stays safely saved in your Learning Profile."
										: "Delete this exam/goal permanently? Your recorded learning history stays in your Learning Profile."}
								</p>
								<div className="flex items-center gap-2">
									<Button
										type="button"
										size="xs"
										variant={confirmGoalAction === "delete" ? "destructive" : "default"}
										disabled={mutatingGoal}
										onClick={() => void handleGoalArchiveOrDelete(confirmGoalAction)}
									>
										{mutatingGoal
											? "Working…"
											: confirmGoalAction === "archive"
												? "Yes, Archive"
												: "Yes, Delete"}
									</Button>
									<Button type="button" size="xs" variant="outline" onClick={() => setConfirmGoalAction(null)}>
										Cancel
									</Button>
								</div>
							</div>
						)}

						{/* TAB 1: HYBRID STUDY PLAN */}
						{tab === "plan" && (
							<div className="space-y-4">
								{data.goal.nodes.length === 0 ? (
									<div className="rounded-xl border border-border/70 bg-card p-8 text-center space-y-3">
										<h2 className="text-base font-medium">No topics in this study plan yet</h2>
										<p className="mx-auto max-w-md text-sm text-muted-foreground">
											Upload your syllabus or add a list of topics in Materials &amp; Setup to build your interactive study plan.
										</p>
										<Button type="button" size="sm" onClick={() => setTab("setup")}>
											Create Study Plan
										</Button>
									</div>
								) : (
									<>
										<div className="flex flex-wrap items-center justify-between gap-3">
											<div className="inline-flex rounded-lg border border-border bg-card p-0.5">
												<button
													type="button"
													onClick={() => setRoadmapMode("graph")}
													className={cn(
														"min-h-10 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors",
														roadmapMode === "graph"
															? "bg-accent text-foreground"
															: "text-muted-foreground hover:text-foreground",
													)}
												>
													<MapIcon className="size-3.5" />
													<span>Visual Map</span>
												</button>
												<button
													type="button"
													onClick={() => setRoadmapMode("structure")}
													className={cn(
														"min-h-10 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors",
														roadmapMode === "structure"
															? "bg-accent text-foreground"
															: "text-muted-foreground hover:text-foreground",
													)}
												>
													<ListIcon className="size-3.5" />
													<span>Structured List</span>
												</button>
											</div>

											<form onSubmit={(e) => void quickAddTopic(e)} className="flex items-center gap-1.5">
												<input
													type="text"
													value={newTopicTitle}
													onChange={(e) => setNewTopicTitle(e.target.value)}
													placeholder="Add a topic…"
													aria-label="Add a topic"
													className="rounded-md border border-border bg-card px-2.5 py-1.5 text-xs text-foreground"
												/>
												<Button type="submit" size="xs" variant="outline" disabled={!newTopicTitle.trim()} className="gap-1">
													<PlusIcon className="size-3.5" />
													Add
												</Button>
											</form>
										</div>

										{roadmapMode === "graph" ? (
											<RoadmapGraph
												nodes={data.goal.nodes}
												modules={data.goal.modules}
												metaByNodeId={metaByNodeId}
												selectedNodeId={selectedNodeId}
												onSelectNode={(id) => setSelectedNodeId(id)}
											/>
										) : (
											<RoadmapStructure
												nodes={data.goal.nodes}
												modules={data.goal.modules}
												metaByNodeId={metaByNodeId}
												selectedNodeId={selectedNodeId}
												launchingNodeId={launchingNodeId}
												onSelectNode={(id) => setSelectedNodeId(id)}
												onLaunchNode={(id, mode) => void launchSession(id, mode)}
											/>
										)}
									</>
								)}
							</div>
						)}

						{/* TAB 2: EXAM PREPARATION */}
						{tab === "preparation" && (
							<ReadinessPanel
								goal={data.goal}
								readiness={data.readiness}
								nodes={data.goal.nodes}
								competencies={competencies}
								canonicalIdMap={canonicalIdMap}
								onJumpToNode={(id) => {
									setSelectedNodeId(id);
									setTab("plan");
								}}
							/>
						)}

						{/* TAB 3: MATERIALS & STUDY PLAN SETUP */}
						{tab === "setup" && (
							<ScopeArchitectPanel goal={data.goal} onUpdated={(next) => setData(next)} />
						)}

						{/* TAB 4: SESSIONS */}
						{tab === "sessions" && (
							<div className="space-y-4">
								<div className="flex flex-wrap items-center gap-2">
									<Button type="button" size="sm" onClick={() => void launchSession(undefined, "teach")}>
										New Teaching Session
									</Button>
									<Button type="button" size="sm" variant="outline" onClick={() => void launchSession(undefined, "practice")}>
										New Practice Session
									</Button>
								</div>
								{initialSessions.length === 0 ? (
									<p className="rounded-lg border border-border/60 bg-card p-6 text-center text-sm text-muted-foreground">
										No study sessions linked to this goal yet.
									</p>
								) : (
									<div className="space-y-2">
										{initialSessions.map((chat) => (
											<Link
												key={chat.id}
												href={`/chat/${chat.id}`}
												className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-card px-4 py-3 hover:border-border"
											>
												<span className="font-medium text-sm text-foreground">{chat.title}</span>
												<span className="text-xs text-muted-foreground">
													{chat.kind === "practice" ? "Practice" : "Teaching"} ·{" "}
													{new Date(chat.updatedAt).toLocaleDateString()}
												</span>
											</Link>
										))}
									</div>
								)}
							</div>
						)}

						{/* TAB 5: PRACTICE EXAMS */}
						{tab === "practice-exams" && (
							<div className="space-y-5">
								<div className="rounded-xl border border-border/70 bg-card p-5 space-y-4">
									<div>
										<h2 className="text-base font-medium">Start a Practice Exam</h2>
										<p className="text-xs text-muted-foreground">
											Test yourself with AI hints locked — type directly on screen or export a clean A4 PDF for GoodNotes on your iPad.
										</p>
									</div>
									<div className="flex flex-wrap items-center gap-4 text-xs">
										<label className="flex items-center gap-2">
											<span className="text-muted-foreground">Timer:</span>
											<select
												value={simDuration === null ? "untimed" : String(simDuration)}
												onChange={(e) =>
													setSimDuration(e.target.value === "untimed" ? null : Number(e.target.value))
												}
												className="rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
											>
												<option value="untimed">Untimed</option>
												<option value="30">30 minutes</option>
												<option value="45">45 minutes</option>
												<option value="60">60 minutes</option>
												<option value="90">90 minutes</option>
											</select>
										</label>
										<label className="flex items-center gap-2">
											<span className="text-muted-foreground">Tasks:</span>
											<select
												value={String(simTaskCount)}
												onChange={(e) => setSimTaskCount(Number(e.target.value))}
												className="rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
											>
												<option value="3">3 tasks</option>
												<option value="4">4 tasks</option>
												<option value="6">6 tasks</option>
												<option value="8">8 tasks</option>
											</select>
										</label>
									</div>
									<div className="flex flex-wrap gap-2">
										<Button
											type="button"
											size="sm"
											disabled={creatingSim}
											onClick={() => void createPracticeExam(false)}
											className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
										>
											<SparklesIcon className="size-3.5" />
											<span>{creatingSim ? "Generating…" : "Generate Practice Exam with AI"}</span>
										</Button>
										<Button
											type="button"
											size="sm"
											variant="outline"
											disabled={creatingSim}
											onClick={() => void createPracticeExam(true)}
											className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
										>
											<FileTextIcon className="size-3.5" />
											<span>Quick Template Exam</span>
										</Button>
									</div>
								</div>

								{simulations.length > 0 && (
									<div className="space-y-2.5">
										{simulations.map((sim) => (
											<div
												key={sim.id}
												className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-card px-4 py-3 hover:border-border"
											>
												<Link href={`/exams/sim/${sim.id}`} className="min-w-0 flex-1">
													<p className="font-medium text-sm text-foreground hover:underline">{sim.title}</p>
													<p className="text-xs text-muted-foreground">
														{sim.taskCount} tasks · {sim.totalPoints} pts ·{" "}
														{new Date(sim.createdAt).toLocaleDateString()}
													</p>
												</Link>
												<div className="flex items-center gap-2 text-xs">
													<span className="rounded-full border border-border px-2.5 py-0.5 text-muted-foreground">
														{sim.status === "graded" && sim.scoreRatio !== null
															? `Graded · ${Math.round(sim.scoreRatio * 100)}%`
															: sim.status === "in_progress"
																? "In Progress"
																: sim.status}
													</span>
													{sim.committedToMemory && (
														<span className="text-xs text-muted-foreground">Saved to Profile</span>
													)}
													{confirmDeleteSimId === sim.id ? (
														<span className="inline-flex items-center gap-1">
															<Button
																type="button"
																size="xs"
																variant="destructive"
																onClick={() => void handleDeleteSimulation(sim.id)}
															>
																Delete
															</Button>
															<Button
																type="button"
																size="xs"
																variant="outline"
																onClick={() => setConfirmDeleteSimId(null)}
															>
																Cancel
															</Button>
														</span>
													) : (
														<button
															type="button"
															aria-label={`Delete ${sim.title}`}
															onClick={() => setConfirmDeleteSimId(sim.id)}
															className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-destructive"
														>
															<Trash2Icon className="size-3.5" />
														</button>
													)}
												</div>
											</div>
										))}
									</div>
								)}
							</div>
						)}
					</div>
				</main>

				{tab === "plan" && selectedNode && (
					<NodeInspector
						node={selectedNode}
						allNodes={data.goal.nodes}
						modules={data.goal.modules}
						meta={metaByNodeId.get(selectedNode.id)}
						competencies={competencies}
						canonicalIdMap={canonicalIdMap}
						watchpoints={watchpoints}
						evidence={evidence}
						launching={launchingNodeId !== null}
						saving={savingNode}
						onClose={() => setSelectedNodeId(null)}
						onLaunch={(mode) => void launchSession(selectedNode.id, mode)}
						onSaveNode={saveNode}
						onDeleteNode={deleteNode}
					/>
				)}
			</div>
		</div>
	);
}
