import { isValidLibraryEntryId, type LibraryUsageSummary } from "@/src/core";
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
	const body = await request.json().catch(() => null) as { expectedUsage?: Partial<LibraryUsageSummary> | null } | null;
	try {
		return Response.json(await deleteLibraryEntry(id, { expectedUsage: body?.expectedUsage ?? undefined }));
	} catch (error) {
		if (error instanceof LibraryValidationError) {
			return Response.json(
				{ error: error.message, ...(error.usage ? { usage: error.usage } : {}) },
				{ status: error.statusCode },
			);
		}
		throw error;
	}
}
