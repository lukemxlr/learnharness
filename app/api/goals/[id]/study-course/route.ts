import { analyzeStudyCourse } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const course = await analyzeStudyCourse(id, req.signal);
	if (!course) return Response.json({ error: "Plan unavailable or changed. Refresh the calendar." }, { status: 409 });
	return Response.json(course, { headers: { "Cache-Control": "no-store" } });
}
