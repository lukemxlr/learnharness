import { isValidLibraryEntryId, type LibraryUsageByEntry } from "@/src/core";
import { deleteLibraryEntry, LibraryValidationError, moveOrRenameLibraryEntry } from "@/src/server";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Context) {
	const { id } = await params;
	const body = await request.json().catch(() => null);
	if (!body || (body.name === undefined && body.parentId === undefined) ||
		(body.name !== undefined && typeof body.name !== "string") ||
		(body.parentId != null && !isValidLibraryEntryId(body.parentId))) {
		return Response.json({ error: "Provide a name or destination folder." }, { status: 400 });
	}
	try {
		return Response.json(await moveOrRenameLibraryEntry(id, { name: body.name, parentId: body.parentId }));
	} catch (error) {
		if (error instanceof LibraryValidationError) return Response.json({ error: error.message }, { status: error.statusCode });
		throw error;
	}
}

export async function DELETE(request: Request, { params }: Context) {
	const { id } = await params;
	// A legacy DELETE may have a zero-byte stream. Never treat a read failure as empty.
	const text = await request.text().catch(() => null);
	let expectedUsage: LibraryUsageByEntry | undefined;
	if (text !== "") {
		try {
			expectedUsage = text === null ? undefined : JSON.parse(text)?.expectedUsage;
		} catch {
			return Response.json({ error: "Invalid request body." }, { status: 400 });
		}
		if (!expectedUsage || typeof expectedUsage !== "object" || Array.isArray(expectedUsage)) {
			return Response.json({ error: "Expected usage is invalid." }, { status: 400 });
		}
	}
	try {
		return Response.json(await deleteLibraryEntry(id, { expectedUsage }));
	} catch (error) {
		if (error instanceof LibraryValidationError) {
			return Response.json(
				{
					error: error.message,
					...(error.usage ? { usage: error.usage } : {}),
					...(error.usageByEntry ? { usageByEntry: error.usageByEntry } : {}),
				},
				{ status: error.statusCode },
			);
		}
		throw error;
	}
}
