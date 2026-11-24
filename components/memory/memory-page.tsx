"use client";

/**
 * M1 Student-Friendly Learning Profile Page (/memory).
 *
 * Uses calm, approachable student terminology (Addendum v1.2):
 * - Learning Profile, Topics & Progress, Topics to Improve, Learning History, Study Notes
 * - Confident, Getting There, With Hints, Needs Practice, Not Started
 * - Check My Knowledge, Practice Weak Spots, Without Help / With Hints
 * - Progressive disclosure (`Show details`) for audit trails, corrections, and technical metadata.
 */

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	BookOpenCheckIcon,
	CheckCircle2Icon,
	ChevronDownIcon,
	DumbbellIcon,
	MergeIcon,
	RefreshCwIcon,
	SparklesIcon,
} from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { useServerEvent, useServerResync } from "@/components/server-events";
import {
	DUE_STATE_LABELS,
	GRADING_METHOD_LABELS,
	MASTERY_STATUS_LABELS,
	effectiveAssessmentOf,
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
	solved_with_hints: "Solved with Hints",
	partial: "Partially Solved",
	incorrect: "Needs Review",
	surrendered: "Needed Walkthrough",
	moved_on: "Moved On",
	dismissed: "Skipped",
	ungraded: "Submitted (Ungraded)",
};

const ACTION_LABELS: Record<"exclude" | "override" | "re_evaluate", string> = {
	exclude: "Excluded",
	override: "Corrected by you",
	re_evaluate: "AI re-checked",
};

const REASON_LABEL_MAP: Record<AdjustmentReasonCategory, string> = {
	typo: "Typo or misclick",
	ui_issue: "App or input issue",
	misinterpreted: "Answer was misunderstood",
	off_topic: "Off-topic / testing",
	unfair_grading: "Grading felt unfair",
	other: "Other reason",
};

function statusDotColor(status: MasteryStatus): string {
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

export function MemoryPage({ initialSnapshot }: { initialSnapshot: LearnerMemorySnapshot }) {
	const router = useRouter();
	const [snapshot, setSnapshot] = useState<LearnerMemorySnapshot>(initialSnapshot);
	const [tab, setTab] = useState<TabId>("topics");
	const [subjectFilter, setSubjectFilter] = useState<string>("all");
	const [showResolvedWp, setShowResolvedWp] = useState(false);
	const [curatorBusy, setCuratorBusy] = useState(false);
	const [banner, setBanner] = useState<string | null>(null);
	const [launchingId, setLaunchingId] = useState<string | null>(null);

	// Correction form state keyed by evidence ID
	const [editingEvidenceId, setEditingEvidenceId] = useState<string | null>(null);
	const [adjustAction, setAdjustAction] = useState<"exclude" | "override" | "re_evaluate">("exclude");
	const [adjustReason, setAdjustReason] = useState<AdjustmentReasonCategory>("misinterpreted");
	const [adjustNote, setAdjustNote] = useState("");
	const [overrideOutcome, setOverrideOutcome] = useState<EvidenceOutcome>("solved");
	const [overrideRung, setOverrideRung] = useState<PracticeRung>("R0");
	const [adjustBusy, setAdjustBusy] = useState(false);

	// Merge duplicate topic state
	const [mergeSourceId, setMergeSourceId] = useState<string | null>(null);
	const [mergeTargetId, setMergeTargetId] = useState<string>("");

	const refresh = useCallback(async () => {
		const res = await fetch("/api/learner/memory", { cache: "no-store" });
		if (res.ok) setSnapshot((await res.json()) as LearnerMemorySnapshot);
	}, []);

	useServerEvent("learner-memory-changed", () => void refresh());
	useServerResync(() => void refresh());

	const filteredCompetencies = useMemo(
		() =>
			snapshot.competencies.filter(
				(c) => !c.archived && !c.mergedIntoId && (subjectFilter === "all" || c.subject === subjectFilter),
			),
		[snapshot.competencies, subjectFilter],
	);

	const groupedCompetencies = useMemo(() => {
		const map = new Map<string, typeof filteredCompetencies>();
		for (const c of filteredCompetencies) {
			const list = map.get(c.subject) ?? [];
			list.push(c);
			map.set(c.subject, list);
		}
		return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
	}, [filteredCompetencies]);

	const filteredWatchpoints = useMemo(
		() =>
			snapshot.watchpoints.filter(
				(w) =>
					(showResolvedWp || w.status === "active") &&
					(subjectFilter === "all" || w.subject === subjectFilter),
			),
		[snapshot.watchpoints, showResolvedWp, subjectFilter],
	);

	const filteredEvidence = useMemo(
		() =>
			snapshot.evidence
				.filter((e) => subjectFilter === "all" || e.subject === subjectFilter)
				.slice()
				.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
		[snapshot.evidence, subjectFilter],
	);

	const visibleObservations = useMemo(
		() =>
			snapshot.observations.filter(
				(o) =>
					o.status !== "archived" &&
					(subjectFilter === "all" || !o.subject || o.subject === subjectFilter),
			),
		[snapshot.observations, subjectFilter],
	);

	const counts = useMemo(() => {
		const activeComps = snapshot.competencies.filter((c) => !c.archived && !c.mergedIntoId);
		return {
			confident: activeComps.filter((c) => c.state.masteryStatus === "consolidated").length,
			gettingThere: activeComps.filter((c) => c.state.masteryStatus === "provisional_independent").length,
			needsPractice: snapshot.watchpoints.filter((w) => w.status === "active").length,
			dueForReview: activeComps.filter((c) => c.state.dueState !== "none").length,
		};
	}, [snapshot]);

	async function launchTargetedPractice(opts: {
		key: string;
		title: string;
		subject: string;
		topic: string;
		competencyIds: string[];
		hiddenWatchpointIds?: string[];
		intent: SessionIntent;
		openingPrompt: string;
	}) {
		setLaunchingId(opts.key);
		setBanner(null);
		try {
			const res = await fetch("/api/chats", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					title: opts.title,
					kind: "practice",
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
				setBanner("Could not start a practice session. Please try again.");
				return;
			}
			const created = (await res.json()) as { id: string };
			stashOpeningPrompt(created.id, opts.openingPrompt);
			router.push(`/chat/${created.id}`);
		} finally {
			setLaunchingId(null);
		}
	}

	async function runCurator() {
		setCuratorBusy(true);
		setBanner(null);
		try {
			const res = await fetch("/api/learner/curator/run", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ force: true }),
			});
			const data = (await res.json().catch(() => ({}))) as { summary?: string; error?: string };
			if (!res.ok) {
				setBanner(data.error ?? "Configure a provider and model in Settings to refresh AI study notes.");
			} else {
				setBanner(data.summary ?? "Learning profile updated.");
				await refresh();
			}
		} finally {
			setCuratorBusy(false);
		}
	}

	async function submitEvidenceAdjustment(entryId: string) {
		setAdjustBusy(true);
		setBanner(null);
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
				setBanner(data.error ?? "Could not update this learning history item.");
				return;
			}
			setEditingEvidenceId(null);
			setAdjustNote("");
			await refresh();
		} finally {
			setAdjustBusy(false);
		}
	}

	async function updateWatchpoint(id: string, status: "active" | "resolved" | "dismissed") {
		const res = await fetch("/api/learner/memory", {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind: "watchpoint", id, status }),
		});
		if (res.ok) await refresh();
	}

	async function updateStudyNote(id: string, action: "confirm" | "archive") {
		const res = await fetch("/api/learner/memory", {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind: "observation", id, [action]: true }),
		});
		if (res.ok) await refresh();
	}

	async function confirmMerge(sourceId: string) {
		if (!mergeTargetId || mergeTargetId === sourceId) return;
		const res = await fetch("/api/learner/competencies/merge", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sourceIds: [sourceId], targetId: mergeTargetId }),
		});
		if (res.ok) {
			setMergeSourceId(null);
			setMergeTargetId("");
			setBanner("Topics merged cleanly.");
			await refresh();
		}
	}

	const isEmpty = snapshot.competencies.length === 0 && snapshot.evidence.length === 0;

	return (
		<div className="flex h-dvh flex-col bg-background text-foreground">
			<TopBar>
				<h1 className="font-title text-3xl tracking-tight max-sm:text-xl truncate">Learning Profile</h1>
				<div className="flex-1" aria-hidden="true" />
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={curatorBusy}
					onClick={() => void runCurator()}
					className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
				>
					<RefreshCwIcon className={cn("size-3.5", curatorBusy && "animate-spin")} />
					<span className="max-sm:hidden">Refresh Insights</span>
				</Button>
			</TopBar>

			<main className="flex-1 overflow-y-auto px-6 py-6 max-sm:px-4">
				<div className="mx-auto max-w-5xl space-y-6">
					{banner && (
						<div
							role="status"
							className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-2.5 text-sm text-foreground"
						>
							<span>{banner}</span>
							<button
								type="button"
								onClick={() => setBanner(null)}
								className="text-xs text-muted-foreground hover:text-foreground"
							>
								Dismiss
							</button>
						</div>
					)}

					{/* Calm Overview Strip: How far along am I? */}
					<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
						<div className="rounded-lg border border-border/70 bg-card p-4">
							<p className="text-xs text-muted-foreground">Confident</p>
							<p className="mt-1 text-2xl font-semibold tabular-nums">{counts.confident}</p>
							<p className="mt-0.5 text-xs text-muted-foreground">Verified independently</p>
						</div>
						<div className="rounded-lg border border-border/70 bg-card p-4">
							<p className="text-xs text-muted-foreground">Getting There</p>
							<p className="mt-1 text-2xl font-semibold tabular-nums">{counts.gettingThere}</p>
							<p className="mt-0.5 text-xs text-muted-foreground">1 check done</p>
						</div>
						<div className="rounded-lg border border-border/70 bg-card p-4">
							<p className="text-xs text-muted-foreground">Topics to Improve</p>
							<p className="mt-1 text-2xl font-semibold tabular-nums">{counts.needsPractice}</p>
							<p className="mt-0.5 text-xs text-muted-foreground">Open weak spots</p>
						</div>
						<div className="rounded-lg border border-border/70 bg-card p-4">
							<p className="text-xs text-muted-foreground">Due for Review</p>
							<p className="mt-1 text-2xl font-semibold tabular-nums">{counts.dueForReview}</p>
							<p className="mt-0.5 text-xs text-muted-foreground">Ready to check</p>
						</div>
					</div>

					{/* Subject Filter + Calm Tab Switcher */}
					<div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
						<div role="tablist" aria-label="Learning Profile views" className="flex flex-wrap gap-1.5">
							{(
								[
									{ id: "topics", label: "Topics & Progress" },
									{ id: "improve", label: `Topics to Improve (${counts.needsPractice})` },
									{ id: "history", label: "Learning History" },
									{ id: "notes", label: "Study Notes" },
								] as const
							).map((t) => (
								<button
									key={t.id}
									type="button"
									role="tab"
									aria-selected={tab === t.id}
									onClick={() => setTab(t.id)}
									className={cn(
										"min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
										tab === t.id
											? "bg-accent text-foreground"
											: "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
									)}
								>
									{t.label}
								</button>
							))}
						</div>

						{snapshot.subjects.length > 0 && (
							<div className="flex flex-wrap items-center gap-1.5">
								<button
									type="button"
									onClick={() => setSubjectFilter("all")}
									className={cn(
										"rounded-full border px-2.5 py-1 text-xs transition-colors",
										subjectFilter === "all"
											? "border-foreground/50 bg-accent text-foreground"
											: "border-border text-muted-foreground hover:text-foreground",
									)}
								>
									All Subjects
								</button>
								{snapshot.subjects.map((subject) => (
									<button
										key={subject}
										type="button"
										onClick={() => setSubjectFilter(subject)}
										className={cn(
											"rounded-full border px-2.5 py-1 text-xs transition-colors",
											subjectFilter === subject
												? "border-foreground/50 bg-accent text-foreground"
												: "border-border text-muted-foreground hover:text-foreground",
										)}
									>
										{subject}
									</button>
								))}
							</div>
						)}
					</div>

					{/* Empty State */}
					{isEmpty ? (
						<div className="rounded-xl border border-border/70 bg-card p-8 text-center space-y-4">
							<BookOpenCheckIcon className="mx-auto size-8 text-muted-foreground" />
							<div className="space-y-1">
								<h2 className="text-lg font-medium">Your Learning Profile builds automatically</h2>
								<p className="mx-auto max-w-md text-sm text-muted-foreground">
									As you practice questions, solve problems, or take practice exams, LearnHarness tracks what you can solve without help and what needs another look.
								</p>
							</div>
							<div className="flex flex-wrap items-center justify-center gap-2 pt-1">
								<Button asChild size="sm">
									<Link href="/chat/new?mode=practice">Start Practice</Link>
								</Button>
								<Button asChild size="sm" variant="outline">
									<Link href="/exams">Set up an Exam or Goal</Link>
								</Button>
							</div>
						</div>
					) : (
						<>
							{/* TAB 1: TOPICS & PROGRESS */}
							{tab === "topics" && (
								<div className="space-y-5">
									{groupedCompetencies.length === 0 ? (
										<p className="text-sm text-muted-foreground">No topics match this subject filter yet.</p>
									) : (
										groupedCompetencies.map(([subject, items]) => (
											<section key={subject} className="space-y-2.5">
												<h2 className="text-xs font-medium uppercase tracking-widest text-muted-foreground">
													{subject}
												</h2>
												<div className="space-y-2">
													{items.map((comp) => {
														const isDue = comp.state.dueState !== "none";
														const actionLabel =
															comp.state.dueState === "blind_retest_due"
																? "Check My Knowledge"
																: comp.state.masteryStatus === "watchpoint"
																	? "Practice Weak Spots"
																	: "Practice";
														const intent: SessionIntent =
															comp.state.dueState === "blind_retest_due"
																? "blind_retest"
																: comp.state.masteryStatus === "watchpoint"
																	? "contrast_drill"
																	: "practice";
														return (
															<div
																key={comp.id}
																className="rounded-lg border border-border/70 bg-card px-4 py-3 space-y-2"
															>
																<div className="flex flex-wrap items-center justify-between gap-3">
																	<div className="min-w-0 flex-1">
																		<div className="flex items-center gap-2">
																			<span
																				aria-hidden="true"
																				className="size-2.5 shrink-0 rounded-full"
																				style={{ backgroundColor: statusDotColor(comp.state.masteryStatus) }}
																			/>
																			<h3 className="font-medium text-foreground">{comp.title}</h3>
																		</div>
																		<p className="mt-0.5 text-xs text-muted-foreground">
																			{MASTERY_STATUS_LABELS[comp.state.masteryStatus]}
																			{comp.state.masteryStatus === "provisional_independent"
																				? " · 1 of 2 independent checks done"
																				: comp.state.masteryStatus === "consolidated"
																					? ` · ${comp.state.independentProofCount} independent checks`
																					: ""}
																			{isDue ? ` · ${DUE_STATE_LABELS[comp.state.dueState]}` : ""}
																		</p>
																	</div>
																	<Button
																		type="button"
																		size="sm"
																		variant={isDue ? "default" : "outline"}
																		disabled={launchingId === comp.id}
																		onClick={() =>
																			void launchTargetedPractice({
																				key: comp.id,
																				title: `${actionLabel}: ${comp.title}`,
																				subject: comp.subject,
																				topic: comp.topic,
																				competencyIds: [comp.id],
																				intent,
																				openingPrompt:
																					intent === "blind_retest"
																						? `Please test my independent understanding of "${comp.title}" in ${comp.subject} with a fresh problem without hints.`
																						: `Let's practice "${comp.title}" in ${comp.subject}.`,
																			})
																		}
																		className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
																	>
																		<DumbbellIcon className="size-3.5" />
																		<span>{launchingId === comp.id ? "Starting…" : actionLabel}</span>
																	</Button>
																</div>

																<details className="text-xs text-muted-foreground">
																	<summary className="cursor-pointer select-none hover:text-foreground inline-flex items-center gap-1">
																		<ChevronDownIcon className="size-3" />
																		Show details
																	</summary>
																	<div className="mt-2 space-y-2 border-t border-border/50 pt-2">
																		<p>{comp.state.explanation}</p>
																		<p>
																			Recorded attempts: {comp.state.totalEvidenceCount} · Independent checks:{" "}
																			{comp.state.independentProofCount}
																			{comp.state.lastEvidenceAt
																				? ` · Last practiced: ${new Date(comp.state.lastEvidenceAt).toLocaleDateString()}`
																				: ""}
																		</p>
																		{filteredCompetencies.length > 1 && (
																			<div className="pt-1">
																				{mergeSourceId === comp.id ? (
																					<div className="flex flex-wrap items-center gap-2">
																						<select
																							value={mergeTargetId}
																							onChange={(e) => setMergeTargetId(e.target.value)}
																							aria-label="Target topic to merge into"
																							className="rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
																						>
																							<option value="">Choose target topic…</option>
																							{filteredCompetencies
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
																						>
																							Confirm Merge
																						</Button>
																						<button
																							type="button"
																							onClick={() => setMergeSourceId(null)}
																							className="text-xs hover:text-foreground"
																						>
																							Cancel
																						</button>
																					</div>
																				) : (
																					<button
																						type="button"
																						onClick={() => {
																							setMergeSourceId(comp.id);
																							setMergeTargetId("");
																						}}
																						className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground underline"
																					>
																						<MergeIcon className="size-3" />
																						Merge duplicate topic
																					</button>
																				)}
																			</div>
																		)}
																	</div>
																</details>
															</div>
														);
													})}
												</div>
											</section>
										))
									)}
								</div>
							)}

							{/* TAB 2: TOPICS TO IMPROVE (Watchpoints) */}
							{tab === "improve" && (
								<div className="space-y-4">
									<div className="flex items-center justify-between">
										<p className="text-sm text-muted-foreground">
											Recurring mistakes or tricky patterns worth a short focused practice round.
										</p>
										<label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
											<input
												type="checkbox"
												checked={showResolvedWp}
												onChange={(e) => setShowResolvedWp(e.target.checked)}
												className="size-4 accent-foreground"
											/>
											Show resolved
										</label>
									</div>

									{filteredWatchpoints.length === 0 ? (
										<div className="rounded-lg border border-border/70 bg-card p-6 text-center text-sm text-muted-foreground">
											No active weak spots right now. Keep practicing to stay sharp!
										</div>
									) : (
										<div className="space-y-2.5">
											{filteredWatchpoints.map((wp) => (
												<div
													key={wp.id}
													className={cn(
														"rounded-lg border border-border/70 bg-card p-4 space-y-2",
														wp.status !== "active" && "opacity-65",
													)}
												>
													<div className="flex flex-wrap items-start justify-between gap-3">
														<div className="min-w-0 flex-1 space-y-1">
															<p className="text-xs text-muted-foreground">
																{wp.subject} · {wp.topic}
															</p>
															<h3 className="font-medium text-foreground">{wp.title}</h3>
															<p className="text-sm text-muted-foreground">{wp.pattern}</p>
														</div>
														<div className="flex flex-wrap items-center gap-2">
															{wp.status === "active" && (
																<>
																	<Button
																		type="button"
																		size="sm"
																		disabled={launchingId === wp.id}
																		onClick={() =>
																			void launchTargetedPractice({
																				key: wp.id,
																				title: `Practice Weak Spots: ${wp.topic}`,
																				subject: wp.subject,
																				topic: wp.topic,
																				competencyIds: wp.competencyIds,
																				hiddenWatchpointIds: [wp.id],
																				intent: "contrast_drill",
																				openingPrompt: `Please give me a focused practice problem on "${wp.topic}" in ${wp.subject} so I can practice distinguishing the right approach on my own.`,
																			})
																		}
																		className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11"
																	>
																		{launchingId === wp.id ? "Starting…" : "Practice Weak Spots"}
																	</Button>
																	<Button
																		type="button"
																		size="sm"
																		variant="outline"
																		onClick={() => void updateWatchpoint(wp.id, "resolved")}
																		className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11"
																	>
																		Mark Resolved
																	</Button>
																</>
															)}
															{wp.status !== "active" && (
																<Button
																	type="button"
																	size="xs"
																	variant="outline"
																	onClick={() => void updateWatchpoint(wp.id, "active")}
																>
																	Reopen
																</Button>
															)}
														</div>
													</div>
													<details className="text-xs text-muted-foreground">
														<summary className="cursor-pointer hover:text-foreground">Show details</summary>
														<p className="mt-1.5">
															Status: {wp.status} · Linked history items: {wp.evidenceIds.length} · Recorded{" "}
															{new Date(wp.createdAt).toLocaleDateString()}
														</p>
													</details>
												</div>
											))}
										</div>
									)}
								</div>
							)}

							{/* TAB 3: LEARNING HISTORY (Evidence Ledger) */}
							{tab === "history" && (
								<div className="space-y-4">
									{/* Collapsible Corrected Assessments summary (never called Grading Accuracy) */}
									<details className="rounded-lg border border-border/70 bg-card/70 px-4 py-3 text-xs text-muted-foreground">
										<summary className="cursor-pointer font-medium text-foreground">
											Corrected Assessments ({snapshot.adjustmentStats.totalAdjustedEvidence} of{" "}
											{snapshot.evidence.length} items)
										</summary>
										<div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4 pt-2 border-t border-border/50">
											<div>
												<span className="block text-[11px]">Adjustment Rate</span>
												<strong className="text-sm text-foreground">
													{Math.round(snapshot.adjustmentStats.userAdjustmentRate * 100)}%
												</strong>
											</div>
											<div>
												<span className="block text-[11px]">Excluded</span>
												<strong className="text-sm text-foreground">{snapshot.adjustmentStats.excludedCount}</strong>
											</div>
											<div>
												<span className="block text-[11px]">Corrected by You</span>
												<strong className="text-sm text-foreground">{snapshot.adjustmentStats.overriddenCount}</strong>
											</div>
											<div>
												<span className="block text-[11px]">AI Re-checked</span>
												<strong className="text-sm text-foreground">{snapshot.adjustmentStats.reevaluatedCount}</strong>
											</div>
										</div>
									</details>

									{filteredEvidence.length === 0 ? (
										<p className="text-sm text-muted-foreground">No learning history recorded yet.</p>
									) : (
										<div className="space-y-2.5">
											{filteredEvidence.map((entry) => {
												const excluded = isEvidenceExcluded(entry);
												const eff = effectiveAssessmentOf(entry);
												const isEditing = editingEvidenceId === entry.id;

												return (
													<div
														key={entry.id}
														className={cn(
															"rounded-lg border border-border/70 bg-card px-4 py-3 space-y-2",
															excluded && "opacity-60",
														)}
													>
														<div className="flex flex-wrap items-center justify-between gap-2">
															<div className="min-w-0">
																<p className="text-sm font-medium text-foreground">
																	{entry.topic}
																	<span className="ml-2 text-xs font-normal text-muted-foreground">
																		{entry.subject}
																	</span>
																</p>
																<p className="text-xs text-muted-foreground">
																	{OUTCOME_LABELS[eff.assessment.outcome]} · {formatRungLabel(eff.assessment.rung)} ·{" "}
																	{new Date(entry.at).toLocaleDateString()}
																	{excluded ? " · Excluded" : ""}
																	{eff.wasAdjusted && !excluded ? " · Updated" : ""}
																</p>
															</div>
															<span className="rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground">
																{GRADING_METHOD_LABELS[eff.assessment.gradingMethod]}
															</span>
														</div>

														<p className="text-sm text-muted-foreground">{eff.assessment.verdict}</p>

														<details className="text-xs text-muted-foreground">
															<summary className="cursor-pointer hover:text-foreground">
																Show details &amp; correction options
															</summary>
															<div className="mt-2.5 space-y-3 border-t border-border/50 pt-2.5">
																<div className="space-y-1">
																	<p>
																		<strong className="text-foreground">Prompt:</strong> {entry.promptSummary}
																	</p>
																	{entry.learnerAnswerSummary && (
																		<p>
																			<strong className="text-foreground">Your answer:</strong>{" "}
																			{entry.learnerAnswerSummary}
																		</p>
																	)}
																	<p>
																		<strong className="text-foreground">Original record:</strong>{" "}
																		{OUTCOME_LABELS[entry.original.outcome]} ({formatRungLabel(entry.original.rung)}
																		{entry.original.rung ? ` / ${entry.original.rung}` : ""}) — {entry.original.verdict}
																	</p>
																</div>

																{entry.adjustments.length > 0 && (
																	<div className="space-y-1 rounded-md border border-border/50 bg-background/60 p-2.5">
																		<p className="font-medium text-foreground">Correction history</p>
																		{entry.adjustments.map((adj) => (
																			<p key={adj.id}>
																				• {new Date(adj.at).toLocaleDateString()} — {ACTION_LABELS[adj.action] ?? adj.action} ({REASON_LABEL_MAP[adj.reasonCategory] ?? adj.reasonCategory})
																				{adj.note ? `: ${adj.note}` : ""}
																			</p>
																		))}
																	</div>
																)}

																{isEditing ? (
																	<div className="space-y-2.5 rounded-md border border-border bg-background p-3">
																		<div className="flex flex-wrap gap-2">
																			{(
																				[
																					{ id: "exclude", label: "Exclude from progress" },
																					{ id: "override", label: "Correct assessment" },
																					{ id: "re_evaluate", label: "Ask AI to Re-check" },
																				] as const
																			).map((opt) => (
																				<button
																					key={opt.id}
																					type="button"
																					onClick={() => setAdjustAction(opt.id)}
																					className={cn(
																						"rounded-md border px-2.5 py-1 text-xs transition-colors",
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
																				<span className="block text-[11px]">Reason</span>
																				<select
																					value={adjustReason}
																					onChange={(e) => setAdjustReason(e.target.value as AdjustmentReasonCategory)}
																					className="w-full rounded border border-border bg-card px-2 py-1.5 text-xs text-foreground"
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
																					<span className="block text-[11px]">Corrected result</span>
																					<div className="flex gap-1.5">
																						<select
																							value={overrideOutcome}
																							onChange={(e) => setOverrideOutcome(e.target.value as EvidenceOutcome)}
																							className="flex-1 rounded border border-border bg-card px-2 py-1.5 text-xs text-foreground"
																						>
																							<option value="solved">Solved</option>
																							<option value="solved_with_hints">Solved with Hints</option>
																							<option value="partial">Partially Solved</option>
																							<option value="incorrect">Needs Review</option>
																						</select>
																						<select
																							value={overrideRung}
																							onChange={(e) => setOverrideRung(e.target.value as PracticeRung)}
																							className="rounded border border-border bg-card px-2 py-1.5 text-xs text-foreground"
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
																			placeholder="Optional explanation (helps AI re-checking or future review)…"
																			className="w-full rounded border border-border bg-card px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground/60"
																		/>

																		{adjustAction === "override" && (
																			<p className="text-[11px] text-muted-foreground">
																				Note: Manual corrections update your history transparently, while reaching &ldquo;Confident&rdquo; still requires independent checks.
																			</p>
																		)}

																		<div className="flex items-center gap-2">
																			<Button
																				type="button"
																				size="xs"
																				disabled={adjustBusy}
																				onClick={() => void submitEvidenceAdjustment(entry.id)}
																			>
																				{adjustBusy ? "Saving…" : "Apply Update"}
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
																				setAdjustAction("exclude");
																				setAdjustNote("");
																			}}
																		>
																			Exclude / Correct / Ask AI to Re-check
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
								</div>
							)}

							{/* TAB 4: STUDY NOTES (Qualitative Observations) */}
							{tab === "notes" && (
								<div className="space-y-3">
									<p className="text-sm text-muted-foreground">
										Helpful, testable study notes discovered from your work. Unconfirmed notes automatically expire after 21 days unless you keep them.
									</p>
									{visibleObservations.length === 0 ? (
										<div className="rounded-lg border border-border/70 bg-card p-6 text-center space-y-2">
											<SparklesIcon className="mx-auto size-6 text-muted-foreground" />
											<p className="text-sm text-muted-foreground">
												No study notes yet. Click &ldquo;Refresh Insights&rdquo; after a few practice sessions to summarize patterns.
											</p>
										</div>
									) : (
										visibleObservations.map((obs) => (
											<div key={obs.id} className="rounded-lg border border-border/70 bg-card p-4 space-y-2">
												<div className="flex flex-wrap items-start justify-between gap-3">
													<div className="space-y-1 flex-1 min-w-0">
														<p className="text-xs text-muted-foreground">
															{obs.subject ?? "General"}
															{obs.status === "confirmed" ? " · Confirmed" : " · Suggested"}
														</p>
														<p className="text-sm text-foreground">{obs.statement}</p>
													</div>
													<div className="flex items-center gap-2">
														{obs.status !== "confirmed" && (
															<Button
																type="button"
																size="xs"
																onClick={() => void updateStudyNote(obs.id, "confirm")}
																className="gap-1"
															>
																<CheckCircle2Icon className="size-3.5" />
																Confirm
															</Button>
														)}
														<Button
															type="button"
															size="xs"
															variant="outline"
															onClick={() => void updateStudyNote(obs.id, "archive")}
														>
															Dismiss
														</Button>
													</div>
												</div>
												<details className="text-xs text-muted-foreground">
													<summary className="cursor-pointer hover:text-foreground">Show details</summary>
													<p className="mt-1.5">
														<strong className="text-foreground">When to revisit:</strong> {obs.falsificationCondition}
													</p>
													{obs.expiresAt && obs.status !== "confirmed" && (
														<p className="mt-0.5">
															Auto-expires: {new Date(obs.expiresAt).toLocaleDateString()}
														</p>
													)}
												</details>
											</div>
										))
									)}
								</div>
							)}
						</>
					)}
				</div>
			</main>
		</div>
	);
}
