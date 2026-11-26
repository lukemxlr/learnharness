import { commitExamSimulationToMemory, ExamSimValidationError } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		const result = await commitExamSimulationToMemory(id);
		if (!result) {
			return Response.json({ error: "Graded practice exam not found" }, { status: 404 });
		}
		return Response.json(result);
	} catch (err) {
		if (err instanceof ExamSimValidationError) {
			return Response.json({ error: err.message }, { status: 400 });
		}
		const message = err instanceof Error ? err.message : "Could not save exam results to Learning Profile";
		return Response.json({ error: message }, { status: 500 });
	}
}
