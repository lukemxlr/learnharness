import { getDashboardSnapshot, requestExamDay, skippedRecommendationIds } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	return Response.json(getDashboardSnapshot(new Date(), skippedRecommendationIds(req), requestExamDay(req)), {
		headers: { "Cache-Control": "no-store" },
	});
}
