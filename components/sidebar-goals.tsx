"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { GoalWithReadiness, LearningGoal } from "@/src/core";
import { useServerEvent, useServerResync } from "./server-events";
import { cn } from "@/lib/utils";

export function SidebarGoals({ pathname, onNavigate }: { pathname: string | null; onNavigate: (href: string) => void }) {
	const [goals, setGoals] = useState<LearningGoal[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [revision, setRevision] = useState(0);
	const refresh = () => setRevision(version => version + 1);
	useServerEvent("goals-changed", refresh);
	useServerResync(refresh);
	useEffect(() => {
		const controller = new AbortController();
		async function load() {
			try {
				const response = await fetch("/api/goals", { cache: "no-store", signal: controller.signal });
				if (!response.ok) throw new Error("Could not load study plans");
				const data: { goals: GoalWithReadiness[] } = await response.json();
				const active = data.goals.map(item => item.goal).filter(goal => goal.status === "active");
				if (!controller.signal.aborted) {
					setGoals(active);
					setFailed(false);
				}
			} catch {
				if (!controller.signal.aborted) setFailed(true);
			}
		}
		void load();
		return () => controller.abort();
	}, [revision]);

	return <div data-testid="sidebar-active-goals" className="flex flex-1 flex-col gap-1 px-3 text-sm">
		{failed ? <div role="alert" className="px-2 py-3">Could not load study plans.
			<button type="button" className="min-h-11 px-2 underline" onClick={refresh}>Retry</button>
		</div> : goals === null ? <p role="status" className="px-2 py-3">Loading study plans…</p> :
			goals.length === 0 ? <p className="px-2 py-3 text-muted-foreground">No active goals</p> :
			goals.map(goal => {
				const href = "/exams/" + encodeURIComponent(goal.id);
				return <Link key={goal.id} href={href} prefetch={false} onClick={() => onNavigate(href)}
					aria-current={pathname === href ? "page" : undefined}
					className={cn("flex min-h-11 flex-col justify-center rounded-lg px-2.5 py-2 hover:bg-accent", pathname === href && "bg-accent")}>
					<span className="line-clamp-2 font-medium [overflow-wrap:anywhere]">{goal.title}</span>
					{goal.subject !== goal.title && <span className="truncate text-xs text-muted-foreground">{goal.subject}</span>}
				</Link>;
			})}
		<Link href="/exams" className="flex min-h-11 items-center px-2.5 font-medium underline-offset-4 hover:underline" onClick={() => onNavigate("/exams")}>View all study plans</Link>
	</div>;
}
