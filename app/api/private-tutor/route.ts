import { assertProfileAdmitsOperation, privateTutorReply, readBoundedJson } from "@/src/server";

const headers = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
	if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
		return Response.json({ error: "Plain text messages required." }, { status: 415, headers });
	try {
		assertProfileAdmitsOperation();
		const reply = await privateTutorReply(await readBoundedJson(request, 400_000).catch(() => null), request.signal);
		return Response.json(reply, { status: reply.status, headers });
	} catch {
		// Provider errors can contain prompts. Never echo or log them.
		return Response.json({ error: "Tutor unavailable. Try again or check your provider." }, { status: 503, headers });
	}
}
