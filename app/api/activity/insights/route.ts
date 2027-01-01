import { activityKinds } from "@/src/core";
import { getProgressActivity, rebuildActivityIndexNow } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	const url = new URL(req.url);
	const daysParam = Number(url.searchParams.get("days") ?? "84");
	const rangeDays = Number.isFinite(daysParam) ? Math.max(7, Math.min(365, Math.round(daysParam))) : 84;
	const subjectFilter = url.searchParams.get("subject") || null;
	const param = (key: string) => url.searchParams.get(key) || undefined;
	const kind = activityKinds.find(k => k === param("kind"));
	if (param("kind") && !kind) return Response.json({ error: "Unknown activity" }, { status: 400 });
	try {
		return Response.json(getProgressActivity({ rangeDays, subjectFilter, kind,
			from: param("from"), to: param("to"), goalId: param("goalId") }), {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (error) {
		if (error instanceof RangeError) return Response.json({error: error.message}, {status: 400});
		throw error;
	}
}

export async function POST() {
	const index = rebuildActivityIndexNow();
	return Response.json({
		ok: true,
		rebuiltAt: index.rebuiltAt,
		dayCount: Object.keys(index.days).length,
		insights: getProgressActivity(),
	});
}
