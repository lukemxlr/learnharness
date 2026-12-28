import { differingExamAnswers, ModelsNotConfiguredError, ProviderKeyMissingError, type ExamAnswerEdits } from "@/src/core";
import {
	clarifyExamSimulationTask,
	ExamSimConflictError,
	ExamSimValidationError,
	overrideExamSimulationTaskScore,
	saveExamSimulationDraft,
	submitAndGradeExamSimulation,
	VisionCapabilityRequiredError,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

	try {
		if (body.action === "clarify") {
			const attachmentId =
				typeof body.attachmentId === "string" && body.attachmentId.trim() ? body.attachmentId.trim() : undefined;
			const replaceGoodNotesPage =
				typeof body.replaceGoodNotesPage === "number" && Number.isInteger(body.replaceGoodNotesPage) && body.replaceGoodNotesPage > 0
					? body.replaceGoodNotesPage
					: undefined;
			const confirmBlankGoodNotesPage =
				typeof body.confirmBlankGoodNotesPage === "number" &&
				Number.isInteger(body.confirmBlankGoodNotesPage) &&
				body.confirmBlankGoodNotesPage > 0
					? body.confirmBlankGoodNotesPage
					: undefined;
			const rawNote = typeof body.note === "string" ? body.note.trim() : "";
			if (typeof body.taskId !== "string" || (!rawNote && !attachmentId && confirmBlankGoodNotesPage === undefined)) {
				return Response.json(
					{ error: "taskId and either a clarification note, replacement photo/PDF, or blank-page confirmation are required" },
					{ status: 400 },
				);
			}
			const effectiveNote =
				rawNote ||
				(confirmBlankGoodNotesPage !== undefined
					? `Learner confirmed GoodNotes Page ${confirmBlankGoodNotesPage} was intentionally left blank.`
					: "Learner uploaded a clearer photo or PDF replacement for re-grading.");
			const updated = await clarifyExamSimulationTask(id, body.taskId, effectiveNote, {
				...(attachmentId ? { attachmentId } : {}),
				...(replaceGoodNotesPage !== undefined ? { replaceGoodNotesPage } : {}),
				...(confirmBlankGoodNotesPage !== undefined ? { confirmBlankGoodNotesPage } : {}),
			});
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

		const answers = body.answers && typeof body.answers === "object" ? body.answers as ExamAnswerEdits : undefined;
		if (answers || typeof body.elapsedSeconds === "number") {
			const saved = saveExamSimulationDraft(id, {
				answers,
				...(typeof body.elapsedSeconds === "number" ? { elapsedSeconds: body.elapsedSeconds } : {}),
			});
			if (answers && saved && Object.keys(differingExamAnswers(answers, saved.answers)).length) {
				return Response.json({
					code: "EXAM_ANSWER_CONFLICT",
					error: "Review the answers changed on another device before grading.",
					simulation: saved,
				}, { status: 409 });
			}
		}

		const graded = await submitAndGradeExamSimulation(id);
		if (!graded) return Response.json({ error: "Practice exam not found" }, { status: 404 });
		return Response.json({ simulation: graded });
	} catch (err) {
		if (err instanceof ExamSimConflictError) {
			return Response.json({ error: err.message }, { status: 409 });
		}
		if (err instanceof ExamSimValidationError) {
			return Response.json({ error: err.message }, { status: 400 });
		}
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
