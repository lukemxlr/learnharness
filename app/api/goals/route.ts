import { createGoal, isPastExamDate, listGoalsWithReadiness, requestExamDay } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req?: Request) {
	return Response.json({ goals: listGoalsWithReadiness(new Date(), undefined, requestExamDay(req)) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body.title !== "string" || !body.title.trim()) {
		return Response.json({ error: "title is required" }, { status: 400 });
	}
	const kind = body.kind === "learning_goal" ? "learning_goal" : "exam";
	const subject = typeof body.subject === "string" && body.subject.trim() ? body.subject.trim() : "General";
	const examDate =
		kind === "exam" && typeof body.examDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.examDate)
			? body.examDate
			: undefined;
	const today = requestExamDay(req);
	if (examDate && isPastExamDate(examDate, today)) {
		return Response.json({ error: "Exam date cannot be in the past." }, { status: 400 });
	}

	const goal = createGoal({
		kind,
		title: body.title.trim(),
		subject,
		...(typeof body.description === "string" ? { description: body.description } : {}),
		...(examDate ? { examDate } : {}),
		...(Array.isArray(body.topics) ? { topics: body.topics.map(String) } : {}),
		...(Array.isArray(body.excludedTopics) ? { excludedTopics: body.excludedTopics.map(String) } : {}),
		...(Array.isArray(body.permittedAids) ? { permittedAids: body.permittedAids.map(String) } : {}),
	}, today);
	return Response.json({ goal }, { status: 201 });
}
