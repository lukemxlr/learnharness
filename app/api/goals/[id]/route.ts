import { deleteGoal, getGoalWithReadiness, updateGoal } from "@/src/server";
import type { GoalStatus, RoadmapModule, RoadmapNode, ScopeContract } from "@/src/core";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const item = getGoalWithReadiness(id);
	if (!item) return Response.json({ error: "Goal not found" }, { status: 404 });
	return Response.json(item, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body) return Response.json({ error: "Invalid JSON body" }, { status: 400 });

	const updated = updateGoal(id, {
		...(typeof body.title === "string" ? { title: body.title } : {}),
		...(typeof body.subject === "string" ? { subject: body.subject } : {}),
		...(typeof body.description === "string" ? { description: body.description } : {}),
		...(body.examDate === null || typeof body.examDate === "string" ? { examDate: body.examDate as string | null } : {}),
		...(body.status === "active" || body.status === "completed" || body.status === "archived"
			? { status: body.status as GoalStatus }
			: {}),
		...(body.scopeContract && typeof body.scopeContract === "object"
			? { scopeContract: body.scopeContract as ScopeContract }
			: {}),
		...(Array.isArray(body.modules) ? { modules: body.modules as RoadmapModule[] } : {}),
		...(Array.isArray(body.nodes) ? { nodes: body.nodes as RoadmapNode[] } : {}),
	});
	if (!updated) return Response.json({ error: "Goal not found" }, { status: 404 });
	return Response.json(getGoalWithReadiness(id));
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!deleteGoal(id)) return Response.json({ error: "Goal not found" }, { status: 404 });
	return Response.json({ ok: true });
}
