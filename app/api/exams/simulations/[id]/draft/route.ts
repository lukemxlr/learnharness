import type { ExamTaskDraftAnswer, GoodNotesPageMapping } from "@/src/core";
import { attachGoodNotesPdfToSimulation, saveExamSimulationDraft } from "@/src/server";

export const dynamic = "force-dynamic";

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body) return Response.json({ error: "Invalid JSON body" }, { status: 400 });

	try {
		if (body.action === "attach_goodnotes_pdf") {
			if (typeof body.attachmentId !== "string" || !body.attachmentId.trim()) {
				return Response.json({ error: "attachmentId is required" }, { status: 400 });
			}
			const updated = await attachGoodNotesPdfToSimulation(id, body.attachmentId.trim());
			if (!updated) return Response.json({ error: "Practice exam not found" }, { status: 404 });
			return Response.json({ simulation: updated });
		}

		const updated = saveExamSimulationDraft(id, {
			...(body.answers && typeof body.answers === "object"
				? { answers: body.answers as Record<string, Partial<ExamTaskDraftAnswer>> }
				: {}),
			...(typeof body.elapsedSeconds === "number" ? { elapsedSeconds: body.elapsedSeconds } : {}),
			...(Array.isArray(body.goodNotesPages)
				? { goodNotesPages: body.goodNotesPages as GoodNotesPageMapping[] }
				: {}),
		});
		if (!updated) return Response.json({ error: "Practice exam not found" }, { status: 404 });
		return Response.json({ simulation: updated });
	} catch (err) {
		return Response.json(
			{ error: err instanceof Error ? err.message : "Could not save draft" },
			{ status: 400 },
		);
	}
}
