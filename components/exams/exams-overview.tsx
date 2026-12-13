"use client";

/**
 * M3 Exams & Learning Goals Overview (/exams).
 *
 * Student-first design:
 * - Resumable in-progress Practice Exam banner right at the top when active
 * - Clean creation flow leading seamlessly into the interactive AI Study Plan Coach
 * - Clickable goal cards with clear status breakdown + legend, topic-named primary CTA,
 *   and safe `...` menu for Archive / Delete (no accidental trash clicks on iPad!)
 * - Explicit status-matched actions on Practice Exam cards (`Resume Practice Exam` / `View Results`)
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	ArchiveIcon,
	ArchiveRestoreIcon,
	ArrowRightIcon,
	CalendarIcon,
	ChevronDownIcon,
	FileTextIcon,
	GraduationCapIcon,
	MoreHorizontalIcon,
	PlayIcon,
	PlusIcon,
	SettingsIcon,
	SparklesIcon,
	TargetIcon,
	Trash2Icon,
} from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { ExamMaterialPicker } from "@/components/library/exam-material-picker";
import type { LibraryRef } from "@/src/core";
import type { AttachmentRef } from "@/src/core";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { formatDaysCountdown, isPastDateKey, todayDateKey } from "@/components/ui/study-format";
import { topicAction, type GoalKind, type GoalWithReadiness, type MockExamSimulationSummary } from "@/src/core";
import { StatusSegmentBar, StatusSegmentLegend } from "./status-segment-bar";
import { cn } from "@/lib/utils";

function subjectPlaceholders(subject: string): { title: string; topics: string } {
	const s = subject.trim().toLowerCase();
	if (s.includes("bio")) {
		return {
			title: "e.g. Cell Biology Final",
			topics: "Cell Membrane & Transport\nCellular Respiration\nMitosis & Meiosis",
		};
	}
	if (s.includes("hist")) {
		return {
			title: "e.g. Modern European History Midterm",
			topics: "Industrial Revolution\nTreaty of Versailles\nCold War Origins",
		};
	}
	if (s.includes("chem")) {
		return {
			title: "e.g. Organic Chemistry Exam 1",
			topics: "Functional Groups\nStereochemistry\nNucleophilic Substitution",
		};
	}
	if (s.includes("phys")) {
		return {
			title: "e.g. Classical Mechanics Midterm",
			topics: "Newton's Laws\nConservation of Energy\nRotational Dynamics",
		};
	}
	if (s.includes("python") || s.includes("comp") || s.includes("cs") || s.includes("program")) {
		return {
			title: "e.g. Algorithms & Data Structures Final",
			topics: "Big-O Complexity\nTrees & Graph Traversal\nDynamic Programming",
		};
	}
	return {
		title: "e.g. Midterm Exam or Core Unit",
		topics: "Key Concept 1\nKey Concept 2\nKey Concept 3",
	};
}

export function ExamsOverview({
	initialGoals,
	initialSimulations,
	initialLibraryRef,
}: {
	initialGoals: GoalWithReadiness[];
	initialSimulations: MockExamSimulationSummary[];
	initialLibraryRef?: LibraryRef;
}) {
	const router = useRouter();
	const { open: openSettings } = useSettingsDialog();
	const [goals, setGoals] = useState<GoalWithReadiness[]>(initialGoals);
	const [allSimulations, setSimulations] = useState<MockExamSimulationSummary[]>(initialSimulations);
	const [createOpen, setCreateOpen] = useState(false);
	const [quickExamOpen, setQuickExamOpen] = useState(Boolean(initialLibraryRef));
	const [libraryRefs, setLibraryRefs] = useState<LibraryRef[]>(initialLibraryRef ? [initialLibraryRef] : []);
	const [sourceAttachments, setSourceAttachments] = useState<AttachmentRef[]>([]);
	const [uploadingMaterials, setUploadingMaterials] = useState(false);
	const [kind, setKind] = useState<GoalKind>("exam");
	const [title, setTitle] = useState("");
	const [subject, setSubject] = useState("");
	const [examDate, setExamDate] = useState("");
	const [useManualTopics, setUseManualTopics] = useState(false);
	const [topicsText, setTopicsText] = useState("");
	const [creating, setCreating] = useState(false);
	const [quickExamTitle, setQuickExamTitle] = useState("");
	const [quickExamSubject, setQuickExamSubject] = useState("");
	const [quickExamTopics, setQuickExamTopics] = useState("");
	const [quickExamDuration, setQuickExamDuration] = useState<number | null>(45);
	const [defaultTimerIsUntimed, setDefaultTimerIsUntimed] = useState(false);
	const [quickExamTaskCount, setQuickExamTaskCount] = useState(4);
	const [creatingQuickExam, setCreatingQuickExam] = useState(false);
	const [launchingId, setLaunchingId] = useState<string | null>(null);
	const [openMenuGoalId, setOpenMenuGoalId] = useState<string | null>(null);
	const [confirmGoalDeleteId, setConfirmGoalDeleteId] = useState<string | null>(null);
	const [openMenuSimId, setOpenMenuSimId] = useState<string | null>(null);
	const [confirmSimDeleteId, setConfirmSimDeleteId] = useState<string | null>(null);
	const [sectionFilter, setSectionFilter] = useState<"all" | "plans" | "practice" | "archived">("all");
	const [archivedExpanded, setArchivedExpanded] = useState(false);
	const [archivedBanner, setArchivedBanner] = useState<{ id: string; title: string } | null>(null);
	const [simVisibleCount, setSimVisibleCount] = useState(9);
	const [error, setError] = useState<string | null>(null);
	const [aiCoachReady, setAiCoachReady] = useState<boolean | null>(null);
	const createFormRef = useRef<HTMLFormElement>(null);
	const createSubjectInputRef = useRef<HTMLInputElement>(null);

	// Check AI connection status & focus/scroll the Create Plan form whenever it opens
	useEffect(() => {
		if (!createOpen) return;
		requestAnimationFrame(() => {
			createFormRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
			createSubjectInputRef.current?.focus({ preventScroll: true });
		});
		let alive = true;
		fetch("/api/models", { cache: "no-store" })
			.then((r) => (r.ok ? (r.json() as Promise<{ models?: unknown[] }>) : null))
			.then((body) => {
				if (!alive) return;
				setAiCoachReady(Array.isArray(body?.models) && body.models.length > 0);
			})
			.catch(() => {
				if (alive) setAiCoachReady(null);
			});
		return () => {
			alive = false;
		};
	}, [createOpen]);

	// Honor Study & Reviews default Practice Exam timer setting (e.g. Untimed)
	useEffect(() => {
		let alive = true;
		fetch("/api/settings")
			.then((r) => (r.ok ? (r.json() as Promise<{ settings?: { learner?: { defaultExamTimerVisibility?: string } } | null }>) : null))
			.then((body) => {
				if (!alive) return;
				if (body?.settings?.learner?.defaultExamTimerVisibility === "untimed") {
					setQuickExamDuration(null);
					setDefaultTimerIsUntimed(true);
				}
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, []);

	// Dismiss open "..." menus cleanly on outside tap/click or Escape
	useEffect(() => {
		if (!openMenuGoalId && !openMenuSimId) return;
		const onPointerDown = (e: PointerEvent) => {
			const el = e.target as HTMLElement | null;
			if (el?.closest("[data-exams-popover]")) return;
			setOpenMenuGoalId(null);
			setOpenMenuSimId(null);
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				setOpenMenuGoalId(null);
				setOpenMenuSimId(null);
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [openMenuGoalId, openMenuSimId]);

	const refreshId = useRef(0);
	const refresh = useCallback(async () => {
		const id = ++refreshId.current;
		try {
			const [gRes, sRes] = await Promise.all([
				fetch("/api/goals", { cache: "no-store" }),
				fetch("/api/exams/simulations", { cache: "no-store" }),
			]);
			if (!gRes.ok || !sRes.ok) return;
			const [plans, exams] = await Promise.all([gRes.json(), sRes.json()]);
			if (id !== refreshId.current) return;
			setGoals(plans.goals);
			setSimulations(exams.simulations);
		} catch {
			// Preserve last loaded state if a background refresh fails transiently
		}
	}, []);

	useServerEvent("goals-changed", () => void refresh());
	useServerEvent("learner-memory-changed", () => void refresh());
	useServerEvent("exam-sim-changed", () => void refresh());
	useServerResync(() => void refresh());

	const activeGoals = goals.filter((g) => g.goal.status === "active");
	const archivedGoals = goals.filter((g) => g.goal.status === "archived");
	const exams = activeGoals.filter((g) => g.goal.kind === "exam");
	const learningGoals = activeGoals.filter((g) => g.goal.kind === "learning_goal");
	const archivedIds = new Set(archivedGoals.map(({ goal }) => goal.id));
	const simulations = allSimulations.filter(sim => !sim.goalId || !archivedIds.has(sim.goalId));
	const inProgressSims = simulations.filter((s) => s.status === "in_progress");
	const placeholders = subjectPlaceholders(subject);

	const [errorRetry, setErrorRetry] = useState<(() => void) | null>(null);

	async function submitCreateGoal(preferManual = false) {
		if (!title.trim()) {
			setError("Please enter a title for your exam or learning goal.");
			setErrorRetry(null);
			return;
		}
		if (kind === "exam" && examDate && isPastDateKey(examDate)) {
			setError("Exam date cannot be in the past. Pick today or a future date.");
			setErrorRetry(null);
			return;
		}
		setCreating(true);
		setError(null);
		setErrorRetry(null);
		setFailedStudyItem(null);
		try {
			const topics = useManualTopics
				? topicsText
						.split("\n")
						.map((line) => line.trim())
						.filter(Boolean)
				: [];
			const res = await fetch("/api/goals", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					kind,
					title: title.trim(),
					subject: subject.trim() || title.trim(),
					...(kind === "exam" && examDate ? { examDate } : {}),
					...(topics.length > 0 ? { topics } : {}),
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { goal?: { id: string }; error?: string };
			if (!res.ok || !data.goal) {
				setError(data.error ?? "Could not create exam or goal. Your entries are still here.");
				setErrorRetry(() => () => void submitCreateGoal(preferManual));
				return;
			}
			setCreateOpen(false);
			setTitle("");
			setSubject("");
			setExamDate("");
			setTopicsText("");
			setUseManualTopics(false);
			// Land directly in Study Plan when topics were supplied, manual editor when building manually, or Study Plan Coach otherwise!
			router.push(
				topics.length > 0
					? `/exams/${data.goal.id}?tab=plan`
					: preferManual
						? `/exams/${data.goal.id}?tab=setup&manual=1`
						: `/exams/${data.goal.id}?tab=setup`,
			);
		} catch {
			setError("Network error while creating your exam or goal. Your entries are still here.");
			setErrorRetry(() => () => void submitCreateGoal(preferManual));
		} finally {
			setCreating(false);
		}
	}

	async function handleCreate(e: React.FormEvent) {
		e.preventDefault();
		await submitCreateGoal(aiCoachReady === false && !(useManualTopics && topicsText.trim()));
	}

	async function handleCreateQuickExam(templateOnly: boolean) {
		const topics = quickExamTopics
			.split("\n")
			.map((l) => l.trim())
			.filter(Boolean);
		const hasMaterials = libraryRefs.length > 0 || sourceAttachments.length > 0;
		if (!quickExamTitle.trim() && !quickExamSubject.trim() && topics.length === 0 && (templateOnly || !hasMaterials)) {
			setError("Enter a subject or at least one topic for your practice exam.");
			setErrorRetry(null);
			return;
		}
		setCreatingQuickExam(true);
		setError(null);
		setErrorRetry(null);
		setFailedStudyItem(null);
		try {
			const res = await fetch("/api/exams/simulations", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					sourceMode: hasMaterials && !templateOnly ? "uploaded_docs" : "prompt",
					title: quickExamTitle.trim() || `${quickExamSubject.trim() || topics[0] || "Study Materials"} Practice Exam`,
					subject: quickExamSubject.trim() || quickExamTitle.trim() || "General Study",
					sourcePrompt: topics.join(", "),
					topics,
					durationMinutes: quickExamDuration,
					taskCount: quickExamTaskCount,
					...(!templateOnly ? { sourceLibraryRefs: libraryRefs, sourceAttachmentIds: sourceAttachments.map((file) => file.id) } : {}),
					templateOnly,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { simulation?: { id: string }; error?: string };
			if (!res.ok || !data.simulation) {
				setError(
					data.error ?? "Connect an AI model in Settings to generate custom exam tasks, or choose Instant Starter Exam.",
				);
				setErrorRetry(() => () => void handleCreateQuickExam(templateOnly));
				return;
			}
			setQuickExamOpen(false);
			router.push(`/exams/sim/${data.simulation.id}`);
		} catch {
			setError("Network error while creating your practice exam. Your entries are still here.");
			setErrorRetry(() => () => void handleCreateQuickExam(templateOnly));
		} finally {
			setCreatingQuickExam(false);
		}
	}

	const [busyManageId, setBusyManageId] = useState<string | null>(null);

	async function handleArchiveGoal(goalId: string) {
		const target = goals.find((g) => g.goal.id === goalId);
		setBusyManageId(goalId);
		setError(null);
		setErrorRetry(null);
		setFailedStudyItem(null);
		setOpenMenuGoalId(null);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(goalId)}`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ status: "archived" }),
			});
			if (!res.ok) {
				const data = (await res.json().catch(() => ({}))) as { error?: string };
				setError(data.error ?? "Could not archive this goal. Please try again.");
				setErrorRetry(() => () => void handleArchiveGoal(goalId));
				return;
			}
			const updated = (await res.json().catch(() => null)) as GoalWithReadiness | null;
			refreshId.current++;
			setGoals((prev) =>
				prev.map((g) =>
					g.goal.id === goalId
						? (updated ?? { ...g, goal: { ...g.goal, status: "archived" as const } })
						: g,
				),
			);
			setArchivedBanner({ id: goalId, title: target?.goal.title ?? "Plan" });
		} catch {
			setError("Network error while archiving this goal. Check your connection and retry.");
			setErrorRetry(() => () => void handleArchiveGoal(goalId));
		} finally {
			setBusyManageId(null);
		}
	}

	async function handleRestoreGoal(goalId: string) {
		setBusyManageId(goalId);
		setError(null);
		setErrorRetry(null);
		setFailedStudyItem(null);
		setOpenMenuGoalId(null);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(goalId)}`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ status: "active" }),
			});
			if (!res.ok) {
				const data = (await res.json().catch(() => ({}))) as { error?: string };
				setError(data.error ?? "Could not restore this goal. Please try again.");
				setErrorRetry(() => () => void handleRestoreGoal(goalId));
				return;
			}
			const updated = (await res.json().catch(() => null)) as GoalWithReadiness | null;
			refreshId.current++;
			setGoals((prev) => {
				const next = prev.map((g) =>
					g.goal.id === goalId
						? (updated ?? { ...g, goal: { ...g.goal, status: "active" as const } })
						: g,
				);
				if (sectionFilter === "archived" && next.every((g) => g.goal.status !== "archived")) {
					setSectionFilter("all");
				}
				return next;
			});
			setArchivedBanner((cur) => (cur?.id === goalId ? null : cur));
		} catch {
			setError("Network error while restoring this goal. Check your connection and retry.");
			setErrorRetry(() => () => void handleRestoreGoal(goalId));
		} finally {
			setBusyManageId(null);
		}
	}

	async function handleDeleteGoal(goalId: string) {
		setBusyManageId(goalId);
		setError(null);
		setErrorRetry(null);
		setFailedStudyItem(null);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(goalId)}`, { method: "DELETE" });
			if (!res.ok) {
				const data = (await res.json().catch(() => ({}))) as { error?: string };
				setError(data.error ?? "Could not delete this goal. Please try again.");
				setErrorRetry(() => () => void handleDeleteGoal(goalId));
				return;
			}
			refreshId.current++;
			setGoals((prev) => prev.filter((g) => g.goal.id !== goalId));
			setConfirmGoalDeleteId(null);
			setOpenMenuGoalId(null);
		} catch {
			setError("Network error while deleting this goal. Check your connection and retry.");
			setErrorRetry(() => () => void handleDeleteGoal(goalId));
		} finally {
			setBusyManageId(null);
		}
	}

	async function handleDeleteSim(simId: string) {
		setBusyManageId(simId);
		setError(null);
		setErrorRetry(null);
		setFailedStudyItem(null);
		try {
			const res = await fetch(`/api/exams/simulations/${encodeURIComponent(simId)}`, { method: "DELETE" });
			if (!res.ok) {
				const data = (await res.json().catch(() => ({}))) as { error?: string };
				setError(data.error ?? "Could not delete this practice exam. Please try again.");
				setErrorRetry(() => () => void handleDeleteSim(simId));
				return;
			}
			setSimulations((prev) => prev.filter((s) => s.id !== simId));
			setConfirmSimDeleteId(null);
			setOpenMenuSimId(null);
		} catch {
			setError("Network error while deleting this practice exam. Check your connection and retry.");
			setErrorRetry(() => () => void handleDeleteSim(simId));
		} finally {
			setBusyManageId(null);
		}
	}

	const [failedStudyItem, setFailedStudyItem] = useState<GoalWithReadiness | null>(null);

	function resolveNextAction(item: GoalWithReadiness) {
		const { nextRecommendedMode, nextRecommendedNodeId } = item.readiness;
		return topicAction(nextRecommendedMode ?? "teach", item.resumableTopicIds?.includes(nextRecommendedNodeId ?? ""));
	}

	async function studyNext(item: GoalWithReadiness) {
		setLaunchingId(item.goal.id);
		setError(null);
		setFailedStudyItem(null);
		const action = resolveNextAction(item);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(item.goal.id)}/sessions`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					...(item.readiness.nextRecommendedNodeId ? { nodeId: item.readiness.nextRecommendedNodeId } : {}),
					mode: action.mode,
				}),
			});
			if (!res.ok) {
				const payload = (await res.json().catch(() => ({}))) as { error?: string };
				setFailedStudyItem(item);
				setError(
					payload.error ??
						(res.status === 400 || res.status === 503
							? `Could not start "${item.goal.title}" — check your AI provider in Settings or retry.`
							: `Could not start "${item.goal.title}" (HTTP ${res.status}). Please try again.`),
				);
				return;
			}
			const launched = (await res.json()) as { chatId: string; openingPrompt: string; resumed?: boolean };
			if (launched.openingPrompt) stashOpeningPrompt(launched.chatId, launched.openingPrompt, launched.resumed);
			router.push(`/chat/${launched.chatId}`);
		} catch {
			setFailedStudyItem(item);
			setError(`Could not reach the server to start "${item.goal.title}". Check your connection and try again.`);
		} finally {
			setLaunchingId(null);
		}
	}

	function renderGoalCard(item: GoalWithReadiness, isPrimaryCard: boolean) {
		const { goal, readiness } = item;
		const coreTotal = readiness.dimensions.independentMastery.total;
		const optionalCount = goal.nodes.filter((n) => n.optional).length;
		const confident = readiness.dimensions.independentMastery.consolidated;
		const gettingThere = readiness.dimensions.independentMastery.provisional;
		const withHints = readiness.statusCounts.with_hints ?? 0;
		const needsPractice = readiness.dimensions.independentMastery.watchpoint;
		const notStarted = readiness.dimensions.independentMastery.untested;
		const dueTotal = readiness.dueCounts.blindRetest + readiness.dueCounts.refresh;
		const nextNode = readiness.nextRecommendedNodeId
			? goal.nodes.find((n) => n.id === readiness.nextRecommendedNodeId)
			: null;
		const menuOpen = openMenuGoalId === goal.id;

		const summaryParts: string[] = [];
		if (confident > 0) summaryParts.push(`${confident} confident`);
		if (gettingThere > 0) summaryParts.push(`${gettingThere} getting there`);
		if (withHints > 0) summaryParts.push(`${withHints} with hints`);
		if (needsPractice > 0) summaryParts.push(`${needsPractice} needs practice`);
		if (notStarted > 0) summaryParts.push(`${notStarted} not started`);
		const statusSummary =
			goal.nodes.length === 0
				? "Ready to plan with your AI Study Plan Coach"
				: summaryParts.length > 0
					? summaryParts.join(" · ")
					: `${coreTotal} core topics ready`;

		const cleanReason = readiness.nextRecommendedReason.replace(
			/solve a fresh check without hints/i,
			"try a fresh question without hints",
		);

		return (
			<div
				key={goal.id}
				className="relative flex flex-col justify-between gap-4 rounded-2xl border border-border/60 bg-card/85 p-5 transition-colors hover:border-border"
			>
				<div className="space-y-3">
					<div className="flex items-start justify-between gap-2">
						<div className="min-w-0 flex-1 space-y-0.5">
							<p className="text-xs font-medium text-muted-foreground">{goal.subject}</p>
							<h3 className="text-base font-semibold leading-snug text-foreground">
								{goal.title}
							</h3>
						</div>
						<div className="flex shrink-0 items-center gap-1.5">
							<span className="rounded-full border border-border/70 bg-background/70 px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
								{formatDaysCountdown(readiness.daysRemaining, goal.kind)}
							</span>
							<div className="relative" data-exams-popover>
								<button
									type="button"
									aria-label={`More options for ${goal.title}`}
									aria-expanded={menuOpen}
									onClick={() => {
										setOpenMenuGoalId(menuOpen ? null : goal.id);
										setConfirmGoalDeleteId(null);
									}}
									className="flex size-9 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
								>
									<MoreHorizontalIcon className="size-4" />
								</button>
								{menuOpen && (
									<div className="absolute right-0 top-10 z-20 w-44 rounded-xl border border-border bg-popover p-1.5 shadow-xl space-y-0.5 text-xs">
										<button
											type="button"
											disabled={busyManageId === goal.id}
											onClick={() => void handleArchiveGoal(goal.id)}
											className="flex min-h-9 [@media(pointer:coarse)]:min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
										>
											<ArchiveIcon className="size-3.5" />
											<span>{busyManageId === goal.id ? "Archiving…" : "Archive plan"}</span>
										</button>
										<button
											type="button"
											onClick={() => {
												setConfirmGoalDeleteId(goal.id);
												setOpenMenuGoalId(null);
											}}
											className="flex min-h-9 [@media(pointer:coarse)]:min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-destructive hover:bg-accent"
										>
											<Trash2Icon className="size-3.5" />
											<span>Delete plan…</span>
										</button>
									</div>
								)}
							</div>
						</div>
					</div>

					{goal.nodes.length > 0 ? (
						<>
							<div className="space-y-2">
								<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
									<span>{statusSummary}</span>
									{dueTotal > 0 && (
										<span className="font-medium text-foreground">
											{dueTotal} topic{dueTotal === 1 ? "" : "s"} to review
										</span>
									)}
								</div>
								<StatusSegmentBar statusCounts={readiness.statusCounts} />
								<p className="text-[11px] text-muted-foreground">
									{coreTotal} core topic{coreTotal === 1 ? "" : "s"}
									{optionalCount > 0 ? ` + ${optionalCount} optional` : ""}
								</p>
							</div>
							<p className="text-xs text-muted-foreground leading-relaxed line-clamp-2">
								{cleanReason}
							</p>
						</>
					) : (
						<p className="text-xs text-muted-foreground leading-relaxed">
							{goal.draftPlan && goal.draftPlan.nodes.length > 0
								? `Draft study plan ready (${goal.draftPlan.nodes.length} topics) — review and save it with your AI Coach.`
								: "No study plan yet — chat with your AI Study Plan Coach or drop in a syllabus to build one in 2 minutes."}
						</p>
					)}
				</div>

				{confirmGoalDeleteId === goal.id ? (
					<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-background/80 px-3 py-2 text-xs">
						<span className="text-foreground">Delete this plan? Learning history stays safe.</span>
						<div className="flex items-center gap-1.5">
							<Button
								type="button"
								size="xs"
								variant="destructive"
								disabled={busyManageId === goal.id}
								onClick={() => void handleDeleteGoal(goal.id)}
								className="[@media(pointer:coarse)]:min-h-11"
							>
								{busyManageId === goal.id ? "Deleting…" : "Delete"}
							</Button>
							<Button
								type="button"
								size="xs"
								variant="outline"
								onClick={() => setConfirmGoalDeleteId(null)}
								className="[@media(pointer:coarse)]:min-h-11"
							>
								Cancel
							</Button>
						</div>
					</div>
				) : (
					<div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/40 pt-3">
						{goal.nodes.length > 0 ? (
							<>
								<Button
									type="button"
									size="sm"
									variant={isPrimaryCard ? "default" : "outline"}
									disabled={launchingId === goal.id}
									onClick={() => void studyNext(item)}
									className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5 max-w-full"
								>
									<PlayIcon className="size-3.5 shrink-0" />
									<span className="truncate">
										{launchingId === goal.id
											? "Starting…"
											: nextNode
												? `${resolveNextAction(item).label}: ${nextNode.title}`
												: "Study Next Topic"}
									</span>
								</Button>
								<div className="flex flex-wrap items-center gap-1.5">
									<Link
										href={`/exams/${goal.id}`}
										className="inline-flex min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-lg border border-border/70 bg-background/70 px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
									>
										<span>Open Study Plan</span>
										<ArrowRightIcon className="size-3.5" />
									</Link>
									<Link
										href={`/exams/${goal.id}?tab=practice-exams`}
										className="inline-flex min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
									>
										<span>Practice Exams</span>
										<ArrowRightIcon className="size-3.5" />
									</Link>
								</div>
							</>
						) : (
							<div className="flex flex-wrap items-center gap-2">
								<Button
									asChild
									size="sm"
									variant="outline"
									className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5"
								>
									<Link
										href={
											goal.draftPlan && goal.draftPlan.nodes.length > 0
												? `/exams/${goal.id}?tab=setup&view=draft`
												: `/exams/${goal.id}?tab=setup`
										}
									>
										<SparklesIcon className="size-3.5" />
										<span>
											{goal.draftPlan && goal.draftPlan.nodes.length > 0
												? "Review Draft Plan"
												: "Build Study Plan with Coach"}
										</span>
									</Link>
								</Button>
							</div>
						)}
					</div>
				)}
			</div>
		);
	}

	function renderArchivedGoalCard(item: GoalWithReadiness) {
		const { goal, readiness } = item;
		const coreTotal = readiness.dimensions.independentMastery.total;
		const menuOpen = openMenuGoalId === goal.id;
		const busy = busyManageId === goal.id;
		return (
			<div
				key={goal.id}
				data-testid="archived-goal-card"
				className="relative flex flex-col justify-between gap-3.5 rounded-2xl border border-border/50 bg-card/60 p-5 transition-colors hover:border-border"
			>
				<div className="space-y-2.5">
					<div className="flex items-start justify-between gap-2">
						<div className="min-w-0 flex-1 space-y-0.5">
							<p className="text-xs font-medium text-muted-foreground">{goal.subject}</p>
							<h3 className="text-base font-semibold leading-snug text-foreground">
								{goal.title}
							</h3>
						</div>
						<div className="flex shrink-0 items-center gap-1.5">
							<span className="rounded-full border border-border/70 bg-background/70 px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
								Archived
							</span>
							<div className="relative" data-exams-popover>
								<button
									type="button"
									aria-label={`More options for ${goal.title}`}
									aria-expanded={menuOpen}
									onClick={() => {
										setOpenMenuGoalId(menuOpen ? null : goal.id);
										setConfirmGoalDeleteId(null);
									}}
									className="flex size-9 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
								>
									<MoreHorizontalIcon className="size-4" />
								</button>
								{menuOpen && (
									<div className="absolute right-0 top-10 z-20 w-44 rounded-xl border border-border bg-popover p-1.5 shadow-xl space-y-0.5 text-xs">
										<button
											type="button"
											disabled={busy}
											onClick={() => void handleRestoreGoal(goal.id)}
											className="flex min-h-9 [@media(pointer:coarse)]:min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground hover:bg-accent disabled:opacity-50"
										>
											<ArchiveRestoreIcon className="size-3.5" />
											<span>{busy ? "Restoring…" : "Restore plan"}</span>
										</button>
										<button
											type="button"
											onClick={() => {
												setConfirmGoalDeleteId(goal.id);
												setOpenMenuGoalId(null);
											}}
											className="flex min-h-9 [@media(pointer:coarse)]:min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-destructive hover:bg-accent"
										>
											<Trash2Icon className="size-3.5" />
											<span>Delete plan…</span>
										</button>
									</div>
								)}
							</div>
						</div>
					</div>
					{goal.nodes.length > 0 ? (
						<div className="space-y-1.5">
							<StatusSegmentBar statusCounts={readiness.statusCounts} />
							<p className="text-[11px] text-muted-foreground">
								{coreTotal} core topic{coreTotal === 1 ? "" : "s"} · progress preserved
							</p>
						</div>
					) : (
						<p className="text-xs text-muted-foreground">
							Archived before study plan topics were saved.
						</p>
					)}
				</div>

				{confirmGoalDeleteId === goal.id ? (
					<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-background/80 px-3 py-2 text-xs">
						<span className="text-foreground">Delete this plan? Learning history stays safe.</span>
						<div className="flex items-center gap-1.5">
							<Button
								type="button"
								size="xs"
								variant="destructive"
								disabled={busy}
								onClick={() => void handleDeleteGoal(goal.id)}
								className="[@media(pointer:coarse)]:min-h-11"
							>
								{busy ? "Deleting…" : "Delete"}
							</Button>
							<Button
								type="button"
								size="xs"
								variant="outline"
								onClick={() => setConfirmGoalDeleteId(null)}
								className="[@media(pointer:coarse)]:min-h-11"
							>
								Cancel
							</Button>
						</div>
					</div>
				) : (
					<div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/40 pt-3">
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={busy}
							onClick={() => void handleRestoreGoal(goal.id)}
							className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5"
						>
							<ArchiveRestoreIcon className="size-3.5" />
							<span>{busy ? "Restoring…" : "Restore"}</span>
						</Button>
						<Link
							href={`/exams/${goal.id}`}
							className="inline-flex min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
						>
							<span>View Plan</span>
							<ArrowRightIcon className="size-3.5" />
						</Link>
					</div>
				)}
			</div>
		);
	}

	return (
		<div className="flex h-dvh flex-col bg-background text-foreground font-sans">
			<TopBar>
				<h1 className="font-title text-2xl sm:text-3xl tracking-tight truncate">Exams &amp; Goals</h1>
				<div className="flex-1" aria-hidden="true" />
				<div className="flex items-center gap-2">
					<Button
						type="button"
						size="sm"
						variant="outline"
						title="Launch a timed or untimed exam simulation with AI hints locked"
						onClick={() => {
							setQuickExamOpen((v) => !v);
							setCreateOpen(false);
						}}
						className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5"
					>
						<FileTextIcon className="size-4 shrink-0" />
						<span className="max-sm:hidden">Take a Practice Exam</span>
						<span className="sm:hidden">Practice Exam</span>
					</Button>
					<Button
						type="button"
						size="sm"
						variant={createOpen || (inProgressSims.length > 0 && !quickExamOpen) ? "outline" : "default"}
						title="Create a multi-week study roadmap and review schedule for an upcoming exam or goal"
						aria-expanded={createOpen}
						aria-controls="create-goal-form"
						onClick={() => {
							setCreateOpen((v) => !v);
							setQuickExamOpen(false);
						}}
						className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5"
					>
						<PlusIcon className="size-4 shrink-0" />
						<span className="max-sm:hidden">Plan for an Exam</span>
						<span className="sm:hidden">New Plan</span>
					</Button>
				</div>
			</TopBar>

			<main className="flex-1 overflow-y-auto px-5 py-5 sm:px-6 sm:py-6">
				<div className="mx-auto max-w-5xl space-y-6">
					{error && (
						<div
							role="alert"
							className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-card px-4 py-3 text-sm text-destructive"
						>
							<span>{error}</span>
							<div className="flex items-center gap-2">
								{failedStudyItem ? (
									<Button
										type="button"
										size="xs"
										variant="outline"
										disabled={launchingId !== null}
										onClick={() => void studyNext(failedStudyItem)}
									>
										Retry
									</Button>
								) : errorRetry ? (
									<Button
										type="button"
										size="xs"
										variant="outline"
										disabled={creating || creatingQuickExam || busyManageId !== null}
										onClick={errorRetry}
									>
										Retry
									</Button>
								) : null}
								<Button
									type="button"
									size="xs"
									variant="ghost"
									onClick={() => {
										setError(null);
										setFailedStudyItem(null);
										setErrorRetry(null);
									}}
								>
									Dismiss
								</Button>
							</div>
						</div>
					)}

					{archivedBanner && (
						<div
							role="status"
							data-testid="archived-goal-banner"
							className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-card px-4 py-3 text-sm text-foreground"
						>
							<span>
								Archived <strong className="font-semibold">{archivedBanner.title}</strong>. Your progress is preserved in Archived.
							</span>
							<div className="flex items-center gap-2">
								<Button
									type="button"
									size="xs"
									variant="outline"
									disabled={busyManageId === archivedBanner.id}
									onClick={() => void handleRestoreGoal(archivedBanner.id)}
								>
									Undo
								</Button>
								<Button
									type="button"
									size="xs"
									variant="ghost"
									onClick={() => {
										setSectionFilter("archived");
										setArchivedBanner(null);
									}}
								>
									View Archived
								</Button>
								<Button
									type="button"
									size="xs"
									variant="ghost"
									onClick={() => setArchivedBanner(null)}
								>
									Dismiss
								</Button>
							</div>
						</div>
					)}

					{/* Active Practice Exam Resume Strip — surfaced ONLY in the unified "All" overview (never on Plans & Goals or duplicated in Practice Exams!) */}
					{sectionFilter === "all" && inProgressSims.length > 0 && !createOpen && !quickExamOpen && (
						<section className="rounded-2xl border border-foreground/20 bg-card/90 p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
							<div className="min-w-0 space-y-0.5">
								<p className="text-xs font-medium text-muted-foreground">Practice exam in progress</p>
								<p className="text-sm sm:text-base font-semibold text-foreground truncate">
									{inProgressSims[0]!.title}
								</p>
								<p className="text-xs text-muted-foreground">
									{inProgressSims[0]!.subject} · {inProgressSims[0]!.taskCount} tasks ·{" "}
									{inProgressSims[0]!.totalPoints} pts
								</p>
							</div>
							<Button asChild size="sm" className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5">
								<Link href={`/exams/sim/${inProgressSims[0]!.id}`}>
									<PlayIcon className="size-3.5" />
									<span>Resume Practice Exam</span>
								</Link>
							</Button>
						</section>
					)}

					{/* Standalone Quick Practice Exam Creator */}
					{quickExamOpen && (
						<section
							data-testid="quick-practice-exam-form"
							className="rounded-2xl border border-border/70 bg-card p-5 sm:p-6 space-y-4"
						>
							<div className="space-y-1">
								<h2 className="text-lg font-semibold text-foreground">Take a Practice Exam</h2>
								<p className="text-sm text-muted-foreground">
									Test yourself under real exam conditions (AI hints locked, on screen or exported to GoodNotes) without setting up a full study plan first.
								</p>
							</div>
							<div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
								<label className="space-y-1.5 text-xs">
									<span className="font-medium text-muted-foreground">Subject</span>
									<input
										type="text"
										value={quickExamSubject}
										onChange={(e) => setQuickExamSubject(e.target.value)}
										placeholder="e.g. Linear Algebra, Biology, Physics"
										className="min-h-10 [@media(pointer:coarse)]:min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
									/>
								</label>
								<label className="space-y-1.5 text-xs">
									<span className="font-medium text-muted-foreground">Exam Title (optional)</span>
									<input
										type="text"
										value={quickExamTitle}
										onChange={(e) => setQuickExamTitle(e.target.value)}
										placeholder="e.g. Chapter 4 Practice Quiz"
										className="min-h-10 [@media(pointer:coarse)]:min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
									/>
								</label>
							</div>
							<label className="block space-y-1.5 text-xs">
								<span className="font-medium text-muted-foreground">Topics to include (one per line)</span>
								<textarea
									rows={3}
									value={quickExamTopics}
									onChange={(e) => setQuickExamTopics(e.target.value)}
									placeholder={"Enter the topics you want to test\nOne per line"}
									className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
								/>
							</label>
							<div className="flex flex-wrap items-center gap-4 text-xs">
								<label className="flex items-center gap-2">
									<span className="font-medium text-muted-foreground">Timer:</span>
									<select
										value={quickExamDuration === null ? "untimed" : String(quickExamDuration)}
										onChange={(e) =>
											setQuickExamDuration(e.target.value === "untimed" ? null : Number(e.target.value))
										}
										className="min-h-10 [@media(pointer:coarse)]:min-h-11 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground"
									>
										<option value="untimed">Untimed{defaultTimerIsUntimed ? " (Default)" : ""}</option>
										<option value="30">30 minutes</option>
										<option value="45">45 minutes</option>
										<option value="60">60 minutes</option>
									</select>
								</label>
								<label className="flex items-center gap-2">
									<span className="font-medium text-muted-foreground">Tasks:</span>
									<select
										value={String(quickExamTaskCount)}
										onChange={(e) => setQuickExamTaskCount(Number(e.target.value))}
										className="min-h-10 [@media(pointer:coarse)]:min-h-11 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground"
									>
										<option value="3">3 tasks</option>
										<option value="4">4 tasks</option>
										<option value="6">6 tasks</option>
									</select>
								</label>
							</div>
							{aiCoachReady === false && (
								<div
									role="status"
									className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-background/70 px-3.5 py-2.5 text-xs text-muted-foreground"
								>
									<span>
										No AI provider is connected yet — Instant Starter Exam lets you practice {quickExamTaskCount} tasks right away, and connecting an AI provider in Settings unlocks custom generation and automatic grading.
									</span>
									<button
										type="button"
										onClick={() => openSettings("keys")}
										className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
									>
										<SettingsIcon className="size-3.5" />
										<span>Open AI Providers →</span>
									</button>
								</div>
							)}
							<ExamMaterialPicker refs={libraryRefs} setRefs={setLibraryRefs} attachments={sourceAttachments} setAttachments={setSourceAttachments} onUploading={setUploadingMaterials} disabled={uploadingMaterials || creatingQuickExam} />
							<div className="flex flex-wrap items-center gap-2 pt-1">
								<Button
									type="button"
									size="sm"
									disabled={creatingQuickExam || uploadingMaterials}
									onClick={() => void handleCreateQuickExam(false)}
									className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5"
								>
									<SparklesIcon className="size-3.5" />
									<span>{creatingQuickExam ? "Generating…" : "Generate Practice Exam"}</span>
								</Button>
								<Button
									type="button"
									size="sm"
									variant="outline"
									disabled={creatingQuickExam || uploadingMaterials}
									onClick={() => void handleCreateQuickExam(true)}
									className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
								>
									Instant Starter Exam (Practice Now · AI Needed to Grade)
								</Button>
								<Button
									type="button"
									size="sm"
									variant="ghost"
									onClick={() => setQuickExamOpen(false)}
									className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
								>
									Cancel
								</Button>
							</div>
							<p className="text-xs text-muted-foreground">
								Instant Starter Exam creates {quickExamTaskCount} template tasks immediately with no AI call; connect an AI model in Settings when you are ready to grade your submitted answers.
							</p>
						</section>
					)}

					{/* Clean Goal / Exam Creation Sheet — seamlessly hands off to AI Study Plan Coach OR Manual Builder */}
					{createOpen && (
						<form
							ref={createFormRef}
							id="create-goal-form"
							onSubmit={(e) => void handleCreate(e)}
							data-testid="create-goal-form"
							className="rounded-2xl border border-border/70 bg-card p-5 sm:p-6 space-y-5"
						>
							<div className="flex flex-wrap items-start justify-between gap-3">
								<div className="space-y-1">
									<h2 className="text-lg font-semibold text-foreground">Plan an Exam or Learning Goal</h2>
									<p className="text-sm text-muted-foreground">
										Start with the basics — build your roadmap interactively with the AI Study Plan Coach or set up topics manually.
									</p>
								</div>
								<div role="group" aria-label="Plan type" className="inline-flex rounded-xl border border-border/70 bg-background p-1">
									<button
										type="button"
										aria-pressed={kind === "exam"}
										onClick={() => setKind("exam")}
										className={cn(
											"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-lg px-3 py-1 text-xs font-medium transition-colors",
											kind === "exam" ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
										)}
									>
										Upcoming Exam
									</button>
									<button
										type="button"
										aria-pressed={kind === "learning_goal"}
										onClick={() => setKind("learning_goal")}
										className={cn(
											"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-lg px-3 py-1 text-xs font-medium transition-colors",
											kind === "learning_goal"
												? "bg-accent text-foreground"
												: "text-muted-foreground hover:text-foreground",
										)}
									>
										Self-Paced Goal
									</button>
								</div>
							</div>

							{aiCoachReady === false && (
								<div
									role="status"
									className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-background/70 px-3.5 py-2.5 text-xs text-muted-foreground"
								>
									<span>
										No AI provider is connected yet — you can create this plan now and add topics manually, or connect an AI provider to use the Study Plan Coach.
									</span>
									<button
										type="button"
										onClick={() => openSettings("keys")}
										className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
									>
										<SettingsIcon className="size-3.5" />
										<span>Open AI Providers →</span>
									</button>
								</div>
							)}

							<div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
								<label className="space-y-1.5 text-xs">
									<span className="font-medium text-muted-foreground">Subject</span>
									<input
										ref={createSubjectInputRef}
										type="text"
										value={subject}
										onChange={(e) => setSubject(e.target.value)}
										placeholder="e.g. Biology, Calculus, History"
										className="min-h-10 [@media(pointer:coarse)]:min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
									/>
								</label>
								<label className="space-y-1.5 text-xs">
									<span className="font-medium text-muted-foreground">
										{kind === "exam" ? "Exam Name" : "Goal Name"}
									</span>
									<input
										type="text"
										required
										value={title}
										onChange={(e) => setTitle(e.target.value)}
										placeholder={placeholders.title}
										className="min-h-10 [@media(pointer:coarse)]:min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
									/>
								</label>
								{kind === "exam" && (
									<label className="space-y-1.5 text-xs">
										<span className="font-medium text-muted-foreground">Exam Date (leave blank if unsure)</span>
										<input
											type="date"
											min={todayDateKey()}
											value={examDate}
											onChange={(e) => setExamDate(e.target.value)}
											className="min-h-10 [@media(pointer:coarse)]:min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
										/>
									</label>
								)}
							</div>

							<div className="rounded-xl border border-border/50 bg-background/50 overflow-hidden">
								<button
									type="button"
									aria-expanded={useManualTopics}
									aria-controls="manual-topic-list-panel"
									onClick={() => setUseManualTopics((v) => !v)}
									className="flex min-h-11 w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
								>
									<span>Already have an exact topic list? Paste it here (optional)</span>
									<ChevronDownIcon className={cn("size-4 shrink-0 transition-transform", useManualTopics && "rotate-180")} />
								</button>
								{useManualTopics && (
									<div id="manual-topic-list-panel" className="border-t border-border/40 px-3.5 pb-3.5 pt-3 space-y-1.5">
										<label
											htmlFor="manual-topic-list-input"
											className="block text-xs font-medium text-muted-foreground"
										>
											Topics, one per line
										</label>
										<textarea
											id="manual-topic-list-input"
											rows={3}
											value={topicsText}
											onChange={(e) => setTopicsText(e.target.value)}
											placeholder={placeholders.topics}
											className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
										/>
									</div>
								)}
							</div>

							<div className="flex flex-wrap items-center gap-2">
								<Button
									type="submit"
									size="sm"
									disabled={creating}
									className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5"
								>
									{useManualTopics && topicsText.trim() ? (
										<PlusIcon className="size-3.5" />
									) : aiCoachReady === false ? (
										<PlusIcon className="size-3.5" />
									) : (
										<SparklesIcon className="size-3.5" />
									)}
									<span>
										{creating
											? "Creating…"
											: useManualTopics && topicsText.trim()
												? "Create Study Plan from List"
												: aiCoachReady === false
													? "Create & Add Topics Manually"
													: "Continue to AI Study Plan Coach"}
									</span>
								</Button>
								{!(useManualTopics && topicsText.trim()) && aiCoachReady !== false && (
									<Button
										type="button"
										size="sm"
										variant="outline"
										disabled={creating}
										onClick={() => void submitCreateGoal(true)}
										className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
									>
										Build Manually Instead
									</Button>
								)}
								<Button
									type="button"
									size="sm"
									variant="ghost"
									onClick={() => setCreateOpen(false)}
									className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
								>
									Cancel
								</Button>
							</div>
						</form>
					)}

					{/* Top-Level Section Filter — semantic pressed filter buttons for one unified overview */}
					{!createOpen && !quickExamOpen && (activeGoals.length > 0 || simulations.length > 0 || archivedGoals.length > 0) && (
						<div className="space-y-3">
							<p className="text-xs text-muted-foreground">
								<strong className="font-medium text-foreground">Plan for an Exam</strong> builds a multi-week topic roadmap and review schedule ·{" "}
								<strong className="font-medium text-foreground">Take a Practice Exam</strong> runs a timed test without hints.
							</p>
							<div className="flex flex-wrap items-center justify-between gap-3">
							<div
								role="group"
								aria-label="Filter Exams & Goals view"
								className="inline-flex flex-wrap rounded-xl border border-border/70 bg-card p-1"
							>
								{(
									[
										{ id: "all" as const, label: "All" },
										{ id: "plans" as const, label: `Plans & Goals (${activeGoals.length})` },
										{ id: "practice" as const, label: `Practice Exams (${simulations.length})` },
										...(archivedGoals.length > 0
											? [{ id: "archived" as const, label: `Archived (${archivedGoals.length})` }]
											: []),
									]
								).map((tabOption) => (
									<button
										key={tabOption.id}
										type="button"
										aria-pressed={sectionFilter === tabOption.id}
										onClick={() => setSectionFilter(tabOption.id)}
										className={cn(
											"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-lg px-3 py-1 text-xs font-medium transition-colors",
											sectionFilter === tabOption.id
												? "bg-accent text-foreground"
												: "text-muted-foreground hover:text-foreground",
										)}
									>
										{tabOption.label}
									</button>
								))}
							</div>
							{sectionFilter !== "practice" && sectionFilter !== "archived" && activeGoals.length > 0 && <StatusSegmentLegend />}
						</div>
						</div>
					)}

					{/* Empty State (only when there are no active plans, practice exams, OR archived plans) */}
					{activeGoals.length === 0 && simulations.length === 0 && archivedGoals.length === 0 && !createOpen && !quickExamOpen ? (
						<div className="rounded-2xl border border-border/60 bg-card/85 p-8 text-center space-y-4">
							<GraduationCapIcon className="mx-auto size-8 text-muted-foreground" />
							<div className="space-y-1.5">
								<h2 className="text-lg font-semibold text-foreground">Organize what you&apos;re studying</h2>
								<p className="mx-auto max-w-md text-sm text-muted-foreground leading-relaxed">
									Add an upcoming exam or a self-paced goal. Your AI Study Plan Coach will ask a few quick questions, inspect any slides or syllabi you drop in, and build a clear roadmap.
								</p>
							</div>
							<Button type="button" size="sm" onClick={() => setCreateOpen(true)} className="min-h-11 gap-1.5">
								<PlusIcon className="size-4" />
								<span>Plan your first Exam or Goal</span>
							</Button>
						</div>
					) : (
						<>
							{/* Upcoming Exams */}
							{sectionFilter !== "practice" && sectionFilter !== "archived" && exams.length > 0 && (
								<section className="space-y-3">
									<div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
										<CalendarIcon className="size-3.5" />
										<h2>Upcoming Exams</h2>
									</div>
									<div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
										{exams.map((item, idx) =>
											renderGoalCard(item, idx === 0 && inProgressSims.length === 0),
										)}
									</div>
								</section>
							)}

							{/* Self-Paced Learning Goals */}
							{sectionFilter !== "practice" && sectionFilter !== "archived" && learningGoals.length > 0 && (
								<section className="space-y-3">
									<div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
										<TargetIcon className="size-3.5" />
										<h2>Learning Goals</h2>
									</div>
									<div
										className={cn(
											"grid grid-cols-1 gap-4",
											learningGoals.length > 1 && "md:grid-cols-2",
										)}
									>
										{learningGoals.map((item, idx) =>
											renderGoalCard(item, exams.length === 0 && idx === 0 && inProgressSims.length === 0),
										)}
									</div>
								</section>
							)}
						</>
					)}

					{/* Recent Practice Exams (in "All" view, omit the attempt already featured in the top resume banner to avoid duplication; keep full list in "Practice Exams" filter!) */}
					{(() => {
						const bannerFeaturedSimId =
							sectionFilter === "all" && !createOpen && !quickExamOpen ? inProgressSims[0]?.id : undefined;
						const listedSimulations = bannerFeaturedSimId
							? simulations.filter((s) => s.id !== bannerFeaturedSimId)
							: simulations;
						if (sectionFilter === "plans" || sectionFilter === "archived" || listedSimulations.length === 0) return null;
						return (
						<section
							id="practice-exams-section"
							className={cn("space-y-3", sectionFilter === "all" && activeGoals.length > 0 && "border-t border-border/50 pt-5")}
						>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
									<FileTextIcon className="size-3.5" />
									<h2>
										{bannerFeaturedSimId
											? `Other Practice Exams (${listedSimulations.length})`
											: `Practice Exams (${listedSimulations.length})`}
									</h2>
								</div>
								<span className="text-xs text-muted-foreground">
									Review past scores or start a new practice exam above.
								</span>
							</div>
							<div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
								{listedSimulations.slice(0, simVisibleCount).map((sim) => {
									const isGraded = sim.status === "graded" && sim.scoreRatio !== null;
									const needsReview = isGraded && sim.needsReviewCount > 0;
									const isInProgress = sim.status === "in_progress";
									const featuredInBanner = sectionFilter === "all" && !createOpen && !quickExamOpen && inProgressSims[0]?.id === sim.id;
									const simMenuOpen = openMenuSimId === sim.id;
									return (
										<div
											key={sim.id}
											className="relative flex flex-col justify-between gap-3.5 rounded-2xl border border-border/60 bg-card/85 p-4 transition-colors hover:border-border"
										>
											<div className="space-y-1.5">
												<div className="flex items-center justify-between gap-2 text-xs">
													<span className="text-muted-foreground">{sim.subject}</span>
													<div className="flex items-center gap-1">
														<span
															className="rounded-full border px-2 py-0.5 text-[11px] font-medium"
															style={
																isGraded && !needsReview
																	? {
																			borderColor: "color-mix(in srgb, #22c55e 40%, transparent)",
																			backgroundColor: "color-mix(in srgb, #22c55e 12%, transparent)",
																			color: "var(--foreground)",
																		}
																	: {
																			borderColor: "color-mix(in srgb, #f59e0b 40%, transparent)",
																			backgroundColor: "color-mix(in srgb, #f59e0b 12%, transparent)",
																			color: "var(--foreground)",
																		}
															}
														>
															{isGraded
																? needsReview
																	? `Needs review · ${Math.round(sim.scoreRatio! * 100)}%`
																	: `Graded · ${Math.round(sim.scoreRatio! * 100)}%`
																: isInProgress
																	? "In progress"
																	: sim.status}
														</span>
														<button
															type="button"
															data-exams-popover
															aria-label={`Options for ${sim.title}`}
															onClick={() => {
																setOpenMenuSimId(simMenuOpen ? null : sim.id);
																setConfirmSimDeleteId(null);
															}}
															className="flex size-8 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
														>
															<MoreHorizontalIcon className="size-3.5" />
														</button>
													</div>
												</div>
												{simMenuOpen && (
													<div
														data-exams-popover
														className="absolute right-3 top-12 z-20 w-36 rounded-xl border border-border bg-popover p-1 shadow-xl text-xs"
													>
														<button
															type="button"
															onClick={() => {
																setConfirmSimDeleteId(sim.id);
																setOpenMenuSimId(null);
															}}
															className="flex min-h-9 [@media(pointer:coarse)]:min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-destructive hover:bg-accent"
														>
															<Trash2Icon className="size-3.5" />
															<span>Delete…</span>
														</button>
													</div>
												)}
												<Link href={`/exams/sim/${sim.id}`} className="block space-y-1">
													<p className="font-semibold text-sm text-foreground hover:underline">
														{sim.title}
													</p>
													<p className="text-xs text-muted-foreground">
														{sim.taskCount} tasks · {sim.totalPoints} pts
														{sim.durationMinutes ? ` · ${sim.durationMinutes} min` : " · Untimed"}
														{needsReview
															? ` · ${sim.needsReviewCount} to check`
															: isGraded && sim.committedToMemory
																? " · Saved to Profile"
																: ""}
													</p>
												</Link>
											</div>

											{confirmSimDeleteId === sim.id ? (
												<div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-background/80 px-2.5 py-1.5 text-xs">
													<span>Delete exam?</span>
													<div className="flex items-center gap-1.5">
														<Button
															type="button"
															size="xs"
															variant="destructive"
															disabled={busyManageId === sim.id}
															onClick={() => void handleDeleteSim(sim.id)}
															className="[@media(pointer:coarse)]:min-h-11"
														>
															{busyManageId === sim.id ? "Deleting…" : "Delete"}
														</Button>
														<Button
															type="button"
															size="xs"
															variant="outline"
															onClick={() => setConfirmSimDeleteId(null)}
															className="[@media(pointer:coarse)]:min-h-11"
														>
															Cancel
														</Button>
													</div>
												</div>
											) : featuredInBanner ? (
												<Link
													href={`/exams/sim/${sim.id}`}
													className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1 text-xs font-medium text-foreground underline underline-offset-4 hover:opacity-80"
												>
													<span>Resume attempt</span>
													<ArrowRightIcon className="size-3.5" />
												</Link>
											) : (
												<Button
													asChild
													size="sm"
													variant="outline"
													className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 w-full justify-center gap-1.5 text-xs"
												>
													<Link href={`/exams/sim/${sim.id}`}>
														<span>
															{isGraded
																? needsReview
																	? "Review Flagged Result"
																	: "View Results"
																: "Resume Practice Exam"}
														</span>
														<ArrowRightIcon className="size-3.5" />
													</Link>
												</Button>
											)}
										</div>
									);
								})}
							</div>
							{listedSimulations.length > simVisibleCount && (
								<div className="flex justify-center pt-1">
									<Button
										type="button"
										size="sm"
										variant="outline"
										onClick={() => setSimVisibleCount((n) => n + 9)}
										className="min-h-11 lg:min-h-9"
									>
										Show more ({listedSimulations.length - simVisibleCount} more of {listedSimulations.length} total)
									</Button>
								</div>
							)}
						</section>
						);
					})()}

					{/* Archived Exams & Goals — dedicated view when "Archived" filter is active, or collapsible section in "All" (auto-expanded if nothing else is active) */}
					{archivedGoals.length > 0 && (sectionFilter === "archived" || sectionFilter === "all") && (
						<section
							id="archived-goals-section"
							data-testid="archived-goals-section"
							className={cn(
								"space-y-3",
								sectionFilter === "all" && (activeGoals.length > 0 || simulations.length > 0) && "border-t border-border/50 pt-5",
							)}
						>
							{sectionFilter === "archived" ? (
								<>
									<div className="flex items-center justify-between gap-2">
										<div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
											<ArchiveIcon className="size-3.5" />
											<h2>Archived Exams &amp; Goals ({archivedGoals.length})</h2>
										</div>
										<span className="text-xs text-muted-foreground">
											Restore any plan to continue where you left off.
										</span>
									</div>
									<div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
										{archivedGoals.map((item) => renderArchivedGoalCard(item))}
									</div>
								</>
							) : (
								<>
									<button
										type="button"
										aria-expanded={archivedExpanded || (activeGoals.length === 0 && simulations.length === 0)}
										onClick={() => setArchivedExpanded((v) => !v)}
										className="flex min-h-10 items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
									>
										<ArchiveIcon className="size-3.5" />
										<span>Archived ({archivedGoals.length})</span>
										<ChevronDownIcon
											className={cn(
												"size-3.5 transition-transform",
												(archivedExpanded || (activeGoals.length === 0 && simulations.length === 0)) && "rotate-180",
											)}
										/>
									</button>
									{(archivedExpanded || (activeGoals.length === 0 && simulations.length === 0)) && (
										<div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
											{archivedGoals.map((item) => renderArchivedGoalCard(item))}
										</div>
									)}
								</>
							)}
						</section>
					)}
				</div>
			</main>
		</div>
	);
}
