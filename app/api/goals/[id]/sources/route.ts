import { getGoalWithReadiness, goalSources } from "@/src/server";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const goal = getGoalWithReadiness(id)?.goal;
	if (!goal) return Response.json({ error: "Goal not found" }, { status: 404 });
	return Response.json({ sources: goalSources(goal), rules: goal.sourceRules ?? [] }, { headers: { "Cache-Control": "no-store" } });
}
