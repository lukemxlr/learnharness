import { assertProfileAdmitsOperation, switchProfile } from "@/src/server";

export async function POST(request: Request) {
	if (!request.headers.get("content-type")?.startsWith("application/json")) {
		return Response.json({ error: "Expected JSON." }, { status: 415 });
	}
	try {
		assertProfileAdmitsOperation();
		const body = await request.json();
		if (!body || !["preview", "confirm"].includes(body.action) ||
			(body.action === "confirm" ? !body.revision : body.revision !== undefined)) {
			return Response.json({ error: "Preview the transfer first." }, { status: 400 });
		}
		const result = await switchProfile(body, request.signal);
		return Response.json(result, { headers: { "Cache-Control": "no-store" } });
	} catch (error) {
		const code = (error as NodeJS.ErrnoException)?.code;
		const message = code === "ENOENT" ? "Original profile or matching archive missing. Check the export name and server folder."
			: error instanceof Error ? error.message : "Transfer failed.";
		return Response.json({ error: message }, { status: 409 });
	}
}
