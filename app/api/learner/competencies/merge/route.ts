import { mergeCompetencies } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as { sourceIds?: unknown; targetId?: unknown } | null;
	if (!body || !Array.isArray(body.sourceIds) || typeof body.targetId !== "string" || !body.targetId.trim()) {
		return Response.json({ error: "sourceIds[] and targetId are required" }, { status: 400 });
	}
	const sourceIds = body.sourceIds.filter((s): s is string => typeof s === "string" && s.trim().length > 0);
	const merged = await mergeCompetencies(sourceIds, body.targetId.trim());
	if (!merged) return Response.json({ error: "Target topic not found" }, { status: 404 });
	return Response.json({ competency: merged });
}
