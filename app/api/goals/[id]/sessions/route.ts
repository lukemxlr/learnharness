import { parseStudyBudget } from "@/src/core";
import { launchGoalSession, parseCalendarTaskRef, parsePlannedSessionInput, planGoalSessionLaunchSafely, recordCalendarLaunch } from "@/src/server";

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
		/** Minutes and energy for today ("Study now"): the tutor sizes the session to them. */
		budget?: unknown;
	};
	const mode =
		body.mode === "practice" ||
		body.mode === "blind_retest" ||
		body.mode === "contrast_drill" ||
		body.mode === "refresh_check"
			? body.mode
			: "teach";
	const calendarTask = parseCalendarTaskRef(body.calendarTask);
	const budget = parseStudyBudget(body.budget);
	const parsedPlan = parsePlannedSessionInput(body.plannedSession);
	const plannedSession = parsedPlan && calendarTask ? { ...parsedPlan, calendarTaskId: calendarTask.id } : parsedPlan;
	const nodeId = typeof body.nodeId === "string" && body.nodeId.trim() ? body.nodeId.trim() : undefined;
	// A launch without a plan (topic list, map, Today) gets one from the calendar's planner, whatever the date.
	// Planning never blocks the session: on failure or timeout it starts without a plan.
	const auto = !plannedSession && nodeId && mode !== "contrast_drill"
		? await planGoalSessionLaunchSafely(id, nodeId, mode, { ...(body.preferExam === true ? { preferExam: true } : {}) })
		: undefined;
	try {
		const launched = launchGoalSession(id, {
			...(nodeId ? { nodeId } : {}),
			mode,
			...(body.preferExam === true ? { preferExam: true } : {}),
			...(body.fresh === true ? { fresh: true } : {}),
			...(typeof body.title === "string" && body.title.trim() ? { title: body.title.trim() } : {}),
			...(typeof body.openingPrompt === "string" && body.openingPrompt.trim() ? { openingPrompt: body.openingPrompt.trim() } : {}),
			...(Array.isArray(body.competencyIds) ? { competencyIds: body.competencyIds.filter((x): x is string => typeof x === "string") } : {}),
			...(Array.isArray(body.hiddenWatchpointIds) ? { hiddenWatchpointIds: body.hiddenWatchpointIds.filter((x): x is string => typeof x === "string") } : {}),
			...(plannedSession ? { plannedSession } : {}),
			...(auto ? { fallbackPlannedSession: auto.plannedSession } : {}),
			...(budget ? { budget } : {}),
		});
		// The server-built plan links its calendar task only when it was stored on this session.
		const link = calendarTask ?? (launched.autoPlanned ? auto?.calendarTask : undefined);
		if (link && mode !== "contrast_drill") {
			await recordCalendarLaunch(link, { kind: "chat", id: launched.chatId, ...(launched.planId ? { planId: launched.planId } : {}),
				goalId: id, ...(nodeId ? { nodeId } : {}), mode });
		}
		return Response.json(launched, { status: launched.resumed ? 200 : 201 });
	} catch (err) {
		const message = err instanceof Error ? err.message : "Could not start session";
		return Response.json({ error: message }, { status: message.includes("not found") ? 404 : 400 });
	}
}
