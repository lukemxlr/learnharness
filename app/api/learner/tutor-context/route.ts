import { changeTutorContext, ContextError, profileOverview, sessionTutorContext } from "@/src/server";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export function GET(req: Request) {
	const id = new URL(req.url).searchParams.get("chatId");
	try {
		return Response.json(id === null ? profileOverview() : sessionTutorContext(id), { headers });
	} catch (error) {
		if (error instanceof ContextError) return Response.json({ error: error.message }, { status: 404, headers });
		throw error;
	}
}

export async function POST(req: Request) {
	const body: unknown = await req.json().catch(() => null);
	try {
		changeTutorContext(body);
		return Response.json({ ok: true }, { headers });
	} catch (error) {
		if (error instanceof ContextError) return Response.json({ error: error.message }, { status: 400, headers });
		throw error;
	}
}
