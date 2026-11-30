import { ExamsOverview } from "@/components/exams/exams-overview";
import { listExamSimulations, listGoalsWithReadiness } from "@/src/server";
import { requirePageAuth } from "../_lib/auth.ts";
import { resolveLibraryEntryById } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function ExamsPage({ searchParams }: { searchParams: Promise<{ library?: string }> }) {
	await requirePageAuth("/exams");
	const { library } = await searchParams;
	const entry = library ? resolveLibraryEntryById(library)?.entry : undefined;
	const initialGoals = listGoalsWithReadiness();
	const initialSimulations = listExamSimulations();
	return <ExamsOverview initialGoals={initialGoals} initialSimulations={initialSimulations}
		initialLibraryRef={entry ? { id: entry.id, kind: entry.kind, labelSnapshot: entry.relPath } : undefined} />;
}
