import type { ExamTaskDraftAnswer } from "../contracts/exam-sim.ts";

export type ExamAnswerEdits = Record<string, Partial<ExamTaskDraftAnswer>>;

/** Only compare fields the writer supplied. A timestamp orders writes, not their content. */
export function differingExamAnswers(
	edits: ExamAnswerEdits,
	confirmed: Record<string, ExamTaskDraftAnswer>,
): ExamAnswerEdits {
	const result: ExamAnswerEdits = {};
	for (const [id, edit] of Object.entries(edits)) {
		const saved = confirmed[id];
		const delta: Partial<ExamTaskDraftAnswer> = {};
		if (typeof edit.text === "string" && edit.text !== saved?.text) delta.text = edit.text;
		if (typeof edit.flagged === "boolean" && edit.flagged !== saved?.flagged) delta.flagged = edit.flagged;
		const ids = edit.attachmentIds;
		if (Array.isArray(ids) && (ids.length !== saved?.attachmentIds.length || ids.some((v, i) => v !== saved?.attachmentIds[i]))) {
			delta.attachmentIds = ids;
		}
		if (Object.keys(delta).length) result[id] = { ...delta, updatedAt: edit.updatedAt };
	}
	return result;
}
