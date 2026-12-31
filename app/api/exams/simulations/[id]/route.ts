import { deleteExamSimulation, getExamSimulationForClient, getRawExamSimulation } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const simulation = getExamSimulationForClient(id);
	if (!simulation) return Response.json({ error: "Practice exam not found" }, { status: 404 });
	return Response.json({ simulation }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	let goalId = new URL(req.url).searchParams.get("goalId")?.trim() || undefined;
	if (!goalId && req.headers.get("content-type")?.includes("application/json")) {
		const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
		if (typeof body?.goalId === "string" && body.goalId.trim()) goalId = body.goalId.trim();
	}
	const existing = getRawExamSimulation(id);
	if (goalId && existing && existing.goalId !== goalId) {
		return Response.json(
			{ error: "This practice exam belongs to another goal. Unlink it from this goal instead." },
			{ status: 409 },
		);
	}
	if (!deleteExamSimulation(id, goalId)) return Response.json({ error: "Practice exam not found" }, { status: 404 });
	return Response.json({ ok: true });
}
