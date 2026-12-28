import { getStudyRecommendations, requestExamDay, skippedRecommendationIds } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	const { recommendations, flashcards } = getStudyRecommendations(new Date(), skippedRecommendationIds(req), requestExamDay(req));
	return Response.json({ recommendations, flashcards }, { headers: { "Cache-Control": "no-store" } });
}
