import { ModelsNotConfiguredError, ProviderKeyMissingError } from "@/src/core";
import {
	clarifyExamSimulationTask,
	overrideExamSimulationTaskScore,
	submitAndGradeExamSimulation,
	VisionCapabilityRequiredError,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

	try {
		if (body.action === "clarify") {
			if (typeof body.taskId !== "string" || typeof body.note !== "string" || !body.note.trim()) {
				return Response.json({ error: "taskId and note are required" }, { status: 400 });
			}
			const updated = await clarifyExamSimulationTask(id, body.taskId, body.note);
			if (!updated) return Response.json({ error: "Graded practice exam not found" }, { status: 404 });
			return Response.json({ simulation: updated });
		}

		if (body.action === "override") {
			if (typeof body.taskId !== "string" || typeof body.points !== "number") {
				return Response.json({ error: "taskId and numeric points are required" }, { status: 400 });
			}
			const updated = await overrideExamSimulationTaskScore(
				id,
				body.taskId,
				body.points,
				typeof body.note === "string" ? body.note : "",
			);
			if (!updated) return Response.json({ error: "Graded practice exam not found" }, { status: 404 });
			return Response.json({ simulation: updated });
		}

		const graded = await submitAndGradeExamSimulation(id);
		if (!graded) return Response.json({ error: "Practice exam not found" }, { status: 404 });
		return Response.json({ simulation: graded });
	} catch (err) {
		if (err instanceof VisionCapabilityRequiredError) {
			return Response.json({ error: err.message, code: "VISION_CAPABILITY_REQUIRED" }, { status: 422 });
		}
		if (err instanceof ModelsNotConfiguredError || err instanceof ProviderKeyMissingError) {
			return Response.json(err.envelope, { status: 503 });
		}
		return Response.json(
			{ error: err instanceof Error ? err.message : "Could not grade practice exam" },
			{ status: 500 },
		);
	}
}
