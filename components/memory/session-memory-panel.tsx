"use client";

/**
 * Student-friendly right-hand Study Progress panel for active chat sessions.
 * Matches Chat's readable Sans-Serif prose typography and works as a dock on Desktop (>=1024px)
 * or a crisp slide-over sheet on iPad (<1024px).
 *
 * Focuses strictly on THIS session first:
 * 1. Current Topic Focus (clean chip with inline Change editor & topic picker)
 * 2. Active Topic Status + Spoiler-Protected Weak Spots
 * 3. Recorded in This Session
 * 4. Collapsible "All topics in this subject" & "What your tutor sees"
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
	BookOpenCheckIcon,
	ChevronDownIcon,
	ExternalLinkIcon,
	PencilIcon,
	ShieldCheckIcon,
	XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Toggle } from "@/components/settings/controls";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { MASTERY_VISUALS } from "@/components/ui/study-format";
import type { MasteryStatus, SessionMemoryPanelView } from "@/src/core";
import { cn } from "@/lib/utils";

function statusForLabel(label: string): MasteryStatus {
	const l = label.toLowerCase();
	if (l.includes("confident")) return "consolidated";
	if (l.includes("getting")) return "provisional_independent";
	if (l.includes("hint")) return "with_hints";
	if (l.includes("practice")) return "watchpoint";
	return "untested";
}

function cleanDueBadge(dueLabel: string | undefined): string | null {
	if (!dueLabel) return null;
	const lower = dueLabel.toLowerCase();
	if (lower.includes("check") || lower.includes("retest") || lower.includes("knowledge")) return "Check due";
	if (lower.includes("refresh") || lower.includes("review")) return "Review due";
	return dueLabel;
}

export function SessionMemoryPanel({
	chatId,
	open,
	onClose,
	activeProblem,
}: {
	chatId: string;
	open: boolean;
	onClose: () => void;
	activeProblem: boolean;
}) {
	const [panel, setPanel] = useState<SessionMemoryPanelView | null>(null);
	const [loading, setLoading] = useState(false);
	const [editingFocus, setEditingFocus] = useState(false);
	const [subjectDraft, setSubjectDraft] = useState("");
	const [topicDraft, setTopicDraft] = useState("");
	const [savingFocus, setSavingFocus] = useState(false);
	const [showExcluded, setShowExcluded] = useState(false);
	const [lastExcluded, setLastExcluded] = useState<{ id: string; topic: string } | null>(null);
	const [statusMessage, setStatusMessage] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		try {
			const res = await fetch(`/api/learner/memory?chatId=${encodeURIComponent(chatId)}`, {
				cache: "no-store",
			});
			if (!res.ok) return;
			const data = (await res.json()) as SessionMemoryPanelView;
			setPanel(data);
			setSubjectDraft(data.subject ?? "");
			setTopicDraft(data.topic ?? "");
		} finally {
			setLoading(false);
		}
	}, [chatId]);

	useEffect(() => {
		if (open) void load();
	}, [open, load]);

	useServerEvent("learner-memory-changed", () => {
		if (open) void load();
	});
	useServerResync(() => {
		if (open) void load();
	});

	const { currentTopics, otherTopics } = useMemo(() => {
		if (!panel) return { currentTopics: [], otherTopics: [] };
		const focusLower = (panel.topic ?? "").trim().toLowerCase();
		if (!focusLower) {
			return {
				currentTopics: panel.competencies.slice(0, 2),
				otherTopics: panel.competencies.slice(2),
			};
		}
		const matched = panel.competencies.filter(
			(item) =>
				item.title.toLowerCase().includes(focusLower) || focusLower.includes(item.title.toLowerCase()),
		);
		const matchedIds = new Set(matched.map((m) => m.id));
		const rest = panel.competencies.filter((item) => !matchedIds.has(item.id));
		return {
			currentTopics: matched.length > 0 ? matched : panel.competencies.slice(0, 1),
			otherTopics: matched.length > 0 ? rest : panel.competencies.slice(1),
		};
	}, [panel]);

	if (!open) return null;

	const spoilerProtected = activeProblem || panel?.spoilerProtected === true;

	async function saveFocus(nextSubject = subjectDraft, nextTopic = topicDraft) {
		setSavingFocus(true);
		setStatusMessage(null);
		try {
			const res = await fetch("/api/learner/memory", {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					kind: "session_context",
					chatId,
					subject: nextSubject.trim(),
					topic: nextTopic.trim(),
				}),
			});
			if (res.ok) {
				const data = (await res.json()) as { panel?: SessionMemoryPanelView };
				if (data.panel) setPanel(data.panel);
				setEditingFocus(false);
				setStatusMessage("Session topic updated.");
			}
		} finally {
			setSavingFocus(false);
		}
	}

	async function toggleFreshPractice(disabled: boolean) {
		setStatusMessage(null);
		const res = await fetch("/api/learner/memory", {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "session_context",
				chatId,
				memoryDisabled: disabled,
			}),
		});
		if (res.ok) {
			const data = (await res.json()) as { panel?: SessionMemoryPanelView };
			if (data.panel) setPanel(data.panel);
		}
	}

	async function excludeEntry(entryId: string, topicTitle: string) {
		const res = await fetch(`/api/learner/evidence/${encodeURIComponent(entryId)}/adjust`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				action: "exclude",
				reasonCategory: "other",
				note: "Excluded from session side panel.",
			}),
		});
		if (res.ok) {
			setLastExcluded({ id: entryId, topic: topicTitle });
			void load();
		}
	}

	async function restoreEntry(entryId: string) {
		const res = await fetch(`/api/learner/evidence/${encodeURIComponent(entryId)}/adjust`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				action: "restore",
				reasonCategory: "other",
				note: "Restored to progress from session side panel.",
			}),
		});
		if (res.ok) {
			setLastExcluded((prev) => (prev?.id === entryId ? null : prev));
			void load();
		}
	}

	const renderTopicRow = (item: SessionMemoryPanelView["competencies"][number]) => {
		const statusKey = statusForLabel(item.statusLabel);
		const visual = MASTERY_VISUALS[statusKey];
		const dueBadge = cleanDueBadge(item.dueLabel);
		return (
			<li
				key={item.id}
				className="flex items-start justify-between gap-2.5 rounded-xl border border-border/50 bg-card/70 px-3 py-2.5"
			>
				<div className="min-w-0 flex-1 space-y-0.5">
					<div className="flex items-start gap-2">
						<span
							aria-hidden="true"
							className="mt-1.5 size-2 shrink-0 rounded-full"
							style={{ backgroundColor: visual.color }}
						/>
						<p className="text-sm font-medium leading-snug text-foreground break-words">{item.title}</p>
					</div>
					{dueBadge && (
						<p className="pl-4 text-xs text-muted-foreground">{dueBadge}</p>
					)}
				</div>
				<span
					className="shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium text-foreground"
					style={{ backgroundColor: visual.softBg, borderColor: visual.softBorder }}
				>
					{item.statusLabel}
				</span>
			</li>
		);
	};

	const primaryTopic = currentTopics[0] ?? null;
	const primaryStatusKey = primaryTopic ? statusForLabel(primaryTopic.statusLabel) : null;
	const primaryVisual = primaryStatusKey ? MASTERY_VISUALS[primaryStatusKey] : null;
	const primaryDueBadge = primaryTopic ? cleanDueBadge(primaryTopic.dueLabel) : null;
	const extraCurrentTopics = currentTopics.slice(1);
	const allSessionEvidence = panel?.recentSessionEvidence ?? [];
	const excludedSessionCount = allSessionEvidence.filter((e) => e.excluded).length;
	const visibleSessionEvidence = (
		showExcluded ? allSessionEvidence : allSessionEvidence.filter((e) => !e.excluded)
	).slice(0, 5);

	return (
		<>
			<div
				aria-hidden="true"
				onClick={onClose}
				className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[1px] lg:hidden"
			/>
			<aside
				aria-label="Study Progress in this session"
				data-testid="session-memory-panel"
				className="flex w-[22rem] max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-50 max-lg:w-[min(23rem,calc(100vw-1.5rem))] max-lg:shadow-2xl shrink-0 flex-col border-l border-border/70 bg-background font-sans"
			>
				<div className="flex items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
					<div className="flex items-center gap-2 min-w-0">
						<BookOpenCheckIcon className="size-4 shrink-0 text-muted-foreground" />
						<span className="truncate text-sm font-semibold text-foreground">Study Progress</span>
					</div>
					<button
						type="button"
						aria-label="Close Study Progress panel"
						onClick={onClose}
						className="flex size-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<XIcon className="size-4" />
					</button>
				</div>

				<div className="flex-1 overflow-y-auto px-4 py-4 space-y-5 text-sm">
					{statusMessage && (
						<p role="status" className="rounded-lg border border-border/70 bg-card px-3 py-2 text-xs text-foreground">
							{statusMessage}
						</p>
					)}

					{/* 1. Unified Current Topic + Live Status + Fresh Practice Toggle */}
					<section className="rounded-xl border border-border/60 bg-card/75 p-3.5 space-y-3">
						<div className="flex items-start justify-between gap-2">
							<div className="min-w-0 space-y-1.5">
								<p className="text-xs font-medium text-muted-foreground">Current topic</p>
								{panel?.topic || panel?.subject || primaryTopic ? (
									<p className="text-sm font-semibold leading-snug text-foreground break-words">
										{panel?.topic || primaryTopic?.title || panel?.subject}
										{panel?.subject && (panel.topic || primaryTopic) && (
											<span className="ml-1.5 font-normal text-muted-foreground">· {panel.subject}</span>
										)}
									</p>
								) : loading ? (
									<p className="text-xs text-muted-foreground">Loading…</p>
								) : (
									<p className="text-xs text-muted-foreground">Not set yet</p>
								)}
								{primaryTopic && primaryVisual && (
									<div className="flex flex-wrap items-center gap-1.5">
										<span
											className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium text-foreground"
											style={{ backgroundColor: primaryVisual.softBg, borderColor: primaryVisual.softBorder }}
										>
											<span
												aria-hidden="true"
												className="size-1.5 rounded-full"
												style={{ backgroundColor: primaryVisual.color }}
											/>
											<span>{primaryTopic.statusLabel}</span>
										</span>
										{primaryDueBadge && (
											<span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-medium text-foreground">
												{primaryDueBadge}
											</span>
										)}
									</div>
								)}
							</div>
							<button
								type="button"
								onClick={() => setEditingFocus((v) => !v)}
								className="inline-flex min-h-9 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 shrink-0 items-center gap-1 rounded-md border border-border/70 px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
							>
								<PencilIcon className="size-3" />
								<span>{editingFocus ? "Cancel" : "Change"}</span>
							</button>
						</div>

						{extraCurrentTopics.length > 0 && (
							<ul className="space-y-1.5 border-t border-border/50 pt-2.5">
								{extraCurrentTopics.map(renderTopicRow)}
							</ul>
						)}

						{editingFocus && (
							<div className="space-y-2.5 border-t border-border/50 pt-3">
								{panel && panel.competencies.length > 0 && (
									<div className="space-y-1">
										<span className="block text-xs text-muted-foreground">Pick a topic from this subject</span>
										<div className="flex flex-wrap gap-1.5">
											{panel.competencies.slice(0, 6).map((item) => (
												<button
													key={item.id}
													type="button"
													onClick={() => {
														setTopicDraft(item.title);
														void saveFocus(subjectDraft || panel.subject || "", item.title);
													}}
													className="min-h-8 rounded-full border border-border/70 bg-background px-2.5 py-1 text-xs text-foreground hover:bg-accent"
												>
													{item.title}
												</button>
											))}
										</div>
									</div>
								)}
								<div className="grid grid-cols-1 gap-2">
									<input
										type="text"
										value={subjectDraft}
										onChange={(e) => setSubjectDraft(e.target.value)}
										placeholder="Subject (e.g. Mathematics)"
										aria-label="Session subject"
										className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground/60"
									/>
									<input
										type="text"
										value={topicDraft}
										onChange={(e) => setTopicDraft(e.target.value)}
										placeholder="Topic (e.g. Improper Integrals)"
										aria-label="Session topic"
										className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground/60"
									/>
								</div>
								<Button
									type="button"
									size="xs"
									disabled={savingFocus}
									onClick={() => void saveFocus()}
								>
									{savingFocus ? "Saving…" : "Save focus"}
								</Button>
							</div>
						)}

						<div className="flex min-h-11 items-center justify-between gap-3 border-t border-border/50 pt-2.5 text-xs">
							<div className="space-y-0.5 min-w-0">
								<span className="block font-medium text-foreground">Practice without past notes</span>
								<span className="block text-muted-foreground leading-snug">
									Start fresh without your tutor looking at earlier mistakes.
								</span>
							</div>
							<Toggle
								checked={panel?.memoryDisabled === true}
								label="Practice without past notes"
								onChange={(next) => void toggleFreshPractice(next)}
							/>
						</div>
					</section>

					{/* 2. Recorded in This Session (flat single-card divider list, excluded items hidden by default!) */}
					{allSessionEvidence.length > 0 && (
						<section className="space-y-2">
							<div className="flex items-center justify-between gap-2">
								<h3 className="text-xs font-semibold text-muted-foreground">Recorded in this session</h3>
								{excludedSessionCount > 0 && (
									<button
										type="button"
										onClick={() => setShowExcluded((v) => !v)}
										className="inline-flex min-h-9 lg:min-h-7 [@media(pointer:coarse)]:min-h-11 items-center rounded-lg border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
									>
										{showExcluded ? "Hide excluded" : `Show excluded (${excludedSessionCount})`}
									</button>
								)}
							</div>
							{lastExcluded && (
								<div
									role="status"
									className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs"
								>
									<span className="text-muted-foreground">
										Excluded <strong className="text-foreground">{lastExcluded.topic}</strong> from progress.
									</span>
									<button
										type="button"
										onClick={() => void restoreEntry(lastExcluded.id)}
										className="min-h-8 shrink-0 rounded-md px-2.5 py-1 font-medium text-foreground underline underline-offset-2 hover:bg-accent"
									>
										Undo
									</button>
								</div>
							)}
							{visibleSessionEvidence.length > 0 ? (
								<ul className="rounded-xl border border-border/60 bg-card/70 divide-y divide-border/50 overflow-hidden">
									{visibleSessionEvidence.map((item) => {
										const hideVerdict = Boolean(item.verdictHidden) || (spoilerProtected && !item.excluded);
										return (
											<li
												key={item.id}
												className={cn(
													"px-3.5 py-3 text-xs space-y-2",
													item.excluded && "opacity-75",
												)}
											>
												<div className="flex flex-wrap items-center justify-between gap-1.5">
													<span className="font-medium text-foreground break-words">{item.topic}</span>
													<span className="shrink-0 rounded-full border border-border/70 bg-background/70 px-2 py-0.5 text-[11px] text-muted-foreground">
														{item.excluded ? "Excluded" : (item.summaryLabel || item.helpLabel)}
													</span>
												</div>
												{hideVerdict ? (
													<p className="flex items-start gap-1.5 text-muted-foreground leading-relaxed">
														<ShieldCheckIcon className="mt-0.5 size-3.5 shrink-0 text-foreground/80" />
														<span>Feedback notes paused while you solve this problem so nothing gives the method away.</span>
													</p>
												) : (
													<p className="text-muted-foreground leading-relaxed">{item.verdict}</p>
												)}
												{!item.excluded ? (
													<div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
														<button
															type="button"
															onClick={() => void excludeEntry(item.id, item.topic)}
															className="inline-flex min-h-9 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center rounded-md border border-border/70 bg-background/80 px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
														>
															Exclude from progress
														</button>
														<span className="text-[11px] text-muted-foreground/80">
															Keeps chat, ignores in mastery
														</span>
													</div>
												) : (
													<div className="pt-0.5">
														<button
															type="button"
															onClick={() => void restoreEntry(item.id)}
															className="inline-flex min-h-9 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center rounded-md border border-border/70 bg-background/80 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
														>
															Include in progress again
														</button>
													</div>
												)}
											</li>
										);
									})}
								</ul>
							) : (
								<p className="rounded-xl border border-border/50 bg-card/45 px-3.5 py-2.5 text-xs text-muted-foreground">
									All recorded items in this session are currently excluded.
								</p>
							)}
						</section>
					)}

					{/* 3. Weak Spots — Strictly Spoiler-Protected during Active Problems */}
					<section className="space-y-2">
						<h3 className="text-xs font-semibold text-muted-foreground">Weak spots to watch</h3>
						{spoilerProtected ? (
							<div
								data-testid="spoiler-protection-notice"
								className="flex items-start gap-2.5 rounded-xl border border-border/60 bg-card/70 p-3 text-xs text-muted-foreground"
							>
								<ShieldCheckIcon className="mt-0.5 size-4 shrink-0 text-foreground" />
								<span className="leading-relaxed">
									Hidden while you solve this problem so nothing gives the method away.
									{panel && panel.hiddenImproveCount > 0
										? ` (${panel.hiddenImproveCount} note${panel.hiddenImproveCount === 1 ? "" : "s"} paused)`
										: ""}
								</span>
							</div>
						) : panel && panel.topicsToImprove.length > 0 ? (
							<ul className="space-y-2">
								{panel.topicsToImprove.map((wp) => (
									<li key={wp.id} className="rounded-xl border border-border/50 bg-card/70 px-3 py-2.5 space-y-0.5">
										<p className="text-xs font-semibold text-foreground">{wp.title}</p>
										<p className="text-xs text-muted-foreground leading-relaxed">{wp.pattern}</p>
									</li>
								))}
							</ul>
						) : (
							<p className="text-xs text-muted-foreground">No open weak spots for this topic.</p>
						)}
					</section>

					{/* 4. Collapsible Other Subject Topics (keeps panel lean!) */}
					{otherTopics.length > 0 && (
						<details className="group rounded-xl border border-border/50 bg-card/45 px-3 py-2.5">
							<summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
								<span>
									Other {panel?.subject ? `${panel.subject} ` : ""}topics ({otherTopics.length})
								</span>
								<ChevronDownIcon className="size-3.5 shrink-0 transition-transform group-open:rotate-180" />
							</summary>
							<ul className="mt-2.5 space-y-2">{otherTopics.map(renderTopicRow)}</ul>
						</details>
					)}

					{/* 5. Collapsible Tutor Memory Explanation */}
					<details className="group rounded-xl border border-border/50 bg-card/45 px-3 py-2.5">
						<summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
							<span>What your tutor remembers</span>
							<ChevronDownIcon className="size-3.5 shrink-0 transition-transform group-open:rotate-180" />
						</summary>
						<ul className="mt-2 space-y-1 text-xs text-muted-foreground leading-relaxed">
							{(panel?.activeTutorContextSummary ?? ["No prior notes attached to this session yet."]).map((line, idx) => (
								<li key={idx}>• {line}</li>
							))}
						</ul>
					</details>
				</div>

				<div className="border-t border-border/70 px-4 py-3 space-y-1">
					<Link
						href="/memory"
						target="_blank"
						rel="noopener noreferrer"
						className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-border/70 bg-card px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-accent"
					>
						<span>Open full Learning Profile</span>
						<ExternalLinkIcon className="size-3.5" />
					</Link>
					<p className="text-center text-[11px] text-muted-foreground">
						Opens in a new tab so this session stays open
					</p>
				</div>
			</aside>
		</>
	);
}
