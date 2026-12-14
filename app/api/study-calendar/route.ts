import { readStudyCalendar, recordPlanSnapshot, syncStudyCalendarEvidence, writeStudyCalendar } from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * The study calendar settings: one record for all subjects (availability,
 * per-date minutes, days off, subject choices and completed sessions).
 *
 *   GET → 200 { settings, stored } — `stored: false` means nothing was saved
 *         yet and `settings` holds the defaults.
 *   PUT { settings, expectedUpdatedAt?, source? } → 200 { settings }
 *         400 when the record is invalid; 409 { error, settings } when
 *         `expectedUpdatedAt` no longer matches. `source: "browser"` merges a
 *         record kept only in a browser by earlier versions instead of
 *         replacing the stored one. Session links and plan history are kept
 *         from the server whatever the body says.
 *   POST { action: "snapshot", today, days } → 200 { settings } records what is
 *         planned for today and the next days, so sessions not done by then
 *         are reported as missed. Past dates are never rewritten.
 *
 * GET first re-judges recent sessions launched from the calendar from their
 * evidence, so a session's result completes its task without a checkmark.
 */
export async function GET() {
	try {
		await syncStudyCalendarEvidence();
	} catch {
		// The stored record is still served; the next read retries.
	}
	return Response.json(readStudyCalendar(), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body) || body.action !== "snapshot") {
		return Response.json({ error: "action must be \"snapshot\"" }, { status: 400 });
	}
	const result = await recordPlanSnapshot(body);
	if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
	return Response.json({ settings: result.settings }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(req: Request) {
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const { settings, expectedUpdatedAt, source } = body;
	if (source !== undefined && source !== "browser") {
		return Response.json({ error: "source must be \"browser\" when given" }, { status: 400 });
	}
	if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== null && typeof expectedUpdatedAt !== "string") {
		return Response.json({ error: "expectedUpdatedAt must be a timestamp or null" }, { status: 400 });
	}
	const result = await writeStudyCalendar(settings, {
		...(source === "browser" ? { source } : {}),
		...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt: expectedUpdatedAt as string | null } : {}),
	});
	if (!result.ok) {
		return Response.json({ error: result.error, ...(result.settings ? { settings: result.settings } : {}) },
			{ status: result.status, headers: { "Cache-Control": "no-store" } });
	}
	return Response.json({ settings: result.settings }, { headers: { "Cache-Control": "no-store" } });
}
