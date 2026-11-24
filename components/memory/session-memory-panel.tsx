"use client";

/**
 * Quiet right-hand Learning Profile panel for active sessions.
 * Matches SideThreadPanel's desktop dock + iPad (<1024px) overlay drawer geometry.
 * Enforces strict spoiler protection while a practice problem is active.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BookOpenCheckIcon, ExternalLinkIcon, RefreshCwIcon, ShieldCheckIcon, XIcon } from "lucide-react";
import { useServerEvent, useServerResync } from "@/components/server-events";
import type { SessionMemoryPanelView } from "@/src/core";
import { cn } from "@/lib/utils";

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
	const [subjectDraft, setSubjectDraft] = useState("");
	const [topicDraft, setTopicDraft] = useState("");
	const [savingFocus, setSavingFocus] = useState(false);
	const [refreshingCurator, setRefreshingCurator] = useState(false);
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

	if (!open) return null;

	const spoilerProtected = activeProblem || panel?.spoilerProtected === true;

	async function saveFocus() {
		setSavingFocus(true);
		setStatusMessage(null);
		try {
			const res = await fetch("/api/learner/memory", {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					kind: "session_context",
					chatId,
					subject: subjectDraft,
					topic: topicDraft,
				}),
			});
			if (res.ok) {
				const data = (await res.json()) as { panel?: SessionMemoryPanelView };
				if (data.panel) setPanel(data.panel);
				setStatusMessage("Session focus updated.");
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

	async function excludeEntry(entryId: string) {
		const res = await fetch(`/api/learner/evidence/${encodeURIComponent(entryId)}/adjust`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				action: "exclude",
				reasonCategory: "other",
				note: "Excluded from session side panel.",
			}),
		});
		if (res.ok) void load();
	}

	async function refreshInsights() {
		setRefreshingCurator(true);
		setStatusMessage(null);
		try {
			const res = await fetch("/api/learner/curator/run", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ force: true }),
			});
			const data = (await res.json().catch(() => ({}))) as { summary?: string; error?: string };
			if (!res.ok) {
				setStatusMessage(data.error ?? "Configure a model in Settings to refresh AI study notes.");
			} else {
				setStatusMessage(data.summary ?? "Learning profile refreshed.");
				void load();
			}
		} finally {
			setRefreshingCurator(false);
		}
	}

	return (
		<>
			{/* Tap-outside backdrop on iPad / narrow screens */}
			<div
				aria-hidden="true"
				onClick={onClose}
				className="fixed inset-0 z-40 bg-black/35 lg:hidden"
			/>
			<aside
				aria-label="Session Learning Profile"
				data-testid="session-memory-panel"
				className="flex w-[22rem] max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-50 max-lg:w-[min(22rem,calc(100vw-1rem))] max-lg:shadow-2xl shrink-0 flex-col border-l border-border bg-background"
			>
				<div className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-3">
					<div className="flex items-center gap-2 min-w-0">
						<BookOpenCheckIcon className="size-4 shrink-0 text-muted-foreground" />
						<span className="truncate text-sm font-medium text-foreground">Learning Profile</span>
					</div>
					<div className="flex items-center gap-1">
						<button
							type="button"
							title="Refresh Insights"
							aria-label="Refresh Insights"
							disabled={refreshingCurator}
							onClick={() => void refreshInsights()}
							className="flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
						>
							<RefreshCwIcon className={cn("size-3.5", refreshingCurator && "animate-spin")} />
						</button>
						<button
							type="button"
							aria-label="Close Learning Profile panel"
							onClick={onClose}
							className="flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							<XIcon className="size-4" />
						</button>
					</div>
				</div>

				<div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-4 text-sm">
					{statusMessage && (
						<p className="rounded-md border border-border bg-card px-2.5 py-1.5 text-xs text-muted-foreground">
							{statusMessage}
						</p>
					)}

					{/* Session Focus */}
					<section className="space-y-2 rounded-lg border border-border/70 bg-card/60 p-3">
						<div className="flex items-center justify-between">
							<h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
								Session Focus
							</h3>
							<button
								type="button"
								disabled={savingFocus}
								onClick={() => void saveFocus()}
								className="rounded px-2 py-0.5 text-xs text-foreground border border-border hover:bg-accent transition-colors disabled:opacity-50"
							>
								{savingFocus ? "Saving…" : "Save"}
							</button>
						</div>
						<div className="grid grid-cols-1 gap-2">
							<input
								type="text"
								value={subjectDraft}
								onChange={(e) => setSubjectDraft(e.target.value)}
								placeholder="Subject (e.g. Physics)"
								aria-label="Session subject"
								className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground/60"
							/>
							<input
								type="text"
								value={topicDraft}
								onChange={(e) => setTopicDraft(e.target.value)}
								placeholder="Topic (e.g. Integration by Parts)"
								aria-label="Session topic"
								className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground/60"
							/>
						</div>
						<label className="flex items-center justify-between gap-2 pt-1 text-xs text-muted-foreground cursor-pointer">
							<span>Fresh Practice (pause profile context)</span>
							<input
								type="checkbox"
								checked={panel?.memoryDisabled === true}
								onChange={(e) => void toggleFreshPractice(e.target.checked)}
								className="size-4 accent-foreground"
							/>
						</label>
					</section>

					{/* Related Topics Progress */}
					<section className="space-y-2">
						<h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
							Topic Progress
						</h3>
						{loading && !panel ? (
							<p className="text-xs text-muted-foreground">Loading…</p>
						) : panel && panel.competencies.length > 0 ? (
							<ul className="space-y-1.5">
								{panel.competencies.map((item) => (
									<li
										key={item.id}
										className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-card/50 px-2.5 py-2"
									>
										<div className="min-w-0">
											<p className="truncate text-xs font-medium text-foreground">{item.title}</p>
											{item.dueLabel && (
												<p className="text-[11px] text-muted-foreground">{item.dueLabel}</p>
											)}
										</div>
										<span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
											{item.statusLabel}
										</span>
									</li>
								))}
							</ul>
						) : (
							<p className="text-xs text-muted-foreground">
								Set a subject above or finish a practice question to see your progress here.
							</p>
						)}
					</section>

					{/* Topics to Improve — Strictly Spoiler-Protected during Active Problems */}
					<section className="space-y-2">
						<h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
							Topics to Improve
						</h3>
						{spoilerProtected ? (
							<div
								data-testid="spoiler-protection-notice"
								className="flex items-start gap-2 rounded-md border border-border/70 bg-card/60 p-2.5 text-xs text-muted-foreground"
							>
								<ShieldCheckIcon className="mt-0.5 size-3.5 shrink-0" />
								<span>
									Hidden while you work on this problem to avoid spoilers.
									{panel && panel.hiddenImproveCount > 0
										? ` (${panel.hiddenImproveCount} item${panel.hiddenImproveCount === 1 ? "" : "s"} paused)`
										: ""}
								</span>
							</div>
						) : panel && panel.topicsToImprove.length > 0 ? (
							<ul className="space-y-1.5">
								{panel.topicsToImprove.map((wp) => (
									<li key={wp.id} className="rounded-md border border-border/60 bg-card/50 px-2.5 py-2">
										<p className="text-xs font-medium text-foreground">{wp.title}</p>
										<p className="mt-0.5 text-[11px] text-muted-foreground">{wp.pattern}</p>
									</li>
								))}
							</ul>
						) : (
							<p className="text-xs text-muted-foreground">No active weak spots recorded for this topic.</p>
						)}
					</section>

					{/* Collapsible Active Tutor Context (collapsed by default) */}
					<details className="rounded-md border border-border/60 bg-card/40 p-2.5">
						<summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
							Active Tutor Context
						</summary>
						<ul className="mt-2 space-y-1 text-xs text-muted-foreground">
							{(panel?.activeTutorContextSummary ?? ["No prior profile context attached yet."]).map((line, idx) => (
								<li key={idx}>• {line}</li>
							))}
						</ul>
					</details>

					{/* Recorded Items in This Session */}
					{panel && panel.recentSessionEvidence.length > 0 && (
						<section className="space-y-2">
							<h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
								Recorded in This Session
							</h3>
							<ul className="space-y-1.5">
								{panel.recentSessionEvidence.slice(0, 6).map((item) => (
									<li
										key={item.id}
										className={cn(
											"rounded-md border border-border/60 bg-card/50 px-2.5 py-2 text-xs",
											item.excluded && "opacity-55",
										)}
									>
										<div className="flex items-center justify-between gap-2">
											<span className="truncate font-medium text-foreground">{item.topic}</span>
											<span className="shrink-0 text-[11px] text-muted-foreground">{item.helpLabel}</span>
										</div>
										<p className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">{item.verdict}</p>
										{!item.excluded && (
											<button
												type="button"
												onClick={() => void excludeEntry(item.id)}
												className="mt-1 text-[11px] text-muted-foreground underline hover:text-foreground"
											>
												Exclude from progress
											</button>
										)}
									</li>
								))}
							</ul>
						</section>
					)}
				</div>

				<div className="border-t border-border px-3.5 py-2.5">
					<Link
						href="/memory"
						className="flex min-h-10 items-center justify-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
					>
						<span>Open full Learning Profile</span>
						<ExternalLinkIcon className="size-3.5" />
					</Link>
				</div>
			</aside>
		</>
	);
}
