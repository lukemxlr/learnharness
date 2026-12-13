import { getStudyRecommendations } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	const url = new URL(req.url);
	const skipRaw = url.searchParams.get("skip") ?? "";
	const skippedIds = new Set(skipRaw.split(",").map((s) => s.trim()).filter(Boolean));

	const { recommendations, flashcards } = getStudyRecommendations(new Date(), skippedIds);
	return Response.json({ recommendations, flashcards }, { headers: { "Cache-Control": "no-store" } });
}
