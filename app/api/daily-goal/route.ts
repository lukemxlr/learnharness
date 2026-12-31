import {
	DailyGoalError,
	addDailyGoalCorrection,
	addDailyGoalExternalEntry,
	deleteDailyGoalEntry,
	getDailyGoalSnapshot,
	pauseDailyGoalTimer,
	resumeDailyGoalTimer,
	setDailyGoalMinutes,
	startDailyGoalTimer,
	stopDailyGoalTimer,
	updateDailyGoalEntry,
	type DailyGoalEntryPatch,
} from "@/src/server";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function errorResponse(error: unknown): Response {
	if (error instanceof DailyGoalError) {
		return Response.json({ error: error.message }, { status: error.status });
	}
	return Response.json({ error: "Could not update learning time." }, { status: 500 });
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export async function GET(req: Request) {
	const url = new URL(req.url);
	const dateParam = url.searchParams.get("date");
	const goalId = url.searchParams.get("goalId");
	try {
		const snapshot = getDailyGoalSnapshot({
			...(dateParam !== null ? { date: dateParam } : {}),
			goalId,
		});
		return Response.json(snapshot, { headers: NO_STORE });
	} catch (error) {
		return errorResponse(error);
	}
}

export async function POST(req: Request) {
	const raw = await req.json().catch(() => null);
	if (!isRecord(raw)) return Response.json({ error: "Invalid JSON body." }, { status: 400 });
	const action = raw.action;
	try {
		switch (action) {
			case "setGoal":
				setDailyGoalMinutes(raw.targetMinutes as number | null);
				break;
			case "startTimer":
				startDailyGoalTimer({
					goalId: raw.goalId as string | null | undefined,
					subject: raw.subject as string | undefined,
					activity: raw.activity as string | undefined,
					note: raw.note as string | undefined,
				});
				break;
			case "pauseTimer":
				pauseDailyGoalTimer();
				break;
			case "resumeTimer":
				resumeDailyGoalTimer();
				break;
			case "stopTimer":
				stopDailyGoalTimer();
				break;
			case "addExternal":
				addDailyGoalExternalEntry({
					minutes: raw.minutes as number,
					date: raw.date as string | undefined,
					startTime: raw.startTime as string | null | undefined,
					goalId: raw.goalId as string | null | undefined,
					subject: raw.subject as string | undefined,
					activity: raw.activity as string | undefined,
					note: raw.note as string | undefined,
				});
				break;
			case "addCorrection":
				addDailyGoalCorrection({
					minutes: raw.minutes as number,
					date: raw.date as string | undefined,
					goalId: raw.goalId as string | null | undefined,
					note: raw.note as string | undefined,
				});
				break;
			case "updateEntry": {
				if (typeof raw.id !== "string" || !raw.id.trim()) {
					throw new DailyGoalError("Entry id is required.");
				}
				const patch: Record<string, unknown> = {};
				for (const key of ["date", "minutes", "startTime", "goalId", "subject", "activity", "note"]) {
					if (Object.prototype.hasOwnProperty.call(raw, key)) patch[key] = raw[key];
				}
				updateDailyGoalEntry(raw.id, patch as DailyGoalEntryPatch);
				break;
			}
			case "deleteEntry":
				if (typeof raw.id !== "string" || !raw.id.trim()) {
					throw new DailyGoalError("Entry id is required.");
				}
				deleteDailyGoalEntry(raw.id);
				break;
			default:
				return Response.json({ error: "Unsupported daily goal action." }, { status: 400 });
		}
		return Response.json({ ok: true }, { headers: NO_STORE });
	} catch (error) {
		return errorResponse(error);
	}
}
