import { ExamsOverview } from "@/components/exams/exams-overview";
import { listExamSimulations, listGoalsWithReadiness } from "@/src/server";
import { requirePageAuth } from "../_lib/auth.ts";

export const dynamic = "force-dynamic";

export default async function ExamsPage() {
	await requirePageAuth("/exams");
	const initialGoals = listGoalsWithReadiness();
	const initialSimulations = listExamSimulations();
	return <ExamsOverview initialGoals={initialGoals} initialSimulations={initialSimulations} />;
}
