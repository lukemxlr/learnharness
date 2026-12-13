import { getDashboardSnapshot, skippedRecommendationIds } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	return Response.json(getDashboardSnapshot(new Date(), skippedRecommendationIds(req)), {
		headers: { "Cache-Control": "no-store" },
	});
}
