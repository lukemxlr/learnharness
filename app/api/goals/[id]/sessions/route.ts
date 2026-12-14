import { launchGoalSession, parseCalendarTaskRef, parsePlannedSessionInput, recordCalendarLaunch } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => ({}))) as {
		nodeId?: unknown;
		mode?: unknown;
		fresh?: unknown;
		preferExam?: unknown;
		title?: unknown;
		openingPrompt?: unknown;
		competencyIds?: unknown;
		hiddenWatchpointIds?: unknown;
		plannedSession?: unknown;
		/** The study calendar task this session is for: its evidence then completes the task. */
		calendarTask?: unknown;
	};
	const mode =
		body.mode === "practice" ||
		body.mode === "blind_retest" ||
		body.mode === "contrast_drill" ||
		body.mode === "refresh_check"
			? body.mode
			: "teach";
	const calendarTask = parseCalendarTaskRef(body.calendarTask);
	const parsedPlan = parsePlannedSessionInput(body.plannedSession);
	const plannedSession = parsedPlan && calendarTask ? { ...parsedPlan, calendarTaskId: calendarTask.id } : parsedPlan;
	try {
		const launched = launchGoalSession(id, {
			...(typeof body.nodeId === "string" && body.nodeId.trim() ? { nodeId: body.nodeId.trim() } : {}),
			mode,
			...(body.preferExam === true ? { preferExam: true } : {}),
			...(body.fresh === true ? { fresh: true } : {}),
			...(typeof body.title === "string" && body.title.trim() ? { title: body.title.trim() } : {}),
			...(typeof body.openingPrompt === "string" && body.openingPrompt.trim() ? { openingPrompt: body.openingPrompt.trim() } : {}),
			...(Array.isArray(body.competencyIds) ? { competencyIds: body.competencyIds.filter((x): x is string => typeof x === "string") } : {}),
			...(Array.isArray(body.hiddenWatchpointIds) ? { hiddenWatchpointIds: body.hiddenWatchpointIds.filter((x): x is string => typeof x === "string") } : {}),
			...(plannedSession ? { plannedSession } : {}),
		});
		if (calendarTask && mode !== "contrast_drill") {
			await recordCalendarLaunch(calendarTask, { kind: "chat", id: launched.chatId, ...(launched.planId ? { planId: launched.planId } : {}),
				goalId: id, ...(typeof body.nodeId === "string" && body.nodeId.trim() ? { nodeId: body.nodeId.trim() } : {}), mode });
		}
		return Response.json(launched, { status: launched.resumed ? 200 : 201 });
	} catch (err) {
		const message = err instanceof Error ? err.message : "Could not start session";
		return Response.json({ error: message }, { status: message.includes("not found") ? 404 : 400 });
	}
}
