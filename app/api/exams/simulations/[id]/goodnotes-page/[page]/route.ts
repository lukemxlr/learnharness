import { renderGoodNotesPagePreview } from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * Renders a single page of an uploaded GoodNotes PDF to a crisp PNG preview.
 * Reliable on iPadOS Safari where PDF `#page=N` iframe fragments are inconsistent.
 */
export async function GET(
	_req: Request,
	{ params }: { params: Promise<{ id: string; page: string }> },
) {
	const { id, page } = await params;
	const pageNo = Number.parseInt(page, 10);
	if (!Number.isInteger(pageNo) || pageNo < 1) {
		return Response.json({ error: "Invalid page number" }, { status: 400 });
	}
	const result = await renderGoodNotesPagePreview(id, pageNo);
	if (!result.ok) {
		return Response.json({ error: result.error }, { status: result.status });
	}
	return new Response(new Uint8Array(result.png), {
		status: 200,
		headers: {
			"Content-Type": "image/png",
			"Cache-Control": "private, max-age=300",
		},
	});
}
