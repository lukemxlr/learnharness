import { isValidLibraryEntryId } from "@/src/core";
import { createLibraryFolder, LibraryValidationError, listLibrary } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
	const includeUsage = new URL(request.url).searchParams.get("usage") === "1";
	try {
		return Response.json(listLibrary({ includeUsage }), { headers: { "Cache-Control": "no-store" } });
	} catch (error) {
		if (error instanceof LibraryValidationError) return Response.json({ error: error.message }, { status: error.statusCode });
		throw error;
	}
}

export async function POST(request: Request) {
	const body = await request.json().catch(() => null);
	if (typeof body?.name !== "string" || (body.parentId != null && !isValidLibraryEntryId(body.parentId))) {
		return Response.json({ error: "A folder name and valid parent are required." }, { status: 400 });
	}
	try {
		return Response.json(await createLibraryFolder({ name: body.name, parentId: body.parentId }), { status: 201 });
	} catch (error) {
		if (error instanceof LibraryValidationError) return Response.json({ error: error.message }, { status: error.statusCode });
		throw error;
	}
}
