import { activeProblemOf, concludedByDismissalPair, emit, newMessageId, originalProblem, pendingProblemDismissalOf, practiceViewModes, type LhMarkerMessage } from "@/src/core";
import { levels, sources } from "@/src/core";
import { practiceProgress, type PracticeAction } from "@/src/core";
import { compactionInFlight, getChat, isTurnRunning, stores } from "@/src/server";

/** Silent learner decisions. Check the exact transcript the learner saw before appending. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	const data = await req.json().catch(() => null);
	const record = getChat(id);
	if (!record || record.kind !== "practice") return Response.json({ error: "Practice unavailable." }, { status: 404 });
	const { messages } = record;
	if (isTurnRunning(id) || compactionInFlight(id) || data?.after !== messages.at(-1)?.id) {
		return Response.json({ error: "The session changed. Check the latest problem and try again." }, { status: 409 });
	}
	const preferredId = typeof data?.problemCallId === "string" && data.problemCallId ? data.problemCallId : undefined;
	const p = practiceProgress(messages, record.settings?.practice, preferredId);
	const selected = activeProblemOf(messages, false, preferredId);
	const current = preferredId && selected?.toolCallId !== preferredId ? null : selected;
	const { type, value } = data ?? {};
	let action: PracticeAction | undefined;
	let problemCallId = current?.toolCallId ?? "";
	let content = "";
	switch (type) {
		case "view-mode":
			if (typeof value === "string" && (practiceViewModes as readonly string[]).includes(value)) {
				action = { type, value: value as "single" | "worksheet" };
				problemCallId = "";
			}
			break;
		case "rating":
			if (current && (value === "Too easy" || value === "Too hard")) action = { type, value };
			break;
		case "level":
			if (value === "Adaptive" || levels.includes(value)) action = { type, value };
			break;
		case "source":
			if (sources.includes(value)) action = { type, value };
			break;
		case "accept": case "keep":
			if (p.proposal && value === p.proposal.level) action = { type };
			break;
		case "resume": {
			if (p.parked.has(value) && (p.openCount === 0 || p.viewMode === "worksheet")) {
				const pose = originalProblem(messages, value);
				if (!pose || (p.openCount > 0 && (pose.pluginProblem || p.items.some(item => item.pluginProblem && p.openIds.includes(item.problemCallId))))) break;
				problemCallId = value;
				content = "[Resume the original problem, now active again] " + String((pose.input as { statement: string }).statement);
				action = { type };
			}
			break;
		}
		case "extend": action = { type }; break;
		case "return": case "solution": case "stuck":
			if (current) action = { type };
			break;
	}
	if (!action) return Response.json({ error: "This action no longer applies." }, { status: 400 });
	const marker: LhMarkerMessage = { id: newMessageId(), role: "custom", customType: "practice-action",
		details: { ...action, problemCallId }, display: false, content, timestamp: Date.now() };
	const pendingDismissal = action.type === "resume" ? pendingProblemDismissalOf(messages) : null;
	const prelude = pendingDismissal && pendingDismissal !== problemCallId
		? concludedByDismissalPair(pendingDismissal)
		: [];
	stores.chatStore.saveMessages(id, [...messages, ...prelude, marker]);
	emit("record-changed", { chatId: id });
	return Response.json({ ok: true });
}
