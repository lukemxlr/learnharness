import {
	ensureCompetency,
	getLearnerMemorySnapshot,
	getSessionMemoryPanel,
	stores,
	updateActivityIndexForChat,
	updateObservation,
	updateWatchpointStatus,
} from "@/src/server";
import { emit, type SessionLearningContext } from "@/src/core";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	const url = new URL(req.url);
	const chatId = url.searchParams.get("chatId");
	if (chatId) {
		const panel = getSessionMemoryPanel(chatId);
		if (!panel) return Response.json({ error: "Session not found" }, { status: 404 });
		return Response.json(panel, { headers: { "Cache-Control": "no-store" } });
	}
	return Response.json(getLearnerMemorySnapshot(), { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(req: Request) {
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body) return Response.json({ error: "Invalid JSON body" }, { status: 400 });

	if (body.kind === "watchpoint" && typeof body.id === "string") {
		const status = body.status;
		if (status !== "active" && status !== "resolved" && status !== "dismissed") {
			return Response.json({ error: "Invalid watchpoint status" }, { status: 400 });
		}
		const updated = updateWatchpointStatus(body.id, status);
		if (!updated) return Response.json({ error: "Topic note not found" }, { status: 404 });
		return Response.json({ watchpoint: updated });
	}

	if (body.kind === "observation" && typeof body.id === "string") {
		try {
			const updated = updateObservation(body.id, {
				...(body.confirm === true ? { confirm: true } : {}),
				...(body.archive === true ? { archive: true } : {}),
				...(typeof body.statement === "string" ? { statement: body.statement } : {}),
				...(typeof body.falsificationCondition === "string"
					? { falsificationCondition: body.falsificationCondition }
					: {}),
			});
			if (!updated) return Response.json({ error: "Study note not found" }, { status: 404 });
			return Response.json({ observation: updated });
		} catch (err) {
			return Response.json({ error: err instanceof Error ? err.message : "Invalid study note" }, { status: 400 });
		}
	}

	if (body.kind === "session_context" && typeof body.chatId === "string") {
		const chat = stores.chatStore.getChat(body.chatId);
		if (!chat) return Response.json({ error: "Session not found" }, { status: 404 });
		const prev = chat.learningContext ?? {};
		const nextSubject = typeof body.subject === "string" ? (body.subject.trim() || undefined) : prev.subject;
		const nextTopic = typeof body.topic === "string" ? (body.topic.trim() || undefined) : prev.topic;
		const subjectOrTopicChanged = nextSubject !== prev.subject || nextTopic !== prev.topic;

		let nextCompIds = prev.competencyIds;
		if (subjectOrTopicChanged && (nextSubject || nextTopic)) {
			const resolved = ensureCompetency({
				subject: nextSubject || "General",
				topic: nextTopic || chat.title || "General",
				goalId: prev.goalId,
				roadmapNodeId: prev.roadmapNodeId,
			});
			nextCompIds = [resolved.id];
		}

		const next: SessionLearningContext = {
			...prev,
			...(typeof body.subject === "string" ? { subject: nextSubject } : {}),
			...(typeof body.topic === "string" ? { topic: nextTopic, topicSource: "manual" as const } : {}),
			...(nextCompIds ? { competencyIds: nextCompIds } : {}),
			...(typeof body.memoryDisabled === "boolean" ? { memoryDisabled: body.memoryDisabled } : {}),
		};
		stores.chatStore.saveLearningContext?.(body.chatId, next);
		const updatedChat = stores.chatStore.getChat(body.chatId);
		if (updatedChat && subjectOrTopicChanged) {
			updateActivityIndexForChat(updatedChat);
			emit("activity-index-changed", { chatId: body.chatId });
		}
		emit("learner-memory-changed", { chatId: body.chatId });
		return Response.json({ panel: getSessionMemoryPanel(body.chatId) });
	}

	return Response.json({ error: "Unsupported memory patch payload" }, { status: 400 });
}
