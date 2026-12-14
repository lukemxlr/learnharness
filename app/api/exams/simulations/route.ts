import {
	ModelsNotConfiguredError,
	ProviderKeyMissingError,
	parseLibraryRefArray,
	type ExamSimSourceMode,
} from "@/src/core";
import { createMockExamSimulation, listExamSimulations, parseCalendarTaskRef, recordCalendarLaunch } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	const url = new URL(req.url);
	const goalId = url.searchParams.get("goalId") || undefined;
	return Response.json(
		{ simulations: listExamSimulations(goalId) },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body) return Response.json({ error: "Invalid JSON body" }, { status: 400 });

	const sourceMode: ExamSimSourceMode | undefined =
		body.sourceMode === "goal_scope" || body.sourceMode === "uploaded_docs" || body.sourceMode === "prompt"
			? body.sourceMode
			: undefined;

	try {
		const simulation = await createMockExamSimulation({
			...(typeof body.title === "string" ? { title: body.title } : {}),
			...(typeof body.subject === "string" ? { subject: body.subject } : {}),
			...(typeof body.goalId === "string" && body.goalId.trim() ? { goalId: body.goalId.trim() } : {}),
			...(sourceMode ? { sourceMode } : {}),
			...(typeof body.sourcePrompt === "string" ? { sourcePrompt: body.sourcePrompt } : {}),
			...(Array.isArray(body.sourceAttachmentIds) ? { sourceAttachmentIds: body.sourceAttachmentIds.map(String) } : {}),
			sourceLibraryRefs: parseLibraryRefArray(body.sourceLibraryRefs),
			...(body.durationMinutes === null || typeof body.durationMinutes === "number"
				? { durationMinutes: body.durationMinutes as number | null }
				: {}),
			...(typeof body.taskCount === "number" ? { taskCount: body.taskCount } : {}),
			...(Array.isArray(body.permittedAids) ? { permittedAids: body.permittedAids.map(String) } : {}),
			...(body.templateOnly === true ? { templateOnly: true } : {}),
			...(Array.isArray(body.topics) ? { topics: body.topics.map(String) } : {}),
		});
		// A mock exam planned in the study calendar: its grading and saved results complete the task and update the plan.
		const calendarTask = parseCalendarTaskRef(body.calendarTask);
		if (calendarTask && simulation.goalId) {
			await recordCalendarLaunch({ ...calendarTask, kind: "mock_exam" }, { kind: "exam_sim", id: simulation.id, goalId: simulation.goalId, mode: "mock_exam" });
		}
		return Response.json({ simulation }, { status: 201 });
	} catch (err) {
		if (err instanceof ModelsNotConfiguredError || err instanceof ProviderKeyMissingError) {
			return Response.json(err.envelope, { status: 503 });
		}
		return Response.json(
			{ error: err instanceof Error ? err.message : "Could not generate practice exam" },
			{ status: 500 },
		);
	}
}
