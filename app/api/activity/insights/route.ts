import { getActivityInsights, rebuildActivityIndexNow } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	const url = new URL(req.url);
	const daysParam = Number(url.searchParams.get("days") ?? "84");
	const rangeDays = Number.isFinite(daysParam) ? Math.max(7, Math.min(365, Math.round(daysParam))) : 84;
	const subjectFilter = url.searchParams.get("subject") || null;
	return Response.json(getActivityInsights({ rangeDays, subjectFilter }), {
		headers: { "Cache-Control": "no-store" },
	});
}

export async function POST() {
	const index = rebuildActivityIndexNow();
	return Response.json({
		ok: true,
		rebuiltAt: index.rebuiltAt,
		dayCount: Object.keys(index.days).length,
		insights: getActivityInsights(),
	});
}
