"use client";

import { ProgressNav } from "@/components/progress-nav";

/**
 * M1 Student-Friendly Learning Profile Page (/memory).
 *
 * Calm, action-first layout for Desktop and iPad Split View:
 * - Compact interactive summary strip (clickable filters — never a giant 2×2 block eating Split View!)
 * - Clear 2-level navigation: single-row underlined Tabs + dedicated Subject Filter
 * - Accessible distinct semantic colors (Emerald / Sky / Amber / Rose)
 * - Zero duplicate Copy (status subtitle separate from action button, matching Roadmap labels)
 * - Direct link to Study & Reviews Settings; Refresh Study Notes tucked quietly in `...` menu
 * - Excluded history entries hidden by default behind a clean toggle, readable when revealed
 */

import { FlashcardLink } from "@/components/flashcard-link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	ArrowLeftIcon,
	BookOpenCheckIcon,
	CheckCircle2Icon,
	ChevronDownIcon,
	ClockIcon,
	DumbbellIcon,
	MergeIcon,
	MoreHorizontalIcon,
	RefreshCwIcon,
	SlidersHorizontalIcon,
	SparklesIcon,
	Trash2Icon,
	UserRoundIcon,
} from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { formatShortDate, MASTERY_VISUALS } from "@/components/ui/study-format";
import {
	buildSessionOpeningPrompt,
	recommendedActionForTopic,
	GRADING_METHOD_LABELS,
	MASTERY_STATUS_LABELS,
	effectiveAssessmentOf, attemptQualification,
	formatRungLabel,
	isEvidenceExcluded,
	type AdjustmentReasonCategory,
	type EvidenceOutcome,
	type LearnerMemorySnapshot,
	type MasteryStatus,
	type PracticeRung,
	type SessionIntent,
} from "@/src/core";
import { cn } from "@/lib/utils";

type TabId = "topics" | "improve" | "history" | "notes";
type StatusFilter = "all" | "due" | "consolidated" | "provisional_independent" | "with_hints" | "recall_only" | "watchpoint";

const REASON_OPTIONS: ReadonlyArray<{ value: AdjustmentReasonCategory; label: string }> = [
	{ value: "typo", label: "Typo or misclick" },
	{ value: "ui_issue", label: "App or input issue" },
	{ value: "misinterpreted", label: "Answer was misunderstood" },
	{ value: "off_topic", label: "Off-topic / testing" },
	{ value: "unfair_grading", label: "Grading felt unfair" },
	{ value: "other", label: "Other reason" },
];

const OUTCOME_LABELS: Record<EvidenceOutcome, string> = {
	solved: "Solved",
	solved_with_hints: "Solved with hints",
	partial: "Partially solved",
	incorrect: "Needs review",
	surrendered: "Needed walkthrough",
	moved_on: "Moved on",
	dismissed: "Skipped",
	ungraded: "Submitted",
};

const FRIENDLY_GRADING_LABELS: Record<string, string> = {
	ai_assessment: "AI graded",
	deterministic: "Auto-graded",
	manual: "Adjusted by you",
	self_report: "Self-checked",
};

function formatAttemptSummary(outcome: EvidenceOutcome, rung: PracticeRung | null): string {
	if (outcome === "solved") {
		if (rung === null || rung === "R0") return "Solved without help";
		if (rung === "R1") return "Solved with a small nudge";
		return "Solved with hints";
	}
	if (outcome === "solved_with_hints") {
		if (rung === "R2") return "Solved with a hint";
		if (rung === "R1") return "Solved with a small nudge";
		return "Solved with hints";
	}
	const rungText =
		rung === null || rung === "R0"
			? "without help"
			: rung === "R1"
				? "with a small nudge"
				: formatRungLabel(rung).toLowerCase();
	return `${OUTCOME_LABELS[outcome]} · ${rungText}`;
}

const ACTION_LABELS: Record<"exclude" | "override" | "re_evaluate" | "restore", string> = {
	exclude: "Excluded",
	override: "Adjusted by you",
	re_evaluate: "AI re-checked",
	restore: "Restored",
};

const REASON_LABEL_MAP: Record<AdjustmentReasonCategory, string> = {
	typo: "Typo or misclick",
	ui_issue: "App or input issue",
	misinterpreted: "Answer was misunderstood",
	off_topic: "Off-topic / testing",
	unfair_grading: "Grading felt unfair",
	other: "Other reason",
};

function subjectKey(subject?: string | null): string {
	return subject?.trim().toLowerCase() ?? "";
}

export function MemoryPage({ initialSnapshot, entryId, improve }: { entryId?: string; improve?: boolean; initialSnapshot: LearnerMemorySnapshot }) {
	const router = useRouter();
	const { open: openSettings } = useSettingsDialog();
	const [snapshot, setSnapshot] = useState<LearnerMemorySnapshot>(initialSnapshot);
	const [tab, setTab] = useState<TabId>(entryId ? "history" : improve ? "improve" : "topics");
	const [subjectFilter, selectSubject] = useState("");
	const subjectOptions = useMemo(() => {
		const options = new Map<string, string>();
		for (const label of snapshot.subjects) {
			const key = subjectKey(label);
			if (key && !options.has(key)) options.set(key, label);
		}
		return options;
	}, [snapshot.subjects]);
	const matchesSubject = useCallback((subject?: string | null) => !subjectFilter || subjectKey(subject) === subjectFilter, [subjectFilter]);
	const [statusFilter, selectStatus] = useState<StatusFilter>("all");
	const [showResolvedWp, setShowResolvedWp] = useState(false);
	const [showExcludedHistory, setShowExcludedHistory] = useState(!!entryId);
	const [menuOpen, setMenuOpen] = useState(false);
	const [curatorBusy, setCuratorBusy] = useState(false);
	const [banner, setBanner] = useState<string | null>(null);
	const [launchingId, setLaunchingId] = useState<string | null>(null);
	const [returnToPath, setReturnToPath] = useState<string | null>(null);
	const [focusTopicQuery, setFocusTopicQuery] = useState<string | null>(null);

	function updateFilters(changes: Record<string, string | null>) {
		const params = new URLSearchParams(window.location.search);
		for (const [key, value] of Object.entries(changes)) {
			if (value) params.set(key, value);
			else params.delete(key);
		}
		window.history.replaceState(window.history.state, "", window.location.pathname + (params.size ? "?" + params : "") + (window.location.hash || ""));
	}
	function setSubjectFilter(value: string) {
		selectSubject(value);
		updateFilters({ subject: value });
	}
	function setStatusFilter(value: StatusFilter) {
		selectStatus(value);
		updateFilters({ due: value === "due" ? "1" : null });
	}

	// Honor deep-link filters (?subject=..., ?due=1, ?topic=..., ?returnTo=/chat/...)
	useEffect(() => {
		if (typeof window === "undefined") return;
		const params = new URLSearchParams(window.location.search);
		const subj = subjectKey(params.get("subject"));
		if (subjectOptions.has(subj)) {
			selectSubject(subj);
		}
		if (params.get("due") === "1") {
			selectStatus("due");
		}
		const topic = params.get("topic");
		if (topic && topic.trim()) {
			setFocusTopicQuery(topic.trim());
		}
		const ret = params.get("returnTo");
		if (ret && ret.startsWith("/chat/")) {
			setReturnToPath(ret);
		}
	}, [subjectOptions]);

	// Dismiss top-right "..." popover on outside click or Escape
	useEffect(() => {
		if (!menuOpen) return;
		const onPointerDown = (e: PointerEvent) => {
			if ((e.target as HTMLElement | null)?.closest("[data-memory-menu]")) return;
			setMenuOpen(false);
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") setMenuOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [menuOpen]);

	// Correction form state keyed by evidence ID
	const [editingEvidenceId, setEditingEvidenceId] = useState<string | null>(null);
	const [adjustAction, setAdjustAction] = useState<"exclude" | "override" | "re_evaluate">("re_evaluate");
	const [adjustReason, setAdjustReason] = useState<AdjustmentReasonCategory>("misinterpreted");
	const [adjustNote, setAdjustNote] = useState("");
	const [overrideOutcome, setOverrideOutcome] = useState<EvidenceOutcome>("solved");
	const [overrideRung, setOverrideRung] = useState<PracticeRung>("R0");
	const [adjustBusy, setAdjustBusy] = useState(false);

	// Merge duplicate topic state
	const [mergeSourceId, setMergeSourceId] = useState<string | null>(null);
	const [mergeTargetId, setMergeTargetId] = useState<string>("");
	const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

	const refreshId = useRef(0);
	const refresh = useCallback(async (): Promise<boolean> => {
		const id = ++refreshId.current;
		try {
			const res = await fetch("/api/learner/memory", { cache: "no-store" });
			if (!res.ok) return false;
			const next = (await res.json()) as LearnerMemorySnapshot;
			if (id === refreshId.current) setSnapshot(next);
			return true;
		} catch {
			return false;
		}
	}, []);

	const refreshAfterSave = useCallback(
		async (successMessage: string) => {
			const refreshed = await refresh();
			if (refreshed) {
				setBanner(successMessage);
				setBannerRetry(null);
			} else {
				setBanner(`${successMessage} Could not refresh the list — retry refreshing without re-saving.`);
				setBannerRetry(() => () => void refreshAfterSave(successMessage));
			}
		},
		[refresh],
	);

	useServerEvent("learner-memory-changed", () => void refresh());
	useServerEvent("goals-changed", () => void refresh());
	useServerResync(() => void refresh());

	const subjectCompetencies = useMemo(
		() =>
			snapshot.competencies.filter(
				(c) => !c.archived && !c.mergedIntoId && matchesSubject(c.subject),
			),
		[snapshot.competencies, matchesSubject],
	);

	const filteredCompetencies = useMemo(() => {
		return subjectCompetencies.filter((c) => {
			if (statusFilter === "due") return c.state.dueState !== "none";
			if (statusFilter === "consolidated") return c.state.masteryStatus === "consolidated";
			if (statusFilter === "provisional_independent") return c.state.masteryStatus === "provisional_independent";
			if (statusFilter === "recall_only") return c.state.masteryStatus === "recall_only";
			if (statusFilter === "with_hints") return c.state.masteryStatus === "with_hints";
			if (statusFilter === "watchpoint") return c.state.masteryStatus === "watchpoint";
			return true;
		});
	}, [subjectCompetencies, statusFilter]);

	const dueCompetencies = useMemo(
		() => subjectCompetencies.filter((c) => c.state.dueState !== "none"),
		[subjectCompetencies],
	);

	const groupedCompetencies = useMemo(() => {
		const groups: Array<{ key: string; title: string; items: typeof filteredCompetencies }> = [];
		const dueItems = statusFilter === "all" ? dueCompetencies : [];
		const dueIds = new Set(dueItems.map((c) => c.id));
		if (dueItems.length > 0) {
			groups.push({
				key: "__due__",
				title: `Due for Review (${dueItems.length})`,
				items: dueItems,
			});
		}
		const map = new Map<string, typeof filteredCompetencies>();
		for (const c of filteredCompetencies) {
			if (dueIds.has(c.id)) continue;
			const list = map.get(c.subject) ?? [];
			list.push(c);
			map.set(c.subject, list);
		}
		for (const [subject, items] of [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
			groups.push({ key: subject, title: subject, items });
		}
		return groups;
	}, [filteredCompetencies, statusFilter, dueCompetencies]);

	const filteredWatchpoints = useMemo(
		() =>
			snapshot.watchpoints.filter(
				(w) =>
					(showResolvedWp || w.status === "active") &&
					matchesSubject(w.subject),
			),
		[snapshot.watchpoints, showResolvedWp, matchesSubject],
	);

	const { visibleEvidence, excludedEvidenceCount } = useMemo(() => {
		const bySubject = snapshot.evidence
			.filter((e) => matchesSubject(e.subject))
			.slice()
			.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
		const excludedCount = bySubject.filter((e) => isEvidenceExcluded(e)).length;
		return {
			visibleEvidence: showExcludedHistory ? bySubject : bySubject.filter((e) => !isEvidenceExcluded(e)),
			excludedEvidenceCount: excludedCount,
		};
	}, [snapshot.evidence, matchesSubject, showExcludedHistory]);

	const visibleObservations = useMemo(
		() =>
			snapshot.observations.filter(
				(o) =>
					o.status !== "archived" &&
					(!o.subject || matchesSubject(o.subject)),
			),
		[snapshot.observations, matchesSubject],
	);

	const counts = useMemo(() => {
		return {
			confident: subjectCompetencies.filter((c) => c.state.masteryStatus === "consolidated").length,
			gettingThere: subjectCompetencies.filter((c) => c.state.masteryStatus === "provisional_independent").length,
			recalled: subjectCompetencies.filter((c) => c.state.masteryStatus === "recall_only").length,
			withHints: subjectCompetencies.filter((c) => c.state.masteryStatus === "with_hints").length,
			needsPracticeTopics: subjectCompetencies.filter((c) => c.state.masteryStatus === "watchpoint").length,
			needsPractice: snapshot.watchpoints.filter(
				(w) => w.status === "active" && matchesSubject(w.subject),
			).length,
			dueForReview: dueCompetencies.length,
		};
	}, [subjectCompetencies, snapshot.watchpoints, matchesSubject, dueCompetencies.length]);

	const [bannerRetry, setBannerRetry] = useState<(() => void) | null>(null);
	const [busyMutationId, setBusyMutationId] = useState<string | null>(null);

	function goalLinkForCompetencies(competencyIds: readonly string[]): { goalId?: string; nodeId?: string } {
		if (competencyIds.length === 0) return {};
		// Unambiguous only when EVERY competency links somewhere and all links share one goal.
		if (competencyIds.some((cid) => !(snapshot.goalLinksByCompetencyId?.[cid]?.length))) return {};
		const links = competencyIds.flatMap((cid) => snapshot.goalLinksByCompetencyId?.[cid] ?? []);
		const goalIds = new Set(links.map((l) => l.goalId));
		if (goalIds.size !== 1) return {};
		const nodeIds = new Set(links.map((l) => l.nodeId));
		return { goalId: [...goalIds][0], ...(nodeIds.size === 1 ? { nodeId: [...nodeIds][0] } : {}) };
	}

	async function launchTargetedPractice(opts: {
		key: string;
		title: string;
		subject: string;
		topic: string;
		competencyIds: string[];
		hiddenWatchpointIds?: string[];
		intent: SessionIntent;
		openingPrompt: string;
		goalId?: string;
		nodeId?: string;
		fresh?: boolean;
		kind?: "teach" | "practice";
	}) {
		setLaunchingId(opts.key);
		setBanner(null);
		setBannerRetry(null);
		try {
			if (opts.goalId) {
				const goalRes = await fetch(`/api/goals/${encodeURIComponent(opts.goalId)}/sessions`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						...(opts.nodeId ? { nodeId: opts.nodeId } : {}),
						mode: opts.intent,
						...(opts.fresh ? { fresh: true } : {}),
						title: opts.title,
						openingPrompt: opts.openingPrompt,
						competencyIds: opts.competencyIds,
						...(opts.hiddenWatchpointIds?.length ? { hiddenWatchpointIds: opts.hiddenWatchpointIds } : {}),
					}),
				});
				if (goalRes.ok) {
					const launched = (await goalRes.json()) as { chatId: string; openingPrompt?: string; resumed?: boolean };
					if (launched.openingPrompt) stashOpeningPrompt(launched.chatId, launched.openingPrompt, launched.resumed);
					router.push(`/chat/${launched.chatId}`);
					return;
				}
				if (goalRes.status !== 404) {
					setBanner("Could not start a practice session. Check your AI provider setup in Settings or retry.");
					setBannerRetry(() => () => void launchTargetedPractice(opts));
					return;
				}
				void refresh();
			}
			const res = await fetch("/api/chats", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					title: opts.title,
					kind: opts.kind ?? "practice",
					learningContext: {
						subject: opts.subject,
						topic: opts.topic,
						competencyIds: opts.competencyIds,
						...(opts.hiddenWatchpointIds?.length ? { hiddenWatchpointIds: opts.hiddenWatchpointIds } : {}),
						sessionIntent: opts.intent,
					},
				}),
			});
			if (!res.ok) {
				setBanner("Could not start a practice session. Check your AI provider setup in Settings or retry.");
				setBannerRetry(() => () => void launchTargetedPractice(opts));
				return;
			}
			const created = (await res.json()) as { id: string };
			stashOpeningPrompt(created.id, opts.openingPrompt);
			router.push(`/chat/${created.id}`);
		} catch {
			setBanner("Could not reach the server to start practice. Please try again.");
			setBannerRetry(() => () => void launchTargetedPractice(opts));
		} finally {
			setLaunchingId(null);
		}
	}

	async function runCurator() {
		setCuratorBusy(true);
		setMenuOpen(false);
		setBanner(null);
		setBannerRetry(null);
		try {
			const res = await fetch("/api/learner/curator/run", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ force: true }),
			});
			const data = (await res.json().catch(() => ({}))) as { summary?: string; error?: string };
			if (!res.ok) {
				setBanner(data.error ?? "Connect an AI provider in Settings to generate updated study notes.");
				setBannerRetry(() => () => void runCurator());
			} else {
				const msg = data.summary ?? "Study notes updated.";
				setBanner(msg);
				await refreshAfterSave(msg);
			}
		} catch {
			setBanner("Network error while updating study notes. Please try again.");
			setBannerRetry(() => () => void runCurator());
		} finally {
			setCuratorBusy(false);
		}
	}

	async function submitEvidenceAdjustment(entryId: string) {
		setAdjustBusy(true);
		setBanner(null);
		setBannerRetry(null);
		let saved = false;
		try {
			const res = await fetch(`/api/learner/evidence/${encodeURIComponent(entryId)}/adjust`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: adjustAction,
					reasonCategory: adjustReason,
					note: adjustNote.trim() || undefined,
					...(adjustAction === "override"
						? {
								overrideAssessment: {
									outcome: overrideOutcome,
									rung: overrideRung,
									verdict: adjustNote.trim() || `Learner marked as ${OUTCOME_LABELS[overrideOutcome]}.`,
								},
							}
						: {}),
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { error?: string };
			if (!res.ok) {
				setBanner(data.error ?? "Could not update this item. Your note is still here.");
				setBannerRetry(() => () => void submitEvidenceAdjustment(entryId));
				return;
			}
			saved = true;
			setEditingEvidenceId(null);
			setAdjustNote("");
			setBanner("Learning history updated.");
		} catch {
			if (!saved) {
				setBanner("Network error while saving this adjustment. Your note is still here.");
				setBannerRetry(() => () => void submitEvidenceAdjustment(entryId));
			}
			return;
		} finally {
			setAdjustBusy(false);
		}
		if (saved) await refreshAfterSave("Learning history updated.");
	}

	async function updateWatchpoint(id: string, status: "active" | "resolved" | "dismissed") {
		setBusyMutationId(id);
		setBanner(null);
		setBannerRetry(null);
		const successMsg = status === "resolved" ? "Weak spot marked resolved." : "Weak spot reopened.";
		let saved = false;
		try {
			const res = await fetch("/api/learner/memory", {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ kind: "watchpoint", id, status }),
			});
			if (!res.ok) {
				const data = (await res.json().catch(() => ({}))) as { error?: string };
				setBanner(data.error ?? "Could not update weak spot status. Please try again.");
				setBannerRetry(() => () => void updateWatchpoint(id, status));
				return;
			}
			saved = true;
			setBanner(successMsg);
		} catch {
			if (!saved) {
				setBanner("Network error updating weak spot. Please try again.");
				setBannerRetry(() => () => void updateWatchpoint(id, status));
			}
			return;
		} finally {
			setBusyMutationId(null);
		}
		if (saved) await refreshAfterSave(successMsg);
	}

	async function updateStudyNote(id: string, action: "confirm" | "archive") {
		setBusyMutationId(id);
		setBanner(null);
		setBannerRetry(null);
		const successMsg = action === "confirm" ? "Study note confirmed." : "Study note dismissed.";
		let saved = false;
		try {
			const res = await fetch("/api/learner/memory", {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ kind: "observation", id, [action]: true }),
			});
			if (!res.ok) {
				const data = (await res.json().catch(() => ({}))) as { error?: string };
				setBanner(data.error ?? "Could not update study note. Please try again.");
				setBannerRetry(() => () => void updateStudyNote(id, action));
				return;
			}
			saved = true;
			setBanner(successMsg);
		} catch {
			if (!saved) {
				setBanner("Network error updating study note. Please try again.");
				setBannerRetry(() => () => void updateStudyNote(id, action));
			}
			return;
		} finally {
			setBusyMutationId(null);
		}
		if (saved) await refreshAfterSave(successMsg);
	}

	async function confirmMerge(sourceId: string) {
		if (!mergeTargetId || mergeTargetId === sourceId) return;
		setBusyMutationId(sourceId);
		setBanner(null);
		setBannerRetry(null);
		let saved = false;
		try {
			const res = await fetch("/api/learner/competencies/merge", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ sourceIds: [sourceId], targetId: mergeTargetId }),
			});
			if (!res.ok) {
				const data = (await res.json().catch(() => ({}))) as { error?: string };
				setBanner(data.error ?? "Could not merge these topics. Please try again.");
				setBannerRetry(() => () => void confirmMerge(sourceId));
				return;
			}
			saved = true;
			setMergeSourceId(null);
			setMergeTargetId("");
			setBanner("Topics merged cleanly.");
		} catch {
			if (!saved) {
				setBanner("Network error merging topics. Please try again.");
				setBannerRetry(() => () => void confirmMerge(sourceId));
			}
			return;
		} finally {
			setBusyMutationId(null);
		}
		if (saved) await refreshAfterSave("Topics merged cleanly.");
	}

	async function deleteTopic(id: string, title: string) {
		setBusyMutationId(id);
		setBanner(null);
		setBannerRetry(null);
		let saved = false;
		try {
			const res = await fetch(`/api/learner/competencies?id=${encodeURIComponent(id)}`, {
				method: "DELETE",
			});
			if (!res.ok) {
				const data = (await res.json().catch(() => ({}))) as { error?: string };
				setBanner(data.error ?? "Could not delete this topic. Please try again.");
				setBannerRetry(() => () => void deleteTopic(id, title));
				return;
			}
			saved = true;
			setDeleteConfirmId(null);
			setBanner(`Removed "${title}" from your Learning Profile.`);
		} catch {
			if (!saved) {
				setBanner("Network error deleting topic. Please try again.");
				setBannerRetry(() => () => void deleteTopic(id, title));
			}
			return;
		} finally {
			setBusyMutationId(null);
		}
		if (saved) await refreshAfterSave(`Removed "${title}" from your Learning Profile.`);
	}

	const isEmpty = snapshot.competencies.length === 0 && snapshot.evidence.length === 0;

	return (
		<div className="study-page flex [&_button]:min-h-11 [&_button]:min-w-11 h-dvh flex-col bg-background text-foreground font-sans">
			<TopBar>
				{returnToPath && (
					<Link
						prefetch={false}
						href={returnToPath}
						aria-label="Back to session"
						className="inline-flex min-h-11 [@media(pointer:coarse)]:min-w-11 shrink-0 items-center justify-center gap-1 rounded-lg border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
					>
						<ArrowLeftIcon aria-hidden="true" className="size-3.5" />
						<span className="max-sm:sr-only">Back to session</span>
					</Link>
				)}
				<h1 className="font-title text-2xl sm:text-3xl tracking-tight truncate">Progress</h1>
				<div className="flex-1" aria-hidden="true" />
				<div className="relative flex shrink-0 items-center gap-1.5" data-memory-menu>
					<Button asChild variant="outline" size="sm" className="min-h-11 gap-1.5">
						<Link prefetch={false} href="/profile" data-testid="memory-open-personal-profile">
							<UserRoundIcon className="size-3.5" aria-hidden="true" />
							<span>Learning Profile</span>
						</Link>
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => openSettings("study")}
						className="min-h-11 gap-1.5"
					>
						<SlidersHorizontalIcon className="size-3.5" />
						<span>Review Speed</span>
					</Button>
					<button
						type="button"
						aria-label="More Learning Profile options"
						aria-expanded={menuOpen}
						onClick={() => setMenuOpen((v) => !v)}
						className="flex size-11 items-center justify-center rounded-lg border border-border/70 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<MoreHorizontalIcon className="size-4" />
					</button>
					{menuOpen && (
						<div className="absolute right-0 top-12 z-30 w-52 rounded-xl border border-border bg-popover p-1.5 shadow-xl space-y-0.5 text-xs">
							<button
								type="button"
								disabled={curatorBusy}
								onClick={() => void runCurator()}
								className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground hover:bg-accent disabled:opacity-50"
							>
								<RefreshCwIcon className={cn("size-3.5", curatorBusy && "animate-spin")} />
								<span>{curatorBusy ? "Updating notes…" : "Update AI study notes"}</span>
							</button>
						</div>
					)}
				</div>
			</TopBar>

			<main className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
				<div className="mx-auto max-w-5xl space-y-5">
					<ProgressNav />
					{curatorBusy && !banner && (
						<p role="status" className="rounded-xl border border-border bg-card px-4 py-2.5 text-sm">
							Updating study notes…
						</p>
					)}
					{banner && (
						<div
							role={bannerRetry ? "alert" : "status"}
							className={cn(
								"flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-2.5 text-sm",
								bannerRetry ? "border-destructive/40 text-destructive" : "border-border text-foreground",
							)}
						>
							<span>{banner}</span>
							<div className="flex items-center gap-2">
								{bannerRetry && (
									<Button type="button" size="sm" className="min-h-11 min-w-11" variant="outline" onClick={bannerRetry}>
										Retry
									</Button>
								)}
								<button
									type="button"
									onClick={() => {
										setBanner(null);
										setBannerRetry(null);
									}}
									className="min-h-11 min-w-11 text-xs text-muted-foreground hover:text-foreground"
								>
									Dismiss
								</button>
							</div>
						</div>
					)}

					{isEmpty ? (
						<div className="mx-auto max-w-2xl py-[10vh] text-center space-y-6">
							<BookOpenCheckIcon className="mx-auto size-12 text-[var(--study-ink)]" />
							<div className="space-y-1.5">
								<h2 className="font-title text-3xl text-foreground">See what you can do on your own</h2>
								<p className="mx-auto max-w-md text-lg text-muted-foreground leading-relaxed">
									As you practice problems or take practice exams, LearnHarness tracks what you can solve without help and when each topic is ready for a quick review.
								</p>
							</div>
							<div className="flex flex-wrap items-center justify-center gap-2 pt-1">
								<Button asChild size="sm" className="study-primary min-h-11">
									<Link prefetch={false} href="/chat/new?mode=practice">Practice Problems</Link>
								</Button>
								<Button asChild size="sm" variant="outline" className="min-h-11">
									<Link prefetch={false} href="/exams">Plan an Exam or Goal</Link>
								</Button>
							</div>
						</div>
					) : (
						<>
							{focusTopicQuery && (
								<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-card px-4 py-2.5 text-xs">
									<span className="text-muted-foreground">
										Viewing context for <strong className="text-foreground">{focusTopicQuery}</strong>
										{subjectFilter ? ` in ${subjectOptions.get(subjectFilter) ?? subjectFilter}` : ""}.
									</span>
									<button
										type="button"
										onClick={() => {
											setFocusTopicQuery(null);
											selectSubject("");
											selectStatus("all");
											updateFilters({ subject: null, due: null, topic: null });
										}}
										className="min-h-11 text-foreground underline underline-offset-2"
									>
										Show all topics
									</button>
								</div>
							)}

							{/* Clean Two-Level Navigation: Row 1 = Single-Row Underlined Tabs, Row 2 = Compact Status Filters + Subject Filter */}
							<div className="space-y-2.5">
								<div
									role="tablist"
									aria-label="Learning Profile views"
									className="flex items-center gap-1 overflow-x-auto"
								>
									{(
										[
											{
												id: "topics",
												label: `Topics (${filteredCompetencies.length})`,
												title: "All tracked topics and their mastery stage",
											},
											{
												id: "improve",
												label: `Weak Spots (${counts.needsPractice})`,
												title: "Specific recurring mistake patterns tracked across your topics",
											},
											{
												id: "history",
												label: "History",
												title: "Chronological ledger of recorded practice checks and exam tasks",
											},
											{
												id: "notes",
												label: `Study Notes (${visibleObservations.length})`,
												title: "Helpful study habits and patterns noticed by your tutor",
											},
										] as const
									).map((t, idx, allTabs) => (
										<button
											key={t.id}
											id={`memory-tab-${t.id}`}
											type="button"
											role="tab"
											title={t.title}
											aria-selected={tab === t.id}
											aria-controls={`memory-panel-${t.id}`}
											tabIndex={tab === t.id ? 0 : -1}
											onClick={() => setTab(t.id)}
											onKeyDown={(e) => {
												let nextIdx: number | null = null;
												if (e.key === "ArrowRight") nextIdx = (idx + 1) % allTabs.length;
												else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + allTabs.length) % allTabs.length;
												else if (e.key === "Home") nextIdx = 0;
												else if (e.key === "End") nextIdx = allTabs.length - 1;
												if (nextIdx === null) return;
												e.preventDefault();
												const nextTab = allTabs[nextIdx]!;
												setTab(nextTab.id);
												requestAnimationFrame(() =>
													document.getElementById(`memory-tab-${nextTab.id}`)?.focus(),
												);
											}}
											className={cn(
												"min-h-11 shrink-0 whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-medium transition-colors",
												tab === t.id
													? "bg-accent text-foreground"
													: "border-transparent text-muted-foreground hover:text-foreground",
											)}
										>
											{t.label}
										</button>
									))}
								</div>

								<div className="flex flex-wrap items-center justify-between gap-2">
									{tab === "topics" ? (
										<div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter topics by mastery stage">
											<span className="text-xs font-medium text-muted-foreground pr-0.5">Topic stage:</span>
												<button
													type="button"
													aria-pressed={statusFilter === "due"}
													onClick={() => setStatusFilter(statusFilter === "due" ? "all" : "due")}
													className={cn(
														"inline-flex min-h-11 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
														statusFilter === "due"
															? "border-foreground/50 bg-accent text-foreground"
															: "border-border/60 bg-card/80 text-muted-foreground hover:border-border hover:text-foreground",
													)}
												>
													<ClockIcon className="size-3.5 shrink-0 text-foreground/80" />
													<span>Due</span>
													<span className="font-mono font-semibold text-foreground tabular-nums">{counts.dueForReview}</span>
												</button>
											{(
												[
													{
														id: "watchpoint" as const,
														label: "Needs Practice",
														hint: "Has an open weak spot to clear without hints",
														count: counts.needsPracticeTopics,
														color: MASTERY_VISUALS.watchpoint.color,
													},
													{
														id: "recall_only" as const,
														label: MASTERY_VISUALS.recall_only.shortLabel,
														hint: MASTERY_VISUALS.recall_only.label,
														count: counts.recalled,
														color: MASTERY_VISUALS.recall_only.color,
													},
													{
														id: "with_hints" as const,
														label: "With Hints",
														hint: "Solved so far with tutor hints",
														count: counts.withHints,
														color: MASTERY_VISUALS.with_hints.color,
													},
													{
														id: "provisional_independent" as const,
														label: "Getting There",
														hint: "Solved once without help — one more spaced check reaches Confident",
														count: counts.gettingThere,
														color: MASTERY_VISUALS.provisional_independent.color,
													},
													{
														id: "consolidated" as const,
														label: "Confident",
														hint: "Verified independently across spaced checks",
														count: counts.confident,
														color: MASTERY_VISUALS.consolidated.color,
													},
												] as const
											)
												.filter((s) => s.count > 0 || statusFilter === s.id)
												.map((stat) => {
													const active = statusFilter === stat.id;
													return (
														<button
															key={stat.id}
															type="button"
															title={stat.hint}
															aria-pressed={active}
															onClick={() => setStatusFilter(statusFilter === stat.id ? "all" : stat.id)}
															className={cn(
																"inline-flex min-h-11 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
																active
																	? "border-foreground/50 bg-accent text-foreground"
																	: "border-border/60 bg-card/80 text-muted-foreground hover:border-border hover:text-foreground",
															)}
														>
															<span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: stat.color }} />
															<span>{stat.label}</span>
															<span className="font-mono font-semibold text-foreground tabular-nums">{stat.count}</span>
														</button>
													);
												})}
											{statusFilter !== "all" && (
												<button
													type="button"
													onClick={() => setStatusFilter("all")}
													className="inline-flex min-h-11 items-center px-2 py-1 text-xs text-muted-foreground underline hover:text-foreground"
												>
													Show all
												</button>
											)}
										</div>
									) : (
										<div />
									)}

									{subjectOptions.size > 0 && (
										<div className="flex flex-wrap items-center gap-1.5">
											<span className="text-xs font-medium text-muted-foreground sm:hidden">Subject:</span>
											<select
												value={subjectFilter}
												aria-label="Filter by subject"
												onChange={(e) => setSubjectFilter(e.target.value)}
												className="sm:hidden min-h-11 rounded-lg border border-border bg-card px-2.5 py-1 text-xs text-foreground"
											>
												<option value="">All Subjects</option>
												{[...subjectOptions].map(([key, label]) => (
													<option key={key} value={key}>
														{label}
													</option>
												))}
											</select>
											<div className="hidden sm:flex flex-wrap items-center gap-1.5">
												<button
													type="button"
													onClick={() => setSubjectFilter("")}
													className={cn(
														"rounded-full border px-3 py-1 text-xs font-medium transition-colors min-h-11",
														!subjectFilter
															? "border-foreground/50 bg-accent text-foreground"
															: "border-border/70 text-muted-foreground hover:text-foreground",
													)}
												>
													All Subjects
												</button>
												{[...subjectOptions].map(([key, label]) => (
													<button
														key={key}
														type="button"
														onClick={() => setSubjectFilter(key)}
														className={cn(
															"rounded-full border px-3 py-1 text-xs font-medium transition-colors min-h-11",
															subjectFilter === key
																? "border-foreground/50 bg-accent text-foreground"
																: "border-border/70 text-muted-foreground hover:text-foreground",
														)}
													>
														{label}
													</button>
												))}
											</div>
										</div>
									)}
								</div>
							</div>

							{/* TAB 1: TOPICS & PROGRESS (all 4 role="tabpanel" elements remain mounted with hidden so aria-controls targets always exist!) */}
							<div
								id="memory-panel-topics"
								role="tabpanel"
								aria-labelledby="memory-tab-topics"
								hidden={tab !== "topics"}
								className="space-y-4"
							>
								{tab === "topics" && (
									<>
									<p className="text-[11px] text-muted-foreground">
										Stages: <strong className="font-medium text-foreground/85">With Hints</strong> (guided) →{" "}
										<strong className="font-medium text-foreground/85">Getting There</strong> (1 solo check) →{" "}
										<strong className="font-medium text-foreground/85">Confident</strong> (2 spaced solo checks)
									</p>
									{filteredCompetencies.length === 0 ? (
										<p className="rounded-xl border border-border/60 bg-card/80 p-5 text-center text-sm text-muted-foreground">
											No topics match this filter yet.
										</p>
									) : (
										groupedCompetencies.map((group) => (
											<section key={group.key} className="space-y-2.5">
												<h2 className="text-xl font-semibold">
													{group.title}
												</h2>
												<div className="space-y-2">
													{group.items.map((comp) => {
														const visual = MASTERY_VISUALS[comp.state.masteryStatus];
														const isDue = comp.state.dueState !== "none";
														const action = recommendedActionForTopic(comp.state.masteryStatus, comp.state.dueState);
														const { label: actionLabel, mode: intent } = action.mode === "teach"
															? { label: "Practice", mode: "practice" as const }
															: action;
														const goalLinks = snapshot.goalLinksByCompetencyId?.[comp.id] ?? [];
														const singleGoalLink = goalLinks.length === 1 ? goalLinks[0] : undefined;
														const launchTeach = (link: (typeof goalLinks)[number], fresh = false) =>
															void launchTargetedPractice({
																key: `${comp.id}:teach:${link.goalId}:${link.nodeId}:${fresh ? "fresh" : "resume"}`,
																title: `${link.canResume && !fresh ? "Continue Learning" : fresh ? "Start fresh" : "Learn Topic"}: ${link.nodeTitle}`,
																subject: comp.subject,
																topic: comp.topic,
																competencyIds: [comp.id],
																intent: "teach",
																kind: "teach",
																goalId: link.goalId,
																nodeId: link.nodeId,
																...(fresh ? { fresh: true } : {}),
																openingPrompt: buildSessionOpeningPrompt({
																	mode: "teach",
																	topicTitle: link.nodeTitle,
																	subject: comp.subject,
																	goalTitle: link.goalTitle,
																}),
															});
														return (
															<div
																key={comp.id}
																className="border-t border-border/70 py-4 space-y-1"
															>
																<div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
																	<div className="min-w-0 flex-1 space-y-1">
																		<div className="flex flex-wrap items-center gap-2">
																			<span
																				aria-hidden="true"
																				className="size-2.5 shrink-0 rounded-full"
																				style={{ backgroundColor: visual.color }}
																			/>
																			<h3 className="text-lg font-semibold text-foreground">
																				{comp.title}
																			</h3>
																			{group.key === "__due__" && (
																				<span className="text-xs text-muted-foreground">· {comp.subject}</span>
																			)}
																			<span
																				className="rounded-full border px-2 py-0.5 text-[11px] font-medium text-foreground"
																				style={{
																					backgroundColor: visual.softBg,
																					borderColor: visual.softBorder,
																				}}
																			>
																				{MASTERY_STATUS_LABELS[comp.state.masteryStatus]}
																			</span>
																		</div>
																		<p className="pl-4.5 text-xs text-muted-foreground">
																			{comp.state.dueState === "blind_retest_due"
																				? comp.state.masteryStatus === "watchpoint"
																					? "Try one fresh problem without hints to clear this open weak spot"
																					: comp.state.dueReason ?? "Try a fresh problem without help to confirm mastery"
																				: comp.state.dueState === "refresh_due"
																					? `Solved without help ${comp.state.independentProofCount} time${comp.state.independentProofCount === 1 ? "" : "s"} — short refresher to keep it fresh`
																					: comp.state.masteryStatus === "provisional_independent"
																						? "Solved once without help — 1 more unassisted check to reach Confident"
																						: comp.state.masteryStatus === "consolidated"
																							? `Solved without help ${comp.state.independentProofCount} times`
																							: comp.state.masteryStatus === "with_hints"
																								? "Solved with hints so far — try one without hints next"
																								: comp.state.masteryStatus === "watchpoint"
																									? "Recurring mistake pattern flagged for practice"
																									: "Not practiced yet"}
																			{isDue && group.key !== "__due__" && (
																				<span className="font-medium text-foreground"> · Due now</span>
																			)}
																		</p>
																	</div>
																	<div className="flex flex-wrap items-center gap-1.5 max-sm:self-start shrink-0">
																	<FlashcardLink from="topic" id={comp.id} />
																	<Button
																		type="button"
																		size="sm"
																		variant="outline"
																		disabled={launchingId === comp.id}
																		onClick={() =>
																			void launchTargetedPractice({
																				key: comp.id,
																				title: `${actionLabel}: ${comp.title}`,
																				subject: comp.subject,
																				topic: comp.topic,
																				competencyIds: [comp.id],
																				...(singleGoalLink ? { goalId: singleGoalLink.goalId, nodeId: singleGoalLink.nodeId } : {}),
																				intent,
																				openingPrompt: buildSessionOpeningPrompt({
																					mode: intent,
																					topicTitle: comp.title,
																					subject: comp.subject,
																					goalTitle: singleGoalLink?.goalTitle,
																				}),
																			})
																		}
																		className="min-h-11 max-sm:self-start shrink-0 gap-1.5 border-[var(--study-ink)] text-[var(--study-ink)]"
																	>
																		<DumbbellIcon className="size-3.5" />
																		<span>{launchingId === comp.id ? "Starting…" : actionLabel}</span>
																	</Button>
																	{singleGoalLink && (
																		<>
																			<Button
																				type="button"
																				size="sm"
																				variant="outline"
																				disabled={launchingId === `${comp.id}:teach:${singleGoalLink.goalId}:${singleGoalLink.nodeId}:resume`}
																				onClick={() => launchTeach(singleGoalLink)}
																				className="min-h-11 gap-1.5"
																			>
																				<span>{singleGoalLink.canResume ? "Continue Learning" : "Learn Topic"}</span>
																			</Button>
																			{singleGoalLink.canResume && (
																				<Button
																					type="button"
																					size="sm"
																					variant="ghost"
																					disabled={launchingId === `${comp.id}:teach:${singleGoalLink.goalId}:${singleGoalLink.nodeId}:fresh`}
																					onClick={() => launchTeach(singleGoalLink, true)}
																					className="min-h-11"
																				>
																					<span>Start fresh</span>
																				</Button>
																			)}
																		</>
																	)}
																	</div>
																</div>

																<details className="group pl-4.5 text-xs text-muted-foreground">
																	<summary className="flex min-h-11 w-full cursor-pointer list-none select-none items-center gap-1.5 py-1.5 hover:text-foreground [&::-webkit-details-marker]:hidden">
																		<ChevronDownIcon className="size-3.5 transition-transform group-open:rotate-180" />
																		<span>Topic details &amp; options</span>
																	</summary>
																	<div className="mt-2 space-y-2 border-t border-border/50 pt-2">
																		<p>{comp.state.explanation}</p>
																		<p>
																			Recorded checks: {comp.state.totalEvidenceCount} · Solved without help:{" "}
																			{comp.state.independentProofCount}
																			{comp.state.lastEvidenceAt
																				? ` · Last practiced: ${formatShortDate(comp.state.lastEvidenceAt)}`
																				: ""}
																		</p>
																		{goalLinks.length > 1 && (
																			<div className="space-y-1.5">
																				{goalLinks.map((link) => (
																					<div key={`${link.goalId}:${link.nodeId}`} className="flex flex-wrap items-center gap-1.5">
																						<span className="text-xs font-medium text-foreground">{link.goalTitle} · {link.nodeTitle}:</span>
																						<Button
																							type="button"
																							size="sm"
																							variant="outline"
																							disabled={launchingId === `${comp.id}:teach:${link.goalId}:${link.nodeId}:resume`}
																							onClick={() => launchTeach(link)}
																							className="min-h-11 px-2.5 text-xs"
																						>
																							{link.canResume ? "Continue Learning" : "Learn Topic"}
																						</Button>
																						{link.canResume && (
																							<Button
																								type="button"
																								size="sm"
																								variant="ghost"
																								disabled={launchingId === `${comp.id}:teach:${link.goalId}:${link.nodeId}:fresh`}
																								onClick={() => launchTeach(link, true)}
																								className="min-h-11 px-2.5 text-xs"
																							>
																								Start fresh
																							</Button>
																						)}
																					</div>
																				))}
																			</div>
																		)}
																		<div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1">
																			{subjectCompetencies.length > 1 && (
																				mergeSourceId === comp.id ? (
																					<div className="flex flex-wrap items-center gap-2">
																						<select
																							value={mergeTargetId}
																							onChange={(e) => setMergeTargetId(e.target.value)}
																							aria-label="Target topic to merge into"
																							className="min-h-11 rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground"
																						>
																							<option value="">Choose target topic…</option>
																							{subjectCompetencies
																								.filter((other) => other.id !== comp.id)
																								.map((other) => (
																									<option key={other.id} value={other.id}>
																										{other.subject}: {other.title}
																									</option>
																								))}
																						</select>
																						<Button
																							type="button"
																							size="xs"
																							disabled={!mergeTargetId}
																							onClick={() => void confirmMerge(comp.id)}
																							className="[@media(pointer:coarse)]:min-h-11"
																						>
																							Confirm Merge
																						</Button>
																						<button
																							type="button"
																							onClick={() => setMergeSourceId(null)}
																							className="min-h-11 rounded-md px-2 text-xs hover:text-foreground"
																						>
																							Cancel
																						</button>
																					</div>
																				) : (
																					<button
																						type="button"
																						onClick={() => {
																							setDeleteConfirmId(null);
																							setMergeSourceId(comp.id);
																							setMergeTargetId("");
																						}}
																						className="inline-flex min-h-11 items-center gap-1 text-xs text-muted-foreground hover:text-foreground underline"
																					>
																						<MergeIcon className="size-3" />
																						<span>Combine with a duplicate topic</span>
																					</button>
																				)
																			)}

																			{deleteConfirmId === comp.id ? (
																				<div className="flex flex-wrap items-center gap-2">
																					<span className="text-xs text-destructive">Delete this topic?</span>
																					<Button
																						type="button"
																						size="xs"
																						variant="destructive"
																						disabled={busyMutationId === comp.id}
																						onClick={() => void deleteTopic(comp.id, comp.title)}
																						className="[@media(pointer:coarse)]:min-h-11"
																					>
																						{busyMutationId === comp.id ? "Deleting…" : "Yes, Delete"}
																					</Button>
																					<button
																						type="button"
																						onClick={() => setDeleteConfirmId(null)}
																						className="min-h-11 rounded-md px-2 text-xs hover:text-foreground"
																					>
																						Cancel
																					</button>
																				</div>
																			) : (
																				<button
																					type="button"
																					data-testid={`delete-topic-${comp.id}`}
																					onClick={() => {
																						setMergeSourceId(null);
																						setDeleteConfirmId(comp.id);
																					}}
																					className="inline-flex min-h-11 items-center gap-1 text-xs text-muted-foreground hover:text-destructive underline"
																				>
																					<Trash2Icon className="size-3" />
																					<span>Delete topic</span>
																				</button>
																			)}
																		</div>
																	</div>
																</details>
															</div>
														);
													})}
												</div>
											</section>
										))
									)}
									</>
								)}
							</div>

							{/* TAB 2: WEAK SPOTS (Watchpoints) */}
							<div
								id="memory-panel-improve"
								role="tabpanel"
								aria-labelledby="memory-tab-improve"
								hidden={tab !== "improve"}
								className="space-y-4"
							>
								{tab === "improve" && (
									<>
									<div className="flex flex-wrap items-center justify-between gap-2">
										<p className="text-sm text-muted-foreground">
											Recurring slip-ups worth a short focused practice round.
										</p>
										<label className="inline-flex min-h-11 shrink-0 items-center gap-2.5 rounded-lg px-2 -mx-2 text-xs text-muted-foreground cursor-pointer hover:text-foreground">
											<input
												type="checkbox"
												checked={showResolvedWp}
												onChange={(e) => setShowResolvedWp(e.target.checked)}
												className="size-4 accent-foreground"
											/>
											<span>Show resolved</span>
										</label>
									</div>

									{filteredWatchpoints.length === 0 ? (
										<div className="rounded-xl border border-border/60 bg-card/85 p-6 text-center text-sm text-muted-foreground">
											No active weak spots right now. Keep practicing to stay sharp!
										</div>
									) : (
										<div className="space-y-2.5">
											{filteredWatchpoints.map((wp) => (
												<div
													key={wp.id}
													className={cn(
														"rounded-xl border border-border/60 bg-card/85 p-4 space-y-2.5",
														wp.status !== "active" && "opacity-75",
													)}
												>
													<div className="flex flex-wrap items-start justify-between gap-3">
														<div className="min-w-0 flex-1 space-y-1">
															<p className="text-xs font-medium text-muted-foreground">
																{wp.subject} · {wp.topic}
															</p>
															<h3 className="text-lg font-semibold text-foreground">{wp.title}</h3>
															<p className="text-sm text-muted-foreground leading-relaxed">{wp.pattern}</p>
														</div>
														<div className="flex flex-wrap items-center gap-2">
															{wp.status === "active" ? (
																<>
																	{wp.missClass === "cue" && <FlashcardLink from="watchpoint" id={wp.id} />}
																	<Button
																		type="button"
																		size="sm"
																		disabled={launchingId === wp.id}
																		onClick={() =>
																			void launchTargetedPractice({
																				key: wp.id,
																				title: wp.missClass === "structural" ? `Explain: ${wp.topic}` : `Practice Weak Spots: ${wp.topic}`,
																				subject: wp.subject,
																				topic: wp.topic,
																				competencyIds: wp.competencyIds,
																				...goalLinkForCompetencies(wp.competencyIds),
																				hiddenWatchpointIds: [wp.id],
																				kind: wp.missClass === "structural" ? "teach" : "practice",
																				intent: wp.missClass === "structural" ? "teach" : "contrast_drill",
																				openingPrompt: buildSessionOpeningPrompt({
																					mode: wp.missClass === "structural" ? "teach" : "contrast_drill",
																					topicTitle: wp.topic,
																					subject: wp.subject,
																					languageContext: [wp.title, wp.pattern],
																				}),
																			})
																		}
																		className="min-h-11"
																	>
																		{launchingId === wp.id ? "Starting…" : wp.missClass === "structural" ? "Get an explanation" : "Practice Weak Spots"}
																	</Button>
																	<Button
																		type="button"
																		size="sm"
																		variant="outline"
																		disabled={busyMutationId === wp.id}
																		onClick={() => void updateWatchpoint(wp.id, "resolved")}
																		className="min-h-11"
																	>
																		{busyMutationId === wp.id ? "Saving…" : "Mark Resolved"}
																	</Button>
																</>
															) : (
																<Button
																	type="button"
																	size="sm"
																	variant="outline"
																	disabled={busyMutationId === wp.id}
																	onClick={() => void updateWatchpoint(wp.id, "active")}
																	className="min-h-11 text-xs"
																>
																	{busyMutationId === wp.id ? "Saving…" : "Reopen"}
																</Button>
															)}
														</div>
													</div>
													<details className="group text-xs text-muted-foreground">
														<summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 hover:text-foreground [&::-webkit-details-marker]:hidden">
															<ChevronDownIcon className="size-3.5 transition-transform group-open:rotate-180" />
															<span>Details</span>
														</summary>
														<p className="mt-1.5">
															Status: {wp.status} · Based on {wp.evidenceIds.length} attempt
															{wp.evidenceIds.length === 1 ? "" : "s"} · Added {formatShortDate(wp.createdAt)}
														</p>
													</details>
												</div>
											))}
										</div>
									)}
									</>
								)}
							</div>

							{/* TAB 3: LEARNING HISTORY (Evidence Ledger) */}
							<div
								id="memory-panel-history"
								role="tabpanel"
								aria-labelledby="memory-tab-history"
								hidden={tab !== "history"}
								className="space-y-4"
							>
								{tab === "history" && (
									<>
									<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
										<span>
											Every practice check and exam question recorded for your profile. You can ask AI to re-check, adjust, or exclude any item.
										</span>
										{excludedEvidenceCount > 0 && (
											<label className="inline-flex min-h-11 shrink-0 items-center gap-2.5 rounded-lg px-2 -mx-2 cursor-pointer text-foreground hover:bg-accent/50">
												<input
													type="checkbox"
													checked={showExcludedHistory}
													onChange={(e) => setShowExcludedHistory(e.target.checked)}
													className="size-4 accent-foreground"
												/>
												<span>Show excluded ({excludedEvidenceCount})</span>
											</label>
										)}
									</div>

									{visibleEvidence.length === 0 ? (
										<p className="rounded-xl border border-border/60 bg-card/85 p-5 text-center text-sm text-muted-foreground">
											No learning history recorded yet.
										</p>
									) : (
										<div className="space-y-2.5">
											{visibleEvidence.map((entry) => {
												const excluded = isEvidenceExcluded(entry);
												const eff = effectiveAssessmentOf(entry);
												const isEditing = editingEvidenceId === entry.id;

												return (
													<div
														key={entry.id} id={"evidence-" + entry.id}
														className={cn(
															"rounded-xl border bg-card/85 px-4 py-3.5 space-y-2",
															excluded ? "border-dashed border-border/80 bg-card/55" : "border-border/60",
														)}
													>
														<div className="flex flex-wrap items-center justify-between gap-2">
															<div className="min-w-0">
																<div className="flex flex-wrap items-center gap-2">
																	<p className="text-sm font-semibold text-foreground">{entry.topic}</p>
																	<span className="text-xs text-muted-foreground">{entry.subject}</span>
																	{excluded && (
																		<span className="rounded-full border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground">
																			Excluded from progress
																		</span>
																	)}
																	{eff.wasAdjusted && !excluded && (
																		<span className="rounded-full border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground">
																			Updated
																		</span>
																	)}
																</div>
																<p className="mt-0.5 text-xs text-muted-foreground">
																	{attemptQualification(entry) ?? formatAttemptSummary(eff.assessment.outcome, eff.assessment.rung)} ·{" "}
																	{formatShortDate(entry.at)}
																</p>
															</div>
															<span className="rounded-full border border-border/70 bg-background/70 px-2.5 py-0.5 text-xs text-muted-foreground">
																{FRIENDLY_GRADING_LABELS[eff.assessment.gradingMethod] ?? GRADING_METHOD_LABELS[eff.assessment.gradingMethod]}
															</span>
														</div>

														<p className="text-sm text-muted-foreground leading-relaxed">{eff.assessment.verdict}</p>

														<details className="group text-xs text-muted-foreground">
															<summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 hover:text-foreground [&::-webkit-details-marker]:hidden">
																<ChevronDownIcon className="size-3.5 transition-transform group-open:rotate-180" />
																<span>Details &amp; correction options</span>
															</summary>
															<div className="mt-2.5 space-y-3 border-t border-border/50 pt-2.5">
																<div className="space-y-1">
																	<p>
																		<strong className="text-foreground">Question:</strong> {entry.promptSummary}
																	</p>
																	<Link className="inline-flex min-h-11 items-center underline" href={"/progress/errors?entry="+encodeURIComponent(entry.id)}>Record an error</Link>
																	{entry.learnerAnswerSummary && (
																		<p>
																			<strong className="text-foreground">Your answer:</strong>{" "}
																			{entry.learnerAnswerSummary}
																		</p>
																	)}
																</div>

																{entry.adjustments.length > 0 && (
																	<div className="space-y-1 rounded-lg border border-border/50 bg-background/60 p-2.5">
																		<p className="font-medium text-foreground">Correction history</p>
																		{entry.adjustments.map((adj) => (
																			<p key={adj.id}>
																				• {formatShortDate(adj.at)} — {ACTION_LABELS[adj.action] ?? adj.action} ({REASON_LABEL_MAP[adj.reasonCategory] ?? adj.reasonCategory})
																				{adj.note ? `: ${adj.note}` : ""}
																			</p>
																		))}
																	</div>
																)}

																{isEditing ? (
																	<div className="space-y-2.5 rounded-xl border border-border bg-background p-3">
																		<div className="flex flex-wrap gap-2">
																			{(
																				[
																					{ id: "re_evaluate", label: "Clarify & Ask AI to Re-check" },
																					{ id: "override", label: "Adjust Result Manually" },
																					{ id: "exclude", label: "Exclude from Progress" },
																				] as const
																			).map((opt) => (
																				<button
																					key={opt.id}
																					type="button"
																					onClick={() => setAdjustAction(opt.id)}
																					className={cn(
																						"rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
																						adjustAction === opt.id
																							? "border-foreground bg-accent text-foreground"
																							: "border-border text-muted-foreground hover:text-foreground",
																					)}
																				>
																					{opt.label}
																				</button>
																			))}
																		</div>

																		<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
																			<label className="space-y-1">
																				<span className="block text-[11px] font-medium">Reason</span>
																				<select
																					value={adjustReason}
																					onChange={(e) => setAdjustReason(e.target.value as AdjustmentReasonCategory)}
																					className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-foreground"
																				>
																					{REASON_OPTIONS.map((r) => (
																						<option key={r.value} value={r.value}>
																							{r.label}
																						</option>
																					))}
																				</select>
																			</label>

																			{adjustAction === "override" && (
																				<label className="space-y-1">
																					<span className="block text-[11px] font-medium">Updated result</span>
																					<div className="flex gap-1.5">
																						<select
																							value={overrideOutcome}
																							onChange={(e) => setOverrideOutcome(e.target.value as EvidenceOutcome)}
																							className="flex-1 rounded-lg border border-border bg-card px-2 py-1.5 text-xs text-foreground"
																						>
																							<option value="solved">Solved</option>
																							<option value="solved_with_hints">Solved with Hints</option>
																							<option value="partial">Partially Solved</option>
																							<option value="incorrect">Needs Review</option>
																						</select>
																						<select
																							value={overrideRung}
																							onChange={(e) => setOverrideRung(e.target.value as PracticeRung)}
																							className="rounded-lg border border-border bg-card px-2 py-1.5 text-xs text-foreground"
																						>
																							<option value="R0">Without Help</option>
																							<option value="R2">With a Hint</option>
																							<option value="R3">With Hints</option>
																						</select>
																					</div>
																				</label>
																			)}
																		</div>

																		<textarea
																			rows={2}
																			value={adjustNote}
																			onChange={(e) => setAdjustNote(e.target.value)}
																			placeholder="Explain what should be re-checked or why you're adjusting this result…"
																			className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground/60"
																		/>

																		<div className="flex items-center gap-2">
																			<Button
																				type="button"
																				size="xs"
																				disabled={adjustBusy}
																				onClick={() => void submitEvidenceAdjustment(entry.id)}
																			>
																				{adjustBusy ? "Saving…" : "Save Update"}
																			</Button>
																			<Button
																				type="button"
																				size="xs"
																				variant="outline"
																				onClick={() => setEditingEvidenceId(null)}
																			>
																				Cancel
																			</Button>
																		</div>
																	</div>
																) : (
																	<div className="flex flex-wrap gap-2">
																		<Button
																			type="button"
																			size="xs"
																			variant="outline"
																			onClick={() => {
																				setEditingEvidenceId(entry.id);
																				setAdjustAction("re_evaluate");
																				setAdjustNote("");
																			}}
																		>
																			Something look wrong? Re-check or adjust
																		</Button>
																	</div>
																)}
															</div>
														</details>
													</div>
												);
											})}
										</div>
									)}

									{snapshot.adjustmentStats.totalAdjustedEvidence > 0 && (
										<details className="group rounded-xl border border-border/50 bg-card/50 px-4 py-3 text-xs text-muted-foreground">
											<summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
												<span>
													Correction summary ({snapshot.adjustmentStats.totalAdjustedEvidence} of{" "}
													{snapshot.evidence.length} adjusted)
												</span>
												<ChevronDownIcon className="size-3.5 shrink-0 transition-transform group-open:rotate-180" />
											</summary>
											<div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4 border-t border-border/50 pt-2">
												<div>
													<span className="block text-[11px]">Adjusted</span>
													<strong className="text-sm text-foreground">
														{Math.round(snapshot.adjustmentStats.userAdjustmentRate * 100)}%
													</strong>
												</div>
												<div>
													<span className="block text-[11px]">Excluded</span>
													<strong className="text-sm text-foreground">{snapshot.adjustmentStats.excludedCount}</strong>
												</div>
												<div>
													<span className="block text-[11px]">Adjusted by You</span>
													<strong className="text-sm text-foreground">{snapshot.adjustmentStats.overriddenCount}</strong>
												</div>
												<div>
													<span className="block text-[11px]">AI Re-checked</span>
													<strong className="text-sm text-foreground">{snapshot.adjustmentStats.reevaluatedCount}</strong>
												</div>
											</div>
										</details>
									)}
									</>
								)}
							</div>

							{/* TAB 4: STUDY NOTES */}
							<div
								id="memory-panel-notes"
								role="tabpanel"
								aria-labelledby="memory-tab-notes"
								hidden={tab !== "notes"}
								className="space-y-3"
							>
								{tab === "notes" && (
									<>
									<p className="text-sm text-muted-foreground">
										Helpful learning patterns noticed across your sessions. Confirm notes you want your tutor to keep remembering.
										{" "}<Link href="/profile#suggestions" className="underline">Review suggestions and preferences</Link>
									</p>
									{visibleObservations.length === 0 ? (
										<div className="rounded-xl border border-border/60 bg-card/85 p-6 text-center space-y-2">
											<SparklesIcon className="mx-auto size-6 text-muted-foreground" />
											<p className="text-sm text-muted-foreground">
												No study notes yet — they appear automatically after a few practice sessions.
											</p>
										</div>
									) : (
										visibleObservations.map((obs) => (
											<div key={obs.id} className="rounded-xl border border-border/60 bg-card/85 p-4 space-y-2">
												<div className="flex flex-wrap items-start justify-between gap-3">
													<div className="space-y-1 flex-1 min-w-0">
														<p className="text-xs font-medium text-muted-foreground">
															{obs.subject ?? "General"}
															{obs.status === "confirmed" && obs.userConfirmed ? " · Confirmed" : " · Suggested"}
															{" · Updated "}
															<time dateTime={obs.updatedAt}>{formatShortDate(obs.updatedAt)}</time>
														</p>
														<p className="text-sm text-foreground leading-relaxed">{obs.statement}</p>
													</div>
													<div className="flex items-center gap-2">
														{(!obs.userConfirmed || obs.status !== "confirmed") && (
															<Button
																type="button"
																size="xs"
																disabled={busyMutationId === obs.id}
																onClick={() => void updateStudyNote(obs.id, "confirm")}
																className="gap-1"
															>
																<CheckCircle2Icon className="size-3.5" />
																<span>{busyMutationId === obs.id ? "Saving…" : "Keep"}</span>
															</Button>
														)}
														<Button
															type="button"
															size="xs"
															variant="outline"
															disabled={busyMutationId === obs.id}
															onClick={() => void updateStudyNote(obs.id, "archive")}
														>
															Dismiss
														</Button>
													</div>
												</div>
												<details className="group text-xs text-muted-foreground">
													<summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 hover:text-foreground [&::-webkit-details-marker]:hidden">
														<ChevronDownIcon className="size-3.5 transition-transform group-open:rotate-180" />
														<span>Details</span>
													</summary>
													<p className="mt-1.5">
														<strong className="text-foreground">When to revisit:</strong> {obs.falsificationCondition}
													</p>
													{obs.expiresAt && obs.status !== "confirmed" && (
														<p className="mt-0.5">Auto-expires: {formatShortDate(obs.expiresAt)}</p>
													)}
												</details>
											</div>
										))
									)}
									</>
								)}
							</div>
						</>
					)}
				</div>
			</main>
		</div>
	);
}
