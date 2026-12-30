import { chainsForSelection, formatChainLine } from "@/src/core";
import { newGraphContextMessage, type GraphContextPick } from "@/src/core";
import { compactionInFlight, createConfiguredChat, SessionOptionsError, isTurnRunning, listChats, stores } from "@/src/server";
import type { ChatListItem, SessionIntent, SessionLearningContext } from "@/src/core";

/** The session picker's list: record-derived summaries (phase, pending
 *  question) + live liveness — a running turn marks the session busy
 *  (contracts.ts ChatListItem; the store can't see liveness, the route is
 *  the merge point). Owner, minimal-color round: background jobs NO LONGER
 *  count — the sidebar's Background agents section is their channel now
 *  (a running spinner per row would double-signal them), so busy means
 *  exactly "a teach turn is in flight". */
function profileLifecycleErrorResponse(error: unknown): Response | null {
	if (error instanceof SessionOptionsError) return Response.json({ error: error.message }, { status: 400 });
	if (error && typeof error === "object" && "status" in error) {
		const status = (error as { status?: unknown }).status;
		if (status === 409 || status === 503) {
			return Response.json(
				{ error: error instanceof Error ? error.message : "Profile is temporarily unavailable." },
				{ status },
			);
		}
	}
	return null;
}

export async function GET(req: Request) {
	try {
		const goalId = new URL(req.url).searchParams.get("goalId")?.trim() || "";
		let listed = listChats();
		if (goalId) {
			const goal = stores.goalsStore.getGoal(goalId);
			const linkedSet = new Set(goal?.linkedSessionIds ?? []);
			listed = listed.filter((c) => linkedSet.has(c.id) || c.learningContext?.goalId === goalId);
		}
		const chats: ChatListItem[] = listed.map((c) => ({
			...c,
			busy: isTurnRunning(c.id),
			compacting: compactionInFlight(c.id),
		}));
		return Response.json({ chats });
	} catch (error) {
		const mapped = profileLifecycleErrorResponse(error);
		if (mapped) return mapped;
		throw error;
	}
}

export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as {
		practice?: unknown;
		title?: unknown;
		kind?: unknown;
		graphContext?: unknown;
		learningContext?: unknown;
		libraryAccess?: unknown;
	};
	const title = typeof body.title === "string" ? body.title : "";
	// Practice sessions (owner, 2026-10-04): kind "practice" marks the
	// record — the practice agent + its tools from turn 1, no extraction.
	const kind = body.kind === "practice" ? ("practice" as const) : undefined;
	const rawCtx =
		body.learningContext && typeof body.learningContext === "object" && !Array.isArray(body.learningContext)
			? (body.learningContext as Record<string, unknown>)
			: null;
	const validIntents = new Set<SessionIntent>([
		"teach",
		"practice",
		"blind_retest",
		"contrast_drill",
		"refresh_check",
		"exam_review",
	]);
	const learningContext: SessionLearningContext | undefined = rawCtx
		? {
				...(typeof rawCtx.goalId === "string" && rawCtx.goalId.trim() ? { goalId: rawCtx.goalId.trim() } : {}),
				...(typeof rawCtx.roadmapNodeId === "string" && rawCtx.roadmapNodeId.trim() ? { roadmapNodeId: rawCtx.roadmapNodeId.trim() } : {}),
				...(typeof rawCtx.subject === "string" && rawCtx.subject.trim() ? { subject: rawCtx.subject.trim() } : {}),
				...(typeof rawCtx.topic === "string" && rawCtx.topic.trim() ? { topic: rawCtx.topic.trim() } : {}),
				...(Array.isArray(rawCtx.competencyIds) ? { competencyIds: rawCtx.competencyIds.filter((s): s is string => typeof s === "string") } : {}),
				...(typeof rawCtx.sessionIntent === "string" && validIntents.has(rawCtx.sessionIntent as SessionIntent)
					? { sessionIntent: rawCtx.sessionIntent as SessionIntent }
					: {}),
				...(Array.isArray(rawCtx.hiddenWatchpointIds)
					? { hiddenWatchpointIds: rawCtx.hiddenWatchpointIds.filter((s): s is string => typeof s === "string") }
					: {}),
				...(typeof rawCtx.memoryDisabled === "boolean" ? { memoryDisabled: rawCtx.memoryDisabled } : {}),
			}
		: undefined;
	try {
	const chat = createConfiguredChat(title, kind, learningContext, body.practice, body.libraryAccess);
	// The session's map context (owner, 2026-10-04): the picked
	// propositions ride the CREATION — message[0] is a graph-context
	// marker (a separate custom message BEFORE the learner's first user
	// message), carrying the picks plus the reasoning chains among them.
	// The picks carry their own name/statement (what the learner saw at
	// pick time); the chains derive from the CURRENT graph snapshot.
	const rawPicks = (body.graphContext as { propositions?: unknown } | undefined)?.propositions;
	const picks: GraphContextPick[] = Array.isArray(rawPicks)
		? rawPicks
				.filter(
						(p): p is GraphContextPick =>
							typeof p === "object" &&
							p !== null &&
							typeof (p as GraphContextPick).id === "string" &&
							typeof (p as GraphContextPick).name === "string" &&
							typeof (p as GraphContextPick).statement === "string",
					)
					.slice(0, 64)
			: [];
	if (picks.length > 0) {
		const byId = new Map(stores.graphStore.readNodes().map((n) => [n.id, n]));
		const pickedNodes = picks.map((p) => byId.get(p.id)).filter((n) => n !== undefined);
		const chainLines = chainsForSelection(pickedNodes, stores.graphStore.readChains()).map((c) =>
			formatChainLine(c, Object.fromEntries(byId)),
		);
		stores.chatStore.saveMessages(chat.id, [newGraphContextMessage(picks, chainLines)]);
	}
	return Response.json({ id: chat.id, title: chat.title });
	} catch (error) {
		const mapped = profileLifecycleErrorResponse(error);
		if (mapped) return mapped;
		throw error;
	}
}
