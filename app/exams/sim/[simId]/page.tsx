import { notFound } from "next/navigation";
import { ExamRunner } from "@/components/exams-sim/exam-runner";
import { getExamSimulationForClient } from "@/src/server";
import { requirePageAuth } from "../../../_lib/auth.ts";

export const dynamic = "force-dynamic";

export default async function ExamSimulationPage({ params }: { params: Promise<{ simId: string }> }) {
	const { simId } = await params;
	await requirePageAuth(`/exams/sim/${simId}`);
	const simulation = getExamSimulationForClient(simId);
	if (!simulation) notFound();
	return <ExamRunner initialSimulation={simulation} />;
}
