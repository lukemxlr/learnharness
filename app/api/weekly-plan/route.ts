import { changeWeek, getWeek } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json(getWeek(), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	const status = changeWeek(await request.json().catch(() => null));
	if (status === 200) return GET();
	return Response.json({ error: status === 409 ? "Plan changed. Reload and review again." : "Check the dates and minutes." }, { status });
}
