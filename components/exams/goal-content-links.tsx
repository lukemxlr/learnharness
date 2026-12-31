"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Link2Icon, UnlinkIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { GoalLinkedContent, GoalLinkKind } from "@/src/core";

type LinkableItem = GoalLinkedContent["available"]["sessions"][number] | GoalLinkedContent["available"]["exercises"][number] | GoalLinkedContent["available"]["cards"][number];

export function GoalContentLinks({
	goalId,
	onChanged,
}: {
	goalId: string;
	onChanged?: () => void;
}) {
	const [data, setData] = useState<GoalLinkedContent | null>(null);
	const [loading, setLoading] = useState(true);
	const [busyKey, setBusyKey] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setError(null);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(goalId)}/links`, { cache: "no-store" });
			const body = (await res.json().catch(() => ({}))) as GoalLinkedContent & { error?: string };
			if (!res.ok) {
				setError(body.error ?? "Could not load linked content.");
				return;
			}
			setData(body);
		} catch {
			setError("Network error while loading linked content.");
		} finally {
			setLoading(false);
		}
	}, [goalId]);

	useEffect(() => {
		void load();
	}, [load]);

	async function toggle(kind: GoalLinkKind, id: string, linked: boolean) {
		const key = `${kind}:${id}`;
		setBusyKey(key);
		setError(null);
		try {
			const res = linked
				? await fetch(
						`/api/goals/${encodeURIComponent(goalId)}/links?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`,
						{ method: "DELETE" },
					)
				: await fetch(`/api/goals/${encodeURIComponent(goalId)}/links`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ kind, id }),
					});
			const body = (await res.json().catch(() => ({}))) as { error?: string };
			if (!res.ok) {
				setError(body.error ?? (linked ? "Could not unlink this item." : "Could not link this item."));
				return;
			}
			await load();
			onChanged?.();
		} catch {
			setError(linked ? "Network error while unlinking this item." : "Network error while linking this item.");
		} finally {
			setBusyKey(null);
		}
	}

	if (loading && !data) {
		return <p className="rounded-xl border border-border/60 bg-card/80 p-6 text-center text-sm text-muted-foreground">Loading existing content…</p>;
	}

	const sessionCount = data?.linked.sessions.length ?? 0;
	const exerciseCount = data?.linked.exercises.length ?? 0;
	const cardCount = data?.linked.cards.length ?? 0;
	// Unreadable originals are absent from the catalog but still have removable links.
	const availableCardIds = new Set(data?.available.cards.map(card => card.id));
	const cards = data ? [...data.available.cards, ...data.linked.cards.filter(card => !availableCardIds.has(card.id))] : [];

	return (
		<div data-testid="goal-content-links" className="space-y-4">
			<div className="space-y-1">
				<h2 className="text-base font-semibold text-foreground">Link existing content</h2>
				<p className="text-sm text-muted-foreground">
					Link existing sessions, exercises or flashcards by their original ID. One original can belong to several goals;
					unlinking only removes the reference from this goal and never deletes the original.
				</p>
			</div>
			{error && (
				<div role="alert" className="rounded-xl border border-destructive/40 bg-card px-4 py-3 text-sm text-destructive">
					{error}
				</div>
			)}
			<div className="grid gap-2 sm:grid-cols-3">
				<div className="rounded-xl border border-border/60 bg-card/80 px-4 py-3">
					<p className="text-xs text-muted-foreground">Linked sessions</p>
					<p className="text-lg font-semibold text-foreground">{sessionCount}</p>
				</div>
				<div className="rounded-xl border border-border/60 bg-card/80 px-4 py-3">
					<p className="text-xs text-muted-foreground">Linked exercises</p>
					<p className="text-lg font-semibold text-foreground">{exerciseCount}</p>
				</div>
				<div className="rounded-xl border border-border/60 bg-card/80 px-4 py-3">
					<p className="text-xs text-muted-foreground">Linked flashcards</p>
					<p className="text-lg font-semibold text-foreground">{cardCount}</p>
				</div>
			</div>

			<section className="space-y-2" aria-labelledby="link-sessions-heading">
				<h3 id="link-sessions-heading" className="text-sm font-semibold text-foreground">Sessions</h3>
				{data?.available.sessions.length ? (
					data.available.sessions.map((session) => (
						<div key={session.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-card/85 px-4 py-3">
							<div className="min-w-0 flex-1">
								<Link href={`/chat/${session.id}`} className="font-medium text-sm text-foreground hover:underline">
									{session.title}
								</Link>
								<p className="text-xs text-muted-foreground">
									{session.kind === "practice" ? "Practice" : "Lesson"} ·{" "}
									{session.primaryGoalId === goalId
										? "Primary goal for this session"
										: session.primaryGoalId
											? "Primary goal stays in another plan"
											: "No primary goal"}
								</p>
							</div>
							<LinkToggle
								kind="session"
								item={session}
								busy={busyKey === `session:${session.id}`}
								onToggle={() => void toggle("session", session.id, session.linked)}
							/>
						</div>
					))
				) : (
					<p className="rounded-xl border border-border/60 bg-card/80 p-4 text-sm text-muted-foreground">No existing sessions available yet.</p>
				)}
			</section>

			<section className="space-y-2" aria-labelledby="link-exercises-heading">
				<h3 id="link-exercises-heading" className="text-sm font-semibold text-foreground">Exercises</h3>
				{data?.available.exercises.length ? (
					data.available.exercises.map((exercise) => (
						<div key={exercise.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-card/85 px-4 py-3">
							<div className="min-w-0 flex-1">
								<Link href={`/exams/sim/${exercise.id}`} className="font-medium text-sm text-foreground hover:underline">
									{exercise.title}
								</Link>
								<p className="text-xs text-muted-foreground">
									{exercise.subject} · {exercise.status.replaceAll("_", " ")}
									{exercise.primaryGoalId === goalId ? " · Primary goal" : ""}
								</p>
							</div>
							<LinkToggle
								kind="exercise"
								item={exercise}
								busy={busyKey === `exercise:${exercise.id}`}
								onToggle={() => void toggle("exercise", exercise.id, exercise.linked)}
							/>
						</div>
					))
				) : (
					<p className="rounded-xl border border-border/60 bg-card/80 p-4 text-sm text-muted-foreground">No existing exercises available yet.</p>
				)}
			</section>

			<section className="space-y-2" aria-labelledby="link-cards-heading">
				<h3 id="link-cards-heading" className="text-sm font-semibold text-foreground">Flashcards</h3>
				{cards.length ? (
					cards.map((card) => (
						<div key={card.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-card/85 px-4 py-3">
							<div className="min-w-0 flex-1">
								<p className="font-medium text-sm text-foreground">{card.question}</p>
								<p className="text-xs text-muted-foreground">
									{availableCardIds.has(card.id)
										? <>{card.deckNames.length > 0 ? card.deckNames.join(", ") : "No deck"} · {card.answer}</>
										: "Original card unavailable"}
								</p>
							</div>
							<LinkToggle
								kind="card"
								item={card}
								busy={busyKey === `card:${card.id}`}
								onToggle={() => void toggle("card", card.id, card.linked)}
							/>
						</div>
					))
				) : (
					<p className="rounded-xl border border-border/60 bg-card/80 p-4 text-sm text-muted-foreground">No existing flashcards available yet.</p>
				)}
			</section>
		</div>
	);
}

function LinkToggle({
	kind,
	item,
	busy,
	onToggle,
}: {
	kind: GoalLinkKind;
	item: LinkableItem;
	busy: boolean;
	onToggle: () => void;
}) {
	const linked = item.linked;
	return (
		<Button
			type="button"
			size="sm"
			variant={linked ? "outline" : "default"}
			disabled={busy}
			aria-pressed={linked}
			data-testid={`link-${kind}-${item.id}`}
			onClick={onToggle}
			className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5"
		>
			{linked ? <UnlinkIcon className="size-3.5" /> : <Link2Icon className="size-3.5" />}
			{busy ? "…" : linked ? "Unlink" : "Link"}
		</Button>
	);
}
