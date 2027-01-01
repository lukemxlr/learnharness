import { getGoalWithReadiness, goalSources, searchSelectedPassages } from "@/src/server";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = await req.json().catch(() => null);
	const list = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= 20 &&
		v.every(s => typeof s === "string" && s.trim() && s.length <= 256);
	if (!list(body?.ids) || !list(body?.terms)) return Response.json({ error: "Bitte Quellen und Suchbegriffe auswählen." }, { status: 400 });
	const result = await searchSelectedPassages(id, body.ids, body.terms);
	if (!result) return Response.json({ error: "Quellen nicht mehr verfügbar. Bitte erneut auswählen." }, { status: 403 });
	return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const goal = getGoalWithReadiness(id)?.goal;
	if (!goal) return Response.json({ error: "Goal not found" }, { status: 404 });
	return Response.json({ sources: goalSources(goal), rules: goal.sourceRules ?? [] }, { headers: { "Cache-Control": "no-store" } });
}
