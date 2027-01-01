import { lessonSession } from "@/src/server";

type Context = { params: Promise<{ id: string }> };
const invalid = () => Response.json({ error: "Invalid lesson change" }, { status: 400 });

function lessonResponse(id: string, change?: Record<string, unknown>) {
	const data = lessonSession(id, change);
	if (data === undefined) return Response.json({ error: "Lesson not found" }, { status: 404 });
	if (!data) return invalid();
	return Response.json(data, { headers: { "Cache-Control": "no-store" } });
}

export async function GET(_: Request, { params }: Context) {
	return lessonResponse((await params).id);
}

export async function POST(req: Request, { params }: Context) {
	const change = await req.json().catch(() => null);
	if (!change || typeof change !== "object" || Array.isArray(change) || Object.keys(change).length !== 1) return invalid();
	return lessonResponse((await params).id, change);
}
