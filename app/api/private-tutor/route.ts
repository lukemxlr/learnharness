import { assertProfileAdmitsOperation, privateTutorReply, readBoundedJson } from "@/src/server";

const headers = { "Cache-Control": "no-store" };

function isJsonContentType(value: string | null): boolean {
	if (!value) return false;
	const mediaType = value.split(";", 1)[0]?.trim().toLowerCase();
	return mediaType === "application/json";
}

export async function POST(request: Request) {
	if (!isJsonContentType(request.headers.get("content-type")))
		return Response.json({ error: "Plain text messages required." }, { status: 415, headers });
	try {
		if (request.signal.aborted)
			return Response.json({ error: "Request cancelled." }, { status: 499, headers });
		assertProfileAdmitsOperation();
		const body = await readBoundedJson(request, 400_000).catch(() => null);
		if (request.signal.aborted)
			return Response.json({ error: "Request cancelled." }, { status: 499, headers });
		assertProfileAdmitsOperation();
		const reply = await privateTutorReply(body, request.signal);
		return Response.json(reply, { status: reply.status, headers });
	} catch {
		// Provider errors can contain prompts. Never echo or log them.
		return Response.json({ error: "Tutor unavailable. Try again or check your provider." }, { status: 503, headers });
	}
}
