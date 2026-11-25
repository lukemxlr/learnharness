import { notFound } from "next/navigation";
import { ExamWorkspace } from "@/components/exams/exam-workspace";
import {
	getGoalWithReadiness,
	getLearnerMemorySnapshot,
	listExamSimulations,
	stores,
} from "@/src/server";
import { requirePageAuth } from "../../_lib/auth.ts";

export const dynamic = "force-dynamic";

export default async function ExamDetailPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	await requirePageAuth(`/exams/${id}`);
	const data = getGoalWithReadiness(id);
	if (!data) notFound();

	const memory = getLearnerMemorySnapshot();
	const simulations = listExamSimulations(id);
	const allChats = stores.chatStore.listChats();
	const linkedSet = new Set(data.goal.linkedSessionIds);
	const relatedSessions = allChats
		.filter(
			(c) =>
				linkedSet.has(c.id) ||
				c.title.toLowerCase().includes(data.goal.subject.toLowerCase()) ||
				c.title.toLowerCase().includes(data.goal.title.toLowerCase()),
		)
		.map((c) => ({ ...c, busy: false, compacting: false }));

	return (
		<ExamWorkspace
			initialData={data}
			initialCompetencies={memory.competencies}
			initialCanonicalCompetencyIds={memory.canonicalCompetencyIds}
			initialWatchpoints={memory.watchpoints}
			initialEvidence={memory.evidence}
			initialSimulations={simulations}
			initialSessions={relatedSessions}
		/>
	);
}
