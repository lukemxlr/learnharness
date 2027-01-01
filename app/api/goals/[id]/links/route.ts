import {
	getGoalLinkedContent,
	GoalLinkError,
	linkGoalContent,
	unlinkGoalContent,
} from "@/src/server";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

function errorResponse(error: unknown): Response {
	if (error instanceof GoalLinkError) {
		return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE_HEADERS });
	}
	throw error;
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const content = getGoalLinkedContent(id);
	if (!content) return Response.json({ error: "Goal not found" }, { status: 404, headers: NO_STORE_HEADERS });
	return Response.json(content, { headers: NO_STORE_HEADERS });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || Array.isArray(body)) return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	const kind = body.kind ?? body.type;
	const contentId = body.id ?? body.contentId;
	try {
		const result = linkGoalContent(id, kind, contentId);
		return Response.json(
			{ goal: result.goal, link: { kind: result.kind, id: result.id, added: result.added } },
			{ status: result.added ? 201 : 200, headers: NO_STORE_HEADERS },
		);
	} catch (error) {
		return errorResponse(error);
	}
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const url = new URL(req.url);
	let kind: unknown = url.searchParams.get("kind") ?? url.searchParams.get("type");
	let contentId: unknown = url.searchParams.get("id") ?? url.searchParams.get("contentId");
	if ((kind === null || contentId === null) && req.headers.get("content-type")?.includes("application/json")) {
		const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
		kind = kind ?? body?.kind ?? body?.type;
		contentId = contentId ?? body?.id ?? body?.contentId;
	}
	try {
		const result = unlinkGoalContent(id, kind, contentId);
		return Response.json(
			{ goal: result.goal, link: { kind: result.kind, id: result.id, removed: result.removed } },
			{ headers: NO_STORE_HEADERS },
		);
	} catch (error) {
		return errorResponse(error);
	}
}
