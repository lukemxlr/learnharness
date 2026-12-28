import type { ExamTaskDraftAnswer, GoodNotesPageMapping, PdfPageClassification } from "@/src/core";
import { attachGoodNotesPdfToSimulation, ExamSimConflictError, saveExamSimulationDraft } from "@/src/server";

export const dynamic = "force-dynamic";

const VALID_CLASSIFICATIONS = new Set<PdfPageClassification>([
	"text",
	"scanned_image",
	"annotated_handwriting",
	"empty",
	"unreadable",
]);

function validateAnswersPatch(raw: unknown): Record<string, Partial<ExamTaskDraftAnswer>> | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const out: Record<string, Partial<ExamTaskDraftAnswer>> = {};
	for (const [taskId, val] of Object.entries(raw as Record<string, unknown>)) {
		if (!val || typeof val !== "object" || Array.isArray(val)) return null;
		const a = val as Record<string, unknown>;
		if (a.updatedAt !== undefined && (typeof a.updatedAt !== "string" || !Number.isFinite(Date.parse(a.updatedAt)))) {
			return null;
		}
		out[taskId] = {
			...(typeof a.text === "string" ? { text: a.text } : {}),
			...(typeof a.updatedAt === "string" ? { updatedAt: a.updatedAt } : {}),
			...(Array.isArray(a.attachmentIds) && a.attachmentIds.every((x) => typeof x === "string")
				? { attachmentIds: a.attachmentIds as string[] }
				: {}),
			...(typeof a.flagged === "boolean" ? { flagged: a.flagged } : {}),
		};
	}
	return out;
}

function validateGoodNotesPages(raw: unknown): GoodNotesPageMapping[] | null {
	if (!Array.isArray(raw)) return null;
	const out: GoodNotesPageMapping[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return null;
		const p = item as Record<string, unknown>;
		if (
			typeof p.page !== "number" ||
			!Number.isInteger(p.page) ||
			p.page < 1 ||
			!Array.isArray(p.taskIds) ||
			!p.taskIds.every((x) => typeof x === "string") ||
			typeof p.classification !== "string" ||
			!VALID_CLASSIFICATIONS.has(p.classification as PdfPageClassification)
		) {
			return null;
		}
		const matchSource =
			p.matchSource === "text_match" || p.matchSource === "auto_order" || p.matchSource === "manual"
				? p.matchSource
				: undefined;
		if (
			p.userConfirmedBlankTaskIds !== undefined &&
			(!Array.isArray(p.userConfirmedBlankTaskIds) ||
				!p.userConfirmedBlankTaskIds.every((x) => typeof x === "string"))
		) {
			return null;
		}
		const confirmedContent = typeof p.userConfirmedContent === "boolean" ? p.userConfirmedContent : undefined;
		const confirmedBlank =
			confirmedContent === true
				? false
				: typeof p.userConfirmedBlank === "boolean"
					? p.userConfirmedBlank
					: undefined;
		const confirmedBlankTaskIds =
			confirmedContent === true || confirmedBlank === true
				? undefined
				: Array.isArray(p.userConfirmedBlankTaskIds) && p.userConfirmedBlankTaskIds.length > 0
					? [...new Set((p.userConfirmedBlankTaskIds as string[]).filter(Boolean))]
					: undefined;
		out.push({
			page: p.page,
			taskIds: p.taskIds as string[],
			classification: p.classification as PdfPageClassification,
			...(matchSource ? { matchSource } : {}),
			...(confirmedContent !== undefined ? { userConfirmedContent: confirmedContent } : {}),
			...(confirmedBlank !== undefined ? { userConfirmedBlank: confirmedBlank } : {}),
			...(confirmedBlankTaskIds ? { userConfirmedBlankTaskIds: confirmedBlankTaskIds } : {}),
		});
	}
	return out;
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || Array.isArray(body)) return Response.json({ error: "Invalid JSON body" }, { status: 400 });

	try {
		if (body.action === "attach_goodnotes_pdf") {
			if (typeof body.attachmentId !== "string" || !body.attachmentId.trim()) {
				return Response.json({ error: "attachmentId is required" }, { status: 400 });
			}
			const updated = await attachGoodNotesPdfToSimulation(id, body.attachmentId.trim());
			if (!updated) return Response.json({ error: "Practice exam not found" }, { status: 404 });
			return Response.json({ simulation: updated });
		}

		let answers: Record<string, Partial<ExamTaskDraftAnswer>> | undefined;
		if (body.answers !== undefined) {
			const validated = validateAnswersPatch(body.answers);
			if (!validated) return Response.json({ error: "Invalid answers payload" }, { status: 400 });
			answers = validated;
		}
		let goodNotesPages: GoodNotesPageMapping[] | undefined;
		if (body.goodNotesPages !== undefined) {
			const validated = validateGoodNotesPages(body.goodNotesPages);
			if (!validated) return Response.json({ error: "Invalid goodNotesPages payload" }, { status: 400 });
			goodNotesPages = validated;
		}
		if (
			body.elapsedSeconds !== undefined &&
			(typeof body.elapsedSeconds !== "number" || !Number.isFinite(body.elapsedSeconds) || body.elapsedSeconds < 0)
		) {
			return Response.json({ error: "Invalid elapsedSeconds value" }, { status: 400 });
		}

		const goodNotesAttachmentId =
			typeof body.goodNotesAttachmentId === "string" && body.goodNotesAttachmentId.trim()
				? body.goodNotesAttachmentId.trim()
				: undefined;

		const updated = saveExamSimulationDraft(id, {
			...(answers !== undefined ? { answers } : {}),
			...(typeof body.elapsedSeconds === "number" ? { elapsedSeconds: body.elapsedSeconds } : {}),
			...(goodNotesPages !== undefined ? { goodNotesPages } : {}),
			...(goodNotesAttachmentId !== undefined ? { goodNotesAttachmentId } : {}),
		});
		if (!updated) return Response.json({ error: "Practice exam not found" }, { status: 404 });
		return Response.json({ simulation: updated });
	} catch (err) {
		const msg = err instanceof Error ? err.message : "Could not save draft";
		const status = err instanceof ExamSimConflictError ? 409 : 400;
		return Response.json({ error: msg }, { status });
	}
}
