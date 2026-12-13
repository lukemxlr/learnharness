import { importChatAttachmentToLibrary, LibraryValidationError } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(
	req: Request,
	{ params }: { params: Promise<{ id: string; attachmentId: string }> },
) {
	const { id, attachmentId } = await params;
	const body = (await req.json().catch(() => ({}))) as { folderPath?: unknown };
	try {
		const saved = await importChatAttachmentToLibrary(id, attachmentId, {
			...(typeof body.folderPath === "string" && body.folderPath.trim()
				? { folderPath: body.folderPath.trim() }
				: {}),
		});
		return Response.json(saved, { status: saved.reused ? 200 : 201 });
	} catch (error) {
		if (error instanceof LibraryValidationError) {
			return Response.json({ error: error.message }, { status: error.statusCode });
		}
		return Response.json(
			{ error: error instanceof Error ? error.message : "Could not save attachment to Study Library." },
			{ status: 500 },
		);
	}
}
