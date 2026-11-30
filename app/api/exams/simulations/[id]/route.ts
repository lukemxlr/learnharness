import { deleteExamSimulation, getExamSimulationForClient } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const simulation = getExamSimulationForClient(id);
	if (!simulation) return Response.json({ error: "Practice exam not found" }, { status: 404 });
	return Response.json({ simulation }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!deleteExamSimulation(id)) return Response.json({ error: "Practice exam not found" }, { status: 404 });
	return Response.json({ ok: true });
}
