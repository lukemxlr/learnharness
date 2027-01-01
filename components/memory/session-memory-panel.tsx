"use client";

/**
 * Student-friendly right-hand Study Progress panel for active chat sessions.
 * Matches Chat's readable Sans-Serif prose typography and works as a dock on Desktop (>=1024px)
 * or a crisp slide-over sheet on iPad (<1024px).
 *
 * Focuses strictly on THIS session first:
 * 1. Current Topic Focus (clean chip with inline Change editor & topic picker)
 * 2. Active Topic Status + Spoiler-Protected Weak Spots
 * 3. Collapsible recorded answers
 * 4. Collapsible "All topics in this subject" & "What your tutor sees"
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { TutorContextPanel } from "@/components/profile/tutor-context";
import {
	ArrowRightIcon,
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
	if (l.includes("recalled")) return "recall_only";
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
	const [loadError, setLoadError] = useState<string | null>(null);
	const [isOverlay, setIsOverlay] = useState(false);
	const [editingFocus, setEditingFocus] = useState(false);
	const [subjectDraft, setSubjectDraft] = useState("");
	const [topicDraft, setTopicDraft] = useState("");
	const subjectDraftRef = useRef(subjectDraft);
	subjectDraftRef.current = subjectDraft;
	const topicDraftRef = useRef(topicDraft);
	topicDraftRef.current = topicDraft;
	const editingFocusRef = useRef(false);
	editingFocusRef.current = editingFocus;
	const focusDraftDirtyRef = useRef(false);
	const topicDraftTouchedRef = useRef(false);
	const focusDraftRevisionRef = useRef(0);
	const [savingFocus, setSavingFocus] = useState(false);
	const [togglingMemory, setTogglingMemory] = useState(false);
	const [pendingEntryId, setPendingEntryId] = useState<string | null>(null);
	const [showExcluded, setShowExcluded] = useState(false);
	const [showContext, setShowContext] = useState(false);
	const [lastExcluded, setLastExcluded] = useState<{ id: string; topic: string } | null>(null);
	const [statusMessage, setStatusMessage] = useState<string | null>(null);
	const [actionError, setActionError] = useState<{ message: string; retry: () => void } | null>(null);
	const panelRef = useRef<HTMLElement>(null);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const previousFocusRef = useRef<HTMLElement | null>(null);
	const saveFocusAbortRef = useRef<AbortController | null>(null);

	useEffect(() => {
		return () => {
			saveFocusAbortRef.current?.abort();
		};
	}, []);

	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const mq = window.matchMedia("(max-width: 1023px)");
		const sync = () => setIsOverlay(mq.matches);
		sync();
		mq.addEventListener("change", sync);
		return () => mq.removeEventListener("change", sync);
	}, []);

	// Accessible modal drawer behavior ONLY on narrow/iPad screens (<1024px):
	// mark underlying sibling content inert, focus panel on entry (NEVER re-stealing focus on parent re-renders),
	// trap Tab, close on Escape, and restore prior focus on exit.
	useEffect(() => {
		if (!open || !isOverlay) return;
		previousFocusRef.current =
			document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const panelEl = panelRef.current;
		const parent = panelEl?.parentElement;
		const inertSiblings: HTMLElement[] = [];
		if (parent) {
			for (const child of Array.from(parent.children)) {
				if (!(child instanceof HTMLElement)) continue;
				if (child === panelEl || child.getAttribute("aria-hidden") === "true") continue;
				if (!child.hasAttribute("inert")) {
					child.setAttribute("inert", "");
					inertSiblings.push(child);
				}
			}
		}
		panelEl?.focus({ preventScroll: true });
		const focusableSelector =
			'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				onCloseRef.current();
				return;
			}
			if (e.key === "Tab" && panelEl) {
				const items = Array.from(panelEl.querySelectorAll<HTMLElement>(focusableSelector)).filter(
					(el) => el.offsetParent !== null && !el.hasAttribute("disabled"),
				);
				if (items.length === 0) return;
				const first = items[0]!;
				const last = items[items.length - 1]!;
				const active = document.activeElement as HTMLElement | null;
				if (e.shiftKey) {
					if (!active || active === first || !panelEl.contains(active)) {
						e.preventDefault();
						last.focus();
					}
				} else if (!active || active === last || !panelEl.contains(active)) {
					e.preventDefault();
					first.focus();
				}
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => {
			for (const el of inertSiblings) el.removeAttribute("inert");
			window.removeEventListener("keydown", onKeyDown);
			const prev = previousFocusRef.current;
			previousFocusRef.current = null;
			if (prev && prev.isConnected) {
				requestAnimationFrame(() => prev.focus({ preventScroll: true }));
			}
		};
	}, [open, isOverlay]);

	const load = useCallback(async () => {
		setLoading(true);
		setLoadError(null);
		try {
			const res = await fetch(`/api/learner/memory?chatId=${encodeURIComponent(chatId)}`, {
				cache: "no-store",
			});
			if (!res.ok) {
				setLoadError("Could not load study progress for this session.");
				return;
			}
			const data = (await res.json()) as SessionMemoryPanelView;
			setPanel(data);
			// Protect in-progress Subject/Topic edits when background SSE or resync events refresh the panel
			if (!(editingFocusRef.current && focusDraftDirtyRef.current)) {
				setSubjectDraft(data.subject ?? "");
				setTopicDraft(data.topic ?? "");
			}
		} catch {
			setLoadError("Could not reach the server to load study progress.");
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
			return { currentTopics: [], otherTopics: panel.competencies };
		}
		const matched = panel.competencies.filter(
			(item) =>
				item.title.toLowerCase().includes(focusLower) || focusLower.includes(item.title.toLowerCase()),
		);
		const matchedIds = new Set(matched.map((m) => m.id));
		const rest = panel.competencies.filter((item) => !matchedIds.has(item.id));
		return {
			currentTopics: matched,
			otherTopics: rest,
		};
	}, [panel]);

	if (!open) return null;

	const spoilerProtected = activeProblem || panel?.spoilerProtected === true;

	async function saveFocus(explicitSubject?: string, explicitTopic?: string) {
		const nextSubject = explicitSubject ?? subjectDraftRef.current;
		const nextTopic = explicitTopic ?? topicDraftRef.current;
		const sentRevision = focusDraftRevisionRef.current;
		saveFocusAbortRef.current?.abort();
		const controller = new AbortController();
		saveFocusAbortRef.current = controller;
		setSavingFocus(true);
		setStatusMessage(null);
		setActionError(null);
		try {
			const res = await fetch("/api/learner/memory", {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				signal: controller.signal,
				body: JSON.stringify({
					kind: "session_context",
					chatId,
					subject: nextSubject.trim(),
					...(topicDraftTouchedRef.current || explicitTopic !== undefined ? { topic: nextTopic.trim() } : {}),
				}),
			});
			if (controller.signal.aborted) return;
			if (!res.ok) {
				setActionError({
					message: "Could not save the session topic. Your text is still here.",
					retry: () => void saveFocus(),
				});
				return;
			}
			const data = (await res.json()) as { panel?: SessionMemoryPanelView };
			if (controller.signal.aborted) return;
			if (data.panel) setPanel(data.panel);
			if (focusDraftRevisionRef.current === sentRevision) {
				focusDraftDirtyRef.current = false;
				topicDraftTouchedRef.current = false;
				setEditingFocus(false);
			}
			setStatusMessage("Session topic updated.");
		} catch (err) {
			if (err instanceof DOMException && err.name === "AbortError") return;
			setActionError({
				message: "Network error while saving the session topic.",
				retry: () => void saveFocus(),
			});
		} finally {
			if (saveFocusAbortRef.current === controller) {
				saveFocusAbortRef.current = null;
				setSavingFocus(false);
			}
		}
	}

	async function toggleUsePastNotes(usePastNotes: boolean) {
		setTogglingMemory(true);
		setStatusMessage(null);
		setActionError(null);
		try {
			const res = await fetch("/api/learner/memory", {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					kind: "session_context",
					chatId,
					memoryDisabled: !usePastNotes,
				}),
			});
			if (!res.ok) {
				setActionError({
					message: "Could not update past-notes setting for this session.",
					retry: () => void toggleUsePastNotes(usePastNotes),
				});
				return;
			}
			const data = (await res.json()) as { panel?: SessionMemoryPanelView };
			if (data.panel) setPanel(data.panel);
		} catch {
			setActionError({
				message: "Network error updating past-notes setting.",
				retry: () => void toggleUsePastNotes(usePastNotes),
			});
		} finally {
			setTogglingMemory(false);
		}
	}

	async function excludeEntry(entryId: string, topicTitle: string) {
		setPendingEntryId(entryId);
		setActionError(null);
		try {
			const res = await fetch(`/api/learner/evidence/${encodeURIComponent(entryId)}/adjust`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "exclude",
					reasonCategory: "other",
					note: "Excluded from session side panel.",
				}),
			});
			if (!res.ok) {
				setActionError({
					message: `Could not exclude "${topicTitle}" from progress.`,
					retry: () => void excludeEntry(entryId, topicTitle),
				});
				return;
			}
			setLastExcluded({ id: entryId, topic: topicTitle });
			void load();
		} catch {
			setActionError({
				message: `Network error excluding "${topicTitle}".`,
				retry: () => void excludeEntry(entryId, topicTitle),
			});
		} finally {
			setPendingEntryId(null);
		}
	}

	async function restoreEntry(entryId: string) {
		setPendingEntryId(entryId);
		setActionError(null);
		try {
			const res = await fetch(`/api/learner/evidence/${encodeURIComponent(entryId)}/adjust`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "restore",
					reasonCategory: "other",
					note: "Restored to progress from session side panel.",
				}),
			});
			if (!res.ok) {
				setActionError({
					message: "Could not restore this item to progress.",
					retry: () => void restoreEntry(entryId),
				});
				return;
			}
			setLastExcluded((prev) => (prev?.id === entryId ? null : prev));
			void load();
		} catch {
			setActionError({
				message: "Network error restoring this item.",
				retry: () => void restoreEntry(entryId),
			});
		} finally {
			setPendingEntryId(null);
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
	const visibleSessionEvidence = showExcluded ? allSessionEvidence : allSessionEvidence.filter((e) => !e.excluded);

	return (
		<>
			<div
				aria-hidden="true"
				onClick={onClose}
				className="fixed inset-0 z-40 bg-black/25 lg:hidden"
			/>
			<aside
				ref={panelRef}
				tabIndex={isOverlay ? -1 : undefined}
				role={isOverlay ? "dialog" : undefined}
				aria-modal={isOverlay ? true : undefined}
				aria-label="Study Progress in this session"
				data-testid="session-memory-panel"
				className="flex w-[22rem] max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-50 max-lg:w-[min(23rem,calc(100vw-1.5rem))] max-lg:shadow-2xl shrink-0 flex-col border-l border-border/70 bg-background font-sans focus:outline-none"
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
						className="flex size-10 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<XIcon className="size-4" />
					</button>
				</div>

				<div className="flex-1 overflow-y-auto px-4 py-4 space-y-4 text-sm">
					{loadError && (
						<div
							role="alert"
							className="flex items-center justify-between gap-2 rounded-xl border border-[#f43f5e]/45 bg-[#f43f5e]/10 px-3 py-2.5 text-xs text-foreground"
						>
							<span>{loadError}</span>
							<button
								type="button"
								onClick={() => void load()}
								className="min-h-8 [@media(pointer:coarse)]:min-h-11 shrink-0 rounded-md border border-border bg-background px-2.5 py-1 font-medium hover:bg-accent"
							>
								Retry
							</button>
						</div>
					)}
					{actionError && (
						<div
							role="alert"
							className="flex items-center justify-between gap-2 rounded-xl border border-[#f43f5e]/45 bg-[#f43f5e]/10 px-3 py-2 text-xs text-foreground"
						>
							<span>{actionError.message}</span>
							<button
								type="button"
								onClick={actionError.retry}
								className="min-h-8 [@media(pointer:coarse)]:min-h-11 shrink-0 rounded-md border border-border bg-background px-2.5 py-1 font-medium hover:bg-accent"
							>
								Retry
							</button>
						</div>
					)}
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
								{panel?.topic ? (
									<p className="text-sm font-semibold leading-snug text-foreground break-words">
										{panel.topic}
										{panel.subject && (
											<span className="ml-1.5 font-normal text-muted-foreground">· {panel.subject}</span>
										)}
									</p>
								) : loading ? (
									<p className="text-xs text-muted-foreground">Loading…</p>
								) : loadError && !panel ? (
									<p className="text-xs text-muted-foreground">Unable to load topic right now</p>
								) : (
									<p className="text-xs text-muted-foreground">
										Not set yet{panel?.subject && ` · ${panel.subject}`}
									</p>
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
								disabled={savingFocus && !editingFocus}
								onClick={() => {
									if (editingFocus) {
										saveFocusAbortRef.current?.abort();
										saveFocusAbortRef.current = null;
										setSavingFocus(false);
									}
									setEditingFocus((v) => {
										const next = !v;
										focusDraftDirtyRef.current = false;
										topicDraftTouchedRef.current = false;
										if (!next) {
											setActionError(null);
											if (panel) {
												setSubjectDraft(panel.subject ?? "");
												setTopicDraft(panel.topic ?? "");
											}
										}
										return next;
									});
								}}
								className="inline-flex min-h-9 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 shrink-0 items-center gap-1 rounded-md border border-border/70 px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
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

						{editingFocus && (() => {
							const subjFilterLower = subjectDraft.trim().toLowerCase();
							const matchingSuggestions = (panel?.competencies ?? []).filter((item) => {
								if (!subjFilterLower) return true;
								const itemSubj = (item.subject ?? panel?.subject ?? "").trim().toLowerCase();
								if (!itemSubj) return true;
								return itemSubj.includes(subjFilterLower) || subjFilterLower.includes(itemSubj);
							});
							return (
							<div className="space-y-3 border-t border-border/50 pt-3">
								{matchingSuggestions.length > 0 && (
									<div className="space-y-1.5">
										<span className="block text-xs text-muted-foreground">Pick a topic suggestion, then tap Save focus</span>
										<div className="flex flex-wrap gap-2">
											{matchingSuggestions.slice(0, 6).map((item) => {
												const picked = topicDraft.trim().toLowerCase() === item.title.trim().toLowerCase();
												const pairedSubject = item.subject ?? panel?.subject ?? "";
												return (
													<button
														key={item.id}
														type="button"
														aria-pressed={picked}
														disabled={savingFocus}
														onClick={() => {
															focusDraftDirtyRef.current = true;
															focusDraftRevisionRef.current += 1;
															if (pairedSubject) {
																subjectDraftRef.current = pairedSubject;
																setSubjectDraft(pairedSubject);
															}
															topicDraftRef.current = item.title;
																topicDraftTouchedRef.current = true;
																setTopicDraft(item.title);
														}}
														className={cn(
															"min-h-9 [@media(pointer:coarse)]:min-h-11 rounded-full border px-3 py-1 text-xs transition-colors disabled:opacity-50",
															picked
																? "border-foreground bg-accent font-medium text-foreground"
																: "border-border/70 bg-background text-foreground hover:bg-accent",
														)}
													>
														{item.title}
													</button>
												);
											})}
										</div>
									</div>
								)}
								<div className="grid grid-cols-1 gap-2.5">
									<div className="space-y-1">
										<label
											htmlFor={`session-focus-subject-${chatId}`}
											className="block text-xs font-medium text-foreground"
										>
											Subject
										</label>
										<input
											id={`session-focus-subject-${chatId}`}
											type="text"
											disabled={savingFocus}
											value={subjectDraft}
											onChange={(e) => {
												focusDraftDirtyRef.current = true;
												focusDraftRevisionRef.current += 1;
												setSubjectDraft(e.target.value);
											}}
											placeholder="e.g. Mathematics"
											className="min-h-10 [@media(pointer:coarse)]:min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground/60 disabled:opacity-60"
										/>
									</div>
									<div className="space-y-1">
										<label
											htmlFor={`session-focus-topic-${chatId}`}
											className="block text-xs font-medium text-foreground"
										>
											Topic
										</label>
										<input
											id={`session-focus-topic-${chatId}`}
											type="text"
											disabled={savingFocus}
											value={topicDraft}
											onChange={(e) => {
												focusDraftDirtyRef.current = true;
												focusDraftRevisionRef.current += 1;
														topicDraftTouchedRef.current = true;
														setTopicDraft(e.target.value);
											}}
											placeholder="e.g. Improper Integrals"
											className="min-h-10 [@media(pointer:coarse)]:min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground/60 disabled:opacity-60"
										/>
									</div>
								</div>
								<Button
									type="button"
									size="sm"
									disabled={savingFocus}
									onClick={() => void saveFocus()}
									className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 px-4"
								>
									{savingFocus ? "Saving…" : "Save focus"}
								</Button>
							</div>
							);
						})()}

						<div className="space-y-2.5 border-t border-border/50 pt-2.5 text-xs">
							<div className="flex min-h-11 items-center justify-between gap-3">
								<div className="space-y-0.5 min-w-0">
									<span className="block font-medium text-foreground">Use past notes in this session</span>
									<span className="block text-muted-foreground leading-snug">
										{togglingMemory
											? "Updating…"
											: panel?.memoryDisabled
												? "Off — tutor starts fresh without reading earlier mistakes."
												: spoilerProtected
													? "On — uses your study style and past topics; problem-specific hints stay paused below."
													: "On — tutor adapts using your saved study history."}
									</span>
								</div>
								<Toggle
									checked={panel?.memoryDisabled !== true}
									disabled={togglingMemory}
									label="Use past notes in this session"
									onChange={(next) => void toggleUsePastNotes(next)}
								/>
							</div>
							{spoilerProtected && (
								<div
									data-testid="spoiler-protection-notice"
									className="flex items-start gap-2 rounded-lg border border-border/60 bg-background/70 px-3 py-2 text-xs text-foreground/85"
								>
									<ShieldCheckIcon className="mt-0.5 size-3.5 shrink-0 text-foreground" />
									<span className="leading-relaxed">
										Active problem: feedback and{" "}
										{panel && panel.hiddenImproveCount > 0
											? `${panel.hiddenImproveCount} weak-spot note${panel.hiddenImproveCount === 1 ? "" : "s"}`
											: "weak spots"}{" "}
										are paused so nothing gives the method away.
									</span>
								</div>
							)}
						</div>
					</section>

					{/* Weak spots stay hidden while solving a spoiler-protected task. */}
					{!spoilerProtected && (
						<section className="space-y-2">
							<h3 className="text-xs font-semibold text-foreground/90">Weak spots to watch</h3>
							{panel && panel.topicsToImprove.length > 0 ? (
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
					)}

					{allSessionEvidence.length > 0 && (
						<details className="group space-y-2 rounded-xl border border-border/50 bg-card/45 px-3 py-1.5">
							<summary className="flex min-h-9 [@media(pointer:coarse)]:min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-foreground [&::-webkit-details-marker]:hidden">
								<span>Recorded answers ({allSessionEvidence.length})</span>
								<ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 transition-transform group-open:rotate-180" />
							</summary>
							<div className="flex items-start justify-between gap-2">
								<div className="space-y-0.5">
									<p className="text-xs text-muted-foreground">
										Excluding an item keeps the chat but ignores it in mastery.
									</p>
								</div>
								{excludedSessionCount > 0 && (
									<button
										type="button"
										onClick={() => setShowExcluded((v) => !v)}
										className="inline-flex min-h-9 lg:min-h-7 [@media(pointer:coarse)]:min-h-11 shrink-0 items-center rounded-lg border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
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
										disabled={pendingEntryId === lastExcluded.id}
										onClick={() => void restoreEntry(lastExcluded.id)}
										className="min-h-8 [@media(pointer:coarse)]:min-h-11 shrink-0 rounded-md px-2.5 py-1 font-medium text-foreground underline underline-offset-2 hover:bg-accent disabled:opacity-50"
									>
										{pendingEntryId === lastExcluded.id ? "Restoring…" : "Undo"}
									</button>
								</div>
							)}
							{visibleSessionEvidence.length > 0 ? (
								<ul className="rounded-xl border border-border/60 bg-card/70 divide-y divide-border/50 overflow-hidden">
									{visibleSessionEvidence.map((item) => {
										const hideVerdict = Boolean(item.verdictHidden) || (spoilerProtected && !item.excluded);
										const isPending = pendingEntryId === item.id;
										return (
											<li
												key={item.id}
												className={cn(
													"px-3.5 py-2.5 text-xs space-y-2",
													item.excluded && "opacity-75",
												)}
											>
												<div className="space-y-0.5">
													<p className="font-semibold text-foreground break-words">{item.topic}</p>
													<p className="text-muted-foreground">
														{item.excluded ? "Excluded" : (item.summaryLabel || item.helpLabel)}
													</p>
												</div>
												{!hideVerdict && item.verdict && (
													<p className="text-muted-foreground leading-relaxed">{item.verdict}</p>
												)}
												{!item.excluded ? (
													<button
														type="button"
														disabled={isPending}
														onClick={() => void excludeEntry(item.id, item.topic)}
														className="inline-flex min-h-9 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center rounded-md border border-border/70 bg-background/80 px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
													>
														{isPending ? "Excluding…" : "Exclude from progress"}
													</button>
												) : (
													<button
														type="button"
														disabled={isPending}
														onClick={() => void restoreEntry(item.id)}
														className="inline-flex min-h-9 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center rounded-md border border-border/70 bg-background/80 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
													>
														{isPending ? "Restoring…" : "Include in progress again"}
													</button>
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
						</details>
					)}

					{/* 4. Collapsible Other Subject Topics (keeps panel lean!) */}
					{otherTopics.length > 0 && (
						<details className="group rounded-xl border border-border/50 bg-card/45 px-3 py-1.5">
							<summary className="flex min-h-9 [@media(pointer:coarse)]:min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
								<span>
									Other {panel?.subject ? `${panel.subject} ` : ""}topics ({otherTopics.length})
								</span>
								<ChevronDownIcon className="size-3.5 shrink-0 transition-transform group-open:rotate-180" />
							</summary>
							<ul className="mt-2 pb-1.5 space-y-2">{otherTopics.map(renderTopicRow)}</ul>
						</details>
					)}

					<details className="group rounded-xl border border-border/50 bg-card/45 px-3 py-1.5" onToggle={e=>setShowContext(e.currentTarget.open)}>
						<summary className="flex min-h-9 [@media(pointer:coarse)]:min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
							<span>What does the tutor receive?</span>
							<ChevronDownIcon className="size-3.5 shrink-0 transition-transform group-open:rotate-180" />
						</summary>
						{showContext && <TutorContextPanel key={chatId+String(spoilerProtected)} chatId={chatId} hidden={spoilerProtected} />}
					</details>
				</div>

				<div className="border-t border-border/70 px-4 py-3 space-y-1">
					{(() => {
						const q = new URLSearchParams();
						if (panel?.subject) q.set("subject", panel.subject);
						if (panel?.topic || primaryTopic?.title) q.set("topic", panel?.topic || primaryTopic!.title);
						q.set("returnTo", `/chat/${chatId}`);
						const profileHref = `/memory?${q.toString()}`;
						return (
							<div className="flex items-center gap-1.5">
								<Link
									href={profileHref}
									onClick={onClose}
									className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl border border-border/70 bg-card px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-accent"
								>
									<span className="truncate">
										{panel?.subject ? `Open ${panel.subject} in Learning Profile` : "Open full Learning Profile"}
									</span>
									<ArrowRightIcon className="size-3.5 shrink-0" />
								</Link>
								<a
									href={profileHref}
									target="_blank"
									rel="noopener noreferrer"
									aria-label="Open Learning Profile in a new tab"
									title="Open in a new tab"
									className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-border/70 bg-card text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
								>
									<ExternalLinkIcon className="size-3.5" />
								</a>
							</div>
						);
					})()}
					<p className="text-center text-[11px] text-muted-foreground">
						Your chat stays saved — use Back to session anytime
					</p>
				</div>
			</aside>
		</>
	);
}
