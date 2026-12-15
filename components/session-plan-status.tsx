"use client";

import { useEffect, useState } from "react";
import type { PlannedSession, PlannedSourceReadStatus } from "@/src/core";

const STATE_LABELS: Record<PlannedSourceReadStatus["state"], string> = {
	pending: "Not read yet", read: "Read", partial: "Partly read", unavailable: "Unavailable",
};

/** Read state of one planned source, as shown to the learner. */
export function plannedSourceLabel(status: PlannedSourceReadStatus | undefined) {
	if (!status) return STATE_LABELS.pending;
	const pages = status.state === "partial" && status.pagesRead?.length ? ` (pages ${status.pagesRead.join(", ")})` : "";
	return STATE_LABELS[status.state] + pages + (status.reason && status.state !== "read" ? ` · ${status.reason}` : "");
}

/**
 * The session spec chosen before launch and whether the tutor read each planned source.
 * Refreshes after every turn (`refreshKey` changes) from the session's stored context.
 */
export function SessionPlanStatus({ chatId, initial, refreshKey }: { chatId: string; initial?: PlannedSession; refreshKey?: unknown }) {
	const [plan, setPlan] = useState(initial);
	const hasPlan = !!initial;
	useEffect(() => {
		if (!hasPlan) return;
		let cancelled = false;
		fetch(`/api/chats/${encodeURIComponent(chatId)}?view=plan`, { cache: "no-store" })
			.then(res => (res.ok ? res.json() : null))
			.then((body: { plannedSession?: PlannedSession } | null) => { if (!cancelled && body?.plannedSession) setPlan(body.plannedSession); })
			.catch(() => { /* keep the last known status */ });
		return () => { cancelled = true; };
	}, [chatId, hasPlan, refreshKey]);
	if (!plan) return null;
	const status = new Map((plan.readStatus ?? []).map(s => [s.sourceId, s]));
	const read = plan.sources.filter(s => status.get(s.sourceId)?.state === "read").length;
	const problems = plan.sources.filter(s => status.get(s.sourceId)?.state === "unavailable").length + (plan.dropped?.length ?? 0);
	// The objective, pass criterion and review list stay visible: the learner sees the plan whatever the tutor says.
	return <div className="min-w-0 space-y-1 break-words text-xs" data-testid="session-plan-status">
		<details>
			<summary className="cursor-pointer text-muted-foreground">
				Session plan · {read} of {plan.sources.length} planned source{plan.sources.length === 1 ? "" : "s"} read
				{problems > 0 && <span className="text-warning"> · {problems} unavailable</span>}
			</summary>
			<ul className="mt-1 space-y-0.5">{plan.sources.map(s => {
				const st = status.get(s.sourceId);
				return <li key={s.sourceId}>
					{s.path.split("/").pop()}{s.pages?.length ? " · p. " + s.pages.join(", ") : ""}{s.exercises?.length ? " · " + s.exercises.join(", ") : ""}
					{" · "}<span className={st?.state === "unavailable" || st?.state === "partial" ? "text-warning" : st?.state === "read" ? "" : "text-muted-foreground"}>{plannedSourceLabel(st)}</span>
				</li>;
			})}
			{!plan.sources.length && <li className="text-warning">No planned source is available in this session.</li>}
			{!!plan.dropped?.length && <li className="text-warning">{plan.dropped.length} planned source{plan.dropped.length === 1 ? " was" : "s were"} left out: not permitted in this session.</li>}
			</ul>
		</details>
		<dl className="grid gap-1 rounded-md border border-border bg-muted/40 p-2 sm:grid-cols-[auto_1fr] sm:gap-x-3" data-testid="session-plan-spec">
			<dt className="font-medium">Objective</dt><dd>{plan.objective || <span className="text-muted-foreground">Not set</span>}</dd>
			<dt className="font-medium">Pass when</dt><dd>{plan.passCriterion || <span className="text-muted-foreground">Not set</span>}</dd>
			{!!plan.priorReview.length && <><dt className="font-medium">Review first</dt>
				<dd><ul className="list-disc pl-4">{plan.priorReview.map(r => <li key={r}>{r}</li>)}</ul></dd></>}
		</dl>
	</div>;
}
