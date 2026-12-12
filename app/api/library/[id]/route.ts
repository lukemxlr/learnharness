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
	// A present-but-malformed body is a client error, never a silent legacy
	// deletion. Only a truly bodyless request counts as "no expectation given".
	const text = await request.text().catch(() => "");
	let expectedUsage: LibraryUsageByEntry | undefined;
	if (text.trim() !== "") {
		let body: unknown;
		try {
			body = JSON.parse(text);
		} catch {
			return Response.json({ error: "Invalid request body." }, { status: 400 });
		}
		if (!body || typeof body !== "object" || Array.isArray(body)) {
			return Response.json({ error: "Invalid request body." }, { status: 400 });
		}
		const raw = (body as { expectedUsage?: unknown }).expectedUsage;
		if (raw !== undefined) {
			if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
				return Response.json({ error: "Expected usage is invalid." }, { status: 400 });
			}
			expectedUsage = raw as LibraryUsageByEntry;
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
