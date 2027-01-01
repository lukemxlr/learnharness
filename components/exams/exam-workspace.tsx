"use client";

import { DailyGoal } from "@/components/dashboard/daily-goal";

/**
 * M3 Exam & Learning Goal Workspace (/exams/[id]).
 *
 * Calm tabs: Study Plan | Exam Preparation | Study Plan Coach | Sessions | Practice Exams
 * - Archive & Delete moved out of the TopBar into a safe `...` menu so the full exam title
 *   stays crisp and unclipped on iPad Portrait & Split View.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { focusKeyboardVisible } from "@/components/focus-visible";
import { useRouter } from "next/navigation";
import {
	ArchiveIcon,
	ArchiveRestoreIcon,
	ArrowLeftIcon,
	FileTextIcon,
	ListIcon,
	MapIcon,
	MoreHorizontalIcon,
	PlayIcon,
	PlusIcon,
	SparklesIcon,
	Trash2Icon,
} from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { useSidebar } from "@/components/sidebar";
import { Button } from "@/components/ui/button";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { formatDaysCountdown, formatShortDate } from "@/components/ui/study-format";
import {
	buildCanonicalCompetencyMap,
	DUE_STATE_LABELS,
	MASTERY_STATUS_LABELS,
	nodeMasteryStatus,
	randomUuid,
	type ChatListItem,
	type CompetencyDerivedState,
	type CompetencyRecord,
	topicDueState,
	type EvidenceEntry,
	type GoalWithReadiness,
	type MockExamSimulationSummary,
	type RoadmapNode,
	type Watchpoint,
} from "@/src/core";
import { ChapterOrder } from "./chapter-order";
import { RoadmapGraph, type RoadmapNodeDisplayMeta } from "./roadmap-graph";
import { needsReview, recommendedActionForTopic, RoadmapStructure, type TopicLaunchMode } from "./roadmap-structure";
import { NodeInspector } from "./node-inspector";
import { ReadinessPanel } from "./readiness-panel";
import { GoalSourceRules } from "./goal-source-rules";
import { SelectedPassages } from "./selected-passages";
import { PlanCoach } from "./plan-coach";
import { ScopeArchitectPanel } from "./scope-architect-panel";
import { GoalContentLinks } from "./goal-content-links";
import { GoalAdoptedProfilePanel } from "./goal-adopted-profile";
import { PracticeExamActions } from "./practice-exam-actions";
import { ExamMaterialPicker } from "@/components/library/exam-material-picker";
import { FeatureHint } from "@/components/onboarding/onboarding-guide";
import type { LibraryRef } from "@/src/core";
import type { AttachmentRef } from "@/src/core";
import { cn } from "@/lib/utils";

type WorkspaceTab = "plan" | "preparation" | "setup" | "sessions" | "practice-exams" | "content";

export function ExamWorkspace({
	initialData,
	initialTopicId,
	initialCompetencies,
	initialCanonicalCompetencyIds = {},
	initialWatchpoints,
	initialEvidence = [],
	initialSimulations,
	initialSessions,
}: {
	initialData: GoalWithReadiness;
	initialTopicId?: string;
	initialCompetencies: Array<CompetencyRecord & { state: CompetencyDerivedState }>;
	initialCanonicalCompetencyIds?: Record<string, string>;
	initialWatchpoints: Watchpoint[];
	initialEvidence?: EvidenceEntry[];
	initialSimulations: MockExamSimulationSummary[];
	initialSessions: ChatListItem[];
}) {
	const router = useRouter();
	const { setFocusMode } = useSidebar();
	const [data, setData] = useState<GoalWithReadiness>(initialData);
	const archived = data.goal.status === "archived";
	const [competencies, setCompetencies] = useState(initialCompetencies);
	const [canonicalCompetencyIds, setCanonicalCompetencyIds] = useState<Record<string, string>>(
		initialCanonicalCompetencyIds,
	);
	const [watchpoints, setWatchpoints] = useState(initialWatchpoints);
	const [evidence, setEvidence] = useState(initialEvidence);
	const [simulations, setSimulations] = useState(initialSimulations);
	const [sessions, setSessions] = useState(initialSessions);
	const [requestedTab, setTab] = useState<WorkspaceTab>(initialData.goal.status !== "archived" && initialData.goal.nodes.length === 0 ? "setup" : "plan");
	const tab = archived && requestedTab === "setup" ? "plan" : requestedTab;
	const [coachOpened, setCoachOpened] = useState(initialData.goal.nodes.length === 0);
	const [roadmapMode, setRoadmapMode] = useState<"graph" | "structure">("structure");
	const [mapExpanded, setMapExpanded] = useState(false);
	const [addTopicOpen, setAddTopicOpen] = useState(false);
	const [selectedNodeId, setSelectedNodeId] = useState<string | null>(initialTopicId ?? null);
	const [launchingNodeId, setLaunchingNodeId] = useState<string | null>(null);
	const [savingNode, setSavingNode] = useState(false);
	const [creatingSim, setCreatingSim] = useState(false);
	const [simDuration, setSimDuration] = useState<number | null>(45);
	const [defaultTimerIsUntimed, setDefaultTimerIsUntimed] = useState(false);
	const [simTaskCount, setSimTaskCount] = useState<number>(4);
	const [libraryRefs, setLibraryRefs] = useState<LibraryRef[]>([]);
	const [sourceAttachments, setSourceAttachments] = useState<AttachmentRef[]>([]);
	const [uploadingMaterials, setUploadingMaterials] = useState(false);
	const [banner, setBanner] = useState<string | null>(null);
	const [bannerRetry, setBannerRetry] = useState<(() => void) | null>(null);
	const [addingTopic, setAddingTopic] = useState(false);
	const [newTopicTitle, setNewTopicTitle] = useState("");
	const [newTopicModuleId, setNewTopicModuleId] = useState<string>(initialData.goal.modules[0]?.id ?? "");
	const [goalMenuOpen, setGoalMenuOpen] = useState(false);
	const [confirmGoalAction, setConfirmGoalAction] = useState<"archive" | "delete" | null>(null);
	const [mutatingGoal, setMutatingGoal] = useState(false);

	const planRoot = useRef<HTMLDivElement>(null);
	const topicOpener = useRef<HTMLElement | null>(null);
	const layers = useOptionalInteractionLayers();
	const handleCloseInspector = useCallback(() => {
		setSelectedNodeId(null);
		focusKeyboardVisible(topicOpener.current, true);
		topicOpener.current = null;
	}, []);

	// Native Tab is suppressed by the host. Keep this traversal local to the list
	// and let the drawer, menus, dialogs and other workspace tabs own their keys.
	useEffect(() => {
		if (tab !== "plan" || roadmapMode !== "structure" || goalMenuOpen) return;
		const root = planRoot.current;
		if (!root) return;
		const onTab = (event: KeyboardEvent) => {
			if (event.key !== "Tab" || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
			const active = document.activeElement;
			if (!active || (!root.contains(active) && active !== document.body &&
				!active.matches('aside.study-sidebar button[aria-label="Close sidebar"]'))) return;
			const sheet = root.querySelector<HTMLElement>('aside[aria-modal="true"]');
			const scope = sheet ?? root;
			if (!isInteractionScopeEligible(scope, layers)) return;
			const controls = Array.from(scope.querySelectorAll<HTMLElement>(
				'a[href],button,input,textarea,select,summary,[tabindex]',
			)).filter(el => el.tabIndex >= 0 && !el.matches(":disabled") &&
				!el.closest('[inert],[aria-hidden="true"]') && el.getClientRects().length && getComputedStyle(el).visibility === "visible");
			if (!controls.length) return;
			const index = controls.findIndex(el => el === active);
			const next = event.shiftKey ? (index <= 0 ? controls.length - 1 : index - 1) : (index + 1) % controls.length;
			event.preventDefault();
			event.stopPropagation();
			const target = controls[next]!;
			if (focusKeyboardVisible(target, true)) target.scrollIntoView({ block: "nearest", inline: "nearest" });
		};
		document.addEventListener("keydown", onTab);
		return () => document.removeEventListener("keydown", onTab);
	}, [tab, roadmapMode, goalMenuOpen, layers]);

	const selectTab = useCallback((nextTab: WorkspaceTab) => {
		setTab(nextTab);
		if (nextTab === "setup") setCoachOpened(true);
		if (nextTab !== "plan") setMapExpanded(false);
		if (typeof window !== "undefined") {
			const url = new URL(window.location.href);
			url.searchParams.set("tab", nextTab);
			window.history.replaceState(null, "", url.pathname + url.search);
		}
	}, []);

	// Release sidebar focus mode when leaving Full Width Visual Map or unmounting
	useEffect(() => {
		setFocusMode(mapExpanded && tab === "plan" && roadmapMode === "graph");
		return () => setFocusMode(false);
	}, [mapExpanded, tab, roadmapMode, setFocusMode]);

	// Honor Study & Reviews default Practice Exam timer setting (e.g. Untimed)
	useEffect(() => {
		let alive = true;
		fetch("/api/settings")
			.then((r) => (r.ok ? (r.json() as Promise<{ settings?: { learner?: { defaultExamTimerVisibility?: string } } | null }>) : null))
			.then((body) => {
				if (!alive) return;
				if (body?.settings?.learner?.defaultExamTimerVisibility === "untimed") {
					setSimDuration(null);
					setDefaultTimerIsUntimed(true);
				}
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, []);

	// Dismiss Exam "..." options menu on outside tap/click or Escape
	useEffect(() => {
		if (!goalMenuOpen) return;
		const onPointerDown = (e: PointerEvent) => {
			const el = e.target as HTMLElement | null;
			if (el?.closest("[data-goal-options-menu]")) return;
			setGoalMenuOpen(false);
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") setGoalMenuOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [goalMenuOpen]);

	// Honor deep links (?tab=practice-exams | ?tab=preparation | ?tab=setup | ?tab=sessions | ?tab=content | legacy ?tab=mock-exams)
	useEffect(() => {
		if (typeof window === "undefined") return;
		const params = new URLSearchParams(window.location.search);
		const rawTab = params.get("tab");
		if (rawTab === "mock-exams" || rawTab === "practice-exams") setTab("practice-exams");
		else if (rawTab === "plan" || rawTab === "preparation" || rawTab === "setup" || rawTab === "sessions" || rawTab === "content") {
			setTab(rawTab);
			if (rawTab === "setup") setCoachOpened(true);
		}
	}, []);

	const refreshId = useRef(0);
	const refresh = useCallback(async () => {
		const id = ++refreshId.current;
		try {
			const [gRes, mRes, sRes, chatsRes] = await Promise.all([
				fetch(`/api/goals/${encodeURIComponent(data.goal.id)}`, { cache: "no-store" }),
				fetch("/api/learner/memory", { cache: "no-store" }),
				fetch(`/api/exams/simulations?goalId=${encodeURIComponent(data.goal.id)}`, { cache: "no-store" }),
				fetch(`/api/chats?goalId=${encodeURIComponent(data.goal.id)}`, { cache: "no-store" }),
			]);
			const [goal, memory, sims, chats] = await Promise.all(
				[gRes, mRes, sRes, chatsRes].map(res => res.ok ? res.json() : null),
			);
			if (id !== refreshId.current) return;
			if (goal && memory) {
				setData(goal);
				setCompetencies(memory.competencies);
				setCanonicalCompetencyIds(memory.canonicalCompetencyIds ?? {});
				setWatchpoints(memory.watchpoints);
				setEvidence(memory.evidence ?? []);
			}
			if (sims) setSimulations(sims.simulations);
			if (chats) setSessions(chats.chats);
		} catch {
			// Keep last loaded workspace state if a background refresh fails transiently
		}
	}, [data.goal.id]);

	useServerEvent("goals-changed", () => void refresh());
	useServerEvent("learner-memory-changed", () => void refresh());
	useServerEvent("exam-sim-changed", () => void refresh());
	useServerEvent("chats-changed", () => void refresh());
	useServerResync(() => void refresh());

	// History navigation can restore an older server snapshot after starting a lesson.
	useEffect(() => {
		void refresh();
		const onPageShow = (event: PageTransitionEvent) => {
			if (event.persisted) void refresh();
		};
		window.addEventListener("pageshow", onPageShow);
		return () => window.removeEventListener("pageshow", onPageShow);
	}, [refresh]);

	const canonicalIdMap = useMemo(() => {
		const map = buildCanonicalCompetencyMap(competencies);
		for (const [src, dst] of Object.entries(canonicalCompetencyIds)) {
			map.set(src, dst);
		}
		return map;
	}, [competencies, canonicalCompetencyIds]);

	const metaByNodeId = useMemo(() => {
		const stateByCompId = new Map(competencies.map((c) => [c.id, c.state]));
		const modMap = new Map(data.goal.modules.map((m) => [m.id, m.title]));
		const out = new Map<string, RoadmapNodeDisplayMeta>();
		for (const node of data.goal.nodes) {
			const agg = nodeMasteryStatus(node, stateByCompId, canonicalIdMap);
			out.set(node.id, {
				status: agg.status,
				dueState: topicDueState(agg),
				moduleTitle: modMap.get(node.moduleId),
			});
		}
		return out;
	}, [data.goal.nodes, data.goal.modules, competencies, canonicalIdMap]);

	const selectedNode = useMemo(
		() => data.goal.nodes.find((n) => n.id === selectedNodeId) ?? null,
		[data.goal.nodes, selectedNodeId],
	);

	async function launchSession(nodeId: string | undefined, mode: TopicLaunchMode, opts?: { fresh?: boolean; openingPrompt?: string; priorKnowledgeCheck?: boolean }) {
		setLaunchingNodeId(nodeId ?? "__next");
		setBanner(null);
		setBannerRetry(null);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(data.goal.id)}/sessions`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ ...(nodeId ? { nodeId } : {}), mode, fresh: opts?.fresh, openingPrompt: opts?.openingPrompt, priorKnowledgeCheck: opts?.priorKnowledgeCheck }),
			});
			const payload = (await res.json().catch(() => ({}))) as { chatId?: string; openingPrompt?: string; resumed?: boolean; error?: string };
			if (!res.ok || !payload.chatId) {
				setBanner(payload.error ?? "Could not start study session. Check your AI provider in Settings or retry.");
				setBannerRetry(() => () => void launchSession(nodeId, mode, opts));
				return;
			}
			if (payload.openingPrompt) stashOpeningPrompt(payload.chatId, payload.openingPrompt, payload.resumed);
			router.push(`/chat/${payload.chatId}`);
		} catch {
			setBanner("Network error while starting study session. Please try again.");
			setBannerRetry(() => () => void launchSession(nodeId, mode, opts));
		} finally {
			setLaunchingNodeId(null);
		}
	}

	async function savePlan(patch: Partial<Pick<GoalWithReadiness["goal"], "modules" | "nodes">>) {
		if (archived || savingNode || addingTopic) return;
		setSavingNode(true);
		setBanner(null);
		setBannerRetry(null);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(data.goal.id)}`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(patch),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				setBanner(err.error ?? "Could not save your plan. Please try again.");
				setBannerRetry(() => () => void savePlan(patch));
				return;
			}
			setData(await res.json());
			setBanner("Study plan saved.");
		} catch {
			setBanner("Could not save your plan. Check your connection and try again.");
			setBannerRetry(() => () => void savePlan(patch));
		} finally {
			setSavingNode(false);
		}
	}

	function saveNode(updated: RoadmapNode) {
		return savePlan({ nodes: data.goal.nodes.map(n => n.id === updated.id ? updated : n) });
	}

	async function deleteNode(nodeId: string) {
		const target = data.goal.nodes.find((n) => n.id === nodeId);
		setSavingNode(true);
		setBanner(null);
		setBannerRetry(null);
		try {
			const nextNodes = data.goal.nodes
				.filter((n) => n.id !== nodeId)
				.map((n) => ({ ...n, prerequisites: n.prerequisites.filter((p) => p !== nodeId) }));
			const res = await fetch(`/api/goals/${encodeURIComponent(data.goal.id)}`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ nodes: nextNodes }),
			});
			if (!res.ok) {
				const err = (await res.json().catch(() => ({}))) as { error?: string };
				setBanner(err.error ?? `Could not remove "${target?.title ?? "topic"}".`);
				setBannerRetry(() => () => void deleteNode(nodeId));
				return;
			}
			setData((await res.json()) as GoalWithReadiness);
			setSelectedNodeId(null);
			setBanner(`Removed "${target?.title ?? "topic"}" from this study plan.`);
		} catch {
			setBanner(`Network error while removing "${target?.title ?? "topic"}". Please try again.`);
			setBannerRetry(() => () => void deleteNode(nodeId));
		} finally {
			setSavingNode(false);
		}
	}

	async function quickAddTopic(e?: React.FormEvent, explicitTitle?: string, explicitModuleId?: string) {
		e?.preventDefault();
		const titleToAdd = (explicitTitle ?? newTopicTitle).trim();
		if (!titleToAdd) return;
		const chosenMod = explicitModuleId ?? newTopicModuleId;
		setAddingTopic(true);
		setBanner(null);
		setBannerRetry(null);
		try {
			const moduleId =
				(chosenMod && data.goal.modules.some((m) => m.id === chosenMod)
					? chosenMod
					: data.goal.modules[0]?.id) ?? "core";
			const modules =
				data.goal.modules.length > 0
					? data.goal.modules
					: [{ id: "core", title: "Core Topics", order: 0 }];
			const added: RoadmapNode = {
				id: randomUuid(),
				moduleId,
				title: titleToAdd,
				description: `Study and practice ${titleToAdd}.`,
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
			if (!res.ok) {
				const err = (await res.json().catch(() => ({}))) as { error?: string };
				setBanner(err.error ?? `Could not add "${titleToAdd}". Your input is still here.`);
				setBannerRetry(() => () => void quickAddTopic(undefined, titleToAdd, chosenMod));
				return;
			}
			setData((await res.json()) as GoalWithReadiness);
			setNewTopicTitle("");
			setAddTopicOpen(false);
			setSelectedNodeId(added.id);
		} catch {
			setBanner(`Network error while adding "${titleToAdd}". Please try again.`);
			setBannerRetry(() => () => void quickAddTopic(undefined, titleToAdd, chosenMod));
		} finally {
			setAddingTopic(false);
		}
	}

	async function createPracticeExam(templateOnly: boolean) {
		setCreatingSim(true);
		setBanner(null);
		setBannerRetry(null);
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
					...(!templateOnly ? { sourceLibraryRefs: libraryRefs, sourceAttachmentIds: sourceAttachments.map((file) => file.id) } : {}),
					templateOnly,
				}),
			});
			const payload = (await res.json().catch(() => ({}))) as { simulation?: { id: string }; error?: string };
			if (!res.ok || !payload.simulation) {
				setBanner(
					payload.error ?? "Connect an AI model in Settings to generate a custom practice exam, or try Instant Starter Exam.",
				);
				setBannerRetry(() => () => void createPracticeExam(templateOnly));
				return;
			}
			router.push(`/exams/sim/${payload.simulation.id}`);
		} catch {
			setBanner("Network error while creating practice exam. Please try again.");
			setBannerRetry(() => () => void createPracticeExam(templateOnly));
		} finally {
			setCreatingSim(false);
		}
	}

	async function handleRestoreGoal() {
		setMutatingGoal(true);
		setBanner(null);
		setBannerRetry(null);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(data.goal.id)}`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ status: "active" }),
			});
			if (!res.ok) {
				setBanner("Could not restore this goal.");
				setBannerRetry(() => () => void handleRestoreGoal());
				return;
			}
			const updated = (await res.json().catch(() => null)) as GoalWithReadiness | null;
			if (updated) setData(updated);
			else setData((prev) => ({ ...prev, goal: { ...prev.goal, status: "active" } }));
			setBanner("Plan restored to active Exams & Goals.");
		} catch {
			setBanner("Network error while restoring this goal. Please try again.");
			setBannerRetry(() => () => void handleRestoreGoal());
		} finally {
			setMutatingGoal(false);
		}
	}

	async function handleGoalArchiveOrDelete(action: "archive" | "delete") {
		setMutatingGoal(true);
		setBanner(null);
		setBannerRetry(null);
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
				setBannerRetry(() => () => void handleGoalArchiveOrDelete(action));
				return;
			}
			router.push("/exams");
		} catch {
			setBanner(`Network error while trying to ${action} this goal. Please try again.`);
			setBannerRetry(() => () => void handleGoalArchiveOrDelete(action));
		} finally {
			setMutatingGoal(false);
			setConfirmGoalAction(null);
		}
	}

	async function handleDeleteSimulation(simId: string) {
		setBanner(null);
		setBannerRetry(null);
		try {
			const res = await fetch(
				`/api/exams/simulations/${encodeURIComponent(simId)}?goalId=${encodeURIComponent(data.goal.id)}`,
				{ method: "DELETE" },
			);
			if (!res.ok) {
				setBanner("Could not delete practice exam.");
				setBannerRetry(() => () => void handleDeleteSimulation(simId));
				return;
			}
			setSimulations((prev) => prev.filter((s) => s.id !== simId));
		} catch {
			setBanner("Network error while deleting practice exam. Please try again.");
			setBannerRetry(() => () => void handleDeleteSimulation(simId));
		}
	}

	async function handleUnlinkSimulation(simId: string) {
		setBanner(null);
		setBannerRetry(null);
		try {
			const res = await fetch(
				`/api/goals/${encodeURIComponent(data.goal.id)}/links?kind=exercise&id=${encodeURIComponent(simId)}`,
				{ method: "DELETE" },
			);
			if (!res.ok) {
				setBanner("Could not unlink practice exam.");
				setBannerRetry(() => () => void handleUnlinkSimulation(simId));
				return;
			}
			setSimulations((prev) => prev.filter((s) => s.id !== simId));
			setData((prev) => ({
				...prev,
				goal: {
					...prev.goal,
					linkedExamSimIds: (prev.goal.linkedExamSimIds ?? []).filter((id) => id !== simId),
				},
			}));
		} catch {
			setBanner("Network error while unlinking practice exam. Please try again.");
			setBannerRetry(() => () => void handleUnlinkSimulation(simId));
		}
	}

	const recommendedNodeId = data.readiness.nextRecommendedNodeId;
	const nextRecommendedMeta = recommendedNodeId ? metaByNodeId.get(recommendedNodeId) : undefined;
	const nextRecommendedAction = recommendedNodeId && nextRecommendedMeta
		? recommendedActionForTopic(
			nextRecommendedMeta.status,
			nextRecommendedMeta.dueState,
			data.resumableTopicIds?.includes(recommendedNodeId),
		)
		: { mode: "teach" as TopicLaunchMode, label: "Learn Topic" };
	const reviewTopics = data.goal.nodes.filter(node => needsReview(metaByNodeId.get(node.id)));
	const readyForExam = !reviewTopics.some(node => !node.optional) && data.goal.nodes.every(node => metaByNodeId.get(node.id)?.status === "consolidated");
	const reviewKey = "study-plan:" + data.goal.id + ":review";
	const restoreReview = useCallback((element: HTMLDetailsElement | null) => {
		if (!element) return;
		try {
			const stored = sessionStorage.getItem(reviewKey);
			if (stored !== null) element.open = stored === "true";
		} catch { /* Storage is optional in private windows. */ }
	}, [reviewKey]);
	const nextRecommendedMode: TopicLaunchMode = nextRecommendedAction.mode;
	const nextRecommendedNode = data.readiness.nextRecommendedNodeId
		? data.goal.nodes.find((n) => n.id === data.readiness.nextRecommendedNodeId)
		: null;

	return (
		<div ref={planRoot} data-plan-list={tab === "plan" && roadmapMode === "structure" ? "" : undefined}
			className="flex h-dvh flex-col bg-background text-foreground font-sans">
			<TopBar>
				<Link
					prefetch={false}
					href="/exams"
					aria-label="Back to Exams and Goals"
					className="flex size-10 [@media(pointer:coarse)]:size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<ArrowLeftIcon className="size-4" />
				</Link>
				<h1 className="font-title text-xl sm:text-2xl lg:text-3xl tracking-tight truncate">
					{data.goal.title}
				</h1>
				{data.readiness.daysRemaining !== null && (
					<span className="shrink-0 rounded-full border border-border/70 bg-card px-2.5 py-0.5 text-xs font-medium text-muted-foreground max-md:hidden">
						{formatDaysCountdown(data.readiness.daysRemaining)}
					</span>
				)}
				<div className="flex-1" aria-hidden="true" />
				<div className="relative flex shrink-0 items-center gap-1.5">
					{!archived && data.goal.nodes.length > 0 && tab !== "plan" && tab !== "preparation" && tab !== "setup" && (
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={launchingNodeId !== null}
							onClick={() => void launchSession(data.readiness.nextRecommendedNodeId ?? undefined, nextRecommendedMode)}
							className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5"
						>
							<PlayIcon className="size-3.5 shrink-0" />
							<span className="max-sm:hidden">
								{nextRecommendedNode
									? `${nextRecommendedAction.label}: ${nextRecommendedNode.title}`
									: nextRecommendedAction.label}
							</span>
							<span className="sm:hidden">Study</span>
						</Button>
					)}
					<button
						type="button"
						data-goal-options-menu
						aria-label="Exam options"
						aria-expanded={goalMenuOpen}
						onClick={() => setGoalMenuOpen((v) => !v)}
						className="flex size-10 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-lg border border-border/70 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<MoreHorizontalIcon className="size-4" />
					</button>
					{goalMenuOpen && (
						<div
							data-goal-options-menu
							className="absolute right-0 top-12 z-30 w-44 rounded-xl border border-border bg-popover p-1.5 shadow-xl space-y-0.5 text-xs"
						>
							{data.goal.status === "archived" ? (
								<button
									type="button"
									disabled={mutatingGoal}
									onClick={() => {
										setGoalMenuOpen(false);
										void handleRestoreGoal();
									}}
									className="flex min-h-9 [@media(pointer:coarse)]:min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground hover:bg-accent disabled:opacity-50"
								>
									<ArchiveRestoreIcon className="size-3.5" />
									<span>{mutatingGoal ? "Restoring…" : "Restore plan"}</span>
								</button>
							) : (
								<button
									type="button"
									onClick={() => {
										setGoalMenuOpen(false);
										setConfirmGoalAction("archive");
									}}
									className="flex min-h-9 [@media(pointer:coarse)]:min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground hover:bg-accent"
								>
									<ArchiveIcon className="size-3.5" />
									<span>Archive plan</span>
								</button>
							)}
							{!archived && <button
								type="button"
								onClick={() => {
									setGoalMenuOpen(false);
									setConfirmGoalAction("delete");
								}}
								className="flex min-h-9 [@media(pointer:coarse)]:min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-destructive hover:bg-accent"
							>
								<Trash2Icon className="size-3.5" />
								<span>Delete plan…</span>
							</button>}
						</div>
					)}
				</div>
			</TopBar>

			{/* Clean Workspace Sub-Tabs (full ARIA tablist with keyboard navigation) */}
			{(() => {
				const workspaceTabs = [
					{ id: "plan" as const, label: "Study Plan" },
					{ id: "preparation" as const, label: "Readiness & Gaps" },
					{ id: "setup" as const, label: "Study Plan Coach" },
					{ id: "sessions" as const, label: `Sessions (${sessions.length})` },
					{ id: "practice-exams" as const, label: `Practice Exams (${simulations.length})` },
					{ id: "content" as const, label: "Linked content" },
				].filter(item => !archived || item.id !== "setup");
				return (
					<div
						role="tablist"
						aria-label="Exam workspace sections"
						className="flex items-center gap-1 overflow-x-auto border-b border-border/70 px-5 sm:px-6"
					>
						{workspaceTabs.map((t, idx) => {
							const active = tab === t.id;
							return (
								<button
									key={t.id}
									id={`workspace-tab-${t.id}`}
									type="button"
									role="tab"
									aria-selected={active}
									aria-controls="workspace-tabpanel"
									tabIndex={active ? 0 : -1}
									onClick={() => selectTab(t.id)}
									onKeyDown={(e) => {
										let nextIdx = -1;
										if (e.key === "ArrowRight") nextIdx = (idx + 1) % workspaceTabs.length;
										else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + workspaceTabs.length) % workspaceTabs.length;
										else if (e.key === "Home") nextIdx = 0;
										else if (e.key === "End") nextIdx = workspaceTabs.length - 1;
										if (nextIdx >= 0) {
											e.preventDefault();
											const nextTab = workspaceTabs[nextIdx]!;
											selectTab(nextTab.id);
											document.getElementById(`workspace-tab-${nextTab.id}`)?.focus();
										}
									}}
									className={cn(
										"min-h-11 shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors",
										active
											? "border-foreground text-foreground"
											: "border-transparent text-muted-foreground hover:text-foreground",
									)}
								>
									{t.label}
								</button>
							);
						})}
					</div>
				);
			})()}

			<div className="relative flex min-h-0 flex-1">
				<main
					id="workspace-tabpanel"
					role="tabpanel"
					aria-labelledby={`workspace-tab-${tab}`}
					className={cn(
						"flex-1 min-h-0",
						tab === "setup" ? "flex flex-col overflow-hidden" : "overflow-y-auto px-5 py-5 sm:px-6",
					)}
				>
					<div
						className={cn(
							tab === "setup"
								? "flex flex-1 min-h-0 flex-col"
								: cn("mx-auto space-y-5", mapExpanded && roadmapMode === "graph" && tab === "plan" ? "max-w-none" : "max-w-5xl"),
						)}
					>
						{data.goal.status === "archived" && (
							<div
								role="status"
								data-testid="workspace-archived-banner"
								className={cn(
									"flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm text-foreground",
									tab === "setup" && "mx-5 mt-3 shrink-0",
								)}
							>
								<span>
									This plan is archived. All topics, study progress, and linked sessions are preserved.
								</span>
								<Button
									type="button"
									size="xs"
									variant="outline"
									disabled={mutatingGoal}
									onClick={() => void handleRestoreGoal()}
									className="gap-1.5"
								>
									<ArchiveRestoreIcon className="size-3.5" />
									<span>{mutatingGoal ? "Restoring…" : "Restore plan"}</span>
								</Button>
							</div>
						)}

						{banner && (
							<div
								role={bannerRetry ? "alert" : "status"}
								className={cn(
									"flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-2.5 text-sm",
									tab === "setup" && "mx-5 mt-3 shrink-0",
									bannerRetry ? "border-destructive/40 text-destructive" : "border-border text-foreground",
								)}
							>
								<span>{banner}</span>
								<div className="flex items-center gap-2">
									{bannerRetry && (
										<Button type="button" size="xs" variant="outline" onClick={bannerRetry}>
											Retry
										</Button>
									)}
									<button
										type="button"
										onClick={() => {
											setBanner(null);
											setBannerRetry(null);
										}}
										className="text-xs text-muted-foreground hover:text-foreground"
									>
										Dismiss
									</button>
								</div>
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

						{!archived && data.goal.adoptedProfile && (
							<GoalAdoptedProfilePanel
								goalId={data.goal.id}
								profile={data.goal.adoptedProfile}
								onSaved={(updated) => setData(updated)}
							/>
						)}

						{/* TAB 1: HYBRID STUDY PLAN */}
						{!archived && tab === "plan" && <PlanCoach key={"coach-" + data.goal.id} data={data} onUpdated={setData} open={() => selectTab("setup")} />}
						{!archived && tab === "plan" && <DailyGoal key={data.goal.id} goalId={data.goal.id} />}
						{!archived && tab === "plan" && !!(data.goal.materials.length || data.goal.libraryRefs?.length) &&
							<SelectedPassages key={data.goal.id + data.goal.updatedAt} goalId={data.goal.id} />}
						{!archived && tab === "plan" && <Link className="inline-flex min-h-11 items-center underline underline-offset-4" href="/exams/week">Weekly plan across all goals</Link>}
						{tab === "plan" && (
							<div className="space-y-4">
								{data.goal.nodes.length === 0 ? (
									<div className="rounded-2xl border border-border/60 bg-card/85 p-8 text-center space-y-3">
										<h2 className="text-base font-semibold text-foreground">No topics in this study plan yet</h2>
										{!archived && <>
										<p className="mx-auto max-w-md text-sm text-muted-foreground leading-relaxed">
											Chat with your AI Study Plan Coach, attach your syllabus or slides, or paste a topic list to build your interactive roadmap.
										</p>
										<Button type="button" size="sm" onClick={() => selectTab("setup")} className="min-h-11 gap-1.5">
											<SparklesIcon className="size-3.5" />
											<span>Open Study Plan Coach</span>
										</Button></>}
									</div>
								) : null}
								<>
										{!archived && nextRecommendedNode && (
											<section aria-label="Next step" className="flex flex-wrap items-center gap-4 rounded-2xl border bg-card p-5">
												<div className="min-w-0 grow basis-72 space-y-1 [overflow-wrap:anywhere]">
													<p className="text-xs font-medium text-muted-foreground">Next step{!readyForExam && ` · ~${nextRecommendedNode.estimatedMinutes} min`}</p>
													<h2 className="text-xl font-semibold">{readyForExam ? "Practice exam" : nextRecommendedNode.title}</h2>
													<p className="text-sm leading-relaxed text-muted-foreground">{data.readiness.nextRecommendedReason}</p>
												</div>
												<Button type="button" className="min-h-11" disabled={launchingNodeId !== null}
													onClick={() => readyForExam ? selectTab("practice-exams") : void launchSession(nextRecommendedNode.id, nextRecommendedMode)}>
													<PlayIcon className="size-4" />{readyForExam ? "Open Practice Exams" : nextRecommendedAction.label}
												</Button>
											</section>
										)}
										{reviewTopics.length > 0 && (
											<details className="rounded-xl border bg-card px-4" open={reviewTopics.length <= 3}
												ref={restoreReview}
												onToggle={event => {
													try { sessionStorage.setItem(reviewKey, String(event.currentTarget.open)); } catch { /* No persistent storage. */ }
												}}>
												<summary className="cursor-pointer py-3 text-sm font-medium">Needs review ({reviewTopics.length})</summary>
												{reviewTopics.map(node => {
													const meta = metaByNodeId.get(node.id)!;
													return (
														<button type="button" key={node.id} onClick={() => setSelectedNodeId(node.id)}
															className="flex min-h-11 w-full flex-wrap items-center justify-between gap-2 border-t py-2 text-left text-sm [overflow-wrap:anywhere]">
															{node.title}
															<span className="text-muted-foreground">{meta.dueState !== "none" ? DUE_STATE_LABELS[meta.dueState] : MASTERY_STATUS_LABELS[meta.status]} ›</span>
														</button>
													);
												})}
											</details>
										)}
										<div className="flex flex-wrap items-center justify-between gap-3">
											<div
												role="group"
												aria-label="Study plan view mode"
												className="inline-flex rounded-xl border border-border/70 bg-card p-1"
											>
												<button
													type="button"
													aria-pressed={roadmapMode === "structure"}
													onClick={() => setRoadmapMode("structure")}
													className={cn(
														"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors",
														roadmapMode === "structure"
															? "bg-accent text-foreground"
															: "text-muted-foreground hover:text-foreground",
													)}
												>
													<ListIcon className="size-3.5" />
													<span>Topic List</span>
												</button>
												<button
													type="button"
													aria-pressed={roadmapMode === "graph"}
													onClick={() => setRoadmapMode("graph")}
													className={cn(
														"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors",
														roadmapMode === "graph"
															? "bg-accent text-foreground"
															: "text-muted-foreground hover:text-foreground",
													)}
												>
													<MapIcon className="size-3.5" />
													<span>Visual Map</span>
												</button>
											</div>

											{!archived && <div className="flex items-center gap-2">
												{!addTopicOpen ? (
													<Button
														type="button"
														size="xs"
														variant="outline"
														onClick={() => setAddTopicOpen(true)}
														className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 gap-1.5 px-3"
													>
														<PlusIcon className="size-3.5" />
														<span>Add Topic</span>
													</Button>
												) : (
													<form
														onSubmit={(e) => {
															void quickAddTopic(e);
														}}
														className="flex flex-wrap items-center gap-1.5"
													>
														<input
															type="text"
															autoFocus
															value={newTopicTitle}
															onChange={(e) => setNewTopicTitle(e.target.value)}
															placeholder="New topic name…"
															aria-label="Add a topic"
															className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-lg border border-border/70 bg-card px-3 py-1.5 text-xs text-foreground"
														/>
														{data.goal.modules.length > 1 && (
															<select
																value={newTopicModuleId || data.goal.modules[0]?.id || ""}
																onChange={(e) => setNewTopicModuleId(e.target.value)}
																aria-label="Section for new topic"
																className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 max-w-[11rem] rounded-lg border border-border/70 bg-card px-2.5 py-1.5 text-xs text-foreground"
															>
																{data.goal.modules.map((m) => (
																	<option key={m.id} value={m.id}>
																		{m.title}
																	</option>
																))}
															</select>
														)}
														<Button type="submit" size="xs" disabled={!newTopicTitle.trim() || addingTopic || savingNode} className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 gap-1">
															<PlusIcon className="size-3.5" />
															<span>{addingTopic ? "Adding…" : "Add"}</span>
														</Button>
														<Button
															type="button"
															size="xs"
															variant="ghost"
															onClick={() => setAddTopicOpen(false)}
															className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11"
														>
															Cancel
														</Button>
													</form>
												)}
											</div>}
										</div>

										{!archived && roadmapMode === "structure" && (
											<ChapterOrder modules={data.goal.modules} nodes={data.goal.nodes}
												saving={savingNode || addingTopic} onSave={savePlan} />
										)}
										{roadmapMode === "graph" ? (
											<RoadmapGraph
												metaByNodeId={metaByNodeId}
												nodes={data.goal.nodes}
												selectedNodeId={selectedNodeId}
												recommendedNodeId={readyForExam ? null : recommendedNodeId}
												onSelectNode={(id) => setSelectedNodeId(id)}
												expanded={mapExpanded}
												onToggleExpand={() => setMapExpanded((v) => !v)}
											/>
										) : (
											<RoadmapStructure
												goalId={data.goal.id}
												nodes={data.goal.nodes}
												modules={data.goal.modules}
												metaByNodeId={metaByNodeId}
												selectedNodeId={selectedNodeId}
												recommendedNodeId={readyForExam ? null : recommendedNodeId}
												launchingNodeId={launchingNodeId}
												resumableTopicIds={data.resumableTopicIds}
												onSelectNode={(id, opener) => {
													setSelectedNodeId(id);
													if (!opener || !window.matchMedia("(min-width: 1280px)").matches) return;
													topicOpener.current = opener;
													requestAnimationFrame(() => focusKeyboardVisible(planRoot.current?.querySelector<HTMLElement>("aside button") ?? null, true));
												}}
												onLaunchNode={archived ? undefined : (id, mode, opts) => void launchSession(id, mode, opts)}
											/>
										)}
								</>
							</div>
						)}

						{/* TAB 2: READINESS & GAPS */}
						{tab === "preparation" && (
							<fieldset disabled={archived}>
							<ReadinessPanel
								diagnosis={{
									evidence, sessions, cardRecall: data.cardRecall, onSaved: setData,
									onPlan: () => selectTab("plan"),
									onCheck: id => void launchSession(id, "blind_retest", { priorKnowledgeCheck: true }),
								}}
								goal={data.goal}
								readiness={data.readiness}
								nodes={data.goal.nodes}
								competencies={competencies}
								canonicalIdMap={canonicalIdMap}
								recommendedActionLabel={nextRecommendedAction.label}
								launching={launchingNodeId !== null}
								onJumpToNode={(id) => {
									setSelectedNodeId(id);
									selectTab("plan");
								}}
								onStartRecommended={() =>
									void launchSession(data.readiness.nextRecommendedNodeId ?? undefined, nextRecommendedMode)
								}
								onOpenPracticeExams={() => selectTab("practice-exams")}
							/>
							</fieldset>
						)}

						{/* TAB 3: INTERACTIVE AI STUDY PLAN COACH */}
						{!archived && coachOpened && (
							<div
								hidden={tab !== "setup"}
								className={cn(tab === "setup" && "flex flex-1 min-h-0 flex-col")}
							>
								<GoalSourceRules key={data.goal.id} goal={data.goal} onUpdated={setData} />
								<ScopeArchitectPanel
									goal={data.goal}
									readiness={data.readiness}
									resumableTopicIds={data.resumableTopicIds}
									onUpdated={(next) => setData(next)}
									onPlanSaved={() => selectTab("plan")}
								/>
							</div>
						)}

						{/* TAB 4: SESSIONS */}
						{tab === "sessions" && (
							<div className="space-y-4">
								{!archived && <div className="flex flex-wrap items-center gap-2">
									<Button type="button" size="sm" onClick={() => void launchSession(undefined, "teach")} className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11">
										Learn a Topic
									</Button>
									<Button type="button" size="sm" variant="outline" onClick={() => void launchSession(undefined, "practice")} className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11">
										Practice Problems
									</Button>
								</div>}
								{sessions.length === 0 ? (
									<p className="rounded-xl border border-border/60 bg-card/80 p-6 text-center text-sm text-muted-foreground">
										No study sessions linked to this goal yet.
									</p>
								) : (
									<div className="space-y-2">
										{sessions.map((chat) => (
											<Link
												key={chat.id}
												href={`/chat/${chat.id}`}
												className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-card/85 px-4 py-3.5 transition-colors hover:border-border"
											>
												<span className="font-medium text-sm text-foreground">{chat.title}</span>
												<span className="text-xs text-muted-foreground">
													{chat.kind === "practice" ? "Practice" : "Lesson"} ·{" "}
													{formatShortDate(chat.updatedAt)}
												</span>
											</Link>
										))}
									</div>
								)}
							</div>
						)}

						{/* TAB 6: LINKED CONTENT (D01) */}
						{tab === "content" && (
							<fieldset disabled={archived}><GoalContentLinks goalId={data.goal.id} onChanged={() => void refresh()} /></fieldset>
						)}

						{/* TAB 5: PRACTICE EXAMS */}
						{tab === "practice-exams" && (
							<div className="space-y-5">
								{!archived && <>
								<FeatureHint id="practice-exams" />
								<div className="rounded-2xl border border-border/60 bg-card/85 p-5 space-y-4">
									<div className="space-y-1">
										<h2 className="text-base font-semibold text-foreground">Start a Practice Exam</h2>
										<p className="text-sm text-muted-foreground">
											Test yourself with AI hints locked — solve on screen or export a clean A4 PDF for GoodNotes on your iPad.
										</p>
									</div>
									<div className="flex flex-wrap items-center gap-4 text-xs">
										<label className="flex items-center gap-2">
											<span className="font-medium text-muted-foreground">Timer:</span>
											<select
												value={simDuration === null ? "untimed" : String(simDuration)}
												onChange={(e) =>
													setSimDuration(e.target.value === "untimed" ? null : Number(e.target.value))
												}
												className="min-h-10 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground"
											>
												<option value="untimed">Untimed{defaultTimerIsUntimed ? " (Default)" : ""}</option>
												<option value="30">30 minutes</option>
												<option value="45">45 minutes</option>
												<option value="60">60 minutes</option>
												<option value="90">90 minutes</option>
											</select>
										</label>
										<label className="flex items-center gap-2">
											<span className="font-medium text-muted-foreground">Tasks:</span>
											<select
												value={String(simTaskCount)}
												onChange={(e) => setSimTaskCount(Number(e.target.value))}
												className="min-h-10 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground"
											>
												<option value="3">3 tasks</option>
												<option value="4">4 tasks</option>
												<option value="6">6 tasks</option>
												<option value="8">8 tasks</option>
											</select>
										</label>
									</div>
									<ExamMaterialPicker refs={libraryRefs} setRefs={setLibraryRefs} attachments={sourceAttachments} setAttachments={setSourceAttachments} onUploading={setUploadingMaterials} disabled={uploadingMaterials || creatingSim} goalTitle={data.goal.title} />
									<div className="flex flex-wrap gap-2">
										<Button
											type="button"
											size="sm"
											disabled={creatingSim || uploadingMaterials}
											onClick={() => void createPracticeExam(false)}
											className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5"
										>
											<SparklesIcon className="size-3.5" />
											<span>{creatingSim ? "Generating…" : "Generate Practice Exam"}</span>
										</Button>
										<Button
											type="button"
											size="sm"
											variant="outline"
											disabled={creatingSim || uploadingMaterials}
											onClick={() => void createPracticeExam(true)}
											className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5"
										>
											<FileTextIcon className="size-3.5" />
											<span>Instant Starter Exam</span>
										</Button>
									</div>
								</div>

								</>}
								{simulations.length > 0 && (
									<div className="space-y-2.5">
										{simulations.map((sim) => (
											<div
												key={sim.id}
												className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-card/85 px-4 py-3.5 hover:border-border"
											>
												<Link href={`/exams/sim/${sim.id}`} className="min-w-0 flex-1">
													<p className="font-semibold text-sm text-foreground hover:underline">{sim.title}</p>
													<p className="text-xs text-muted-foreground">
														{sim.taskCount} tasks · {sim.totalPoints} pts · {formatShortDate(sim.createdAt)}
													</p>
												</Link>
												<div className="flex items-center gap-2 text-xs">
													<span className="rounded-full border border-border/70 bg-background px-2.5 py-0.5 text-muted-foreground">
														{sim.status === "graded" && sim.scoreRatio !== null
															? sim.needsReviewCount > 0
																? `Needs review · ${Math.round(sim.scoreRatio * 100)}%`
																: sim.committedToMemory
																	? `Saved to Profile · ${Math.round(sim.scoreRatio * 100)}%`
																	: `Graded · ${Math.round(sim.scoreRatio * 100)}%`
															: sim.status === "in_progress"
																? "In Progress"
																: sim.status}
													</span>
													<Button asChild size="sm" variant="outline" className="min-h-9 [@media(pointer:coarse)]:min-h-11 px-3 text-xs">
														<Link href={`/exams/sim/${sim.id}`}>
															{sim.status === "graded" ? "View Results" : "Resume"}
														</Link>
													</Button>
													{!archived && <PracticeExamActions
														sim={sim}
														goalId={data.goal.id}
														onDelete={(id) => void handleDeleteSimulation(id)}
														onUnlink={(id) => void handleUnlinkSimulation(id)}
													/>}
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
						readOnly={archived}
						metaByNodeId={metaByNodeId}
						node={selectedNode}
						sourcePaths={data.goal.latestMaterialCoverage
							?.filter(item => item.sourceKind === "library_file" && item.status !== "unreadable")
							.map(item => item.displayName)}
						allNodes={data.goal.nodes}
						modules={data.goal.modules}
						meta={metaByNodeId.get(selectedNode.id)}
						isRecommended={!readyForExam && recommendedNodeId === selectedNode.id}
						canResume={data.resumableTopicIds?.includes(selectedNode.id)}
						competencies={competencies}
						canonicalIdMap={canonicalIdMap}
						watchpoints={watchpoints}
						evidence={evidence}
						launching={launchingNodeId !== null}
						saving={savingNode || addingTopic}
						onClose={handleCloseInspector}
						onSelectNode={(id) => setSelectedNodeId(id)}
						onLaunch={(mode, opts) => void launchSession(selectedNode.id, mode, opts)}
						onSaveNode={saveNode}
						onDeleteNode={deleteNode}
					/>
				)}
			</div>
		</div>
	);
}
