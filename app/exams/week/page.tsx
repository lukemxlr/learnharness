import Link from "next/link";
import { TopBar } from "@/components/top-bar";
import { WeeklyPlan } from "@/components/exams/weekly-plan";
import { getWeek } from "@/src/server";
import { requirePageAuth } from "../../_lib/auth.ts";

export const dynamic = "force-dynamic";

export default async function WeeklyPlanPage() {
	await requirePageAuth("/exams/week");
	return <div className="study-page flex h-dvh flex-col bg-background text-foreground">
		<TopBar>
			<Link href="/exams" className="inline-flex min-h-11 items-center text-sm underline">Study Plans</Link>
			<h1 className="font-title text-2xl tracking-tight">Weekly plan</h1>
		</TopBar>
		<main className="flex-1 overflow-y-auto p-5">
			<WeeklyPlan initial={getWeek()} />
		</main>
	</div>;
}
