import { commitExamSimulationToMemory } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const result = await commitExamSimulationToMemory(id);
	if (!result) {
		return Response.json({ error: "Graded practice exam not found" }, { status: 404 });
	}
	return Response.json(result);
}
