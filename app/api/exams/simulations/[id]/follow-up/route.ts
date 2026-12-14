import { ExamSimConflictError, ExamSimValidationError, launchExamFollowUpSession, parseCalendarTaskRef, recordCalendarLaunch, stores } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
	const mode = body.mode === "teach" ? "teach" : body.mode === "practice" ? "practice" : null;
	if (!mode) {
		return Response.json({ error: "mode must be 'teach' or 'practice'" }, { status: 400 });
	}
	const taskId = typeof body.taskId === "string" && body.taskId.trim() ? body.taskId.trim() : undefined;
	const fresh = body.fresh === true;

	try {
		const launched = await launchExamFollowUpSession(id, {
			mode,
			...(taskId ? { taskId } : {}),
			...(fresh ? { fresh: true } : {}),
		});
		if (!launched) {
			return Response.json({ error: "Graded practice exam not found" }, { status: 404 });
		}
		// A study calendar follow-up of a task missed in a mock exam: the session's evidence then completes it.
		const calendarTask = parseCalendarTaskRef(body.calendarTask);
		const sim = calendarTask && taskId ? stores.examSimStore.getSimulation(id) : null;
		const nodeId = sim?.tasks.find(t => t.id === taskId)?.roadmapNodeId;
		if (calendarTask && sim?.goalId && nodeId) {
			await recordCalendarLaunch(calendarTask, { kind: "chat", id: launched.chatId, goalId: sim.goalId, nodeId, mode });
		}
		return Response.json(launched, { status: 201 });
	} catch (err) {
		if (err instanceof ExamSimConflictError) {
			return Response.json({ error: err.message }, { status: 409 });
		}
		if (err instanceof ExamSimValidationError) {
			return Response.json({ error: err.message }, { status: 400 });
		}
		return Response.json(
			{ error: err instanceof Error ? err.message : "Could not start follow-up session" },
			{ status: 500 },
		);
	}
}
