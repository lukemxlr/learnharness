import { launchGoalSession } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => ({}))) as { nodeId?: unknown; mode?: unknown };
	const mode =
		body.mode === "practice" || body.mode === "blind_retest" || body.mode === "contrast_drill"
			? body.mode
			: "teach";
	try {
		const launched = launchGoalSession(id, {
			...(typeof body.nodeId === "string" && body.nodeId.trim() ? { nodeId: body.nodeId.trim() } : {}),
			mode,
		});
		return Response.json(launched, { status: launched.resumed ? 200 : 201 });
	} catch (err) {
		const message = err instanceof Error ? err.message : "Could not start session";
		return Response.json({ error: message }, { status: message.includes("not found") ? 404 : 400 });
	}
}
