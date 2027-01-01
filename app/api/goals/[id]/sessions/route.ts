import { launchGoalSession } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => ({}))) as {
		nodeId?: unknown;
		mode?: unknown;
		fresh?: unknown;
		priorKnowledgeCheck?: unknown;
		title?: unknown;
		openingPrompt?: unknown;
		competencyIds?: unknown;
		hiddenWatchpointIds?: unknown;
	};
	const mode =
		body.mode === "practice" ||
		body.mode === "blind_retest" ||
		body.mode === "contrast_drill" ||
		body.mode === "refresh_check"
			? body.mode
			: "teach";
	try {
		if (body.priorKnowledgeCheck === true) {
			if (mode !== "blind_retest" || typeof body.nodeId !== "string") {
				return Response.json({ error: "Select a topic for the check" }, { status: 400 });
			}
			return Response.json(launchGoalSession(id, { nodeId: body.nodeId, mode, priorKnowledgeCheck: true }), { status: 201 });
		}
		const launched = launchGoalSession(id, {
			...(typeof body.nodeId === "string" && body.nodeId.trim() ? { nodeId: body.nodeId.trim() } : {}),
			mode,
			...(body.fresh === true ? { fresh: true } : {}),
			...(typeof body.title === "string" && body.title.trim() ? { title: body.title.trim() } : {}),
			...(typeof body.openingPrompt === "string" && body.openingPrompt.trim() ? { openingPrompt: body.openingPrompt.trim() } : {}),
			...(Array.isArray(body.competencyIds) ? { competencyIds: body.competencyIds.filter((x): x is string => typeof x === "string") } : {}),
			...(Array.isArray(body.hiddenWatchpointIds) ? { hiddenWatchpointIds: body.hiddenWatchpointIds.filter((x): x is string => typeof x === "string") } : {}),
		});
		return Response.json(launched, { status: launched.resumed ? 200 : 201 });
	} catch (err) {
		const message = err instanceof Error ? err.message : "Could not start session";
		return Response.json({ error: message }, { status: message.includes("not found") ? 404 : 400 });
	}
}
