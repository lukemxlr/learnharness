import { buildRecommendationsByBudget } from "@/src/core";
import { getLearnerMemorySnapshot, listGoalsWithReadiness, readFlashcardsDueSummary } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	const url = new URL(req.url);
	const skipRaw = url.searchParams.get("skip") ?? "";
	const skippedIds = new Set(skipRaw.split(",").map((s) => s.trim()).filter(Boolean));

	const memory = getLearnerMemorySnapshot();
	const goals = listGoalsWithReadiness();
	const flashcards = readFlashcardsDueSummary();

	const recommendations = buildRecommendationsByBudget({
		competencies: memory.competencies,
		watchpoints: memory.watchpoints,
		goals,
		flashcards,
		skippedIds,
	});
	return Response.json({ recommendations, flashcards }, { headers: { "Cache-Control": "no-store" } });
}
