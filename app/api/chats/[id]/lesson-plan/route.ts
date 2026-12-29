import { editLesson, emit, storedLesson, PlanTreeError, sideLessonProposal, type LessonAction } from "@/src/core";
import { compactionInFlight, getChat, isTurnRunning, stores } from "@/src/server";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	const action = await request.json().catch(() => null) as LessonAction |
		{ type: "side"; version: number; threadId: string; answerId: string } | null;
	if (!action || typeof action !== "object" || !Number.isSafeInteger(action.version)) {
		return Response.json({ error: "Invalid plan edit." }, { status: 400 });
	}
	// Synchronous read, version check and write. Never replace the transcript or its historical map cards.
	const record = getChat(id);
	const tree = storedLesson(record);
	if (!record || record.kind === "practice" || !tree?.nodes.length) return Response.json({ error: "Lesson plan unavailable." }, { status: 404 });
	if (isTurnRunning(id) || compactionInFlight(id)) {
		return Response.json({ error: "Wait for the tutor to finish.", tree }, { status: 409 });
	}
	if (action.version !== tree.version) return Response.json({ error: "Plan changed. Review it before trying again.", tree }, { status: 409 });
	try {
		const next = action.type === "side"
			? sideLessonProposal(tree, record.sideChats?.find(thread => thread.id === action.threadId)?.messages ?? [], action.answerId)
			: editLesson(tree, action);
		stores.chatStore.saveTree(id, next);
		emit("record-changed", { chatId: id });
		return Response.json({ tree: next });
	} catch (error) {
		if (!(error instanceof PlanTreeError)) throw error;
		return Response.json({ error: error.message }, { status: 400 });
	}
}
